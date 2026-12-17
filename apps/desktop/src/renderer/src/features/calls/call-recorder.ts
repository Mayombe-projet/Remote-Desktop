/**
 * Enregistrement local d'un appel : les vidéos (caméras, partages d'écran) sont assemblées en
 * mosaïque sur un canevas, les voix mixées, et le tout encodé en WebM par MediaRecorder. Les
 * morceaux partent au fil de l'eau vers le processus principal, qui les écrit dans le fichier :
 * rien ne s'accumule en mémoire, même pour un long appel.
 */

export interface RecordingSources {
  /** Flux à montrer, dans l'ordre (partages d'écran d'abord), avec le nom affiché. */
  videos: { stream: MediaStream; label: string }[];
  /** Flux dont on enregistre le son (mon micro et celui des autres). */
  audios: MediaStream[];
}

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 15;
const CHUNK_MS = 2_000;

export class CallRecorder {
  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly audio = new AudioContext();
  private readonly mix = this.audio.createMediaStreamDestination();
  private readonly audioNodes = new Map<string, MediaStreamAudioSourceNode>();
  private readonly videoEls = new Map<string, HTMLVideoElement>();
  private readonly recorder: MediaRecorder;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending: Promise<unknown> = Promise.resolve();
  private failed: string | null = null;

  constructor(
    private readonly sources: () => RecordingSources,
    private readonly sink: (chunk: Uint8Array) => Promise<string | null>,
  ) {
    this.canvas.width = WIDTH;
    this.canvas.height = HEIGHT;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Canevas indisponible');
    this.ctx = ctx;
    const stream = new MediaStream([
      ...this.canvas.captureStream(FPS).getVideoTracks(),
      ...this.mix.stream.getAudioTracks(),
    ]);
    const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm'].find((t) =>
      MediaRecorder.isTypeSupported(t),
    );
    this.recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: 1_000_000,
      audioBitsPerSecond: 96_000,
    });
    this.recorder.ondataavailable = (e) => {
      if (e.data.size === 0) return;
      // Écriture dans l'ordre : chaque morceau attend le précédent.
      this.pending = this.pending.then(async () => {
        const error = await this.sink(new Uint8Array(await e.data.arrayBuffer()));
        if (error) this.failed = error;
      });
    };
  }

  start(): void {
    this.sync();
    this.draw();
    // Minuterie plutôt que requestAnimationFrame : l'enregistrement continue fenêtre réduite.
    this.timer = setInterval(() => {
      this.sync();
      this.draw();
    }, 1000 / FPS);
    this.recorder.start(CHUNK_MS);
  }

  /** Arrête et attend l'écriture du dernier morceau. Renvoie une erreur d'écriture éventuelle. */
  async stop(): Promise<string | null> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        this.recorder.addEventListener('stop', () => resolve(), { once: true });
        this.recorder.stop();
      });
    }
    await this.pending;
    for (const node of this.audioNodes.values()) node.disconnect();
    for (const el of this.videoEls.values()) el.srcObject = null;
    await this.audio.close().catch(() => undefined);
    return this.failed;
  }

  /** Les participants arrivent et partent : on suit les flux du moment. */
  private sync(): void {
    const { videos, audios } = this.sources();
    const audioIds = new Set<string>();
    for (const stream of audios) {
      for (const track of stream.getAudioTracks()) {
        audioIds.add(track.id);
        if (this.audioNodes.has(track.id)) continue;
        const node = this.audio.createMediaStreamSource(new MediaStream([track]));
        node.connect(this.mix);
        this.audioNodes.set(track.id, node);
      }
    }
    for (const [id, node] of this.audioNodes) {
      if (audioIds.has(id)) continue;
      node.disconnect();
      this.audioNodes.delete(id);
    }
    const videoIds = new Set(videos.map((v) => v.stream.id));
    for (const { stream } of videos) {
      if (this.videoEls.has(stream.id)) continue;
      const el = document.createElement('video');
      el.muted = true;
      el.playsInline = true;
      el.srcObject = stream;
      void el.play().catch(() => undefined);
      this.videoEls.set(stream.id, el);
    }
    for (const [id, el] of this.videoEls) {
      if (videoIds.has(id)) continue;
      el.srcObject = null;
      this.videoEls.delete(id);
    }
  }

  /** Mosaïque : une grille aussi carrée que possible, chaque vidéo entière (sans recadrage). */
  private draw(): void {
    const { videos } = this.sources();
    const ctx = this.ctx;
    ctx.fillStyle = '#0f1a14';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    const n = Math.max(videos.length, 1);
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const cw = WIDTH / cols;
    const ch = HEIGHT / rows;
    videos.forEach(({ stream, label }, i) => {
      const x = (i % cols) * cw;
      const y = Math.floor(i / cols) * ch;
      const el = this.videoEls.get(stream.id);
      const live =
        el && el.videoWidth > 0 && stream.getVideoTracks().some((t) => t.enabled && t.readyState === 'live');
      if (live) {
        const scale = Math.min(cw / el.videoWidth, ch / el.videoHeight);
        const w = el.videoWidth * scale;
        const h = el.videoHeight * scale;
        ctx.drawImage(el, x + (cw - w) / 2, y + (ch - h) / 2, w, h);
      } else {
        ctx.fillStyle = '#1b2b22';
        ctx.fillRect(x + 4, y + 4, cw - 8, ch - 8);
        ctx.fillStyle = '#eef3e6';
        ctx.font = '600 28px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x + cw / 2, y + ch / 2);
      }
      ctx.fillStyle = 'rgb(0 0 0 / 55%)';
      ctx.font = '500 16px "Segoe UI", system-ui, sans-serif';
      const tw = ctx.measureText(label).width;
      ctx.fillRect(x + 10, y + ch - 36, tw + 16, 26);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + 18, y + ch - 23);
    });
  }
}
