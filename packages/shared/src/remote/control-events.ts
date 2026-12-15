import { z } from 'zod';

/**
 * Événements de contrôle envoyés par le contrôleur à l'hôte via le DataChannel WebRTC "control".
 *
 * - Les coordonnées sont normalisées dans [0, 1] relativement à l'écran partagé : l'hôte
 *   les convertit en pixels physiques (résolution, DPI, écran sélectionné).
 * - `seq` est strictement croissant : l'hôte rejette les événements rejoués ou désordonnés.
 * - Toute valeur hors schéma est rejetée AVANT d'atteindre la couche Nut.js.
 */
const normalized = z.number().min(0).max(1);
const seq = z.number().int().nonnegative();

export const MouseButton = z.enum(['left', 'right', 'middle']);

/** Touches spéciales explicitement autorisées. */
export const SpecialKey = z.enum([
  'Enter',
  'Escape',
  'Backspace',
  'Tab',
  'Space',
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
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
]);
/** Un seul caractère imprimable (lettre, chiffre, ponctuation, symbole). */
const printableKey = z.string().regex(/^[\p{L}\p{N}\p{P}\p{S}]$/u);
export const KeySchema = z.union([SpecialKey, printableKey]);

export const controlEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('mouse.move'), seq, x: normalized, y: normalized }),
  z.object({ type: z.literal('mouse.down'), seq, button: MouseButton }),
  z.object({ type: z.literal('mouse.up'), seq, button: MouseButton }),
  z.object({
    type: z.literal('mouse.scroll'),
    seq,
    dx: z.number().int().min(-50).max(50),
    dy: z.number().int().min(-50).max(50),
  }),
  z.object({ type: z.literal('key.down'), seq, key: KeySchema }),
  z.object({ type: z.literal('key.up'), seq, key: KeySchema }),
  z.object({ type: z.literal('display.select'), seq, displayIndex: z.number().int().min(0).max(15) }),
]);

export type ControlEvent = z.infer<typeof controlEventSchema>;

/** Taille maximale (caractères) d'un message DataChannel de contrôle accepté par l'hôte. */
export const CONTROL_MESSAGE_MAX_LENGTH = 512;

export type ParseControlResult =
  { ok: true; event: ControlEvent } | { ok: false; reason: 'too_large' | 'invalid_json' | 'invalid_schema' };

/** Analyse défensive d'un message brut reçu sur le DataChannel. */
export function parseControlMessage(raw: string): ParseControlResult {
  if (raw.length > CONTROL_MESSAGE_MAX_LENGTH) return { ok: false, reason: 'too_large' };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  const parsed = controlEventSchema.safeParse(data);
  return parsed.success ? { ok: true, event: parsed.data } : { ok: false, reason: 'invalid_schema' };
}
