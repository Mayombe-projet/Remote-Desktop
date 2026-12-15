import type { z } from 'zod';
import type { ApiClient } from './api-client';
import { type AuthManager, type Result, SESSION_EXPIRED } from './auth-manager';

/**
 * Appels API authentifiés depuis le processus principal.
 * Un 401 inattendu (access token révoqué entre-temps, horloge décalée) déclenche un seul renouvellement
 * puis une nouvelle tentative ; si le renouvellement échoue, la session est déclarée expirée.
 */
export class ApiGateway {
  constructor(
    private readonly api: ApiClient,
    private readonly auth: AuthManager,
  ) {}

  async request<S extends z.ZodType>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    schema: S,
    body?: unknown,
  ): Promise<Result<z.output<S>>> {
    const token = await this.auth.getAccessToken();
    if (!token.ok) return token;

    const options = body === undefined ? {} : { body };
    let res = await this.api.request(method, path, schema, { ...options, accessToken: token.data });
    if (!res.ok && res.status === 401) {
      const renewed = await this.auth.forceRefresh();
      if (!renewed.ok) {
        if (renewed.error.code !== 'NETWORK') this.auth.expire();
        return { ok: false, error: renewed.error.code === 'NETWORK' ? renewed.error : SESSION_EXPIRED };
      }
      res = await this.api.request(method, path, schema, { ...options, accessToken: renewed.data });
      if (!res.ok && res.status === 401) {
        this.auth.expire();
        return { ok: false, error: SESSION_EXPIRED };
      }
    }
    return res.ok ? { ok: true, data: res.data } : { ok: false, error: res.error };
  }
}
