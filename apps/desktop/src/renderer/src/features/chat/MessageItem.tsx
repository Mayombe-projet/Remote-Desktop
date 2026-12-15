import { type DeliveryStatus, type Message, REACTIONS, type Reaction } from '@bureau/shared';
import { useState } from 'react';
import { AttachmentCard } from '../files/AttachmentCard';
import { formatTime } from './chat-state';

const STATUS_LABEL: Record<DeliveryStatus, string> = {
  sent: '✓ Envoyé',
  delivered: '✓✓ Reçu',
  read: '✓✓ Lu',
};

interface Props {
  message: Message;
  mine: boolean;
  canModerate: boolean;
  status: DeliveryStatus | null;
  showSender: boolean;
  onReply(message: Message): void;
  onEdit(message: Message): void;
  onDelete(message: Message): void;
  onReact(message: Message, emoji: Reaction, add: boolean): void;
}

export function MessageItem({
  message,
  mine,
  canModerate,
  status,
  showSender,
  onReply,
  onEdit,
  onDelete,
  onReact,
}: Props) {
  const [picker, setPicker] = useState(false);
  const deleted = message.deletedAt !== null;

  return (
    <li className={`msg ${mine ? 'msg--mine' : ''}`} data-testid="message" data-message-id={message.id}>
      <div className="msg__bubble">
        {showSender && !mine && <p className="msg__sender">{message.sender.fullName}</p>}
        {message.replyTo && (
          <p className="msg__reply">
            <strong>{message.replyTo.senderName}</strong> — {message.replyTo.excerpt ?? 'message supprimé'}
          </p>
        )}
        {deleted ? (
          <p className="msg__body msg__body--deleted">Message supprimé</p>
        ) : (
          <>
            {message.body && <p className="msg__body">{message.body}</p>}
            {message.attachments.map((a) => (
              <AttachmentCard key={a.id} attachment={a} />
            ))}
          </>
        )}
        <p className="msg__meta">
          {formatTime(message.createdAt)}
          {message.editedAt && !deleted && ' · modifié'}
          {mine && status && (
            <span className={`msg__status msg__status--${status}`} data-testid="message-status">
              {' · '}
              {STATUS_LABEL[status]}
            </span>
          )}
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

      {!deleted && (
        <div className="msg__actions">
          <button type="button" className="link" onClick={() => setPicker((v) => !v)} aria-expanded={picker}>
            Réagir
          </button>
          <button type="button" className="link" onClick={() => onReply(message)}>
            Répondre
          </button>
          {mine && (
            <button type="button" className="link" onClick={() => onEdit(message)}>
              Modifier
            </button>
          )}
          {(mine || canModerate) && (
            <button type="button" className="link link--danger" onClick={() => onDelete(message)}>
              Supprimer
            </button>
          )}
        </div>
      )}
      {picker && (
        <div className="reaction-picker" role="group" aria-label="Choisir une réaction">
          {REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => {
                setPicker(false);
                const already = message.reactions.some((r) => r.emoji === emoji && r.mine);
                onReact(message, emoji, !already);
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}
