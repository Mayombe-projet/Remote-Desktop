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
  t = await createTestApp({ REMOTE_REQUEST_TTL_SECONDS: '1', REMOTE_DISCONNECT_GRACE_SECONDS: '1' });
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

const trust = (owner: LoggedIn, userId: string) =>
  http().put(`/api/v1/remote-sessions/trusted/${userId}`).set(bearer(owner.accessToken));
const untrust = (owner: LoggedIn, userId: string) =>
  http().delete(`/api/v1/remote-sessions/trusted/${userId}`).set(bearer(owner.accessToken));

/** Alice (hôte, contrôle à distance activé depuis son PC, en ligne) et Bob (contact de confiance). */
async function setup({ trusted = true }: { trusted?: boolean } = {}) {
  const alice = await registerAndLogin(t, 'alice', { verified: true });
  const bob = await registerAndLogin(t, 'bob');
  await http()
    .patch(`/api/v1/devices/${alice.deviceId}`)
    .set(bearer(alice.accessToken))
    .send({ remoteControlEnabled: true, name: 'PC Alice' })
    .expect(200);
  await http()
    .post('/api/v1/conversations')
    .set(bearer(alice.accessToken))
    .send({ type: 'DIRECT', userId: bob.userId });
  if (trusted) await trust(alice, bob.userId).expect(200);
  const sAlice = await socketFor(alice);
  const sBob = await socketFor(bob);
  return { alice, bob, sAlice, sBob };
}

const requestControl = (u: LoggedIn, deviceId: string) =>
  http().post('/api/v1/remote-sessions/request').set(bearer(u.accessToken)).send({ deviceId });
const accept = (
  u: LoggedIn,
  id: string,
  body: object = { allowMouse: true, allowKeyboard: true, durationMinutes: 30 },
) => http().post(`/api/v1/remote-sessions/${id}/accept`).set(bearer(u.accessToken)).send(body);
const act = (u: LoggedIn, id: string, verb: 'reject' | 'join' | 'terminate') =>
  http().post(`/api/v1/remote-sessions/${id}/${verb}`).set(bearer(u.accessToken));

