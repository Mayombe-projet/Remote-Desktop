import { acceptRemoteSchema, requestRemoteSchema } from '@bureau/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { type RequestMeta, ReqMeta } from '../../common/request-meta';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentAuth } from '../auth/auth.guard';
import type { AuthContext } from '../auth/session-validator';
import { RemoteSessionsService } from './remote-sessions.service';

const id = () => Param('sessionId', new ParseUUIDPipe());

@Controller('remote-sessions')
export class RemoteSessionsController {
  constructor(@Inject(RemoteSessionsService) private readonly remote: RemoteSessionsService) {}

  /** Historique : sessions demandées par l'utilisateur ou visant ses appareils. */
  @Get()
  async history(@CurrentAuth() auth: AuthContext) {
    return { sessions: await this.remote.history(auth.userId) };
  }

  /** Vide mon historique (sessions terminées) ; l'autre partie garde le sien. */
  @Delete()
  async clearHistory(@CurrentAuth() auth: AuthContext) {
    return { removed: await this.remote.clearHistory(auth.userId) };
  }

  @Delete(':sessionId')
  @HttpCode(204)
  async hide(@CurrentAuth() auth: AuthContext, @id() sessionId: string): Promise<void> {
    await this.remote.hide(auth.userId, sessionId);
  }

  /** Appareils que l'utilisateur peut demander à contrôler. */
  @Get('devices')
  async devices(@CurrentAuth() auth: AuthContext) {
    return { devices: await this.remote.devices(auth) };
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('request')
  async request(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(requestRemoteSchema)) body: z.output<typeof requestRemoteSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { session: await this.remote.request(auth, body.deviceId, meta) };
  }

  /** Personnes autorisées à demander le contrôle de mes ordinateurs. */
  @Get('trusted')
  async trusted(@CurrentAuth() auth: AuthContext) {
    return { people: await this.remote.trusted(auth.userId) };
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Put('trusted/:userId')
  async trust(
    @CurrentAuth() auth: AuthContext,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { people: await this.remote.trust(auth, userId, meta) };
  }

  @Delete('trusted/:userId')
  async untrust(
    @CurrentAuth() auth: AuthContext,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { people: await this.remote.untrust(auth, userId, meta) };
  }

  @Get(':sessionId')
  async get(@CurrentAuth() auth: AuthContext, @id() sessionId: string) {
    return { session: await this.remote.get(auth.userId, sessionId) };
  }

  @Post(':sessionId/accept')
  @HttpCode(200)
  accept(
    @CurrentAuth() auth: AuthContext,
    @id() sessionId: string,
    @Body(new ZodValidationPipe(acceptRemoteSchema)) body: z.output<typeof acceptRemoteSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.remote.accept(auth, sessionId, body, meta);
  }

  @Post(':sessionId/reject')
  @HttpCode(204)
  async reject(
    @CurrentAuth() auth: AuthContext,
    @id() sessionId: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.remote.reject(auth, sessionId, meta);
  }

  @Post(':sessionId/join')
  @HttpCode(200)
  join(@CurrentAuth() auth: AuthContext, @id() sessionId: string) {
    return this.remote.join(auth, sessionId);
  }

  @Post(':sessionId/terminate')
  @HttpCode(204)
  async terminate(
    @CurrentAuth() auth: AuthContext,
    @id() sessionId: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.remote.terminate(auth, sessionId, meta);
  }
}
