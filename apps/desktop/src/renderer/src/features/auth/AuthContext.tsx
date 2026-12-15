import type { IpcError, PublicUser } from '@bureau/shared';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';

type AuthState =
  | { status: 'restoring' }
  | { status: 'anonymous'; notice?: string }
  | { status: 'authenticated'; user: PublicUser };

interface AuthApi {
  state: AuthState;
  login(identifier: string, password: string): Promise<IpcError | null>;
  logout(): Promise<void>;
  /** Met à jour l'utilisateur affiché (après modification du profil). */
  setUser(user: PublicUser): void;
  /** Message à afficher sur l'écran de connexion (ex. après une inscription). */
  setNotice(notice: string): void;
}

const AuthContext = createContext<AuthApi | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'restoring' });

  useEffect(() => {
    let cancelled = false;
    window.bureau.auth.restore().then(
      (r) => {
        if (cancelled) return;
        if (r.ok && r.data) setState({ status: 'authenticated', user: r.data.user });
        else if (r.ok) setState({ status: 'anonymous' });
        else setState({ status: 'anonymous', notice: r.error.message });
      },
      () => !cancelled && setState({ status: 'anonymous' }),
    );
    // Session révoquée ailleurs (autre appareil, réinitialisation du mot de passe…) ou expirée.
    const unsubscribe = window.bureau.events.subscribe((event) => {
      if (event.type === 'auth:expired') setState({ status: 'anonymous', notice: event.payload.message });
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const api = useMemo<AuthApi>(
    () => ({
      state,
      async login(identifier, password) {
        const r = await window.bureau.auth.login(identifier, password);
        if (!r.ok) return r.error;
        setState({ status: 'authenticated', user: r.data.user });
        return null;
      },
      async logout() {
        await window.bureau.auth.logout();
        setState({ status: 'anonymous', notice: 'Vous êtes déconnecté.' });
      },
      setUser(user) {
        setState((s) => (s.status === 'authenticated' ? { status: 'authenticated', user } : s));
      },
      setNotice(notice) {
        setState({ status: 'anonymous', notice });
      },
    }),
    [state],
  );

  return <AuthContext.Provider value={api}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthApi {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth doit être utilisé dans <AuthProvider>');
  return ctx;
}
