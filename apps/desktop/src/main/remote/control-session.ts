import { type ControlEvent, parseControlMessage } from '@bureau/shared';

/** Rectangle de l'écran partagé, en pixels physiques (ceux qu'attend le pilote d'entrées). */
export interface PhysicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HostPermissions {
  allowMouse: boolean;
  allowKeyboard: boolean;
  /** Fin de l'autorisation (ms depuis l'epoch). */
  expiresAt: number;
}

/** Action concrète à exécuter par le pilote d'entrées (coordonnées déjà converties). */
export type InputAction =
  | { kind: 'move'; x: number; y: number }
  | { kind: 'button'; button: 'left' | 'right' | 'middle'; down: boolean }
  | { kind: 'scroll'; dx: number; dy: number }
  | { kind: 'key'; key: string; down: boolean };

export type Rejection =
  | 'invalid'
  | 'expired'
  | 'replayed'
  | 'mouse_not_allowed'
  | 'keyboard_not_allowed'
  | 'rate_limited'
  | 'unsupported';

export type Verdict = { ok: true; action: InputAction } | { ok: false; reason: Rejection };

/** Débits maximaux par seconde : au-delà, les événements sont ignorés (protection contre l'inondation). */
const MAX_MOVES_PER_SECOND = 240;
const MAX_OTHERS_PER_SECOND = 60;

/** Convertit des coordonnées normalisées [0, 1] en pixels physiques de l'écran partagé. */
export function toPhysical(nx: number, ny: number, screen: PhysicalRect): { x: number; y: number } {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return {
    x: Math.round(screen.x + clamp(nx) * (screen.width - 1)),
    y: Math.round(screen.y + clamp(ny) * (screen.height - 1)),
  };
}

/**
 * Garde-fou côté ordinateur contrôlé : chaque message reçu du contrôleur est validé AVANT toute
 * exécution (schéma, autorisation en cours de validité, permission souris/clavier, séquence
 * strictement croissante, débit). Les touches et boutons enfoncés sont suivis pour être relâchés à la
 * fin de la session.
 */
export class ControlSession {
  private lastSeq = -1;
  private readonly pressedKeys = new Set<string>();
  private readonly pressedButtons = new Set<'left' | 'right' | 'middle'>();
  private window = { start: 0, moves: 0, others: 0 };
  readonly stats = { accepted: 0, rejected: 0 };

  constructor(
    readonly sessionId: string,
    private readonly permissions: HostPermissions,
    private readonly screen: PhysicalRect,
    private readonly now: () => number = Date.now,
  ) {}

  handle(raw: string): Verdict {
    const verdict = this.evaluate(raw);
    if (verdict.ok) this.stats.accepted += 1;
    else this.stats.rejected += 1;
    return verdict;
  }

  /** Actions de relâchement de tout ce qui est encore enfoncé (fin de session, coupure). */
  releaseAll(): InputAction[] {
    const actions: InputAction[] = [
      ...[...this.pressedButtons].map((button) => ({ kind: 'button' as const, button, down: false })),
      ...[...this.pressedKeys].map((key) => ({ kind: 'key' as const, key, down: false })),
    ];
    this.pressedButtons.clear();
    this.pressedKeys.clear();
    return actions;
  }

  isExpired(): boolean {
    return this.now() >= this.permissions.expiresAt;
  }

  private evaluate(raw: string): Verdict {
    if (this.isExpired()) return { ok: false, reason: 'expired' };
    const parsed = parseControlMessage(raw);
    if (!parsed.ok) return { ok: false, reason: 'invalid' };
    const event = parsed.event;
    if (event.seq <= this.lastSeq) return { ok: false, reason: 'replayed' };

    const isMouse = event.type.startsWith('mouse.');
    const isKey = event.type.startsWith('key.');
    if (isMouse && !this.permissions.allowMouse) return { ok: false, reason: 'mouse_not_allowed' };
    if (isKey && !this.permissions.allowKeyboard) return { ok: false, reason: 'keyboard_not_allowed' };
    if (!this.withinRate(event.type === 'mouse.move')) return { ok: false, reason: 'rate_limited' };

    const action = this.toAction(event);
    if (!action) return { ok: false, reason: 'unsupported' };
    this.lastSeq = event.seq;
    return { ok: true, action };
  }

  private toAction(event: ControlEvent): InputAction | null {
    switch (event.type) {
      case 'mouse.move':
        return { kind: 'move', ...toPhysical(event.x, event.y, this.screen) };
      case 'mouse.down':
        this.pressedButtons.add(event.button);
        return { kind: 'button', button: event.button, down: true };
      case 'mouse.up':
        this.pressedButtons.delete(event.button);
        return { kind: 'button', button: event.button, down: false };
      case 'mouse.scroll':
        return { kind: 'scroll', dx: event.dx, dy: event.dy };
      case 'key.down':
        this.pressedKeys.add(event.key);
        return { kind: 'key', key: event.key, down: true };
      case 'key.up':
        this.pressedKeys.delete(event.key);
        return { kind: 'key', key: event.key, down: false };
      default:
        // display.select : un seul écran partagé dans cette version.
        return null;
    }
  }

  private withinRate(isMove: boolean): boolean {
    const t = this.now();
    if (t - this.window.start >= 1000) this.window = { start: t, moves: 0, others: 0 };
    if (isMove) return ++this.window.moves <= MAX_MOVES_PER_SECOND;
    return ++this.window.others <= MAX_OTHERS_PER_SECOND;
  }
}
