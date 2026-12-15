import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiGateway } from '../src/main/auth/api-gateway';
import { callsTo, json, loginBody, setup, tokens } from './helpers';

const unauthorized = () => json(401, { error: { code: 'UNAUTHENTICATED', message: 'Session invalide' } });
const authHeader = (init: RequestInit) => (init.headers as Record<string, string>)['Authorization'];

describe('ApiGateway', () => {
  it('ajoute l’access token et valide la réponse', async () => {
    const ctx = setup((url, init) => {
      if (url.endsWith('/auth/login')) return json(200, loginBody());
      expect(authHeader(init)).toBe('Bearer access-1');
      return json(200, { value: 42 });
    });
    await ctx.manager.login('alice', 'pw');
    const gw = new ApiGateway(ctx.api, ctx.manager);
    expect(await gw.request('GET', '/x', z.object({ value: z.number() }))).toEqual({
      ok: true,
      data: { value: 42 },
    });
  });

  it('sur un 401, renouvelle le jeton une fois puis réessaie', async () => {
    let first = true;
    const ctx = setup((url, init) => {
      if (url.endsWith('/auth/login')) return json(200, loginBody());
      if (url.endsWith('/auth/refresh')) return json(200, tokens(2));
      if (first) {
        first = false;
        return unauthorized();
      }
      expect(authHeader(init)).toBe('Bearer access-2');
      return json(200, { value: 1 });
    });
    await ctx.manager.login('alice', 'pw');
    const r = await new ApiGateway(ctx.api, ctx.manager).request(
      'GET',
      '/x',
      z.object({ value: z.number() }),
    );
    expect(r).toEqual({ ok: true, data: { value: 1 } });
    expect(callsTo(ctx.fetchFn, '/auth/refresh')).toHaveLength(1);
  });

  it('si le renouvellement échoue, la session est déclarée expirée', async () => {
    const ctx = setup((url) => (url.endsWith('/auth/login') ? json(200, loginBody()) : unauthorized()));
    await ctx.manager.login('alice', 'pw');
    const r = await new ApiGateway(ctx.api, ctx.manager).request('GET', '/x', z.null());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UNAUTHENTICATED');
    expect(ctx.manager.isAuthenticated).toBe(false);
    expect(ctx.sessionEvents.at(-1)).toEqual({ authenticated: false, expired: true });
  });

  it('les erreurs métier (403, 404…) sont transmises sans toucher à la session', async () => {
    const ctx = setup((url) =>
      url.endsWith('/auth/login')
        ? json(200, loginBody())
        : json(403, { error: { code: 'FORBIDDEN', message: 'Non autorisé' } }),
    );
    await ctx.manager.login('alice', 'pw');
    const r = await new ApiGateway(ctx.api, ctx.manager).request('PATCH', '/devices/x', z.null(), { a: 1 });
    expect(r).toEqual({ ok: false, error: { code: 'FORBIDDEN', message: 'Non autorisé' } });
    expect(ctx.manager.isAuthenticated).toBe(true);
  });

  it('sans session, aucun appel n’est émis', async () => {
    const ctx = setup(() => json(200, {}));
    const r = await new ApiGateway(ctx.api, ctx.manager).request('GET', '/x', z.null());
    expect(r.ok).toBe(false);
    expect(ctx.fetchFn).not.toHaveBeenCalled();
  });
});
