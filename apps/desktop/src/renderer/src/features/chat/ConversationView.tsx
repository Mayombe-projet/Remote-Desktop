import { type ConversationDetail, deliveryStatus, type Message, type Reaction } from '@bureau/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import {
  applyReceipt,
  markDeleted,
  mergeLatest,
  type PendingMessage,
  prependPage,
  settlePending,
  upsertMessage,
} from './chat-state';
import { useCalls } from '../calls/CallContext';
import { TransferList, useTransfers } from '../files/Transfers';
import { Composer } from './Composer';
import { GroupPanel } from './GroupPanel';
import { MessageItem } from './MessageItem';

const TYPING_TIMEOUT_MS = 6_000;

interface Props {
  conversationId: string;
  myId: string;
  onGone(): void;
}

/** Fil d'une conversation : historique paginé, envoi optimiste avec renvoi, accusés, saisie en cours. */
export function ConversationView({ conversationId, myId, onGone }: Props) {
  const [conversation, setConversation] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [panel, setPanel] = useState(false);
  const transfers = useTransfers();
  const calls = useCalls();
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const preserveScroll = useRef<number | null>(null);

  const loadDetail = useCallback(async () => {
    const r = await window.bureau.conversations.get(conversationId);
    if (r.ok) setConversation(r.data);
    else if (r.error.code === 'NOT_FOUND') onGone();
    else setError(r.error.message);
  }, [conversationId, onGone]);

  // Chargement initial (et à chaque changement de conversation).
  useEffect(() => {
    setConversation(null);
    setMessages([]);
    setPending([]);
    setReplyTo(null);
    setEditing(null);
    setTyping({});
    setPanel(false);
    stickToBottom.current = true;
    void loadDetail();
    void window.bureau.messages.list(conversationId).then((r) => {
      if (!r.ok) return setError(r.error.message);
      setMessages(r.data.messages);
      setNextBefore(r.data.nextBefore);
    });
  }, [conversationId, loadDetail]);

  // Un message confirmé par le serveur (réponse HTTP ou événement temps réel) remplace son envoi en attente.
  useEffect(() => {
    setPending((p) => {
      const next = settlePending(p, messages);
      return next.length === p.length ? p : next;
    });
  }, [messages]);

  // Défilement : rester en bas à l'arrivée de messages, conserver la position en chargeant l'historique.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (preserveScroll.current !== null) {
      el.scrollTop = el.scrollHeight - preserveScroll.current;
      preserveScroll.current = null;
    } else if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, pending]);

  // Accusé de lecture : dès qu'un message d'un autre membre est affiché alors que la fenêtre a le focus.
  const last = messages.at(-1);
  const myLastRead = conversation?.members.find((m) => m.user.id === myId)?.lastReadAt ?? null;
  useEffect(() => {
    if (!last || last.sender.id === myId) return;
    if (myLastRead !== null && myLastRead >= last.createdAt) return;
    const mark = () => {
      if (!document.hasFocus()) return;
      void window.bureau.messages.markRead(conversationId, last.id);
      setConversation((c) =>
        c ? { ...c, members: applyReceipt(c.members, myId, 'read', last.createdAt) } : c,
      );
    };
    mark();
    window.addEventListener('focus', mark);
    return () => window.removeEventListener('focus', mark);
  }, [conversationId, last, myId, myLastRead]);

  // Expiration des indicateurs de saisie.
  useEffect(() => {
    const ids = Object.keys(typing);
    if (ids.length === 0) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setTyping((t) => Object.fromEntries(Object.entries(t).filter(([, until]) => until > now)));
    }, 1_000);
    return () => clearInterval(timer);
  }, [typing]);

  const sendPending = useCallback(
    async (p: PendingMessage) => {
      setPending((list) =>
        list.map((x) => (x.clientMessageId === p.clientMessageId ? { ...x, status: 'sending' } : x)),
      );
      const r = await window.bureau.messages.send(conversationId, {
        clientMessageId: p.clientMessageId,
        body: p.body,
        ...(p.replyToId ? { replyToId: p.replyToId } : {}),
        ...(p.attachments ? { attachmentFileIds: p.attachments.map((a) => a.id) } : {}),
      });
      if (r.ok) {
        setMessages((list) => upsertMessage(list, r.data));
        setPending((list) => list.filter((x) => x.clientMessageId !== p.clientMessageId));
      } else {
        // Même identifiant client au prochain essai : le serveur ne créera pas de doublon.
        setPending((list) =>
          list.map((x) => (x.clientMessageId === p.clientMessageId ? { ...x, status: 'failed' } : x)),
        );
        if (r.error.code !== 'NETWORK') setError(r.error.message);
      }
    },
    [conversationId],
  );

  useRendererEvents((event) => {
    switch (event.type) {
      case 'message:new':
      case 'message:update': {
        const m = event.payload.message;
        if (m.conversationId !== conversationId) return;
        setMessages((list) => upsertMessage(list, m));
        if (event.type === 'message:new')
          setTyping((t) => Object.fromEntries(Object.entries(t).filter(([id]) => id !== m.sender.id)));
        return;
      }
      case 'message:delete':
        if (event.payload.conversationId === conversationId) {
          setMessages((list) => markDeleted(list, event.payload.messageId, new Date().toISOString()));
        }
        return;
      case 'message:read':
      case 'message:delivered':
        if (event.payload.conversationId === conversationId) {
          const kind = event.type === 'message:read' ? 'read' : 'delivered';
          setConversation((c) =>
            c ? { ...c, members: applyReceipt(c.members, event.payload.userId, kind, event.payload.at) } : c,
          );
        }
        return;
      case 'typing:start':
      case 'typing:stop':
        if (event.payload.conversationId !== conversationId) return;
        setTyping((t) => {
          const { userId } = event.payload;
          const others = Object.fromEntries(Object.entries(t).filter(([id]) => id !== userId));
          return event.type === 'typing:start'
            ? { ...others, [userId]: Date.now() + TYPING_TIMEOUT_MS }
            : others;
        });
        return;
      case 'conversation:updated':
        if (event.payload.conversationId === conversationId) void loadDetail();
        return;
      case 'conversation:leave':
        if (event.payload.conversationId === conversationId) onGone();
        return;
      case 'realtime:status':
        if (!event.payload.connected) return;
        // Reconnexion : renvoi des messages en échec (idempotent côté serveur grâce à clientMessageId)…
        for (const p of pending.filter((x) => x.status === 'failed')) void sendPending(p);
        // … et rattrapage de ce qui a été manqué pendant la coupure.
        void loadDetail();
        void window.bureau.messages.list(conversationId).then((r) => {
          if (r.ok) setMessages((list) => mergeLatest(list, r.data.messages));
        });
        return;
      default:
    }
  });

  /** Choix d'un fichier (boîte de dialogue native), dépôt, puis envoi d'un message qui le joint. */
  async function attach() {
    setError(null);
    const r = await window.bureau.files.pickAndUpload();
    if (!r.ok) {
      if (r.error.code !== 'CANCELED') setError(r.error.message);
      return;
    }
    if (r.data) send('', [{ id: r.data.id, displayName: r.data.displayName }]);
  }

  function send(body: string, attachments?: { id: string; displayName: string }[]) {
    stickToBottom.current = true;
    const p: PendingMessage = {
      clientMessageId: crypto.randomUUID(),
      body,
      attachments,
      replyToId: replyTo?.id,
      status: 'sending',
      createdAt: new Date().toISOString(),
    };
    setReplyTo(null);
    setPending((list) => [...list, p]);
    void sendPending(p);
  }

  async function run<T>(
    action: Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>,
    then?: (data: T) => void,
  ) {
    setError(null);
    const r = await action;
    if (!r.ok) return setError(r.error.message);
    then?.(r.data);
  }

  async function loadOlder() {
    if (!nextBefore || !listRef.current) return;
    preserveScroll.current = listRef.current.scrollHeight - listRef.current.scrollTop;
    stickToBottom.current = false;
    const r = await window.bureau.messages.list(conversationId, nextBefore);
    if (!r.ok) return setError(r.error.message);
    setMessages((list) => prependPage(list, r.data.messages));
    setNextBefore(r.data.nextBefore);
  }

  if (!conversation) {
    return (
      <section className="thread" aria-busy="true">
        <p className="muted thread__loading">{error ?? 'Chargement de la conversation…'}</p>
      </section>
    );
  }

  const canModerate = conversation.type === 'GROUP' && conversation.myRole !== 'MEMBER';
  const typingNames = Object.keys(typing)
    .map((id) => conversation.members.find((m) => m.user.id === id)?.user.fullName)
    .filter(Boolean);
  const presence = conversation.peer?.presence;

  return (
    <section className="thread" aria-labelledby="thread-title">
      <header className="thread__head">
        <div>
          <h2 id="thread-title">{conversation.title}</h2>
          <p className="muted">
            {conversation.type === 'GROUP'
              ? `${conversation.memberCount} membres`
              : presence
                ? presence.online
                  ? 'En ligne'
                  : 'Hors ligne'
                : ''}
          </p>
        </div>
        <div className="thread__head-actions">
          <button
            type="button"
            className="button"
            disabled={calls.active !== null}
            onClick={() => void calls.startCall(conversationId, 'AUDIO')}
          >
            Appel audio
          </button>
          <button
            type="button"
            className="button"
            disabled={calls.active !== null}
            onClick={() => void calls.startCall(conversationId, 'VIDEO')}
          >
            Appel vidéo
          </button>
          {conversation.type === 'GROUP' && (
            <button
              type="button"
              className="button"
              onClick={() => setPanel((v) => !v)}
              aria-expanded={panel}
            >
              Gérer le groupe
            </button>
          )}
        </div>
      </header>

      <div
        className="thread__messages"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {nextBefore && (
          <button type="button" className="button thread__older" onClick={() => void loadOlder()}>
            Charger les messages précédents
          </button>
        )}
        {messages.length === 0 && pending.length === 0 && (
          <p className="muted thread__empty">Aucun message. Écrivez le premier !</p>
        )}
        <ul className="msg-list" aria-label="Messages" aria-live="polite">
          {messages.map((m, i) => (
            <MessageItem
              key={m.id}
              message={m}
              mine={m.sender.id === myId}
              canModerate={canModerate}
              showSender={conversation.type === 'GROUP' && messages[i - 1]?.sender.id !== m.sender.id}
              status={m.sender.id === myId ? deliveryStatus(m, conversation.members) : null}
              onReply={(msg) => {
                setEditing(null);
                setReplyTo(msg);
              }}
              onEdit={(msg) => {
                setReplyTo(null);
                setEditing(msg);
              }}
              onDelete={(msg) => {
                if (window.confirm('Supprimer ce message pour tout le monde ?')) {
                  void run(window.bureau.messages.remove(msg.id), () =>
                    setMessages((list) => markDeleted(list, msg.id, new Date().toISOString())),
                  );
                }
              }}
              onReact={(msg, emoji: Reaction, add) =>
                void run(window.bureau.messages.react(msg.id, emoji, add), (updated) =>
                  setMessages((list) => upsertMessage(list, updated)),
                )
              }
            />
          ))}
          {pending.map((p) => (
            <li key={p.clientMessageId} className="msg msg--mine msg--pending" data-testid="pending-message">
              <div className="msg__bubble">
                {p.body && <p className="msg__body">{p.body}</p>}
                {p.attachments?.map((a) => (
                  <p key={a.id} className="msg__body">
                    📎 {a.displayName}
                  </p>
                ))}
                <p className="msg__meta">
                  {p.status === 'sending' ? (
                    'Envoi…'
                  ) : (
                    <>
                      Échec de l'envoi ·{' '}
                      <button type="button" className="link" onClick={() => void sendPending(p)}>
                        Réessayer
                      </button>
                    </>
                  )}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <p className="thread__typing" aria-live="polite" data-testid="typing-indicator">
        {typingNames.length === 1 && `${typingNames[0]} est en train d'écrire…`}
        {typingNames.length > 1 && `${typingNames.join(', ')} écrivent…`}
      </p>
      {error && (
        <p className="form__error thread__error" role="alert">
          {error}
        </p>
      )}
      <TransferList transfers={transfers.filter((t) => t.direction === 'upload')} />
      <Composer
        onAttach={() => void attach()}
        conversationId={conversationId}
        replyTo={replyTo}
        editing={editing}
        onCancelContext={() => {
          setReplyTo(null);
          setEditing(null);
        }}
        onSend={send}
        onSaveEdit={(msg, body) => {
          setEditing(null);
          void run(window.bureau.messages.edit(msg.id, body), (updated) =>
            setMessages((list) => upsertMessage(list, updated)),
          );
        }}
      />

      {panel && (
        <GroupPanel
          conversation={conversation}
          myId={myId}
          onChanged={(c) => setConversation(c)}
          onGone={onGone}
          onClose={() => setPanel(false)}
        />
      )}
    </section>
  );
}
