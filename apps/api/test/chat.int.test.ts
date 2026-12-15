import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bearer,
  createTestApp,
  type LoggedIn,
  openSocket,
  registerAndLogin,
  resetDatabase,
  type TestApp,
  waitFor,
} from './support';

let t: TestApp;
const sockets: Socket[] = [];
const http = () => request(t.app.getHttpServer());

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t.close());
beforeEach(async () => resetDatabase(t.prisma));
afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});

async function socketFor(u: LoggedIn) {
  const s = await openSocket(t, u.accessToken);
  sockets.push(s.socket);
  return s;
}
const named = (events: { name: string; payload: unknown }[], name: string) =>
  events.filter((e) => e.name === name).map((e) => e.payload as Record<string, unknown>);

async function direct(a: LoggedIn, b: LoggedIn): Promise<string> {
  const res = await http()
    .post('/api/v1/conversations')
    .set(bearer(a.accessToken))
    .send({ type: 'DIRECT', userId: b.userId });
  expect([200, 201]).toContain(res.status);
  return res.body.conversation.id;
}

async function group(owner: LoggedIn, members: LoggedIn[], title = 'Projet'): Promise<string> {
  const res = await http()
    .post('/api/v1/conversations')
    .set(bearer(owner.accessToken))
    .send({ type: 'GROUP', title, memberIds: members.map((m) => m.userId) })
    .expect(201);
  return res.body.conversation.id;
}

function send(u: LoggedIn, conversationId: string, body: string, extra: Record<string, unknown> = {}) {
  return http()
    .post(`/api/v1/conversations/${conversationId}/messages`)
    .set(bearer(u.accessToken))
    .send({ clientMessageId: randomUUID(), body, ...extra });
}

describe('Scénario 2 — conversation privée en temps réel', () => {
  it('deux utilisateurs échangent des messages reçus instantanément', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const bobSocket = await socketFor(bob);
    const conv = await direct(alice, bob);
    await waitFor(() => named(bobSocket.events, 'conversation:join').length === 1);

    const sent = await send(alice, conv, 'Bonjour Bob !').expect(201);
    await waitFor(() => named(bobSocket.events, 'message:new').length === 1);
    const received = named(bobSocket.events, 'message:new')[0]?.['message'] as Record<string, unknown>;
    expect(received).toMatchObject({ id: sent.body.message.id, body: 'Bonjour Bob !', conversationId: conv });
    expect(received['sender']).toMatchObject({ username: 'alice', fullName: 'alice Test' });

    await send(bob, conv, 'Salut Alice').expect(201);
    const history = await http()
      .get(`/api/v1/conversations/${conv}/messages`)
      .set(bearer(alice.accessToken))
      .expect(200);
    expect(history.body.messages.map((m: { body: string }) => m.body)).toEqual([
      'Bonjour Bob !',
      'Salut Alice',
    ]);
    expect(history.body.nextBefore).toBeNull();
  });

  it('la conversation privée est unique par paire, quel que soit le créateur', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const first = await http()
      .post('/api/v1/conversations')
      .set(bearer(alice.accessToken))
      .send({ type: 'DIRECT', userId: bob.userId });
    expect(first.status).toBe(201);
    const again = await http()
      .post('/api/v1/conversations')
      .set(bearer(bob.accessToken))
      .send({ type: 'DIRECT', userId: alice.userId });
    expect(again.status).toBe(200);
    expect(again.body.conversation.id).toBe(first.body.conversation.id);
    expect(again.body.conversation.title).toBe('alice Test');
    expect(await t.prisma.conversation.count()).toBe(1);
  });

  it('refuse une conversation avec soi-même ou un utilisateur inconnu', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const self = await http()
      .post('/api/v1/conversations')
      .set(bearer(alice.accessToken))
      .send({ type: 'DIRECT', userId: alice.userId });
    expect(self.status).toBe(400);
    const unknown = await http()
      .post('/api/v1/conversations')
      .set(bearer(alice.accessToken))
      .send({ type: 'DIRECT', userId: randomUUID() });
    expect(unknown.status).toBe(400);
  });

  it('liste : dernier message, non-lus, interlocuteur avec présence', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await direct(alice, bob);
    await send(alice, conv, 'un');
    const last = await send(alice, conv, 'deux');
    await socketFor(alice);

    const list = await http().get('/api/v1/conversations').set(bearer(bob.accessToken)).expect(200);
    expect(list.body.conversations).toHaveLength(1);
    expect(list.body.conversations[0]).toMatchObject({
      type: 'DIRECT',
      title: 'alice Test',
      unreadCount: 2,
      memberCount: 2,
      peer: { username: 'alice', presence: { online: true } },
    });
    expect(list.body.conversations[0].lastMessage.body).toBe('deux');

    await http()
      .post(`/api/v1/conversations/${conv}/read`)
      .set(bearer(bob.accessToken))
      .send({ messageId: last.body.message.id })
      .expect(204);
    const after = await http().get('/api/v1/conversations').set(bearer(bob.accessToken));
    expect(after.body.conversations[0].unreadCount).toBe(0);
  });
});

