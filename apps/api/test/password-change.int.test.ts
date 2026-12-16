import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bearer,
  createTestApp,
  device,
  PASSWORD,
  registerAndLogin,
  resetDatabase,
  type TestApp,
} from './support';

let t: TestApp;
const http = () => request(t.app.getHttpServer());
const NEW = 'une toute nouvelle phrase';

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t.close());
beforeEach(async () => resetDatabase(t.prisma));

const change = (token: string, body: object) =>
  http().post('/api/v1/auth/change-password').set(bearer(token)).send(body);

describe('Changement du mot de passe depuis le profil', () => {
  it('exige l’actuel, garde cette session, déconnecte les autres et prévient par e-mail', async () => {
    const here = await registerAndLogin(t, 'alice');
    const laptop = await registerAndLogin(t, 'alice', { register: false });

    expect(
      (await change(here.accessToken, { currentPassword: 'faux mot de passe', newPassword: NEW })).status,
    ).toBe(403);
    await change(here.accessToken, { currentPassword: PASSWORD, newPassword: NEW }).expect(204);

    // Cette session reste valide, l'autre appareil est déconnecté.
    await http().get('/api/v1/users/me').set(bearer(here.accessToken)).expect(200);
    expect((await http().get('/api/v1/users/me').set(bearer(laptop.accessToken))).status).toBe(401);

    // Seul le nouveau mot de passe ouvre une session.
    const old = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: 'alice', password: PASSWORD, device: device() });
    expect(old.status).toBe(401);
    await http()
      .post('/api/v1/auth/login')
      .send({ identifier: 'alice', password: NEW, device: device() })
      .expect(200);

    expect(t.mailer.last('alice@example.com')?.subject).toBe('Votre mot de passe a été modifié');
  });

  it('refuse un nouveau mot de passe trop court ou identique', async () => {
    const a = await registerAndLogin(t, 'bob');
    expect((await change(a.accessToken, { currentPassword: PASSWORD, newPassword: 'court' })).status).toBe(
      400,
    );
    expect((await change(a.accessToken, { currentPassword: PASSWORD, newPassword: PASSWORD })).status).toBe(
      400,
    );
  });
});
