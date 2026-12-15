import { vi } from 'vitest';
import { ApiClient } from '../src/main/auth/api-client';
import { AuthManager } from '../src/main/auth/auth-manager';
import type { SecretStore } from '../src/main/auth/secret-store';

export const USER = {
  id: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  email: 'alice@example.com',
  username: 'alice',
  fullName: 'Alice',
  avatarId: null,
  emailVerified: false,
  createdAt: '2026-12-02T00:00:00.000Z',
};
export const SESSION_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';
export const DEVICE_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d';

export class MemoryStore implements SecretStore {
  value: string | null = null;
  load = () => this.value;
  save = (v: string) => {
    this.value = v;
  };
  clear = () => {
    this.value = null;
  };
}

export const json = (status: number, body: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export const tokens = (n: number) => ({
  accessToken: `access-${n}`,
  accessTokenExpiresIn: 900,
  refreshToken: `refresh-token-number-${n}-xxxxxxxx`,
  sessionId: SESSION_ID,
});

export const loginBody = (n = 1) => ({ ...tokens(n), user: USER, deviceId: DEVICE_ID });

export function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => handler(url, init));
  const store = new MemoryStore();
  let now = 1_000_000;
  const api = new ApiClient('http://api.test/api/v1', fetchFn);
  const manager = new AuthManager(
    api,
    store,
    () => ({
      installationId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5e',
      name: 'PC',
      platform: 'win32',
      osVersion: '10',
      appVersion: '0.1.0',
    }),
    () => now,
  );
  const sessionEvents: { authenticated: boolean; expired: boolean }[] = [];
  manager.onSessionChange((e) => sessionEvents.push(e));
  return { api, manager, store, fetchFn, sessionEvents, advance: (ms: number) => (now += ms) };
}

/** Appels effectués vers une route donnée (suffixe d'URL). */
export const callsTo = (fetchFn: ReturnType<typeof setup>['fetchFn'], suffix: string) =>
  fetchFn.mock.calls.filter(([url]) => String(url).endsWith(suffix));
