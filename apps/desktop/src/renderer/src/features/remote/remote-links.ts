import type { IceServer, PeerConfig } from '@bureau/shared';
import Peer, { type DataConnection, type MediaConnection } from 'peerjs';

export interface LinkConfig {
  peer: PeerConfig;
  iceServers: IceServer[];
  iceTransportPolicy: RTCIceTransportPolicy;
}

function openPeer(config: LinkConfig, onError: (message: string) => void): Promise<Peer> {
  const { peer: p, iceServers, iceTransportPolicy } = config;
  const peer = new Peer(p.peerId, {
    host: p.host,
    port: p.port,
    path: p.path,
    secure: p.secure,
    key: p.key,
    debug: 0,
    config: { iceServers: iceServers as RTCIceServer[], iceTransportPolicy },
  });
  peer.on('disconnected', () => {
    if (!peer.destroyed) peer.reconnect();
  });
  return new Promise((resolve, reject) => {
    peer.once('open', () => resolve(peer));
    peer.on('error', (err) => {
      const message = `Connexion au serveur de mise en relation impossible (${err.type}).`;
      if (!peer.open) reject(new Error(message));
      else onError(message);
    });
  });
}

/** Délai d'attente de l'annonce du contrôleur par le serveur quand sa connexion arrive avant. */
const CONTROLLER_ANNOUNCE_WAIT_MS = 5_000;

/**
 * Côté ordinateur contrôlé (interface) : diffuse l'écran au SEUL pair annoncé par le serveur
 * (`remote:controller-ready`) et transmet ses messages de contrôle, tels quels, au processus
 * principal qui les valide avant toute exécution.
 */
export class HostLink {
  private peer: Peer | null = null;
  private expected: string | null = null;
  private waiters: (() => void)[] = [];
  private control: DataConnection | null = null;
  private media: MediaConnection | null = null;
  private closed = false;

  constructor(
    private readonly config: LinkConfig,
    private readonly stream: MediaStream,
    private readonly events: {
      onMessage(message: string): void;
      onControllerChange(connected: boolean): void;
      onError(message: string): void;
    },
  ) {}

  async open(): Promise<void> {
    this.peer = await openPeer(this.config, this.events.onError);
    this.peer.on('connection', (conn) => void this.onConnection(conn));
    // Aucun appel entrant n'est attendu côté hôte.
    this.peer.on('call', (call) => call.close());
  }

  /** Identifiant de pair du contrôleur, annoncé par le serveur après son entrée dans la session. */
  expectController(peerId: string): void {
    this.expected = peerId;
    for (const w of this.waiters.splice(0)) w();
  }

  close(): void {
    this.closed = true;
    this.control?.close();
    this.media?.close();
    this.peer?.destroy();
    this.peer = null;
  }

  private async onConnection(conn: DataConnection): Promise<void> {
    if (conn.peer !== this.expected) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, CONTROLLER_ANNOUNCE_WAIT_MS);
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    if (this.closed || conn.peer !== this.expected || !this.peer) {
      conn.close(); // pair non annoncé par le serveur : refusé
      return;
    }
    // Reconnexion du contrôleur : l'ancienne liaison est remplacée.
    this.control?.close();
    this.media?.close();
    this.control = conn;
    conn.on('data', (data) => {
      if (this.control === conn && typeof data === 'string') this.events.onMessage(data);
    });
    conn.on('close', () => {
      if (this.control !== conn) return;
      this.control = null;
      this.media?.close();
      this.media = null;
      this.events.onControllerChange(false);
    });
    const start = () => {
      if (this.closed || this.control !== conn || !this.peer) return;
      this.media = this.peer.call(conn.peer, this.stream, { metadata: { kind: 'remote-screen' } });
      this.events.onControllerChange(true);
    };
    if (conn.open) start();
    else conn.once('open', start);
  }
}

/**
 * Côté contrôleur : reçoit l'écran de l'ordinateur contrôlé (en réception seule) et lui envoie les
 * événements de contrôle sur un canal de données fiable et ordonné.
 */
export class ControllerLink {
  private peer: Peer | null = null;
  private control: DataConnection | null = null;
  private media: MediaConnection | null = null;
  private closed = false;

  constructor(
    private readonly config: LinkConfig,
    private readonly hostPeerId: string,
    private readonly events: {
      onStream(stream: MediaStream): void;
      onReady(ready: boolean): void;
      onError(message: string): void;
    },
  ) {}

  async open(): Promise<void> {
    const peer = await openPeer(this.config, this.events.onError);
    this.peer = peer;
    peer.on('call', (call) => {
      if (this.closed || call.peer !== this.hostPeerId) {
        call.close(); // seul l'ordinateur de la session peut diffuser vers ce pair
        return;
      }
      this.media?.close();
      this.media = call;
      call.answer(); // réception seule
      call.on('stream', (stream) => this.events.onStream(stream));
    });
    const conn = peer.connect(this.hostPeerId, { reliable: true, serialization: 'raw', label: 'control' });
    this.control = conn;
    conn.on('open', () => this.events.onReady(true));
    conn.on('close', () => {
      if (this.control === conn) this.events.onReady(false);
    });
    conn.on('error', () => this.events.onError('Le canal de contrôle a été interrompu.'));
  }

  send(message: string): boolean {
    if (!this.control?.open) return false;
    void this.control.send(message);
    return true;
  }

  close(): void {
    this.closed = true;
    this.control?.close();
    this.media?.close();
    this.peer?.destroy();
    this.peer = null;
  }
}
