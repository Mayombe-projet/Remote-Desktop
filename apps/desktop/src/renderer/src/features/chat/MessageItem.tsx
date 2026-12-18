import { type DeliveryStatus, type Message, REACTIONS, type Reaction } from '@bureau/shared';
import { useState } from 'react';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';
import { AttachmentCard } from '../files/AttachmentCard';
import { isVoiceNote, VoiceNote } from './VoiceNote';
import { clockTime } from './chat-state';

const STATUS_LABEL: Record<DeliveryStatus, string> = {
  sent: 'Envoyé',
  delivered: 'Reçu',
  read: 'Lu',
};

/**
 * Accusés façon messagerie mobile : ✓ envoyé (serveur), ✓✓ reçu (appareil du destinataire),
 * ✓✓ colorés lu. Le libellé reste lisible par les lecteurs d'écran.
 */
export function Ticks({ status }: { status: DeliveryStatus | 'pending' }) {
  const label = status === 'pending' ? 'Envoi en cours' : STATUS_LABEL[status];
  return (
    <span
      className={`msg__status msg__status--${status}`}
      data-testid={status === 'pending' ? undefined : 'message-status'}
      title={label}
    >
      <svg viewBox="0 0 16 11" width="16" height="11" aria-hidden="true" focusable="false">
        {status === 'pending' ? (
          <g fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
            <circle cx="8" cy="5.5" r="4.3" />
            <path d="M8 3.2v2.4l1.5 1" />
          </g>
        ) : (
          <g
            fill="none"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {/* Coches serrées : la seconde, décalée de 3,5 px, n'a que sa grande branche visible. */}
            <path d={status === 'sent' ? 'M3.6 5.9 6.2 8.4 12 2.2' : 'M1.2 5.9 3.8 8.4 9.6 2.2'} />
            {status !== 'sent' && <path d="M6.6 7.9 7.3 8.4 13.1 2.2" />}
          </g>
        )}
      </svg>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Les quatre réactions proposées d'un clic, sans ouvrir le sélecteur complet. */
const QUICK: Reaction[] = ['👍', '❤️', '😂', '✅'];

interface Props {
  message: Message;
  mine: boolean;
  canModerate: boolean;
  status: DeliveryStatus | null;
  /** Premier message d'une suite du même auteur : nom et avatar affichés. */
  first: boolean;
  /** Afficher le nom de l'auteur (groupes). */
  showSender: boolean;
  showTime: boolean;
  /** Terme recherché à surligner. */
  highlight?: string;
  current?: boolean;
  onReply(message: Message): void;
  onEdit(message: Message): void;
  onDelete(message: Message): void;
  onReact(message: Message, emoji: Reaction, add: boolean): void;
  onForward(message: Message): void;
  onCopy(message: Message): void;
}

function Highlighted({ text, term }: { text: string; term?: string }) {
  if (!term) return <>{text}</>;
  const lower = text.toLocaleLowerCase('fr');
  const t = term.toLocaleLowerCase('fr');
  const parts: React.ReactNode[] = [];
  let i = 0;
  for (let at = lower.indexOf(t); at !== -1; at = lower.indexOf(t, i)) {
    parts.push(text.slice(i, at), <mark key={at}>{text.slice(at, at + t.length)}</mark>);
    i = at + t.length;
  }
  parts.push(text.slice(i));
  return <>{parts}</>;
}

/** Liens http(s) cliquables ; ils s'ouvrent dans le navigateur du système. */
function Body({ text, term }: { text: string; term?: string }) {
  const pieces = text.split(/(https:\/\/[^\s<>"]+)/g);
  return (
    <>
      {pieces.map((p, i) =>
        i % 2 === 1 ? (
          <a key={i} href={p} target="_blank" rel="noreferrer noopener">
            {p}
          </a>
        ) : (
          <Highlighted key={i} text={p} term={term} />
        ),
      )}
    </>
  );
}

export function MessageItem({
  message,
  mine,
  canModerate,
  status,
  first,
  showSender,
  showTime,
  highlight,
  current,
  onReply,
  onEdit,
  onDelete,
  onReact,
  onForward,
  onCopy,
}: Props) {
  const [picker, setPicker] = useState(false);
  const deleted = message.deletedAt !== null;
  const emojiOnly =
    !!message.body &&
    /^\p{Extended_Pictographic}(\u200d?\p{Extended_Pictographic}|\uFE0F){0,6}$/u.test(message.body.trim()) &&
    message.body.trim().length <= 12;
  const react = (emoji: Reaction) => {
    setPicker(false);
    const already = message.reactions.some((r) => r.emoji === emoji && r.mine);
    onReact(message, emoji, !already);
  };

  return (
    <li
      className={`msg ${mine ? 'msg--mine' : ''} ${first ? 'msg--first' : 'msg--cont'} ${current ? 'msg--current' : ''}`}
      data-testid="message"
      data-message-id={message.id}
    >
      {!mine && (
        <span className="msg__avatar" aria-hidden="true">
          {first && <Avatar user={message.sender} size={30} />}
        </span>
      )}
      <div className="msg__col">
        {first && showSender && !mine && <p className="msg__sender">{message.sender.fullName}</p>}
        <div className={`msg__bubble ${emojiOnly && !deleted ? 'msg__bubble--emoji' : ''}`}>
          {message.replyTo && (
            <p className="msg__reply">
              <strong>{message.replyTo.senderName}</strong>
              <span>{message.replyTo.excerpt ?? 'message supprimé'}</span>
            </p>
          )}
          {deleted ? (
            <p className="msg__body msg__body--deleted">Message supprimé</p>
          ) : (
            <>
              {message.body && (
                <p className="msg__body">
                  <Body text={message.body} term={highlight} />
                </p>
              )}
              {message.attachments.map((a) =>
                isVoiceNote(a) ? (
                  <VoiceNote key={a.id} attachment={a} />
                ) : (
                  <AttachmentCard key={a.id} attachment={a} />
                ),
              )}
            </>
          )}
          <p className={`msg__meta ${showTime ? '' : 'msg__meta--hover'}`}>
            <time dateTime={message.createdAt}>{clockTime(message.createdAt)}</time>
            {message.editedAt && !deleted && <span>modifié</span>}
            {mine && status && <Ticks status={status} />}
          </p>
        </div>

        {!deleted && message.reactions.length > 0 && (
          <div className="msg__reactions">
            {message.reactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                className={`reaction ${r.mine ? 'reaction--mine' : ''}`}
                aria-pressed={r.mine}
                aria-label={`${r.emoji} ${r.count}`}
                onClick={() => onReact(message, r.emoji, !r.mine)}
              >
                {r.emoji} {r.count}
              </button>
            ))}
          </div>
        )}

        {picker && (
          <div className="reaction-picker" role="group" aria-label="Choisir une réaction">
            {REACTIONS.map((emoji) => (
              <button key={emoji} type="button" onClick={() => react(emoji)}>
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>

      {!deleted && (
        <div className="msg__actions" role="toolbar" aria-label="Actions sur le message">
          {QUICK.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="msg__quick"
              aria-label={`Réaction ${emoji}`}
              onClick={() => react(emoji)}
            >
              {emoji}
            </button>
          ))}
          <button
            type="button"
            className="msg__tool"
            aria-label="Réagir"
            title="Toutes les réactions"
            aria-expanded={picker}
            onClick={() => setPicker((v) => !v)}
          >
            <Icon name="smile" size={16} />
          </button>
          <button
            type="button"
            className="msg__tool"
            aria-label="Répondre"
            title="Répondre"
            onClick={() => onReply(message)}
          >
            <Icon name="reply" size={16} />
          </button>
          {message.body && (
            <button
              type="button"
              className="msg__tool"
              aria-label="Copier le texte"
              title="Copier le texte"
              onClick={() => onCopy(message)}
            >
              <Icon name="copy" size={16} />
            </button>
          )}
          <button
            type="button"
            className="msg__tool"
            aria-label="Transférer"
            title="Transférer"
            onClick={() => onForward(message)}
          >
            <Icon name="forward" size={16} />
          </button>
          {mine && message.body !== null && (
            <button
              type="button"
              className="msg__tool"
              aria-label="Modifier"
              title="Modifier"
              onClick={() => onEdit(message)}
            >
              <Icon name="edit" size={16} />
            </button>
          )}
          {(mine || canModerate) && (
            <button
              type="button"
              className="msg__tool msg__tool--danger"
              aria-label="Supprimer"
              title="Supprimer pour tout le monde"
              onClick={() => onDelete(message)}
            >
              <Icon name="trash" size={16} />
            </button>
          )}
        </div>
      )}
    </li>
  );
}
