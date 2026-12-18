import {
  type AppSection,
  type Call,
  inQuietHours,
  type NotificationSettings,
  type RendererEvent,
} from '@bureau/shared';

/** Notification à afficher (indépendante d'Electron pour être testée). */
export interface NotificationRequest {
  /** Regroupement : une nouvelle notification de même clé remplace la précédente. */
  key: string;
  title: string;
  body: string;
  silent: boolean;
  /** Reste affichée jusqu'à une action (appel entrant, demande de contrôle). */
  urgent: boolean;
  target: { section: AppSection; conversationId: string | null };
}

export interface NotifierDeps {
  show(n: NotificationRequest): void;
  close(key: string): void;
  /** Fait clignoter la fenêtre dans la barre des tâches. */
  attention(): void;
  /** Appel entrant : carte d'appel flottante (décrocher / refuser), même application réduite. */
  ring(call: Call): void;
  /** La sonnerie de cet appel est terminée (réponse, refus, fin) : retirer la carte. */
  ringEnd(callId: string): void;
  isFocused(): boolean;
  /** Fenêtre affichée à l'écran (ni réduite ni cachée). */
  isVisible(): boolean;
  context(): { section: AppSection; conversationId: string | null };
  myUserId(): string | null;
  settings(): NotificationSettings;
  /** Titre et type d'une conversation (pour nommer un groupe). */
  conversation(id: string): Promise<{ title: string; group: boolean } | null>;
}

const MAX_BODY = 140;

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_BODY ? `${flat.slice(0, MAX_BODY - 1)}…` : flat;
}

/**
 * Notifications système : messages reçus, appels entrants et manqués, demandes et réponses de
 * contrôle à distance. Rien n'est notifié pour ce que l'utilisateur a déjà sous les yeux.
 */
export class Notifier {
  /** Messages non vus par conversation depuis la dernière notification affichée. */
  private readonly unseen = new Map<string, number>();
  /** Appels entrants en cours (pour nommer un appel manqué). */
  private readonly ringing = new Map<string, Call>();

  constructor(private readonly deps: NotifierDeps) {}

  /** L'utilisateur regarde une conversation : ses notifications n'ont plus lieu d'être. */
  onContextChange(): void {
    const { section, conversationId } = this.deps.context();
    if (section === 'conversations' && conversationId && this.deps.isFocused()) this.seen(conversationId);
  }

  onFocus(): void {
    this.onContextChange();
  }

