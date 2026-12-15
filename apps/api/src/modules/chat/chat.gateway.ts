import { deliveredSchema, type SocketAck, SocketEvent, typingSchema } from '@bureau/shared';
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
import { RealtimeServer } from '../realtime/realtime-server';
import { SocketRateLimiter } from '../realtime/socket-rate-limiter';
import { ChatAccess } from './chat-access';
import { MessagesService } from './messages.service';

type AuthedSocket = Socket & { data: { auth?: AuthContext } };
type Ack = SocketAck<null>;

const MEMBERSHIP_CACHE_MS = 30_000;
const INVALID: Ack = { ok: false, error: { code: 'VALIDATION_FAILED', message: 'Données invalides' } };
const RATE_LIMITED: Ack = { ok: false, error: { code: 'RATE_LIMITED', message: 'Trop d’événements' } };
const FORBIDDEN: Ack = { ok: false, error: { code: 'NOT_FOUND', message: 'Conversation introuvable' } };

/**
 * Événements de chat entrants (client → serveur). Chaque événement est validé (zod) et l'appartenance à
 * la conversation est revérifiée : appartenir à une room ne donne aucun droit.
 * Les envois de messages passent par l'API REST (persistés avant diffusion, idempotents).
 */
@WebSocketGateway()
export class ChatGateway implements OnGatewayDisconnect {
  /** Cache court des appartenances pour les événements fréquents (indicateur de saisie). */
  private readonly memberCache = new Map<string, number>();
  /** 30 événements de chat par seconde et par socket au plus. */
  private readonly limiter = new SocketRateLimiter(30, 1_000);

  constructor(
    @Inject(ChatAccess) private readonly access: ChatAccess,
    @Inject(MessagesService) private readonly messages: MessagesService,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
  ) {}

  handleDisconnect(socket: Socket): void {
    this.limiter.forget(socket.id);
  }

  @SubscribeMessage(SocketEvent.TypingStart)
  typingStart(@ConnectedSocket() socket: AuthedSocket, @MessageBody() body: unknown): Promise<Ack> {
    return this.typing(socket, body, SocketEvent.TypingStart);
  }

  @SubscribeMessage(SocketEvent.TypingStop)
  typingStop(@ConnectedSocket() socket: AuthedSocket, @MessageBody() body: unknown): Promise<Ack> {
    return this.typing(socket, body, SocketEvent.TypingStop);
  }

  @SubscribeMessage(SocketEvent.MessageDelivered)
  async delivered(@ConnectedSocket() socket: AuthedSocket, @MessageBody() body: unknown): Promise<Ack> {
    const auth = socket.data.auth;
    if (!this.limiter.allow(socket.id)) return RATE_LIMITED;
    const parsed = deliveredSchema.safeParse(body);
    if (!auth || !parsed.success) return INVALID;
    try {
      await this.messages.markDelivered(auth.userId, parsed.data.conversationId, parsed.data.messageId);
      return { ok: true, data: null };
    } catch {
      return FORBIDDEN;
    }
  }

  private async typing(socket: AuthedSocket, body: unknown, event: string): Promise<Ack> {
    const auth = socket.data.auth;
    if (!this.limiter.allow(socket.id)) return RATE_LIMITED;
    const parsed = typingSchema.safeParse(body);
    if (!auth || !parsed.success) return INVALID;
    const { conversationId } = parsed.data;
    const key = `${auth.userId}:${conversationId}`;
    if ((this.memberCache.get(key) ?? 0) < Date.now()) {
      try {
        await this.access.requireMember(auth.userId, conversationId);
      } catch {
        return FORBIDDEN;
      }
      this.memberCache.set(key, Date.now() + MEMBERSHIP_CACHE_MS);
    }
    const others = (await this.access.activeMemberIds(conversationId)).filter((id) => id !== auth.userId);
    this.realtime.toUsers(others, event, { conversationId, userId: auth.userId });
    return { ok: true, data: null };
  }
}
