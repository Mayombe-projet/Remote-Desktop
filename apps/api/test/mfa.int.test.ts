import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { base32Decode, currentStep, hotp } from '../src/modules/auth/totp';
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

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t.close());
beforeEach(async () => {
  await resetDatabase(t.prisma);
  t.mailer.sent.length = 0;
});

const login = (username: string, password = PASSWORD) =>
  http().post('/api/v1/auth/login').send({ identifier: username, password, device: device() });
const codeFor = (secret: string, offset = 0) => hotp(base32Decode(secret), currentStep() + offset);
const lastCode = (to: string) => {
  const mail = t.mailer.last(to);
  const match = mail?.text.match(/\b(\d{6})\b/);
  if (!match?.[1]) throw new Error(`Aucun code dans le dernier e-mail envoyé à ${to}`);
  return match[1];
};

async function enableTotp(accessToken: string) {
  const setup = await http()
    .post('/api/v1/auth/mfa/totp/setup')
    .set(bearer(accessToken))
    .send({ password: PASSWORD })
    .expect(200);
  const secret = setup.body.setup.secret as string;
  expect(setup.body.setup.otpauthUrl).toContain(`secret=${secret}`);
  const enabled = await http()
    .post('/api/v1/auth/mfa/totp/enable')
    .set(bearer(accessToken))
    .send({ code: codeFor(secret) })
    .expect(200);
  return { secret, recoveryCodes: enabled.body.recoveryCodes as string[], status: enabled.body.status };
}

describe('Double authentification — application TOTP', () => {
  it("s'active avec un premier code, puis exige un code à la connexion (sans session avant)", async () => {
    const a = await registerAndLogin(t, 'alice');
    const { secret, recoveryCodes, status } = await enableTotp(a.accessToken);
    expect(status).toEqual({ totp: true, email: false, recoveryCodesLeft: 10 });
    expect(recoveryCodes).toHaveLength(10);
    expect(recoveryCodes[0]).toMatch(/^[a-z0-9]{5}-[a-z0-9]{5}$/);

    const sessionsBefore = await t.prisma.userSession.count({ where: { userId: a.userId } });
    const step1 = await login('alice').expect(200);
    expect(step1.body).toMatchObject({
      mfaRequired: true,
      challenge: { methods: ['totp'], emailSent: false },
    });
    expect(step1.body.accessToken).toBeUndefined();
    expect(await t.prisma.userSession.count({ where: { userId: a.userId } })).toBe(sessionsBefore);

    const challengeId = step1.body.challenge.challengeId as string;
    await http()
      .post('/api/v1/auth/login/mfa')
      .send({ challengeId, method: 'totp', code: '000000' })
      .expect(401);
    // Code du pas suivant (le pas courant a servi à l'activation et ne peut pas resservir).
    const code = codeFor(secret, 1);
    const ok = await http()
      .post('/api/v1/auth/login/mfa')
      .send({ challengeId, method: 'totp', code })
      .expect(200);
    expect(ok.body.accessToken).toEqual(expect.any(String));
    expect(ok.body.user.username).toBe('alice');

    // Le défi est consommé, et le même code ne rouvre pas une seconde connexion.
    await http().post('/api/v1/auth/login/mfa').send({ challengeId, method: 'totp', code }).expect(401);
    const again = await login('alice').expect(200);
    await http()
      .post('/api/v1/auth/login/mfa')
      .send({ challengeId: again.body.challenge.challengeId, method: 'totp', code })
      .expect(401);
  });

  it('un code de secours ouvre la session une seule fois', async () => {
    const a = await registerAndLogin(t, 'alice');
    const { recoveryCodes } = await enableTotp(a.accessToken);
    const recovery = recoveryCodes[0] ?? '';

    const first = await login('alice').expect(200);
    await http()
      .post('/api/v1/auth/login/mfa')
      .send({
        challengeId: first.body.challenge.challengeId,
        method: 'recovery',
        code: recovery.toUpperCase(),
      })
      .expect(200);
    const second = await login('alice').expect(200);
    await http()
      .post('/api/v1/auth/login/mfa')
      .send({ challengeId: second.body.challenge.challengeId, method: 'recovery', code: recovery })
      .expect(401);

    const st = await http().get('/api/v1/auth/mfa').set(bearer(a.accessToken)).expect(200);
    expect(st.body.status.recoveryCodesLeft).toBe(9);
  });

  it('un défi est invalidé après 5 codes faux', async () => {
    await registerAndLogin(t, 'alice').then((a) => enableTotp(a.accessToken));
    const step1 = await login('alice').expect(200);
    const challengeId = step1.body.challenge.challengeId as string;
    for (let i = 0; i < 4; i++) {
      await http()
        .post('/api/v1/auth/login/mfa')
        .send({ challengeId, method: 'totp', code: '111111' })
        .expect(401);
    }
    const fifth = await http()
      .post('/api/v1/auth/login/mfa')
      .send({ challengeId, method: 'totp', code: '111111' });
    expect([401, 429]).toContain(fifth.status);
    const after = await http()
      .post('/api/v1/auth/login/mfa')
      .send({ challengeId, method: 'recovery', code: 'x' });
    expect([401, 429]).toContain(after.status);
  });

  it('modifications protégées par le mot de passe (403, pas 401) ; désactivation complète', async () => {
    const a = await registerAndLogin(t, 'alice');
    await enableTotp(a.accessToken);
    await http()
      .post('/api/v1/auth/mfa/totp/disable')
      .set(bearer(a.accessToken))
      .send({ password: 'mauvais mot de passe' })
      .expect(403);
    const off = await http()
      .post('/api/v1/auth/mfa/totp/disable')
      .set(bearer(a.accessToken))
      .send({ password: PASSWORD })
      .expect(200);
    expect(off.body.status).toEqual({ totp: false, email: false, recoveryCodesLeft: 0 });
    const plain = await login('alice').expect(200);
    expect(plain.body.accessToken).toEqual(expect.any(String));
  });
});

