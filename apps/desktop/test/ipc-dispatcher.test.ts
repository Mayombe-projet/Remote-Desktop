import { describe, expect, it, vi } from 'vitest';
import { ipcContract } from '@bureau/shared';
import { createIpcDispatcher, type IpcHandlers, makeSenderCheck } from '../src/main/ipc-dispatcher';

const RENDERER = 'file:///C:/app/out/renderer/index.html';

const unused = (): never => {
  throw new Error('non utilisé dans ce test');
};
/** Tous les canaux, non sollicités ici (couverts par leurs propres tests). */
const authStubs = Object.fromEntries(
  Object.keys(ipcContract)
    .filter((c) => c !== 'app:get-info' && c !== 'theme:set')
    .map((c) => [c, unused]),
) as unknown as Omit<IpcHandlers, 'app:get-info' | 'theme:set'>;

function setup() {
  const handlers: IpcHandlers = {
    'app:get-info': vi.fn(() => ({ version: '0.1.0', platform: 'win32', electron: '45.6.0' })),
    'theme:set': vi.fn(({ mode }) => ({ shouldUseDarkColors: mode === 'dark' })),
    ...authStubs,
  };
  const dispatch = createIpcDispatcher(handlers, makeSenderCheck(undefined, RENDERER));
  return { handlers, dispatch };
}

describe('createIpcDispatcher', () => {
  it('exécute un canal déclaré avec une charge valide', async () => {
    const { dispatch } = setup();
    await expect(dispatch(RENDERER, 'theme:set', { mode: 'dark' })).resolves.toEqual({
      shouldUseDarkColors: true,
    });
  });

  it('rejette un émetteur non fiable sans appeler le handler', async () => {
    const { dispatch, handlers } = setup();
    await expect(dispatch('https://evil.example/', 'app:get-info', undefined)).rejects.toThrow(
      'untrusted_sender',
    );
    expect(handlers['app:get-info']).not.toHaveBeenCalled();
  });

  it('rejette un canal inconnu ou hérité du prototype', async () => {
    const { dispatch } = setup();
    await expect(dispatch(RENDERER, 'fs:read', '/etc/passwd')).rejects.toThrow('unknown_channel');
    await expect(dispatch(RENDERER, '__proto__', {})).rejects.toThrow('unknown_channel');
  });

  it('valide les canaux d’authentification (mot de passe trop court refusé avant le main)', async () => {
    const { dispatch } = setup();
    await expect(
      dispatch(RENDERER, 'auth:reset-password', { token: 'x'.repeat(43), password: 'court' }),
    ).rejects.toThrow('invalid_payload');
  });

  it('rejette une charge utile invalide sans appeler le handler', async () => {
    const { dispatch, handlers } = setup();
    await expect(dispatch(RENDERER, 'theme:set', { mode: 'rainbow' })).rejects.toThrow('invalid_payload');
    expect(handlers['theme:set']).not.toHaveBeenCalled();
  });

  it('rejette une réponse non conforme au contrat', async () => {
    const dispatch = createIpcDispatcher(
      {
        'app:get-info': () => ({ version: 1 }) as never,
        'theme:set': () => ({ shouldUseDarkColors: false }),
        ...authStubs,
      },
      () => true,
    );
    await expect(dispatch(RENDERER, 'app:get-info', undefined)).rejects.toThrow('invalid_response');
  });
});

describe('makeSenderCheck', () => {
  it('en dev, accepte uniquement l’origine du serveur Vite', () => {
    const check = makeSenderCheck('http://localhost:5173', RENDERER);
    expect(check('http://localhost:5173/#/chat')).toBe(true);
    expect(check('http://localhost:5174/')).toBe(false);
    expect(check('not a url')).toBe(false);
  });

  it('en production, accepte uniquement le fichier du renderer', () => {
    const check = makeSenderCheck(undefined, RENDERER);
    expect(check(`${RENDERER}#/settings`)).toBe(true);
    expect(check('file:///C:/autre/index.html')).toBe(false);
  });
});
