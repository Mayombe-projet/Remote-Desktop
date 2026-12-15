import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EncryptedFileStore } from '../src/main/auth/secret-store';
import { callsTo, json, loginBody, setup, tokens, USER } from './helpers';

describe('AuthManager', () => {
  it('connexion : le renderer ne reçoit que l’utilisateur, aucun jeton', async () => {
    const { manager, store, fetchFn, sessionEvents } = setup(() => json(200, loginBody()));
    const r = await manager.login('alice', 'mot de passe');
    expect(r).toEqual({ ok: true, data: { user: USER } });
    expect(JSON.stringify(r)).not.toMatch(/access-|refresh-token/);
    expect(store.value).toBe(tokens(1).refreshToken);
    expect(sessionEvents).toEqual([{ authenticated: true, expired: false }]);
    const body = JSON.parse(String(fetchFn.mock.calls[0]?.[1].body));
    expect(body.device.installationId).toBeDefined();
  });

  it('restauration au démarrage : refresh puis lecture du profil', async () => {
    const { manager, store, sessionEvents } = setup((url) =>
      url.endsWith('/auth/refresh') ? json(200, tokens(2)) : json(200, { user: USER }),
    );
    store.value = tokens(1).refreshToken;
    expect(await manager.restore()).toEqual({ ok: true, data: { user: USER } });
    expect(store.value).toBe(tokens(2).refreshToken);
    expect(sessionEvents).toEqual([{ authenticated: true, expired: false }]);
    expect(await manager.getAccessToken()).toEqual({ ok: true, data: 'access-2' });
  });

  it('restauration sans session mémorisée : aucun appel réseau', async () => {
    const { manager, fetchFn } = setup(() => json(500, {}));
    expect(await manager.restore()).toEqual({ ok: true, data: null });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refresh refusé au démarrage : la session locale est effacée', async () => {
    const { manager, store } = setup(() =>
      json(401, { error: { code: 'UNAUTHENTICATED', message: 'Session invalide' } }),
    );
    store.value = 'refresh-ancien-jeton-xxxxxxxxxxxx';
    expect(await manager.restore()).toEqual({ ok: true, data: null });
    expect(store.value).toBeNull();
  });

  it('serveur injoignable : le jeton est conservé pour réessayer', async () => {
    const { manager, store } = setup(() => {
      throw new TypeError('fetch failed');
    });
    store.value = 'refresh-ancien-jeton-xxxxxxxxxxxx';
    const r = await manager.restore();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NETWORK');
    expect(store.value).toBe('refresh-ancien-jeton-xxxxxxxxxxxx');
  });

  it('renouvelle l’access token proche de l’expiration, une seule fois en parallèle', async () => {
    let n = 1;
    const { manager, fetchFn, advance } = setup((url) => {
      if (url.endsWith('/auth/login')) return json(200, loginBody());
      n += 1;
      return json(200, tokens(n));
    });
    await manager.login('alice', 'pw');
    expect(await manager.getAccessToken()).toEqual({ ok: true, data: 'access-1' });

    advance(880_000); // il reste 20 s < marge de 30 s
    const [a, b] = await Promise.all([manager.getAccessToken(), manager.getAccessToken()]);
    expect(a).toEqual({ ok: true, data: 'access-2' });
    expect(b).toEqual({ ok: true, data: 'access-2' });
    expect(callsTo(fetchFn, '/auth/refresh')).toHaveLength(1);
  });

  it('session révoquée côté serveur : notification « expirée » et effacement', async () => {
    const { manager, store, sessionEvents, advance } = setup((url) =>
      url.endsWith('/auth/login')
        ? json(200, loginBody())
        : json(401, { error: { code: 'UNAUTHENTICATED', message: 'Session invalide' } }),
    );
    await manager.login('alice', 'pw');
    advance(900_000);
    const r = await manager.getAccessToken();
    expect(r.ok).toBe(false);
    expect(store.value).toBeNull();
    expect(manager.isAuthenticated).toBe(false);
    expect(sessionEvents.at(-1)).toEqual({ authenticated: false, expired: true });
  });

  it('logout efface la session locale même si le serveur est injoignable', async () => {
    let online = true;
    const { manager, store, sessionEvents } = setup(() => {
      if (!online) throw new TypeError('offline');
      return json(200, loginBody());
    });
    await manager.login('alice', 'pw');
    online = false;
    expect(await manager.logout()).toEqual({ ok: true, data: null });
    expect(store.value).toBeNull();
    expect(sessionEvents.at(-1)).toEqual({ authenticated: false, expired: false });
    expect((await manager.getAccessToken()).ok).toBe(false);
  });

  it('propage les erreurs de validation de l’API avec le détail des champs', async () => {
    const { manager } = setup(() =>
      json(400, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Données invalides',
          details: [{ path: 'email', message: 'Adresse e-mail invalide' }],
        },
      }),
    );
    const r = await manager.register({
      email: 'x',
      username: 'alice',
      fullName: 'A',
      password: 'p'.repeat(12),
    });
    expect(r).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Données invalides',
        details: [{ path: 'email', message: 'Adresse e-mail invalide' }],
      },
    });
  });

  it('rejette une réponse serveur non conforme au contrat', async () => {
    const { manager } = setup(() => json(200, { accessToken: 42 }));
    const r = await manager.login('alice', 'pw');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('BAD_RESPONSE');
  });
});

describe('EncryptedFileStore', () => {
  const fakeCrypto = (available: boolean) => ({
    isEncryptionAvailable: () => available,
    encryptString: (s: string) => Buffer.from(s.split('').reverse().join(''), 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8').split('').reverse().join(''),
  });

  it('n’écrit jamais le secret en clair', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'bureau-')), 'session.bin');
    const store = new EncryptedFileStore(file, fakeCrypto(true));
    store.save('mon-refresh-token');
    expect(readFileSync(file, 'utf8')).not.toContain('mon-refresh-token');
    expect(store.load()).toBe('mon-refresh-token');
    store.clear();
    expect(store.load()).toBeNull();
  });

  it('ne persiste rien si le chiffrement système est indisponible', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'bureau-')), 'session.bin');
    const store = new EncryptedFileStore(file, fakeCrypto(false));
    store.save('mon-refresh-token');
    expect(store.load()).toBeNull();
  });
});
