import { describe, expect, it } from 'vitest';
import {
  isMediaPermissionAllowed,
  SCREEN_CHOICE_TTL_MS,
  ScreenChoice,
} from '../src/main/media/media-permissions';

const APP = 'file:///C:/app/out/renderer/index.html';
const trusted = (url: string) => url === APP;

describe('isMediaPermissionAllowed', () => {
  it('accorde caméra et micro à la fenêtre de l’application', () => {
    expect(isMediaPermissionAllowed('media', APP, trusted, ['audio', 'video'])).toBe(true);
    expect(isMediaPermissionAllowed('media', APP, trusted, ['audio'])).toBe(true);
  });

  it('refuse toute autre origine, et toute autre permission', () => {
    expect(isMediaPermissionAllowed('media', 'https://evil.example/', trusted, ['video'])).toBe(false);
    for (const p of ['geolocation', 'notifications', 'clipboard-read', 'midi', 'openExternal']) {
      expect(isMediaPermissionAllowed(p, APP, trusted)).toBe(false);
    }
  });

  it("n'autorise la capture d'écran que si une source vient d'être choisie dans l'application", () => {
    expect(isMediaPermissionAllowed('display-capture', APP, trusted)).toBe(false);
    expect(isMediaPermissionAllowed('display-capture', APP, trusted, [], true)).toBe(true);
    expect(isMediaPermissionAllowed('display-capture', 'https://evil.example/', trusted, [], true)).toBe(
      false,
    );
  });

  it('refuse un type de média inconnu', () => {
    expect(isMediaPermissionAllowed('media', APP, trusted, ['audio', 'unknown'])).toBe(false);
  });
});

describe('ScreenChoice', () => {
  it('signale un choix en attente sans le consommer, puis plus après usage ou expiration', () => {
    let now = 0;
    const c = new ScreenChoice(() => now);
    expect(c.pending).toBe(false);
    c.select('screen:0:0');
    expect(c.pending).toBe(true);
    expect(c.pending).toBe(true);
    expect(c.consume()).toBe('screen:0:0');
    expect(c.pending).toBe(false);
    c.select('screen:0:0');
    now = 16_000;
    expect(c.pending).toBe(false);
  });

  it('le choix de l’utilisateur ne sert qu’une fois', () => {
    const c = new ScreenChoice();
    c.select('screen:0:0');
    expect(c.consume()).toBe('screen:0:0');
    expect(c.consume()).toBeNull();
  });

  it('sans choix récent, aucune capture n’est fournie', () => {
    let now = 0;
    const c = new ScreenChoice(() => now);
    expect(c.consume()).toBeNull();
    c.select('window:42:0');
    now = SCREEN_CHOICE_TTL_MS + 1;
    expect(c.consume()).toBeNull();
  });
});
