import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { InvalidAccessTokenError, TokenService, type VerifiedAccess } from './token.service';

export type AuthContext = VerifiedAccess;

/**
 * Authentifie un access token : signature + expiration (JWT), puis état de la session et du compte
 * en base. Utilisé par le guard HTTP et par la passerelle Socket.IO — une seule implémentation.
 */
@Injectable()
export class SessionValidator {
  constructor(
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async authenticate(accessToken: string): Promise<AuthContext> {
    const claims = await this.tokens.verifyAccess(accessToken);
    const session = await this.prisma.userSession.findUnique({
      where: { id: claims.sessionId },
      select: {
        userId: true,
        revokedAt: true,
        expiresAt: true,
        user: { select: { status: true, deletedAt: true } },
      },
    });
    if (
      !session ||
      session.userId !== claims.userId ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= Date.now() ||
      session.user.status !== 'ACTIVE' ||
      session.user.deletedAt !== null
    ) {
      throw new InvalidAccessTokenError(false);
    }
    return claims;
  }
}
