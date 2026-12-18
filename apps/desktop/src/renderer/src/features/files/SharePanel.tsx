import type { ConversationSummary, FileInfo, FilePermissionInfo, TrustedPerson } from '@bureau/shared';
import { useCallback, useEffect, useState } from 'react';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';
import { TrustedPeople } from '../devices/TrustedPeople';

interface Props {
  file: FileInfo;
  onClose(): void;
}

/**
 * Partage d'un fichier. Jamais public : uniquement avec une personne de confiance (liste propre
 * aux fichiers) ou avec un groupe dont on est membre. Chaque destinataire est notifié.
 */
export function SharePanel({ file, onClose }: Props) {
  const [permissions, setPermissions] = useState<FilePermissionInfo[]>([]);
  const [trusted, setTrusted] = useState<TrustedPerson[] | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState('');
  const [managing, setManaging] = useState(false);
  /** Personnes cochées : un fichier se partage avec une ou plusieurs personnes de confiance d'un coup. */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const reload = useCallback(async () => {
    const p = await window.bureau.files.permissions(file.id);
    if (p.ok) setPermissions(p.data);
  }, [file.id]);

  useEffect(() => {
    void reload();
    void window.bureau.files.trusted().then((r) => r.ok && setTrusted(r.data));
    void window.bureau.conversations.list().then((r) => r.ok && setConversations(r.data));
  }, [reload]);

  async function act(action: Promise<{ ok: boolean; error?: { message: string } }>, ok?: string) {
    const r = await action;
    setMessage(
      r.ok ? (ok ? { kind: 'ok', text: ok } : null) : { kind: 'error', text: r.error?.message ?? 'Erreur' },
    );
    await reload();
  }

  const granted = new Set(permissions.flatMap((p) => (p.user ? [p.user.id] : [])));
  const candidates = (trusted ?? []).filter((p) => !granted.has(p.id));
  const selected = candidates.filter((p) => picked.has(p.id));
  const allPicked = candidates.length > 0 && selected.length === candidates.length;

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** Partage avec toutes les personnes cochées (chacune est notifiée). */
  async function shareWithSelected() {
    if (selected.length === 0) return;
    setSending(true);
    const failures: string[] = [];
    for (const p of selected) {
      const r = await window.bureau.files.share(file.id, { userId: p.id });
      if (!r.ok) failures.push(`${p.fullName} : ${r.error.message}`);
    }
    setSending(false);
    setPicked(new Set());
    const ok = selected.length - failures.length;
    setMessage(
      failures.length
        ? { kind: 'error', text: failures.join(' · ') }
        : {
            kind: 'ok',
            text: ok === 1 ? `Partagé avec ${selected[0]?.fullName ?? ''}.` : `Partagé avec ${ok} personnes.`,
          },
    );
    await reload();
  }
  // Groupes seulement : une conversation privée revient à partager avec une personne (confiance requise).
  const groups = conversations.filter(
    (c) => c.type === 'GROUP' && !permissions.some((p) => p.conversation?.id === c.id),
  );

  return (
    <section
      className="side-panel share"
      role="dialog"
      aria-modal="false"
      aria-labelledby="share-title"
      data-testid="share-panel"
    >
      <header className="side-panel__head">
        <h2 id="share-title">Partager « {file.displayName} »</h2>
        <button type="button" className="link" onClick={onClose}>
          Fermer
        </button>
      </header>

      <p className="share__private">
        <Icon name="shield" size={16} aria-hidden="true" />
        Privé : seules les personnes ci-dessous y ont accès. Aucun lien public.
      </p>

      <h3>Avec mes personnes de confiance</h3>
      {trusted === null ? (
        <p className="muted">Chargement…</p>
      ) : trusted.length === 0 ? (
        <p className="muted">
          Vous n’avez encore choisi personne. Ajoutez d’abord une personne de confiance pour vos fichiers.
        </p>
      ) : candidates.length === 0 ? (
        <p className="muted">Toutes vos personnes de confiance ont déjà accès à ce fichier.</p>
      ) : (
        <>
          <ul className="trusted__list share__people" aria-label="Destinataires possibles">
            {candidates.length > 1 && (
              <li className="trusted__person share__all">
                <label className="share__pick">
                  <input
                    type="checkbox"
                    checked={allPicked}
                    onChange={() => setPicked(allPicked ? new Set() : new Set(candidates.map((p) => p.id)))}
                  />
                  <span>Toutes mes personnes de confiance ({candidates.length})</span>
                </label>
              </li>
            )}
            {candidates.map((p) => (
              <li key={p.id} className="trusted__person">
                <label className="share__pick">
                  <input
                    type="checkbox"
                    checked={picked.has(p.id)}
                    onChange={() => toggle(p.id)}
                    aria-label={`Choisir ${p.fullName}`}
                  />
                  <Avatar user={p} size={32} />
                  <span className="trusted__who">
                    <strong>{p.fullName}</strong>
                    <span className="muted">@{p.username}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="button button--primary share__send"
            disabled={selected.length === 0 || sending}
            onClick={() => void shareWithSelected()}
          >
            {sending
              ? 'Partage…'
              : selected.length === 0
                ? 'Cochez une ou plusieurs personnes'
                : `Partager avec ${selected.length} personne${selected.length > 1 ? 's' : ''}`}
          </button>
        </>
      )}
      <button
        type="button"
        className="button button--small button--ghost share__manage"
        aria-expanded={managing}
        onClick={() => setManaging((v) => !v)}
      >
        <Icon name="users" size={15} aria-hidden="true" />
        {managing ? 'Masquer' : 'Gérer mes personnes de confiance'}
      </button>
      {managing && <TrustedPeople scope="files" onChange={setTrusted} />}

      <h3>Avec un de mes groupes</h3>
      <div className="inline-form">
        <select
          aria-label="Groupe"
          value={conversationId}
          onChange={(e) => setConversationId(e.target.value)}
        >
          <option value="">{groups.length ? 'Choisir un groupe…' : 'Aucun groupe disponible'}</option>
          {groups.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="button"
          disabled={!conversationId}
          onClick={() => {
            const title = groups.find((g) => g.id === conversationId)?.title ?? '';
            setConversationId('');
            void act(window.bureau.files.share(file.id, { conversationId }), `Partagé avec « ${title} ».`);
          }}
        >
          Partager
        </button>
      </div>

      <h3>Accès accordés</h3>
      {permissions.length === 0 ? (
        <p className="muted">Personne d'autre n'a accès à ce fichier (hors pièces jointes de messages).</p>
      ) : (
        <ul className="member-list" data-testid="share-permissions">
          {permissions.map((p) => (
            <li key={p.id} className="member-list__item">
              <span>{p.user ? p.user.fullName : `Groupe : ${p.conversation?.title ?? ''}`}</span>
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
