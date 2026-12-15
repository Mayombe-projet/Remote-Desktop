import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Applique les migrations sur la base de test avant la suite d'intégration.
 * Prérequis : `npm run infra:up` (PostgreSQL) et TEST_DATABASE_URL dans .env.
 */
export default function setup(): void {
  const rootEnv = resolve(__dirname, '../../../.env');
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  const url = process.env['TEST_DATABASE_URL'];
  if (!url) throw new Error('TEST_DATABASE_URL manquant (.env) : base requise pour les tests d’intégration');
  if (!/_test(\?|$)/.test(new URL(url).pathname + '?')) {
    throw new Error('TEST_DATABASE_URL doit viser une base dont le nom se termine par _test');
  }
  execSync('npx prisma migrate deploy', {
    cwd: resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
