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

/**
 * Scénario 8 — résilience : les connexions interrompues se rétablissent proprement, sans dupliquer
 * les messages ni autoriser de sessions obsolètes. Plusieurs clients réels (Socket.IO + HTTP).
 */
let t: TestApp;
const sockets: Socket[] = [];
const http = () => request(t.app.getHttpServer());

beforeAll(async () => {
  t = await createTestApp({ REMOTE_DISCONNECT_GRACE_SECONDS: '2' });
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
type Payload = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const named = (events: { name: string; payload: unknown }[], name: string) =>
  events.filter((e) => e.name === name).map((e) => e.payload as Payload);

async function directConversation(a: LoggedIn, b: LoggedIn): Promise<string> {
  const res = await http()
    .post('/api/v1/conversations')
    .set(bearer(a.accessToken))
    .send({ type: 'DIRECT', userId: b.userId });
  return res.body.conversation.id as string;
}

const send = (u: LoggedIn, conversationId: string, body: string, clientMessageId: string = randomUUID()) =>
  http()
    .post(`/api/v1/conversations/${conversationId}/messages`)
    .set(bearer(u.accessToken))
    .send({ clientMessageId, body });

const history = async (u: LoggedIn, conversationId: string) =>
  (
    await http()
      .get(`/api/v1/conversations/${conversationId}/messages`)
      .set(bearer(u.accessToken))
      .expect(200)
  ).body.messages as { id: string; body: string }[];

describe('Scénario 8 — chat après une coupure', () => {
  it('un appareil reconnecté retrouve sa diffusion et rattrape exactement les messages manqués', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bobPc = await registerAndLogin(t, 'bob');
    const bobLaptop = await registerAndLogin(t, 'bob', { register: false });
    const conv = await directConversation(alice, bobPc);
    const pc = await socketFor(bobPc);
    const laptop = await socketFor(bobLaptop);

    await send(alice, conv, 'avant').expect(201);
    await waitFor(() => named(pc.events, 'message:new').length === 1);
    await waitFor(() => named(laptop.events, 'message:new').length === 1);

    // Coupure du PC de Bob : l'autre appareil continue de recevoir.
    pc.socket.disconnect();
    await send(alice, conv, 'pendant 1').expect(201);
    await send(alice, conv, 'pendant 2').expect(201);
    await waitFor(() => named(laptop.events, 'message:new').length === 3);
    expect(named(pc.events, 'message:new')).toHaveLength(1);

    // Reconnexion : rattrapage par l'historique, chaque message une seule fois…
    const back = await socketFor(bobPc);
    expect((await history(bobPc, conv)).map((m) => m.body)).toEqual(['avant', 'pendant 1', 'pendant 2']);
    // … et la diffusion reprend sur la nouvelle connexion (salles rejointes à nouveau).
    await send(alice, conv, 'après').expect(201);
    await waitFor(() => named(back.events, 'message:new').length === 1);
    expect(named(back.events, 'message:new')[0]?.['message'].body).toBe('après');
  });

  it('réponse perdue puis renvoi après reconnexion : un seul message, diffusé une seule fois', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await directConversation(alice, bob);
    const sAlice = await socketFor(alice);
    const clientMessageId = randomUUID();

    // Premier envoi : traité par le serveur, mais Bob n'a jamais reçu la réponse (coupure).
    const first = await send(bob, conv, 'une seule fois', clientMessageId).expect(201);
    // Renvois après reconnexion, dont deux simultanés.
    const retries = await Promise.all([
      send(bob, conv, 'une seule fois', clientMessageId),
      send(bob, conv, 'une seule fois', clientMessageId),
      send(bob, conv, 'une seule fois', clientMessageId),
    ]);
    for (const r of retries) expect(r.body.message.id).toBe(first.body.message.id);

    expect(await history(alice, conv)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 200));
    expect(named(sAlice.events, 'message:new')).toHaveLength(1);
  });
});

