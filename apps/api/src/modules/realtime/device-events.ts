import { EventEmitter } from 'node:events';
import { Injectable } from '@nestjs/common';

/**
 * Bus interne : un appareil ne peut plus être contrôlé (contrôle à distance désactivé ou appareil
 * dissocié). Le module Bureau à distance y coupe immédiatement les sessions en cours.
 */
@Injectable()
export class DeviceEvents {
  private readonly emitter = new EventEmitter();

  remoteControlRevoked(deviceId: string): void {
    this.emitter.emit('revoked', deviceId);
  }

  onRemoteControlRevoked(listener: (deviceId: string) => void): () => void {
    this.emitter.on('revoked', listener);
    return () => this.emitter.off('revoked', listener);
  }
}