describe('Scénario 3 — groupe', () => {
  it('plusieurs utilisateurs créent un groupe et échangent ; les non-membres ne reçoivent rien', async () => {
    const [alice, bob, carol, dave] = await Promise.all(
      ['alice', 'bob', 'carol', 'dave'].map((u) => registerAndLogin(t, u)),
    );
    if (!alice || !bob || !carol || !dave) throw new Error('setup');
    const sB = await socketFor(bob);
    const sC = await socketFor(carol);
    const sD = await socketFor(dave);

    const conv = await group(alice, [bob, carol]);
    await waitFor(
      () =>
        named(sB.events, 'conversation:join').length === 1 &&
        named(sC.events, 'conversation:join').length === 1,
    );
    const detail = await http().get(`/api/v1/conversations/${conv}`).set(bearer(bob.accessToken)).expect(200);
    expect(detail.body.conversation).toMatchObject({
      type: 'GROUP',
      title: 'Projet',
      myRole: 'MEMBER',
      memberCount: 3,
    });
    expect(detail.body.conversation.members.map((m: { role: string }) => m.role)).toEqual([
      'OWNER',
      'MEMBER',
      'MEMBER',
    ]);

    await send(alice, conv, 'Réunion à 14 h').expect(201);
    await send(carol, conv, 'OK pour moi').expect(201);
    await waitFor(() => named(sB.events, 'message:new').length === 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(named(sD.events, 'message:new')).toHaveLength(0);
    expect(named(sD.events, 'conversation:join')).toHaveLength(0);
  });

  it('les non-membres ne voient ni la conversation ni ses messages (404 uniforme)', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const eve = await registerAndLogin(t, 'eve');
    const conv = await direct(alice, bob);
    const msg = await send(alice, conv, 'secret');
    for (const req of [
      http().get(`/api/v1/conversations/${conv}`),
      http().get(`/api/v1/conversations/${conv}/messages`),
      http()
        .post(`/api/v1/conversations/${conv}/messages`)
        .send({ clientMessageId: randomUUID(), body: 'intrus' }),
      http().patch(`/api/v1/messages/${msg.body.message.id}`).send({ body: 'modifié' }),
      http().delete(`/api/v1/messages/${msg.body.message.id}`),
      http().put(`/api/v1/messages/${msg.body.message.id}/reactions/${encodeURIComponent('👍')}`),
    ]) {
      const res = await req.set(bearer(eve.accessToken));
      expect(res.status).toBe(404);
    }
    expect(await t.prisma.message.count()).toBe(1);
  });

  it('rôles : seuls les administrateurs gèrent les membres, seul le propriétaire gère les rôles', async () => {
    const [alice, bob, carol, dave] = await Promise.all(
      ['alice', 'bob', 'carol', 'dave'].map((u) => registerAndLogin(t, u)),
    );
    if (!alice || !bob || !carol || !dave) throw new Error('setup');
    const conv = await group(alice, [bob, carol]);
    const members = (u: LoggedIn) =>
      http().post(`/api/v1/conversations/${conv}/members`).set(bearer(u.accessToken));

    expect((await members(bob).send({ userIds: [dave.userId] })).status).toBe(403);
    expect(
      (
        await http()
          .patch(`/api/v1/conversations/${conv}/members/${carol.userId}`)
          .set(bearer(bob.accessToken))
          .send({ role: 'ADMIN' })
      ).status,
    ).toBe(403);

    await http()
      .patch(`/api/v1/conversations/${conv}/members/${bob.userId}`)
      .set(bearer(alice.accessToken))
      .send({ role: 'ADMIN' })
      .expect(200);
    const added = await members(bob)
      .send({ userIds: [dave.userId] })
      .expect(201);
    expect(added.body.conversation.memberCount).toBe(4);

    // Un administrateur retire un membre, pas un autre administrateur ni le propriétaire.
    await http()
      .delete(`/api/v1/conversations/${conv}/members/${dave.userId}`)
      .set(bearer(bob.accessToken))
      .expect(204);
    await http()
      .patch(`/api/v1/conversations/${conv}/members/${carol.userId}`)
      .set(bearer(alice.accessToken))
      .send({ role: 'ADMIN' })
      .expect(200);
    expect(
      (
        await http()
          .delete(`/api/v1/conversations/${conv}/members/${carol.userId}`)
          .set(bearer(bob.accessToken))
      ).status,
    ).toBe(403);
    expect(
      (
        await http()
          .delete(`/api/v1/conversations/${conv}/members/${alice.userId}`)
          .set(bearer(bob.accessToken))
      ).status,
    ).toBe(403);

    // Titre : administrateurs uniquement ; suppression : propriétaire uniquement.
    await http()
      .patch(`/api/v1/conversations/${conv}`)
      .set(bearer(bob.accessToken))
      .send({ title: 'Projet X' })
      .expect(200);
    expect((await http().delete(`/api/v1/conversations/${conv}`).set(bearer(bob.accessToken))).status).toBe(
      403,
    );
    const actions = (
      await t.prisma.auditLog.findMany({ where: { targetId: conv }, orderBy: { id: 'asc' } })
    ).map((a) => a.action);
    expect(actions).toEqual([
      'conversation.created',
      'conversation.role_changed',
      'conversation.members_added',
      'conversation.member_removed',
      'conversation.role_changed',
      'conversation.updated',
    ]);
  });

  it('un membre retiré perd l’accès et ne reçoit plus les messages', async () => {
    const [alice, bob, carol] = await Promise.all(
      ['alice', 'bob', 'carol'].map((u) => registerAndLogin(t, u)),
    );
    if (!alice || !bob || !carol) throw new Error('setup');
    const conv = await group(alice, [bob, carol]);
    const sC = await socketFor(carol);
    await http()
      .delete(`/api/v1/conversations/${conv}/members/${carol.userId}`)
      .set(bearer(alice.accessToken))
      .expect(204);
    await waitFor(() => named(sC.events, 'conversation:leave').length === 1);
    await send(alice, conv, 'après le départ de Carol').expect(201);
    await new Promise((r) => setTimeout(r, 100));
    expect(named(sC.events, 'message:new')).toHaveLength(0);
    expect(
      (await http().get(`/api/v1/conversations/${conv}/messages`).set(bearer(carol.accessToken))).status,
    ).toBe(404);
  });

  it('départ du propriétaire : transfert à l’administrateur ; départ du dernier : groupe supprimé', async () => {
    const [alice, bob, carol] = await Promise.all(
      ['alice', 'bob', 'carol'].map((u) => registerAndLogin(t, u)),
    );
    if (!alice || !bob || !carol) throw new Error('setup');
    const conv = await group(alice, [bob, carol]);
    await http()
      .patch(`/api/v1/conversations/${conv}/members/${carol.userId}`)
      .set(bearer(alice.accessToken))
      .send({ role: 'ADMIN' })
      .expect(200);
    await http()
      .delete(`/api/v1/conversations/${conv}/members/${alice.userId}`)
      .set(bearer(alice.accessToken))
      .expect(204);
    const detail = await http().get(`/api/v1/conversations/${conv}`).set(bearer(bob.accessToken));
    const roles = Object.fromEntries(
      detail.body.conversation.members.map((m: { user: { username: string }; role: string }) => [
        m.user.username,
        m.role,
      ]),
    );
    expect(roles).toEqual({ bob: 'MEMBER', carol: 'OWNER' });

    await http()
      .delete(`/api/v1/conversations/${conv}/members/${bob.userId}`)
      .set(bearer(bob.accessToken))
      .expect(204);
    await http()
      .delete(`/api/v1/conversations/${conv}/members/${carol.userId}`)
      .set(bearer(carol.accessToken))
      .expect(204);
    const stored = await t.prisma.conversation.findUniqueOrThrow({ where: { id: conv } });
    expect(stored.deletedAt).not.toBeNull();
  });

  it('une conversation privée n’accepte ni ajout ni départ de membres', async () => {
    const [alice, bob, carol] = await Promise.all(
      ['alice', 'bob', 'carol'].map((u) => registerAndLogin(t, u)),
    );
    if (!alice || !bob || !carol) throw new Error('setup');
    const conv = await direct(alice, bob);
    expect(
      (
        await http()
          .post(`/api/v1/conversations/${conv}/members`)
          .set(bearer(alice.accessToken))
          .send({ userIds: [carol.userId] })
      ).status,
    ).toBe(403);
    expect(
      (
        await http()
          .delete(`/api/v1/conversations/${conv}/members/${alice.userId}`)
          .set(bearer(alice.accessToken))
      ).status,
    ).toBe(403);
  });
});

