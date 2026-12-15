import {
  type AuthTokens,
  authTokensSchema,
  type DeviceInfo,
  type IpcError,
  type IpcResponse,
  loginResponseSchema,
  loginStepResponseSchema,
  type LoginResponse,
  type MfaMethod,
  type PublicUser,
  publicUserSchema,
  type RegisterInput,
  type RendererSession,
} from '@bureau/shared';
import { z } from 'zod';
import type { ApiClient, ApiResult } from './api-client';
import type { SecretStore } from './secret-store';

export type Result<T> = { ok: true; data: T } | { ok: false; error: IpcError };

/** Marge avant expiration à partir de laquelle l'access token est renouvelé. */
const REFRESH_MARGIN_MS = 30_000;
export const SESSION_EXPIRED: IpcError = {
  code: 'UNAUTHENTICATED',
  message: 'Votre session a expiré ou a été fermée. Reconnectez-vous.',
};

const fail = <T>(r: Extract<ApiResult<T>, { ok: false }>): Result<never> => ({ ok: false, error: r.error });

export type SessionListener = (event: { authenticated: boolean; expired: boolean }) => void;

interface State {
  user: PublicUser;
  accessToken: string;
  accessTokenExpiresAt: number;
}

/**
 * Gestion de la session dans le processus principal :
 *  - les jetons ne quittent jamais le main ; le renderer ne reçoit que l'utilisateur ;
 *  - le refresh token n'est stocké que chiffré (SecretStore) ;
 *  - les renouvellements sont sérialisés (un seul refresh en vol : la rotation côté serveur
 *    considérerait deux refresh concurrents comme une réutilisation).
 */
export class AuthManager {
  private state: State | null = null;
  /** Connexion en attente du second facteur (mot de passe déjà vérifié). */
  private pendingChallenge: string | null = null;
  private refreshInFlight: Promise<Result<State>> | null = null;
  private readonly listeners = new Set<SessionListener>();

  constructor(
    private readonly api: ApiClient,
    private readonly store: SecretStore,
    private readonly device: () => DeviceInfo,
    private readonly now: () => number = Date.now,
  ) {}

