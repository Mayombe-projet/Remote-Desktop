import type { ConversationDetail, MemberRole } from '@bureau/shared';
import { type FormEvent, useState } from 'react';
import { TextField } from '../../components/TextField';
import { UserPicker } from './UserPicker';
import { Avatar } from '../../components/Avatar';

const ROLE_LABEL: Record<MemberRole, string> = {
  OWNER: 'Propriétaire',
  ADMIN: 'Administrateur',
  MEMBER: 'Membre',
};
const RANK: Record<MemberRole, number> = { MEMBER: 0, ADMIN: 1, OWNER: 2 };

interface Props {
  conversation: ConversationDetail;
  myId: string;
  onChanged(conversation: ConversationDetail): void;
  /** Le groupe a été quitté ou supprimé. */
  onGone(): void;
  onClose(): void;
}

/** Gestion d'un groupe ; les actions proposées dépendent du rôle (le serveur revérifie tout). */
export function GroupPanel({ conversation, myId, onChanged, onGone, onClose }: Props) {
  const isAdmin = RANK[conversation.myRole] >= RANK.ADMIN;
  const isOwner = conversation.myRole === 'OWNER';
  const [title, setTitle] = useState(conversation.title);
  const [description, setDescription] = useState(conversation.description ?? '');
  const [error, setError] = useState<string | null>(null);
  const id = conversation.id;

  async function act<T>(
    action: Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>,
    then?: (data: T) => void,
  ) {
    setError(null);
    const r = await action;
    if (!r.ok) return setError(r.error.message);
    then?.(r.data);
  }

  function save(e: FormEvent) {
    e.preventDefault();
    void act(window.bureau.conversations.update(id, { title, description }), onChanged);
  }

  return (
    <section className="side-panel" role="dialog" aria-modal="false" aria-labelledby="group-panel-title">
      <header className="side-panel__head">
        <h2 id="group-panel-title">Gérer le groupe</h2>
        <button type="button" className="link" onClick={onClose}>
          Fermer
        </button>
      </header>

      {isAdmin && (
        <form className="form" onSubmit={save} noValidate>
          <TextField
            label="Titre"
            name="title"
            value={title}
            maxLength={100}
            onChange={(e) => setTitle(e.target.value)}
          />
          <TextField
            label="Description"
            name="description"
            value={description}
            maxLength={500}
            onChange={(e) => setDescription(e.target.value)}
          />
          <button className="button" type="submit">
            Enregistrer
          </button>
        </form>
      )}

      <h3>Membres ({conversation.members.length})</h3>
      <ul className="member-list">
        {conversation.members.map((m) => {
          const self = m.user.id === myId;
          const canRemove = !self && RANK[conversation.myRole] > RANK[m.role];
          return (
            <li key={m.user.id} className="member-list__item">
              <Avatar user={m.user} size={32} />
              <span className="member-list__who">
                <strong>{m.user.fullName}</strong> {self && <span className="muted">(vous)</span>}
                <br />
                <span className="muted">{ROLE_LABEL[m.role]}</span>
              </span>
              <span className="member-list__actions">
                {isOwner && !self && m.role !== 'OWNER' && (
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      void act(
                        window.bureau.conversations.setRole(
                          id,
                          m.user.id,
                          m.role === 'ADMIN' ? 'MEMBER' : 'ADMIN',
                        ),
                        onChanged,
                      )
                    }
                  >
                    {m.role === 'ADMIN' ? 'Retirer admin' : 'Nommer admin'}
                  </button>
                )}
                {canRemove && (
                  <button
                    type="button"
                    className="link link--danger"
                    onClick={() =>
                      void act(
                        window.bureau.conversations.removeMember(id, m.user.id),
                        () => void window.bureau.conversations.get(id).then((r) => r.ok && onChanged(r.data)),
                      )
                    }
                  >
                    Retirer
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>

      {isAdmin && (
        <UserPicker
          label="Ajouter un membre"
          excludeIds={conversation.members.map((m) => m.user.id)}
          onPick={(u) => void act(window.bureau.conversations.addMembers(id, [u.id]), onChanged)}
        />
      )}

      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      <div className="side-panel__danger">
        <button
          type="button"
          className="button button--danger"
          onClick={() => {
            const note = isOwner ? ' La propriété sera transmise à un autre membre.' : '';
            if (window.confirm(`Quitter « ${conversation.title} » ?${note}`)) {
              void act(window.bureau.conversations.removeMember(id, myId), onGone);
            }
          }}
        >
          Quitter le groupe
        </button>
        {isOwner && (
          <button
            type="button"
            className="button button--danger"
            onClick={() => {
              if (
                window.confirm(`Supprimer définitivement « ${conversation.title} » pour tous les membres ?`)
              ) {
                void act(window.bureau.conversations.remove(id), onGone);
              }
            }}
          >
            Supprimer le groupe
          </button>
        )}
      </div>
    </section>
  );
}
