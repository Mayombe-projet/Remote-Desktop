import 'reflect-metadata';
import {
  ConsoleLogger,
  type INestApplication,
  type LoggerService,
  type LogLevel,
  VersioningType,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import type { Env } from './config/env';
import { ConfiguredIoAdapter } from './modules/realtime/io-adapter';

/** Construit l'application (partagé entre `main.ts` et les tests d'intégration). */
export async function createApp(env: Env, logger?: LoggerService | false): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(env), {
    logger: logger ?? createLogger(env),
  });
  configureApp(app, env);
  return app;
}

export function configureApp(app: INestApplication, env: Env): void {
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id'],
  });
  app.useWebSocketAdapter(new ConfiguredIoAdapter(app, env.CORS_ORIGINS));
  const http = app.getHttpAdapter().getInstance() as {
    disable?: (setting: string) => void;
    set?: (setting: string, value: unknown) => void;
  };
  http.disable?.('x-powered-by');
  // Derrière Traefik : l'IP client réelle provient du premier proxy de confiance.
  if (env.TRUST_PROXY) http.set?.('trust proxy', 1);
  app.enableShutdownHooks();
}

const LEVELS: Record<Env['LOG_LEVEL'], LogLevel[]> = {
  debug: ['debug', 'log', 'warn', 'error', 'fatal'],
  info: ['log', 'warn', 'error', 'fatal'],
  warn: ['warn', 'error', 'fatal'],
  error: ['error', 'fatal'],
};

/** Journal texte (développement) ou JSON, une ligne par entrée (production). */
export function createLogger(env: Pick<Env, 'LOG_LEVEL' | 'LOG_FORMAT'>): LoggerService {
  return new ConsoleLogger({ logLevels: LEVELS[env.LOG_LEVEL], json: env.LOG_FORMAT === 'json' });
}
