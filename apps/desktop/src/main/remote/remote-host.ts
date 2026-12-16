import {
  REMOTE_DISCONNECT_GRACE_SECONDS,
  type RemoteConnection,
  remoteConnectionSchema,
  type RemoteSession,
  remoteSessionSchema,
  type RendererEvent,
} from '@bureau/shared';
import { z } from 'zod';
import type { ApiGateway } from '../auth/api-gateway';
import { ControlSession, type PhysicalRect } from './control-session';
import type { InputController } from './input-controller';

export type ConsentChoice = 'full' | 'view' | 'reject';

export interface IndicatorInfo {
  controllerName: string;
  deviceName: string | null;
  allowMouse: boolean;
  allowKeyboard: boolean;
  expiresAt: string;
}

export interface RemoteHostDeps {
  gateway: Pick<ApiGateway, 'request'>;
  /** Boîte de dialogue NATIVE de consentement ; annulée si la demande expire entre-temps. */
  askConsent(session: RemoteSession, signal: AbortSignal): Promise<ConsentChoice>;
  /** Sélectionne l'écran à diffuser et renvoie ses limites en pixels physiques. */
  prepareCapture(): Promise<PhysicalRect>;
  indicator: { show(info: IndicatorInfo): void; close(): void };
  shortcut: { register(onStop: () => void): void; unregister(): void };
  input(): InputController;
  emit(event: RendererEvent): void;
  log?(message: string): void;
  durationMinutes?: number;
  /** `relay` : passage forcé par TURN (BUREAU_FORCE_RELAY=1). */
  iceTransportPolicy?: 'all' | 'relay';
  /** Coupure tolérée avec le serveur avant l'arrêt local de sécurité (ms). */
  offlineGraceMs?: number;
}

type EndReason =
  | 'host_stopped'
  | 'controller_stopped'
  | 'expired'
  | 'request_expired'
  | 'device_offline'
  | 'revoked'
  | 'trust_revoked';
const END_REASONS: readonly string[] = [
  'host_stopped',
  'controller_stopped',
  'expired',
  'request_expired',
  'device_offline',
  'revoked',
  'trust_revoked',
];

interface Hosting {
  session: RemoteSession;
  control: ControlSession;
  expiryTimer: NodeJS.Timeout;
}

/**
 * Côté ordinateur contrôlé (processus principal) : consentement, garde-fou et exécution.
 *
 *  - Le consentement est demandé par une boîte de dialogue native : ni l'interface de l'application
 *    ni le contrôleur ne peuvent la valider à la place du propriétaire.
 *  - Chaque message du contrôleur passe par `ControlSession` avant d'atteindre le pilote d'entrées.
 *  - Fin de session (arrêt local, raccourci, indicateur, côté serveur, expiration) : touches et boutons
 *    relâchés, indicateur et raccourci retirés, plus aucune entrée exécutée.
 */
