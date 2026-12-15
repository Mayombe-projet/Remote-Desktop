import type { IceServer, PeerConfig } from '@bureau/shared';
import Peer, { type MediaConnection } from 'peerjs';

export type MediaKind = 'camera' | 'screen';
export type Route = 'direct' | 'relay';

export interface TransportEvents {
  onRemoteStream(userId: string, kind: MediaKind, stream: MediaStream): void;
  onRemoteClosed(userId: string, kind: MediaKind): void;
  /** Chemin réseau effectif d'une connexion : pair-à-pair direct ou relais TURN. */
  onRoute(userId: string, route: Route): void;
  onError(message: string): void;
}

/**
 * Transport des médias d'un appel. L'interface est indépendante de la topologie :
 * le mesh PeerJS ci-dessous pourra être remplacé par un SFU (LiveKit, mediasoup) sans toucher à l'interface.
 */
export interface CallTransport {
  open(): Promise<void>;
  /** Appelle un participant déjà présent (règle : le nouvel arrivant appelle). */
  connect(userId: string, peerId: string): void;
  /** Ferme les connexions avec un participant parti. */
  disconnect(userId: string): void;
  /** Démarre (flux) ou arrête (null) le partage d'écran vers tous les participants connectés. */
  setScreen(stream: MediaStream | null): void;
  /** Remplace une piste locale (changement de micro ou de caméra) sans renégociation. */
  replaceTrack(track: MediaStreamTrack): Promise<void>;
  close(): void;
}

export interface MeshConfig {
  peer: PeerConfig;
  iceServers: IceServer[];
  iceTransportPolicy: RTCIceTransportPolicy;
}

/**
 * Topologie mesh : une connexion WebRTC (DTLS-SRTP) par paire de participants, établie via PeerJS.
 * Les connexions entrantes ne sont acceptées que si `resolvePeer` reconnaît un participant annoncé
 * par le serveur. Le partage d'écran est un second flux (`metadata.kind = 'screen'`).
 */
export class MeshTransport implements CallTransport {
  private peer: Peer | null = null;
  private readonly camera = new Map<string, MediaConnection>();
  private readonly screens = new Map<string, MediaConnection>();
  private screenStream: MediaStream | null = null;
  private closed = false;

  constructor(
    private readonly config: MeshConfig,
    private readonly local: MediaStream,
    private readonly resolvePeer: (peerId: string) => Promise<string | null>,
    private readonly events: TransportEvents,
  ) {}

  open(): Promise<void> {
    const { peer: p, iceServers, iceTransportPolicy } = this.config;
    const peer = new Peer(p.peerId, {
      host: p.host,
      port: p.port,
      path: p.path,
      secure: p.secure,
      key: p.key,
      debug: 0,
      config: { iceServers: iceServers as RTCIceServer[], iceTransportPolicy },
    });
    this.peer = peer;
    peer.on('call', (call) => void this.onIncoming(call));
    peer.on('disconnected', () => {
      // Coupure de la signalisation : les médias établis continuent ; on tente de se reconnecter.
      if (!this.closed && !peer.destroyed) peer.reconnect();
    });
    return new Promise((resolve, reject) => {
      peer.once('open', () => resolve());
      peer.on('error', (err) => {
        const message = `Connexion au serveur d'appels impossible (${err.type}).`;
        if (!peer.open) reject(new Error(message));
        else this.events.onError(message);
      });
    });
  }

  connect(userId: string, peerId: string): void {
    if (!this.peer || this.camera.has(userId)) return;
    const call = this.peer.call(peerId, this.local, { metadata: { kind: 'camera' } });
    this.wire(userId, 'camera', call);
    if (this.screenStream) this.sendScreen(userId, peerId);
  }

  disconnect(userId: string): void {
    this.camera.get(userId)?.close();
    this.screens.get(userId)?.close();
    this.camera.delete(userId);
    this.screens.delete(userId);
  }

  setScreen(stream: MediaStream | null): void {
    for (const c of this.screens.values()) c.close();
    this.screens.clear();
    this.screenStream = stream;
    if (stream) for (const [userId, c] of this.camera) this.sendScreen(userId, c.peer);
  }

  async replaceTrack(track: MediaStreamTrack): Promise<void> {
    await Promise.all(
      [...this.camera.values()].map(async (c) => {
        const sender = c.peerConnection?.getSenders().find((s) => s.track?.kind === track.kind);
        if (sender) await sender.replaceTrack(track);
      }),
    );
  }

  close(): void {
    this.closed = true;
    for (const c of [...this.camera.values(), ...this.screens.values()]) c.close();
    this.camera.clear();
    this.screens.clear();
    this.peer?.destroy();
    this.peer = null;
  }

  private async onIncoming(call: MediaConnection): Promise<void> {
    const userId = await this.resolvePeer(call.peer);
    if (!userId || this.closed) {
      call.close(); // pair non annoncé par le serveur : refusé
      return;
    }
    const kind: MediaKind =
      (call.metadata as { kind?: string } | undefined)?.kind === 'screen' ? 'screen' : 'camera';
    if (kind === 'camera') {
      this.camera.get(userId)?.close();
      call.answer(this.local);
      this.wire(userId, 'camera', call);
      // Un participant arrive alors que je partage mon écran : je le lui envoie aussi.
      if (this.screenStream) this.sendScreen(userId, call.peer);
    } else {
      call.answer(); // réception seule
      this.wire(userId, 'screen', call, false);
    }
  }

  private sendScreen(userId: string, peerId: string): void {
    if (!this.peer || !this.screenStream) return;
    this.screens.get(userId)?.close();
    const call = this.peer.call(peerId, this.screenStream, { metadata: { kind: 'screen' } });
    this.screens.set(userId, call);
  }

  private wire(userId: string, kind: MediaKind, call: MediaConnection, track = true): void {
    if (track) this.camera.set(userId, call);
    let delivered = false;
    call.on('stream', (stream) => {
      if (delivered) return; // PeerJS peut émettre « stream » une fois par piste
      delivered = true;
      this.events.onRemoteStream(userId, kind, stream);
      if (kind === 'camera') void this.detectRoute(userId, call);
    });
    const closed = () => {
      if (kind === 'camera' && this.camera.get(userId) === call) this.camera.delete(userId);
      this.events.onRemoteClosed(userId, kind);
    };
    call.on('close', closed);
    call.on('error', closed);
  }

  /** Lit les statistiques WebRTC pour savoir si la paire de candidats retenue passe par le relais. */
  private async detectRoute(userId: string, call: MediaConnection): Promise<void> {
    for (let i = 0; i < 20 && !this.closed; i++) {
      const pc = call.peerConnection;
      if (pc) {
        const stats = await pc.getStats();
        let localId: string | undefined;
        stats.forEach(
          (s: { type: string; state?: string; nominated?: boolean; localCandidateId?: string }) => {
            if (s.type === 'candidate-pair' && s.state === 'succeeded' && s.nominated)
              localId = s.localCandidateId;
          },
        );
        const local = localId ? (stats.get(localId) as { candidateType?: string } | undefined) : undefined;
        if (local?.candidateType) {
          this.events.onRoute(userId, local.candidateType === 'relay' ? 'relay' : 'direct');
          return;
        }
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
