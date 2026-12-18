import type { Call, ConversationSummary } from '@bureau/shared';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useRendererEvents } from '../hooks/useRendererEvents';
import type { SectionId } from './navigation';

interface NavigationApi {
  section: SectionId;
  /** Conversation ouverte dans la messagerie (ou à ouvrir). */
  conversationId: string | null;
  go(section: SectionId, conversationId?: string | null): void;
  /** Compteurs de la barre latérale. */
  badges: Partial<Record<SectionId, number>>;
  /** Liste des conversations, partagée (tableau de bord, transfert de message). */
  conversations: ConversationSummary[] | null;
  reloadConversations(): void;
  /** Appels récents (tableau de bord). */
  calls: Call[] | null;
}

const NavigationContext = createContext<NavigationApi | null>(null);
const CALLS_SEEN_KEY = 'bureau.calls-seen-at';

/**
 * Navigation de l'application et compteurs globaux (non-lus, appels manqués). Le processus
 * principal est informé de ce qui est affiché, pour ne pas notifier ce que l'utilisateur voit déjà.
 */
export function NavigationProvider({ myId, children }: { myId: string; children: ReactNode }) {
  const [section, setSection] = useState<SectionId>('dashboard');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [calls, setCalls] = useState<Call[] | null>(null);
  const [callsSeenAt, setCallsSeenAt] = useState(() => localStorage.getItem(CALLS_SEEN_KEY) ?? '');
  /** Fichiers partagés avec moi depuis ma dernière visite de la page Fichiers. */
  const [newShares, setNewShares] = useState(0);

  const reloadConversations = useCallback(() => {
    void window.bureau.conversations.list().then((r) => r.ok && setConversations(r.data));
  }, []);
  const reloadCalls = useCallback(() => {
    void window.bureau.calls.history().then((r) => r.ok && setCalls(r.data));
  }, []);

  useEffect(() => {
    reloadConversations();
    reloadCalls();
  }, [reloadConversations, reloadCalls]);

  useEffect(() => {
    void window.bureau.app.setContext(section, section === 'conversations' ? conversationId : null);
    if (section === 'files') setNewShares(0);
    if (section === 'calls') {
      const now = new Date().toISOString();
      localStorage.setItem(CALLS_SEEN_KEY, now);
      setCallsSeenAt(now);
    }
  }, [section, conversationId]);

  useRendererEvents((event) => {
    switch (event.type) {
      case 'app:navigate':
        setSection(event.payload.section);
        if (event.payload.conversationId) setConversationId(event.payload.conversationId);
        return;
      case 'message:new':
      case 'message:read':
      case 'message:delete':
      case 'conversation:join':
      case 'conversation:leave':
      case 'conversation:updated':
        reloadConversations();
        return;
      case 'call:ended':
      case 'call:incoming':
        reloadCalls();
        return;
      case 'file:shared':
        setNewShares((n) => (section === 'files' ? 0 : n + 1));
        return;
      case 'realtime:status':
        if (event.payload.connected) {
          reloadConversations();
          reloadCalls();
        }
        return;
      default:
    }
  });

  const go = useCallback((next: SectionId, id?: string | null) => {
    setSection(next);
    if (id !== undefined) setConversationId(id);
  }, []);

  const badges = useMemo(() => {
    const unread = (conversations ?? []).reduce(
      (sum, c) => (c.id === conversationId && section === 'conversations' ? sum : sum + c.unreadCount),
      0,
    );
    const missed = (calls ?? []).filter(
      (c) =>
        c.initiator.id !== myId &&
        (c.status === 'MISSED' || c.status === 'REJECTED') &&
        c.createdAt > callsSeenAt,
    ).length;
    return {
      conversations: unread,
      calls: section === 'calls' ? 0 : missed,
      files: section === 'files' ? 0 : newShares,
    };
  }, [conversations, calls, conversationId, section, myId, callsSeenAt, newShares]);

  const api = useMemo(
    () => ({ section, conversationId, go, badges, conversations, reloadConversations, calls }),
    [section, conversationId, go, badges, conversations, reloadConversations, calls],
  );
  return <NavigationContext.Provider value={api}>{children}</NavigationContext.Provider>;
}

export function useNavigation(): NavigationApi {
  const ctx = useContext(NavigationContext);
  if (!ctx) throw new Error('useNavigation doit être utilisé dans <NavigationProvider>');
  return ctx;
}
