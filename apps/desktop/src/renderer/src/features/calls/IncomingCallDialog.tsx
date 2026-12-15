import { useCalls } from './CallContext';
import { Avatar } from '../../components/Avatar';

/** Appels entrants : fenêtre non bloquante, accepter ou refuser. */
export function IncomingCallDialog() {
  const { incoming, accept, reject } = useCalls();
  const call = incoming[0];
  if (!call) return null;
  return (
    <div
      className="incoming"
      role="alertdialog"
      aria-labelledby="incoming-title"
      aria-describedby="incoming-desc"
      data-testid="incoming-call"
    >
      <p className="incoming__kind">
        {call.type === 'VIDEO' ? 'Appel vidéo entrant' : 'Appel audio entrant'}
      </p>
      <Avatar user={call.initiator} size={64} className="incoming__avatar" />
      <h2 id="incoming-title">{call.initiator.fullName}</h2>
      <p id="incoming-desc" className="muted">
        {call.title !== call.initiator.fullName ? call.title : 'vous appelle'}
      </p>
      <div className="incoming__actions">
        <button type="button" className="button button--danger" onClick={() => void reject(call)}>
          Refuser
        </button>
        <button type="button" className="button button--accept" onClick={() => void accept(call)} autoFocus>
          Accepter
        </button>
      </div>
    </div>
  );
}
