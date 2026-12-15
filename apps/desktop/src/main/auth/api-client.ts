import type { IpcError } from '@bureau/shared';
import type { z } from 'zod';

export type ApiResult<T> =
  { ok: true; data: T; status: number } | { ok: false; error: IpcError; status: number };

type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Client HTTP de l'API utilisé par le processus principal. Toute réponse est validée par un
 * schéma zod ; les erreurs sont normalisées au format { code, message, details }.
 */
export class ApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: FetchFn = (input, init) => fetch(input, init),
    private readonly timeoutMs = 15_000,
  ) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('URL d’API invalide');
  }

  async request<S extends z.ZodType>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    schema: S,
    options: { body?: unknown; accessToken?: string } = {},
  ): Promise<ApiResult<z.output<S>>> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return {
        ok: false,
        status: 0,
        error: { code: 'NETWORK', message: 'Serveur injoignable. Vérifiez votre connexion.' },
      };
    }

    const payload: unknown = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) return { ok: false, status: res.status, error: toIpcError(payload, res.status) };

    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      return {
        ok: false,
        status: res.status,
        error: { code: 'BAD_RESPONSE', message: 'Réponse inattendue du serveur.' },
      };
    }
    return { ok: true, status: res.status, data: parsed.data };
  }
}

function toIpcError(payload: unknown, status: number): IpcError {
  if (payload && typeof payload === 'object' && 'error' in payload) {
    const e = (payload as { error: Record<string, unknown> }).error;
    const details = Array.isArray(e['details'])
      ? e['details'].filter(
          (d): d is { path: string; message: string } =>
            typeof d === 'object' &&
            d !== null &&
            typeof (d as { path?: unknown }).path === 'string' &&
            typeof (d as { message?: unknown }).message === 'string',
        )
      : undefined;
    return {
      code: typeof e['code'] === 'string' ? e['code'] : `HTTP_${status}`,
      message: typeof e['message'] === 'string' ? e['message'] : 'Erreur inattendue.',
      ...(details && details.length > 0 ? { details } : {}),
    };
  }
  return { code: `HTTP_${status}`, message: 'Erreur inattendue du serveur.' };
}
