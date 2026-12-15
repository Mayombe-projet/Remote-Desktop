import type { MyProfile, updateProfileSchema, UserSummary } from '@bureau/shared';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import type { RequestMeta } from '../../common/request-meta';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { toPublicUser } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { PresenceService } from '../realtime/presence.service';

type UpdateProfile = z.output<typeof updateProfileSchema>;

const SEARCH_LIMIT = 20;

const meSelect = {
  id: true,
  email: true,
  username: true,
  emailVerifiedAt: true,
  createdAt: true,
  profile: { select: { fullName: true, statusMessage: true, presenceStatus: true, locale: true } },
} satisfies Prisma.UserSelect;

const summarySelect = {
  id: true,
  username: true,
  profile: { select: { fullName: true, statusMessage: true } },
} satisfies Prisma.UserSelect;

/** Utilisateurs consultables : actifs et non supprimés. */
const visibleUser = { status: 'ACTIVE', deletedAt: null } satisfies Prisma.UserWhereInput;

@Injectable()
export class UsersService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PresenceService) private readonly presence: PresenceService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async getMe(userId: string): Promise<MyProfile> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: meSelect });
    if (!user) throw new NotFoundException('Utilisateur introuvable');
    return {
      ...toPublicUser(user),
      statusMessage: user.profile?.statusMessage ?? null,
      presenceStatus: user.profile?.presenceStatus ?? 'AVAILABLE',
      locale: user.profile?.locale === 'en' ? 'en' : 'fr',
    };
  }

  async updateMe(userId: string, data: UpdateProfile, meta: RequestMeta): Promise<MyProfile> {
    const before = await this.getMe(userId);
    await this.prisma.userProfile.update({
      where: { userId },
      data: {
        ...(data.fullName !== undefined ? { fullName: data.fullName } : {}),
        ...(data.statusMessage !== undefined ? { statusMessage: data.statusMessage } : {}),
        ...(data.presenceStatus !== undefined ? { presenceStatus: data.presenceStatus } : {}),
        ...(data.locale !== undefined ? { locale: data.locale } : {}),
      },
    });
    await this.audit.log({
      action: 'user.profile_updated',
      actorUserId: userId,
      metadata: { fields: Object.keys(data).filter((k) => data[k as keyof UpdateProfile] !== undefined) },
      ...meta,
    });
    if (data.presenceStatus !== undefined) {
      await this.presence.statusChanged(userId, before.presenceStatus, data.presenceStatus);
    }
    return this.getMe(userId);
  }

  /** Fiche d'un autre utilisateur ; 404 s'il n'existe pas, est désactivé ou supprimé. */
  async getById(viewerId: string, userId: string): Promise<UserSummary> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, ...visibleUser },
      select: summarySelect,
    });
    if (!user) throw new NotFoundException('Utilisateur introuvable');
    return this.toSummary(viewerId, user);
  }

  /**
   * Recherche par préfixe de nom d'utilisateur ou fragment de nom complet. L'adresse e-mail n'est
   * jamais un critère de recherche (pas de découverte des adresses).
   */
  async search(viewerId: string, q: string): Promise<UserSummary[]> {
    const users = await this.prisma.user.findMany({
      where: {
        ...visibleUser,
        id: { not: viewerId },
        OR: [
          { username: { startsWith: q.toLowerCase() } },
          { profile: { fullName: { contains: q, mode: 'insensitive' } } },
        ],
      },
      orderBy: { username: 'asc' },
      take: SEARCH_LIMIT,
      select: summarySelect,
    });
    return Promise.all(users.map((u) => this.toSummary(viewerId, u)));
  }

  private async toSummary(
    viewerId: string,
    user: Prisma.UserGetPayload<{ select: typeof summarySelect }>,
  ): Promise<UserSummary> {
    return {
      id: user.id,
      username: user.username,
      fullName: user.profile?.fullName ?? user.username,
      statusMessage: user.profile?.statusMessage ?? null,
      presence: await this.presence.viewFor(viewerId, user.id),
    };
  }
}
