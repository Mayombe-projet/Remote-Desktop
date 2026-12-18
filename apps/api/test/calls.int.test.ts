import { createHmac } from 'node:crypto';
import { verifyPeerId } from '@bureau/shared/node';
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
  t = await createTestApp({
    CALL_RING_TIMEOUT_SECONDS: '1',
    CALL_DISCONNECT_GRACE_SECONDS: '1',
    CALL_MAX_PARTICIPANTS: '3',
    TURN_SERVER_URL: 'turn:turn.test:3478?transport=udp',
    STUN_SERVER_URL: 'stun:turn.test:3478',
  });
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
  events.filter((e) => e.name === name).map((e) => e.payload as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any

async function conversation(owner: LoggedIn, others: LoggedIn[]): Promise<string> {
  const body =
    others.length === 1
      ? { type: 'DIRECT', userId: others[0]?.userId }
      : { type: 'GROUP', title: 'Équipe', memberIds: others.map((o) => o.userId) };
  const res = await http().post('/api/v1/conversations').set(bearer(owner.accessToken)).send(body);
  return res.body.conversation.id;
}

const startCall = (u: LoggedIn, conversationId: string, type = 'VIDEO') =>
  http().post('/api/v1/calls').set(bearer(u.accessToken)).send({ conversationId, type });
const action = (u: LoggedIn, callId: string, verb: 'join' | 'reject' | 'leave' | 'end') =>
  http().post(`/api/v1/calls/${callId}/${verb}`).set(bearer(u.accessToken));

describe('Scénario 5 — signalisation d’un appel audio/vidéo', () => {
  it('appel, sonnerie, acceptation, échange des pairs, fin et historique', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await conversation(alice, [bob]);
    const sA = await socketFor(alice);
    const sB = await socketFor(bob);

    const started = await startCall(alice, conv).expect(201);
    const callId: string = started.body.call.id;
    expect(started.body.call).toMatchObject({
      status: 'RINGING',
      type: 'VIDEO',
      topology: 'MESH',
      title: 'bob Test',
    });
    // Identifiant de pair signé, accepté par le PeerServer.
    expect(verifyPeerId(t.env.PEER_SERVER_SECRET, started.body.peer.peerId).valid).toBe(true);
    expect(started.body.peer).toMatchObject({ host: 'localhost', port: 9100, secure: false, key: 'bureau' });

    // Bob est appelé ; il ne voit pas encore l'identifiant de pair d'Alice (il n'a pas rejoint).
    await waitFor(() => named(sB.events, 'call:incoming').length === 1);
    const incoming = named(sB.events, 'call:incoming')[0]?.['call'];
    expect(incoming.participants.every((p: { peerId: string | null }) => p.peerId === null)).toBe(true);

    const joined = await action(bob, callId, 'join').expect(200);
    expect(joined.body.call.status).toBe('ACTIVE');
    // Une fois dans l'appel, Bob voit le pair d'Alice ; Alice est avertie avec celui de Bob.
    const alicePeer = joined.body.call.participants.find(
      (p: { user: { username: string } }) => p.user.username === 'alice',
    );
    expect(alicePeer.peerId).toBe(started.body.peer.peerId);
    await waitFor(() => named(sA.events, 'call:participant-joined').length === 1);
    expect(named(sA.events, 'call:participant-joined')[0]).toEqual({
      callId,
      userId: bob.userId,
      peerId: joined.body.peer.peerId,
    });

    await action(bob, callId, 'end').expect(204);
    await waitFor(() => named(sA.events, 'call:ended').length === 1);
    expect(named(sA.events, 'call:ended')[0]).toEqual({ callId, reason: 'ended' });

    const history = await http().get('/api/v1/calls').set(bearer(alice.accessToken)).expect(200);
    expect(history.body.calls[0]).toMatchObject({ id: callId, status: 'ENDED' });
    expect(history.body.calls[0].startedAt).not.toBeNull();
    expect(history.body.calls[0].endedAt).not.toBeNull();
    const events = (await t.prisma.callEvent.findMany({ where: { callId }, orderBy: { id: 'asc' } })).map(
      (e) => e.type,
    );
    expect(events).toEqual(['created', 'joined', 'ended', 'finished:ended']);
  });

  it('identifiants TURN éphémères conformes (HMAC-SHA1, expiration)', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const res = await http().get('/api/v1/calls/ice').set(bearer(alice.accessToken)).expect(200);
    const turn = res.body.iceServers.find((s: { urls: string[] }) => s.urls[0]?.startsWith('turn:'));
    const [expiry, userId] = turn.username.split(':');
    expect(userId).toBe(alice.userId);
    const ttl = Number(expiry) - Math.floor(Date.now() / 1000);
    expect(ttl).toBeGreaterThan(3500);
    expect(ttl).toBeLessThanOrEqual(3600);
    const expected = createHmac('sha1', t.env.TURN_STATIC_AUTH_SECRET).update(turn.username).digest('base64');
    expect(turn.credential).toBe(expected);
    expect(res.body.iceServers.find((s: { urls: string[] }) => s.urls[0]?.startsWith('stun:'))).toEqual({
      urls: ['stun:turn.test:3478'],
    });
  });

  it('refus : l’appel est refusé et l’appelant est prévenu', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await conversation(alice, [bob]);
    const sA = await socketFor(alice);
    const callId = (await startCall(alice, conv, 'AUDIO')).body.call.id;
    await action(bob, callId, 'reject').expect(204);
    await waitFor(() => named(sA.events, 'call:ended').length === 1);
    expect(named(sA.events, 'call:ended')[0]).toEqual({ callId, reason: 'rejected' });
    expect((await t.prisma.call.findUniqueOrThrow({ where: { id: callId } })).status).toBe('REJECTED');
  });

  it('sans réponse : appel manqué après le délai de sonnerie', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await conversation(alice, [bob]);
    const sB = await socketFor(bob);
    const callId = (await startCall(alice, conv)).body.call.id;
    await waitFor(() => named(sB.events, 'call:ended').length === 1, 4000);
    expect(named(sB.events, 'call:ended')[0]).toEqual({ callId, reason: 'missed' });
    expect((await t.prisma.call.findUniqueOrThrow({ where: { id: callId } })).status).toBe('MISSED');
    expect((await action(bob, callId, 'join')).status).toBe(409);
  });
});