describe('Scénario 8 — résilience : renvoi sans doublon', () => {
  it('un message renvoyé avec le même clientMessageId n’est ni dupliqué ni rediffusé', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const sB = await socketFor(bob);
    const conv = await direct(alice, bob);
    const clientMessageId = randomUUID();
    const payload = { clientMessageId, body: 'envoyé deux fois après une coupure' };

    const first = await http()
      .post(`/api/v1/conversations/${conv}/messages`)
      .set(bearer(alice.accessToken))
      .send(payload)
      .expect(201);
    const retry = await http()
      .post(`/api/v1/conversations/${conv}/messages`)
      .set(bearer(alice.accessToken))
      .send(payload)
      .expect(200);
    expect(retry.body.message.id).toBe(first.body.message.id);
    await waitFor(() => named(sB.events, 'message:new').length >= 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(named(sB.events, 'message:new')).toHaveLength(1);
    expect(await t.prisma.message.count()).toBe(1);
  });

  it('envois concurrents du même message : un seul est créé', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await direct(alice, bob);
    const payload = { clientMessageId: randomUUID(), body: 'course' };
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        http().post(`/api/v1/conversations/${conv}/messages`).set(bearer(alice.accessToken)).send(payload),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.message.id)).size).toBe(1);
    expect(await t.prisma.message.count()).toBe(1);
  });

  it('un clientMessageId ne peut pas être réutilisé dans une autre conversation', async () => {
    const [alice, bob, carol] = await Promise.all(
      ['alice', 'bob', 'carol'].map((u) => registerAndLogin(t, u)),
    );
    if (!alice || !bob || !carol) throw new Error('setup');
    const c1 = await direct(alice, bob);
    const c2 = await direct(alice, carol);
    const clientMessageId = randomUUID();
    await send(alice, c1, 'a', { clientMessageId }).expect(201);
    expect((await send(alice, c2, 'b', { clientMessageId })).status).toBe(400);
  });
});

