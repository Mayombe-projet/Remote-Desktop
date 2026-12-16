import type {
  AuthTokens,
  DeviceInfo,
  LoginResponse,
  LoginStepResponse,
  MfaMethod,
  PublicUser,
  SessionSummary,
  registerSchema,
} from '@bureau/shared';
import { SocketEvent } from '@bureau/shared';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { z } from 'zod';
import type { RequestMeta } from '../../common/request-meta';
import { ENV, type Env } from '../../config/env';
import { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { MAILER, type Mailer } from '../mail/mailer';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeServer } from '../realtime/realtime-server';
import { MfaService } from './mfa.service';
import { PasswordService } from './password.service';
import { SessionEvents } from './session-events';
import { TokenService } from './token.service';

type RegisterData = z.output<typeof registerSchema>;
type Tx = Prisma.TransactionClient;

const INVALID_CREDENTIALS = 'Identifiants invalides';
const INVALID_REFRESH = 'Session invalide ou expirée';

const userWithProfile = {
  id: true,
  email: true,
  username: true,
  emailVerifiedAt: true,
  createdAt: true,
  profile: { select: { fullName: true, avatarFileId: true } },
} satisfies Prisma.UserSelect;

type UserWithProfile = Prisma.UserGetPayload<{ select: typeof userWithProfile }>;