  async handle(event: RendererEvent): Promise<void> {
    const raw = this.deps.settings();
    // Heures calmes : tout est suspendu, sauf les appels si l'utilisateur les autorise.
    const quiet = inQuietHours(raw.quietHours, new Date());
    const s = quiet
      ? {
          ...raw,
          messages: false,
          remote: false,
          files: false,
          calls: raw.calls && raw.quietHours.allowCalls,
        }
      : raw;
    switch (event.type) {
      case 'message:new':
        if (s.enabled && s.messages) await this.message(event.payload.message);
        return;
      case 'message:read':
        if (event.payload.userId === this.deps.myUserId()) this.seen(event.payload.conversationId);
        return;
      case 'file:shared': {
        if (!s.enabled || !s.files) return;
        // Déjà sous les yeux : page Fichiers affichée et fenêtre au premier plan.
        if (this.deps.context().section === 'files' && this.deps.isFocused()) return;
        const { file, sharedBy, conversation } = event.payload;
        this.deps.show({
          key: `file:${file.id}`,
          title: conversation
            ? `Fichier partagé dans « ${conversation.title} »`
            : 'Fichier partagé avec vous',
          body: `${sharedBy.fullName} vous a partagé « ${file.displayName} ».`,
          silent: !s.sound,
          urgent: false,
          target: { section: 'files', conversationId: null },
        });
        return;
      }
      case 'call:incoming': {
        const { call } = event.payload;
        if (call.initiator.id === this.deps.myUserId()) return;
        this.ringing.set(call.id, call);
        // Répondre doit toujours être possible, même application réduite ou derrière une autre :
        // la carte d'appel flottante remplace la notification système (qui n'a pas de boutons).
        this.deps.ring(call);
        if (s.enabled && s.calls) this.deps.attention();
        return;
      }
      case 'call:accepted':
      case 'call:rejected': {
        // Répondu (ici ou sur un autre appareil) : l'appel entrant n'est plus à signaler.
        // Dans un groupe, la réponse d'un autre membre ne compte pas : seule la mienne, ou la fin de la sonnerie.
        const { call } = event.payload;
        const me = call.participants.find((p) => p.user.id === this.deps.myUserId());
        if (call.status === 'RINGING' && me?.status === 'INVITED') return;
        this.deps.close(`call:${call.id}`);
        if (me && me.status !== 'INVITED') {
          this.ringing.delete(call.id);
          this.deps.ringEnd(call.id);
        }
        return;
      }
      case 'call:ended': {
        const { callId, reason } = event.payload;
        this.deps.close(`call:${callId}`);
        const call = this.ringing.get(callId);
        this.ringing.delete(callId);
        this.deps.ringEnd(callId);
        if (reason !== 'missed' || !call || !s.enabled || !s.calls) return;
        this.deps.show({
          key: `missed:${callId}`,
          title: 'Appel manqué',
          body: `${call.initiator.fullName} · ${call.type === 'VIDEO' ? 'appel vidéo' : 'appel audio'}`,
          silent: !s.sound,
          urgent: false,
          target: { section: 'calls', conversationId: null },
        });
        return;
      }
      case 'remote:request': {
        const { session } = event.payload;
        if (session.myRole !== 'HOST' || !s.enabled || !s.remote) return;
        // La boîte de dialogue de consentement est déjà au premier plan ; la notification la signale
        // si l'utilisateur travaille dans une autre application.
        this.deps.show({
          key: `remote:${session.id}`,
          title: 'Demande de contrôle à distance',
          body: `${session.controller.user.fullName} demande à voir et contrôler « ${session.host.device.name} ».`,
          silent: !s.sound,
          urgent: true,
          target: { section: 'remote', conversationId: null },
        });
        return;
      }
      case 'remote:terminated':
        this.deps.close(`remote:${event.payload.sessionId}`);
        return;
      case 'remote:accepted':
      case 'remote:rejected': {
        const sessionId =
          event.type === 'remote:accepted' ? event.payload.session.id : event.payload.sessionId;
        this.deps.close(`remote:${sessionId}`);
        if (!s.enabled || !s.remote || this.deps.isFocused()) return;
        this.deps.show({
          key: `remote-answer:${sessionId}`,
          title:
            event.type === 'remote:accepted' ? 'Contrôle à distance accepté' : 'Contrôle à distance refusé',
          body:
            event.type === 'remote:accepted'
              ? `${event.payload.session.host.user.fullName} a accepté votre demande.`
              : 'Le propriétaire a refusé votre demande.',
          silent: !s.sound,
          urgent: false,
          target: { section: 'remote', conversationId: null },
        });
        return;
      }
      default:
    }
  }

  private async message(message: Extract<RendererEvent, { type: 'message:new' }>['payload']['message']) {
    const s = this.deps.settings();
    if (message.sender.id === this.deps.myUserId()) return;
    if (s.mutedConversations.includes(message.conversationId)) return;
    const ctx = this.deps.context();
    const visible =
      this.deps.isFocused() &&
      ctx.section === 'conversations' &&
      ctx.conversationId === message.conversationId;
    if (visible) return;

    const count = (this.unseen.get(message.conversationId) ?? 0) + 1;
    this.unseen.set(message.conversationId, count);
    const conv = await this.deps.conversation(message.conversationId);
    const content = !s.preview
      ? 'Nouveau message'
      : message.body
        ? clip(message.body)
        : message.attachments.length > 0
          ? message.attachments[0]?.mimeType.startsWith('audio/')
            ? '🎤 Note vocale'
            : `Fichier : ${message.attachments[0]?.displayName ?? 'pièce jointe'}`
          : 'Nouveau message';

    if (!this.deps.isFocused()) this.deps.attention();
    this.deps.show({
      key: `conv:${message.conversationId}`,
      title: conv?.group ? `${message.sender.fullName} · ${conv.title}` : message.sender.fullName,
      body: count > 1 ? `${content}\n(${count} nouveaux messages)` : content,
      silent: !s.sound,
      urgent: false,
      target: { section: 'conversations', conversationId: message.conversationId },
    });
  }

  private seen(conversationId: string): void {
    this.unseen.delete(conversationId);
    this.deps.close(`conv:${conversationId}`);
  }
}