describe('Règles d’accès et de capacité', () => {
  it('un non-membre ne peut ni appeler, ni voir, ni rejoindre (404)', async () => {
    const [alice, bob, eve] = await Promise.all(['alice', 'bob', 'eve'].map((n) => registerAndLogin(t, n)));
    if (!alice || !bob || !eve) throw new Error('setup');
    const conv = await conversation(alice, [bob]);
    expect((await startCall(eve, conv)).status).toBe(404);
    const callId = (await startCall(alice, conv)).body.call.id;
    expect((await http().get(`/api/v1/calls/${callId}`).set(bearer(eve.accessToken))).status).toBe(404);
    expect((await action(eve, callId, 'join')).status).toBe(404);
    expect((await http().get('/api/v1/calls').set(bearer(eve.accessToken))).body.calls).toEqual([]);
  });

  it('un seul appel en cours par conversation', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await conversation(alice, [bob]);
    const first = await startCall(alice, conv).expect(201);
    const second = await startCall(bob, conv);
    expect(second.status).toBe(409);
    expect(second.body.error.details).toEqual({ callId: first.body.call.id });
  });

  it('groupe : capacité maximale (mesh), quitter ≠ terminer, fin quand il reste moins de deux participants', async () => {
    const [a, b, c, d] = await Promise.all(
      ['alice', 'bob', 'carol', 'dave'].map((n) => registerAndLogin(t, n)),
    );
    if (!a || !b || !c || !d) throw new Error('setup');
    const conv = await conversation(a, [b, c, d]);
    const sA = await socketFor(a);
    const callId = (await startCall(a, conv)).body.call.id;
    await action(b, callId, 'join').expect(200);
    await action(c, callId, 'join').expect(200);
    const full = await action(d, callId, 'join');
    expect(full.status).toBe(409);
    expect(full.body.error.message).toContain('3 participants');

    // Bob (non initiateur) « raccroche » : il quitte seulement.
    await action(b, callId, 'end').expect(204);
    await waitFor(() => named(sA.events, 'call:participant-left').length === 1);
    expect((await t.prisma.call.findUniqueOrThrow({ where: { id: callId } })).status).toBe('ACTIVE');
    // Dave peut maintenant entrer.
    await action(d, callId, 'join').expect(200);
    await action(c, callId, 'leave').expect(204);
    await action(d, callId, 'leave').expect(204);
    await waitFor(() => named(sA.events, 'call:ended').length === 1);
    expect(named(sA.events, 'call:ended')[0]).toEqual({ callId, reason: 'empty' });
  });

  it('groupe : un membre rejoint un appel en cours (après refus, ou ajouté au groupe après le début)', async () => {
    const [a, b, c, d, e] = await Promise.all(
      ['alice', 'bob', 'carol', 'dave', 'eve'].map((n) => registerAndLogin(t, n)),
    );
    if (!a || !b || !c || !d || !e) throw new Error('setup');
    const conv = await conversation(a, [b, c]);
    const callId = (await startCall(a, conv)).body.call.id;
    await action(b, callId, 'join').expect(200);
    await action(c, callId, 'reject').expect(204);
    const ongoing = (u: LoggedIn) => http().get('/api/v1/calls/ongoing').set(bearer(u.accessToken));

    // Carol a refusé : l'appel continue et lui est proposé ; elle le rejoint.
    expect((await ongoing(c).expect(200)).body.calls.map((x: { id: string }) => x.id)).toEqual([callId]);
    await action(c, callId, 'join').expect(200);

    // Dave est ajouté au groupe pendant l'appel : il le voit et le rejoint.
    expect((await ongoing(d).expect(200)).body.calls).toEqual([]);
    await http()
      .post(`/api/v1/conversations/${conv}/members`)
      .set(bearer(a.accessToken))
      .send({ userIds: [d.userId] })
      .expect(201);
    expect((await ongoing(d).expect(200)).body.calls).toHaveLength(1);
    // Eve n'est pas membre : rien à voir, impossible d'entrer.
    expect((await ongoing(e).expect(200)).body.calls).toEqual([]);
    expect((await action(e, callId, 'join')).status).toBe(404);
  });

  it('un même utilisateur ne participe que depuis un appareil ; rejoindre à nouveau renouvelle le pair', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const bobLaptop = await registerAndLogin(t, 'bob', { register: false });
    const conv = await conversation(alice, [bob]);
    const sA = await socketFor(alice);
    const callId = (await startCall(alice, conv)).body.call.id;
    const first = await action(bob, callId, 'join').expect(200);
    expect((await action(bobLaptop, callId, 'join')).status).toBe(409);
    const again = await action(bob, callId, 'join').expect(200);
    expect(again.body.peer.peerId).not.toBe(first.body.peer.peerId);
    await waitFor(() => named(sA.events, 'call:participant-joined').length === 2);
    expect(named(sA.events, 'call:participant-joined')[1]?.['peerId']).toBe(again.body.peer.peerId);
  });
});

