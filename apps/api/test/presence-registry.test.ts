import { describe, expect, it } from 'vitest';
import { PresenceRegistry } from '../src/modules/realtime/presence-registry';

describe('PresenceRegistry', () => {
  it('signale la première connexion de l’utilisateur et de chaque appareil', () => {
    const r = new PresenceRegistry();
    expect(r.add('u1', 'd1', 's1')).toMatchObject({ userBecameOnline: true, deviceBecameOnline: true });
    expect(r.add('u1', 'd1', 's2')).toMatchObject({ userBecameOnline: false, deviceBecameOnline: false });
    expect(r.add('u1', 'd2', 's3')).toMatchObject({ userBecameOnline: false, deviceBecameOnline: true });
    expect(r.isDeviceOnline('u1', 'd2')).toBe(true);
  });

  it('ne passe hors ligne qu’à la fermeture du dernier socket', () => {
    const r = new PresenceRegistry();
    r.add('u1', 'd1', 's1');
    r.add('u1', 'd1', 's2');
    r.add('u1', 'd2', 's3');
    expect(r.remove('u1', 'd1', 's1')).toMatchObject({
      deviceBecameOffline: false,
      userBecameOffline: false,
    });
    expect(r.remove('u1', 'd1', 's2')).toMatchObject({ deviceBecameOffline: true, userBecameOffline: false });
    expect(r.isUserOnline('u1')).toBe(true);
    expect(r.remove('u1', 'd2', 's3')).toMatchObject({ deviceBecameOffline: true, userBecameOffline: true });
    expect(r.isUserOnline('u1')).toBe(false);
  });

  it('ignore les suppressions inconnues ou en double', () => {
    const r = new PresenceRegistry();
    r.add('u1', 'd1', 's1');
    expect(r.remove('u1', 'd1', 'inconnu')).toMatchObject({
      userBecameOffline: false,
      deviceBecameOffline: false,
    });
    r.remove('u1', 'd1', 's1');
    expect(r.remove('u1', 'd1', 's1')).toMatchObject({
      userBecameOffline: false,
      deviceBecameOffline: false,
    });
  });
});
