import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { errors, jwtVerify, SignJWT } from 'jose';
import { ENV, type Env } from '../../config/env';

export const JWT_ISSUER = 'bureau-api';
export const JWT_AUDIENCE = 'bureau-client';

/** Contenu authentifié d'un access token. */
export interface AccessClaims {
  userId: string;
  sessionId: string;
  deviceId: string | null;
}

export interface VerifiedAccess extends AccessClaims {
  /** Expiration de l'access token (ms depuis l'epoch). */
  expiresAt: number;
}

export class InvalidAccessTokenError extends Error {
  constructor(public readonly expired: boolean) {
    super(expired ? 'Access token expiré' : 'Access token invalide');
  }
}

/**
 * - Access token : JWT HS256 court (15 min par défaut), porteur de l'ID de session pour permettre
 *   la révocation immédiate (la session est revérifiée en base à chaque requête).
 * - Jetons opaques (refresh, e-mail, reset) : 256 bits aléatoires ; seul leur HMAC-SHA256 est stocké.
 */
@Injectable()
export class TokenService {
  private readonly accessKey: Uint8Array;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.accessKey = new TextEncoder().encode(env.JWT_ACCESS_SECRET);
  }

  get accessTtl(): number {
    return this.env.JWT_ACCESS_EXPIRES_IN;
  }

  signAccess(claims: AccessClaims): Promise<string> {
    return new SignJWT({ sid: claims.sessionId, did: claims.deviceId })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(claims.userId)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.env.JWT_ACCESS_EXPIRES_IN}s`)
      .sign(this.accessKey);
  }

  async verifyAccess(token: string): Promise<VerifiedAccess> {
    try {
      const { payload } = await jwtVerify(token, this.accessKey, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      if (
        typeof payload.sub !== 'string' ||
        typeof payload['sid'] !== 'string' ||
        typeof payload.exp !== 'number'
      ) {
        throw new InvalidAccessTokenError(false);
      }
      const did = payload['did'];
      return {
        userId: payload.sub,
        sessionId: payload['sid'],
        deviceId: typeof did === 'string' ? did : null,
        expiresAt: payload.exp * 1000,
      };
    } catch (err) {
      if (err instanceof InvalidAccessTokenError) throw err;
      throw new InvalidAccessTokenError(err instanceof errors.JWTExpired);
    }
  }

  /** Génère un jeton opaque et son empreinte à stocker. */
  generateOpaque(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.hashOpaque(token) };
  }

  hashOpaque(token: string): string {
    return createHmac('sha256', this.env.JWT_REFRESH_SECRET).update(token).digest('hex');
  }
}
