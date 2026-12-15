import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomInt } from 'node:crypto';
import type {
  DeviceInfo,
  MfaChallenge,
  MfaEnableResult,
  MfaMethod,
  MfaStatus,
  TotpSetup,
} from '@bureau/shared';
import { otpCodeSchema, recoveryCodeSchema } from '@bureau/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { RequestMeta } from '../../common/request-meta';
import { ENV, type Env } from '../../config/env';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { MAILER, type Mailer } from '../mail/mailer';
import { PrismaService } from '../prisma/prisma.service';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp';

/** Durée d'une connexion en attente du second facteur. */
const CHALLENGE_TTL_MS = 10 * 60_000;
/** Validité d'un code reçu par e-mail. */
const EMAIL_CODE_TTL_MS = 10 * 60_000;
/** Délai minimal entre deux envois de code par e-mail. */
const EMAIL_RESEND_MS = 30_000;
/** Essais de code par défi : au-delà, il faut recommencer la connexion. */
const MAX_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 10;

const EXPIRED = 'Vérification expirée. Reconnectez-vous.';

const mfaUserSelect = {
  id: true,
  email: true,
  passwordHash: true,
  emailVerifiedAt: true,
  totpSecretEnc: true,
  totpPendingEnc: true,
  totpEnabledAt: true,
  totpLastStep: true,
  emailOtpEnabledAt: true,
} satisfies Prisma.UserSelect;

/** « alice@exemple.fr » → « a•••e@exemple.fr » : assez pour reconnaître l'adresse, pas pour la lire. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  const shown = local.length <= 2 ? `${local[0] ?? ''}•••` : `${local[0]}•••${local[local.length - 1]}`;
  return `${shown}@${domain}`;
}

/**
 * Double authentification : application TOTP (Google Authenticator, Microsoft Authenticator…),
 * code par e-mail, et codes de secours. Les secrets TOTP sont chiffrés au repos ; les codes
 * (e-mail, secours) ne sont conservés que sous forme de HMAC.
 */
@Injectable()
export class MfaService {
  private readonly key: Buffer;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {
    this.key = env.MFA_ENCRYPTION_KEY
      ? createHash('sha256').update(env.MFA_ENCRYPTION_KEY).digest()
      : Buffer.from(hkdfSync('sha256', env.JWT_REFRESH_SECRET, 'bureau', 'mfa-totp-secret', 32));
  }

  // ───────────────────────────── Connexion ─────────────────────────────

  isEnabled(user: { totpEnabledAt: Date | null; emailOtpEnabledAt: Date | null }): boolean {
    return user.totpEnabledAt !== null || user.emailOtpEnabledAt !== null;
  }

  /** Mot de passe vérifié : ouvre un défi. Si l'e-mail est le seul moyen, le code part tout de suite. */
  async createLoginChallenge(
    user: { id: string; email: string; totpEnabledAt: Date | null; emailOtpEnabledAt: Date | null },
    device: DeviceInfo,
    meta: RequestMeta,
  ): Promise<MfaChallenge> {
    const methods: ('totp' | 'email')[] = [];
    if (user.totpEnabledAt) methods.push('totp');
    if (user.emailOtpEnabledAt) methods.push('email');

    const challenge = await this.prisma.mfaChallenge.create({
      data: {
        userId: user.id,
        purpose: 'LOGIN',
        device: device as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
      },
      select: { id: true },
    });
    await this.audit.log({
      action: 'auth.mfa_challenge',
      actorUserId: user.id,
      targetId: challenge.id,
      ...meta,
    });

    const emailSent = methods.length === 1 && methods[0] === 'email';
    if (emailSent) await this.sendCode(challenge.id, user.email, 'login');
    return { challengeId: challenge.id, methods, emailHint: maskEmail(user.email), emailSent };
  }

