/**
 * Registre en mémoire des connexions temps réel : utilisateur → appareil → sockets.
 * Pur (sans E/S) pour être testable. Limite : propre à une instance de l'API ; un déploiement
 * multi-instance devra le déporter (Redis) — voir docs/ARCHITECTURE.md.
 */
export interface PresenceTransition {
  userBecameOnline: boolean;
  userBecameOffline: boolean;
  deviceBecameOnline: boolean;
  deviceBecameOffline: boolean;
}

export class PresenceRegistry {
  private readonly users = new Map<string, Map<string, Set<string>>>();

  add(userId: string, deviceKey: string, socketId: string): PresenceTransition {
    let devices = this.users.get(userId);
    const userBecameOnline = !devices;
    if (!devices) {
      devices = new Map();
      this.users.set(userId, devices);
    }
    let sockets = devices.get(deviceKey);
    const deviceBecameOnline = !sockets;
    if (!sockets) {
      sockets = new Set();
      devices.set(deviceKey, sockets);
    }
    sockets.add(socketId);
    return { userBecameOnline, userBecameOffline: false, deviceBecameOnline, deviceBecameOffline: false };
  }

  remove(userId: string, deviceKey: string, socketId: string): PresenceTransition {
    const none = {
      userBecameOnline: false,
      userBecameOffline: false,
      deviceBecameOnline: false,
      deviceBecameOffline: false,
    };
    const devices = this.users.get(userId);
    const sockets = devices?.get(deviceKey);
    if (!devices || !sockets || !sockets.delete(socketId)) return none;

    let deviceBecameOffline = false;
    if (sockets.size === 0) {
      devices.delete(deviceKey);
      deviceBecameOffline = true;
    }
    let userBecameOffline = false;
    if (devices.size === 0) {
      this.users.delete(userId);
      userBecameOffline = true;
    }
    return { userBecameOnline: false, userBecameOffline, deviceBecameOnline: false, deviceBecameOffline };
  }

  isUserOnline(userId: string): boolean {
    return this.users.has(userId);
  }

  isDeviceOnline(userId: string, deviceKey: string): boolean {
    return this.users.get(userId)?.has(deviceKey) ?? false;
  }
}
