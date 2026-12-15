import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** Métadonnées de la requête utilisées pour l'audit et la gestion des sessions. */
export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

export function readRequestMeta(req: Request): RequestMeta {
  const ua = req.headers['user-agent'];
  return {
    ip: req.ip ? req.ip.slice(0, 45) : null,
    userAgent: typeof ua === 'string' ? ua.slice(0, 256) : null,
  };
}

export const ReqMeta = createParamDecorator((_data: unknown, ctx: ExecutionContext): RequestMeta =>
  readRequestMeta(ctx.switchToHttp().getRequest<Request>()),
);
