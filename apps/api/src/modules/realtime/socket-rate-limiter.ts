/**
 * Limite le nombre d'événements entrants par socket sur une fenêtre glissante simple.
 * Protège la passerelle contre un client qui inonderait le serveur (saisie en cours, accusés).
 */
export class SocketRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly maxEvents: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** `true` si l'événement est accepté. */
  allow(socketId: string): boolean {
    const t = this.now();
    const w = this.windows.get(socketId);
    if (!w || t - w.start >= this.windowMs) {
      this.windows.set(socketId, { start: t, count: 1 });
      return true;
    }
    w.count += 1;
    return w.count <= this.maxEvents;
  }

  forget(socketId: string): void {
    this.windows.delete(socketId);
  }
}
