import {
  type Call,
  type ConversationDetail,
  deliveryStatus,
  type Message,
  type Reaction,
} from '@bureau/shared';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';
import { useSettings } from '../settings/SettingsContext';
import { ForwardDialog } from './ForwardDialog';
import { usePins } from './pins';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import {
  applyReceipt,
  dayLabel,
  isContinuation,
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
import { MessageItem, Ticks } from './MessageItem';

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
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [term, setTerm] = useState('');
  const [hit, setHit] = useState(0);
  const [newBelow, setNewBelow] = useState(0);
  /** Dernière lecture au moment de l'ouverture : position du séparateur « Nouveaux messages ». */
  const [readMark, setReadMark] = useState<string | null | undefined>(undefined);
  const { settings, mute } = useSettings();
  const { pins, toggle: togglePin } = usePins();
  const transfers = useTransfers();
  const calls = useCalls();
  const ongoingCall = calls.ongoing.find((c) => c.conversationId === conversationId) ?? null;
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const preserveScroll = useRef<number | null>(null);

  // onGone change d'identité à chaque mise à jour de la liste des conversations (donc à chaque
  // message) : passer par une référence évite de relancer le chargement initial et de vider le fil.
  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;

  const loadDetail = useCallback(async () => {
    const r = await window.bureau.conversations.get(conversationId);
    if (r.ok) {
      setConversation(r.data);
      setReadMark((mark) =>
        mark !== undefined ? mark : (r.data.members.find((m) => m.user.id === myId)?.lastReadAt ?? null),
      );
    } else if (r.error.code === 'NOT_FOUND') onGoneRef.current();
    else setError(r.error.message);
  }, [conversationId, myId]);

  // Chargement initial (et à chaque changement de conversation).
  useEffect(() => {
    setConversation(null);
    setMessages([]);
    setPending([]);
    setReplyTo(null);
    setEditing(null);
    setTyping({});
    setPanel(false);
    setReadMark(undefined);
    setSearchOpen(false);
    setTerm('');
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

  // Toast éphémère (copie, transfert).
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2_500);
    return () => clearTimeout(t);
  }, [toast]);

  // Recherche dans le fil : messages chargés dont le texte contient le terme, du plus récent au plus ancien.
  const hits = useMemo(() => {
    const t = term.trim().toLocaleLowerCase('fr');
    if (t.length < 2) return [];
    return messages
      .filter((m) => !m.deletedAt && (m.body ?? '').toLocaleLowerCase('fr').includes(t))
      .map((m) => m.id)
      .reverse();
  }, [messages, term]);
  const currentHit = hits[Math.min(hit, hits.length - 1)];
  useEffect(() => {
    if (!currentHit) return;
    stickToBottom.current = false;
    listRef.current
      ?.querySelector(`[data-message-id="${currentHit}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [currentHit]);

  // Ctrl+F : recherche dans la conversation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Flèche haut dans un champ vide : modifier mon dernier message.
  useEffect(() => {
    const onEditLast = () => {
      const mine = [...messages].reverse().find((m) => m.sender.id === myId && !m.deletedAt && m.body);
      if (mine) {
        setReplyTo(null);
        setEditing(mine);
      }
    };
    window.addEventListener('bureau:edit-last', onEditLast);
    return () => window.removeEventListener('bureau:edit-last', onEditLast);
  }, [messages, myId]);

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
        if (event.type === 'message:new' && !stickToBottom.current && m.sender.id !== myId)
          setNewBelow((n) => n + 1);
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

  /** Note vocale : dépôt du son, puis envoi d'un message qui la joint. */
  async function sendVoice(data: Uint8Array) {
    setError(null);
    const r = await window.bureau.files.uploadVoice(data);
    if (!r.ok) return setError(`La note vocale n’a pas pu être envoyée : ${r.error.message}`);
    send('', [{ id: r.data.id, displayName: r.data.displayName }]);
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
  const pinned = pins.includes(conversationId);
  const isMuted = settings.notifications.mutedConversations.includes(conversationId);

  return (
    <section className="thread" aria-labelledby="thread-title">
      <header className="thread__head">
        {conversation.peer ? (
          <Avatar user={conversation.peer} size={38} />
        ) : (
          <span className="conv-item__group thread__group-icon" aria-hidden="true">
            <Icon name="users" size={18} />
          </span>
        )}
        <div className="thread__identity">
          <h2 id="thread-title">{conversation.title}</h2>
          <p className="thread__presence">
            {conversation.type === 'GROUP' ? (
              `${conversation.memberCount} membres`
            ) : presence ? (
              <>
                <span className={`dot ${presence.online ? 'dot--on' : ''}`} aria-hidden="true" />
                {presence.online ? 'En ligne' : 'Hors ligne'}
              </>
            ) : (
              ''
            )}
          </p>
        </div>
        <div className="thread__head-actions">
          <button
            type="button"
            className="thread__tool"
            aria-label="Rechercher dans la conversation"
            title="Rechercher (Ctrl+F)"
            aria-pressed={searchOpen}
            onClick={() => setSearchOpen((v) => !v)}
          >
            <Icon name="search" size={18} />
          </button>
          <button
            type="button"
            className="thread__tool"
            aria-label={pinned ? 'Désépingler la conversation' : 'Épingler la conversation'}
            title={pinned ? 'Désépingler' : 'Épingler en haut de la liste'}
            aria-pressed={pinned}
            onClick={() => togglePin(conversationId)}
          >
            <Icon name="pin" size={18} />
          </button>
          <button
            type="button"
            className="thread__tool"
            aria-label={isMuted ? 'Réactiver les notifications' : 'Mettre en sourdine'}
            title={isMuted ? 'Réactiver les notifications' : 'Mettre en sourdine (plus de notifications)'}
            aria-pressed={isMuted}
            onClick={() => void mute(conversationId, !isMuted)}
          >
            <Icon name={isMuted ? 'bellOff' : 'bell'} size={18} />
          </button>
          {conversation.type === 'GROUP' && (
            <button
              type="button"
              className="thread__tool"
              aria-label="Gérer le groupe"
              title="Membres et réglages du groupe"
              onClick={() => setPanel((v) => !v)}
              aria-expanded={panel}
            >
              <Icon name="users" size={18} />
            </button>
          )}
          <span className="thread__sep" aria-hidden="true" />
          <button
            type="button"
            className="thread__call"
            aria-label="Appel audio"
            title="Appel audio"
            disabled={calls.active !== null || ongoingCall !== null}
            onClick={() => void calls.startCall(conversationId, 'AUDIO')}
          >
            <Icon name="phone" size={18} />
          </button>
          <button
            type="button"
            className="thread__call"
            aria-label="Appel vidéo"
            title="Appel vidéo"
            disabled={calls.active !== null || ongoingCall !== null}
            onClick={() => void calls.startCall(conversationId, 'VIDEO')}
          >
            <Icon name="video" size={18} />
          </button>
        </div>
      </header>

      {ongoingCall && <OngoingCallBanner call={ongoingCall} busy={calls.active !== null} />}

      {searchOpen && (
        <div className="thread__search" role="search">
          <Icon name="search" size={16} />
          <input
            autoFocus
            type="search"
            placeholder="Rechercher dans les messages chargés"
            aria-label="Texte à rechercher"
            value={term}
            onChange={(e) => {
              setTerm(e.target.value);
              setHit(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter')
                setHit((h) => (hits.length ? (h + (e.shiftKey ? -1 + hits.length : 1)) % hits.length : 0));
              if (e.key === 'Escape') {
                setSearchOpen(false);
                setTerm('');
              }
            }}
          />
          <span className="thread__search-count" aria-live="polite">
            {term.trim().length < 2
              ? ''
              : hits.length === 0
                ? 'Aucun résultat'
                : `${Math.min(hit, hits.length - 1) + 1} sur ${hits.length}`}
          </span>
          <button
            type="button"
            className="thread__tool"
            aria-label="Résultat plus ancien"
            disabled={hits.length < 2}
            onClick={() => setHit((h) => (h + 1) % hits.length)}
          >
            <Icon name="upload" size={16} />
          </button>
          <button
            type="button"
            className="thread__tool"
            aria-label="Résultat plus récent"
            disabled={hits.length < 2}
            onClick={() => setHit((h) => (h - 1 + hits.length) % hits.length)}
          >
            <Icon name="download" size={16} />
          </button>
          {nextBefore && (
            <button type="button" className="link" onClick={() => void loadOlder()}>
              Chercher plus loin
            </button>
          )}
          <button
            type="button"
            className="thread__tool"
            aria-label="Fermer la recherche"
            onClick={() => {
              setSearchOpen(false);
              setTerm('');
            }}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}

      <div
        className="thread__messages"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          if (stickToBottom.current) setNewBelow(0);
        }}
      >
        {nextBefore && (
          <button type="button" className="button thread__older" onClick={() => void loadOlder()}>
            Charger les messages précédents
          </button>
        )}
        {messages.length === 0 && pending.length === 0 && (
          <div className="thread__empty">
            {conversation.peer && <Avatar user={conversation.peer} size={64} />}
            <p>
              {conversation.type === 'GROUP'
                ? `Début du groupe ${conversation.title}.`
                : `Début de votre conversation avec ${conversation.title}.`}
            </p>
            <p className="muted">Les messages sont conservés et synchronisés sur tous vos appareils.</p>
          </div>
        )}
        <ul className="msg-list" aria-label="Messages" aria-live="polite">
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const newDay =
              !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
            const unreadStart =
              readMark !== undefined &&
              m.sender.id !== myId &&
              (readMark === null || m.createdAt > readMark) &&
              (!prev || prev.sender.id === myId || (readMark !== null && prev.createdAt <= readMark));
            const first = newDay || unreadStart || !settings.chat.groupMessages || !isContinuation(prev, m);
            return (
              <Fragment key={m.id}>
                {newDay && (
                  <li className="thread__day" role="separator">
                    <span>{dayLabel(m.createdAt)}</span>
                  </li>
                )}
                {unreadStart && (
                  <li className="thread__unread" role="separator">
                    <span>Nouveaux messages</span>
                  </li>
                )}
                <MessageItem
                  message={m}
                  mine={m.sender.id === myId}
                  canModerate={canModerate}
                  first={first}
                  showSender={conversation.type === 'GROUP'}
                  showTime={settings.chat.showTimestamps}
                  highlight={term.trim().length >= 2 ? term.trim() : undefined}
                  current={m.id === currentHit}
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
                  onCopy={(msg) =>
                    void window.bureau.clipboard.writeText(msg.body ?? '').then(() => setToast('Texte copié'))
                  }
                  onForward={(msg) => setForwarding(msg)}
                />
              </Fragment>
            );
          })}
          {pending.map((p) => (
            <li key={p.clientMessageId} className="msg msg--mine msg--pending" data-testid="pending-message">
              <div className="msg__bubble">
                {p.body && <p className="msg__body">{p.body}</p>}
                {p.attachments?.map((a) => (
                  <p key={a.id} className="msg__body">
                    {a.displayName.endsWith('.weba') ? '🎤 Note vocale' : `📎 ${a.displayName}`}
                  </p>
                ))}
                <p className="msg__meta">
                  {p.status === 'sending' ? (
                    <Ticks status="pending" />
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

      {newBelow > 0 && (
        <button
          type="button"
          className="thread__jump"
          onClick={() => {
            stickToBottom.current = true;
            setNewBelow(0);
            listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
          }}
        >
          <Icon name="download" size={14} />
          {newBelow} nouveau{newBelow > 1 ? 'x' : ''} message{newBelow > 1 ? 's' : ''}
        </button>
      )}
      {toast && (
        <p className="thread__toast" role="status">
          <Icon name="check" size={14} /> {toast}
        </p>
      )}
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
        onVoice={(data) => void sendVoice(data)}
        onVoiceError={setError}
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

      {forwarding && (
        <ForwardDialog
          message={forwarding}
          fromConversationId={conversationId}
          onClose={() => setForwarding(null)}
          onDone={(title) => {
            setForwarding(null);
            setToast(`Message transféré à ${title}`);
          }}
        />
      )}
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

/** Appel en cours dans cette conversation, que je peux rejoindre (groupe : à tout moment). */
function OngoingCallBanner({ call, busy }: { call: Call; busy: boolean }) {
  const { accept } = useCalls();
  const inCall = call.participants.filter((p) => p.status === 'JOINED');
  const names = inCall.map((p) => p.user.fullName.split(' ')[0]);
  const video = call.type === 'VIDEO';
  return (
    <div className="thread__ongoing" role="status" data-testid="ongoing-call">
      <span className="thread__ongoing-icon" aria-hidden="true">
        <Icon name={video ? 'video' : 'phone'} size={18} />
      </span>
      <span className="thread__ongoing-text">
        <strong>{video ? 'Appel vidéo en cours' : 'Appel audio en cours'}</strong>
        <span className="muted">
          {names.length <= 3
            ? names.join(', ')
            : `${names.slice(0, 3).join(', ')} et ${names.length - 3} autres`}
          {' · '}
          {inCall.length} participant{inCall.length > 1 ? 's' : ''}
        </span>
      </span>
      {video && (
        <button
          type="button"
          className="button button--small"
          disabled={busy}
          onClick={() => void accept(call, { audioOnly: true })}
        >
          Rejoindre sans caméra
        </button>
      )}
      <button
        type="button"
        className="button button--small button--primary"
        disabled={busy}
        title={busy ? 'Raccrochez d’abord votre appel en cours' : undefined}
        onClick={() => void accept(call)}
      >
        <Icon name={video ? 'video' : 'phone'} size={15} /> Rejoindre
      </button>
    </div>
  );
}
