import { startCallSchema } from '@bureau/shared';
import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentAuth } from '../auth/auth.guard';
import type { AuthContext } from '../auth/session-validator';
import { CallsService } from './calls.service';
import { IceService } from './ice.service';

const id = () => Param('callId', new ParseUUIDPipe());

@Controller('calls')
export class CallsController {
  constructor(
    @Inject(CallsService) private readonly calls: CallsService,
    @Inject(IceService) private readonly ice: IceService,
  ) {}

  /** Historique des appels de l'utilisateur (50 plus récents). */
  @Get()
  async history(@CurrentAuth() auth: AuthContext) {
    return { calls: await this.calls.history(auth.userId) };
  }

  /** Appels en cours dans mes conversations (pour les rejoindre). */
  @Get('ongoing')
  async ongoing(@CurrentAuth() auth: AuthContext) {
    return { calls: await this.calls.ongoing(auth.userId) };
  }

  /** Configuration ICE seule (diagnostic réseau, test du relais TURN). */
  @Get('ice')
  iceServers(@CurrentAuth() auth: AuthContext) {
    return { iceServers: this.ice.iceServers(auth.userId) };
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post()
  start(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(startCallSchema)) body: z.output<typeof startCallSchema>,
  ) {
    return this.calls.start(auth, body.conversationId, body.type);
  }

  @Get(':callId')
  async get(@CurrentAuth() auth: AuthContext, @id() callId: string) {
    return { call: await this.calls.get(auth.userId, callId) };
  }

  @Post(':callId/join')
  @HttpCode(200)
  join(@CurrentAuth() auth: AuthContext, @id() callId: string) {
    return this.calls.join(auth, callId);
  }

  @Post(':callId/reject')
  @HttpCode(204)
  async reject(@CurrentAuth() auth: AuthContext, @id() callId: string): Promise<void> {
    await this.calls.reject(auth, callId);
  }

  @Post(':callId/leave')
  @HttpCode(204)
  async leave(@CurrentAuth() auth: AuthContext, @id() callId: string): Promise<void> {
    await this.calls.leave(auth, callId);
  }

  @Post(':callId/end')
  @HttpCode(204)
  async end(@CurrentAuth() auth: AuthContext, @id() callId: string): Promise<void> {
    await this.calls.end(auth, callId);
  }
}
