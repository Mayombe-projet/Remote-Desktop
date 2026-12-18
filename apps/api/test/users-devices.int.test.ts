import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bearer,
  createTestApp,
  linkUsers,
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

async function socketFor(token: string) {
  const s = await openSocket(t, token);
  sockets.push(s.socket);
  return s;
}

describe('Profil (GET/PATCH /users/me)', () => {
  it('renvoie le profil complet avec statut et langue', async () => {
    const a = await registerAndLogin(t, 'alice');
    const res = await http().get('/api/v1/users/me').set(bearer(a.accessToken)).expect(200);
    expect(res.body.user).toMatchObject({
      username: 'alice',
      fullName: 'alice Test',
      statusMessage: null,
      presenceStatus: 'AVAILABLE',
      locale: 'fr',
    });
  });

  it('modifie le nom, le message et le statut ; un message vide est effacé', async () => {
    const a = await registerAndLogin(t, 'alice');
    const res = await http()
      .patch('/api/v1/users/me')
      .set(bearer(a.accessToken))
      .send({ fullName: '  Alice Martin ', statusMessage: 'En réunion', presenceStatus: 'BUSY' })
      .expect(200);
    expect(res.body.user).toMatchObject({
      fullName: 'Alice Martin',
      statusMessage: 'En réunion',
      presenceStatus: 'BUSY',
    });
    const cleared = await http()
      .patch('/api/v1/users/me')
      .set(bearer(a.accessToken))
      .send({ statusMessage: '   ' })
      .expect(200);
    expect(cleared.body.user.statusMessage).toBeNull();
    expect(await t.prisma.auditLog.count({ where: { action: 'user.profile_updated' } })).toBe(2);
  });

  it('refuse une modification vide, un statut inconnu ou des champs non modifiables', async () => {
    const a = await registerAndLogin(t, 'alice');
    expect((await http().patch('/api/v1/users/me').set(bearer(a.accessToken)).send({})).status).toBe(400);
    const bad = await http()
      .patch('/api/v1/users/me')
      .set(bearer(a.accessToken))
      .send({ presenceStatus: 'GHOST' });
    expect(bad.status).toBe(400);
    // email/username ne sont pas modifiables par cette route : ignorés, donc « aucune modification ».
    const res = await http()
      .patch('/api/v1/users/me')
      .set(bearer(a.accessToken))
      .send({ email: 'pirate@example.com', username: 'root' });
    expect(res.status).toBe(400);
    const me = await http().get('/api/v1/users/me').set(bearer(a.accessToken));
    expect(me.body.user.email).toBe('alice@example.com');
  });
});

