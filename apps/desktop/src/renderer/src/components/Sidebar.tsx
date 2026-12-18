import type { PublicUser } from '@bureau/shared';
import { useState } from 'react';
import { type SectionId, sections } from '../app/navigation';
import { useNavigation } from '../app/NavigationContext';
import { useAuth } from '../features/auth/AuthContext';
import { useRealtimeStatus } from '../hooks/useRendererEvents';
import { ConfirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { SignalMark } from './SignalMark';
import { Wordmark } from './Wordmark';
import { Avatar } from './Avatar';

interface SidebarProps {
  active: SectionId;
  onSelect(id: SectionId): void;
  user: PublicUser;
  /** Barre repliée : icônes seules. */
  collapsed: boolean;
  onToggle(): void;
}

export function Sidebar({ active, onSelect, user, collapsed, onToggle }: SidebarProps) {
  const { logout } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const connected = useRealtimeStatus();
  const { badges } = useNavigation();

  return (
    <nav className="sidebar" aria-label="Navigation principale">
      <div className="sidebar__brand">
        <SignalMark size={24} live={connected} />
        <Wordmark />
        <button
          type="button"
          className="sidebar__toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Déplier le menu' : 'Replier le menu'}
          title={`${collapsed ? 'Déplier' : 'Replier'} le menu (Ctrl+B)`}
        >
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <rect
              x="2.5"
              y="3.5"
              width="15"
              height="13"
              rx="2.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            />
            <path d="M7.5 3.5v13" stroke="currentColor" strokeWidth="1.5" />
            <path
              d={collapsed ? 'M11 8l2 2-2 2' : 'M13 8l-2 2 2 2'}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
      <ul className="sidebar__list">
        {sections.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              className="sidebar__item"
              aria-current={s.id === active ? 'page' : undefined}
              onClick={() => onSelect(s.id)}
              title={`${s.label} (Ctrl+${s.shortcut})`}
              aria-label={collapsed ? s.label : undefined}
            >
              <Icon name={s.icon} />
              <span className="sidebar__label">{s.label}</span>
              {(badges[s.id] ?? 0) > 0 && (
                <span
                  className={`sidebar__badge ${s.id === 'calls' ? 'sidebar__badge--alert' : ''}`}
                  aria-label={
                    s.id === 'calls'
                      ? `${badges[s.id]} appels manqués`
                      : s.id === 'files'
                        ? `${badges[s.id]} nouveaux fichiers partagés`
                        : `${badges[s.id]} messages non lus`
                  }
                >
                  {(badges[s.id] ?? 0) > 99 ? '99+' : badges[s.id]}
                </span>
              )}
              <kbd className="sidebar__key" aria-hidden="true">
                {s.shortcut}
              </kbd>
            </button>
          </li>
        ))}
      </ul>
      <div className="sidebar__account">
        <div className="sidebar__identity">
          <Avatar user={user} size={36} />
          <p className="sidebar__user" data-testid="current-user">
            <strong>{user.fullName}</strong>
            <span className="sidebar__handle">@{user.username}</span>
            {!user.emailVerified && <span className="badge badge--pending">E-mail non vérifié</span>}
          </p>
        </div>
        <p className="sidebar__status" role="status" data-testid="realtime-status">
          <span className={`dot ${connected ? 'dot--on' : ''}`} aria-hidden="true" />
          {connected ? 'Connecté' : 'Hors connexion'}
        </p>
        <button
          type="button"
          className="button button--ghost sidebar__logout"
          disabled={leaving}
          aria-haspopup="dialog"
          onClick={() => setConfirming(true)}
        >
          <Icon name="logout" size={18} />
          <span className="sidebar__label">Se déconnecter</span>
        </button>
      </div>
      <ConfirmDialog
        open={confirming}
        title="Se déconnecter ?"
        confirmLabel="Se déconnecter"
        pending={leaving}
        pendingLabel="Déconnexion…"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setLeaving(true);
          void logout();
        }}
      >
        <p>Vous quitterez votre session sur cet ordinateur. Vous pourrez vous reconnecter à tout moment.</p>
      </ConfirmDialog>
    </nav>
  );
}