describe('Double authentification — code par e-mail', () => {
  it("exige une adresse confirmée, s'active par code, puis envoie un code à chaque connexion", async () => {
    const unverified = await registerAndLogin(t, 'bob');
    await http()
      .post('/api/v1/auth/mfa/email/setup')
      .set(bearer(unverified.accessToken))
      .send({ password: PASSWORD })
      .expect(409);

    const a = await registerAndLogin(t, 'alice', { verified: true });
    await http()
      .post('/api/v1/auth/mfa/email/setup')
      .set(bearer(a.accessToken))
      .send({ password: PASSWORD })
      .expect(204);
    await http()
      .post('/api/v1/auth/mfa/email/enable')
      .set(bearer(a.accessToken))
      .send({ code: '000000' })
      .expect(400);
    const enabled = await http()
      .post('/api/v1/auth/mfa/email/enable')
      .set(bearer(a.accessToken))
      .send({ code: lastCode('alice@example.com') })
      .expect(200);
    expect(enabled.body.status.email).toBe(true);
    expect(enabled.body.recoveryCodes).toHaveLength(10);

    // E-mail seul moyen : le code part automatiquement à la connexion.
    const step1 = await login('alice').expect(200);
    expect(step1.body.challenge).toMatchObject({
      methods: ['email'],
      emailSent: true,
      emailHint: 'a•••e@example.com',
    });
    const challengeId = step1.body.challenge.challengeId as string;
    // Renvoi trop rapproché refusé.
    await http().post('/api/v1/auth/login/mfa/email').send({ challengeId }).expect(429);

    const ok = await http()
      .post('/api/v1/auth/login/mfa')
      .send({ challengeId, method: 'email', code: lastCode('alice@example.com') })
      .expect(200);
    expect(ok.body.user.username).toBe('alice');
  });

  it('avec les deux moyens, la connexion propose le choix et ne déclenche pas d’e-mail', async () => {
    const a = await registerAndLogin(t, 'alice', { verified: true });
    await enableTotp(a.accessToken);
    await http()
      .post('/api/v1/auth/mfa/email/setup')
      .set(bearer(a.accessToken))
      .send({ password: PASSWORD })
      .expect(204);
    const second = await http()
      .post('/api/v1/auth/mfa/email/enable')
      .set(bearer(a.accessToken))
      .send({ code: lastCode('alice@example.com') })
      .expect(200);
    // Les codes de secours existent déjà : ils ne sont pas régénérés.
    expect(second.body.recoveryCodes).toBeNull();

    const sentBefore = t.mailer.sent.length;
    const step1 = await login('alice').expect(200);
    expect(step1.body.challenge).toMatchObject({ methods: ['totp', 'email'], emailSent: false });
    expect(t.mailer.sent.length).toBe(sentBefore);
    await http()
      .post('/api/v1/auth/login/mfa/email')
      .send({ challengeId: step1.body.challenge.challengeId })
      .expect(204);
    expect(t.mailer.sent.length).toBe(sentBefore + 1);
  });
});
