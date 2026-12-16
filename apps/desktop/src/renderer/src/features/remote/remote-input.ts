import type { ControlEvent } from '@bureau/shared';

/** Événement de contrôle avant numérotation (le numéro de séquence est ajouté à l'envoi). */
export type ControlInput = ControlEvent extends infer E
  ? E extends ControlEvent
    ? Omit<E, 'seq'>
    : never
  : never;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Convertit un point de la fenêtre en coordonnées normalisées [0, 1] de l'écran distant, en tenant
 * compte de l'image réellement affichée (`object-fit: contain` : bandes noires éventuelles).
 * Renvoie null si le point tombe hors de l'image.
 */
export function normalizePoint(
  clientX: number,
  clientY: number,
  element: Box,
  videoWidth: number,
  videoHeight: number,
): { x: number; y: number } | null {
  if (videoWidth <= 0 || videoHeight <= 0 || element.width <= 0 || element.height <= 0) return null;
  const scale = Math.min(element.width / videoWidth, element.height / videoHeight);
  const shownW = videoWidth * scale;
  const shownH = videoHeight * scale;
  const left = element.left + (element.width - shownW) / 2;
  const top = element.top + (element.height - shownH) / 2;
  const x = (clientX - left) / shownW;
  const y = (clientY - top) / shownH;
  // Tolérance d'un demi-pixel affiché sur les bords (arrondis flottants), puis bornage à [0, 1].
  const eps = 0.5 / Math.max(shownW, shownH);
  if (x < -eps || x > 1 + eps || y < -eps || y > 1 + eps) return null;
  const clamp = (v: number) => Math.min(1, Math.max(0, Math.round(v * 1e6) / 1e6));
  return { x: clamp(x), y: clamp(y) };
}

const SPECIAL = new Set([
  'Enter',
  'Escape',
  'Backspace',
  'Tab',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
]);

/** Traduit `KeyboardEvent.key` en touche du protocole ; null pour une touche non transmise. */
export function toControlKey(key: string): string | null {
  if (key === ' ') return 'Space';
  if (SPECIAL.has(key)) return key;
  if ([...key].length === 1 && /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(key)) return key;
  return null;
}

/** Bouton de souris DOM → bouton du protocole. */
export function toControlButton(button: number): 'left' | 'middle' | 'right' | null {
  return button === 0 ? 'left' : button === 1 ? 'middle' : button === 2 ? 'right' : null;
}

/** Molette DOM (pixels ou lignes) → crans bornés du protocole. */
export function toScrollSteps(delta: number, deltaMode: number): number {
  const lines = deltaMode === 0 ? delta / 40 : deltaMode === 1 ? delta : delta * 10;
  const steps = Math.round(lines);
  return Math.max(-50, Math.min(50, steps === 0 && delta !== 0 ? Math.sign(delta) : steps));
}

/** Numérotation strictement croissante des événements envoyés à l'hôte. */
export class ControlSequencer {
  private seq = 0;
  next(event: ControlInput): string {
    this.seq += 1;
    return JSON.stringify({ ...event, seq: this.seq });
  }
}

/** Libellés des fins de session. */
export function endReasonLabel(reason: string | null): string {
  switch (reason) {
    case 'host_stopped':
      return 'Le propriétaire a arrêté la session.';
    case 'controller_stopped':
      return 'Le contrôleur a mis fin à la session.';
    case 'expired':
      return 'La durée autorisée est écoulée.';
    case 'request_expired':
      return 'La demande n’a pas reçu de réponse à temps.';
    case 'device_offline':
      return 'L’ordinateur s’est déconnecté.';
    case 'revoked':
      return 'Le contrôle à distance a été désactivé sur cet appareil.';
    case 'trust_revoked':
      return 'Le propriétaire vous a retiré de ses personnes de confiance.';
    default:
      return 'La session est terminée.';
  }
}