describe('Consultation et recherche d’utilisateurs', () => {
  it('ne révèle jamais l’adresse e-mail et masque la présence sans conversation commune', async () => {
    const a = await registerAndLogin(t, 'alice');
    const b = await registerAndLogin(t, 'bob');
    const res = await http().get(`/api/v1/users/${b.userId}`).set(bearer(a.accessToken)).expect(200);
    expect(res.body.user).toEqual({
      id: b.userId,
      username: 'bob',
      fullName: 'bob Test',
      avatarId: null,
      statusMessage: null,
      presence: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('@example.com');
  });

  it('montre la présence aux membres d’une conversation commune', async () => {
    const a = await registerAndLogin(t, 'alice');
    const b = await registerAndLogin(t, 'bob');
    await linkUsers(t, a.userId, b.userId);
    const offline = await http().get(`/api/v1/users/${b.userId}`).set(bearer(a.accessToken));
    expect(offline.body.user.presence).toMatchObject({ online: false, status: null });

    await socketFor(b.accessToken);
    const online = await http().get(`/api/v1/users/${b.userId}`).set(bearer(a.accessToken));
    expect(online.body.user.presence).toMatchObject({ online: true, status: 'AVAILABLE' });
  });

  it('un utilisateur INVISIBLE apparaît hors ligne, sans date de dernière activité', async () => {
    const a = await registerAndLogin(t, 'alice');
    const b = await registerAndLogin(t, 'bob');
    await linkUsers(t, a.userId, b.userId);
    await http().patch('/api/v1/users/me').set(bearer(b.accessToken)).send({ presenceStatus: 'INVISIBLE' });
    await socketFor(b.accessToken);
    const res = await http().get(`/api/v1/users/${b.userId}`).set(bearer(a.accessToken));
    expect(res.body.user.presence).toEqual({ online: false, status: null, lastSeenAt: null });
  });

  it('recherche par nom d’utilisateur ou nom complet, jamais par e-mail', async () => {
    const a = await registerAndLogin(t, 'alice');
    await registerAndLogin(t, 'bob');
    await registerAndLogin(t, 'bobette');
    const byUsername = await http().get('/api/v1/users?q=bob').set(bearer(a.accessToken)).expect(200);
    expect(byUsername.body.users.map((u: { username: string }) => u.username)).toEqual(['bob', 'bobette']);
    const byName = await http().get('/api/v1/users?q=TEST').set(bearer(a.accessToken)).expect(200);
    expect(byName.body.users).toHaveLength(2); // alice s'exclut elle-même
    const byEmail = await http().get('/api/v1/users?q=bob@example').set(bearer(a.accessToken)).expect(200);
    expect(byEmail.body.users).toHaveLength(0);
    expect((await http().get('/api/v1/users?q=b').set(bearer(a.accessToken))).status).toBe(400);
  });

  it('404 pour un compte désactivé ou inexistant', async () => {
    const a = await registerAndLogin(t, 'alice');
    const b = await registerAndLogin(t, 'bob');
    await t.prisma.user.update({ where: { id: b.userId }, data: { status: 'DISABLED' } });
    expect((await http().get(`/api/v1/users/${b.userId}`).set(bearer(a.accessToken))).status).toBe(404);
    expect((await http().get('/api/v1/users/pas-un-uuid').set(bearer(a.accessToken))).status).toBe(400);
  });
});

describe('Accueil : contacts en ligne', () => {
  const online = async (u: { accessToken: string }) =>
    (await http().get('/api/v1/users/contacts/online').set(bearer(u.accessToken)).expect(200)).body.users.map(
      (x: { username: string }) => x.username,
    ) as string[];

  it('seulement conversations, groupes et listes de confiance ; jamais un inconnu', async () => {
    const me = await registerAndLogin(t, 'moi');
    const direct = await registerAndLogin(t, 'direct');
    const member = await registerAndLogin(t, 'membre');
    const trusted = await registerAndLogin(t, 'confiance');
    const truster = await registerAndLogin(t, 'meconfie');
    const stranger = await registerAndLogin(t, 'inconnu');
    for (const u of [direct, member, trusted, truster, stranger]) await socketFor(u.accessToken);

    await http()
      .post('/api/v1/conversations')
      .set(bearer(me.accessToken))
      .send({ type: 'DIRECT', userId: direct.userId })
      .expect(201);
    await http()
      .post('/api/v1/conversations')
      .set(bearer(member.accessToken))
      .send({ type: 'GROUP', title: 'Projet', memberIds: [me.userId] })
      .expect(201);
    // Personnes de confiance (il faut un contact pour les ajouter), puis on quitte la conversation :
    // la relation de confiance suffit à voir la présence.
    for (const [owner, other, path] of [
      [me, trusted, 'remote-sessions/trusted'],
      [truster, me, 'files/trusted'],
    ] as const) {
      const c = await http()
        .post('/api/v1/conversations')
        .set(bearer(owner.accessToken))
        .send({ type: 'GROUP', title: 'Tmp', memberIds: [other.userId] })
        .expect(201);
      await http().put(`/api/v1/${path}/${other.userId}`).set(bearer(owner.accessToken)).expect(200);
      await http()
        .delete(`/api/v1/conversations/${c.body.conversation.id}/members/${other.userId}`)
        .set(bearer(owner.accessToken))
        .expect((r) => expect(r.status).toBeLessThan(300));
    }

    const names = await online(me);
    expect(names.sort()).toEqual(['confiance', 'direct', 'meconfie', 'membre']);
    expect(names).not.toContain('inconnu');
    // Un inconnu ne voit pas non plus ma présence, même en me ciblant directement.
    await socketFor(me.accessToken);
    const view = await http().get(`/api/v1/users/${me.userId}`).set(bearer(stranger.accessToken));
    expect(view.body.user?.presence ?? null).toBeNull();
    expect(await online(stranger)).toEqual([]);
  });

  it('mode invisible : absent de la liste', async () => {
    const me = await registerAndLogin(t, 'moi');
    const bob = await registerAndLogin(t, 'bob');
    await linkUsers(t, me.userId, bob.userId);
    await socketFor(bob.accessToken);
    expect(await online(me)).toEqual(['bob']);
    await http()
      .patch('/api/v1/users/me')
      .set(bearer(bob.accessToken))
      .send({ presenceStatus: 'INVISIBLE' })
      .expect(200);
    expect(await online(me)).toEqual([]);
  });
});

describe('Appareils', () => {
  it('liste les appareils avec l’appareil courant et l’état en ligne', async () => {
    const pc = await registerAndLogin(t, 'alice');
    const laptop = await registerAndLogin(t, 'alice', { register: false });
    await socketFor(laptop.accessToken);
    const res = await http().get('/api/v1/devices').set(bearer(pc.accessToken)).expect(200);
    const byId = Object.fromEntries(res.body.devices.map((d: { id: string }) => [d.id, d]));
    expect(res.body.devices).toHaveLength(2);
    expect(byId[pc.deviceId]).toMatchObject({ current: true, online: false, remoteControlEnabled: false });
    expect(byId[laptop.deviceId]).toMatchObject({ current: false, online: true });
    expect(byId[laptop.deviceId].lastSeenAt).not.toBeNull();
  });

  it('ne montre ni ne modifie les appareils d’un autre utilisateur', async () => {
    const a = await registerAndLogin(t, 'alice');
    const b = await registerAndLogin(t, 'bob');
    const list = await http().get('/api/v1/devices').set(bearer(a.accessToken));
    expect(list.body.devices.map((d: { id: string }) => d.id)).toEqual([a.deviceId]);
    const patch = await http()
      .patch(`/api/v1/devices/${b.deviceId}`)
      .set(bearer(a.accessToken))
      .send({ name: 'x' });
    expect(patch.status).toBe(404);
    expect((await http().delete(`/api/v1/devices/${b.deviceId}`).set(bearer(a.accessToken))).status).toBe(
      404,
    );
  });

  it('renomme un appareil et notifie les autres sessions du propriétaire', async () => {
    const pc = await registerAndLogin(t, 'alice');
    const laptop = await registerAndLogin(t, 'alice', { register: false });
    const { events } = await socketFor(laptop.accessToken);
    const res = await http()
      .patch(`/api/v1/devices/${pc.deviceId}`)
      .set(bearer(pc.accessToken))
      .send({ name: 'Bureau' })
      .expect(200);
    expect(res.body.device.name).toBe('Bureau');
    await waitFor(() => events.some((e) => e.name === 'device:changed'));
  });

  it('prévient en temps réel les sessions de l’utilisateur quand son e-mail est confirmé', async () => {
    const pc = await registerAndLogin(t, 'alice');
    const { events } = await socketFor(pc.accessToken);
    const token = t.mailer.tokenFor('alice@example.com');
    await http().get(`/api/v1/auth/verify-email?token=${token}`).expect(200);
    await waitFor(() => events.some((e) => e.name === 'user:email-verified'));
    const event = events.find((e) => e.name === 'user:email-verified');
    expect(event?.payload).toMatchObject({ userId: pc.userId });
  });

  it('active le contrôle à distance uniquement depuis l’appareil concerné, avec e-mail vérifié', async () => {
    const pc = await registerAndLogin(t, 'alice');
    const laptop = await registerAndLogin(t, 'alice', { register: false });
    const enable = (from: string, deviceId: string) =>
      http().patch(`/api/v1/devices/${deviceId}`).set(bearer(from)).send({ remoteControlEnabled: true });

    const unverified = await enable(pc.accessToken, pc.deviceId);
    expect(unverified.status).toBe(403);
    expect(unverified.body.error.message).toContain('e-mail');

    await t.prisma.user.update({ where: { id: pc.userId }, data: { emailVerifiedAt: new Date() } });
    const fromElsewhere = await enable(laptop.accessToken, pc.deviceId);
    expect(fromElsewhere.status).toBe(403);
    expect((await enable(pc.accessToken, pc.deviceId)).body.device.remoteControlEnabled).toBe(true);

    // La désactivation est permise depuis n'importe quel appareil.
    const disable = await http()
      .patch(`/api/v1/devices/${pc.deviceId}`)
      .set(bearer(laptop.accessToken))
      .send({ remoteControlEnabled: false })
      .expect(200);
    expect(disable.body.device.remoteControlEnabled).toBe(false);
    const actions = (await t.prisma.auditLog.findMany({ where: { targetId: pc.deviceId } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(['device.remote_control_enabled', 'device.remote_control_disabled']);
  });

  it('révoque un appareil : sessions fermées, socket coupé, contrôle à distance désactivé', async () => {
    const pc = await registerAndLogin(t, 'alice', { verified: true });
    const laptop = await registerAndLogin(t, 'alice', { register: false });
    await http()
      .patch(`/api/v1/devices/${laptop.deviceId}`)
      .set(bearer(laptop.accessToken))
      .send({ remoteControlEnabled: true })
      .expect(200);
    const { socket } = await socketFor(laptop.accessToken);
    const disconnected = new Promise<string>((r) => socket.once('disconnect', r));

    await http().delete(`/api/v1/devices/${laptop.deviceId}`).set(bearer(pc.accessToken)).expect(204);
    expect(await disconnected).toBe('io server disconnect');
    expect((await http().get('/api/v1/users/me').set(bearer(laptop.accessToken))).status).toBe(401);
    expect(
      (await http().post('/api/v1/auth/refresh').send({ refreshToken: laptop.refreshToken })).status,
    ).toBe(401);
    const stored = await t.prisma.device.findUniqueOrThrow({ where: { id: laptop.deviceId } });
    expect(stored.revokedAt).not.toBeNull();
    expect(stored.remoteControlEnabled).toBe(false);
    const list = await http().get('/api/v1/devices').set(bearer(pc.accessToken));
    expect(list.body.devices.map((d: { id: string }) => d.id)).toEqual([pc.deviceId]);
  });
});

describe('Présence temps réel', () => {
  it('diffuse user:online / user:offline aux seuls membres d’une conversation commune', async () => {
    const a = await registerAndLogin(t, 'alice');
    const b = await registerAndLogin(t, 'bob');
    const c = await registerAndLogin(t, 'carol');
    await linkUsers(t, a.userId, b.userId);
    const alice = await socketFor(a.accessToken);
    const carol = await socketFor(c.accessToken);

    const bob = await socketFor(b.accessToken);
    await waitFor(() => alice.events.some((e) => e.name === 'user:online'));
    expect(alice.events.find((e) => e.name === 'user:online')?.payload).toEqual({
      userId: b.userId,
      status: 'AVAILABLE',
    });

    bob.socket.disconnect();
    await waitFor(() => alice.events.some((e) => e.name === 'user:offline'));
    await new Promise((r) => setTimeout(r, 100));
    expect(carol.events.filter((e) => e.name.startsWith('user:'))).toHaveLength(0);
  });

  it('un second appareil ne rediffuse pas user:online ; device:online va au seul propriétaire', async () => {
    const a = await registerAndLogin(t, 'alice');
    const b1 = await registerAndLogin(t, 'bob');
    const b2 = await registerAndLogin(t, 'bob', { register: false });
    await linkUsers(t, a.userId, b1.userId);
    const alice = await socketFor(a.accessToken);
    const bobPc = await socketFor(b1.accessToken);
    await waitFor(() => alice.events.some((e) => e.name === 'user:online'));

    await socketFor(b2.accessToken);
    // Le PC de Bob a d'abord reçu la mise en ligne de son propre appareil, puis celle du second.
    const deviceOnline = () =>
      bobPc.events
        .filter((e) => e.name === 'device:online')
        .map((e) => (e.payload as { deviceId: string }).deviceId);
    await waitFor(() => deviceOnline().includes(b2.deviceId));
    expect(deviceOnline()).toEqual([b1.deviceId, b2.deviceId]);
    await new Promise((r) => setTimeout(r, 100));
    expect(alice.events.filter((e) => e.name === 'user:online')).toHaveLength(1);
    // Alice ne reçoit que les événements de ses propres appareils, jamais ceux de Bob.
    const aliceDeviceIds = alice.events
      .filter((e) => e.name.startsWith('device:'))
      .map((e) => (e.payload as { deviceId: string }).deviceId);
    expect(aliceDeviceIds).toEqual([a.deviceId]);
  });

  it('passer en INVISIBLE diffuse user:offline, revenir diffuse user:online avec le statut', async () => {
    const a = await registerAndLogin(t, 'alice');
    const b = await registerAndLogin(t, 'bob');
    await linkUsers(t, a.userId, b.userId);
    const alice = await socketFor(a.accessToken);
    await socketFor(b.accessToken);
    await waitFor(() => alice.events.some((e) => e.name === 'user:online'));

    await http().patch('/api/v1/users/me').set(bearer(b.accessToken)).send({ presenceStatus: 'INVISIBLE' });
    await waitFor(() => alice.events.some((e) => e.name === 'user:offline'));
    await http().patch('/api/v1/users/me').set(bearer(b.accessToken)).send({ presenceStatus: 'BUSY' });
    await waitFor(() => alice.events.filter((e) => e.name === 'user:online').length === 2);
    expect(alice.events.at(-1)?.payload).toEqual({ userId: b.userId, status: 'BUSY' });
  });
});

describe('Photo de profil (/users/me/avatar)', () => {
  // Plus petit JPEG reconnu : signature SOI + APP0, le reste n'est pas décodé par le serveur.
  const jpeg = (seed: number) =>
    Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, seed)]).toString('base64');
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(32),
  ]).toString('base64');

  it('enregistre, sert, remplace puis retire la photo ; elle apparaît dans les fiches des autres', async () => {
    const a = await registerAndLogin(t, 'alice');
    const b = await registerAndLogin(t, 'bob');
    await linkUsers(t, a.userId, b.userId);

    const first = await http()
      .put('/api/v1/users/me/avatar')
      .set(bearer(a.accessToken))
      .send({ contentType: 'image/jpeg', data: jpeg(1) })
      .expect(200);
    const firstId = first.body.user.avatarId as string;
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/);

    // Bob voit l'identifiant dans la recherche et peut lire l'image.
    const found = await http().get('/api/v1/users?q=alice').set(bearer(b.accessToken)).expect(200);
    expect(found.body.users[0].avatarId).toBe(firstId);
    const img = await http()
      .get(`/api/v1/users/${a.userId}/avatar/${firstId}`)
      .set(bearer(b.accessToken))
      .expect(200);
    expect(img.body.avatar).toEqual({ contentType: 'image/jpeg', data: jpeg(1) });

    // La photo n'est pas un document : absente de « mes fichiers ».
    const mine = await http().get('/api/v1/files').set(bearer(a.accessToken)).expect(200);
    expect(mine.body.files).toHaveLength(0);

    // Remplacement : nouvel identifiant, l'ancien n'est plus servi.
    const second = await http()
      .put('/api/v1/users/me/avatar')
      .set(bearer(a.accessToken))
      .send({ contentType: 'image/png', data: png })
      .expect(200);
    expect(second.body.user.avatarId).not.toBe(firstId);
    await http().get(`/api/v1/users/${a.userId}/avatar/${firstId}`).set(bearer(b.accessToken)).expect(404);
    expect(await t.prisma.file.count({ where: { ownerId: a.userId } })).toBe(1);

    const removed = await http().delete('/api/v1/users/me/avatar').set(bearer(a.accessToken)).expect(200);
    expect(removed.body.user.avatarId).toBeNull();
    expect(await t.prisma.file.count({ where: { ownerId: a.userId } })).toBe(0);
  });

  it("refuse un contenu qui n'est pas l'image annoncée, ou trop lourd", async () => {
    const a = await registerAndLogin(t, 'alice');
    const send = (body: object) =>
      http().put('/api/v1/users/me/avatar').set(bearer(a.accessToken)).send(body);

    await send({ contentType: 'image/png', data: jpeg(2) }).expect(400);
    await send({ contentType: 'image/jpeg', data: Buffer.from('<svg/>').toString('base64') }).expect(400);
    await send({ contentType: 'image/gif', data: jpeg(3) }).expect(400);
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(70 * 1024)]).toString(
      'base64',
    );
    expect([400, 413]).toContain((await send({ contentType: 'image/jpeg', data: big })).status);

    const me = await http().get('/api/v1/users/me').set(bearer(a.accessToken)).expect(200);
    expect(me.body.user.avatarId).toBeNull();
  });
});
