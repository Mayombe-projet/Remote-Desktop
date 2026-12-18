import { randomUUID } from 'node:crypto';
import {
  type completeUploadSchema,
  type FileInfo,
  type FilePermissionInfo,
  type FileSharedEvent,
  MAX_TRUSTED_PEOPLE,
  PREVIEWABLE_IMAGE_TYPES,
  type shareFileSchema,
  type startUploadSchema,
  type TrustedPerson,
  type UploadPlan,
  SocketEvent,
} from '@bureau/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { z } from 'zod';
import type { RequestMeta } from '../../common/request-meta';
import { ENV, type Env } from '../../config/env';
import { AuditService } from '../audit/audit.service';
import { TokenService } from '../auth/token.service';
import { ChatAccess } from '../chat/chat-access';
import { toUserRef, userRefSelect } from '../chat/chat-mapper';
import { RealtimeServer } from '../realtime/realtime-server';
import { PrismaService } from '../prisma/prisma.service';
import { INSPECT_BYTES, inspect } from './content-inspector';
import { FileAccess, type FileRow, fileSelect, readableBy, toFileInfo } from './file-access';
import { OBJECT_STORAGE, type ObjectStorage } from './object-storage';

type StartInput = z.output<typeof startUploadSchema>;
type CompleteInput = z.output<typeof completeUploadSchema>;
type ShareInput = z.output<typeof shareFileSchema>;

/** Uploads non finalisés au-delà de ce délai : abandonnés et nettoyés. */
export const PENDING_TTL_MS = 24 * 3600 * 1000;
const CLEANUP_INTERVAL_MS = 3600 * 1000;
const MAX_PARTS = 10_000;

