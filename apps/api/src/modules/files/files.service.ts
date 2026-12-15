import { randomUUID } from 'node:crypto';
import {
  type completeUploadSchema,
  type createLinkSchema,
  type FileInfo,
  type FileLinkInfo,
  type FilePermissionInfo,
  PREVIEWABLE_IMAGE_TYPES,
  type shareFileSchema,
  type startUploadSchema,
  type UploadPlan,
} from '@bureau/shared';
import {
  BadRequestException,
  ConflictException,
  GoneException,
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
import { PrismaService } from '../prisma/prisma.service';
import { INSPECT_BYTES, inspect } from './content-inspector';
import { FileAccess, type FileRow, fileSelect, readableBy, toFileInfo } from './file-access';
import { OBJECT_STORAGE, type ObjectStorage } from './object-storage';

type StartInput = z.output<typeof startUploadSchema>;
type CompleteInput = z.output<typeof completeUploadSchema>;
type ShareInput = z.output<typeof shareFileSchema>;
type LinkInput = z.output<typeof createLinkSchema>;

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
    return created;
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

  // ─────────────────────────── Liens temporaires ───────────────────────────

  async createLink(
    userId: string,
    fileId: string,
    input: LinkInput,
    meta: RequestMeta,
  ): Promise<{ link: FileLinkInfo; url: string }> {
    const file = await this.access.requireOwned(userId, fileId);
    if (file.status !== 'READY') throw new ConflictException('Fichier indisponible');
    const { token, hash } = this.tokens.generateOpaque();
    const row = await this.prisma.fileShare.create({
      data: {
        fileId,
        createdById: userId,
        tokenHash: hash,
        expiresAt: new Date(Date.now() + input.expiresInHours * 3600 * 1000),
        maxDownloads: input.maxDownloads ?? null,
      },
    });
    await this.audit.log({
      action: 'file.link_created',
      actorUserId: userId,
      targetType: 'file',
      targetId: fileId,
      metadata: { expiresInHours: input.expiresInHours, maxDownloads: input.maxDownloads ?? null },
      ...meta,
    });
    return { link: toLink(row), url: `${this.env.APP_URL}/api/v1/links/${token}` };
  }

  async listLinks(userId: string, fileId: string): Promise<FileLinkInfo[]> {
    await this.access.requireOwned(userId, fileId);
    const rows = await this.prisma.fileShare.findMany({ where: { fileId }, orderBy: { createdAt: 'desc' } });
    return rows.map(toLink);
  }

  async revokeLink(userId: string, fileId: string, linkId: string): Promise<void> {
    await this.access.requireOwned(userId, fileId);
    const updated = await this.prisma.fileShare.updateMany({
      where: { id: linkId, fileId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count === 0) throw new NotFoundException('Lien introuvable');
  }

  /**
   * Résout un lien public : vérifie validité, expiration et quota (décompte atomique), puis renvoie une
   * URL présignée de téléchargement (jamais d'affichage « inline » pour un lien public).
   */
  async resolveLink(token: string): Promise<string> {
    const share = await this.prisma.fileShare.findUnique({
      where: { tokenHash: this.tokens.hashOpaque(token) },
      include: { file: { select: fileSelect } },
    });
    const now = new Date();
    if (!share || share.revokedAt || share.file.status !== 'READY')
      throw new NotFoundException('Lien invalide');
    if (share.expiresAt <= now) throw new GoneException('Lien expiré');
    const counted = await this.prisma.fileShare.updateMany({
      where: {
        id: share.id,
        revokedAt: null,
        ...(share.maxDownloads !== null ? { downloadCount: { lt: share.maxDownloads } } : {}),
      },
      data: { downloadCount: { increment: 1 } },
    });
    if (counted.count === 0) throw new GoneException('Nombre maximal de téléchargements atteint');
    return (await this.presignDownload(share.file, false)).url;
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

function toLink(row: {
  id: string;
  expiresAt: Date;
  maxDownloads: number | null;
  downloadCount: number;
  revokedAt: Date | null;
  createdAt: Date;
}): FileLinkInfo {
  return {
    id: row.id,
    expiresAt: row.expiresAt.toISOString(),
    maxDownloads: row.maxDownloads,
    downloadCount: row.downloadCount,
    revoked: row.revokedAt !== null,
    createdAt: row.createdAt.toISOString(),
  };
}
