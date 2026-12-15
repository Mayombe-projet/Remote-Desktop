import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap';
import { InvalidEnvError, parseEnv } from './config/env';

async function main(): Promise<void> {
  // En développement, le .env racine du monorepo est chargé s'il existe.
  // En production, les variables sont injectées par Docker / Dokploy.
  const rootEnv = resolve(__dirname, '../../../.env');
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

  const env = parseEnv(process.env);
  const app = await createApp(env);
  await app.listen(env.APP_PORT, '0.0.0.0');
  new Logger('Bootstrap').log(`API prête sur le port ${env.APP_PORT} (${env.APP_ENV})`);
}

main().catch((err: unknown) => {
  if (err instanceof InvalidEnvError) console.error(err.message);
  else console.error(err);
  process.exit(1);
});