  onSessionChange(listener: SessionListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get isAuthenticated(): boolean {
    return this.state !== null;
  }

  get currentUserId(): string | null {
    return this.state?.user.id ?? null;
  }

  async register(input: RegisterInput): Promise<IpcResponse<'auth:register'>> {
    const r = await this.api.request('POST', '/auth/register', z.object({ user: publicUserSchema }), {
      body: input,
    });
    return r.ok ? { ok: true, data: r.data } : fail(r);
  }

  async login(identifier: string, password: string): Promise<IpcResponse<'auth:login'>> {
    this.pendingChallenge = null;
    const r = await this.api.request('POST', '/auth/login', loginStepResponseSchema, {
      body: { identifier, password, device: this.device() },
    });
    if (!r.ok) return fail(r);
    if ('mfaRequired' in r.data) {
      const { challengeId, ...mfa } = r.data.challenge;
      this.pendingChallenge = challengeId;
      return { ok: true, data: { mfa } };
    }
    return { ok: true, data: this.completeLogin(r.data) };
  }

  /** Seconde étape : code de l'application, code reçu par e-mail ou code de secours. */
  async verifyMfa(method: MfaMethod, code: string): Promise<IpcResponse<'auth:mfa-verify'>> {
    const challengeId = this.pendingChallenge;
    if (!challengeId)
      return {
        ok: false,
        error: { code: 'MFA_EXPIRED', message: 'Vérification expirée. Reconnectez-vous.' },
      };
    const r = await this.api.request('POST', '/auth/login/mfa', loginResponseSchema, {
      body: { challengeId, method, code },
    });
    if (!r.ok) {
      // Défi épuisé ou expiré côté serveur : retour à l'écran de connexion.
      if (r.error.message.startsWith('Vérification expirée')) this.pendingChallenge = null;
      return fail(r);
    }
    this.pendingChallenge = null;
    return { ok: true, data: this.completeLogin(r.data) };
  }

  async sendMfaEmail(): Promise<IpcResponse<'auth:mfa-send-email'>> {
    const challengeId = this.pendingChallenge;
    if (!challengeId)
      return {
        ok: false,
        error: { code: 'MFA_EXPIRED', message: 'Vérification expirée. Reconnectez-vous.' },
      };
    const r = await this.api.request('POST', '/auth/login/mfa/email', z.null(), { body: { challengeId } });
    return r.ok ? { ok: true, data: null } : fail(r);
  }

  private completeLogin(data: LoginResponse): RendererSession {
    this.applyTokens(data, data.user);
    this.emit({ authenticated: true, expired: false });
    return { user: data.user };
  }

  /** Au démarrage : reprend la session mémorisée, s'il y en a une. */
  async restore(): Promise<IpcResponse<'auth:restore'>> {
    if (!this.store.load()) return { ok: true, data: null };
    const refreshed = await this.refresh();
    if (refreshed.ok) {
      this.emit({ authenticated: true, expired: false });
      return { ok: true, data: { user: refreshed.data.user } };
    }
    // Serveur injoignable : on garde le jeton pour réessayer plus tard.
    return refreshed.error.code === 'NETWORK' ? refreshed : { ok: true, data: null };
  }

  /** Access token valide (renouvelé si nécessaire). Réservé au processus principal. */
  async getAccessToken(): Promise<Result<string>> {
    if (this.state && this.state.accessTokenExpiresAt - this.now() > REFRESH_MARGIN_MS) {
      return { ok: true, data: this.state.accessToken };
    }
    const r = await this.refresh();
    return r.ok ? { ok: true, data: r.data.accessToken } : r;
  }

  /** Force un renouvellement (après un 401 inattendu). */
  async forceRefresh(): Promise<Result<string>> {
    const r = await this.refresh();
    return r.ok ? { ok: true, data: r.data.accessToken } : r;
  }

  /** Session refusée par le serveur : effacement local et notification. */
  expire(): void {
    if (!this.state && !this.store.load()) return;
    this.clear();
    this.emit({ authenticated: false, expired: true });
  }

  /** Met à jour l'utilisateur en cache (après une modification du profil). */
  updateUser(user: PublicUser): void {
    if (this.state) this.state = { ...this.state, user };
  }

  /** Adresse e-mail confirmée (événement temps réel) : le cache suit, pour la restauration de session. */
  markEmailVerified(userId: string): void {
    if (this.state?.user.id === userId) this.updateUser({ ...this.state.user, emailVerified: true });
  }

  async logout(): Promise<IpcResponse<'auth:logout'>> {
    const token = this.state?.accessToken;
    this.clear();
    this.emit({ authenticated: false, expired: false });
    // Révocation côté serveur au mieux : la session locale est effacée quoi qu'il arrive.
    if (token) await this.api.request('POST', '/auth/logout', z.null(), { accessToken: token });
    return { ok: true, data: null };
  }

  async forgotPassword(email: string): Promise<IpcResponse<'auth:forgot-password'>> {
    const r = await this.api.request('POST', '/auth/forgot-password', z.object({ message: z.string() }), {
      body: { email },
    });
    return r.ok ? { ok: true, data: r.data } : fail(r);
  }

  async resetPassword(token: string, password: string): Promise<IpcResponse<'auth:reset-password'>> {
    const r = await this.api.request('POST', '/auth/reset-password', z.null(), { body: { token, password } });
    return r.ok ? { ok: true, data: null } : fail(r);
  }

  private refresh(): Promise<Result<State>> {
    this.refreshInFlight ??= this.doRefresh().finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  private async doRefresh(): Promise<Result<State>> {
    const refreshToken = this.store.load();
    if (!refreshToken) return { ok: false, error: SESSION_EXPIRED };

    const r = await this.api.request('POST', '/auth/refresh', authTokensSchema, { body: { refreshToken } });
    if (!r.ok) {
      if (r.error.code === 'NETWORK') return { ok: false, error: r.error };
      const wasAuthenticated = this.state !== null;
      this.clear();
      if (wasAuthenticated) this.emit({ authenticated: false, expired: true });
      return { ok: false, error: SESSION_EXPIRED };
    }
    // Le profil n'est pas inclus dans la réponse de refresh : on le relit avec le nouveau jeton.
    let user = this.state?.user;
    if (!user) {
      const me = await this.api.request('GET', '/users/me', z.object({ user: publicUserSchema }), {
        accessToken: r.data.accessToken,
      });
      if (!me.ok) {
        // Le refresh a réussi : on conserve le nouveau jeton pour ne pas perdre la session.
        this.store.save(r.data.refreshToken);
        return fail(me);
      }
      user = me.data.user;
    }
    return { ok: true, data: this.applyTokens(r.data, user) };
  }

  private applyTokens(tokens: AuthTokens, user: PublicUser): State {
    this.store.save(tokens.refreshToken);
    this.state = {
      user,
      accessToken: tokens.accessToken,
      accessTokenExpiresAt: this.now() + tokens.accessTokenExpiresIn * 1000,
    };
    return this.state;
  }

  private clear(): void {
    this.state = null;
    this.store.clear();
  }

  private emit(event: { authenticated: boolean; expired: boolean }): void {
    for (const l of this.listeners) l(event);
  }
}

export type { RendererSession };