export function toPublicUser(u: UserWithProfile): PublicUser {
  return {
    id: u.id,
    email: u.email,
    username: u.username,
    fullName: u.profile?.fullName ?? u.username,
    avatarId: u.profile?.avatarFileId ?? null,
    emailVerified: u.emailVerifiedAt !== null,
    createdAt: u.createdAt.toISOString(),
  };
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SessionEvents) private readonly sessionEvents: SessionEvents,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
    @Inject(MfaService) private readonly mfa: MfaService,
  ) {}

  // ───────────────────────────── Inscription ─────────────────────────────

  async register(data: RegisterData, meta: RequestMeta): Promise<PublicUser> {
    const passwordHash = await this.passwords.hash(data.password);
    let user: UserWithProfile;
    try {
      user = await this.prisma.user.create({
        data: {
          email: data.email,
          username: data.username,
          passwordHash,
          profile: { create: { fullName: data.fullName } },
        },
        select: userWithProfile,
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException("Adresse e-mail ou nom d'utilisateur déjà utilisé");
      }
      throw err;
    }
    await this.audit.log({ action: 'auth.register', actorUserId: user.id, ...meta });
    await this.sendEmailVerification(user.id, user.email);
    return toPublicUser(user);
  }

  // ────────────────────────────── Connexion ──────────────────────────────

  async login(
    identifier: string,
    password: string,
    device: DeviceInfo,
    meta: RequestMeta,
  ): Promise<LoginStepResponse> {
    const user = await this.prisma.user.findFirst({
      where: identifier.includes('@') ? { email: identifier } : { username: identifier },
      select: {
        ...userWithProfile,
        passwordHash: true,
        status: true,
        deletedAt: true,
        totpEnabledAt: true,
        emailOtpEnabledAt: true,
      },
    });

    // Verrouillage temporaire après trop d'échecs (protection force brute par compte,
    // complémentaire de la limitation par IP).
    if (user) {
      const since = new Date(Date.now() - this.env.AUTH_LOGIN_LOCK_SECONDS * 1000);
      const failures = await this.audit.countRecent('auth.login_failed', user.id, since);
      if (failures >= this.env.AUTH_LOGIN_MAX_ATTEMPTS) {
        await this.audit.log({ action: 'auth.login_locked', actorUserId: user.id, ...meta });
        throw new HttpException(
          'Trop de tentatives. Réessayez dans quelques minutes.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    // Vérification exécutée même si le compte n'existe pas (temps de réponse constant).
    const valid = await this.passwords.verify(user?.passwordHash ?? null, password);
    if (!user || !valid || user.status !== 'ACTIVE' || user.deletedAt !== null) {
      if (user) await this.audit.log({ action: 'auth.login_failed', actorUserId: user.id, ...meta });
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    if (this.passwords.needsRehash(user.passwordHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await this.passwords.hash(password) },
      });
    }

    // Double authentification : aucune session n'est créée avant le second facteur.
    if (this.mfa.isEnabled(user)) {
      return { mfaRequired: true, challenge: await this.mfa.createLoginChallenge(user, device, meta) };
    }
    return this.openSession(user, device, meta);
  }

  /** Seconde étape de connexion : code TOTP, code e-mail ou code de secours. */
  async completeMfaLogin(
    challengeId: string,
    method: MfaMethod,
    code: string,
    meta: RequestMeta,
  ): Promise<LoginResponse> {
    const { userId, device } = await this.mfa.verifyLoginChallenge(challengeId, method, code, meta);
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { ...userWithProfile, status: true, deletedAt: true },
    });
    if (user.status !== 'ACTIVE' || user.deletedAt !== null)
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    return this.openSession(user, device, meta);
  }

  /** Enregistre l'appareil, ouvre la session et émet les jetons. */
  private async openSession(
    user: UserWithProfile,
    device: DeviceInfo,
    meta: RequestMeta,
  ): Promise<LoginResponse> {
    const result = await this.prisma.$transaction(async (tx) => {
      const dev = await tx.device.upsert({
        where: { userId_installationId: { userId: user.id, installationId: device.installationId } },
        create: { userId: user.id, ...device, lastSeenAt: new Date() },
        update: {
          name: device.name,
          platform: device.platform,
          osVersion: device.osVersion,
          appVersion: device.appVersion,
          lastSeenAt: new Date(),
          revokedAt: null,
        },
        select: { id: true },
      });
      const session = await tx.userSession.create({
        data: {
          userId: user.id,
          deviceId: dev.id,
          ip: meta.ip,
          userAgent: meta.userAgent,
          expiresAt: this.refreshExpiry(),
        },
        select: { id: true },
      });
      const refresh = await this.createRefreshToken(tx, session.id);
      await this.audit.log(
        { action: 'auth.login', actorUserId: user.id, actorDeviceId: dev.id, targetId: session.id, ...meta },
        tx,
      );
      return { deviceId: dev.id, sessionId: session.id, refreshToken: refresh };
    });

    const accessToken = await this.tokens.signAccess({
      userId: user.id,
      sessionId: result.sessionId,
      deviceId: result.deviceId,
    });
    return {
      accessToken,
      accessTokenExpiresIn: this.tokens.accessTtl,
      refreshToken: result.refreshToken,
      sessionId: result.sessionId,
      deviceId: result.deviceId,
      user: toPublicUser(user),
    };
  }

  // ─────────────────────── Rotation du refresh token ───────────────────────

  async refresh(refreshToken: string, meta: RequestMeta): Promise<AuthTokens> {
    const hash = this.tokens.hashOpaque(refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hash },
      select: {
        id: true,
        usedAt: true,
        expiresAt: true,
        session: {
          select: {
            id: true,
            userId: true,
            deviceId: true,
            revokedAt: true,
            expiresAt: true,
            user: { select: { status: true, deletedAt: true } },
          },
        },
      },
    });
    if (!stored) throw new UnauthorizedException(INVALID_REFRESH);
    const { session } = stored;

    // Jeton déjà consommé : vol probable → toute la session est révoquée.
    if (stored.usedAt !== null) {
      await this.revokeSessions([session.id], 'refresh_token_reuse');
      await this.audit.log({
        action: 'auth.refresh_reuse_detected',
        actorUserId: session.userId,
        targetId: session.id,
        ...meta,
      });
      throw new UnauthorizedException(INVALID_REFRESH);
    }

    const now = Date.now();
    if (
      stored.expiresAt.getTime() <= now ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= now ||
      session.user.status !== 'ACTIVE' ||
      session.user.deletedAt !== null
    ) {
      throw new UnauthorizedException(INVALID_REFRESH);
    }

    const next = await this.prisma.$transaction(async (tx) => {
      // Consommation atomique : deux requêtes concurrentes avec le même jeton ne peuvent pas
      // toutes deux réussir.
      const consumed = await tx.refreshToken.updateMany({
        where: { id: stored.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (consumed.count !== 1) return null;
      const { token, id } = await this.createRefreshTokenWithId(tx, session.id);
      await tx.refreshToken.update({ where: { id: stored.id }, data: { replacedById: id } });
      await tx.userSession.update({
        where: { id: session.id },
        data: { lastUsedAt: new Date(), expiresAt: this.refreshExpiry(), ip: meta.ip },
      });
      return token;
    });
    if (next === null) {
      await this.revokeSessions([session.id], 'refresh_token_reuse');
      throw new UnauthorizedException(INVALID_REFRESH);
    }

    const accessToken = await this.tokens.signAccess({
      userId: session.userId,
      sessionId: session.id,
      deviceId: session.deviceId,
    });
    return {
      accessToken,
      accessTokenExpiresIn: this.tokens.accessTtl,
      refreshToken: next,
      sessionId: session.id,
    };
  }

  // ───────────────────────────── Déconnexion ─────────────────────────────

  async logout(userId: string, sessionId: string, meta: RequestMeta): Promise<void> {
    await this.revokeSessions([sessionId], 'logout');
    await this.audit.log({ action: 'auth.logout', actorUserId: userId, targetId: sessionId, ...meta });
  }

  async logoutAll(userId: string, meta: RequestMeta): Promise<number> {
    const sessions = await this.prisma.userSession.findMany({
      where: { userId, revokedAt: null },
      select: { id: true },
    });
    await this.revokeSessions(
      sessions.map((s) => s.id),
      'logout_all',
    );
    await this.audit.log({
      action: 'auth.logout_all',
      actorUserId: userId,
      metadata: { count: sessions.length },
      ...meta,
    });
    return sessions.length;
  }

  // ───────────────────────────── Sessions ─────────────────────────────

  async listSessions(userId: string, currentSessionId: string): Promise<SessionSummary[]> {
    const sessions = await this.prisma.userSession.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      select: {
        id: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
        ip: true,
        device: { select: { id: true, name: true, platform: true, appVersion: true } },
      },
    });
    return sessions.map((s) => ({
      id: s.id,
      current: s.id === currentSessionId,
      createdAt: s.createdAt.toISOString(),
      lastUsedAt: s.lastUsedAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      ip: s.ip,
      device: s.device,
    }));
  }

  async revokeSession(userId: string, sessionId: string, meta: RequestMeta): Promise<void> {
    const session = await this.prisma.userSession.findFirst({
      where: { id: sessionId, userId, revokedAt: null },
      select: { id: true },
    });
    // Même réponse qu'une session inexistante : pas d'information sur les sessions d'autrui.
    if (!session) throw new NotFoundException('Session introuvable');
    await this.revokeSessions([session.id], 'revoked_by_user');
    await this.audit.log({
      action: 'auth.session_revoked',
      actorUserId: userId,
      targetId: session.id,
      ...meta,
    });
  }

  // ─────────────────────── Mot de passe oublié ───────────────────────

  /** Réponse identique que le compte existe ou non (pas d'énumération des adresses). */
  async forgotPassword(email: string, meta: RequestMeta): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, status: true, deletedAt: true },
    });
    if (!user || user.status !== 'ACTIVE' || user.deletedAt) return;

    const { token, hash } = this.tokens.generateOpaque();
    await this.prisma.$transaction([
      // Un seul lien de réinitialisation valide à la fois.
      this.prisma.verificationToken.updateMany({
        where: { userId: user.id, purpose: 'PASSWORD_RESET', usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.verificationToken.create({
        data: {
          userId: user.id,
          purpose: 'PASSWORD_RESET',
          tokenHash: hash,
          expiresAt: new Date(Date.now() + this.env.AUTH_RESET_TOKEN_TTL * 1000),
        },
      }),
    ]);
    await this.audit.log({ action: 'auth.password_reset_requested', actorUserId: user.id, ...meta });
    const minutes = Math.round(this.env.AUTH_RESET_TOKEN_TTL / 60);
    await this.mailer.send({
      to: email,
      subject: 'Réinitialisation de votre mot de passe',
      text:
        `Une réinitialisation du mot de passe de votre compte Mosika-Desk a été demandée.\n\n` +
        `Code de réinitialisation (valable ${minutes} minutes) :\n\n${token}\n\n` +
        `Saisissez-le dans l'application. Si vous n'êtes pas à l'origine de cette demande, ignorez ce message.`,
    });
  }

  async resetPassword(token: string, password: string, meta: RequestMeta): Promise<void> {
    const record = await this.consumeVerificationToken(token, 'PASSWORD_RESET');
    const passwordHash = await this.passwords.hash(password);
    await this.prisma.user.update({ where: { id: record.userId }, data: { passwordHash } });
    // Toutes les sessions existantes sont révoquées après un changement de mot de passe.
    const sessions = await this.prisma.userSession.findMany({
      where: { userId: record.userId, revokedAt: null },
      select: { id: true },
    });
    await this.revokeSessions(
      sessions.map((s) => s.id),
      'password_reset',
    );
    await this.audit.log({ action: 'auth.password_reset', actorUserId: record.userId, ...meta });
  }

  /**
   * Changement depuis le profil : l'ancien mot de passe est vérifié, les AUTRES sessions sont
   * révoquées (celle en cours reste ouverte) et l'utilisateur est prévenu par e-mail.
   */
  async changePassword(
    auth: { userId: string; sessionId: string },
    currentPassword: string,
    newPassword: string,
    meta: RequestMeta,
  ): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.userId },
      select: { email: true, passwordHash: true },
    });
    // 403 et non 401 : l'application ne doit pas prendre un mauvais mot de passe pour une session expirée.
    if (!(await this.passwords.verify(user.passwordHash, currentPassword))) {
      throw new ForbiddenException('Mot de passe actuel incorrect');
    }
    const passwordHash = await this.passwords.hash(newPassword);
    await this.prisma.user.update({ where: { id: auth.userId }, data: { passwordHash } });
    const others = await this.prisma.userSession.findMany({
      where: { userId: auth.userId, revokedAt: null, id: { not: auth.sessionId } },
      select: { id: true },
    });
    await this.revokeSessions(
      others.map((s) => s.id),
      'password_changed',
    );
    await this.audit.log({ action: 'auth.password_changed', actorUserId: auth.userId, ...meta });
    await this.mailer.send({
      to: user.email,
      subject: 'Votre mot de passe a été modifié',
      text:
        `Le mot de passe de votre compte Mosika-Desk vient d'être modifié. Vos autres appareils ont été ` +
        `déconnectés.\n\nSi vous n'êtes pas à l'origine de ce changement, utilisez « Mot de passe oublié » ` +
        `immédiatement pour reprendre la main sur votre compte.`,
    });
  }

  // ─────────────────────── Vérification de l'e-mail ───────────────────────

  async verifyEmail(token: string, meta: RequestMeta): Promise<void> {
    const record = await this.consumeVerificationToken(token, 'EMAIL_VERIFICATION');
    const verifiedAt = new Date();
    await this.prisma.user.update({
      where: { id: record.userId },
      data: { emailVerifiedAt: verifiedAt },
    });
    await this.audit.log({ action: 'auth.email_verified', actorUserId: record.userId, ...meta });
    // Les applications ouvertes de l'utilisateur se mettent à jour sans rechargement.
    this.realtime.toUsers([record.userId], SocketEvent.UserEmailVerified, {
      userId: record.userId,
      verifiedAt: verifiedAt.toISOString(),
    });
  }

  async resendEmailVerification(userId: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, emailVerifiedAt: true },
    });
    if (user.emailVerifiedAt) throw new ConflictException('Adresse e-mail déjà vérifiée');
    await this.sendEmailVerification(userId, user.email);
  }

  // ───────────────────────────── Interne ─────────────────────────────

  private async sendEmailVerification(userId: string, email: string): Promise<void> {
    const { token, hash } = this.tokens.generateOpaque();
    await this.prisma.$transaction([
      this.prisma.verificationToken.updateMany({
        where: { userId, purpose: 'EMAIL_VERIFICATION', usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.verificationToken.create({
        data: {
          userId,
          purpose: 'EMAIL_VERIFICATION',
          tokenHash: hash,
          expiresAt: new Date(Date.now() + this.env.AUTH_EMAIL_TOKEN_TTL * 1000),
        },
      }),
    ]);
    const link = `${this.env.APP_URL}/api/v1/auth/verify-email?token=${encodeURIComponent(token)}`;
    await this.mailer.send({
      to: email,
      subject: 'Confirmez votre adresse e-mail',
      text: `Bienvenue sur Mosika-Desk.\n\nConfirmez votre adresse e-mail en ouvrant ce lien :\n${link}\n`,
    });
  }

  private async consumeVerificationToken(
    token: string,
    purpose: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET',
  ): Promise<{ userId: string }> {
    const tokenHash = this.tokens.hashOpaque(token);
    const consumed = await this.prisma.verificationToken.updateMany({
      where: { tokenHash, purpose, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) throw new UnauthorizedException('Code invalide ou expiré');
    return this.prisma.verificationToken.findUniqueOrThrow({
      where: { tokenHash },
      select: { userId: true },
    });
  }

  /** Révoque des sessions et coupe immédiatement leurs connexions temps réel. */
  async revokeSessions(sessionIds: string[], reason: string): Promise<void> {
    if (sessionIds.length === 0) return;
    await this.prisma.userSession.updateMany({
      where: { id: { in: sessionIds }, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
    this.sessionEvents.sessionsRevoked(sessionIds);
  }

  private refreshExpiry(): Date {
    return new Date(Date.now() + this.env.JWT_REFRESH_EXPIRES_IN * 1000);
  }

  private async createRefreshToken(tx: Tx, sessionId: string): Promise<string> {
    return (await this.createRefreshTokenWithId(tx, sessionId)).token;
  }

  private async createRefreshTokenWithId(tx: Tx, sessionId: string): Promise<{ token: string; id: string }> {
    const { token, hash } = this.tokens.generateOpaque();
    const row = await tx.refreshToken.create({
      data: { sessionId, tokenHash: hash, expiresAt: this.refreshExpiry() },
      select: { id: true },
    });
    return { token, id: row.id };
  }
}
