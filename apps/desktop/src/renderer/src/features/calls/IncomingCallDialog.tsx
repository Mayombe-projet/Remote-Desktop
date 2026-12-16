import { useEffect, useState } from 'react';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';
import { useCalls } from './CallContext';

const QUICK_REPLIES = [
  'Je ne peux pas répondre, je vous rappelle.',
  'Je suis en réunion, écrivez-moi.',
  'Je vous rappelle dans 5 minutes.',
];

/** Appels entrants : carte non bloquante, accepter (avec ou sans vidéo), refuser, ou répondre par écrit. */
export function IncomingCallDialog() {
  const { incoming, accept, reject, rejectWithMessage } = useCalls();
  const [replies, setReplies] = useState(false);
  const call = incoming[0];
  useEffect(() => setReplies(false), [call?.id]);
  if (!call) return null;
  const group = call.title !== call.initiator.fullName;
  return (
    <div
      className="incoming"
      role="alertdialog"
      aria-labelledby="incoming-title"
      aria-describedby="incoming-desc"
      data-testid="incoming-call"
    >
      <div className="incoming__who">
        <span className="incoming__ring" aria-hidden="true">
          <Avatar user={call.initiator} size={56} className="incoming__avatar" />
        </span>
        <div>
          <p className="incoming__kind">
            <Icon name={call.type === 'VIDEO' ? 'video' : 'phone'} size={14} />
            {call.type === 'VIDEO' ? 'Appel vidéo entrant' : 'Appel audio entrant'}
          </p>
          <h2 id="incoming-title">{call.initiator.fullName}</h2>
          <p id="incoming-desc" className="incoming__desc">
            {group ? `dans ${call.title}` : 'vous appelle'}
            {incoming.length > 1 &&
              ` · ${incoming.length - 1} autre${incoming.length > 2 ? 's' : ''} en attente`}
          </p>
        </div>
      </div>

      {replies ? (
        <ul className="incoming__replies" aria-label="Réponses rapides">
          {QUICK_REPLIES.map((text) => (
            <li key={text}>
              <button type="button" onClick={() => void rejectWithMessage(call, text)}>
                {text}
              </button>
            </li>
          ))}
          <li>
            <button type="button" className="incoming__back" onClick={() => setReplies(false)}>
              Retour
            </button>
          </li>
        </ul>
      ) : (
        <div className="incoming__actions">
          <button
            type="button"
            className="incoming__round incoming__round--decline"
            aria-label="Refuser"
            title="Refuser"
            onClick={() => void reject(call)}
          >
            <Icon name="hangup" size={20} />
          </button>
          {call.conversationId && (
            <button
              type="button"
              className="incoming__round"
              aria-label="Refuser avec un message"
              title="Refuser avec un message"
              onClick={() => setReplies(true)}
            >
              <Icon name="chat" size={18} />
            </button>
          )}
          {call.type === 'VIDEO' && (
            <button
              type="button"
              className="incoming__round"
              aria-label="Répondre sans vidéo"
              title="Répondre sans vidéo"
              onClick={() => void accept(call, { audioOnly: true })}
            >
              <Icon name="phone" size={18} />
            </button>
          )}
          <button type="button" className="incoming__accept" onClick={() => void accept(call)} autoFocus>
            <Icon name={call.type === 'VIDEO' ? 'video' : 'phone'} size={18} />
            Accepter
          </button>
        </div>
      )}
    </div>
  );
}
