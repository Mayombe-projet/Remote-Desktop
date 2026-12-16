import type { Message } from '@bureau/shared';
import { useEffect, useRef, useState } from 'react';
import { useNavigation } from '../../app/NavigationContext';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';
import { excerpt } from './chat-state';

interface Props {
  message: Message;
  fromConversationId: string;
  onClose(): void;
  onDone(title: string): void;
}

/** Transfert d'un message (texte et pièces jointes) vers une autre conversation. */
export function ForwardDialog({ message, fromConversationId, onClose, onDone }: Props) {
  const { conversations } = useNavigation();
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const q = query.trim().toLocaleLowerCase('fr');
  const targets = (conversations ?? []).filter(
    (c) => c.id !== fromConversationId && (!q || c.title.toLocaleLowerCase('fr').includes(q)),
  );

  async function forward(conversationId: string, title: string) {
    setSending(conversationId);
    setError(null);
    const r = await window.bureau.messages.send(conversationId, {
      clientMessageId: crypto.randomUUID(),
      body: message.body ?? '',
      ...(message.attachments.length
        ? { attachmentFileIds: message.attachments.filter((a) => a.available).map((a) => a.id) }
        : {}),
    });
    setSending(null);
    if (r.ok) onDone(title);
    else setError(r.error.message);
  }

  return (
    <dialog
      ref={ref}
      className="forward"
      aria-labelledby="forward-title"
      onClose={onClose}
      onCancel={onClose}
    >
      <header className="forward__head">
        <h2 id="forward-title">Transférer le message</h2>
        <button type="button" className="composer__icon" aria-label="Fermer" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <blockquote className="forward__preview">{excerpt(message, 160)}</blockquote>
      <input
        className="forward__search"
        type="search"
        placeholder="Chercher une conversation"
        aria-label="Chercher une conversation"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoFocus
      />
      <ul className="forward__list">
        {targets.length === 0 && <li className="muted forward__none">Aucune autre conversation.</li>}
        {targets.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              className="forward__item"
              disabled={sending !== null}
              onClick={() => void forward(c.id, c.title)}
            >
              {c.peer ? (
                <Avatar user={c.peer} size={32} />
              ) : (
                <span className="conv-item__group forward__group" aria-hidden="true">
                  <Icon name="users" size={16} />
                </span>
              )}
              <span>{c.title}</span>
              <span className="forward__send">{sending === c.id ? 'Envoi…' : 'Envoyer'}</span>
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
    </dialog>
  );
}
