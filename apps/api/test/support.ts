import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { type Env, parseEnv } from '../src/config/env';
import type { MailMessage, Mailer } from '../src/modules/mail/mailer';
import { MAILER } from '../src/modules/mail/mailer';
import { PrismaService } from '../src/modules/prisma/prisma.service';

const rootEnv = resolve(__dirname, '../../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

/** Boîte aux lettres en mémoire : capture les e-mails au lieu de les envoyer. */
export class FakeMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
  }
  last(to: string): MailMessage | undefined {
    return [...this.sent].reverse().find((m) => m.to === to);
  }
  /** Extrait le jeton d'un e-mail de vérification (lien) ou de réinitialisation (code seul sur sa ligne). */
  tokenFor(to: string): string {
    const text = this.last(to)?.text ?? '';
    const fromLink = /token=([A-Za-z0-9_-]+)/.exec(text)?.[1];
    const fromCode = /^\s*([A-Za-z0-9_-]{40,})\s*$/m.exec(text)?.[1];
    const token = fromLink ? decodeURIComponent(fromLink) : fromCode;
    if (!token) throw new Error(`Aucun jeton trouvé dans l'e-mail envoyé à ${to}`);
    return token;
  }
}

export interface TestApp {
  app: INestApplication;
  prisma: PrismaService;
  mailer: FakeMailer;
  env: Env;
  baseUrl: string;
  close(): Promise<void>;
}

export async function createTestApp(overrides: Record<string, string> = {}): Promise<TestApp> {
  const env = parseEnv({
    ...process.env,
    APP_ENV: 'test',
    DATABASE_URL: process.env['TEST_DATABASE_URL'],
    RATE_LIMIT_ENABLED: 'false',
    // Purges déclenchées explicitement par leurs tests (retention.int.test.ts), jamais en tâche de fond.
    RETENTION_ENABLED: 'false',
    CORS_ORIGINS: 'http://localhost:5173',
    // Bucket dédié aux tests ; seuils multipart abaissés au minimum S3 (5 Mio) pour tester le découpage.
    S3_BUCKET: process.env['TEST_S3_BUCKET'] ?? 'bureau-files-test',
    FILE_MULTIPART_THRESHOLD: String(5 * 1024 * 1024),
    FILE_PART_SIZE: String(5 * 1024 * 1024),
    FILE_MAX_SIZE: String(50 * 1024 * 1024),
    ...overrides,
  });
  const mailer = new FakeMailer();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(env)] })
    .overrideProvider(MAILER)
    .useValue(mailer)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app, env);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  const prisma = app.get(PrismaService);
  return { app, prisma, mailer, env, baseUrl: `http://127.0.0.1:${port}`, close: () => app.close() };
}

/**
 * Vide toutes les tables métier (base de test uniquement).
 *
 * L'API du test précédent peut encore écrire en arrière-plan (déconnexion des sockets : présence,
 * dernière activité…). PostgreSQL résout alors l'interblocage en annulant le TRUNCATE (code 40P01) :
 * on attend un instant et on recommence.
 */
export async function resetDatabase(prisma: PrismaService): Promise<void> {
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  if (!list) return;
  for (let attempt = 1; ; attempt++) {
    try {
      await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
      return;
    } catch (err) {
      const deadlock = err instanceof Error && /40P01|deadlock detected/.test(err.message);
      if (!deadlock || attempt >= 5) throw err;
      await new Promise((r) => setTimeout(r, 100 * attempt));
    }
  }
}

export function device(installationId: string = randomUUID()) {
  return { installationId, name: 'PC-Test', platform: 'win32', osVersion: '10.0.26300', appVersion: '0.1.0' };
}

export const PASSWORD = 'correct horse battery staple';

export interface LoggedIn {
  userId: string;
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  deviceId: string;
}

/** Crée un compte (si besoin) puis ouvre une session depuis une nouvelle installation. */
export async function registerAndLogin(
  t: TestApp,
  username: string,
  options: { register?: boolean; verified?: boolean; installationId?: string } = {},
): Promise<LoggedIn> {
  const http = () => request(t.app.getHttpServer());
  if (options.register !== false) {
    await http()
      .post('/api/v1/auth/register')
      .send({ email: `${username}@example.com`, username, fullName: `${username} Test`, password: PASSWORD })
      .expect(201);
  }
  if (options.verified) {
    await t.prisma.user.update({ where: { username }, data: { emailVerifiedAt: new Date() } });
  }
  const res = await http()
    .post('/api/v1/auth/login')
    .send({ identifier: username, password: PASSWORD, device: device(options.installationId) })
    .expect(200);
  return {
    userId: res.body.user.id,
    accessToken: res.body.accessToken,
    refreshToken: res.body.refreshToken,
    sessionId: res.body.sessionId,
    deviceId: res.body.deviceId,
  };
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Crée directement une conversation entre utilisateurs (le module Chat arrive en phase 4.3). */
export async function linkUsers(t: TestApp, ...userIds: string[]): Promise<string> {
  const [creator] = userIds;
  if (!creator) throw new Error('au moins un utilisateur');
  const conv = await t.prisma.conversation.create({
    data: {
      type: 'GROUP',
      title: 'test',
      createdById: creator,
      members: { create: userIds.map((userId) => ({ userId })) },
    },
  });
  return conv.id;
}

/** Ouvre une connexion Socket.IO et enregistre chaque événement reçu. */
export function openSocket(
  t: TestApp,
  token: string,
): Promise<{ socket: ClientSocket; events: { name: string; payload: unknown }[] }> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(t.baseUrl, { transports: ['websocket'], reconnection: false, auth: { token } });
    const events: { name: string; payload: unknown }[] = [];
    socket.onAny((name: string, payload: unknown) => events.push({ name, payload }));
    // `session:ready` : la présence est enregistrée côté serveur.
    socket.once('session:ready', () => resolve({ socket, events }));
    socket.once('connect_error', reject);
  });
}

/** Attend qu'une condition devienne vraie (événements asynchrones). */
export async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Délai dépassé en attendant une condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}
