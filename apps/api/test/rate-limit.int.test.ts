import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, resetDatabase, type TestApp } from './support';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ RATE_LIMIT_ENABLED: 'true' });
  await resetDatabase(t.prisma);
});
afterAll(async () => t.close());

describe('Limitation de débit', () => {
  it('limite forgot-password à 3 requêtes par minute et par IP', async () => {
    const http = () => request(t.app.getHttpServer());
    for (let i = 0; i < 3; i++) {
      expect(
        (await http().post('/api/v1/auth/forgot-password').send({ email: 'x@example.com' })).status,
      ).toBe(202);
    }
    const blocked = await http().post('/api/v1/auth/forgot-password').send({ email: 'x@example.com' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });
});
