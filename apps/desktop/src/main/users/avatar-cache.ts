import { avatarImageSchema } from '@bureau/shared';
import { z } from 'zod';
import type { ApiGateway } from '../auth/api-gateway';
import type { Result } from '../auth/auth-manager';

/** Nombre de photos gardées en mémoire (environ 30 Kio chacune). */
const MAX_ENTRIES = 300;

/**
 * Photos de profil, mises en cache par identifiant : un identifiant désigne toujours la même image
 * (une nouvelle photo reçoit un nouvel identifiant), le cache n'a donc jamais à être invalidé.
 * Les requêtes simultanées pour la même photo sont regroupées.
 */
export class AvatarCache {
  private readonly images = new Map<string, string | null>();
  private readonly pending = new Map<string, Promise<Result<string | null>>>();

  constructor(private readonly gateway: ApiGateway) {}

  get(userId: string, avatarId: string): Promise<Result<string | null>> {
    if (this.images.has(avatarId)) {
      return Promise.resolve({ ok: true, data: this.images.get(avatarId) ?? null });
    }
    const inFlight = this.pending.get(avatarId);
    if (inFlight) return inFlight;
    const request = this.fetch(userId, avatarId).finally(() => this.pending.delete(avatarId));
    this.pending.set(avatarId, request);
    return request;
  }

  /** Photo que l'on vient d'envoyer : connue sans aller-retour. */
  remember(avatarId: string, dataUrl: string): void {
    this.store(avatarId, dataUrl);
  }

  private async fetch(userId: string, avatarId: string): Promise<Result<string | null>> {
    const r = await this.gateway.request(
      'GET',
      `/users/${userId}/avatar/${avatarId}`,
      z.object({ avatar: avatarImageSchema }),
    );
    if (!r.ok) {
      // Photo remplacée ou supprimée entre-temps : pas d'image plutôt qu'une erreur.
      if (r.error.code === 'NOT_FOUND') return { ok: true, data: null };
      return r;
    }
    const dataUrl = `data:${r.data.avatar.contentType};base64,${r.data.avatar.data}`;
    this.store(avatarId, dataUrl);
    return { ok: true, data: dataUrl };
  }

  private store(avatarId: string, value: string | null): void {
    this.images.delete(avatarId);
    this.images.set(avatarId, value);
    if (this.images.size > MAX_ENTRIES) {
      const oldest = this.images.keys().next().value;
      if (oldest !== undefined) this.images.delete(oldest);
    }
  }
}
