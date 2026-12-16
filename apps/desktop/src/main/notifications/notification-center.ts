import { type BrowserWindow, Notification } from 'electron';
import { type AppSection, conversationDetailSchema, type RendererEvent } from '@bureau/shared';
import { z } from 'zod';
import type { ApiGateway } from '../auth/api-gateway';
import type { AppSettingsStore } from '../settings/app-settings';
import { type NotificationRequest, Notifier } from './notifier';

interface Deps {
  window(): BrowserWindow | null;
  settings: AppSettingsStore;
  gateway: ApiGateway;
  myUserId(): string | null;
  /** Ouvre la section visée dans l'application (clic sur une notification). */
  navigate(target: NotificationRequest['target']): void;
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

  constructor(private readonly deps: Deps) {
    this.notifier = new Notifier({
      show: (n) => this.show(n),
      close: (key) => this.close(key),
      attention: () => {
        const win = this.deps.window();
        if (win && !win.isFocused()) win.flashFrame(true);
      },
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

  /** À rattacher à la fenêtre principale : le retour au premier plan efface ce qui est déjà vu. */
  attach(win: BrowserWindow): void {
    win.on('focus', () => {
      win.flashFrame(false);
      this.notifier.onFocus();
    });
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
