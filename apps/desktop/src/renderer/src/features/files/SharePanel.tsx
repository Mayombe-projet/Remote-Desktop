import type { ConversationSummary, FileInfo, FileLinkInfo, FilePermissionInfo } from '@bureau/shared';
import { useCallback, useEffect, useState } from 'react';
import { UserPicker } from '../chat/UserPicker';

const DURATIONS = [
  { hours: 1, label: '1 heure' },
  { hours: 24, label: '24 heures' },
  { hours: 72, label: '3 jours' },
  { hours: 168, label: '7 jours' },
];

interface Props {
  file: FileInfo;
  onClose(): void;
}

/** Partage d'un fichier : personnes, conversations, liens temporaires. */
export function SharePanel({ file, onClose }: Props) {
  const [permissions, setPermissions] = useState<FilePermissionInfo[]>([]);
  const [links, setLinks] = useState<FileLinkInfo[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState('');
  const [hours, setHours] = useState(24);
  const [maxDownloads, setMaxDownloads] = useState('');
  const [newLink, setNewLink] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const reload = useCallback(async () => {
    const [p, l] = await Promise.all([
      window.bureau.files.permissions(file.id),
      window.bureau.files.links(file.id),
    ]);
    if (p.ok) setPermissions(p.data);
    if (l.ok) setLinks(l.data);
  }, [file.id]);

  useEffect(() => {
    void reload();
    void window.bureau.conversations.list().then((r) => r.ok && setConversations(r.data));
  }, [reload]);

  async function act(action: Promise<{ ok: boolean; error?: { message: string } }>, ok?: string) {
    const r = await action;
    setMessage(
      r.ok ? (ok ? { kind: 'ok', text: ok } : null) : { kind: 'error', text: r.error?.message ?? 'Erreur' },
    );
    await reload();
  }

  async function createLink() {
    const max = maxDownloads ? Number(maxDownloads) : undefined;
    const r = await window.bureau.files.createLink(file.id, hours, max);
    if (!r.ok) return setMessage({ kind: 'error', text: r.error.message });
    setNewLink(r.data.url);
    setMessage(null);
    await reload();
  }

  const active = links.filter((l) => !l.revoked && new Date(l.expiresAt) > new Date());

  return (
    <section className="side-panel" role="dialog" aria-modal="false" aria-labelledby="share-title">
      <header className="side-panel__head">
        <h2 id="share-title">Partager « {file.displayName} »</h2>
        <button type="button" className="link" onClick={onClose}>
          Fermer
        </button>
      </header>

      <UserPicker
        label="Partager avec une personne"
        excludeIds={permissions.flatMap((p) => (p.user ? [p.user.id] : []))}
        onPick={(u) =>
          void act(window.bureau.files.share(file.id, { userId: u.id }), `Partagé avec ${u.fullName}.`)
        }
      />

      <div className="text-field">
        <label htmlFor="share-conversation">Partager avec une conversation</label>
        <div className="inline-form">
          <select
            id="share-conversation"
            value={conversationId}
            onChange={(e) => setConversationId(e.target.value)}
          >
            <option value="">Choisir…</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button"
            disabled={!conversationId}
            onClick={() =>
              void act(
                window.bureau.files.share(file.id, { conversationId }),
                'Partagé avec la conversation.',
              )
            }
          >
            Partager
          </button>
        </div>
      </div>

      <h3>Accès accordés</h3>
      {permissions.length === 0 ? (
        <p className="muted">Personne d'autre n'a accès à ce fichier (hors pièces jointes de messages).</p>
      ) : (
        <ul className="member-list">
          {permissions.map((p) => (
            <li key={p.id} className="member-list__item">
              <span>{p.user ? p.user.fullName : `Conversation : ${p.conversation?.title ?? ''}`}</span>
              <button
                type="button"
                className="link link--danger"
                onClick={() => void act(window.bureau.files.unshare(file.id, p.id))}
              >
                Retirer
              </button>
            </li>
          ))}
        </ul>
      )}

      <h3>Lien temporaire</h3>
      <p className="text-field__hint">
        Toute personne disposant du lien peut télécharger le fichier, jusqu'à son expiration.
      </p>
      <div className="inline-form">
        <select
          aria-label="Durée de validité"
          value={hours}
          onChange={(e) => setHours(Number(e.target.value))}
        >
          {DURATIONS.map((d) => (
            <option key={d.hours} value={d.hours}>
              {d.label}
            </option>
          ))}
        </select>
        <input
          aria-label="Téléchargements maximum (facultatif)"
          type="number"
          min={1}
          max={1000}
          placeholder="Téléch. max"
          value={maxDownloads}
          onChange={(e) => setMaxDownloads(e.target.value)}
        />
        <button type="button" className="button" onClick={() => void createLink()}>
          Créer
        </button>
      </div>
      {newLink && (
        <div className="notice" role="status">
          <p className="link-box" data-testid="new-link">
            {newLink}
          </p>
          <button
            type="button"
            className="button"
            onClick={() =>
              void window.bureau.clipboard
                .writeText(newLink)
                .then(() => setMessage({ kind: 'ok', text: 'Lien copié.' }))
            }
          >
            Copier le lien
          </button>
          <p className="text-field__hint">Ce lien ne sera plus affiché : copiez-le maintenant.</p>
        </div>
      )}
      {active.length > 0 && (
        <ul className="member-list">
          {active.map((l) => (
            <li key={l.id} className="member-list__item">
              <span>
                Expire le{' '}
                {new Date(l.expiresAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
                <br />
                <span className="muted">
                  {l.downloadCount} téléchargement(s){l.maxDownloads ? ` sur ${l.maxDownloads}` : ''}
                </span>
              </span>
              <button
                type="button"
                className="link link--danger"
                onClick={() => void act(window.bureau.files.revokeLink(file.id, l.id))}
              >
                Révoquer
              </button>
            </li>
          ))}
        </ul>
      )}

      {message && (
        <p
          className={message.kind === 'ok' ? 'notice' : 'form__error'}
          role={message.kind === 'ok' ? 'status' : 'alert'}
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
