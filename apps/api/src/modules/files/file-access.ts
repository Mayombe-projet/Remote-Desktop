import type { FileInfo } from '@bureau/shared';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const fileSelect = {
  id: true,
  ownerId: true,
  objectKey: true,
  displayName: true,
  mimeType: true,
  sizeBytes: true,
  status: true,
  uploadId: true,
  createdAt: true,
  owner: { select: { id: true, username: true, profile: { select: { fullName: true } } } },
} satisfies Prisma.FileSelect;

export type FileRow = Prisma.FileGetPayload<{ select: typeof fileSelect }>;

export function toFileInfo(f: FileRow, viewerId: string): FileInfo {
  return {
    id: f.id,
    displayName: f.displayName,
    mimeType: f.mimeType,
    sizeBytes: Number(f.sizeBytes),
    status: f.status,
    owner: {
      id: f.owner.id,
      username: f.owner.username,
      fullName: f.owner.profile?.fullName ?? f.owner.username,
    },
    mine: f.ownerId === viewerId,
    createdAt: f.createdAt.toISOString(),
  };
}

/**
 * Règle d'accès en lecture, unique pour tout le module. Un utilisateur peut lire un fichier prêt (READY)
 * s'il en est propriétaire, ou si le fichier :
 *  - lui a été partagé directement ;
 *  - a été partagé avec une conversation dont il est membre actif ;
 *  - est joint à un message non supprimé d'une conversation dont il est membre actif.
 * Toute autre situation renvoie 404 (on ne révèle pas l'existence du fichier).
 */
export function readableBy(userId: string): Prisma.FileWhereInput {
  const activeMember = { members: { some: { userId, leftAt: null } }, deletedAt: null };
  return {
    status: 'READY',
    deletedAt: null,
    OR: [
      { ownerId: userId },
      { permissions: { some: { granteeUserId: userId } } },
      { permissions: { some: { granteeConversation: activeMember } } },
      { attachments: { some: { message: { deletedAt: null, conversation: activeMember } } } },
    ],
  };
}

@Injectable()
export class FileAccess {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async requireReadable(userId: string, fileId: string): Promise<FileRow> {
    const file = await this.prisma.file.findFirst({
      where: { id: fileId, ...readableBy(userId) },
      select: fileSelect,
    });
    if (!file) throw new NotFoundException('Fichier introuvable');
    return file;
  }

  /** Fichier appartenant à l'utilisateur, quel que soit son statut (hors supprimé). */
  async requireOwned(userId: string, fileId: string): Promise<FileRow> {
    const file = await this.prisma.file.findFirst({
      where: { id: fileId, ownerId: userId, deletedAt: null },
      select: fileSelect,
    });
    if (!file) throw new NotFoundException('Fichier introuvable');
    return file;
  }
}
