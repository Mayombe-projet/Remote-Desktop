import { EventEmitter } from 'node:events';
import type { RendererEvent } from '@bureau/shared';
import type { io } from 'socket.io-client';
import { describe, expect, it, vi } from 'vitest';
import { RealtimeClient } from '../src/main/realtime/realtime-client';

/** Socket factice : on déclenche à la main les événements « serveur ». */
class FakeSocket extends EventEmitter {
  connectCalls = 0;
  disconnected = false;
  /** Événements émis vers le serveur. */
  sent: [string, unknown][] = [];
  timeout() {
    return this;
  }
  emitWithAck(event: string, payload: unknown) {
    this.sent.push([event, payload]);
    return Promise.resolve({ ok: true, data: null });
  }
  connect() {
    this.connectCalls += 1;
    return this;
  }
  disconnect() {
    this.disconnected = true;
    return this;
  }
}

function setup() {
  const socket = new FakeSocket();
  const events: RendererEvent[] = [];
  const onUnauthorized = vi.fn();
  let options: { auth: (cb: (data: object) => void) => void } | undefined;
  const client = new RealtimeClient({
    url: 'http://api.test',
    getToken: async () => 'jeton',
    getUserId: () => ME,
    onUnauthorized,
    emit: (e) => events.push(e),
    connect: ((_url: string, opts: typeof options) => {
      options = opts;
      return socket;
    }) as unknown as typeof io,
  });
  client.start();
  return { client, socket, events, onUnauthorized, options: () => options };
}

const DEVICE = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d';
const ME = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a01';
const OTHER = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a02';
const CONV = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a03';
const message = (senderId: string, id: string) => ({
  id,
  conversationId: CONV,
  clientMessageId: id,
  sender: { id: senderId, username: 'u', fullName: 'U', avatarId: null },
  body: 'salut',
  replyTo: null,
  reactions: [],
  attachments: [],
  createdAt: '2026-12-02T10:00:00.000Z',
  editedAt: null,
  deletedAt: null,
});

describe('RealtimeClient', () => {
  it('fournit le jeton à chaque (re)connexion', async () => {
    const { options } = setup();
    const auth = await new Promise<object>((resolve) => options()?.auth(resolve));
    expect(auth).toEqual({ token: 'jeton' });
  });

  it('signale la connexion au renderer une fois la session prête', () => {
    const { socket, events, client } = setup();
    socket.emit('session:ready', {});
    expect(client.isConnected).toBe(true);
    expect(events).toEqual([{ type: 'realtime:status', payload: { connected: true } }]);
  });

  it('relaie les événements autorisés et valides uniquement', () => {
    const { socket, events } = setup();
    socket.emit('device:online', { deviceId: DEVICE });
    socket.emit('device:online', { deviceId: 'pas-un-uuid' }); // mal formé : ignoré
    socket.emit('message:new', { body: 'pas encore relayé' }); // non listé : ignoré
    socket.emit('device:offline', { deviceId: DEVICE, lastSeenAt: '2026-12-02T10:00:00.000Z', extra: 'x' });
    expect(events).toEqual([
      { type: 'device:online', payload: { deviceId: DEVICE } },
      { type: 'device:offline', payload: { deviceId: DEVICE, lastSeenAt: '2026-12-02T10:00:00.000Z' } },
    ]);
  });

  it('accuse réception des messages des autres, pas des siens', async () => {
    const { socket, events } = setup();
    socket.emit('session:ready', {});
    socket.emit('message:new', { message: message(OTHER, '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4b01') });
    socket.emit('message:new', { message: message(ME, '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4b02') });
    await Promise.resolve();
    expect(socket.sent).toEqual([
      ['message:delivered', { conversationId: CONV, messageId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4b01' }],
    ]);
    expect(events.filter((e) => e.type === 'message:new')).toHaveLength(2);
  });

  it('send échoue proprement hors connexion', async () => {
    const { client } = setup();
    expect(await client.send('typing:start', { conversationId: CONV })).toBe(false);
  });

  it('deux refus d’authentification consécutifs : arrêt et session déclarée expirée', () => {
    vi.useFakeTimers();
    const { socket, onUnauthorized } = setup();
    socket.emit('connect_error', new Error('UNAUTHENTICATED'));
    vi.advanceTimersByTime(600);
    expect(socket.connectCalls).toBe(1);
    expect(onUnauthorized).not.toHaveBeenCalled();
    socket.emit('connect_error', new Error('UNAUTHENTICATED'));
    expect(onUnauthorized).toHaveBeenCalledOnce();
    expect(socket.disconnected).toBe(true);
    vi.useRealTimers();
  });

  it('une erreur réseau ne déconnecte pas la session (Socket.IO réessaie seul)', () => {
    const { socket, onUnauthorized } = setup();
    socket.emit('connect_error', new Error('xhr poll error'));
    socket.emit('connect_error', new Error('websocket error'));
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('se reconnecte après une déconnexion décidée par le serveur (jeton expiré)', () => {
    vi.useFakeTimers();
    const { socket, events } = setup();
    socket.emit('session:ready', {});
    socket.emit('disconnect', 'io server disconnect');
    expect(events.at(-1)).toEqual({ type: 'realtime:status', payload: { connected: false } });
    vi.advanceTimersByTime(600);
    expect(socket.connectCalls).toBe(1);
    vi.useRealTimers();
  });

  it('stop coupe la connexion et n’émet plus rien', () => {
    const { socket, client, events } = setup();
    socket.emit('session:ready', {});
    client.stop();
    socket.emit('device:online', { deviceId: DEVICE });
    expect(socket.disconnected).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'realtime:status', payload: { connected: false } });
  });

  it('l’état de connexion est aussi transmis à l’observateur du processus principal', () => {
    const socket = new FakeSocket();
    const seen: string[] = [];
    const client = new RealtimeClient({
      url: 'http://api.test',
      getToken: async () => 'jeton',
      getUserId: () => ME,
      onUnauthorized: () => undefined,
      emit: () => undefined,
      onEvent: (e) => void seen.push(e.type === 'realtime:status' ? `status:${e.payload.connected}` : e.type),
      connect: (() => socket) as unknown as typeof io,
    });
    client.start();
    socket.emit('session:ready');
    socket.emit('disconnect', 'transport close');
    expect(seen).toEqual(['status:true', 'status:false']);
  });
});
