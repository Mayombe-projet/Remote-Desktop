import type { AddressInfo } from 'node:net';
import { issuePeerId } from '@bureau/shared/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PeerServerHandle, peerEnvSchema, startPeerServer } from '../src/server.js';

const secret = 'k'.repeat(48);
const silent = { info: () => undefined, warn: () => undefined };
let handle: PeerServerHandle;
let port: number;

beforeAll(async () => {
  const env = peerEnvSchema.parse({
    PEER_SERVER_PORT: '0',
    PEER_SERVER_SECRET: secret,
    PEER_SERVER_PATH: '/',
  });
  handle = await startPeerServer(env, silent);
  port = (handle.server.address() as AddressInfo).port;
});
afterAll(async () => handle.close());

/** Ouvre une connexion PeerJS brute et renvoie le premier message ou le code de fermeture. */
function connect(id: string): Promise<{ firstMessage?: string; closeCode?: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/peerjs?key=bureau&id=${encodeURIComponent(id)}&token=t1`,
    );
    let firstMessage: string | undefined;
    ws.addEventListener('message', (e) => {
      firstMessage ??= String(e.data);
      // On attend un court instant : une connexion refusée est fermée juste après l'OPEN.
      setTimeout(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
          resolve({ firstMessage });
        }
      }, 150);
    });
    ws.addEventListener('close', (e) => resolve({ firstMessage, closeCode: e.code }));
  });
}

describe('PeerServer', () => {
  it('accepte un ID signé par l’API', async () => {
    const r = await connect(issuePeerId(secret, 60));
    expect(r.firstMessage).toContain('"OPEN"');
    expect(r.closeCode).toBeUndefined();
  });

  it('ferme la connexion pour un ID choisi librement', async () => {
    const r = await connect('alice');
    expect(r.closeCode).toBe(4001);
  });

  it('ferme la connexion pour un ID signé avec un autre secret', async () => {
    const r = await connect(issuePeerId('z'.repeat(48), 60));
    expect(r.closeCode).toBe(4001);
  });

  it("n'expose pas la liste des pairs (allow_discovery: false)", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/bureau/peers`);
    expect(res.status).not.toBe(200);
  });
});
