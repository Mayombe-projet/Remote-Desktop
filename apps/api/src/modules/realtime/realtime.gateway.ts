import { SocketEvent } from '@bureau/shared';
import { Inject, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { SessionEvents } from '../auth/session-events';
import { type AuthContext, SessionValidator } from '../auth/session-validator';
import { PresenceService } from './presence.service';
import { deviceRoom, RealtimeServer, sessionRoom, userRoom } from './realtime-server';

interface SocketData {
  auth: AuthContext;
  expiryTimer?: NodeJS.Timeout;
}
type AuthedSocket = Socket<Record<string, never>, Record<string, never>, Record<string, never>, SocketData>;

/**
 * Passerelle Socket.IO.
 *  - Handshake : `auth.token` = access token, validé exactement comme sur HTTP (signature, session, compte).
 *  - Le socket est coupé à l'expiration de son access token (le client se reconnecte avec un jeton neuf)
 *    et immédiatement lors d'une révocation de session.
 *  - Connexions et déconnexions alimentent la présence (utilisateurs et appareils).
 *  - Les rooms servent à la diffusion uniquement : chaque événement entrant revérifie les droits.
 */
@WebSocketGateway()
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  private readonly logger = new Logger('Realtime');
  private unsubscribe: (() => void) | undefined;

  constructor(
    @Inject(SessionValidator) private readonly sessions: SessionValidator,
    @Inject(SessionEvents) private readonly sessionEvents: SessionEvents,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
    @Inject(PresenceService) private readonly presence: PresenceService,
  ) {}

  afterInit(server: Server): void {
    this.realtime.attach(server);
    server.use((socket, next) => {
      const token: unknown = socket.handshake.auth['token'];
      if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
        next(new Error('UNAUTHENTICATED'));
        return;
      }
      this.sessions.authenticate(token).then(
        (auth) => {
          (socket as AuthedSocket).data.auth = auth;
          next();
        },
        () => next(new Error('UNAUTHENTICATED')),
      );
    });

    this.unsubscribe = this.sessionEvents.onSessionsRevoked((ids) => this.realtime.disconnectSessions(ids));
  }

  async handleConnection(socket: AuthedSocket): Promise<void> {
    const { auth } = socket.data;
    await socket.join([
      userRoom(auth.userId),
      sessionRoom(auth.sessionId),
      ...(auth.deviceId ? [deviceRoom(auth.deviceId)] : []),
    ]);
    const ttl = Math.max(0, auth.expiresAt - Date.now());
    socket.data.expiryTimer = setTimeout(() => socket.disconnect(true), ttl);
    await this.presence
      .connected(auth.userId, auth.deviceId, auth.sessionId, socket.id)
      .catch((err: unknown) =>
        this.logger.error('présence (connexion)', err instanceof Error ? err.stack : err),
      );
    (socket as unknown as Socket).emit(SocketEvent.SessionReady, { sessionId: auth.sessionId });
  }

  async handleDisconnect(socket: AuthedSocket): Promise<void> {
    if (socket.data.expiryTimer) clearTimeout(socket.data.expiryTimer);
    const { auth } = socket.data;
    if (!auth) return;
    await this.presence
      .disconnected(auth.userId, auth.deviceId, auth.sessionId, socket.id)
      .catch((err: unknown) =>
        this.logger.error('présence (déconnexion)', err instanceof Error ? err.stack : err),
      );
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
  }
}
