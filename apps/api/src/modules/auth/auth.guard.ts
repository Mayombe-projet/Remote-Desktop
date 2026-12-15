import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { type AuthContext, SessionValidator } from './session-validator';
import { InvalidAccessTokenError } from './token.service';

const IS_PUBLIC = 'auth:public';
/** Marque une route comme accessible sans authentification. Tout le reste est protégé par défaut. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

type AuthedRequest = Request & { auth?: AuthContext };

/** Guard global : `Authorization: Bearer <access token>` obligatoire hors routes @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionValidator) private readonly sessions: SessionValidator,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    // Socket.IO : l'authentification est imposée au handshake (RealtimeGateway), pour chaque connexion.
    if (ctx.getType() !== 'http') return true;
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
    if (!token) throw new UnauthorizedException('Authentification requise');

    try {
      req.auth = await this.sessions.authenticate(token);
    } catch (err) {
      if (err instanceof InvalidAccessTokenError) {
        throw new UnauthorizedException(err.expired ? 'Session expirée' : 'Authentification invalide');
      }
      throw err;
    }
    return true;
  }
}

/** Injecte le contexte d'authentification de la requête courante. */
export const CurrentAuth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  const auth = ctx.switchToHttp().getRequest<AuthedRequest>().auth;
  if (!auth) throw new UnauthorizedException('Authentification requise');
  return auth;
});
