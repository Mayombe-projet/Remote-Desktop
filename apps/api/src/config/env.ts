import { z } from 'zod';

const csv = z.string().transform((s) =>
  s
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean),
);

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

/**
 * Variables d'environnement de l'API, validées au démarrage : l'application refuse de démarrer
 * avec une configuration incomplète ou faible (fail fast).
 */
export const envSchema = z.object({
  APP_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_URL: z.url().default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /** `json` : une ligne JSON par entrée de journal (production, collecte centralisée). */
  LOG_FORMAT: z.enum(['text', 'json']).default('text'),
  CORS_ORIGINS: csv.default([]),
  TRUST_PROXY: bool.default(false),
  /** Limitation de débit HTTP (désactivable uniquement pour les tests). */
  RATE_LIMIT_ENABLED: bool.default(true),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL doit être une URL PostgreSQL'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET : 32 caractères minimum'),
  /** Clé HMAC des jetons opaques (refresh, vérification e-mail, réinitialisation). */
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET : 32 caractères minimum'),
  JWT_ACCESS_EXPIRES_IN: z.coerce.number().int().positive().default(900),
  JWT_REFRESH_EXPIRES_IN: z.coerce.number().int().positive().default(2_592_000),
  AUTH_LOGIN_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  AUTH_LOGIN_LOCK_SECONDS: z.coerce.number().int().positive().default(900),
  AUTH_EMAIL_TOKEN_TTL: z.coerce.number().int().positive().default(86_400),
  AUTH_RESET_TOKEN_TTL: z.coerce.number().int().positive().default(1_800),
  /**
   * Clé de chiffrement des secrets TOTP (32 caractères minimum). Facultative : à défaut, une clé est
   * dérivée de JWT_REFRESH_SECRET — changer ce dernier rendrait alors les applications TOTP invalides.
   */
  MFA_ENCRYPTION_KEY: z.string().min(32, 'MFA_ENCRYPTION_KEY : 32 caractères minimum').optional(),
  /** Nom affiché dans l'application d'authentification (Google Authenticator…). */
  MFA_ISSUER: z.string().min(1).max(64).default('Bureau à Distance'),
  SMTP_HOST: z.string().min(1).default('localhost'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  SMTP_SECURE: bool.default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  MAIL_FROM: z.string().min(3).default('Bureau à Distance <no-reply@bureau.local>'),
  S3_ENDPOINT: z.url(),
  /** Adresse des URLs présignées vue par les clients (défaut : S3_ENDPOINT). */
  S3_PUBLIC_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_ACCESS_KEY: z.string().min(3),
  S3_SECRET_KEY: z.string().min(16, 'S3_SECRET_KEY : 16 caractères minimum'),
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'Nom de bucket S3 invalide'),
  S3_FORCE_PATH_STYLE: bool.default(true),
  /** Durée de validité des URLs présignées, en secondes. */
  S3_PRESIGN_EXPIRES_IN: z.coerce.number().int().min(30).max(3600).default(300),
  FILE_MAX_SIZE: z.coerce
    .number()
    .int()
    .positive()
    .default(2 * 1024 ** 3),
  FILE_MULTIPART_THRESHOLD: z.coerce
    .number()
    .int()
    .min(5 * 1024 ** 2)
    .default(16 * 1024 ** 2),
  /** Taille des parties (minimum S3 : 5 Mio, sauf la dernière). */
  FILE_PART_SIZE: z.coerce
    .number()
    .int()
    .min(5 * 1024 ** 2)
    .default(16 * 1024 ** 2),
  /** Secret partagé avec le PeerServer pour signer les identifiants de pair. */
  PEER_SERVER_SECRET: z.string().min(32, 'PEER_SERVER_SECRET : 32 caractères minimum'),
  PEER_ID_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  /** Adresse du PeerServer vue par les clients (ex. https://peer.example.com/). */
  PEER_PUBLIC_URL: z.url().default('http://localhost:9100/'),
  PEER_SERVER_KEY: z.string().min(1).default('bureau'),
  /** Serveurs STUN et TURN, séparés par des virgules (adresses joignables par les clients). */
  STUN_SERVER_URL: csv.default([]),
  TURN_SERVER_URL: csv.default([]),
  TURN_STATIC_AUTH_SECRET: z.string().min(16, 'TURN_STATIC_AUTH_SECRET : 16 caractères minimum'),
  TURN_CREDENTIAL_TTL: z.coerce.number().int().min(60).max(86_400).default(3600),
  CALL_MAX_PARTICIPANTS: z.coerce.number().int().min(2).max(16).default(6),
  /** Sonnerie sans réponse au-delà de ce délai : appel manqué. */
  CALL_RING_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(300).default(45),
  /** Appareil déconnecté du temps réel : il quitte l'appel après ce délai (reconnexion possible avant). */
  CALL_DISCONNECT_GRACE_SECONDS: z.coerce.number().int().min(1).max(300).default(20),
  /** Demande de contrôle sans réponse du propriétaire au-delà de ce délai : expirée. */
  REMOTE_REQUEST_TTL_SECONDS: z.coerce.number().int().min(1).max(300).default(60),
  /** Appareil (hôte ou contrôleur) déconnecté : la session est coupée après ce délai. */
  /** Purges de rétention (docs/DATABASE.md) : activées par défaut, toutes les 6 heures. */
  RETENTION_ENABLED: bool.default(true),
  RETENTION_INTERVAL_HOURS: z.coerce.number().int().min(1).max(168).default(6),
  REMOTE_DISCONNECT_GRACE_SECONDS: z.coerce.number().int().min(1).max(300).default(15), // = REMOTE_DISCONNECT_GRACE_SECONDS (shared)
});

export type Env = z.infer<typeof envSchema>;

export class InvalidEnvError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Configuration invalide :\n  - ${issues.join('\n  - ')}`);
    this.name = 'InvalidEnvError';
  }
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new InvalidEnvError(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  const env = result.data;
  if (env.APP_ENV === 'production' && env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
    throw new InvalidEnvError(['JWT_ACCESS_SECRET et JWT_REFRESH_SECRET doivent être différents']);
  }
  if (env.APP_ENV === 'production' && !env.RATE_LIMIT_ENABLED) {
    throw new InvalidEnvError(['RATE_LIMIT_ENABLED ne peut pas être désactivé en production']);
  }
  return env;
}

export const ENV = Symbol('ENV');
