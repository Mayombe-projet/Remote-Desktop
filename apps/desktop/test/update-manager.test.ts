import { EventEmitter } from 'node:events';
import type { UpdateState } from '@bureau/shared';
import { describe, expect, it, vi } from 'vitest';
import { isAcceptableFeedUrl, UpdateManager, type Updater } from '../src/main/updates/update-manager';

class FakeUpdater extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  feed: string | null = null;
  installed = false;
  next: (u: FakeUpdater) => void = () => undefined;
  setFeedURL(o: { url: string }) {
    this.feed = o.url;
  }
  async checkForUpdates() {
    this.emit('checking-for-update');
    this.next(this);
    return null;
  }
  quitAndInstall() {
    this.installed = true;
  }
}

function setup(opts: { packaged?: boolean; feedUrl?: string } = {}) {
  const fake = new FakeUpdater();
  const states: UpdateState['status'][] = [];
  const manager = new UpdateManager({
    updater: () => fake as unknown as Updater,
    feedUrl: 'feedUrl' in opts ? opts.feedUrl : 'https://updates.example.com/',
    packaged: opts.packaged ?? true,
    emit: (s) => void states.push(s.status),
    firstCheckDelayMs: 1e9,
  });
  manager.start();
  return { fake, manager, states };
}

describe('isAcceptableFeedUrl', () => {
  it('HTTPS, ou HTTP sur la boucle locale uniquement', () => {
    expect(isAcceptableFeedUrl('https://updates.example.com/')).toBe(true);
    expect(isAcceptableFeedUrl('http://127.0.0.1:8099/')).toBe(true);
    expect(isAcceptableFeedUrl('http://updates.example.com/')).toBe(false);
    expect(isAcceptableFeedUrl('file:///C:/x')).toBe(false);
    expect(isAcceptableFeedUrl('pas une url')).toBe(false);
    expect(isAcceptableFeedUrl(undefined)).toBe(false);
  });
});

describe('UpdateManager', () => {
  it('désactivé hors application installée ou sans adresse valide', async () => {
    for (const opts of [{ packaged: false }, { feedUrl: undefined }, { feedUrl: 'http://evil.example/' }]) {
      const { manager, fake } = setup(opts);
      expect(manager.state).toEqual({ status: 'disabled' });
      expect(fake.feed).toBeNull();
      expect(await manager.check()).toEqual({ status: 'disabled' });
    }
  });

  it('à jour', async () => {
    const { manager, fake, states } = setup();
    fake.next = (u) => u.emit('update-not-available');
    expect((await manager.check()).status).toBe('up-to-date');
    expect(states).toEqual(['checking', 'up-to-date']);
    expect(fake.autoDownload && fake.autoInstallOnAppQuit).toBe(true);
  });

  it('téléchargement puis installation à la demande, seulement une fois prête', async () => {
    const { manager, fake, states } = setup();
    expect(manager.install()).toBe(false);
    fake.next = (u) => {
      u.emit('update-available', { version: '0.2.0' });
      u.emit('download-progress', { percent: 42.4 });
    };
    expect(await manager.check()).toEqual({ status: 'downloading', version: '0.2.0', percent: 42 });
    // Pas de seconde vérification pendant le téléchargement.
    const check = vi.spyOn(fake, 'checkForUpdates');
    await manager.check();
    expect(check).not.toHaveBeenCalled();
    fake.emit('update-downloaded', { version: '0.2.0' });
    expect(manager.state).toEqual({ status: 'ready', version: '0.2.0' });
    expect(manager.install()).toBe(true);
    expect(fake.installed).toBe(true);
    expect(states).toEqual(['checking', 'downloading', 'downloading', 'ready']);
  });

  it('erreur réseau ou serveur : état d’erreur générique, nouvelle tentative possible', async () => {
    const { manager, fake } = setup();
    fake.next = () => {
      throw new Error('ECONNREFUSED');
    };
    expect(await manager.check()).toEqual({
      status: 'error',
      message: 'La recherche de mise à jour a échoué.',
    });
    fake.next = (u) => u.emit('update-not-available');
    expect((await manager.check()).status).toBe('up-to-date');
  });
});
