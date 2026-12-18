import { createHash, randomUUID } from 'node:crypto';
import {
  AVATAR_MAX_BYTES,
  type AvatarImage,
  type AvatarUpload,
  type MyProfile,
  type updateProfileSchema,
  type UserSummary,
} from '@bureau/shared';
import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import type { RequestMeta } from '../../common/request-meta';
import { ENV, type Env } from '../../config/env';
import { detectKind } from '../files/content-inspector';
import { OBJECT_STORAGE, type ObjectStorage } from '../files/object-storage';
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
  profile: {
    select: { fullName: true, avatarFileId: true, statusMessage: true, presenceStatus: true, locale: true },
  },
} satisfies Prisma.UserSelect;

const summarySelect = {
  id: true,
  username: true,
  profile: { select: { fullName: true, avatarFileId: true, statusMessage: true } },
} satisfies Prisma.UserSelect;

/** Utilisateurs consultables : actifs et non supprimés. */
const visibleUser = { status: 'ACTIVE', deletedAt: null } satisfies Prisma.UserWhereInput;

@Injectable()
export class UsersService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PresenceService) private readonly presence: PresenceService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private readonly logger = new Logger(UsersService.name);

  // ───────────────────────────── Photo de profil ─────────────────────────────

  /**
   * Remplace la photo de profil. Le contenu réel doit correspondre au type déclaré (signature du
   * fichier) ; l'ancienne photo est supprimée du stockage une fois la nouvelle enregistrée.
   */
  async setAvatar(userId: string, upload: AvatarUpload, meta: RequestMeta): Promise<MyProfile> {
    const bytes = new Uint8Array(Buffer.from(upload.data, 'base64'));
    if (bytes.length === 0 || bytes.length > AVATAR_MAX_BYTES) {
      throw new BadRequestException('Image trop lourde (64 Kio maximum)');
    }
    const kind = detectKind(bytes);
    const expected = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' }[upload.contentType];
    if (kind !== expected) throw new BadRequestException('Le contenu ne correspond pas à une image valide');

    const fileId = randomUUID();
    const objectKey = `avatars/${userId}/${fileId}`;
    await this.storage.put(objectKey, bytes, upload.contentType);

    const previous = await this.prisma.$transaction(async (tx) => {
      const profile = await tx.userProfile.findUniqueOrThrow({
        where: { userId },
        select: { avatar: { select: { id: true, objectKey: true } } },
      });
      await tx.file.create({
        data: {
          id: fileId,
          ownerId: userId,
          bucket: this.env.S3_BUCKET,
          objectKey,
          originalName: `photo-de-profil.${expected === 'jpeg' ? 'jpg' : expected}`,
          displayName: 'Photo de profil',
          mimeType: upload.contentType,
          sizeBytes: BigInt(bytes.length),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          status: 'READY',
        },
      });
      await tx.userProfile.update({ where: { userId }, data: { avatarFileId: fileId } });
      if (profile.avatar) await tx.file.delete({ where: { id: profile.avatar.id } });
      return profile.avatar;
    });
    if (previous) await this.deleteObject(previous.objectKey);

    await this.audit.log({ action: 'user.avatar_updated', actorUserId: userId, ...meta });
    return this.getMe(userId);
  }

  async removeAvatar(userId: string, meta: RequestMeta): Promise<MyProfile> {
    const previous = await this.prisma.$transaction(async (tx) => {
      const profile = await tx.userProfile.findUniqueOrThrow({
        where: { userId },
        select: { avatar: { select: { id: true, objectKey: true } } },
      });
      if (!profile.avatar) return null;
      await tx.userProfile.update({ where: { userId }, data: { avatarFileId: null } });
      await tx.file.delete({ where: { id: profile.avatar.id } });
      return profile.avatar;
    });
    if (previous) {
      await this.deleteObject(previous.objectKey);
      await this.audit.log({ action: 'user.avatar_removed', actorUserId: userId, ...meta });
    }
    return this.getMe(userId);
  }

  /**
   * Photo d'un utilisateur visible. `avatarId` doit être la photo actuelle : une ancienne référence
   * renvoie 404 (le client recharge alors la fiche).
   */
  async getAvatar(userId: string, avatarId: string): Promise<AvatarImage> {
    const profile = await this.prisma.userProfile.findFirst({
      where: { userId, avatarFileId: avatarId, user: visibleUser },
      select: { avatar: { select: { objectKey: true, mimeType: true } } },
    });
    const avatar = profile?.avatar;
    if (!avatar) throw new NotFoundException('Photo introuvable');
    const bytes = await this.storage.get(avatar.objectKey);
    if (!bytes) throw new NotFoundException('Photo introuvable');
    return {
      contentType: avatar.mimeType as AvatarImage['contentType'],
      data: Buffer.from(bytes).toString('base64'),
    };
  }

  /** Suppression best effort : un objet orphelin ne doit pas faire échouer la requête. */
  private async deleteObject(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (err) {
      this.logger.warn(`Ancienne photo non supprimée du stockage (${key}) : ${String(err)}`);
    }
  }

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
  /**
   * Accueil, « En ligne » : uniquement mes contacts (conversations, groupes, listes de confiance)
   * connectés en ce moment ; jamais les autres utilisateurs de la plateforme.
   */
  async onlineContacts(viewerId: string): Promise<UserSummary[]> {
    const ids = await this.presence.onlineAmong(await this.presence.related(viewerId));
    if (ids.length === 0) return [];
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids }, ...visibleUser },
      select: summarySelect,
    });
    const list = await Promise.all(users.map((u) => this.toSummary(viewerId, u)));
    return list.sort((a, b) => a.fullName.localeCompare(b.fullName, 'fr'));
  }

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
      avatarId: user.profile?.avatarFileId ?? null,
      statusMessage: user.profile?.statusMessage ?? null,
      presence: await this.presence.viewFor(viewerId, user.id),
    };
  }
}
