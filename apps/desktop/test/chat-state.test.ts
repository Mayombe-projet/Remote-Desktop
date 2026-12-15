import type { ConversationSummary, Member, Message } from '@bureau/shared';
import { describe, expect, it } from 'vitest';
import {
  applyNewMessage,
  applyReceipt,
  excerpt,
  markDeleted,
  mergeLatest,
  prependPage,
  settlePending,
  upsertMessage,
} from '../src/renderer/src/features/chat/chat-state';

const ME = 'me';
const CONV = 'c1';
const msg = (id: string, createdAt: string, senderId = 'other', body = id): Message => ({
  id,
  conversationId: CONV,
  clientMessageId: `client-${id}`,
  sender: { id: senderId, username: senderId, fullName: senderId, avatarId: null },
  body,
  replyTo: null,
  reactions: [],
  attachments: [],
  createdAt,
  editedAt: null,
  deletedAt: null,
});
const T = (s: number) => `2026-12-02T10:00:${String(s).padStart(2, '0')}.000Z`;

describe('upsertMessage / prependPage', () => {
  it('insère dans l’ordre chronologique et sans doublon (événement + réponse HTTP)', () => {
    let list = [msg('a', T(1)), msg('c', T(3))];
    list = upsertMessage(list, msg('b', T(2)));
    list = upsertMessage(list, msg('b', T(2), 'other', 'modifié'));
    expect(list.map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(list[1]?.body).toBe('modifié');
  });

  it('ajoute une page ancienne sans dupliquer', () => {
    const list = prependPage([msg('c', T(3)), msg('d', T(4))], [msg('a', T(1)), msg('c', T(3))]);
    expect(list.map((m) => m.id)).toEqual(['a', 'c', 'd']);
  });
});

describe('settlePending', () => {
  it('retire les envois confirmés par le serveur', () => {
    const pending = [
      { clientMessageId: 'client-a', body: 'a', status: 'sending' as const, createdAt: T(1) },
      { clientMessageId: 'client-x', body: 'x', status: 'failed' as const, createdAt: T(2) },
    ];
    expect(settlePending(pending, [msg('a', T(1))]).map((p) => p.clientMessageId)).toEqual(['client-x']);
  });
});

describe('markDeleted', () => {
  it('efface contenu et réactions', () => {
    const m = { ...msg('a', T(1)), reactions: [{ emoji: '👍' as const, count: 1, mine: false }] };
    expect(markDeleted([m], 'a', T(5))[0]).toMatchObject({ body: null, reactions: [], deletedAt: T(5) });
  });
});

describe('applyReceipt', () => {
  const member: Member = {
    user: { id: 'b', username: 'b', fullName: 'B', avatarId: null },
    role: 'MEMBER',
    joinedAt: T(0),
    lastReadAt: T(5),
    lastDeliveredAt: T(5),
  };
  it('n’avance que vers l’avant', () => {
    expect(applyReceipt([member], 'b', 'read', T(3))[0]?.lastReadAt).toBe(T(5));
    expect(applyReceipt([member], 'b', 'delivered', T(9))[0]).toMatchObject({
      lastDeliveredAt: T(9),
      lastReadAt: T(5),
    });
  });
  it('lu implique reçu', () => {
    expect(applyReceipt([member], 'b', 'read', T(8))[0]).toMatchObject({
      lastReadAt: T(8),
      lastDeliveredAt: T(8),
    });
  });
});

describe('applyNewMessage', () => {
  const summary = (id: string, unread = 0): ConversationSummary => ({
    id,
    type: 'DIRECT',
    title: id,
    description: null,
    myRole: 'MEMBER',
    peer: null,
    memberCount: 2,
    lastMessage: null,
    unreadCount: unread,
    updatedAt: T(0),
  });

  it('remonte la conversation et compte le non-lu si elle n’est pas ouverte', () => {
    const list = applyNewMessage([summary('c0'), summary(CONV, 1)], msg('a', T(1)), {
      myId: ME,
      openConversationId: null,
    });
    expect(list?.map((c) => c.id)).toEqual([CONV, 'c0']);
    expect(list?.[0]?.unreadCount).toBe(2);
  });

  it('ne compte ni ses propres messages ni ceux de la conversation ouverte', () => {
    const mine = applyNewMessage([summary(CONV)], msg('a', T(1), ME), { myId: ME, openConversationId: null });
    expect(mine?.[0]?.unreadCount).toBe(0);
    const open = applyNewMessage([summary(CONV)], msg('b', T(2)), { myId: ME, openConversationId: CONV });
    expect(open?.[0]?.unreadCount).toBe(0);
  });

  it('ignore un message déjà connu et signale une conversation inconnue', () => {
    const once = applyNewMessage([summary(CONV)], msg('a', T(1)), { myId: ME, openConversationId: null });
    const twice = applyNewMessage(once ?? [], msg('a', T(1)), { myId: ME, openConversationId: null });
    expect(twice?.[0]?.unreadCount).toBe(1);
    expect(applyNewMessage([], msg('a', T(1)), { myId: ME, openConversationId: null })).toBeNull();
  });
});

describe('excerpt', () => {
  it('résume, signale les messages supprimés', () => {
    expect(excerpt({ body: 'a\n  b', deletedAt: null })).toBe('a b');
    expect(excerpt({ body: null, deletedAt: T(1) })).toBe('Message supprimé');
    expect(excerpt({ body: 'x'.repeat(100), deletedAt: null }, 10)).toBe(`${'x'.repeat(9)}…`);
  });
});

describe('excerpt avec pièce jointe', () => {
  it('affiche le nom du fichier quand le message n’a pas de texte', () => {
    const att = [
      { id: 'f', displayName: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: 1, available: true },
    ];
    expect(excerpt({ body: '', deletedAt: null, attachments: att })).toBe('📎 plan.pdf');
  });
});

describe('mergeLatest (rattrapage après reconnexion)', () => {
  it('ajoute les messages manqués, applique modifications et suppressions, garde l’historique', () => {
    const loaded = [msg('a', T(1)), msg('b', T(2)), msg('c', T(3))];
    const latest = [
      msg('b', T(2), 'other', 'modifié'),
      { ...msg('c', T(3)), deletedAt: T(5) },
      msg('d', T(4)),
    ];
    const merged = mergeLatest(loaded, latest);
    expect(merged.map((m) => m.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(merged[1]?.body).toBe('modifié');
    expect(merged[2]?.deletedAt).toBe(T(5));
  });

  it('rejouer la même page ne crée aucun doublon', () => {
    const latest = [msg('a', T(1)), msg('b', T(2))];
    expect(mergeLatest(mergeLatest(latest, latest), latest)).toHaveLength(2);
  });
});
