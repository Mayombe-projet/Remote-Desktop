// Génère infra/docker/.env.dokploy (jamais versionné) à coller dans l'onglet « Environment » de Dokploy.
//
//   node scripts/gen-dokploy-env.mjs <domaine> <ip_publique[/ip_privée]> [nom_app_dokploy]
//
// Chaque secret est tiré au hasard indépendamment. Le SMTP reste à compléter à la main.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [domain, turnIp, appName = '<APP_NAME>'] = process.argv.slice(2);
if (!domain || !turnIp) {
  console.error('Usage : node scripts/gen-dokploy-env.mjs <domaine> <ip_publique[/ip_privée]> [nom_app_dokploy]');
  process.exit(1);
}

const root = new URL('../infra/docker/', import.meta.url);
const target = fileURLToPath(new URL('.env.dokploy', root));
if (existsSync(target) && !process.argv.includes('--force')) {
  console.error(`${target} existe déjà (ajouter --force pour le remplacer : les secrets changeraient).`);
  process.exit(1);
}

// Alphanumérique uniquement : aucun caractère à échapper dans une URL PostgreSQL ou un .env.
const secret = (n = 48) => randomBytes(n * 2).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n);

const values = {
  DOMAIN: domain,
  POSTGRES_PASSWORD: secret(),
  JWT_ACCESS_SECRET: secret(),
  JWT_REFRESH_SECRET: secret(),
  MINIO_ROOT_PASSWORD: secret(),
  S3_SECRET_KEY: secret(),
  PEER_SERVER_SECRET: secret(),
  TURN_STATIC_AUTH_SECRET: secret(),
  TURN_EXTERNAL_IP: turnIp,
  MAIL_FROM: `Bureau à Distance <no-reply@${domain}>`,
};

let text = readFileSync(new URL('.env.dokploy.example', root), 'utf8');
for (const [key, value] of Object.entries(values)) {
  text = text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`);
}
text = text.replaceAll('<APP_NAME>', appName).replaceAll('bureau.example.com', domain);
writeFileSync(target, text, { mode: 0o600 });

console.info(`Écrit : ${target}`);
console.info('À compléter : SMTP_HOST, SMTP_USER, SMTP_PASSWORD' + (appName === '<APP_NAME>' ? ', <APP_NAME>' : ''));