export class RemoteHost {
  private hosting: Hosting | null = null;
  private readonly pendingConsents = new Map<string, AbortController>();
  private offlineTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: RemoteHostDeps) {}

  get activeSessionId(): string | null {
    return this.hosting?.session.id ?? null;
  }

  /** Demande reçue du serveur pour CET appareil. */
  async onRequest(session: RemoteSession): Promise<void> {
    if (session.myRole !== 'HOST' || session.status !== 'PENDING' || this.pendingConsents.has(session.id))
      return;
    if (this.hosting) {
      await this.deps.gateway.request('POST', `/remote-sessions/${session.id}/reject`, z.null());
      return;
    }
    const abort = new AbortController();
    this.pendingConsents.set(session.id, abort);
    let choice: ConsentChoice;
    try {
      choice = await this.deps.askConsent(session, abort.signal);
    } catch {
      choice = 'reject';
    } finally {
      this.pendingConsents.delete(session.id);
    }
    if (abort.signal.aborted) return; // demande expirée ou annulée pendant l'affichage

    if (choice === 'reject') {
      await this.deps.gateway.request('POST', `/remote-sessions/${session.id}/reject`, z.null());
      return;
    }
    const allow = choice === 'full';
    const accepted = await this.deps.gateway.request(
      'POST',
      `/remote-sessions/${session.id}/accept`,
      remoteConnectionSchema,
      {
        allowMouse: allow,
        allowKeyboard: allow,
        durationMinutes: this.deps.durationMinutes ?? 60,
      },
    );
    if (!accepted.ok) {
      this.deps.log?.(`Acceptation impossible : ${accepted.error.message}`);
      return;
    }
    await this.start(accepted.data);
  }

  /** Message de contrôle reçu (via l'interface) : validé puis, seulement s'il est conforme, exécuté. */
  handleInput(sessionId: string, message: string): { accepted: boolean; reason?: string } {
    const h = this.hosting;
    if (!h || h.session.id !== sessionId) return { accepted: false, reason: 'no_session' };
    if (h.control.isExpired()) {
      void this.stop('expired');
      return { accepted: false, reason: 'expired' };
    }
    const verdict = h.control.handle(message);
    if (!verdict.ok) return { accepted: false, reason: verdict.reason };
    try {
      this.deps.input().execute(verdict.action);
    } catch (err) {
      this.deps.log?.(`Échec d'exécution d'une entrée : ${String(err)}`);
      return { accepted: false, reason: 'driver_error' };
    }
    return { accepted: true };
  }

  /** Événement serveur : session terminée (expiration, contrôleur, révocation, déconnexion…). */
  onTerminated(sessionId: string): void {
    this.pendingConsents.get(sessionId)?.abort();
    this.pendingConsents.delete(sessionId);
    if (this.hosting?.session.id === sessionId) this.finishLocally();
  }

  /**
   * État de la connexion au serveur. Le canal WebRTC peut survivre à une coupure du serveur : sans
   * nouvelles de lui au-delà du délai de grâce, la session est arrêtée localement (le serveur l'aura
   * close de son côté). À la reconnexion, la session est revérifiée et arrêtée si elle n'est plus active.
   */
  onConnectivity(connected: boolean): void {
    if (this.offlineTimer) clearTimeout(this.offlineTimer);
    this.offlineTimer = null;
    const h = this.hosting;
    if (!h) return;
    if (!connected) {
      this.offlineTimer = setTimeout(
        () => {
          this.offlineTimer = null;
          if (this.hosting === h) this.endLocally(h, 'device_offline');
        },
        this.deps.offlineGraceMs ?? REMOTE_DISCONNECT_GRACE_SECONDS * 1000,
      );
      this.offlineTimer.unref?.();
      return;
    }
    void this.verify(h);
  }

  private async verify(h: Hosting): Promise<void> {
    const r = await this.deps.gateway.request(
      'GET',
      `/remote-sessions/${h.session.id}`,
      z.object({ session: remoteSessionSchema }),
    );
    if (this.hosting !== h) return;
    if (r.ok && r.data.session.status === 'ACTIVE') return;
    // Erreur réseau : on ne conclut rien (une nouvelle coupure relancera le délai de grâce).
    if (!r.ok && r.error.code === 'NETWORK') return;
    const reason = r.ok ? r.data.session.endReason : null;
    this.endLocally(h, reason && END_REASONS.includes(reason) ? (reason as EndReason) : 'revoked');
  }

  private endLocally(h: Hosting, reason: EndReason): void {
    this.finishLocally();
    this.deps.emit({ type: 'remote:terminated', payload: { sessionId: h.session.id, reason } });
  }

  /** Arrêt immédiat demandé par le propriétaire (indicateur, raccourci, fenêtre principale). */
  async stop(reason: 'user' | 'expired' = 'user'): Promise<void> {
    const h = this.hosting;
    if (!h) return;
    this.finishLocally();
    // L'interface coupe la diffusion sans attendre la confirmation du serveur.
    this.deps.emit({
      type: 'remote:terminated',
      payload: { sessionId: h.session.id, reason: reason === 'expired' ? 'expired' : 'host_stopped' },
    });
    await this.deps.gateway.request('POST', `/remote-sessions/${h.session.id}/terminate`, z.null());
  }

  private async start(connection: RemoteConnection): Promise<void> {
    const { session } = connection;
    const permissions = session.permissions;
    if (!permissions) return;
    const screen = await this.deps.prepareCapture();
    const expiresAt = Date.parse(permissions.expiresAt);
    const control = new ControlSession(
      session.id,
      { allowMouse: permissions.allowMouse, allowKeyboard: permissions.allowKeyboard, expiresAt },
      screen,
    );
    const expiryTimer = setTimeout(() => void this.stop('expired'), Math.max(0, expiresAt - Date.now()));
    expiryTimer.unref?.();
    this.hosting = { session, control, expiryTimer };
    this.deps.indicator.show({
      controllerName: session.controller.user.fullName,
      deviceName: session.controller.device?.name ?? null,
      allowMouse: permissions.allowMouse,
      allowKeyboard: permissions.allowKeyboard,
      expiresAt: permissions.expiresAt,
    });
    this.deps.shortcut.register(() => void this.stop('user'));
    this.deps.emit({
      type: 'remote:host-start',
      payload: { connection, iceTransportPolicy: this.deps.iceTransportPolicy ?? 'all' },
    });
  }

  private finishLocally(): void {
    const h = this.hosting;
    if (!h) return;
    this.hosting = null;
    clearTimeout(h.expiryTimer);
    if (this.offlineTimer) clearTimeout(this.offlineTimer);
    this.offlineTimer = null;
    for (const action of h.control.releaseAll()) {
      try {
        this.deps.input().execute(action);
      } catch {
        /* le relâchement ne doit jamais empêcher la fin de session */
      }
    }
    this.deps.indicator.close();
    this.deps.shortcut.unregister();
    this.deps.log?.(
      `Session ${h.session.id} terminée (${h.control.stats.accepted} entrées exécutées, ${h.control.stats.rejected} refusées)`,
    );
  }
}
