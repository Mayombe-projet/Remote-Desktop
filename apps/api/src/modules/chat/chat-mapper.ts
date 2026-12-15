import type { Message, Reaction, UserRef } from '@bureau/shared';
import type { Prisma } from '../../generated/prisma/client';

export const userRefSelect = {
  id: true,
  username: true,
  profile: { select: { fullName: true, avatarFileId: true } },
} satisfies Prisma.UserSelect;

export const messageInclude = {
  sender: { select: userRefSelect },
  replyTo: {
    select: {
      id: true,
      body: true,
      deletedAt: true,
      sender: { select: { username: true, profile: { select: { fullName: true } } } },
    },
  },
  reactions: { select: { emoji: true, userId: true } },
  attachments: {
    orderBy: { position: 'asc' },
    select: {
      file: { select: { id: true, displayName: true, mimeType: true, sizeBytes: true, status: true } },
    },
  },
} satisfies Prisma.MessageInclude;

export type MessageRow = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

type UserRefRow = Prisma.UserGetPayload<{ select: typeof userRefSelect }>;

export function toUserRef(u: UserRefRow): UserRef {
  return {
    id: u.id,
    username: u.username,
    fullName: u.profile?.fullName ?? u.username,
    avatarId: u.profile?.avatarFileId ?? null,
  };
}

const EXCERPT_LENGTH = 120;

/**
 * Représentation d'un message pour un lecteur donné (`viewerId` détermine `mine` dans les réactions).
 * Un message supprimé ne renvoie ni son contenu ni ses réactions.
 */
export function toMessage(row: MessageRow, viewerId: string): Message {
  const deleted = row.deletedAt !== null;
  const counts = new Map<string, { count: number; mine: boolean }>();
  if (!deleted) {
    for (const r of row.reactions) {
      const entry = counts.get(r.emoji) ?? { count: 0, mine: false };
      entry.count += 1;
      if (r.userId === viewerId) entry.mine = true;
      counts.set(r.emoji, entry);
    }
  }
  return {
    id: row.id,
    conversationId: row.conversationId,
    clientMessageId: row.clientMessageId,
    sender: toUserRef(row.sender),
    body: deleted ? null : row.body,
    replyTo: row.replyTo
      ? {
          id: row.replyTo.id,
          senderName: row.replyTo.sender.profile?.fullName ?? row.replyTo.sender.username,
          excerpt: row.replyTo.deletedAt ? null : row.replyTo.body.slice(0, EXCERPT_LENGTH),
        }
      : null,
    reactions: [...counts.entries()].map(([emoji, v]) => ({ emoji: emoji as Reaction, ...v })),
    attachments: deleted
      ? []
      : row.attachments.map(({ file }) => ({
          id: file.id,
          displayName: file.displayName,
          mimeType: file.mimeType,
          sizeBytes: Number(file.sizeBytes),
          available: file.status === 'READY',
        })),
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}