describe('Scénario 7 — demande, consentement, connexion, arrêt', () => {
  it('Bob demande le contrôle, Alice accepte sur son PC, les pairs sont échangés, Alice arrête', async () => {
    const { alice, bob, sAlice, sBob } = await setup();

    const devices = await http()
      .get('/api/v1/remote-sessions/devices')
      .set(bearer(bob.accessToken))
      .expect(200);
    expect(devices.body.devices).toEqual([
      {
        device: { id: alice.deviceId, name: 'PC Alice', platform: 'win32' },
        owner: { id: alice.userId, username: 'alice', fullName: 'alice Test', avatarId: null },
        mine: false,
        online: true,
      },
    ]);

    const req = await requestControl(bob, alice.deviceId).expect(201);
    const id: string = req.body.session.id;
    expect(req.body.session).toMatchObject({ status: 'PENDING', myRole: 'CONTROLLER', permissions: null });

    // La demande est présentée sur le PC d'Alice.
    await waitFor(() => named(sAlice.events, 'remote:request').length === 1);
    expect(named(sAlice.events, 'remote:request')[0]?.['session']).toMatchObject({
      id,
      myRole: 'HOST',
      controller: { user: { username: 'bob' } },
    });

    const accepted = await accept(alice, id, {
      allowMouse: true,
      allowKeyboard: false,
      durationMinutes: 30,
    }).expect(200);
    expect(accepted.body.session.status).toBe('ACTIVE');
    expect(accepted.body.session.permissions).toMatchObject({
      allowView: true,
      allowMouse: true,
      allowKeyboard: false,
    });
    const expiresIn = Date.parse(accepted.body.session.permissions.expiresAt) - Date.now();
    expect(expiresIn).toBeGreaterThan(29 * 60_000);
    expect(expiresIn).toBeLessThanOrEqual(30 * 60_000);
    expect(verifyPeerId(t.env.PEER_SERVER_SECRET, accepted.body.peer.peerId).valid).toBe(true);
    expect(accepted.body.remotePeerId).toBeNull();

    await waitFor(() => named(sBob.events, 'remote:accepted').length === 1);
    const joined = await act(bob, id, 'join').expect(200);
    expect(joined.body.remotePeerId).toBe(accepted.body.peer.peerId);
    await waitFor(() => named(sAlice.events, 'remote:controller-ready').length === 1);
    expect(named(sAlice.events, 'remote:controller-ready')[0]).toEqual({
      sessionId: id,
      peerId: joined.body.peer.peerId,
    });

    await act(alice, id, 'terminate').expect(204);
    await waitFor(() => named(sBob.events, 'remote:terminated').length === 1);
    expect(named(sBob.events, 'remote:terminated')[0]).toEqual({ sessionId: id, reason: 'host_stopped' });
    expect(named(sAlice.events, 'remote:terminated')).toHaveLength(1);

    const history = await http().get('/api/v1/remote-sessions').set(bearer(alice.accessToken)).expect(200);
    expect(history.body.sessions[0]).toMatchObject({
      id,
      status: 'TERMINATED',
      endReason: 'host_stopped',
      myRole: 'HOST',
    });
    const events = (
      await t.prisma.remoteSessionEvent.findMany({ where: { sessionId: id }, orderBy: { id: 'asc' } })
    ).map((e) => e.type);
    expect(events).toEqual(['requested', 'accepted', 'controller_joined', 'terminated:host_stopped']);
    const audit = (await t.prisma.auditLog.findMany({ where: { targetId: id }, orderBy: { id: 'asc' } })).map(
      (a) => a.action,
    );
    expect(audit).toEqual(['remote.requested', 'remote.accepted', 'remote.terminated']);
  });

  it('le propriétaire refuse : le contrôleur est prévenu et ne peut pas se connecter', async () => {
    const { alice, bob, sBob } = await setup();
    const id = (await requestControl(bob, alice.deviceId)).body.session.id;
    await act(alice, id, 'reject').expect(204);
    await waitFor(() => named(sBob.events, 'remote:rejected').length === 1);
    expect((await act(bob, id, 'join')).status).toBe(409);
    expect((await accept(alice, id)).status).toBe(409);
  });

  it('le contrôleur peut annuler sa demande ou arrêter la session', async () => {
    const { alice, bob, sAlice } = await setup();
    const id = (await requestControl(bob, alice.deviceId)).body.session.id;
    await act(bob, id, 'terminate').expect(204);
    await waitFor(() => named(sAlice.events, 'remote:terminated').length === 1);
    expect(named(sAlice.events, 'remote:terminated')[0]).toEqual({
      sessionId: id,
      reason: 'controller_stopped',
    });
  });
});

describe('Consentement : uniquement le propriétaire, depuis l’appareil contrôlé', () => {
  it('ni le contrôleur, ni un autre appareil du propriétaire ne peuvent accepter', async () => {
    const { alice, bob } = await setup();
    const aliceLaptop = await registerAndLogin(t, 'alice', { register: false });
    const id = (await requestControl(bob, alice.deviceId)).body.session.id;
    expect((await accept(bob, id)).status).toBe(404);
    const elsewhere = await accept(aliceLaptop, id);
    expect(elsewhere.status).toBe(403);
    expect(elsewhere.body.error.message).toContain('appareil contrôlé');
    // Mais le propriétaire peut arrêter depuis n'importe lequel de ses appareils.
    await accept(alice, id).expect(200);
    await act(aliceLaptop, id, 'terminate').expect(204);
  });

  it('seul l’appareil qui a fait la demande peut se connecter', async () => {
    const { alice, bob } = await setup();
    const bobLaptop = await registerAndLogin(t, 'bob', { register: false });
    const id = (await requestControl(bob, alice.deviceId)).body.session.id;
    await accept(alice, id).expect(200);
    expect((await act(bobLaptop, id, 'join')).status).toBe(403);
  });

  it('la durée accordée est bornée', async () => {
    const { alice, bob } = await setup();
    const id = (await requestControl(bob, alice.deviceId)).body.session.id;
    expect(
      (await accept(alice, id, { allowMouse: true, allowKeyboard: true, durationMinutes: 10_000 })).status,
    ).toBe(400);
  });
});