  /** Envoie (ou renvoie) le code e-mail d'une connexion en attente. */
  async sendLoginEmailCode(challengeId: string): Promise<void> {
    const challenge = await this.liveChallenge(challengeId, 'LOGIN');
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: challenge.userId },
      select: { email: true, emailOtpEnabledAt: true },
    });
    if (!user.emailOtpEnabledAt)
      throw new BadRequestException("Le code par e-mail n'est pas activé sur ce compte");
    this.assertResendAllowed(challenge.emailSentAt);
    await this.sendCode(challenge.id, user.email, 'login');
  }

  /**
   * Second facteur d'une connexion. Renvoie l'utilisateur et l'appareil annoncé, pour ouvrir la
   * session. Chaque échec compte dans le verrouillage du compte, comme un mauvais mot de passe.
   */
  async verifyLoginChallenge(
    challengeId: string,
    method: MfaMethod,
    rawCode: string,
    meta: RequestMeta,
  ): Promise<{ userId: string; device: DeviceInfo }> {
    const challenge = await this.liveChallenge(challengeId, 'LOGIN');

    const since = new Date(Date.now() - this.env.AUTH_LOGIN_LOCK_SECONDS * 1000);
    if (
      (await this.audit.countRecent('auth.login_failed', challenge.userId, since)) >=
      this.env.AUTH_LOGIN_MAX_ATTEMPTS
    ) {
      throw new HttpException(
        'Trop de tentatives. Réessayez dans quelques minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: challenge.userId },
      select: mfaUserSelect,
    });
    const ok = await this.checkCode(user, challenge, method, rawCode);
    if (!ok) {
      await this.prisma.mfaChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      await this.audit.log({
        action: 'auth.login_failed',
        actorUserId: user.id,
        targetId: challenge.id,
        ...meta,
      });
      await this.audit.log({
        action: 'auth.mfa_failed',
        actorUserId: user.id,
        targetId: challenge.id,
        ...meta,
      });
      throw new UnauthorizedException('Code incorrect');
    }

    // Consommation atomique : deux validations simultanées du même défi n'ouvrent qu'une session.
    const consumed = await this.prisma.mfaChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) throw new UnauthorizedException(EXPIRED);
    if (method === 'recovery') {
      await this.audit.log({ action: 'auth.mfa_recovery_used', actorUserId: user.id, ...meta });
    }
    return { userId: user.id, device: challenge.device as unknown as DeviceInfo };
  }

  // ───────────────────────────── Réglages ─────────────────────────────

  async status(userId: string): Promise<MfaStatus> {
    const [user, left] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { totpEnabledAt: true, emailOtpEnabledAt: true },
      }),
      this.prisma.mfaRecoveryCode.count({ where: { userId, usedAt: null } }),
    ]);
    return {
      totp: user.totpEnabledAt !== null,
      email: user.emailOtpEnabledAt !== null,
      recoveryCodesLeft: left,
    };
  }

  /** Propose un nouveau secret ; il ne remplace l'éventuel actuel qu'après un premier code valide. */
  async startTotpSetup(userId: string, password: string): Promise<TotpSetup> {
    const user = await this.userWithPassword(userId, password);
    const secret = generateTotpSecret();
    await this.prisma.user.update({ where: { id: userId }, data: { totpPendingEnc: this.encrypt(secret) } });
    return { secret, otpauthUrl: otpauthUrl(this.env.MFA_ISSUER, user.email, secret) };
  }

  async enableTotp(userId: string, rawCode: string, meta: RequestMeta): Promise<MfaEnableResult> {
    const code = this.parse(otpCodeSchema, rawCode);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: mfaUserSelect });
    if (!user.totpPendingEnc)
      throw new BadRequestException('Commencez par afficher le QR code de configuration');
    const pending = this.decrypt(user.totpPendingEnc);
    const step = verifyTotp(pending, code);
    if (step === null)
      throw new BadRequestException("Code incorrect. Vérifiez l'heure de votre téléphone et réessayez.");

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        totpSecretEnc: user.totpPendingEnc,
        totpPendingEnc: null,
        totpEnabledAt: new Date(),
        totpLastStep: BigInt(step),
      },
    });
    await this.audit.log({ action: 'auth.mfa_totp_enabled', actorUserId: userId, ...meta });
    return this.afterEnable(userId);
  }

  async disableTotp(userId: string, password: string, meta: RequestMeta): Promise<MfaStatus> {
    await this.userWithPassword(userId, password);
    await this.prisma.user.update({
      where: { id: userId },
      data: { totpSecretEnc: null, totpPendingEnc: null, totpEnabledAt: null, totpLastStep: null },
    });
    await this.audit.log({ action: 'auth.mfa_totp_disabled', actorUserId: userId, ...meta });
    return this.afterDisable(userId);
  }

  /** Envoie un code à l'adresse du compte : l'activation prouve qu'elle reçoit bien les codes. */
  async startEmailSetup(userId: string, password: string): Promise<void> {
    const user = await this.userWithPassword(userId, password);
    if (!user.emailVerifiedAt) {
      throw new ConflictException("Confirmez d'abord votre adresse e-mail pour y recevoir des codes");
    }
    const previous = await this.prisma.mfaChallenge.findFirst({
      where: { userId, purpose: 'ENABLE_EMAIL', consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { emailSentAt: true },
    });
    this.assertResendAllowed(previous?.emailSentAt ?? null);
    await this.prisma.mfaChallenge.updateMany({
      where: { userId, purpose: 'ENABLE_EMAIL', consumedAt: null },
      data: { consumedAt: new Date() },
    });
    const challenge = await this.prisma.mfaChallenge.create({
      data: { userId, purpose: 'ENABLE_EMAIL', expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) },
      select: { id: true },
    });
    await this.sendCode(challenge.id, user.email, 'enable');
  }

  async enableEmail(userId: string, rawCode: string, meta: RequestMeta): Promise<MfaEnableResult> {
    const code = this.parse(otpCodeSchema, rawCode);
    const challenge = await this.prisma.mfaChallenge.findFirst({
      where: { userId, purpose: 'ENABLE_EMAIL', consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!challenge || challenge.attempts >= MAX_ATTEMPTS) {
      throw new BadRequestException('Code expiré. Demandez-en un nouveau.');
    }
    if (!this.emailCodeMatches(challenge, code)) {
      await this.prisma.mfaChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException('Code incorrect');
    }
    await this.prisma.$transaction([
      this.prisma.mfaChallenge.update({ where: { id: challenge.id }, data: { consumedAt: new Date() } }),
      this.prisma.user.update({ where: { id: userId }, data: { emailOtpEnabledAt: new Date() } }),
    ]);
    await this.audit.log({ action: 'auth.mfa_email_enabled', actorUserId: userId, ...meta });
    return this.afterEnable(userId);
  }

  async disableEmail(userId: string, password: string, meta: RequestMeta): Promise<MfaStatus> {
    await this.userWithPassword(userId, password);
    await this.prisma.user.update({ where: { id: userId }, data: { emailOtpEnabledAt: null } });
    await this.audit.log({ action: 'auth.mfa_email_disabled', actorUserId: userId, ...meta });
    return this.afterDisable(userId);
  }

  /** Remplace tous les codes de secours (les anciens deviennent inutilisables). */
  async regenerateRecoveryCodes(userId: string, password: string, meta: RequestMeta): Promise<string[]> {
    const user = await this.userWithPassword(userId, password);
    if (!this.isEnabled(user)) throw new ConflictException("La double authentification n'est pas activée");
    const codes = await this.replaceRecoveryCodes(userId);
    await this.audit.log({ action: 'auth.mfa_recovery_regenerated', actorUserId: userId, ...meta });
    return codes;
  }

  // ───────────────────────────── Interne ─────────────────────────────

  private async liveChallenge(id: string, purpose: 'LOGIN' | 'ENABLE_EMAIL') {
    const challenge = await this.prisma.mfaChallenge.findUnique({ where: { id } });
    if (
      !challenge ||
      challenge.purpose !== purpose ||
      challenge.consumedAt ||
      challenge.expiresAt <= new Date() ||
      challenge.attempts >= MAX_ATTEMPTS
    ) {
      throw new UnauthorizedException(EXPIRED);
    }
    return challenge;
  }

  private async checkCode(
    user: Prisma.UserGetPayload<{ select: typeof mfaUserSelect }>,
    challenge: { emailCodeHash: string | null; emailCodeExpiresAt: Date | null },
    method: MfaMethod,
    rawCode: string,
  ): Promise<boolean> {
    if (method === 'recovery') {
      const parsed = recoveryCodeSchema.safeParse(rawCode);
      if (!parsed.success) return false;
      const used = await this.prisma.mfaRecoveryCode.updateMany({
        where: { userId: user.id, codeHash: this.tokens.hashOpaque(parsed.data), usedAt: null },
        data: { usedAt: new Date() },
      });
      return used.count === 1;
    }

    const parsed = otpCodeSchema.safeParse(rawCode);
    if (!parsed.success) return false;

    if (method === 'email') {
      return user.emailOtpEnabledAt !== null && this.emailCodeMatches(challenge, parsed.data);
    }

    if (!user.totpEnabledAt || !user.totpSecretEnc) return false;
    const step = verifyTotp(this.decrypt(user.totpSecretEnc), parsed.data);
    if (step === null) return false;
    // Anti-rejeu : un code déjà utilisé (même pas de temps ou antérieur) est refusé.
    const accepted = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        OR: [{ totpLastStep: null }, { totpLastStep: { lt: BigInt(step) } }],
      },
      data: { totpLastStep: BigInt(step) },
    });
    return accepted.count === 1;
  }

  private emailCodeMatches(
    challenge: { emailCodeHash: string | null; emailCodeExpiresAt: Date | null },
    code: string,
  ): boolean {
    return (
      challenge.emailCodeHash !== null &&
      challenge.emailCodeExpiresAt !== null &&
      challenge.emailCodeExpiresAt > new Date() &&
      challenge.emailCodeHash === this.tokens.hashOpaque(code)
    );
  }

  private assertResendAllowed(lastSentAt: Date | null): void {
    if (lastSentAt && Date.now() - lastSentAt.getTime() < EMAIL_RESEND_MS) {
      throw new HttpException(
        'Un code vient de vous être envoyé. Patientez quelques secondes avant de redemander.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async sendCode(challengeId: string, email: string, reason: 'login' | 'enable'): Promise<void> {
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const now = new Date();
    await this.prisma.mfaChallenge.update({
      where: { id: challengeId },
      data: {
        emailCodeHash: this.tokens.hashOpaque(code),
        emailCodeExpiresAt: new Date(now.getTime() + EMAIL_CODE_TTL_MS),
        emailSentAt: now,
      },
    });
    const minutes = EMAIL_CODE_TTL_MS / 60_000;
    await this.mailer.send({
      to: email,
      subject:
        reason === 'login' ? `${code} : votre code de connexion` : `${code} : activez le code par e-mail`,
      text:
        (reason === 'login'
          ? 'Une connexion à votre compte Bureau à Distance attend votre confirmation.\n\n'
          : 'Vous activez la vérification en deux étapes par e-mail sur Bureau à Distance.\n\n') +
        `Code (valable ${minutes} minutes) : ${code}\n\n` +
        (reason === 'login'
          ? "Si vous n'êtes pas à l'origine de cette connexion, changez votre mot de passe : il est connu de quelqu'un d'autre."
          : "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message."),
    });
  }

  private async userWithPassword(userId: string, password: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: mfaUserSelect });
    // 403 et non 401 : l'application ne doit pas prendre un mauvais mot de passe pour une session expirée.
    if (!(await this.passwords.verify(user.passwordHash, password))) {
      throw new ForbiddenException('Mot de passe incorrect');
    }
    return user;
  }

  /** Premier moyen activé : génération des codes de secours, montrés une seule fois. */
  private async afterEnable(userId: string): Promise<MfaEnableResult> {
    const existing = await this.prisma.mfaRecoveryCode.count({ where: { userId, usedAt: null } });
    const recoveryCodes = existing === 0 ? await this.replaceRecoveryCodes(userId) : null;
    return { status: await this.status(userId), recoveryCodes };
  }

  /** Plus aucun moyen actif : les codes de secours n'ont plus d'objet. */
  private async afterDisable(userId: string): Promise<MfaStatus> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { totpEnabledAt: true, emailOtpEnabledAt: true },
    });
    if (!this.isEnabled(user)) await this.prisma.mfaRecoveryCode.deleteMany({ where: { userId } });
    return this.status(userId);
  }

  private async replaceRecoveryCodes(userId: string): Promise<string[]> {
    const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
      Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join(''),
    );
    await this.prisma.$transaction([
      this.prisma.mfaRecoveryCode.deleteMany({ where: { userId } }),
      this.prisma.mfaRecoveryCode.createMany({
        data: codes.map((c) => ({ userId, codeHash: this.tokens.hashOpaque(c) })),
      }),
    ]);
    return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
  }

  private parse<T>(
    schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
    v: unknown,
  ): T {
    const r = schema.safeParse(v);
    if (!r.success) throw new BadRequestException('Code à 6 chiffres attendu');
    return r.data;
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv, cipher.getAuthTag(), data]
      .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
      .join('.');
  }

  private decrypt(stored: string): string {
    const [version, iv, tag, data] = stored.split('.');
    if (version !== 'v1' || !iv || !tag || !data) throw new Error('Secret TOTP illisible');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString(
      'utf8',
    );
  }
}
