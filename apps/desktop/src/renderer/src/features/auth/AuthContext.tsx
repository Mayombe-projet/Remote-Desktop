import type { IpcError, MfaMethod, PublicUser, RendererMfaChallenge } from '@bureau/shared';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';

type AuthState =
  | { status: 'restoring' }
  | { status: 'anonymous'; notice?: string }
  | { status: 'authenticated'; user: PublicUser };

/** Issue d'une tentative de connexion : ouverte, refusée, ou en attente du second facteur. */
export type LoginOutcome =
  { ok: true } | { ok: false; error: IpcError } | { ok: 'mfa'; challenge: RendererMfaChallenge };

interface AuthApi {
  state: AuthState;
  login(identifier: string, password: string): Promise<LoginOutcome>;
  /** Seconde étape de la connexion en cours. */
  verifyMfa(method: MfaMethod, code: string): Promise<IpcError | null>;
  logout(): Promise<void>;
  /** Met à jour l'utilisateur affiché (après modification du profil). */
  setUser(user: PublicUser): void;
  /** Message à afficher sur l'écran de connexion (ex. après une inscription). */
  setNotice(notice: string): void;
  /** Vrai juste après la confirmation de l'e-mail en temps réel (le temps de l'afficher). */
  emailJustVerified: boolean;
  acknowledgeEmailVerified(): void;
}

const AuthContext = createContext<AuthApi | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'restoring' });
  const [emailJustVerified, setEmailJustVerified] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;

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
      // Lien de vérification ouvert (navigateur, autre appareil) : l'interface se met à jour aussitôt.
      else if (event.type === 'user:email-verified') {
        const current = stateRef.current;
        if (current.status !== 'authenticated' || current.user.id !== event.payload.userId) return;
        if (current.user.emailVerified) return;
        setState({ status: 'authenticated', user: { ...current.user, emailVerified: true } });
        setEmailJustVerified(true);
      }
      // Reconnexion : rattrape une confirmation survenue pendant la coupure.
      else if (event.type === 'realtime:status' && event.payload.connected) {
        const current = stateRef.current;
        if (current.status !== 'authenticated' || current.user.emailVerified) return;
        void window.bureau.users.getMe().then((r) => {
          const latest = stateRef.current;
          if (!r.ok || !r.data.emailVerified || latest.status !== 'authenticated') return;
          if (latest.user.emailVerified) return;
          setState({ status: 'authenticated', user: { ...latest.user, emailVerified: true } });
          setEmailJustVerified(true);
        });
      }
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
        if (!r.ok) return { ok: false, error: r.error };
        if ('mfa' in r.data) return { ok: 'mfa', challenge: r.data.mfa };
        setState({ status: 'authenticated', user: r.data.user });
        return { ok: true };
      },
      async verifyMfa(method, code) {
        const r = await window.bureau.auth.verifyMfa(method, code);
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
      emailJustVerified,
      acknowledgeEmailVerified() {
        setEmailJustVerified(false);
      },
    }),
    [state, emailJustVerified],
  );

  return <AuthContext.Provider value={api}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthApi {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth doit être utilisé dans <AuthProvider>');
  return ctx;
}
