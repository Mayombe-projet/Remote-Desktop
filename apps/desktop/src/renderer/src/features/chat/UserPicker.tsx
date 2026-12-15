import type { UserSummary } from '@bureau/shared';
import { useEffect, useId, useState } from 'react';
import { Avatar } from '../../components/Avatar';

interface UserPickerProps {
  label: string;
  /** Utilisateurs à ne pas proposer (déjà membres, déjà sélectionnés). */
  excludeIds?: string[];
  onPick(user: UserSummary): void;
}

/** Recherche d'utilisateurs (nom d'utilisateur ou nom complet), avec temporisation de la saisie. */
export function UserPicker({ label, excludeIds = [], onPick }: UserPickerProps) {
  const id = useId();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<UserSummary[]>([]);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setResults([]);
      setStatus(null);
      return;
    }
    const timer = setTimeout(() => {
      void window.bureau.users.search(query).then((r) => {
        if (!r.ok) return setStatus(r.error.message);
        setResults(r.data);
        setStatus(r.data.length === 0 ? 'Aucun utilisateur trouvé.' : null);
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  const visible = results.filter((u) => !excludeIds.includes(u.id));

  return (
    <div className="user-picker">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="search"
        placeholder="Nom ou nom d'utilisateur (2 caractères min.)"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoComplete="off"
      />
      {status && <p className="text-field__hint">{status}</p>}
      {visible.length > 0 && (
        <ul className="user-picker__results" aria-label="Résultats de la recherche">
          {visible.map((u) => (
            <li key={u.id}>
              <button type="button" className="user-picker__item" onClick={() => onPick(u)}>
                <Avatar user={u} size={28} />
                <span>
                  <strong>{u.fullName}</strong> <span className="muted">@{u.username}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
