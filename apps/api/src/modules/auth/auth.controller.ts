import {
  forgotPasswordSchema,
  loginSchema,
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
import type { AuthContext } from './session-validator';

const MINUTE = 60_000;
const limit = (count: number) => Throttle({ default: { limit: count, ttl: MINUTE } });

/** Routes d'authentification — documentées dans docs/API.md. */
@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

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
