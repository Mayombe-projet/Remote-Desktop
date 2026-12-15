import type { UpdateState } from '@bureau/shared';

/** Sous-ensemble d'`electron-updater` utilisé (injectable pour les tests). */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  setFeedURL(options: { provider: 'generic'; url: string }): void;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'checking-for-update' | 'update-not-available', listener: () => void): unknown;
  on(event: 'update-available' | 'update-downloaded', listener: (info: { version: string }) => void): unknown;
  on(event: 'download-progress', listener: (p: { percent: number }) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export interface UpdateManagerDeps {
  /** Chargé seulement si les mises à jour sont actives (application installée et adresse valide). */
  updater(): Updater;
  /** Adresse du serveur de mises à jour (fichiers produits par electron-builder). */
  feedUrl: string | undefined;
  packaged: boolean;
  emit(state: UpdateState): void;
  log?(message: string): void;
  /** Première vérification après le démarrage, puis à intervalle régulier. */
  firstCheckDelayMs?: number;
  intervalMs?: number;
}

/**
 * Adresse acceptée : HTTPS uniquement, sauf boucle locale (essais de publication sur le poste de
 * développement). Le manifeste et l'installateur sont en plus vérifiés par empreinte SHA-512 par
 * electron-updater, et par signature Authenticode quand l'application est signée.
 */
export function isAcceptableFeedUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

/**
 * Mise à jour automatique : vérification au démarrage puis toutes les 6 h, téléchargement en arrière-
 * plan, installation au prochain redémarrage (ou immédiatement à la demande de l'utilisateur).
 */
export class UpdateManager {
  private current: UpdateState;
  private updater: Updater | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly deps: UpdateManagerDeps) {
    this.current =
      deps.packaged && isAcceptableFeedUrl(deps.feedUrl) ? { status: 'idle' } : { status: 'disabled' };
  }

  get state(): UpdateState {
    return this.current;
  }

  start(): void {
    if (this.current.status === 'disabled' || this.updater) return;
    const u = this.deps.updater();
    this.updater = u;
    u.autoDownload = true;
    u.autoInstallOnAppQuit = true;
    u.setFeedURL({ provider: 'generic', url: this.deps.feedUrl as string });
    u.on('checking-for-update', () => this.set({ status: 'checking' }));
    u.on('update-not-available', () =>
      this.set({ status: 'up-to-date', checkedAt: new Date().toISOString() }),
    );
    u.on('update-available', (info) =>
      this.set({ status: 'downloading', version: info.version, percent: 0 }),
    );
    u.on('download-progress', (p) => {
      if (this.current.status === 'downloading')
        this.set({ ...this.current, percent: Math.min(100, Math.max(0, Math.round(p.percent))) });
    });
    u.on('update-downloaded', (info) => this.set({ status: 'ready', version: info.version }));
    u.on('error', (err) => {
      this.deps.log?.(`Mise à jour : ${err.message}`);
      this.set({ status: 'error', message: 'La recherche de mise à jour a échoué.' });
    });
    const first = setTimeout(() => void this.check(), this.deps.firstCheckDelayMs ?? 30_000);
    const every = setInterval(() => void this.check(), this.deps.intervalMs ?? 6 * 3_600_000);
    first.unref?.();
    every.unref?.();
    this.timers = [first, every];
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  async check(): Promise<UpdateState> {
    // Rien à faire si désactivé, déjà en cours, ou déjà prêt (pas de second téléchargement).
    if (!this.updater || ['checking', 'downloading', 'ready'].includes(this.current.status))
      return this.current;
    try {
      await this.updater.checkForUpdates();
    } catch (err) {
      this.deps.log?.(`Mise à jour : ${err instanceof Error ? err.message : String(err)}`);
      this.set({ status: 'error', message: 'La recherche de mise à jour a échoué.' });
    }
    return this.current;
  }

  /** Redémarre pour installer, uniquement si une mise à jour vérifiée est prête. */
  install(): boolean {
    if (!this.updater || this.current.status !== 'ready') return false;
    this.updater.quitAndInstall(false, true);
    return true;
  }

  private set(state: UpdateState): void {
    this.current = state;
    this.deps.emit(state);
  }
}
