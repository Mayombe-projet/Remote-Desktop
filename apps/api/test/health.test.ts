import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/bootstrap';
import { parseEnv } from '../src/config/env';
import { HealthModule } from '../src/modules/health/health.module';
import { OBJECT_STORAGE } from '../src/modules/files/object-storage';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { Global, Module } from '@nestjs/common';

const env = parseEnv({
  APP_ENV: 'test',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_ACCESS_KEY: 'bureau-api',
  S3_SECRET_KEY: 's'.repeat(32),
  S3_BUCKET: 'bureau-files',
  PEER_SERVER_SECRET: 'p'.repeat(32),
  TURN_STATIC_AUTH_SECRET: 't'.repeat(32),
  CORS_ORIGINS: 'http://localhost:5173',
});

async function buildApp(queryRaw: () => Promise<unknown>, storageUp = true): Promise<INestApplication> {
  @Global()
  @Module({
    providers: [
      { provide: PrismaService, useValue: { $queryRaw: queryRaw } },
      { provide: OBJECT_STORAGE, useValue: { isReachable: async () => storageUp } },
    ],
    exports: [PrismaService, OBJECT_STORAGE],
  })
  class FakePrismaModule {}

  const moduleRef = await Test.createTestingModule({ imports: [FakePrismaModule, HealthModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app, env);
  await app.init();
  return app;
}

describe('GET /api/v1/health', () => {
  let app: INestApplication | undefined;
  afterEach(async () => app?.close());

  it('liveness renvoie ok', async () => {
    app = await buildApp(async () => [1]);
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('readiness renvoie 503 au format ApiErrorBody si la base est indisponible', async () => {
    app = await buildApp(async () => {
      throw new Error('ECONNREFUSED');
    });
    const res = await request(app.getHttpServer()).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('UNAVAILABLE');
    expect(res.body.error.message).toBe('Base de données indisponible');
    expect(typeof res.body.error.requestId).toBe('string');
  });

  it('readiness renvoie ok si la base répond', async () => {
    app = await buildApp(async () => [1]);
    const res = await request(app.getHttpServer()).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'up', storage: 'up' } });
  });

  it('readiness renvoie 503 si le stockage est indisponible', async () => {
    app = await buildApp(async () => [1], false);
    const res = await request(app.getHttpServer()).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.error.message).toBe('Stockage indisponible');
  });

  it('une route inconnue renvoie 404 au format standard', async () => {
    app = await buildApp(async () => [1]);
    const res = await request(app.getHttpServer()).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it("CORS n'autorise que les origines configurées", async () => {
    app = await buildApp(async () => [1]);
    const ok = await request(app.getHttpServer())
      .get('/api/v1/health')
      .set('Origin', 'http://localhost:5173');
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const ko = await request(app.getHttpServer()).get('/api/v1/health').set('Origin', 'https://evil.example');
    expect(ko.headers['access-control-allow-origin']).toBeUndefined();
  });
});
