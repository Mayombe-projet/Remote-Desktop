import type { ConversationSummary, Member, Message } from '@bureau/shared';

/**
 * Logique d'état du chat, sans React ni E/S (testée dans apps/desktop/test/chat-state.test.ts).
 */

/** Message en cours d'envoi (affiché immédiatement, remplacé par la version serveur). */
export interface PendingMessage {
  clientMessageId: string;
  body: string;
  replyToId?: string | undefined;
  /** Fichiers déjà déposés à joindre au message. */
  attachments?: { id: string; displayName: string }[] | undefined;
  status: 'sending' | 'failed';
  createdAt: string;
}

const byTime = (a: Message, b: Message) =>
  a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt);

/** Insère ou remplace un message (par identifiant), en gardant l'ordre chronologique et sans doublon. */
export function upsertMessage(messages: Message[], message: Message): Message[] {
  const index = messages.findIndex((m) => m.id === message.id);
  if (index >= 0) {
    const next = messages.slice();
    next[index] = message;
    return next;
  }
  return [...messages, message].sort(byTime);
}

/**
 * Rattrapage après une reconnexion : fusionne la page la plus récente relue sur le serveur (messages
 * manqués, modifiés ou supprimés pendant la coupure) sans doublon ni perte de l'historique déjà chargé.
 */
export function mergeLatest(messages: Message[], latest: Message[]): Message[] {
  return latest.reduce(upsertMessage, messages);
}

/** Ajoute une page plus ancienne en tête, en ignorant les messages déjà présents. */
export function prependPage(messages: Message[], older: Message[]): Message[] {
  const known = new Set(messages.map((m) => m.id));
  return [...older.filter((m) => !known.has(m.id)), ...messages].sort(byTime);
}

export function markDeleted(messages: Message[], messageId: string, at: string): Message[] {
  return messages.map((m) =>
    m.id === messageId ? { ...m, body: null, reactions: [], deletedAt: m.deletedAt ?? at } : m,
  );
}

/** Retire les envois en attente confirmés par le serveur (même identifiant client). */
export function settlePending(pending: PendingMessage[], messages: Message[]): PendingMessage[] {
  const confirmed = new Set(messages.map((m) => m.clientMessageId));
  return pending.filter((p) => !confirmed.has(p.clientMessageId));
}

/** Avance un pointeur d'accusé ; ne recule jamais (événements reçus dans le désordre). */
export function applyReceipt(
  members: Member[],
  userId: string,
  kind: 'read' | 'delivered',
  at: string,
): Member[] {
  const later = (current: string | null) => (current === null || current < at ? at : current);
  return members.map((m) => {
    if (m.user.id !== userId) return m;
    return kind === 'read'
      ? { ...m, lastReadAt: later(m.lastReadAt), lastDeliveredAt: later(m.lastDeliveredAt) }
      : { ...m, lastDeliveredAt: later(m.lastDeliveredAt) };
  });
}

/**
 * Met à jour la liste des conversations à l'arrivée d'un message.
 * Renvoie `null` si la conversation est inconnue (la liste doit alors être rechargée).
 */
export function applyNewMessage(
  list: ConversationSummary[],
  message: Message,
  ctx: { myId: string; openConversationId: string | null },
): ConversationSummary[] | null {
  const conv = list.find((c) => c.id === message.conversationId);
  if (!conv) return null;
  if (conv.lastMessage && conv.lastMessage.id === message.id) return list;
  const counts = message.sender.id !== ctx.myId && message.conversationId !== ctx.openConversationId;
  const updated: ConversationSummary = {
    ...conv,
    lastMessage: message,
    unreadCount: counts ? conv.unreadCount + 1 : conv.unreadCount,
    updatedAt: message.createdAt,
  };
  return [updated, ...list.filter((c) => c.id !== conv.id)];
}

export function excerpt(
  message: (Pick<Message, 'body' | 'deletedAt'> & { attachments?: Message['attachments'] }) | null,
  max = 80,
): string {
  if (!message) return 'Aucun message';
  if (message.deletedAt || message.body === null) return 'Message supprimé';
  const flat = message.body.replace(/\s+/g, ' ').trim();
  const first = message.attachments?.[0];
  if (!flat && first)
    return first.mimeType.startsWith('audio/') ? '🎤 Note vocale' : `📎 ${first.displayName}`;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
}

/** Libellé d'un jour : « Aujourd'hui », « Hier », jour de la semaine (moins de 7 jours) ou date complète. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86_400_000);
  if (days === 0) return 'Aujourd’hui';
  if (days === 1) return 'Hier';
  if (days > 1 && days < 7) {
    const weekday = d.toLocaleDateString('fr-FR', { weekday: 'long' });
    return weekday.charAt(0).toUpperCase() + weekday.slice(1);
  }
  return d.toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** Heure seule (HH:MM). */
export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

/** Deux messages se suivent « de près » : même auteur, moins de 5 minutes d'écart, même jour. */
export function isContinuation(prev: Message | undefined, cur: Message): boolean {
  if (!prev || prev.sender.id !== cur.sender.id) return false;
  if (prev.deletedAt !== null || cur.replyTo) return false;
  const gap = Date.parse(cur.createdAt) - Date.parse(prev.createdAt);
  return (
    gap >= 0 &&
    gap < 5 * 60_000 &&
    new Date(prev.createdAt).toDateString() === new Date(cur.createdAt).toDateString()
  );
}
