import { createHmac } from 'node:crypto';
import type { IceServer, PeerConfig } from '@bureau/shared';
import { issuePeerId } from '@bureau/shared/node';
import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../../config/env';

/**
 * Configuration de transport WebRTC propre à chaque participant :
 *  - identifiants TURN éphémères (RFC « TURN REST API ») : `username = <expiration>:<userId>`,
 *    `credential = base64(HMAC-SHA1(secret, username))`, vérifiés par coturn (`use-auth-secret`) ;
 *  - identifiant PeerJS signé, accepté par le PeerServer jusqu'à son expiration.
 */
@Injectable()
export class IceService {
  constructor(@Inject(ENV) private readonly env: Env) {}

  iceServers(userId: string, now: Date = new Date()): IceServer[] {
    const servers: IceServer[] = [];
    if (this.env.STUN_SERVER_URL.length > 0) servers.push({ urls: this.env.STUN_SERVER_URL });
    if (this.env.TURN_SERVER_URL.length > 0) {
      const username = `${Math.floor(now.getTime() / 1000) + this.env.TURN_CREDENTIAL_TTL}:${userId}`;
      servers.push({
        urls: this.env.TURN_SERVER_URL,
        username,
        credential: turnCredential(this.env.TURN_STATIC_AUTH_SECRET, username),
      });
    }
    return servers;
  }

  peerConfig(): PeerConfig {
    const url = new URL(this.env.PEER_PUBLIC_URL);
    const secure = url.protocol === 'https:';
    return {
      peerId: issuePeerId(this.env.PEER_SERVER_SECRET, this.env.PEER_ID_TTL_SECONDS),
      host: url.hostname,
      port: url.port ? Number(url.port) : secure ? 443 : 80,
      path: url.pathname || '/',
      secure,
      key: this.env.PEER_SERVER_KEY,
    };
  }
}

export function turnCredential(secret: string, username: string): string {
  return createHmac('sha1', secret).update(username).digest('base64');
}