describe('Appareils contrôlables', () => {
  it('refuse : contrôle non activé, inconnu, sans conversation commune, hors ligne, appareil courant, déjà en session', async () => {
    const { alice, bob, sAlice } = await setup();
    const carol = await registerAndLogin(t, 'carol');
    const bobDevices = await http().get('/api/v1/remote-sessions/devices').set(bearer(carol.accessToken));
    expect(bobDevices.body.devices).toEqual([]); // Carol ne partage aucune conversation avec Alice
    expect((await requestControl(carol, alice.deviceId)).status).toBe(404);
    expect((await requestControl(alice, bob.deviceId)).status).toBe(404); // contrôle non activé chez Bob
    expect((await requestControl(alice, alice.deviceId)).status).toBe(400);

    await requestControl(bob, alice.deviceId).expect(201);
    expect((await requestControl(bob, alice.deviceId)).status).toBe(409);

    sAlice.socket.disconnect();
    await new Promise((r) => setTimeout(r, 100));
    const offline = await registerAndLogin(t, 'dave', { verified: true });
    await http()
      .patch(`/api/v1/devices/${offline.deviceId}`)
      .set(bearer(offline.accessToken))
      .send({ remoteControlEnabled: true });
    await http()
      .post('/api/v1/conversations')
      .set(bearer(offline.accessToken))
      .send({ type: 'DIRECT', userId: bob.userId });
    await trust(offline, bob.userId).expect(200);
    const res = await requestControl(bob, offline.deviceId);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('hors ligne');
  });

  it('on peut contrôler un autre de ses propres appareils', async () => {
    const alice = await registerAndLogin(t, 'alice', { verified: true });
    const laptop = await registerAndLogin(t, 'alice', { register: false });
    await http()
      .patch(`/api/v1/devices/${alice.deviceId}`)
      .set(bearer(alice.accessToken))
      .send({ remoteControlEnabled: true });
    await socketFor(alice);
    const devices = await http().get('/api/v1/remote-sessions/devices').set(bearer(laptop.accessToken));
    expect(devices.body.devices.map((d: Payload) => d['mine'])).toEqual([true]);
    await requestControl(laptop, alice.deviceId).expect(201);
  });
});

describe('Personnes de confiance', () => {
  it('une conversation commune ne suffit pas : il faut être ajouté par le propriétaire', async () => {
    const { alice, bob } = await setup({ trusted: false });
    const devices = await http().get('/api/v1/remote-sessions/devices').set(bearer(bob.accessToken));
    expect(devices.body.devices).toEqual([]);
    expect((await requestControl(bob, alice.deviceId)).status).toBe(404);

    const added = await trust(alice, bob.userId).expect(200);
    expect(added.body.people).toEqual([
      expect.objectContaining({ id: bob.userId, username: 'bob', fullName: 'bob Test', avatarId: null }),
    ]);
    await requestControl(bob, alice.deviceId).expect(201);
  });

  it('on ne peut faire confiance qu’à un contact, jamais à soi-même ni à un inconnu', async () => {
    const { alice } = await setup({ trusted: false });
    const stranger = await registerAndLogin(t, 'mallory');
    expect((await trust(alice, stranger.userId)).status).toBe(404);
    expect((await trust(alice, alice.userId)).status).toBe(400);
    const list = await http()
      .get('/api/v1/remote-sessions/trusted')
      .set(bearer(alice.accessToken))
      .expect(200);
    expect(list.body.people).toEqual([]);
  });

  it('retirer la confiance ferme la demande en cours et bloque les suivantes', async () => {
    const { alice, bob, sBob } = await setup();
    const req = await requestControl(bob, alice.deviceId).expect(201);
    const id: string = req.body.session.id;

    const left = await untrust(alice, bob.userId).expect(200);
    expect(left.body.people).toEqual([]);
    await waitFor(() => named(sBob.events, 'remote:terminated').length === 1);
    expect(named(sBob.events, 'remote:terminated')[0]).toEqual({ sessionId: id, reason: 'trust_revoked' });
    expect((await requestControl(bob, alice.deviceId)).status).toBe(404);
  });
});

