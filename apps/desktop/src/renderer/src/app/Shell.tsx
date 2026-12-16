import type { PublicUser } from '@bureau/shared';
import { useEffect } from 'react';
import { Icon } from '../components/Icon';
import { Sidebar } from '../components/Sidebar';
import { VerificationBanner } from '../features/auth/VerificationBanner';
import { CallsProvider, useCalls } from '../features/calls/CallContext';
import { CallsScreen } from '../features/calls/CallsScreen';
import { CallView } from '../features/calls/CallView';
import { IncomingCallDialog } from '../features/calls/IncomingCallDialog';
import { ConversationsScreen } from '../features/chat/ConversationsScreen';
import { DevicesScreen } from '../features/devices/DevicesScreen';
import { FilesScreen } from '../features/files/FilesScreen';
import { RemoteHostAgent } from '../features/remote/RemoteHostAgent';
import { RemoteScreen } from '../features/remote/RemoteScreen';
import { ProfileScreen } from '../features/profile/ProfileScreen';
import { SettingsPanel } from '../features/settings/SettingsPanel';
import { sections } from './navigation';
import { NavigationProvider, useNavigation } from './NavigationContext';
import { DashboardScreen } from '../features/dashboard/DashboardScreen';

export function Shell({ user }: { user: PublicUser }) {
  return (
    <CallsProvider>
      <NavigationProvider myId={user.id}>
        <ShellContent user={user} />
      </NavigationProvider>
      <IncomingCallDialog />
      <CallView />
      <CallNotice />
      <RemoteHostAgent />
    </CallsProvider>
  );
}

/** Information ponctuelle sur les appels (fin d'appel, refus, erreur d'accès aux périphériques). */
function CallNotice() {
  const { notice, dismissNotice } = useCalls();
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(dismissNotice, 6_000);
    return () => clearTimeout(t);
  }, [notice, dismissNotice]);
  if (!notice) return null;
  return (
    <div className="call-notice" role="status" data-testid="call-notice">
      <Icon name="phone" size={18} />
      <span>{notice}</span>
      <button type="button" className="link" onClick={dismissNotice}>
        OK
      </button>
    </div>
  );
}

function ShellContent({ user }: { user: PublicUser }) {
  const { section: active, go } = useNavigation();
  const setActive = go;
  const section = sections.find((s) => s.id === active) ?? sections[0];

  // Ctrl/Cmd + chiffre pour naviguer entre les sections.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const target = sections.find((s) => s.shortcut === e.key);
      if (target) {
        e.preventDefault();
        setActive(target.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setActive]);

  return (
    <div className="shell">
      <Sidebar active={active} onSelect={setActive} user={user} />
      <main className="content" aria-labelledby="section-title">
        <VerificationBanner user={user} />
        <header className="content__header" key={`head-${active}`}>
          {section && (
            <span className="content__icon" aria-hidden="true">
              <Icon name={section.icon} size={22} />
            </span>
          )}
          <div>
            <h1 id="section-title">{section?.label}</h1>
            <p className="muted">{section?.description}</p>
          </div>
        </header>
        <div className="content__body" key={`body-${active}`}>
          {active === 'dashboard' ? (
            <DashboardScreen user={user} />
          ) : active === 'conversations' ? (
            <ConversationsScreen />
          ) : active === 'calls' ? (
            <CallsScreen />
          ) : active === 'files' ? (
            <FilesScreen />
          ) : active === 'settings' ? (
            <SettingsPanel />
          ) : active === 'profile' ? (
            <ProfileScreen />
          ) : active === 'devices' ? (
            <DevicesScreen />
          ) : active === 'remote' ? (
            <RemoteScreen />
          ) : (
            <section className="empty-state" role="status">
              <h2>Module non disponible</h2>
              <p>
                Ce module sera livré en phase {section?.phase} du plan de développement. Aucune donnée n’est
                simulée.
              </p>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