describe('Messages', () => {
  let alice: LoggedIn;
  let bob: LoggedIn;
  let conv: string;
  beforeEach(async () => {
    alice = await registerAndLogin(t, 'alice');
    bob = await registerAndLogin(t, 'bob');
    conv = await direct(alice, bob);
  });

  it('pagination par curseur : pages complètes, ordre chronologique, sans chevauchement', async () => {
    for (let i = 1; i <= 45; i++) await send(alice, conv, `m${i}`).expect(201);
    const page = (before?: string) =>
      http()
        .get(`/api/v1/conversations/${conv}/messages`)
        .query({ limit: 20, ...(before ? { before } : {}) })
        .set(bearer(bob.accessToken));
    const p1 = await page();
    const p2 = await page(p1.body.nextBefore);
    const p3 = await page(p2.body.nextBefore);
    const bodies = (p: typeof p1) => p.body.messages.map((m: { body: string }) => m.body);
    expect(bodies(p1)).toEqual(Array.from({ length: 20 }, (_, i) => `m${i + 26}`));
    expect(bodies(p2)).toEqual(Array.from({ length: 20 }, (_, i) => `m${i + 6}`));
    expect(bodies(p3)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    expect(p3.body.nextBefore).toBeNull();
    expect(
      (await http().get(`/api/v1/conversations/${conv}/messages?limit=500`).set(bearer(bob.accessToken)))
        .status,
    ).toBe(400);
  });

  it('réponse à un message de la même conversation uniquement', async () => {
    const carol = await registerAndLogin(t, 'carol');
    const other = await direct(alice, carol);
    const foreign = await send(alice, other, 'ailleurs');
    expect((await send(bob, conv, 'réponse', { replyToId: foreign.body.message.id })).status).toBe(404);
    const original = await send(alice, conv, 'Question ?');
    const reply = await send(bob, conv, 'Réponse', { replyToId: original.body.message.id }).expect(201);
    expect(reply.body.message.replyTo).toEqual({
      id: original.body.message.id,
      senderName: 'alice Test',
      excerpt: 'Question ?',
    });
  });

  it('modification : auteur uniquement, diffusée en temps réel', async () => {
    const sB = await socketFor(bob);
    const msg = await send(alice, conv, 'Bonjur');
    expect(
      (
        await http()
          .patch(`/api/v1/messages/${msg.body.message.id}`)
          .set(bearer(bob.accessToken))
          .send({ body: 'x' })
      ).status,
    ).toBe(403);
    const edited = await http()
      .patch(`/api/v1/messages/${msg.body.message.id}`)
      .set(bearer(alice.accessToken))
      .send({ body: 'Bonjour' })
      .expect(200);
    expect(edited.body.message.editedAt).not.toBeNull();
    await waitFor(() => named(sB.events, 'message:update').length === 1);
    expect(named(sB.events, 'message:update')[0]?.['message']).toMatchObject({ body: 'Bonjour' });
  });

  it('suppression : contenu et réactions effacés, diffusion, membre simple ne supprime pas autrui', async () => {
    const sB = await socketFor(bob);
    const msg = await send(alice, conv, 'à supprimer');
    await http()
      .put(`/api/v1/messages/${msg.body.message.id}/reactions/${encodeURIComponent('👍')}`)
      .set(bearer(bob.accessToken))
      .expect(200);
    expect(
      (await http().delete(`/api/v1/messages/${msg.body.message.id}`).set(bearer(bob.accessToken))).status,
    ).toBe(403);
    await http().delete(`/api/v1/messages/${msg.body.message.id}`).set(bearer(alice.accessToken)).expect(204);
    await waitFor(() => named(sB.events, 'message:delete').length === 1);
    const history = await http().get(`/api/v1/conversations/${conv}/messages`).set(bearer(bob.accessToken));
    expect(history.body.messages[0]).toMatchObject({ body: null, reactions: [] });
    expect(history.body.messages[0].deletedAt).not.toBeNull();
    expect(await t.prisma.messageReaction.count()).toBe(0);
  });

  it('un administrateur de groupe peut supprimer le message d’un membre', async () => {
    const g = await group(alice, [bob]);
    const msg = await send(bob, g, 'hors sujet');
    await http().delete(`/api/v1/messages/${msg.body.message.id}`).set(bearer(alice.accessToken)).expect(204);
  });

  it('réactions : idempotentes, « mine » calculé pour chaque destinataire, liste fermée', async () => {
    const sA = await socketFor(alice);
    const msg = await send(alice, conv, 'Bravo');
    const url = (emoji: string) =>
      `/api/v1/messages/${msg.body.message.id}/reactions/${encodeURIComponent(emoji)}`;
    await http().put(url('🎉')).set(bearer(bob.accessToken)).expect(200);
    const twice = await http().put(url('🎉')).set(bearer(bob.accessToken)).expect(200);
    expect(twice.body.message.reactions).toEqual([{ emoji: '🎉', count: 1, mine: true }]);
    await waitFor(() => named(sA.events, 'message:update').length === 2);
    expect(named(sA.events, 'message:update').at(-1)?.['message']).toMatchObject({
      reactions: [{ emoji: '🎉', count: 1, mine: false }],
    });
    const removed = await http().delete(url('🎉')).set(bearer(bob.accessToken)).expect(200);
    expect(removed.body.message.reactions).toEqual([]);
    expect((await http().put(url('💩')).set(bearer(bob.accessToken))).status).toBe(400);
  });

  it('pièce jointe inexistante refusée', async () => {
    const res = await send(alice, conv, 'avec fichier', { attachmentFileIds: [randomUUID()] });
    expect(res.status).toBe(400);
  });

  it('message vide ou trop long refusé', async () => {
    expect((await send(alice, conv, '   ')).status).toBe(400);
    expect((await send(alice, conv, 'x'.repeat(10_001))).status).toBe(400);
  });
});

describe('Accusés et saisie en cours', () => {
  it('lu : pointeur diffusé, jamais en arrière ; l’expéditeur a lu son propre message', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await direct(alice, bob);
    const sA = await socketFor(alice);
    const m1 = await send(alice, conv, 'un');
    const m2 = await send(alice, conv, 'deux');

    await http()
      .post(`/api/v1/conversations/${conv}/read`)
      .set(bearer(bob.accessToken))
      .send({ messageId: m2.body.message.id })
      .expect(204);
    await waitFor(() => named(sA.events, 'message:read').length === 1);
    expect(named(sA.events, 'message:read')[0]).toEqual({
      conversationId: conv,
      userId: bob.userId,
      at: m2.body.message.createdAt,
    });

    // Accusé plus ancien reçu en retard : ignoré.
    await http()
      .post(`/api/v1/conversations/${conv}/read`)
      .set(bearer(bob.accessToken))
      .send({ messageId: m1.body.message.id })
      .expect(204);
    const detail = await http().get(`/api/v1/conversations/${conv}`).set(bearer(alice.accessToken));
    const byName = Object.fromEntries(
      detail.body.conversation.members.map((m: { user: { username: string } }) => [m.user.username, m]),
    );
    expect(byName['bob'].lastReadAt).toBe(m2.body.message.createdAt);
    expect(byName['bob'].lastDeliveredAt).toBe(m2.body.message.createdAt);
    expect(byName['alice'].lastReadAt).toBe(m2.body.message.createdAt);
    await new Promise((r) => setTimeout(r, 100));
    expect(named(sA.events, 'message:read')).toHaveLength(1);
  });

  it('reçu : accusé envoyé par socket, validé et vérifié', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const eve = await registerAndLogin(t, 'eve');
    const conv = await direct(alice, bob);
    const sA = await socketFor(alice);
    const sB = await socketFor(bob);
    const sE = await socketFor(eve);
    const msg = await send(alice, conv, 'bien reçu ?');

    const ack = await sB.socket.emitWithAck('message:delivered', {
      conversationId: conv,
      messageId: msg.body.message.id,
    });
    expect(ack).toEqual({ ok: true, data: null });
    await waitFor(() => named(sA.events, 'message:delivered').length === 1);

    expect(await sB.socket.emitWithAck('message:delivered', { conversationId: 'x' })).toMatchObject({
      ok: false,
    });
    const intrus = await sE.socket.emitWithAck('message:delivered', {
      conversationId: conv,
      messageId: msg.body.message.id,
    });
    expect(intrus).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('saisie en cours : diffusée aux autres membres seulement ; refusée aux non-membres', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const eve = await registerAndLogin(t, 'eve');
    const conv = await direct(alice, bob);
    const sA = await socketFor(alice);
    const sB = await socketFor(bob);
    const sE = await socketFor(eve);

    expect(await sA.socket.emitWithAck('typing:start', { conversationId: conv })).toEqual({
      ok: true,
      data: null,
    });
    await waitFor(() => named(sB.events, 'typing:start').length === 1);
    expect(named(sB.events, 'typing:start')[0]).toEqual({ conversationId: conv, userId: alice.userId });
    expect(named(sA.events, 'typing:start')).toHaveLength(0);

    expect(await sE.socket.emitWithAck('typing:start', { conversationId: conv })).toMatchObject({
      ok: false,
    });
    await sA.socket.emitWithAck('typing:stop', { conversationId: conv });
    await waitFor(() => named(sB.events, 'typing:stop').length === 1);
  });
});
