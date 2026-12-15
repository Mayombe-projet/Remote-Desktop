import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, device, PASSWORD, resetDatabase, type TestApp } from './support';

let t: TestApp;
const sockets: Socket[] = [];

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t.close());
beforeEach(async () => resetDatabase(t.prisma));
afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});

async function loginAlice() {
  const http = request(t.app.getHttpServer());
  await http
    .post('/api/v1/auth/register')
    .send({ email: 'alice@example.com', username: 'alice', fullName: 'Alice', password: PASSWORD });
  const res = await request(t.app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ identifier: 'alice', password: PASSWORD, device: device() });
  return res.body as { accessToken: string; sessionId: string };
}

function connect(token?: string): Promise<{ socket: Socket; error?: Error }> {
  return new Promise((resolve) => {
    const socket = io(t.baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      ...(token !== undefined ? { auth: { token } } : {}),
    });
    sockets.push(socket);
    socket.once('connect', () => resolve({ socket }));
    socket.once('connect_error', (error) => resolve({ socket, error }));
  });
}

describe('Passerelle Socket.IO', () => {
  it('refuse une connexion sans jeton', async () => {
    const { error } = await connect();
    expect(error?.message).toBe('UNAUTHENTICATED');
  });

  it('refuse un jeton invalide', async () => {
    const { error } = await connect('n.importe.quoi');
    expect(error?.message).toBe('UNAUTHENTICATED');
  });

  it('accepte un access token valide', async () => {
    const { accessToken } = await loginAlice();
    const { socket, error } = await connect(accessToken);
    expect(error).toBeUndefined();
    expect(socket.connected).toBe(true);
  });

  it('déconnecte immédiatement le socket quand la session est révoquée', async () => {
    const { accessToken } = await loginAlice();
    const { socket } = await connect(accessToken);
    const disconnected = new Promise<string>((resolve) => socket.once('disconnect', resolve));
    await request(t.app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(204);
    expect(await disconnected).toBe('io server disconnect');
    // Et la reconnexion avec le même jeton est refusée.
    const retry = await connect(accessToken);
    expect(retry.error?.message).toBe('UNAUTHENTICATED');
  });
});
