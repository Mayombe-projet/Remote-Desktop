import type { RemoteSession } from '@bureau/shared';
import { describe, expect, it, vi } from 'vitest';
import type { InputAction } from '../src/main/remote/control-session';
import { type ConsentChoice, RemoteHost } from '../src/main/remote/remote-host';

const ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4e01';
const user = (n: string) => ({
  id: `0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4e0${n.length}`,
  username: n,
  fullName: n.toUpperCase(),
});
const device = { id: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4e09', name: 'PC', platform: 'win32' };

const session = (
  status: RemoteSession['status'],
  permissions: RemoteSession['permissions'] = null,
): RemoteSession => ({
  id: ID,
  status,
  host: { user: user('alice'), device },
  controller: { user: user('bob'), device },
  myRole: 'HOST',
  permissions,
  requestedAt: '2026-12-03T10:00:00.000Z',
  requestExpiresAt: '2026-12-03T10:01:00.000Z',
  startedAt: null,
  endedAt: null,
  endReason: null,
});

const PEER = { peerId: 'bd-x', host: 'localhost', port: 9100, path: '/', secure: false, key: 'bureau' };

type GetReply =
  { ok: true; data: { session: RemoteSession } } | { ok: false; error: { code: string; message: string } };

function setup(
  choice: ConsentChoice | Promise<ConsentChoice>,
  allow = { mouse: true, keyboard: true },
  getReply: () => GetReply = () => ({ ok: true, data: { session: session('ACTIVE') } }),
) {
  const executed: InputAction[] = [];
  const calls: string[] = [];
  const indicator = { show: vi.fn(), close: vi.fn() };
  const shortcut = { register: vi.fn(), unregister: vi.fn() };
  const emitted: string[] = [];
  const gateway = {
    request: vi.fn(async (method: string, path: string) => {
      calls.push(`${method} ${path}`);
      if (method === 'GET') return getReply();
      if (path.endsWith('/accept')) {
        return {
          ok: true as const,
          data: {
            session: session('ACTIVE', {
              allowView: true,
              allowMouse: allow.mouse,
              allowKeyboard: allow.keyboard,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            }),
            peer: PEER,
            iceServers: [],
            remotePeerId: null,
          },
        };
      }
      return { ok: true as const, data: null };
    }),
  };
  const host = new RemoteHost({
    gateway: gateway as never,
    askConsent: () => Promise.resolve(choice),
    prepareCapture: async () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    indicator,
    shortcut,
    input: () => ({ execute: (a) => void executed.push(a) }),
    emit: (e) => void emitted.push(e.type === 'remote:terminated' ? `${e.type}:${e.payload.reason}` : e.type),
    offlineGraceMs: 15_000,
  });
  return { host, executed, calls, indicator, shortcut, emitted };
}

const move = (seq: number) => JSON.stringify({ type: 'mouse.move', seq, x: 0.5, y: 0.5 });

describe('RemoteHost', () => {
  it('refus du propriétaire : rien ne démarre', async () => {
    const t = setup('reject');
    await t.host.onRequest(session('PENDING'));
    expect(t.calls).toEqual([`POST /remote-sessions/${ID}/reject`]);
    expect(t.host.activeSessionId).toBeNull();
    expect(t.host.handleInput(ID, move(1))).toEqual({ accepted: false, reason: 'no_session' });
  });

  it('consentement complet : indicateur, raccourci, diffusion, entrées exécutées', async () => {
    const t = setup('full');
    await t.host.onRequest(session('PENDING'));
    expect(t.calls).toEqual([`POST /remote-sessions/${ID}/accept`]);
    expect(t.indicator.show).toHaveBeenCalledOnce();
    expect(t.shortcut.register).toHaveBeenCalledOnce();
    expect(t.emitted).toEqual(['remote:host-start']);
    expect(t.host.handleInput(ID, move(1))).toEqual({ accepted: true });
    expect(t.executed).toEqual([{ kind: 'move', x: 960, y: 540 }]);
  });

  it('vue seulement : les entrées sont refusées', async () => {
    const t = setup('view', { mouse: false, keyboard: false });
    await t.host.onRequest(session('PENDING'));
    expect(t.host.handleInput(ID, move(1))).toEqual({ accepted: false, reason: 'mouse_not_allowed' });
    expect(t.executed).toEqual([]);
  });

  it('une autre session ne peut pas injecter d’entrées', async () => {
    const t = setup('full');
    await t.host.onRequest(session('PENDING'));
    expect(t.host.handleInput('0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4fff', move(1))).toEqual({
      accepted: false,
      reason: 'no_session',
    });
  });

  it('arrêt par le propriétaire : relâchement, indicateur et raccourci retirés, serveur prévenu', async () => {
    const t = setup('full');
    await t.host.onRequest(session('PENDING'));
    t.host.handleInput(ID, JSON.stringify({ type: 'key.down', seq: 1, key: 'Control' }));
    await t.host.stop();
    expect(t.executed.at(-1)).toEqual({ kind: 'key', key: 'Control', down: false });
    expect(t.indicator.close).toHaveBeenCalledOnce();
    expect(t.shortcut.unregister).toHaveBeenCalledOnce();
    expect(t.calls.at(-1)).toBe(`POST /remote-sessions/${ID}/terminate`);
    expect(t.emitted).toEqual(['remote:host-start', 'remote:terminated:host_stopped']);
    expect(t.host.handleInput(ID, move(2))).toEqual({ accepted: false, reason: 'no_session' });
  });

  it('fin côté serveur : arrêt local immédiat', async () => {
    const t = setup('full');
    await t.host.onRequest(session('PENDING'));
    t.host.onTerminated(ID);
    expect(t.host.activeSessionId).toBeNull();
    expect(t.indicator.close).toHaveBeenCalledOnce();
  });

  it('demande expirée pendant l’affichage du consentement : ni acceptation ni refus envoyés', async () => {
    let resolveChoice: (c: ConsentChoice) => void = () => undefined;
    const t = setup(new Promise<ConsentChoice>((r) => (resolveChoice = r)));
    const pending = t.host.onRequest(session('PENDING'));
    t.host.onTerminated(ID);
    resolveChoice('full');
    await pending;
    expect(t.calls).toEqual([]);
    expect(t.host.activeSessionId).toBeNull();
  });

  describe('coupure avec le serveur (le canal WebRTC peut survivre)', () => {
    it('au-delà du délai de grâce : arrêt local, plus aucune entrée exécutée', async () => {
      vi.useFakeTimers();
      try {
        const t = setup('full');
        await t.host.onRequest(session('PENDING'));
        t.host.onConnectivity(false);
        vi.advanceTimersByTime(14_000);
        expect(t.host.handleInput(ID, move(1))).toEqual({ accepted: true });
        vi.advanceTimersByTime(1_000);
        expect(t.host.activeSessionId).toBeNull();
        expect(t.indicator.close).toHaveBeenCalledOnce();
        expect(t.emitted.at(-1)).toBe('remote:terminated:device_offline');
        expect(t.host.handleInput(ID, move(2))).toEqual({ accepted: false, reason: 'no_session' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('retour avant le délai et session toujours active : elle continue', async () => {
      vi.useFakeTimers();
      try {
        const t = setup('full');
        await t.host.onRequest(session('PENDING'));
        t.host.onConnectivity(false);
        vi.advanceTimersByTime(5_000);
        t.host.onConnectivity(true);
        await vi.advanceTimersByTimeAsync(20_000); // au-delà du délai de grâce initial
        expect(t.host.activeSessionId).toBe(ID);
        expect(t.calls.at(-1)).toBe(`GET /remote-sessions/${ID}`);
      } finally {
        vi.useRealTimers();
      }
    });

    it('retour mais session close par le serveur entre-temps : arrêt local', async () => {
      let reply: GetReply = { ok: true, data: { session: session('ACTIVE') } };
      const t = setup('full', undefined, () => reply);
      await t.host.onRequest(session('PENDING'));
      reply = { ok: true, data: { session: { ...session('TERMINATED'), endReason: 'controller_stopped' } } };
      t.host.onConnectivity(false);
      t.host.onConnectivity(true);
      await vi.waitFor(() => expect(t.host.activeSessionId).toBeNull());
      expect(t.emitted.at(-1)).toBe('remote:terminated:controller_stopped');
    });

    it('session introuvable (révoquée) : arrêt ; erreur réseau : pas de conclusion', async () => {
      let reply: GetReply = { ok: false, error: { code: 'NETWORK', message: 'x' } };
      const t = setup('full', undefined, () => reply);
      await t.host.onRequest(session('PENDING'));
      t.host.onConnectivity(true);
      await new Promise((r) => setTimeout(r, 0));
      expect(t.host.activeSessionId).toBe(ID);
      reply = { ok: false, error: { code: 'NOT_FOUND', message: 'x' } };
      t.host.onConnectivity(true);
      await vi.waitFor(() => expect(t.host.activeSessionId).toBeNull());
      expect(t.emitted.at(-1)).toBe('remote:terminated:revoked');
    });
  });
});
