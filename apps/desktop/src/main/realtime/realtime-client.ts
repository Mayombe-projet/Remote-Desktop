import { parseRendererEvent, type RendererEvent, SocketEvent } from '@bureau/shared';
import { io, type Socket } from 'socket.io-client';

/** Événements serveur relayés au renderer (après validation par les schémas partagés). */
const FORWARDED = [
  SocketEvent.UserOnline,
  SocketEvent.UserOffline,
  SocketEvent.UserEmailVerified,
  SocketEvent.DeviceOnline,
  SocketEvent.DeviceOffline,
  SocketEvent.DeviceChanged,
  SocketEvent.MessageNew,
  SocketEvent.MessageUpdate,
  SocketEvent.MessageDelete,
  SocketEvent.MessageRead,
  SocketEvent.MessageDelivered,
  SocketEvent.TypingStart,
  SocketEvent.TypingStop,
  SocketEvent.ConversationJoin,
  SocketEvent.ConversationLeave,
  SocketEvent.ConversationUpdated,
  SocketEvent.CallIncoming,
  SocketEvent.CallAccepted,
  SocketEvent.CallRejected,
  SocketEvent.CallEnded,
  SocketEvent.CallParticipantJoined,
  SocketEvent.CallParticipantLeft,
  SocketEvent.CallMediaState,
  SocketEvent.RemoteRequest,
  SocketEvent.RemoteAccepted,
  SocketEvent.RemoteRejected,
  SocketEvent.RemoteTerminated,
  SocketEvent.RemoteControllerReady,
  SocketEvent.FileShared,
] as const;

/** Événements que le main peut émettre vers le serveur. */
export type OutgoingEvent =
  | typeof SocketEvent.TypingStart
  | typeof SocketEvent.TypingStop
  | typeof SocketEvent.MessageDelivered
  | typeof SocketEvent.CallMediaState;

const ACK_TIMEOUT_MS = 5_000;

export interface RealtimeDeps {
  url: string;
  /** Fournit un access token valide, ou null si la session n'est plus valide. */
  getToken(): Promise<string | null>;
  /** Identifiant de l'utilisateur connecté (pour ne pas accuser réception de ses propres messages). */
  getUserId(): string | null;
  /** Appelé quand le serveur refuse l'authentification malgré un jeton renouvelé. */
  onUnauthorized(): void;
  emit(event: RendererEvent): void;
  /** Observateur côté processus principal (ex. demande de consentement du bureau à distance). */
  onEvent?(event: RendererEvent): void;
  /** Fabrique de socket (injectable pour les tests). */
  connect?: typeof io;
}

/**
 * Connexion Socket.IO tenue par le processus principal.
 * - Le jeton est fourni à chaque (re)connexion : un jeton expiré est renouvelé automatiquement.
 * - Reconnexion avec backoff ; refus d'authentification → la session est déclarée expirée.
 * - Seuls les événements listés sont relayés, après validation.
 * - Accusé de réception automatique : tout message d'un autre utilisateur arrivé sur cet appareil est
 *   signalé « reçu » au serveur, que la conversation soit ouverte ou non.
 */
export class RealtimeClient {
  private socket: Socket | null = null;
  private connected = false;
  private authFailures = 0;

  constructor(private readonly deps: RealtimeDeps) {}

  get isConnected(): boolean {
    return this.connected;
  }

  start(): void {
    if (this.socket) return;
    const connect = this.deps.connect ?? io;
    const socket = connect(this.deps.url, {
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 15_000,
      auth: (cb) => {
        void this.deps.getToken().then((token) => cb({ token: token ?? '' }));
      },
    });
    this.socket = socket;

    socket.on(SocketEvent.SessionReady, () => {
      this.authFailures = 0;
      this.setConnected(true);
    });
    socket.on('disconnect', (reason) => {
      this.setConnected(false);
      // Déconnexion par le serveur (jeton expiré ou session révoquée) : Socket.IO ne se reconnecte
      // pas seul dans ce cas ; on retente avec un jeton frais, la validation tranchera.
      if (reason === 'io server disconnect')
        setTimeout(() => this.socket === socket && socket.connect(), 500);
    });
    socket.on('connect_error', (err) => {
      this.setConnected(false);
      if (err.message === 'UNAUTHENTICATED') {
        this.authFailures += 1;
        // Deux refus consécutifs avec un jeton renouvelé : la session n'est plus valide.
        if (this.authFailures >= 2) {
          this.stop();
          this.deps.onUnauthorized();
        } else {
          setTimeout(() => this.socket === socket && socket.connect(), 500);
        }
      }
    });
    for (const name of FORWARDED) {
      socket.on(name, (payload: unknown) => {
        const event = parseRendererEvent(name, payload);
        if (!event) return;
        this.deps.onEvent?.(event);
        this.deps.emit(event);
        if (event.type === 'message:new' && event.payload.message.sender.id !== this.deps.getUserId()) {
          void this.send(SocketEvent.MessageDelivered, {
            conversationId: event.payload.message.conversationId,
            messageId: event.payload.message.id,
          });
        }
      });
    }
  }

  /** Émet un événement vers le serveur et attend son accusé ; `false` si hors connexion ou refusé. */
  async send(event: OutgoingEvent, payload: object): Promise<boolean> {
    const socket = this.socket;
    if (!socket || !this.connected) return false;
    try {
      const ack = (await socket.timeout(ACK_TIMEOUT_MS).emitWithAck(event, payload)) as { ok?: boolean };
      return ack?.ok === true;
    } catch {
      return false;
    }
  }

  stop(): void {
    const socket = this.socket;
    this.socket = null;
    this.authFailures = 0;
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
    }
    this.setConnected(false);
  }

  private setConnected(value: boolean): void {
    if (this.connected === value) return;
    this.connected = value;
    const event: RendererEvent = { type: 'realtime:status', payload: { connected: value } };
    this.deps.onEvent?.(event);
    this.deps.emit(event);
  }
}