describe('Temps réel et résilience', () => {
  it('état des médias relayé aux autres participants uniquement', async () => {
    const [a, b, c] = await Promise.all(['alice', 'bob', 'carol'].map((n) => registerAndLogin(t, n)));
    if (!a || !b || !c) throw new Error('setup');
    const conv = await conversation(a, [b, c]);
    const sA = await socketFor(a);
    const sB = await socketFor(b);
    const sC = await socketFor(c);
    const callId = (await startCall(a, conv)).body.call.id;
    await action(b, callId, 'join').expect(200);
    const media = { audio: false, video: true, screen: true };
    expect(await sA.socket.emitWithAck('call:media-state', { callId, media })).toEqual({
      ok: true,
      data: null,
    });
    await waitFor(() => named(sB.events, 'call:media-state').length === 1);
    // Ancien client sans le champ « recording » : il vaut « false ».
    expect(named(sB.events, 'call:media-state')[0]).toEqual({
      callId,
      userId: a.userId,
      media: { ...media, recording: false },
    });
    // Carol, invitée mais pas dans l'appel, ne reçoit rien et ne peut rien émettre.
    expect(named(sC.events, 'call:media-state')).toHaveLength(0);
    expect(await sC.socket.emitWithAck('call:media-state', { callId, media })).toMatchObject({ ok: false });
    expect(
      await sA.socket.emitWithAck('call:media-state', { callId, media: { audio: 'oui' } }),
    ).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
  });

  it('enregistrement : les autres sont avertis, début et fin tracés une seule fois', async () => {
    const [a, b] = await Promise.all(['alice', 'bob'].map((n) => registerAndLogin(t, n)));
    if (!a || !b) throw new Error('setup');
    const conv = await conversation(a, [b]);
    const sA = await socketFor(a);
    const sB = await socketFor(b);
    const callId = (await startCall(a, conv)).body.call.id;
    await action(b, callId, 'join').expect(200);
    const on = { audio: true, video: true, screen: false, recording: true };
    for (const media of [on, { ...on, audio: false }, { ...on, recording: false }])
      expect(await sA.socket.emitWithAck('call:media-state', { callId, media })).toMatchObject({ ok: true });
    await waitFor(() => named(sB.events, 'call:media-state').length === 3);
    expect(named(sB.events, 'call:media-state')[0]).toMatchObject({
      userId: a.userId,
      media: { recording: true },
    });
    const events = await t.prisma.callEvent.findMany({
      where: { callId, type: { startsWith: 'recording' } },
      orderBy: { id: 'asc' },
    });
    expect(events.map((e) => [e.type, e.actorId])).toEqual([
      ['recording_started', a.userId],
      ['recording_stopped', a.userId],
    ]);
  });

  it('un appareil déconnecté quitte l’appel après le délai de grâce', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await conversation(alice, [bob]);
    const sA = await socketFor(alice);
    const sB = await socketFor(bob);
    const callId = (await startCall(alice, conv)).body.call.id;
    await action(bob, callId, 'join').expect(200);
    sB.socket.disconnect();
    await waitFor(() => named(sA.events, 'call:ended').length === 1, 5000);
    expect(named(sA.events, 'call:ended')[0]).toEqual({ callId, reason: 'empty' });
  });

  it('une reconnexion pendant le délai de grâce conserve la participation', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await conversation(alice, [bob]);
    const sA = await socketFor(alice);
    const sB = await socketFor(bob);
    const callId = (await startCall(alice, conv)).body.call.id;
    await action(bob, callId, 'join').expect(200);
    sB.socket.disconnect();
    await socketFor(bob);
    await new Promise((r) => setTimeout(r, 1800));
    expect(named(sA.events, 'call:ended')).toHaveLength(0);
    expect((await t.prisma.call.findUniqueOrThrow({ where: { id: callId } })).status).toBe('ACTIVE');
  });
});
