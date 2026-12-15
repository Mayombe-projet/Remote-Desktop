import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { peerEnvSchema, startPeerServer } from './server.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const parsed = peerEnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error(
    'Configuration invalide :',
    parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
  );
  process.exit(1);
}

const handle = await startPeerServer(parsed.data);
console.info(
  `[peer] PeerServer prêt sur le port ${parsed.data.PEER_SERVER_PORT}${parsed.data.PEER_SERVER_PATH}`,
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void handle.close().then(() => process.exit(0));
  });
}
