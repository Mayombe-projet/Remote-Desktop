import { describe, expect, it } from 'vitest';
import { InvalidEnvError, parseEnv } from '../src/config/env';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_ACCESS_KEY: 'bureau-api',
  S3_SECRET_KEY: 's'.repeat(32),
  S3_BUCKET: 'bureau-files',
  PEER_SERVER_SECRET: 'p'.repeat(32),
  TURN_STATIC_AUTH_SECRET: 't'.repeat(32),
};

describe('parseEnv', () => {
  it('applique les valeurs par défaut et découpe CORS_ORIGINS', () => {
    const env = parseEnv({ ...base, CORS_ORIGINS: 'http://a.test, http://b.test,' });
    expect(env.APP_PORT).toBe(3000);
    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test']);
  });

  it('refuse un secret JWT trop court', () => {
    expect(() => parseEnv({ ...base, JWT_ACCESS_SECRET: 'court' })).toThrow(InvalidEnvError);
  });

  it('refuse une DATABASE_URL non PostgreSQL', () => {
    expect(() => parseEnv({ ...base, DATABASE_URL: 'mysql://x' })).toThrow(/PostgreSQL/);
  });

  it('refuse des secrets identiques en production', () => {
    expect(() =>
      parseEnv({ ...base, APP_ENV: 'production', JWT_REFRESH_SECRET: base.JWT_ACCESS_SECRET }),
    ).toThrow(/différents/);
  });

  it('refuse de désactiver la limitation de débit en production', () => {
    expect(() => parseEnv({ ...base, APP_ENV: 'production', RATE_LIMIT_ENABLED: 'false' })).toThrow(
      /RATE_LIMIT_ENABLED/,
    );
  });
});
