import type { TrustedPerson, UserRef } from '@bureau/shared';
import { useEffect, useMemo, useState } from 'react';
import { useNavigation } from '../../app/NavigationContext';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';

const SCOPES = {
  remote: {
    api: () => window.bureau.remote,
    title: 'Personnes de confiance',
    intro:
      'Elles seules peuvent demander à voir ou contrôler vos ordinateurs. Vous acceptez ou refusez chaque demande.',
    empty: 'Personne pour l’instant : aucune demande de contrôle ne peut vous parvenir.',
    testId: 'trusted-people',
  },
  files: {
    api: () => window.bureau.files,
    title: 'Personnes de confiance pour mes fichiers',
    intro:
      'Vous ne pouvez partager un fichier qu’avec elles (ou avec un groupe dont vous êtes membre). Rien n’est jamais public.',
    empty: 'Personne pour l’instant : vos fichiers ne sont partagés avec personne en direct.',
    testId: 'file-trusted-people',
  },
} as const;

/**
 * Personnes de confiance, choisies parmi ses contacts (conversations privées). Deux listes
 * distinctes : bureau à distance (`remote`) et fichiers (`files`) ; un accord ne vaut pas pour l'autre.
 */
export function TrustedPeople({
  scope = 'remote',
  onChange,
}: {
  scope?: keyof typeof SCOPES;
  /** Appelé après chaque ajout ou retrait (liste à jour). */
  onChange?(people: TrustedPerson[]): void;
}) {
  const cfg = SCOPES[scope];
  const { conversations } = useNavigation();
  const [people, setPeople] = useState<TrustedPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void cfg
      .api()
      .trusted()
      .then((r) => {
        if (r.ok) setPeople(r.data);
        else setError(r.error.message);
      });
  }, [cfg]);

  // Contacts : les interlocuteurs des conversations privées, sans ceux déjà de confiance.
  const candidates = useMemo(() => {
    const trusted = new Set((people ?? []).map((p) => p.id));
    const seen = new Map<string, UserRef>();
    for (const c of conversations ?? []) {
      if (c.peer && !trusted.has(c.peer.id)) seen.set(c.peer.id, c.peer);
    }
    const q = query.trim().toLowerCase();
    return [...seen.values()]
      .filter((u) => !q || u.fullName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q))
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'fr'));
  }, [conversations, people, query]);

  async function change(userId: string, add: boolean) {
    setBusy(userId);
    setError(null);
    const r = add ? await cfg.api().trust(userId) : await cfg.api().untrust(userId);
    setBusy(null);
    if (!r.ok) return setError(r.error.message);
    setPeople(r.data);
    onChange?.(r.data);
  }

  return (
    <section className="card trusted" aria-labelledby={`trusted-title-${scope}`} data-testid={cfg.testId}>
      <div className="trusted__head">
        <span className="trusted__icon" aria-hidden="true">
          <Icon name="shield" size={20} />
        </span>
        <div>
          <h2 id={`trusted-title-${scope}`}>{cfg.title}</h2>
          <p className="muted">{cfg.intro}</p>
        </div>
      </div>

      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      {people === null ? (
        <p className="muted" aria-busy="true">
          Chargement…
        </p>
      ) : people.length === 0 ? (
        <p className="trusted__empty">{cfg.empty}</p>
      ) : (
        <ul className="trusted__list" aria-label="Personnes de confiance">
          {people.map((p) => (
            <li key={p.id} className="trusted__person">
              <Avatar user={p} size={34} />
              <span className="trusted__who">
                <strong>{p.fullName}</strong>
                <span className="muted">@{p.username}</span>
              </span>
              <button
                type="button"
                className="button button--small button--ghost"
                disabled={busy === p.id}
                onClick={() => void change(p.id, false)}
                aria-label={`Retirer ${p.fullName} des personnes de confiance`}
              >
                Retirer
              </button>
            </li>
          ))}
        </ul>
      )}

      {adding ? (
        <div className="trusted__picker">
          <div className="trusted__search">
            <Icon name="search" size={16} aria-hidden="true" />
            <input
              type="search"
              aria-label="Rechercher un contact"
              placeholder="Rechercher un contact"
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setAdding(false)}
            />
            <button type="button" className="button button--small" onClick={() => setAdding(false)}>
              Fermer
            </button>
          </div>
          {candidates.length === 0 ? (
            <p className="muted trusted__hint">
              {query
                ? 'Aucun contact ne correspond.'
                : 'Aucun autre contact. Commencez une conversation privée avec la personne d’abord.'}
            </p>
          ) : (
            <ul className="trusted__list" aria-label="Contacts">
              {candidates.map((u) => (
                <li key={u.id} className="trusted__person">
                  <Avatar user={u} size={34} />
                  <span className="trusted__who">
                    <strong>{u.fullName}</strong>
                    <span className="muted">@{u.username}</span>
                  </span>
                  <button
                    type="button"
                    className="button button--small button--primary"
                    disabled={busy === u.id}
                    onClick={() => void change(u.id, true)}
                    aria-label={`Faire confiance à ${u.fullName}`}
                  >
                    <Icon name="plus" size={14} aria-hidden="true" />
                    Ajouter
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <button type="button" className="button trusted__add" onClick={() => setAdding(true)}>
          <Icon name="plus" size={16} aria-hidden="true" />
          Ajouter une personne
        </button>
      )}
    </section>
  );
}
