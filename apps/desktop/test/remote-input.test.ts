import { parseControlMessage } from '@bureau/shared';
import { describe, expect, it } from 'vitest';
import {
  ControlSequencer,
  normalizePoint,
  toControlButton,
  toControlKey,
  toScrollSteps,
} from '../src/renderer/src/features/remote/remote-input';

describe('normalizePoint', () => {
  const box = { left: 0, top: 0, width: 1000, height: 1000 };

  it('image 16:9 dans un cadre carré : bandes noires en haut et en bas', () => {
    // 1920×1080 → affichée 1000×562,5, décalée de 218,75 px verticalement
    expect(normalizePoint(500, 500, box, 1920, 1080)).toEqual({ x: 0.5, y: 0.5 });
    expect(normalizePoint(0, 218.75, box, 1920, 1080)).toEqual({ x: 0, y: 0 });
    expect(normalizePoint(500, 100, box, 1920, 1080)).toBeNull();
  });

  it('cadre décalé dans la fenêtre', () => {
    expect(normalizePoint(150, 75, { left: 100, top: 50, width: 100, height: 50 }, 200, 100)).toEqual({
      x: 0.5,
      y: 0.5,
    });
  });

  it('vidéo pas encore dimensionnée', () => {
    expect(normalizePoint(1, 1, box, 0, 0)).toBeNull();
  });
});

describe('touches et boutons', () => {
  it('traduit les touches transmises et ignore les autres', () => {
    expect(toControlKey(' ')).toBe('Space');
    expect(toControlKey('a')).toBe('a');
    expect(toControlKey('é')).toBe('é');
    expect(toControlKey('F5')).toBe('F5');
    expect(toControlKey('Dead')).toBeNull();
    expect(toControlKey('AudioVolumeUp')).toBeNull();
  });

  it('boutons et molette', () => {
    expect(toControlButton(2)).toBe('right');
    expect(toControlButton(4)).toBeNull();
    expect(toScrollSteps(120, 0)).toBe(3);
    expect(toScrollSteps(5, 0)).toBe(1);
    expect(toScrollSteps(-10_000, 0)).toBe(-50);
  });
});

describe('ControlSequencer', () => {
  it('produit des messages valides pour l’hôte, à séquence croissante', () => {
    const s = new ControlSequencer();
    const a = parseControlMessage(s.next({ type: 'mouse.move', x: 0.2, y: 0.3 }));
    const b = parseControlMessage(s.next({ type: 'key.down', key: toControlKey(' ') ?? '' }));
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(b.event.seq).toBeGreaterThan(a.event.seq);
  });
});
