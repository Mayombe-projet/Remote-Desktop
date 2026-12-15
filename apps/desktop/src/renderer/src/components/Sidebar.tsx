import type { PublicUser } from '@bureau/shared';
import { useState } from 'react';
import { type SectionId, sections } from '../app/navigation';
import { useAuth } from '../features/auth/AuthContext';
import { useRealtimeStatus } from '../hooks/useRendererEvents';

interface SidebarProps {
  active: SectionId;
  onSelect(id: SectionId): void;
  user: PublicUser;
}

export function Sidebar({ active, onSelect, user }: SidebarProps) {
  const { logout } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const connected = useRealtimeStatus();

  return (
    <nav className="sidebar" aria-label="Navigation principale">
      <div className="sidebar__brand">Bureau à Distance</div>
      <ul className="sidebar__list">
        {sections.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              className="sidebar__item"
              aria-current={s.id === active ? 'page' : undefined}
              onClick={() => onSelect(s.id)}
              title={`${s.label} (Ctrl+${s.shortcut})`}
            >
              {s.label}
            </button>
          </li>
        ))}
      </ul>
      <div className="sidebar__account">
        <p className="sidebar__user" data-testid="current-user">
          <strong>{user.fullName}</strong>
          <span className="muted">@{user.username}</span>
          {!user.emailVerified && <span className="badge">E-mail non vérifié</span>}
        </p>
        <p className="sidebar__status" role="status" data-testid="realtime-status">
          <span className={`dot ${connected ? 'dot--on' : ''}`} aria-hidden="true" />
          {connected ? 'Connecté' : 'Hors connexion'}
        </p>
        <button
          type="button"
          className="button"
          disabled={leaving}
          onClick={() => {
            setLeaving(true);
            void logout();
          }}
        >
          Se déconnecter
        </button>
      </div>
    </nav>
  );
}
