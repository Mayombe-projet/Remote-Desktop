import type { ConversationDetail, UserSummary } from '@bureau/shared';
import { type FormEvent, useState } from 'react';
import { TextField } from '../../components/TextField';
import { UserPicker } from './UserPicker';

interface Props {
  onCreated(conversation: ConversationDetail): void;
  onClose(): void;
}

/** Création d'une conversation privée (un clic sur une personne) ou d'un groupe. */
export function NewConversationPanel({ onCreated, onClose }: Props) {
  const [mode, setMode] = useState<'direct' | 'group'>('direct');
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<UserSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function openDirect(user: UserSummary) {
    setPending(true);
    const r = await window.bureau.conversations.create({ type: 'DIRECT', userId: user.id });
    setPending(false);
    if (!r.ok) return setError(r.error.message);
    onCreated(r.data);
  }

  async function createGroup(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return setError('Donnez un titre au groupe.');
    setPending(true);
    const r = await window.bureau.conversations.create({
      type: 'GROUP',
      title: title.trim(),
      memberIds: members.map((m) => m.id),
    });
    setPending(false);
    if (!r.ok) return setError(r.error.message);
    onCreated(r.data);
  }

  return (
    <section className="side-panel" role="dialog" aria-modal="false" aria-labelledby="new-conv-title">
      <header className="side-panel__head">
        <h2 id="new-conv-title">Nouvelle conversation</h2>
        <button type="button" className="link" onClick={onClose}>
          Fermer
        </button>
      </header>
      <div className="segmented" role="tablist" aria-label="Type de conversation">
        <button type="button" role="tab" aria-selected={mode === 'direct'} onClick={() => setMode('direct')}>
          Privée
        </button>
        <button type="button" role="tab" aria-selected={mode === 'group'} onClick={() => setMode('group')}>
          Groupe
        </button>
      </div>

      {mode === 'direct' ? (
        <UserPicker label="Avec qui ?" onPick={(u) => void openDirect(u)} />
      ) : (
        <form className="form" onSubmit={createGroup} noValidate>
          <TextField
            label="Titre du groupe"
            name="title"
            value={title}
            maxLength={100}
            onChange={(e) => setTitle(e.target.value)}
          />
          <UserPicker
            label="Ajouter des membres"
            excludeIds={members.map((m) => m.id)}
            onPick={(u) => setMembers((list) => [...list, u])}
          />
          {members.length > 0 && (
            <ul className="chips" aria-label="Membres sélectionnés">
              {members.map((m) => (
                <li key={m.id} className="chip">
                  {m.fullName}
                  <button
                    type="button"
                    className="chip__remove"
                    aria-label={`Retirer ${m.fullName}`}
                    onClick={() => setMembers((list) => list.filter((x) => x.id !== m.id))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button className="button button--primary" type="submit" disabled={pending}>
            Créer le groupe
          </button>
        </form>
      )}
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
