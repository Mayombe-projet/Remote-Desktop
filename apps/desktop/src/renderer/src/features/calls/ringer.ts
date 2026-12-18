/**
 * Sonneries synthétisées (Web Audio) : aucun fichier son à livrer, volume modéré.
 *  - « incoming » : deux notes montantes, répétées (appel entrant) ;
 *  - « outgoing » : tonalité de retour d'appel, plus discrète (en attente de réponse).
 */
export type RingKind = 'incoming' | 'outgoing';

const PATTERNS: Record<RingKind, { notes: [number, number][]; period: number; gain: number }> = {
  // [fréquence Hz, début en s]
  incoming: {
    notes: [
      [659, 0],
      [880, 0.18],
      [659, 0.6],
      [880, 0.78],
    ],
    period: 2.4,
    gain: 0.12,
  },
  outgoing: {
    notes: [
      [440, 0],
      [440, 0.45],
    ],
    period: 3,
    gain: 0.05,
  },
};

export class Ringer {
  private ctx: AudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private kind: RingKind | null = null;

  start(kind: RingKind): void {
    if (this.kind === kind) return;
    this.stop();
    this.kind = kind;
    try {
      this.ctx = new AudioContext();
    } catch {
      return;
    }
    const pattern = PATTERNS[kind];
    const play = () => {
      const ctx = this.ctx;
      if (!ctx) return;
      // Contexte audio suspendu (application en arrière-plan, aucun clic récent) : on le relance.
      if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
      const t0 = ctx.currentTime + 0.02;
      for (const [freq, at] of pattern.notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const len = kind === 'incoming' ? 0.16 : 0.4;
        gain.gain.setValueAtTime(0, t0 + at);
        gain.gain.linearRampToValueAtTime(pattern.gain, t0 + at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0 + at);
        osc.stop(t0 + at + len + 0.05);
      }
    };
    play();
    this.timer = setInterval(play, pattern.period * 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.kind = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}

/** Niveau sonore (0 à 1) d'un flux, échantillonné en continu ; renvoie une fonction d'arrêt. */
export function watchLevel(stream: MediaStream, onLevel: (level: number) => void): () => void {
  if (stream.getAudioTracks().length === 0) return () => undefined;
  let ctx: AudioContext;
  try {
    ctx = new AudioContext();
  } catch {
    return () => undefined;
  }
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += ((v - 128) / 128) ** 2;
    onLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));
  }, 150);
  return () => {
    clearInterval(timer);
    source.disconnect();
    void ctx.close().catch(() => undefined);
  };
}

/** Son bref d'une notification (message, fichier…) ; plus marqué pour une demande urgente. */
export function playChime(urgent = false): void {
  let ctx: AudioContext;
  try {
    ctx = new AudioContext();
  } catch {
    return;
  }
  void ctx.resume().catch(() => undefined);
  const notes: [number, number][] = urgent
    ? [
        [784, 0],
        [988, 0.14],
        [784, 0.32],
        [988, 0.46],
      ]
    : [
        [880, 0],
        [1175, 0.12],
      ];
  const t0 = ctx.currentTime + 0.02;
  for (const [freq, at] of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0 + at);
    gain.gain.linearRampToValueAtTime(0.09, t0 + at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.22);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 0.25);
  }
  setTimeout(() => void ctx.close().catch(() => undefined), 1_500);
}
