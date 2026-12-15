import type { Server } from 'node:http';
import { verifyPeerId } from '@bureau/shared/node';
import { PeerServer } from 'peer';
import { z } from 'zod';

export const peerEnvSchema = z.object({
  PEER_SERVER_PORT: z.coerce.number().int().min(0).max(65535).default(9100),
  PEER_SERVER_PATH: z.string().startsWith('/').default('/'),
  /** Clé publique PeerJS (paramètre `key` côté client) — ce n'est pas un secret. */
  PEER_SERVER_KEY: z.string().min(1).default('bureau'),
  /** Secret partagé avec l'API pour signer les ID de pair. */
  PEER_SERVER_SECRET: z.string().min(32, 'PEER_SERVER_SECRET : 32 caractères minimum'),
  PEER_SERVER_PROXIED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  PEER_SERVER_CONCURRENT_LIMIT: z.coerce.number().int().positive().default(5000),
});
export type PeerEnv = z.infer<typeof peerEnvSchema>;

export interface PeerServerHandle {
  server: Server;
  close(): Promise<void>;
}

type Logger = Pick<Console, 'info' | 'warn'>;

/**
 * Démarre le PeerServer :
 *  - `allow_discovery: false` : aucune énumération des pairs connectés ;
 *  - tout client dont l'ID n'est pas signé par l'API ou est expiré est déconnecté immédiatement ;
 *  - `concurrent_limit` borne le nombre de connexions simultanées.
 */
export function startPeerServer(env: PeerEnv, logger: Logger = console): Promise<PeerServerHandle> {
  return new Promise((resolve) => {
    const peer = PeerServer(
      {
        port: env.PEER_SERVER_PORT,
        path: env.PEER_SERVER_PATH,
        key: env.PEER_SERVER_KEY,
        proxied: env.PEER_SERVER_PROXIED,
        allow_discovery: false,
        concurrent_limit: env.PEER_SERVER_CONCURRENT_LIMIT,
        alive_timeout: 60_000,
        expire_timeout: 5_000,
      },
      (server) => {
        resolve({
          server: server as Server,
          close: () =>
            new Promise<void>((done) => {
              (server as Server).closeAllConnections?.();
              (server as Server).close(() => done());
            }),
        });
      },
    );

    peer.on('connection', (client) => {
      const id = client.getId();
      const check = verifyPeerId(env.PEER_SERVER_SECRET, id);
      if (!check.valid) {
        logger.warn(`[peer] connexion refusée (${check.reason})`);
        client.getSocket()?.close(4001, 'unauthorized');
        return;
      }
      logger.info(`[peer] pair connecté ${id.slice(0, 16)}…`);
    });

    peer.on('disconnect', (client) => {
      logger.info(`[peer] pair déconnecté ${client.getId().slice(0, 16)}…`);
    });
  });
}
