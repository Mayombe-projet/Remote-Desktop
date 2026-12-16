import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  mfaChallengeRefSchema,
  mfaCodeSchema,
  mfaPasswordSchema,
  mfaVerifySchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '@bureau/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpException,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { type RequestMeta, ReqMeta } from '../../common/request-meta';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentAuth, Public } from './auth.guard';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';
import type { AuthContext } from './session-validator';

const MINUTE = 60_000;
const limit = (count: number) => Throttle({ default: { limit: count, ttl: MINUTE } });

/** Routes d'authentification — documentées dans docs/API.md. */
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(MfaService) private readonly mfa: MfaService,
  ) {}

  @Public()
  @limit(5)
  @Post('register')
  async register(
    @Body(new ZodValidationPipe(registerSchema)) body: z.output<typeof registerSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { user: await this.auth.register(body, meta) };
  }

  @Public()
  @limit(10)
  @Post('login')
  @HttpCode(200)
  login(
    @Body(new ZodValidationPipe(loginSchema)) body: z.output<typeof loginSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.auth.login(body.identifier, body.password, body.device, meta);
  }

  /** Seconde étape d'une connexion protégée par la double authentification. */
  @Public()
  @limit(10)
  @Post('login/mfa')
  @HttpCode(200)
  loginMfa(
    @Body(new ZodValidationPipe(mfaVerifySchema)) body: z.output<typeof mfaVerifySchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.auth.completeMfaLogin(body.challengeId, body.method, body.code, meta);
  }

  @Public()
  @limit(5)
  @Post('login/mfa/email')
  @HttpCode(204)
  async loginMfaEmail(
    @Body(new ZodValidationPipe(mfaChallengeRefSchema)) body: z.output<typeof mfaChallengeRefSchema>,
  ): Promise<void> {
    await this.mfa.sendLoginEmailCode(body.challengeId);
  }

  // ── Réglages de la double authentification (utilisateur connecté) ──

  @Get('mfa')
  async mfaStatus(@CurrentAuth() auth: AuthContext) {
    return { status: await this.mfa.status(auth.userId) };
  }

  @limit(10)
  @Post('mfa/totp/setup')
  @HttpCode(200)
  async totpSetup(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaPasswordSchema)) body: z.output<typeof mfaPasswordSchema>,
  ) {
    return { setup: await this.mfa.startTotpSetup(auth.userId, body.password) };
  }

  @limit(10)
  @Post('mfa/totp/enable')
  @HttpCode(200)
  totpEnable(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaCodeSchema)) body: z.output<typeof mfaCodeSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.mfa.enableTotp(auth.userId, body.code, meta);
  }

  @limit(10)
  @Post('mfa/totp/disable')
  @HttpCode(200)
  async totpDisable(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaPasswordSchema)) body: z.output<typeof mfaPasswordSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { status: await this.mfa.disableTotp(auth.userId, body.password, meta) };
  }

  @limit(5)
  @Post('mfa/email/setup')
  @HttpCode(204)
  async emailSetup(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaPasswordSchema)) body: z.output<typeof mfaPasswordSchema>,
  ): Promise<void> {
    await this.mfa.startEmailSetup(auth.userId, body.password);
  }

  @limit(10)
  @Post('mfa/email/enable')
  @HttpCode(200)
  emailEnable(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaCodeSchema)) body: z.output<typeof mfaCodeSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.mfa.enableEmail(auth.userId, body.code, meta);
  }

  @limit(10)
  @Post('mfa/email/disable')
  @HttpCode(200)
  async emailDisable(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaPasswordSchema)) body: z.output<typeof mfaPasswordSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { status: await this.mfa.disableEmail(auth.userId, body.password, meta) };
  }

  @limit(5)
  @Post('mfa/recovery-codes')
  @HttpCode(200)
  async recoveryCodes(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaPasswordSchema)) body: z.output<typeof mfaPasswordSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { recoveryCodes: await this.mfa.regenerateRecoveryCodes(auth.userId, body.password, meta) };
  }

  @Public()
  @limit(30)
  @Post('refresh')
  @HttpCode(200)
  refresh(
    @Body(new ZodValidationPipe(refreshSchema)) body: z.output<typeof refreshSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.auth.refresh(body.refreshToken, meta);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentAuth() auth: AuthContext, @ReqMeta() meta: RequestMeta): Promise<void> {
    await this.auth.logout(auth.userId, auth.sessionId, meta);
  }

  @Post('logout-all')
  @HttpCode(200)
  async logoutAll(@CurrentAuth() auth: AuthContext, @ReqMeta() meta: RequestMeta) {
    return { revoked: await this.auth.logoutAll(auth.userId, meta) };
  }

  @Get('sessions')
  async sessions(@CurrentAuth() auth: AuthContext) {
    return { sessions: await this.auth.listSessions(auth.userId, auth.sessionId) };
  }

  @Delete('sessions/:sessionId')
  @HttpCode(204)
  async revokeSession(
    @CurrentAuth() auth: AuthContext,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.auth.revokeSession(auth.userId, sessionId, meta);
  }

  @Public()
  @limit(3)
  @Post('forgot-password')
  @HttpCode(202)
  async forgotPassword(
    @Body(new ZodValidationPipe(forgotPasswordSchema)) body: z.output<typeof forgotPasswordSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.auth.forgotPassword(body.email, meta);
    return { message: 'Si un compte correspond à cette adresse, un e-mail a été envoyé.' };
  }

  @limit(10)
  @Post('change-password')
  @HttpCode(204)
  async changePassword(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(changePasswordSchema)) body: z.output<typeof changePasswordSchema>,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.auth.changePassword(auth, body.currentPassword, body.newPassword, meta);
  }

  @Public()
  @limit(10)
  @Post('reset-password')
  @HttpCode(204)
  async resetPassword(
    @Body(new ZodValidationPipe(resetPasswordSchema)) body: z.output<typeof resetPasswordSchema>,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.auth.resetPassword(body.token, body.password, meta);
  }

  @Public()
  @limit(10)
  @Post('verify-email')
  @HttpCode(204)
  async verifyEmail(
    @Body(new ZodValidationPipe(verifyEmailSchema)) body: z.output<typeof verifyEmailSchema>,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.auth.verifyEmail(body.token, meta);
  }

  /** Cible du lien envoyé par e-mail : renvoie une page HTML statique (aucune donnée injectée). */
  @Public()
  @limit(10)
  @Get('verify-email')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
  async verifyEmailLink(@Query('token') token: unknown, @ReqMeta() meta: RequestMeta): Promise<string> {
    const parsed = verifyEmailSchema.safeParse({ token });
    if (!parsed.success) return page('Lien invalide', 'Ce lien de vérification est incomplet.');
    try {
      await this.auth.verifyEmail(parsed.data.token, meta);
      return page('Adresse confirmée', 'Votre adresse e-mail est vérifiée. Vous pouvez fermer cette page.');
    } catch (err) {
      if (err instanceof HttpException) {
        return page('Lien expiré', 'Ce lien est invalide ou a déjà été utilisé. Demandez-en un nouveau.');
      }
      throw err;
    }
  }

  @limit(3)
  @Post('verify-email/resend')
  @HttpCode(202)
  async resendVerification(@CurrentAuth() auth: AuthContext) {
    await this.auth.resendEmailVerification(auth.userId);
    return { message: 'E-mail de vérification envoyé.' };
  }
}

function page(title: string, message: string): string {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${title}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 16px">
<h1 style="font-size:1.4rem">${title}</h1><p>${message}</p></body></html>`;
}