@Injectable()
export class FilesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Files');
  private cleanupTimer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(FileAccess) private readonly access: FileAccess,
    @Inject(ChatAccess) private readonly chat: ChatAccess,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
  ) {}

  onModuleInit(): void {
    this.cleanupTimer = setInterval(() => {
      this.cleanupPending(new Date(Date.now() - PENDING_TTL_MS)).catch((err: unknown) =>
        this.logger.error('Nettoyage des uploads abandonnés', err instanceof Error ? err.stack : err),
      );
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  // ───────────────────────────── Dépôt ─────────────────────────────

  /**
   * Prépare un dépôt : le fichier est créé à l'état PENDING et le client reçoit des URLs présignées
   * à courte durée de vie pour déposer le contenu directement sur le stockage.
   */
  async startUpload(
    userId: string,
    input: StartInput,
  ): Promise<{ file: FileInfo; upload: UploadPlan; expiresAt: string }> {
    if (input.sizeBytes > this.env.FILE_MAX_SIZE) {
      throw new PayloadTooLargeException(
        `Fichier trop volumineux (maximum ${this.env.FILE_MAX_SIZE} octets)`,
      );
    }
    const multipart = input.sizeBytes > this.env.FILE_MULTIPART_THRESHOLD;
    const partCount = Math.ceil(input.sizeBytes / this.env.FILE_PART_SIZE);
    if (multipart && partCount > MAX_PARTS) throw new PayloadTooLargeException('Fichier trop volumineux');

    const objectKey = `files/${userId}/${randomUUID()}`;
    const uploadId = multipart ? await this.storage.createMultipart(objectKey, input.mimeType) : null;
    const file = await this.prisma.file.create({
      data: {
        ownerId: userId,
        bucket: this.storage.bucket,
        objectKey,
        originalName: input.name,
        displayName: input.name,
        mimeType: input.mimeType,
        sizeBytes: BigInt(input.sizeBytes),
        status: 'PENDING',
        uploadId,
      },
      select: fileSelect,
    });

    const ttl = this.env.S3_PRESIGN_EXPIRES_IN;
    let upload: UploadPlan;
    if (uploadId) {
      const parts = await Promise.all(
        Array.from({ length: partCount }, async (_, i) => ({
          partNumber: i + 1,
          url: await this.storage.presignPart(objectKey, uploadId, i + 1, ttl),
        })),
      );
      upload = { kind: 'multipart', partSize: this.env.FILE_PART_SIZE, parts };
    } else {
      upload = { kind: 'single', ...(await this.storage.presignPut(objectKey, input.mimeType, ttl)) };
    }
    return {
      file: toFileInfo(file, userId),
      upload,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    };
  }

  /**
   * Finalise un dépôt : assemblage multipart, contrôle de la taille réelle puis du contenu (signature).
   * Un contenu refusé est supprimé du stockage et le fichier passe en QUARANTINED.
   */
  async completeUpload(
    userId: string,
    fileId: string,
    input: CompleteInput,
    meta: RequestMeta,
  ): Promise<FileInfo> {
    const file = await this.access.requireOwned(userId, fileId);
    if (file.status !== 'PENDING') throw new ConflictException('Ce dépôt est déjà finalisé');

    if (file.uploadId) {
      const expected = Math.ceil(Number(file.sizeBytes) / this.env.FILE_PART_SIZE);
      const parts = input.parts ?? [];
      const numbers = new Set(parts.map((p) => p.partNumber));
      if (
        parts.length !== expected ||
        numbers.size !== expected ||
        ![...numbers].every((n) => n >= 1 && n <= expected)
      ) {
        throw new BadRequestException(`${expected} parties attendues`);
      }
      try {
        await this.storage.completeMultipart(file.objectKey, file.uploadId, parts);
      } catch {
        throw new BadRequestException('Parties manquantes ou invalides');
      }
    }

    const size = await this.storage.size(file.objectKey);
    if (size === null) throw new BadRequestException('Contenu non déposé');
    if (size !== Number(file.sizeBytes)) return this.quarantine(file, userId, 'size_mismatch', meta);

    const verdict = inspect(await this.storage.readHead(file.objectKey, INSPECT_BYTES), file.mimeType);
    if (!verdict.ok) return this.quarantine(file, userId, verdict.reason, meta);

    const ready = await this.prisma.file.update({
      where: { id: file.id },
      data: { status: 'READY', uploadId: null },
      select: fileSelect,
    });
    return toFileInfo(ready, userId);
  }

  /** Annule un dépôt en cours, ou supprime un fichier. */
  async remove(userId: string, fileId: string, meta: RequestMeta): Promise<void> {
    const file = await this.access.requireOwned(userId, fileId);
    await this.discardObject(file);
    await this.prisma.file.update({
      where: { id: file.id },
      data: { status: 'DELETED', deletedAt: new Date(), uploadId: null },
    });
    await this.prisma.fileShare.updateMany({
      where: { fileId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.audit.log({
      action: 'file.deleted',
      actorUserId: userId,
      targetType: 'file',
      targetId: fileId,
      ...meta,
    });
  }

  // ───────────────────────────── Lecture ─────────────────────────────

  async list(userId: string, scope: 'mine' | 'shared'): Promise<FileInfo[]> {
    const where =
      scope === 'mine'
        ? // Les photos de profil sont des fichiers du compte, mais pas des documents de l'utilisateur.
          { ownerId: userId, status: 'READY' as const, deletedAt: null, avatarOf: null }
        : { AND: [readableBy(userId), { ownerId: { not: userId } }] };
    const files = await this.prisma.file.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: fileSelect,
    });
    return files.map((f) => toFileInfo(f, userId));
  }

  async get(userId: string, fileId: string): Promise<FileInfo> {
    return toFileInfo(await this.access.requireReadable(userId, fileId), userId);
  }

  /** URL de téléchargement à courte durée de vie ; l'aperçu « inline » est réservé aux images sûres. */
  async downloadUrl(
    userId: string,
    fileId: string,
    inline: boolean,
  ): Promise<{ url: string; expiresAt: string }> {
    const file = await this.access.requireReadable(userId, fileId);
    const previewable = (PREVIEWABLE_IMAGE_TYPES as readonly string[]).includes(file.mimeType);
    if (inline && !previewable) throw new BadRequestException('Aperçu indisponible pour ce type de fichier');
    return this.presignDownload(file, inline);
  }

  async rename(userId: string, fileId: string, displayName: string): Promise<FileInfo> {
    const file = await this.access.requireOwned(userId, fileId);
    if (file.status !== 'READY') throw new ConflictException('Fichier indisponible');
    const updated = await this.prisma.file.update({
      where: { id: fileId },
      data: { displayName },
      select: fileSelect,
    });
    return toFileInfo(updated, userId);
  }

  // ───────────────────────────── Partage ─────────────────────────────

  async share(
    userId: string,
    fileId: string,
    target: ShareInput,
    meta: RequestMeta,
  ): Promise<FilePermissionInfo> {
    const file = await this.access.requireOwned(userId, fileId);
    if (file.status !== 'READY') throw new ConflictException('Fichier indisponible');
    let permissionId: string;
    if ('userId' in target) {
      if (target.userId === userId)
        throw new BadRequestException('Vous êtes déjà propriétaire de ce fichier');
      const user = await this.prisma.user.findFirst({
        where: { id: target.userId, status: 'ACTIVE', deletedAt: null },
      });
      if (!user) throw new BadRequestException('Utilisateur introuvable');
      // Partage direct : uniquement avec une personne de confiance (jamais avec un inconnu).
      const trusted = await this.prisma.fileTrust.findUnique({
        where: { ownerId_trustedUserId: { ownerId: userId, trustedUserId: target.userId } },
      });
      if (!trusted) {
        throw new ForbiddenException('Ajoutez d’abord cette personne à vos personnes de confiance');
      }
      const p = await this.prisma.filePermission.upsert({
        where: { fileId_granteeUserId: { fileId, granteeUserId: target.userId } },
        create: { fileId, granteeUserId: target.userId, grantedById: userId },
        update: {},
        select: { id: true },
      });
      permissionId = p.id;
    } else {
      // On ne partage qu'avec une conversation dont on est soi-même membre.
      await this.chat.requireMember(userId, target.conversationId);
      const p = await this.prisma.filePermission.upsert({
        where: { fileId_granteeConversationId: { fileId, granteeConversationId: target.conversationId } },
        create: { fileId, granteeConversationId: target.conversationId, grantedById: userId },
        update: {},
        select: { id: true },
      });
      permissionId = p.id;
    }
    await this.audit.log({
      action: 'file.shared',
      actorUserId: userId,
      targetType: 'file',
      targetId: fileId,
      metadata: target,
      ...meta,
    });
    const all = await this.listPermissions(userId, fileId);
    const created = all.find((p) => p.id === permissionId);
    if (!created) throw new NotFoundException('Partage introuvable');
    await this.notifyShared(userId, file, target);
    return created;
  }

  /** Prévient en temps réel le(s) destinataire(s) d'un nouveau partage (jamais le propriétaire). */
  private async notifyShared(ownerId: string, file: FileRow, target: ShareInput): Promise<void> {
    const owner = await this.prisma.user.findUnique({ where: { id: ownerId }, select: userRefSelect });
    if (!owner) return;
    let recipients: string[];
    let conversation: FileSharedEvent['conversation'] = null;
    if ('userId' in target) recipients = [target.userId];
    else {
      const conv = await this.prisma.conversation.findUnique({
        where: { id: target.conversationId },
        select: { id: true, title: true, members: { where: { leftAt: null }, select: { userId: true } } },
      });
      if (!conv) return;
      recipients = conv.members.map((m) => m.userId).filter((id) => id !== ownerId);
      conversation = { id: conv.id, title: conv.title ?? 'Conversation privée' };
    }
    const payload: FileSharedEvent = {
      file: {
        id: file.id,
        displayName: file.displayName,
        mimeType: file.mimeType,
        sizeBytes: Number(file.sizeBytes),
      },
      sharedBy: toUserRef(owner),
      conversation,
    };
    this.realtime.toUsers(recipients, SocketEvent.FileShared, payload);
  }

  async listPermissions(userId: string, fileId: string): Promise<FilePermissionInfo[]> {
    await this.access.requireOwned(userId, fileId);
    const rows = await this.prisma.filePermission.findMany({
      where: { fileId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        createdAt: true,
        granteeUser: { select: { id: true, username: true, profile: { select: { fullName: true } } } },
        granteeConversation: { select: { id: true, title: true, type: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      user: r.granteeUser
        ? {
            id: r.granteeUser.id,
            username: r.granteeUser.username,
            fullName: r.granteeUser.profile?.fullName ?? r.granteeUser.username,
          }
        : null,
      conversation: r.granteeConversation
        ? { id: r.granteeConversation.id, title: r.granteeConversation.title ?? 'Conversation privée' }
        : null,
    }));
  }

  async unshare(userId: string, fileId: string, permissionId: string, meta: RequestMeta): Promise<void> {
    await this.access.requireOwned(userId, fileId);
    const deleted = await this.prisma.filePermission.deleteMany({ where: { id: permissionId, fileId } });
    if (deleted.count === 0) throw new NotFoundException('Partage introuvable');
    await this.audit.log({
      action: 'file.unshared',
      actorUserId: userId,
      targetType: 'file',
      targetId: fileId,
      ...meta,
    });
  }

  // ─────────────────────────── Personnes de confiance ───────────────────────────

  async trusted(ownerId: string): Promise<TrustedPerson[]> {
    const rows = await this.prisma.fileTrust.findMany({
      where: { ownerId, trusted: { status: 'ACTIVE', deletedAt: null } },
      include: { trusted: { select: userRefSelect } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({ ...toUserRef(r.trusted), addedAt: r.createdAt.toISOString() }));
  }

  /**
   * Ajoute une personne de confiance pour mes fichiers : seulement quelqu'un que je connais déjà
   * dans l'application (conversation active commune).
   */
  async trust(userId: string, trustedUserId: string, meta: RequestMeta): Promise<TrustedPerson[]> {
    if (trustedUserId === userId) throw new BadRequestException('Vous avez déjà accès à vos fichiers');
    const known = await this.prisma.user.findFirst({
      where: {
        id: trustedUserId,
        status: 'ACTIVE',
        deletedAt: null,
        memberships: {
          some: {
            leftAt: null,
            conversation: { deletedAt: null, members: { some: { userId, leftAt: null } } },
          },
        },
      },
      select: { id: true },
    });
    if (!known) throw new NotFoundException('Personne introuvable parmi vos contacts');
    const count = await this.prisma.fileTrust.count({ where: { ownerId: userId } });
    if (count >= MAX_TRUSTED_PEOPLE) {
      throw new ConflictException(`Au plus ${MAX_TRUSTED_PEOPLE} personnes de confiance`);
    }
    await this.prisma.fileTrust.upsert({
      where: { ownerId_trustedUserId: { ownerId: userId, trustedUserId } },
      create: { ownerId: userId, trustedUserId },
      update: {},
    });
    await this.audit.log({
      action: 'file.trust_added',
      actorUserId: userId,
      targetType: 'user',
      targetId: trustedUserId,
      ...meta,
    });
    return this.trusted(userId);
  }

  /** Retire la confiance : tous mes partages directs avec cette personne sont aussitôt retirés. */
  async untrust(userId: string, trustedUserId: string, meta: RequestMeta): Promise<TrustedPerson[]> {
    const removed = await this.prisma.fileTrust.deleteMany({ where: { ownerId: userId, trustedUserId } });
    if (removed.count > 0) {
      const revoked = await this.prisma.filePermission.deleteMany({
        where: { granteeUserId: trustedUserId, file: { ownerId: userId } },
      });
      await this.audit.log({
        action: 'file.trust_removed',
        actorUserId: userId,
        targetType: 'user',
        targetId: trustedUserId,
        metadata: { sharesRevoked: revoked.count },
        ...meta,
      });
    }
    return this.trusted(userId);
  }

  // ───────────────────────────── Maintenance ─────────────────────────────

  /** Supprime les dépôts jamais finalisés avant `before` (et leurs parties sur le stockage). */
  async cleanupPending(before: Date): Promise<number> {
    const stale = await this.prisma.file.findMany({
      where: { status: 'PENDING', createdAt: { lt: before } },
      select: fileSelect,
      take: 500,
    });
    for (const file of stale) {
      await this.discardObject(file).catch(() => undefined);
      await this.prisma.file.update({
        where: { id: file.id },
        data: { status: 'DELETED', deletedAt: new Date(), uploadId: null },
      });
    }
    if (stale.length > 0) this.logger.log(`${stale.length} dépôt(s) abandonné(s) nettoyé(s)`);
    return stale.length;
  }

  // ───────────────────────────── Interne ─────────────────────────────

  private async quarantine(
    file: FileRow,
    userId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<FileInfo> {
    await this.storage.delete(file.objectKey);
    const updated = await this.prisma.file.update({
      where: { id: file.id },
      data: { status: 'QUARANTINED', uploadId: null },
      select: fileSelect,
    });
    await this.audit.log({
      action: 'file.quarantined',
      actorUserId: userId,
      targetType: 'file',
      targetId: file.id,
      metadata: { reason, declaredMime: file.mimeType },
      ...meta,
    });
    return toFileInfo(updated, userId);
  }

  private async discardObject(file: FileRow): Promise<void> {
    if (file.uploadId)
      await this.storage.abortMultipart(file.objectKey, file.uploadId).catch(() => undefined);
    await this.storage.delete(file.objectKey);
  }

  private async presignDownload(file: FileRow, inline: boolean) {
    const ttl = this.env.S3_PRESIGN_EXPIRES_IN;
    const url = await this.storage.presignGet(file.objectKey, ttl, {
      fileName: file.displayName,
      // Hors aperçu d'image, toujours un flux binaire : jamais interprété par un navigateur.
      contentType: inline ? file.mimeType : 'application/octet-stream',
      inline,
    });
    return { url, expiresAt: new Date(Date.now() + ttl * 1000).toISOString() };
  }
}
