import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, device, PASSWORD, resetDatabase, type TestApp } from './support';

let t: TestApp;
const http = () => request(t.app.getHttpServer());

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t.close());
beforeEach(async () => {
  await resetDatabase(t.prisma);
  t.mailer.sent.length = 0;
});

const alice = { email: 'Alice@Example.com', username: 'Alice', fullName: 'Alice Martin', password: PASSWORD };

async function register(user = alice) {
  return http().post('/api/v1/auth/register').send(user);
}
async function login(identifier = 'alice@example.com', password = PASSWORD, dev = device()) {
  return http().post('/api/v1/auth/login').send({ identifier, password, device: dev });
}
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('Scénario 1 — inscription, connexion, session retrouvée', () => {
  it('crée un compte, se connecte, puis retrouve sa session via le refresh token', async () => {
    const reg = await register();
    expect(reg.status).toBe(201);
    expect(reg.body.user).toMatchObject({
      email: 'alice@example.com',
      username: 'alice',
      emailVerified: false,
    });

    const stored = await t.prisma.user.findUniqueOrThrow({ where: { email: 'alice@example.com' } });
    expect(stored.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(stored.passwordHash).not.toContain(PASSWORD);

    const log = await login();
    expect(log.status).toBe(200);
    expect(log.body.user.fullName).toBe('Alice Martin');
    expect(log.body.accessTokenExpiresIn).toBe(900);

    const me = await http().get('/api/v1/users/me').set(bearer(log.body.accessToken));
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe('alice');

    // « Redémarrage » du client : seul le refresh token est conservé.
    const ref = await http().post('/api/v1/auth/refresh').send({ refreshToken: log.body.refreshToken });
    expect(ref.status).toBe(200);
    expect(ref.body.sessionId).toBe(log.body.sessionId);
    const me2 = await http().get('/api/v1/users/me').set(bearer(ref.body.accessToken));
    expect(me2.body.user.id).toBe(me.body.user.id);
  });

  it('accepte la connexion par nom d’utilisateur', async () => {
    await register();
    expect((await login('ALICE')).status).toBe(200);
  });

  it('enregistre l’appareil et la session', async () => {
    await register();
    const dev = device();
    const log = await login(undefined, undefined, dev);
    const d = await t.prisma.device.findUniqueOrThrow({ where: { id: log.body.deviceId } });
    expect(d.installationId).toBe(dev.installationId);
    const again = await login(undefined, undefined, dev);
    expect(again.body.deviceId).toBe(log.body.deviceId);
    expect(await t.prisma.device.count()).toBe(1);
    expect(await t.prisma.userSession.count()).toBe(2);
  });
});

describe('Inscription', () => {
  it('refuse un e-mail ou un nom d’utilisateur déjà pris (insensible à la casse)', async () => {
    await register();
    const dup = await register({ ...alice, username: 'autre' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CONFLICT');
    expect((await register({ ...alice, email: 'b@example.com', username: 'ALICE' })).status).toBe(409);
  });

  it('valide les entrées et détaille les champs fautifs', async () => {
    const res = await register({ email: 'pas-un-email', username: 'a', fullName: '', password: 'court' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    const fields = res.body.error.details.map((d: { path: string }) => d.path);
    expect(fields).toEqual(expect.arrayContaining(['email', 'username', 'fullName', 'password']));
  });

  it('ignore les champs inattendus (statut, vérification)', async () => {
    const res = await register({ ...alice, status: 'DISABLED', emailVerifiedAt: new Date() } as never);
    expect(res.status).toBe(201);
    expect(res.body.user.emailVerified).toBe(false);
  });
});

describe('Connexion et protection contre la force brute', () => {
  it('renvoie le même message pour un compte inconnu et un mauvais mot de passe', async () => {
    await register();
    const wrong = await login('alice@example.com', 'mauvais mot de passe');
    const unknown = await login('personne@example.com', PASSWORD);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('verrouille temporairement le compte après 5 échecs, même avec le bon mot de passe', async () => {
    await register();
    for (let i = 0; i < 5; i++)
      expect((await login('alice@example.com', 'mauvais mot de passe')).status).toBe(401);
    const locked = await login();
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('RATE_LIMITED');
    expect(await t.prisma.auditLog.count({ where: { action: 'auth.login_locked' } })).toBe(1);
  });

  it('refuse un compte désactivé', async () => {
    await register();
    await t.prisma.user.update({ where: { email: 'alice@example.com' }, data: { status: 'DISABLED' } });
    expect((await login()).status).toBe(401);
  });

  it('journalise les connexions', async () => {
    await register();
    await login();
    await login('alice@example.com', 'mauvais mot de passe');
    const actions = (await t.prisma.auditLog.findMany({ orderBy: { id: 'asc' } })).map((a) => a.action);
    expect(actions).toEqual(['auth.register', 'auth.login', 'auth.login_failed']);
  });
});

describe('Routes protégées', () => {
  it('exige un access token valide', async () => {
    expect((await http().get('/api/v1/users/me')).status).toBe(401);
    expect((await http().get('/api/v1/users/me').set(bearer('abc.def.ghi'))).status).toBe(401);
  });

  it('refuse un access token signé avec un autre secret', async () => {
    const { SignJWT } = await import('jose');
    const forged = await new SignJWT({ sid: '00000000-0000-7000-8000-000000000000' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('00000000-0000-7000-8000-000000000000')
      .setIssuer('bureau-api')
      .setAudience('bureau-client')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('x'.repeat(48)));
    expect((await http().get('/api/v1/users/me').set(bearer(forged))).status).toBe(401);
  });
});

describe('Refresh token à rotation', () => {
  it('fait tourner le jeton : l’ancien ne fonctionne plus', async () => {
    await register();
    const log = await login();
    const r1 = await http().post('/api/v1/auth/refresh').send({ refreshToken: log.body.refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.refreshToken).not.toBe(log.body.refreshToken);
    const r2 = await http().post('/api/v1/auth/refresh').send({ refreshToken: r1.body.refreshToken });
    expect(r2.status).toBe(200);
  });

  it('révoque toute la session si un jeton consommé est réutilisé (vol présumé)', async () => {
    await register();
    const log = await login();
    const r1 = await http().post('/api/v1/auth/refresh').send({ refreshToken: log.body.refreshToken });
    const replay = await http().post('/api/v1/auth/refresh').send({ refreshToken: log.body.refreshToken });
    expect(replay.status).toBe(401);
    // Le jeton légitime le plus récent est lui aussi invalidé, ainsi que l'access token.
    expect(
      (await http().post('/api/v1/auth/refresh').send({ refreshToken: r1.body.refreshToken })).status,
    ).toBe(401);
    expect((await http().get('/api/v1/users/me').set(bearer(r1.body.accessToken))).status).toBe(401);
    const session = await t.prisma.userSession.findUniqueOrThrow({ where: { id: log.body.sessionId } });
    expect(session.revokeReason).toBe('refresh_token_reuse');
  });

  it('ne stocke que l’empreinte du jeton', async () => {
    await register();
    const log = await login();
    const rows = await t.prisma.refreshToken.findMany();
    expect(rows.map((r) => r.tokenHash)).not.toContain(log.body.refreshToken);
    expect(rows[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuse un jeton inconnu', async () => {
    const res = await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: 'x'.repeat(43) });
    expect(res.status).toBe(401);
  });
});

describe('Déconnexion et sessions', () => {
  it('logout révoque immédiatement la session (access et refresh)', async () => {
    await register();
    const log = await login();
    expect((await http().post('/api/v1/auth/logout').set(bearer(log.body.accessToken))).status).toBe(204);
    expect((await http().get('/api/v1/users/me').set(bearer(log.body.accessToken))).status).toBe(401);
    expect(
      (await http().post('/api/v1/auth/refresh').send({ refreshToken: log.body.refreshToken })).status,
    ).toBe(401);
  });

  it('logout-all déconnecte tous les appareils', async () => {
    await register();
    const a = await login();
    const b = await login();
    const res = await http().post('/api/v1/auth/logout-all').set(bearer(a.body.accessToken));
    expect(res.body.revoked).toBe(2);
    expect((await http().get('/api/v1/users/me').set(bearer(b.body.accessToken))).status).toBe(401);
  });

  it('liste les sessions et permet d’en révoquer une autre', async () => {
    await register();
    const a = await login();
    const b = await login();
    const list = await http().get('/api/v1/auth/sessions').set(bearer(a.body.accessToken));
    expect(list.body.sessions).toHaveLength(2);
    expect(list.body.sessions.find((s: { current: boolean }) => s.current).id).toBe(a.body.sessionId);
    const del = await http()
      .delete(`/api/v1/auth/sessions/${b.body.sessionId}`)
      .set(bearer(a.body.accessToken));
    expect(del.status).toBe(204);
    expect((await http().get('/api/v1/users/me').set(bearer(b.body.accessToken))).status).toBe(401);
  });

  it('ne permet pas de révoquer la session d’un autre utilisateur', async () => {
    await register();
    await register({ ...alice, email: 'bob@example.com', username: 'bob' });
    const a = await login();
    const b = await login('bob');
    const del = await http()
      .delete(`/api/v1/auth/sessions/${b.body.sessionId}`)
      .set(bearer(a.body.accessToken));
    expect(del.status).toBe(404);
    expect((await http().get('/api/v1/users/me').set(bearer(b.body.accessToken))).status).toBe(200);
  });
});

describe('Mot de passe oublié', () => {
  it('réinitialise le mot de passe et révoque les sessions existantes', async () => {
    await register();
    const before = await login();
    const forgot = await http().post('/api/v1/auth/forgot-password').send({ email: 'alice@example.com' });
    expect(forgot.status).toBe(202);
    const token = t.mailer.tokenFor('alice@example.com');

    const newPassword = 'un tout nouveau mot de passe';
    expect(
      (await http().post('/api/v1/auth/reset-password').send({ token, password: newPassword })).status,
    ).toBe(204);
    expect((await http().get('/api/v1/users/me').set(bearer(before.body.accessToken))).status).toBe(401);
    expect((await login()).status).toBe(401);
    expect((await login('alice@example.com', newPassword)).status).toBe(200);
    // Usage unique.
    expect(
      (await http().post('/api/v1/auth/reset-password').send({ token, password: newPassword })).status,
    ).toBe(401);
  });

  it('répond pareil pour une adresse inconnue, sans envoyer d’e-mail', async () => {
    const res = await http().post('/api/v1/auth/forgot-password').send({ email: 'inconnu@example.com' });
    expect(res.status).toBe(202);
    expect(t.mailer.sent).toHaveLength(0);
  });

  it('un nouveau code invalide le précédent', async () => {
    await register();
    await http().post('/api/v1/auth/forgot-password').send({ email: 'alice@example.com' });
    const first = t.mailer.tokenFor('alice@example.com');
    await http().post('/api/v1/auth/forgot-password').send({ email: 'alice@example.com' });
    const res = await http()
      .post('/api/v1/auth/reset-password')
      .send({ token: first, password: 'encore un mot de passe' });
    expect(res.status).toBe(401);
  });

  it('refuse un code expiré', async () => {
    await register();
    await http().post('/api/v1/auth/forgot-password').send({ email: 'alice@example.com' });
    const token = t.mailer.tokenFor('alice@example.com');
    await t.prisma.verificationToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await http()
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'encore un mot de passe' });
    expect(res.status).toBe(401);
  });
});

describe('Vérification de l’adresse e-mail', () => {
  it('envoie un lien à l’inscription et vérifie l’adresse via la page HTML', async () => {
    await register();
    const token = t.mailer.tokenFor('alice@example.com');
    const page = await http().get(`/api/v1/auth/verify-email?token=${token}`);
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.text).toContain('Adresse confirmée');
    const log = await login();
    expect(log.body.user.emailVerified).toBe(true);
    const again = await http().get(`/api/v1/auth/verify-email?token=${token}`);
    expect(again.text).toContain('Lien expiré');
  });

  it('permet de renvoyer le lien tant que l’adresse n’est pas vérifiée', async () => {
    await register();
    const log = await login();
    const res = await http().post('/api/v1/auth/verify-email/resend').set(bearer(log.body.accessToken));
    expect(res.status).toBe(202);
    expect(t.mailer.sent).toHaveLength(2);
  });
});
