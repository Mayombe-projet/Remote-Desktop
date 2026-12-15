import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';
import { PasswordService } from './password.service';
import { SessionEvents } from './session-events';
import { SessionValidator } from './session-validator';
import { TokenService } from './token.service';

@Global()
@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    MfaService,
    TokenService,
    SessionValidator,
    SessionEvents,
    // Toutes les routes sont authentifiées par défaut ; les exceptions sont marquées @Public().
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [AuthService, SessionValidator, SessionEvents, TokenService],
})
export class AuthModule {}
