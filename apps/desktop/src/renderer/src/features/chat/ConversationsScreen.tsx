import type { ConversationSummary } from '@bureau/shared';
import { useCallback, useEffect, useState } from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { useAuth } from '../auth/AuthContext';
import { applyNewMessage, excerpt, formatTime } from './chat-state';
import { ConversationView } from './ConversationView';
import { NewConversationPanel } from './NewConversationPanel';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';

/** Messagerie : liste des conversations à gauche, fil de la conversation sélectionnée à droite. */
export function ConversationsScreen() {
  const { state } = useAuth();
  const myId = state.status === 'authenticated' ? state.user.id : '';
  const [list, setList] = useState<ConversationSummary[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const r = await window.bureau.conversations.list();
    if (r.ok) setList(r.data);
    else setError(r.error.message);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const onGone = useCallback(() => {
    setSelected(null);
    void reload();
  }, [reload]);

  useRendererEvents((event) => {
    switch (event.type) {
      case 'realtime:status':
        // Reconnexion : non-lus et derniers messages manqués pendant la coupure.
        if (event.payload.connected) void reload();
        return;
      case 'message:new':
        setList((current) => {
          if (!current) return current;
          const next = applyNewMessage(current, event.payload.message, {
            myId,
            openConversationId: selected,
          });
          if (next === null) void reload();
          return next ?? current;
        });
        return;
      case 'message:update':
      case 'message:delete':
      case 'conversation:join':
      case 'conversation:updated':
        void reload();
        return;
      case 'conversation:leave':
        if (event.payload.conversationId === selected) setSelected(null);
        void reload();
        return;
      case 'message:read':
        // Lu depuis un autre de mes appareils : plus de non-lus pour cette conversation.
        if (event.payload.userId === myId) {
          setList(
            (current) =>
              current?.map((c) => (c.id === event.payload.conversationId ? { ...c, unreadCount: 0 } : c)) ??
              null,
          );
        }
        return;
      case 'user:online':
      case 'user:offline': {
        const online = event.type === 'user:online';
        setList(
          (current) =>
            current?.map((c) =>
              c.peer?.id === event.payload.userId && c.peer.presence
                ? { ...c, peer: { ...c.peer, presence: { ...c.peer.presence, online } } }
                : c,
            ) ?? null,
        );
        return;
      }
      default:
    }
  });

  function open(id: string) {
    setSelected(id);
    setCreating(false);
    setList((current) => current?.map((c) => (c.id === id ? { ...c, unreadCount: 0 } : c)) ?? null);
  }

  return (
    <div className="chat">
      <aside className="chat__list" aria-label="Conversations">
        <div className="chat__list-head">
          <button type="button" className="button button--primary" onClick={() => setCreating(true)}>
            Nouvelle conversation
          </button>
        </div>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        {list === null ? (
          <p className="muted" aria-busy="true">
            Chargement…
          </p>
        ) : list.length === 0 ? (
          <p className="muted chat__empty">Aucune conversation pour l'instant.</p>
        ) : (
          <ul className="conv-list">
            {list.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="conv-item"
                  aria-current={c.id === selected ? 'true' : undefined}
                  onClick={() => open(c.id)}
                  data-testid="conversation-item"
                >
                  {c.peer ? (
                    <Avatar user={c.peer} size={40} className="conv-item__avatar" />
                  ) : (
                    <span className="conv-item__avatar conv-item__group" aria-hidden="true">
                      <Icon name="users" size={20} />
                    </span>
                  )}
                  <span className="conv-item__title">
                    {c.peer && (
                      <span
                        className={`dot ${c.peer.presence?.online ? 'dot--on' : ''}`}
                        aria-hidden="true"
                      />
                    )}
                    <strong>{c.title}</strong>
                    {c.lastMessage && (
                      <span className="muted conv-item__time">{formatTime(c.lastMessage.createdAt)}</span>
                    )}
                  </span>
                  <span className="conv-item__last muted">
                    {c.type === 'GROUP' && c.lastMessage && !c.lastMessage.deletedAt
                      ? `${c.lastMessage.sender.fullName} : `
                      : ''}
                    {excerpt(c.lastMessage, 60)}
                  </span>
                  {c.unreadCount > 0 && (
                    <span
                      className="unread"
                      aria-label={`${c.unreadCount} non lus`}
                      data-testid="unread-count"
                    >
                      {c.unreadCount}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      {selected ? (
        <ConversationView key={selected} conversationId={selected} myId={myId} onGone={onGone} />
      ) : (
        <section className="thread thread--empty">
          <p className="muted">Sélectionnez une conversation ou créez-en une nouvelle.</p>
        </section>
      )}

      {creating && (
        <NewConversationPanel
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            void reload();
            open(c.id);
          }}
        />
      )}
    </div>
  );
}
