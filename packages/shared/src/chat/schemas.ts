import { z } from 'zod';
import { attachmentSchema } from '../files/schemas.js';
import { presenceViewSchema } from '../users/schemas.js';

/**
 * Contrats du module Chat (phase 4.3). Documentation : docs/API.md et docs/SOCKET_EVENTS.md.
 */

export const MESSAGE_MAX_LENGTH = 10_000;
export const MESSAGES_PAGE_MAX = 100;
export const GROUP_MAX_MEMBERS = 256;

const uuid = z.uuid();

/** Réactions autorisées (liste fermée : pas de contenu arbitraire stocké dans les réactions). */
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🎉', '✅'] as const;
export const reactionSchema = z.enum(REACTIONS);
export type Reaction = z.infer<typeof reactionSchema>;

export const memberRoleSchema = z.enum(['OWNER', 'ADMIN', 'MEMBER']);
export type MemberRole = z.infer<typeof memberRoleSchema>;

// ───────────────────────────── Entrées ─────────────────────────────

export const createDirectSchema = z.object({ type: z.literal('DIRECT'), userId: uuid });

export const createGroupSchema = z.object({
  type: z.literal('GROUP'),
  title: z.string().trim().min(1, { message: 'Titre requis' }).max(100),
  description: z.string().trim().max(500).optional(),
  /** Membres invités en plus du créateur. */
  memberIds: z
    .array(uuid)
    .max(GROUP_MAX_MEMBERS - 1)
    .default([]),
});

export const createConversationSchema = z.discriminatedUnion('type', [createDirectSchema, createGroupSchema]);
export type CreateConversationInput = z.input<typeof createConversationSchema>;

export const updateConversationSchema = z
  .object({
    title: z.string().trim().min(1, { message: 'Titre requis' }).max(100).optional(),
    description: z
      .string()
      .trim()
      .max(500)
      .transform((s) => (s.length === 0 ? null : s))
      .nullable()
      .optional(),
  })
  .refine((v) => v.title !== undefined || v.description !== undefined, {
    message: 'Aucune modification fournie',
  });
export type UpdateConversationInput = z.input<typeof updateConversationSchema>;

export const addMembersSchema = z.object({ userIds: z.array(uuid).min(1).max(50) });
export const setRoleSchema = z.object({ role: z.enum(['ADMIN', 'MEMBER']) });

/** Envoi d'un message : `clientMessageId` rend l'opération idempotente en cas de renvoi après reconnexion. */
export const sendMessageSchema = z.object({
  clientMessageId: uuid,
  /** Peut être vide si le message porte au moins une pièce jointe. */
  body: z.string().trim().max(MESSAGE_MAX_LENGTH).default(''),
  replyToId: uuid.optional(),
  /** Fichiers déjà déposés (statut READY) appartenant à l'expéditeur. */
  attachmentFileIds: z.array(uuid).max(10).default([]),
});
export type SendMessageInput = z.input<typeof sendMessageSchema>;

export const editMessageSchema = z.object({
  body: z.string().trim().min(1, { message: 'Message vide' }).max(MESSAGE_MAX_LENGTH),
});

export const listMessagesSchema = z.object({
  /** Curseur : identifiant du plus ancien message déjà chargé. */
  before: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(MESSAGES_PAGE_MAX).default(30),
});

export const markReadSchema = z.object({ messageId: uuid });

/** Événements client → serveur (Socket.IO). */
export const typingSchema = z.object({ conversationId: uuid });
export const deliveredSchema = z.object({ conversationId: uuid, messageId: uuid });

// ───────────────────────────── Sorties ─────────────────────────────

export const userRefSchema = z.object({
  id: uuid,
  username: z.string(),
  fullName: z.string(),
  avatarId: uuid.nullable(),
});
export type UserRef = z.infer<typeof userRefSchema>;

export const messageSchema = z.object({
  id: uuid,
  conversationId: uuid,
  clientMessageId: uuid,
  sender: userRefSchema,
  /** `null` pour un message supprimé. */
  body: z.string().nullable(),
  replyTo: z.object({ id: uuid, senderName: z.string(), excerpt: z.string().nullable() }).nullable(),
  reactions: z.array(z.object({ emoji: reactionSchema, count: z.number().int(), mine: z.boolean() })),
  attachments: z.array(attachmentSchema),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
});
export type Message = z.infer<typeof messageSchema>;

export const memberSchema = z.object({
  user: userRefSchema,
  role: memberRoleSchema,
  joinedAt: z.string(),
  /** Pointeurs d'accusés : tous les messages jusqu'à cet instant sont lus / reçus par ce membre. */
  lastReadAt: z.string().nullable(),
  lastDeliveredAt: z.string().nullable(),
});
export type Member = z.infer<typeof memberSchema>;

export const conversationSummarySchema = z.object({
  id: uuid,
  type: z.enum(['DIRECT', 'GROUP']),
  /** Titre du groupe, ou nom de l'interlocuteur pour une conversation privée. */
  title: z.string(),
  description: z.string().nullable(),
  myRole: memberRoleSchema,
  /** Interlocuteur d'une conversation privée (null pour un groupe). */
  peer: userRefSchema.extend({ presence: presenceViewSchema }).nullable(),
  memberCount: z.number().int(),
  lastMessage: messageSchema.nullable(),
  unreadCount: z.number().int(),
  updatedAt: z.string(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

export const conversationDetailSchema = conversationSummarySchema.extend({ members: z.array(memberSchema) });
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;

export const messagePageSchema = z.object({
  /** Ordre chronologique (du plus ancien au plus récent). */
  messages: z.array(messageSchema),
  /** Curseur pour la page précédente, `null` s'il n'y a plus de messages plus anciens. */
  nextBefore: uuid.nullable(),
});
export type MessagePage = z.infer<typeof messagePageSchema>;

// ─────────────────────── Événements serveur → clients ───────────────────────

export const messageNewEventSchema = z.object({ message: messageSchema });
export const messageUpdateEventSchema = z.object({ message: messageSchema });
export const messageDeleteEventSchema = z.object({ conversationId: uuid, messageId: uuid });
export const receiptEventSchema = z.object({ conversationId: uuid, userId: uuid, at: z.string() });
export const typingEventSchema = z.object({ conversationId: uuid, userId: uuid });
export const conversationEventSchema = z.object({ conversationId: uuid });

/** Statut d'un message envoyé, calculé côté client à partir des pointeurs des autres membres. */
export type DeliveryStatus = 'sent' | 'delivered' | 'read';

export function deliveryStatus(
  message: Pick<Message, 'createdAt' | 'sender'>,
  members: Member[],
): DeliveryStatus {
  const others = members.filter((m) => m.user.id !== message.sender.id);
  if (others.length === 0) return 'sent';
  const reached = (at: string | null) => at !== null && at >= message.createdAt;
  if (others.every((m) => reached(m.lastReadAt))) return 'read';
  if (others.every((m) => reached(m.lastDeliveredAt) || reached(m.lastReadAt))) return 'delivered';
  return 'sent';
}