describe('Historique', () => {
  it('chacun retire une session de SON historique ; une session en cours ne se retire pas', async () => {
    const { alice, bob } = await setup();
    const id: string = (await requestControl(bob, alice.deviceId).expect(201)).body.session.id;
    const del = (u: LoggedIn, path = id) =>
      http().delete(`/api/v1/remote-sessions/${path}`).set(bearer(u.accessToken));
    const list = async (u: LoggedIn) =>
      (await http().get('/api/v1/remote-sessions').set(bearer(u.accessToken)).expect(200)).body.sessions;

    expect((await del(bob)).status).toBe(409); // encore en attente
    await act(bob, id, 'terminate').expect(204);

    await del(bob).expect(204);
    expect(await list(bob)).toEqual([]);
    expect(await list(alice)).toHaveLength(1); // Alice garde la sienne

    const eve = await registerAndLogin(t, 'eve');
    expect((await del(eve)).status).toBe(404);

    const cleared = await http().delete('/api/v1/remote-sessions').set(bearer(alice.accessToken)).expect(200);
    expect(cleared.body.removed).toBe(1);
    expect(await list(alice)).toEqual([]);
  });
});

describe('Coupures automatiques', () => {
  it('demande sans réponse : expirée', async () => {
    const { alice, bob, sBob } = await setup();
    const id = (await requestControl(bob, alice.deviceId)).body.session.id;
    await waitFor(() => named(sBob.events, 'remote:terminated').length === 1, 4000);
    expect(named(sBob.events, 'remote:terminated')[0]).toEqual({ sessionId: id, reason: 'request_expired' });
    expect((await t.prisma.remoteSession.findUniqueOrThrow({ where: { id } })).status).toBe('EXPIRED');
    expect((await accept(alice, id)).status).toBe(409);
  });

  it('contrôle à distance désactivé sur l’appareil : session coupée immédiatement', async () => {
    const { alice, bob, sBob } = await setup();
    const id = (await requestControl(bob, alice.deviceId)).body.session.id;
    await accept(alice, id).expect(200);
    await http()
      .patch(`/api/v1/devices/${alice.deviceId}`)
      .set(bearer(alice.accessToken))
      .send({ remoteControlEnabled: false })
      .expect(200);
    await waitFor(() => named(sBob.events, 'remote:terminated').length === 1);
    expect(named(sBob.events, 'remote:terminated')[0]).toEqual({ sessionId: id, reason: 'revoked' });
  });

  it('appareil hôte déconnecté : session coupée après le délai de grâce', async () => {
    const { alice, bob, sAlice, sBob } = await setup();
    const id = (await requestControl(bob, alice.deviceId)).body.session.id;
    await accept(alice, id).expect(200);
    sAlice.socket.disconnect();
    await waitFor(() => named(sBob.events, 'remote:terminated').length === 1, 5000);
    expect(named(sBob.events, 'remote:terminated')[0]).toEqual({ sessionId: id, reason: 'device_offline' });
  });

  it('un tiers ne voit ni ne pilote la session (404)', async () => {
    const { alice, bob } = await setup();
    const eve = await registerAndLogin(t, 'eve');
    const id = (await requestControl(bob, alice.deviceId)).body.session.id;
    expect((await http().get(`/api/v1/remote-sessions/${id}`).set(bearer(eve.accessToken))).status).toBe(404);
    expect((await act(eve, id, 'terminate')).status).toBe(404);
    expect((await act(eve, id, 'join')).status).toBe(404);
  });
});
