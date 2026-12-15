import { EventEmitter } from 'node:events';
import { Injectable } from '@nestjs/common';

/**
 * Bus interne de révocation : l'auth publie, la passerelle temps réel déconnecte immédiatement
 * les sockets concernés. Évite une dépendance circulaire auth ⇄ realtime.
 * (Multi-instance : à relayer via Redis pub/sub lors de la montée en charge.)
 */
@Injectable()
export class SessionEvents {
  private readonly emitter = new EventEmitter();

  sessionsRevoked(sessionIds: string[]): void {
    if (sessionIds.length > 0) this.emitter.emit('revoked', sessionIds);
  }

  onSessionsRevoked(listener: (sessionIds: string[]) => void): () => void {
    this.emitter.on('revoked', listener);
    return () => this.emitter.off('revoked', listener);
  }
}
