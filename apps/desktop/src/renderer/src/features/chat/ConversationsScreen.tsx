import type { ConversationSummary } from '@bureau/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigation } from '../../app/NavigationContext';
import { useSettings } from '../settings/SettingsContext';
import { drafts, usePins } from './pins';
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
  const nav = useNavigation();
  const selected = nav.conversationId;
  const setSelected = useCallback((id: string | null) => nav.go('conversations', id), [nav]);
  const { pins } = usePins();
  const { settings } = useSettings();
  const muted = settings.notifications.mutedConversations;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'unread' | 'groups'>('all');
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
  }, [reload, setSelected]);

  const shown = useMemo(() => {
    if (!list) return null;
    const q = query.trim().toLocaleLowerCase('fr');
    const filtered = list.filter((c) => {
      if (filter === 'unread' && c.unreadCount === 0) return false;
      if (filter === 'groups' && c.type !== 'GROUP') return false;
      if (!q) return true;
      return (
        c.title.toLocaleLowerCase('fr').includes(q) ||
        (c.lastMessage?.body ?? '').toLocaleLowerCase('fr').includes(q)
      );
    });
    // Épinglées d'abord (dans l'ordre d'épinglage), puis l'ordre du serveur (activité récente).
    const pinned = filtered
      .filter((c) => pins.includes(c.id))
      .sort((a, b) => pins.indexOf(a.id) - pins.indexOf(b.id));
    return [...pinned, ...filtered.filter((c) => !pins.includes(c.id))];
  }, [list, query, filter, pins]);
  const unreadTotal = list?.reduce((n, c) => n + c.unreadCount, 0) ?? 0;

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
          <div className="chat__search">
            <Icon name="search" size={16} />
            <input
              type="search"
              placeholder="Rechercher une conversation"
              aria-label="Rechercher une conversation"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="chat__new"
            onClick={() => setCreating(true)}
            aria-label="Nouvelle conversation"
            title="Nouvelle conversation"
          >
            <Icon name="plus" size={18} />
          </button>
        </div>
        <div className="chat__filters" role="radiogroup" aria-label="Filtrer les conversations">
          {(
            [
              ['all', 'Toutes'],
              ['unread', unreadTotal > 0 ? `Non lues (${unreadTotal})` : 'Non lues'],
              ['groups', 'Groupes'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={filter === id}
              className="chat__filter"
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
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
          <div className="chat__empty">
            <p>Aucune conversation pour l'instant.</p>
            <button type="button" className="button button--primary" onClick={() => setCreating(true)}>
              Écrire à quelqu'un
            </button>
          </div>
        ) : shown?.length === 0 ? (
          <p className="muted chat__empty">Aucune conversation ne correspond.</p>
        ) : (
          <ul className="conv-list">
            {shown?.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className={`conv-item ${c.unreadCount > 0 ? 'conv-item--unread' : ''}`}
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
                    {pins.includes(c.id) && (
                      <span className="conv-item__flag" title="Épinglée">
                        <Icon name="pin" size={12} />
                      </span>
                    )}
                    {muted.includes(c.id) && (
                      <span className="conv-item__flag" title="En sourdine">
                        <Icon name="bellOff" size={12} />
                      </span>
                    )}
                    {c.lastMessage && (
                      <span className="muted conv-item__time">{formatTime(c.lastMessage.createdAt)}</span>
                    )}
                  </span>
                  <span className="conv-item__last muted">
                    {c.id !== selected && settings.chat.keepDrafts && drafts.has(c.id) && (
                      <span className="conv-item__draft">Brouillon : </span>
                    )}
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
          <div className="thread__welcome">
            <Icon name="chat" size={32} />
            <p>Choisissez une conversation à gauche.</p>
            <p className="muted">Ou commencez-en une : message privé ou groupe.</p>
            <button type="button" className="button" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> Nouvelle discussion
            </button>
          </div>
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
