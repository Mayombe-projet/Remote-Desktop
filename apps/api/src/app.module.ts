import { type DynamicModule, Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { HttpThrottlerGuard } from './common/http-throttler.guard';
import { ENV, type Env } from './config/env';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { CallsModule } from './modules/calls/calls.module';
import { ChatModule } from './modules/chat/chat.module';
import { FilesModule } from './modules/files/files.module';
import { HealthModule } from './modules/health/health.module';
import { MailModule } from './modules/mail/mail.module';
import { MaintenanceModule } from './modules/maintenance/maintenance.module';
import { PrismaModule } from './modules/prisma/prisma.module';
import { RemoteModule } from './modules/remote/remote.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { UsersModule } from './modules/users/users.module';

@Global()
@Module({})
class EnvModule {
  static forRoot(env: Env): DynamicModule {
    return { module: EnvModule, providers: [{ provide: ENV, useValue: env }], exports: [ENV] };
  }
}

/** Monolithe modulaire : chaque domaine métier est un module Nest indépendant. */
@Module({})
export class AppModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [
        EnvModule.forRoot(env),
        // Limite globale par IP ; les routes sensibles (auth) ont des limites plus strictes.
        ThrottlerModule.forRoot({
          throttlers: [{ name: 'default', ttl: 60_000, limit: 120 }],
          errorMessage: 'Trop de requêtes. Réessayez dans un instant.',
          skipIf: () => !env.RATE_LIMIT_ENABLED,
        }),
        PrismaModule,
        AuditModule,
        MailModule,
        AuthModule,
        UsersModule,
        ChatModule,
        FilesModule,
        CallsModule,
        RemoteModule,
        RealtimeModule,
        HealthModule,
        MaintenanceModule,
      ],
      providers: [{ provide: APP_GUARD, useClass: HttpThrottlerGuard }],
    };
  }
}
