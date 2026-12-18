import { VoiceRecorder } from './VoiceRecorder';
import { MESSAGE_MAX_LENGTH, type Message } from '@bureau/shared';
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useSettings } from '../settings/SettingsContext';
import { drafts } from './pins';

const TYPING_REFRESH_MS = 3_000;
const TYPING_IDLE_MS = 4_000;

const EMOJIS = [
  '😀',
  '😄',
  '😁',
  '😉',
  '😊',
  '😍',
  '🤗',
  '🤔',
  '😅',
  '😂',
  '🙂',
  '😎',
  '😢',
  '😮',
  '😴',
  '🙄',
  '👍',
  '👎',
  '👏',
  '🙏',
  '💪',
  '👋',
  '🤝',
  '✌️',
  '❤️',
  '🔥',
  '🎉',
  '✅',
  '❌',
  '⚠️',
  '💡',
  '📌',
  '📎',
  '📅',
  '⏰',
  '☕',
];

interface Props {
  conversationId: string;
  replyTo: Message | null;
  editing: Message | null;
  onCancelContext(): void;
  onSend(body: string): void;
  onSaveEdit(message: Message, body: string): void;
  /** Joindre un fichier (choisi dans la boîte de dialogue native du système). */
  onAttach(): void;
  /** Note vocale enregistrée (WebM audio). */
  onVoice(data: Uint8Array): void;
  onVoiceError(message: string): void;
}

/**
 * Zone de saisie. Selon les préférences : Entrée ou Ctrl+Entrée envoie, « en train d'écrire »
 * partagé ou non, brouillon conservé par conversation. Échap annule une réponse ou une modification.
 */
export function Composer({
  conversationId,
  replyTo,
  editing,
  onCancelContext,
  onSend,
  onSaveEdit,
  onAttach,
  onVoice,
  onVoiceError,
}: Props) {
  const [voice, setVoice] = useState(false);
  const { settings } = useSettings();
  const { enterToSend, shareTyping, keepDrafts } = settings.chat;
  const [text, setText] = useState(() => (keepDrafts ? drafts.get(conversationId) : ''));
  const [emojis, setEmojis] = useState(false);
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
    if (editing) setText(editing.body ?? '');
    input.current?.focus();
  }, [editing]);

  useEffect(() => {
    input.current?.focus();
  }, [replyTo]);

  // Brouillon : enregistré à chaque frappe (hors modification d'un message existant).
  useEffect(() => {
    if (keepDrafts && !editing) drafts.set(conversationId, text);
  }, [text, conversationId, keepDrafts, editing]);

  // Hauteur ajustée au contenu (jusqu'à 8 lignes environ).
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  // Changement de conversation ou démontage : on signale l'arrêt de la saisie.
  useEffect(() => () => stopTyping(), [conversationId]);

  function onChange(value: string) {
    setText(value);
    if (editing || !shareTyping) return;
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
    if (!editing) drafts.set(conversationId, '');
    setEmojis(false);
    stopTyping();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    const sendKey = enterToSend ? !e.shiftKey && !e.ctrlKey : e.ctrlKey || e.metaKey;
    if (e.key === 'Enter' && sendKey) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape' && (replyTo || editing)) {
      onCancelContext();
      if (editing) setText('');
    } else if (e.key === 'ArrowUp' && !text && !editing) {
      // Flèche haut dans un champ vide : modifier mon dernier message (comme dans la plupart des messageries).
      input.current?.dispatchEvent(new CustomEvent('bureau:edit-last', { bubbles: true }));
    }
  }

  function insert(emoji: string) {
    const el = input.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }

  const context = editing
    ? 'Modification du message'
    : replyTo
      ? `Réponse à ${replyTo.sender.fullName}`
      : null;
  const remaining = MESSAGE_MAX_LENGTH - text.length;

  return (
    <div className="composer">
      {context && (
        <div className="composer__context">
          <Icon name={editing ? 'edit' : 'reply'} size={16} />
          <span className="composer__context-text">
            <strong>{context}</strong>
            {replyTo && !editing && <span className="muted">{replyTo.body?.slice(0, 120)}</span>}
          </span>
          <button
            type="button"
            className="composer__icon"
            aria-label="Annuler"
            title="Annuler (Échap)"
            onClick={() => {
              onCancelContext();
              if (editing) setText('');
            }}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {emojis && (
        <div className="composer__emojis" role="group" aria-label="Insérer un emoji">
          {EMOJIS.map((e) => (
            <button key={e} type="button" onClick={() => insert(e)}>
              {e}
            </button>
          ))}
        </div>
      )}
      {voice ? (
        <VoiceRecorder
          deviceId={settings.calls.microphoneId}
          onSend={(data) => {
            setVoice(false);
            onVoice(data);
          }}
          onCancel={() => setVoice(false)}
          onError={onVoiceError}
        />
      ) : (
        <div className="composer__row">
          {!editing && (
            <button
              type="button"
              className="composer__icon"
              onClick={onAttach}
              aria-label="Joindre"
              title="Joindre un fichier"
            >
              <Icon name="paperclip" size={18} />
            </button>
          )}
          <button
            type="button"
            className="composer__icon"
            aria-label="Emojis"
            title="Emojis"
            aria-expanded={emojis}
            onClick={() => setEmojis((v) => !v)}
          >
            <Icon name="smile" size={18} />
          </button>
          <textarea
            ref={input}
            aria-label="Message"
            placeholder={
              enterToSend
                ? 'Écrire un message… (Maj+Entrée pour aller à la ligne)'
                : 'Écrire un message… (Ctrl+Entrée pour envoyer)'
            }
            rows={1}
            maxLength={MESSAGE_MAX_LENGTH}
            value={text}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            onBlur={stopTyping}
          />
          {remaining < 200 && (
            <span className={`composer__count ${remaining < 20 ? 'composer__count--low' : ''}`}>
              {remaining}
            </span>
          )}
          {!editing && !text.trim() ? (
            // Zone vide : le bouton d'envoi devient le micro (note vocale).
            <button
              type="button"
              className="composer__send"
              onClick={() => setVoice(true)}
              aria-label="Enregistrer une note vocale"
              title="Note vocale"
            >
              <Icon name="mic" size={18} />
            </button>
          ) : (
            <button
              type="button"
              className="composer__send"
              onClick={submit}
              disabled={!text.trim()}
              aria-label={editing ? 'Enregistrer' : 'Envoyer'}
              title={editing ? 'Enregistrer la modification' : 'Envoyer'}
            >
              <Icon name={editing ? 'check' : 'send'} size={18} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
