import { mediaStateInputSchema, type SocketAck, SocketEvent } from '@bureau/shared';
import { Inject } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import type { AuthContext } from '../auth/session-validator';
import { SocketRateLimiter } from '../realtime/socket-rate-limiter';
import { CallsService } from './calls.service';

type AuthedSocket = Socket & { data: { auth?: AuthContext } };

/** Événements d'appel entrants (client → serveur) : validés, droits revérifiés, débit limité. */
@WebSocketGateway()
export class CallsGateway implements OnGatewayDisconnect {
  private readonly limiter = new SocketRateLimiter(10, 1_000);

  constructor(@Inject(CallsService) private readonly calls: CallsService) {}

  handleDisconnect(socket: Socket): void {
    this.limiter.forget(socket.id);
  }

  @SubscribeMessage(SocketEvent.CallMediaState)
  async mediaState(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<SocketAck<null>> {
    const auth = socket.data.auth;
    if (!this.limiter.allow(socket.id))
      return { ok: false, error: { code: 'RATE_LIMITED', message: 'Trop d’événements' } };
    const parsed = mediaStateInputSchema.safeParse(body);
    if (!auth || !parsed.success)
      return { ok: false, error: { code: 'VALIDATION_FAILED', message: 'Données invalides' } };
    try {
      await this.calls.mediaState(auth, parsed.data.callId, parsed.data.media);
      return { ok: true, data: null };
    } catch {
      return { ok: false, error: { code: 'NOT_FOUND', message: 'Appel introuvable' } };
    }
  }
}
