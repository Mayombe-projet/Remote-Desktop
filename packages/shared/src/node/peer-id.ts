import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Identifiants de pair PeerJS signés (module Node uniquement — jamais importé par le renderer).
 *
 * Format : `bd-<expHex>-<nonceHex>-<sigHex>`
 *  - compatible avec la règle PeerJS (alphanumérique, séparateurs simples `-`) ;
 *  - `exp` en secondes Unix (hex) ; `nonce` 128 bits aléatoires ;
 *  - `sig` = HMAC-SHA256(secret, "<expHex>-<nonceHex>") tronqué à 128 bits.
 *
 * L'API émet ces ID à des utilisateurs authentifiés et mémorise l'association ID → utilisateur/appareil ;
 * le PeerServer refuse tout ID non signé ou expiré. L'expiration s'applique à l'ouverture de connexion.
 */
const PREFIX = 'bd';
const SIG_HEX_LENGTH = 32;
const PATTERN = /^bd-([0-9a-f]{1,12})-([0-9a-f]{32})-([0-9a-f]{32})$/;

function sign(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex').slice(0, SIG_HEX_LENGTH);
}

export function issuePeerId(secret: string, ttlSeconds: number, now: Date = new Date()): string {
  if (secret.length < 32) throw new Error('PEER secret trop court (32 caractères minimum)');
  const expHex = Math.floor(now.getTime() / 1000 + ttlSeconds).toString(16);
  const nonceHex = randomBytes(16).toString('hex');
  return `${PREFIX}-${expHex}-${nonceHex}-${sign(secret, `${expHex}-${nonceHex}`)}`;
}

export type PeerIdCheck =
  { valid: true; expiresAt: Date } | { valid: false; reason: 'malformed' | 'bad_signature' | 'expired' };

export function verifyPeerId(secret: string, id: string, now: Date = new Date()): PeerIdCheck {
  const m = PATTERN.exec(id);
  if (!m) return { valid: false, reason: 'malformed' };
  const [, expHex = '', nonceHex = '', sigHex = ''] = m;
  const expected = Buffer.from(sign(secret, `${expHex}-${nonceHex}`), 'hex');
  const given = Buffer.from(sigHex, 'hex');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { valid: false, reason: 'bad_signature' };
  }
  const expiresAt = new Date(parseInt(expHex, 16) * 1000);
  if (expiresAt.getTime() <= now.getTime()) return { valid: false, reason: 'expired' };
  return { valid: true, expiresAt };
}
