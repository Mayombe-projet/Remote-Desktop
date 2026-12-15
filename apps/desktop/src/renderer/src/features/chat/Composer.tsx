import { MESSAGE_MAX_LENGTH, type Message } from '@bureau/shared';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';

const TYPING_REFRESH_MS = 3_000;
const TYPING_IDLE_MS = 4_000;

interface Props {
  conversationId: string;
  replyTo: Message | null;
  editing: Message | null;
  onCancelContext(): void;
  onSend(body: string): void;
  onSaveEdit(message: Message, body: string): void;
  /** Joindre un fichier (choisi dans la boîte de dialogue native du système). */
  onAttach(): void;
}

/**
 * Zone de saisie : Entrée envoie, Maj+Entrée insère un retour à la ligne, Échap annule une réponse ou
 * une modification. Signale « en train d'écrire » au plus toutes les 3 s, et l'arrêt après 4 s d'inactivité.
 */
export function Composer({
  conversationId,
  replyTo,
  editing,
  onCancelContext,
  onSend,
  onSaveEdit,
  onAttach,
}: Props) {
  const [text, setText] = useState('');
  const lastTypingSent = useRef(0);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const stopTyping = () => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = null;
    if (lastTypingSent.current !== 0) {
      lastTypingSent.current = 0;
      void window.bureau.typing.set(conversationId, false);
    }
  };

  useEffect(() => {
    setText(editing?.body ?? '');
    input.current?.focus();
  }, [editing]);

  useEffect(() => {
    input.current?.focus();
  }, [replyTo]);

  // Changement de conversation ou démontage : on signale l'arrêt de la saisie.
  useEffect(() => () => stopTyping(), [conversationId]);

  function onChange(value: string) {
    setText(value);
    if (editing) return;
    if (!value.trim()) return stopTyping();
    const now = Date.now();
    if (now - lastTypingSent.current > TYPING_REFRESH_MS) {
      lastTypingSent.current = now;
      void window.bureau.typing.set(conversationId, true);
    }
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  }

  function submit() {
    const body = text.trim();
    if (!body) return;
    if (editing) onSaveEdit(editing, body);
    else onSend(body);
    setText('');
    stopTyping();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape' && (replyTo || editing)) {
      onCancelContext();
      setText('');
    }
  }

  const context = editing
    ? 'Modification du message'
    : replyTo
      ? `Réponse à ${replyTo.sender.fullName}`
      : null;

  return (
    <div className="composer">
      {context && (
        <div className="composer__context">
          <span>
            <strong>{context}</strong>
            {replyTo && !editing && <span className="muted"> — {replyTo.body?.slice(0, 80)}</span>}
          </span>
          <button
            type="button"
            className="link"
            onClick={() => {
              onCancelContext();
              setText('');
            }}
          >
            Annuler
          </button>
        </div>
      )}
      <div className="composer__row">
        {!editing && (
          <button type="button" className="button" onClick={onAttach} title="Joindre un fichier">
            Joindre
          </button>
        )}
        <textarea
          ref={input}
          aria-label="Message"
          placeholder="Écrire un message… (Entrée pour envoyer, Maj+Entrée pour aller à la ligne)"
          rows={2}
          maxLength={MESSAGE_MAX_LENGTH}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={stopTyping}
        />
        <button type="button" className="button button--primary" onClick={submit} disabled={!text.trim()}>
          {editing ? 'Enregistrer' : 'Envoyer'}
        </button>
      </div>
    </div>
  );
}
