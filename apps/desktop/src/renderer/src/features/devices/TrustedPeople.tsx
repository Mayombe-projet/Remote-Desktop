import type { TrustedPerson, UserRef } from '@bureau/shared';
import { useEffect, useMemo, useState } from 'react';
import { useNavigation } from '../../app/NavigationContext';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';

/**
 * Personnes de confiance : les seules qui peuvent demander à voir ou contrôler mes ordinateurs.
 * On les choisit parmi ses contacts (conversations privées) ; chaque demande reste soumise à accord.
 */
export function TrustedPeople() {
  const { conversations } = useNavigation();
  const [people, setPeople] = useState<TrustedPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void window.bureau.remote.trusted().then((r) => {
      if (r.ok) setPeople(r.data);
      else setError(r.error.message);
    });
  }, []);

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
    const r = add ? await window.bureau.remote.trust(userId) : await window.bureau.remote.untrust(userId);
    setBusy(null);
    if (r.ok) setPeople(r.data);
    else setError(r.error.message);
  }

  return (
    <section className="card trusted" aria-labelledby="trusted-title" data-testid="trusted-people">
      <div className="trusted__head">
        <span className="trusted__icon" aria-hidden="true">
          <Icon name="shield" size={20} />
        </span>
        <div>
          <h2 id="trusted-title">Personnes de confiance</h2>
          <p className="muted">
            Elles seules peuvent demander à voir ou contrôler vos ordinateurs. Vous acceptez ou refusez chaque
            demande.
          </p>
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
        <p className="trusted__empty">
          Personne pour l’instant : aucune demande de contrôle ne peut vous parvenir.
        </p>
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
