import { describe, expect, it } from 'vitest';
import { ControlSession, toPhysical } from '../src/main/remote/control-session';
import { mapKey, NativeInputController } from '../src/main/remote/input-controller';

const SCREEN = { x: 0, y: 0, width: 1920, height: 1080 };
const msg = (o: object) => JSON.stringify(o);

function session(
  perms: Partial<{ allowMouse: boolean; allowKeyboard: boolean; expiresAt: number }> = {},
  now = () => 1000,
) {
  return new ControlSession(
    's1',
    { allowMouse: true, allowKeyboard: true, expiresAt: 10_000, ...perms },
    SCREEN,
    now,
  );
}

describe('toPhysical', () => {
  it('convertit les coordonnées normalisées en pixels physiques de l’écran partagé', () => {
    expect(toPhysical(0, 0, SCREEN)).toEqual({ x: 0, y: 0 });
    expect(toPhysical(1, 1, SCREEN)).toEqual({ x: 1919, y: 1079 });
    expect(toPhysical(0.5, 0.5, SCREEN)).toEqual({ x: 960, y: 540 });
    // Écran secondaire décalé (mise à l'échelle déjà appliquée).
    expect(toPhysical(0, 0, { x: 1920, y: -200, width: 2560, height: 1440 })).toEqual({ x: 1920, y: -200 });
  });
});

describe('ControlSession', () => {
  it('accepte des événements valides et les convertit', () => {
    const s = session();
    expect(s.handle(msg({ type: 'mouse.move', seq: 1, x: 0.25, y: 0.5 }))).toEqual({
      ok: true,
      action: { kind: 'move', x: 480, y: 540 },
    });
    expect(s.handle(msg({ type: 'key.down', seq: 2, key: 'a' }))).toEqual({
      ok: true,
      action: { kind: 'key', key: 'a', down: true },
    });
  });

  it('refuse les rejeux et les séquences désordonnées', () => {
    const s = session();
    s.handle(msg({ type: 'mouse.move', seq: 5, x: 0, y: 0 }));
    expect(s.handle(msg({ type: 'mouse.move', seq: 5, x: 0, y: 0 }))).toEqual({
      ok: false,
      reason: 'replayed',
    });
    expect(s.handle(msg({ type: 'mouse.move', seq: 3, x: 0, y: 0 }))).toEqual({
      ok: false,
      reason: 'replayed',
    });
  });

  it('applique la portée accordée : vue seule, souris sans clavier', () => {
    const viewOnly = session({ allowMouse: false, allowKeyboard: false });
    expect(viewOnly.handle(msg({ type: 'mouse.down', seq: 1, button: 'left' }))).toEqual({
      ok: false,
      reason: 'mouse_not_allowed',
    });
    expect(viewOnly.handle(msg({ type: 'key.down', seq: 2, key: 'Enter' }))).toEqual({
      ok: false,
      reason: 'keyboard_not_allowed',
    });
    const mouseOnly = session({ allowKeyboard: false });
    expect(mouseOnly.handle(msg({ type: 'mouse.down', seq: 1, button: 'left' })).ok).toBe(true);
    expect(mouseOnly.handle(msg({ type: 'key.down', seq: 2, key: 'a' })).ok).toBe(false);
  });

  it('cesse tout à l’expiration de l’autorisation', () => {
    let now = 1000;
    const s = session({ expiresAt: 2000 }, () => now);
    expect(s.handle(msg({ type: 'mouse.move', seq: 1, x: 0, y: 0 })).ok).toBe(true);
    now = 2000;
    expect(s.handle(msg({ type: 'mouse.move', seq: 2, x: 0, y: 0 }))).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('rejette les messages invalides ou malveillants sans rien exécuter', () => {
    const s = session();
    for (const raw of ['{', msg({ type: 'shell.exec', seq: 1, cmd: 'format c:' }), 'x'.repeat(10_000)]) {
      expect(s.handle(raw)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(s.handle(msg({ type: 'display.select', seq: 1, displayIndex: 1 }))).toEqual({
      ok: false,
      reason: 'unsupported',
    });
    expect(s.stats).toEqual({ accepted: 0, rejected: 4 });
  });

  it('limite le débit', () => {
    const s = session();
    let accepted = 0;
    for (let i = 1; i <= 100; i++)
      if (s.handle(msg({ type: 'mouse.down', seq: i, button: 'left' })).ok) accepted++;
    expect(accepted).toBe(60);
  });

  it('relâche toutes les touches et tous les boutons encore enfoncés en fin de session', () => {
    const s = session();
    s.handle(msg({ type: 'key.down', seq: 1, key: 'Control' }));
    s.handle(msg({ type: 'key.down', seq: 2, key: 'Alt' }));
    s.handle(msg({ type: 'key.up', seq: 3, key: 'Alt' }));
    s.handle(msg({ type: 'mouse.down', seq: 4, button: 'left' }));
    expect(s.releaseAll()).toEqual([
      { kind: 'button', button: 'left', down: false },
      { kind: 'key', key: 'Control', down: false },
    ]);
    expect(s.releaseAll()).toEqual([]);
  });
});

describe('Pilote natif (libnut simulé)', () => {
  function fakeLibnut() {
    const calls: unknown[][] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) =>
        void calls.push([name, ...args]);
    return {
      calls,
      lib: {
        moveMouse: record('moveMouse'),
        mouseToggle: record('mouseToggle'),
        scrollMouse: record('scrollMouse'),
        keyToggle: record('keyToggle'),
        typeString: record('typeString'),
      },
    };
  }

  it('traduit les actions en appels libnut', () => {
    const { calls, lib } = fakeLibnut();
    const c = new NativeInputController(lib);
    c.execute({ kind: 'move', x: 10, y: 20 });
    c.execute({ kind: 'button', button: 'right', down: true });
    c.execute({ kind: 'scroll', dx: 0, dy: -3 });
    c.execute({ kind: 'key', key: 'Enter', down: true });
    c.execute({ kind: 'key', key: 'A', down: true });
    c.execute({ kind: 'key', key: 'é', down: true });
    c.execute({ kind: 'key', key: 'é', down: false });
    expect(calls).toEqual([
      ['moveMouse', 10, 20],
      ['mouseToggle', 'down', 'right'],
      ['scrollMouse', 0, -3],
      ['keyToggle', 'enter', 'down'],
      ['keyToggle', 'a', 'down'],
      ['typeString', 'é'],
    ]);
  });

  it('table des touches', () => {
    expect(mapKey('Meta')).toEqual({ type: 'toggle', name: 'command' });
    expect(mapKey('ArrowLeft')).toEqual({ type: 'toggle', name: 'left' });
    expect(mapKey('@')).toEqual({ type: 'toggle', name: '@' });
    expect(mapKey('€')).toEqual({ type: 'text', text: '€' });
    expect(mapKey('CapsLock')).toBeNull();
  });
});
