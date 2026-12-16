import type { RemoteSession } from '@bureau/shared';
import { useMemo, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/Icon';
import { endReasonLabel } from './remote-input';

const STATUS: Record<RemoteSession['status'], string> = {
  PENDING: 'En attente',
  ACTIVE: 'En cours',
  REJECTED: 'Refusée',
  TERMINATED: 'Terminée',
  EXPIRED: 'Expirée',
};

type Direction = 'all' | 'sent' | 'received';
type Outcome = 'all' | 'accepted' | 'refused';

const DIRECTIONS: [Direction, string][] = [
  ['all', 'Toutes'],
  ['sent', 'Envoyées'],
  ['received', 'Reçues'],
];
const OUTCOMES: [Outcome, string][] = [
  ['all', 'Toutes issues'],
  ['accepted', 'Acceptées'],
  ['refused', 'Refusées ou expirées'],
];

const isOpen = (s: RemoteSession) => s.status === 'PENDING' || s.status === 'ACTIVE';

function title(s: RemoteSession): string {
  return s.myRole === 'CONTROLLER'
    ? `Vous → ${s.host.device.name}`
    : `${s.controller.user.fullName} → cet appareil (${s.host.device.name})`;
}

interface Props {
  history: RemoteSession[];
  /** Après une suppression : recharger depuis le serveur. */
  onChanged(): void;
}

/** Historique des sessions : filtres (sens, issue, recherche) et suppression pour soi. */
export function RemoteHistory({ history, onChanged }: Props) {
  const [direction, setDirection] = useState<Direction>('all');
  const [outcome, setOutcome] = useState<Outcome>('all');
  const [query, setQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return history.filter((s) => {
      if (direction === 'sent' && s.myRole !== 'CONTROLLER') return false;
      if (direction === 'received' && s.myRole === 'CONTROLLER') return false;
      if (outcome === 'accepted' && !s.permissions) return false;
      if (outcome === 'refused' && s.status !== 'REJECTED' && s.status !== 'EXPIRED') return false;
      if (!q) return true;
      const text = [s.host.device.name, s.host.user.fullName, s.controller.user.fullName]
        .join(' ')
        .toLowerCase();
      return text.includes(q);
    });
  }, [history, direction, outcome, query]);

  const closedCount = history.filter((s) => !isOpen(s)).length;
  const filtered = direction !== 'all' || outcome !== 'all' || query.trim() !== '';

  async function remove(s: RemoteSession) {
    setError(null);
    const r = await window.bureau.remote.hide(s.id);
    if (r.ok) onChanged();
    else setError(r.error.message);
  }

  async function clearAll() {
    setBusy(true);
    setError(null);
    const r = await window.bureau.remote.clearHistory();
    setBusy(false);
    setConfirmClear(false);
    if (r.ok) onChanged();
    else setError(r.error.message);
  }

  return (
    <section aria-labelledby="remote-history-title" className="rhistory">
      <div className="rhistory__head">
        <h2 id="remote-history-title">Historique</h2>
        {closedCount > 0 && (
          <button
            type="button"
            className="button button--small button--ghost"
            onClick={() => setConfirmClear(true)}
          >
            <Icon name="trash" size={14} aria-hidden="true" />
            Tout effacer
          </button>
        )}
      </div>

      {history.length > 0 && (
        <div className="rhistory__filters">
          <div className="rhistory__search">
            <Icon name="search" size={15} aria-hidden="true" />
            <input
              type="search"
              aria-label="Rechercher dans l’historique"
              placeholder="Ordinateur ou personne"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="rhistory__chips" role="radiogroup" aria-label="Sens des demandes">
            {DIRECTIONS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={direction === id}
                className="chat__filter"
                onClick={() => setDirection(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="rhistory__chips" role="radiogroup" aria-label="Issue des demandes">
            {OUTCOMES.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={outcome === id}
                className="chat__filter"
                onClick={() => setOutcome(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      {history.length === 0 ? (
        <p className="remote-page__empty">Aucune session pour l’instant.</p>
      ) : shown.length === 0 ? (
        <div className="rhistory__empty">
          <p className="muted">Aucune session ne correspond à ces filtres.</p>
          {filtered && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setDirection('all');
                setOutcome('all');
                setQuery('');
              }}
            >
              Effacer les filtres
            </button>
          )}
        </div>
      ) : (
        <ul className="cards" aria-label="Historique des sessions de bureau à distance">
          {shown.map((s) => (
            <li key={s.id} className="card rhistory__item" data-testid="remote-history-item">
              <div className="card__head">
                <strong>{title(s)}</strong>
                <span className="badge">{STATUS[s.status]}</span>
              </div>
              <p className="muted">
                {new Date(s.requestedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
                {s.permissions &&
                  ` · ${s.permissions.allowMouse || s.permissions.allowKeyboard ? 'vue et contrôle' : 'vue seulement'}`}
                {s.endReason && ` · ${endReasonLabel(s.endReason)}`}
              </p>
              {!isOpen(s) && (
                <button
                  type="button"
                  className="rhistory__remove"
                  aria-label={`Retirer « ${title(s)} » de l’historique`}
                  title="Retirer de l’historique"
                  onClick={() => void remove(s)}
                >
                  <Icon name="trash" size={15} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={confirmClear}
        icon="trash"
        title="Effacer tout l’historique ?"
        confirmLabel="Tout effacer"
        pending={busy}
        pendingLabel="Effacement…"
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => void clearAll()}
      >
        <p>
          Les sessions terminées disparaissent de votre historique. L’autre personne garde le sien, et le
          journal de sécurité du serveur n’est pas modifié.
        </p>
      </ConfirmDialog>
    </section>
  );
}
