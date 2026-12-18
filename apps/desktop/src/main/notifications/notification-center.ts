import { type BrowserWindow, Notification } from 'electron';
import { type AppSection, type Call, conversationDetailSchema, type RendererEvent } from '@bureau/shared';
import { z } from 'zod';
import type { ApiGateway } from '../auth/api-gateway';
import type { AppSettingsStore } from '../settings/app-settings';
import { CallPopup, type CallPopupAction } from './call-popup';
import { type NotificationRequest, Notifier } from './notifier';

interface Deps {
  window(): BrowserWindow | null;
  settings: AppSettingsStore;
  gateway: ApiGateway;
  myUserId(): string | null;
  /** Ouvre la section visée dans l'application (clic sur une notification). */
  navigate(target: NotificationRequest['target']): void;
  /** Bouton de la carte d'appel flottante, transmis à l'interface (décrocher, refuser). */
  callAction(callId: string, action: CallPopupAction): void;
}

const detail = z.object({ conversation: conversationDetailSchema });

/** Notifications natives du système (centre de notifications Windows, macOS, Linux). */
export class NotificationCenter {
  private readonly shown = new Map<string, Notification>();
  private readonly titles = new Map<string, { title: string; group: boolean }>();
  private current: { section: AppSection; conversationId: string | null } = {
    section: 'dashboard',
    conversationId: null,
  };
  private readonly notifier: Notifier;
  private readonly popup = new CallPopup((id, action) => this.popupAction(id, action));

  constructor(private readonly deps: Deps) {
    this.notifier = new Notifier({
      show: (n) => this.show(n),
      close: (key) => this.close(key),
      attention: () => {
        const win = this.deps.window();
        if (win && !win.isFocused()) win.flashFrame(true);
      },
      ring: (call) => this.ring(call),
      ringEnd: (callId) => this.ringEnd(callId),
      isFocused: () => this.deps.window()?.isFocused() ?? false,
      isVisible: () => {
        const win = this.deps.window();
        return !!win && win.isVisible() && !win.isMinimized();
      },
      context: () => this.current,
      myUserId: () => this.deps.myUserId(),
      settings: () => this.deps.settings.get().notifications,
      conversation: (id) => this.conversation(id),
    });
  }

  private announcedUpdate: string | null = null;

  /**
   * Mise à jour prête : notification système (une fois par version). Un clic ouvre l'application,
   * où le bandeau « Redémarrer » attend l'accord de l'utilisateur : rien ne redémarre tout seul.
   */
  updateReady(version: string): void {
    if (this.announcedUpdate === version || !Notification.isSupported()) return;
    this.announcedUpdate = version;
    const n = new Notification({
      title: 'Mise à jour prête',
      body: `Mosika-Desk ${version} est téléchargée. Redémarrez l’application pour l’installer.`,
      silent: !this.deps.settings.get().notifications.sound,
    });
    n.on('click', () => {
      const win = this.deps.window();
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
    n.show();
    this.shown.set('update', n);
  }

  private ringingCall: Call | null = null;

  /** Appel entrant : carte flottante, sauf si la fenêtre est déjà sous les yeux (carte intégrée). */
  private ring(call: Call): void {
    this.ringingCall = call;
    const win = this.deps.window();
    if (win && win.isVisible() && !win.isMinimized() && win.isFocused()) return;
    this.popup.show(call);
  }

  private ringEnd(callId: string): void {
    if (this.ringingCall?.id === callId) this.ringingCall = null;
    this.popup.close(callId);
  }

  /** Décrocher depuis la carte flottante : l'application revient au premier plan pour l'appel. */
  private popupAction(callId: string, action: CallPopupAction): void {
    if (this.ringingCall?.id === callId) this.ringingCall = null;
    if (action !== 'reject') {
      const win = this.deps.window();
      if (win) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
    }
    this.deps.callAction(callId, action);
  }

  /** À rattacher à la fenêtre principale : le retour au premier plan efface ce qui est déjà vu. */
  attach(win: BrowserWindow): void {
    win.on('focus', () => {
      win.flashFrame(false);
      // Fenêtre au premier plan : la carte d'appel intégrée prend le relais de la carte flottante.
      if (this.ringingCall) this.popup.close(this.ringingCall.id);
      this.notifier.onFocus();
    });
    // Repartie vers une autre application pendant que ça sonne : la carte flottante revient.
    win.on('blur', () => {
      if (this.ringingCall && this.popup.shownCallId === null) this.popup.show(this.ringingCall);
    });
    win.on('closed', () => this.popup.close());
  }

  setContext(section: AppSection, conversationId: string | null): void {
    this.current = { section, conversationId };
    this.notifier.onContextChange();
  }

  handle(event: RendererEvent): void {
    if (event.type === 'conversation:updated') this.titles.delete(event.payload.conversationId);
    void this.notifier.handle(event).catch(() => undefined);
  }

  /** Notification d'essai, depuis les paramètres. */
  test(): void {
    const s = this.deps.settings.get().notifications;
    this.show({
      key: 'test',
      title: 'Les notifications fonctionnent',
      body: 'Vous serez prévenu des messages, des appels et des demandes de contrôle.',
      silent: !s.sound,
      urgent: false,
      target: { section: 'settings', conversationId: null },
    });
  }

  private show(n: NotificationRequest): void {
    if (!Notification.isSupported()) return;
    this.close(n.key);
    const notification = new Notification({
      title: n.title,
      body: n.body,
      silent: n.silent,
      urgency: n.urgent ? 'critical' : 'normal',
      timeoutType: n.urgent ? 'never' : 'default',
    });
    notification.on('click', () => {
      const win = this.deps.window();
      if (win) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
      this.deps.navigate(n.target);
      this.shown.delete(n.key);
    });
    notification.on('close', () => {
      if (this.shown.get(n.key) === notification) this.shown.delete(n.key);
    });
    this.shown.set(n.key, notification);
    notification.show();
  }

  private close(key: string): void {
    const n = this.shown.get(key);
    if (!n) return;
    this.shown.delete(key);
    n.close();
  }

  private async conversation(id: string) {
    const cached = this.titles.get(id);
    if (cached) return cached;
    const r = await this.deps.gateway.request('GET', `/conversations/${encodeURIComponent(id)}`, detail);
    if (!r.ok) return null;
    const value = { title: r.data.conversation.title, group: r.data.conversation.type === 'GROUP' };
    this.titles.set(id, value);
    return value;
  }
}