describe('Scénario 8 — aucune session obsolète', () => {
  it('session fermée pendant la coupure : ni le socket, ni l’API, ni le refresh token ne sont acceptés', async () => {
    const bobPc = await registerAndLogin(t, 'bob');
    const bobPhone = await registerAndLogin(t, 'bob', { register: false });
    const pc = await socketFor(bobPc);
    pc.socket.disconnect(); // PC hors ligne

    // Depuis un autre appareil, Bob ferme la session du PC.
    await http()
      .delete(`/api/v1/auth/sessions/${bobPc.sessionId}`)
      .set(bearer(bobPhone.accessToken))
      .expect(204);

    // Le PC revient avec son access token, encore valide cryptographiquement : tout est refusé.
    await expect(openSocket(t, bobPc.accessToken)).rejects.toThrow('UNAUTHENTICATED');
    await http().get('/api/v1/users/me').set(bearer(bobPc.accessToken)).expect(401);
    await http().post('/api/v1/auth/refresh').send({ refreshToken: bobPc.refreshToken }).expect(401);
    // L'autre appareil n'est pas affecté.
    await http().get('/api/v1/users/me').set(bearer(bobPhone.accessToken)).expect(200);
  });
});

describe('Scénario 8 — bureau à distance et coupure de l’ordinateur contrôlé', () => {
  async function activeSession() {
    const alice = await registerAndLogin(t, 'alice', { verified: true });
    const bob = await registerAndLogin(t, 'bob');
    await http()
      .patch(`/api/v1/devices/${alice.deviceId}`)
      .set(bearer(alice.accessToken))
      .send({ remoteControlEnabled: true })
      .expect(200);
    await directConversation(alice, bob);
    const sAlice = await socketFor(alice);
    const sBob = await socketFor(bob);
    const id = (
      await http()
        .post('/api/v1/remote-sessions/request')
        .set(bearer(bob.accessToken))
        .send({ deviceId: alice.deviceId })
        .expect(201)
    ).body.session.id as string;
    await http()
      .post(`/api/v1/remote-sessions/${id}/accept`)
      .set(bearer(alice.accessToken))
      .send({ allowMouse: true, allowKeyboard: true, durationMinutes: 30 })
      .expect(200);
    return { alice, bob, sAlice, sBob, id };
  }
  const status = async (u: LoggedIn, id: string) =>
    (await http().get(`/api/v1/remote-sessions/${id}`).set(bearer(u.accessToken)).expect(200)).body.session;

  it('reconnexion pendant le délai de grâce : la session continue', async () => {
    const { alice, sAlice, sBob, id } = await activeSession();
    sAlice.socket.disconnect();
    await new Promise((r) => setTimeout(r, 500));
    await socketFor(alice);
    await new Promise((r) => setTimeout(r, 2_500));
    expect((await status(alice, id)).status).toBe('ACTIVE');
    expect(named(sBob.events, 'remote:terminated')).toHaveLength(0);
  });

  it('au-delà du délai : session close, non réactivable, motif lisible par l’hôte qui revient', async () => {
    const { alice, bob, sAlice, sBob, id } = await activeSession();
    sAlice.socket.disconnect();
    await waitFor(() => named(sBob.events, 'remote:terminated').length === 1, 5_000);

    // L'hôte revient : il lit l'état réel (c'est ce que fait l'application pour s'arrêter localement).
    await socketFor(alice);
    const s = await status(alice, id);
    expect(s).toMatchObject({ status: 'TERMINATED', endReason: 'device_offline' });
    // Rien ne peut la ranimer.
    await http().post(`/api/v1/remote-sessions/${id}/join`).set(bearer(bob.accessToken)).expect(409);
    await http()
      .post(`/api/v1/remote-sessions/${id}/accept`)
      .set(bearer(alice.accessToken))
      .send({ allowMouse: true, allowKeyboard: true, durationMinutes: 30 })
      .expect(409);
  });
});
