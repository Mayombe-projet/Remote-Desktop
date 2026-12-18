import { RecordingsScreen } from '../features/recordings/RecordingsScreen';
import type { PublicUser } from '@bureau/shared';
import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import { useRendererEvents } from '../hooks/useRendererEvents';
import { Sidebar } from '../components/Sidebar';
import { VerificationBanner } from '../features/auth/VerificationBanner';
import { CallsProvider, useCalls } from '../features/calls/CallContext';
import { CallsScreen } from '../features/calls/CallsScreen';
import { CallView } from '../features/calls/CallView';
import { playChime } from '../features/calls/ringer';
import { IncomingCallDialog } from '../features/calls/IncomingCallDialog';
import { ConversationsScreen } from '../features/chat/ConversationsScreen';
import { DevicesScreen } from '../features/devices/DevicesScreen';
import { FilesScreen } from '../features/files/FilesScreen';
import { RemoteHostAgent } from '../features/remote/RemoteHostAgent';
import { RemoteScreen } from '../features/remote/RemoteScreen';
import { ProfileScreen } from '../features/profile/ProfileScreen';
import { SettingsPanel } from '../features/settings/SettingsPanel';
import { drawBadge } from './app-badge';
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
      <RecordingSaved />
      <UpdateReady />
      <Chime />
      <RemoteHostAgent />
    </CallsProvider>
  );
}

/** Son des cartes de notification (l'interface reste active en arrière-plan). */
function Chime() {
  useRendererEvents((e) => {
    if (e.type === 'app:chime') playChime(e.payload.urgent);
  });
  return null;
}

/**
 * Mise à jour téléchargée et vérifiée : l'utilisateur autorise le redémarrage quand il veut
 * (« Plus tard » : elle s'installera de toute façon à la prochaine fermeture de l'application).
 */
function UpdateReady() {
  const { active } = useCalls();
  const [version, setVersion] = useState<string | null>(null);
  const [later, setLater] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  useEffect(() => {
    void window.bureau.app.updateState().then((r) => {
      if (r.status === 'ready') setVersion(r.version);
    });
  }, []);
  useRendererEvents((e) => {
    if (e.type === 'app:update') setVersion(e.payload.status === 'ready' ? e.payload.version : null);
  });
  if (!version || later === version) return null;
  return (
    <div className="call-notice call-notice--update" role="status" data-testid="update-ready">
      <Icon name="download" size={18} />
      <span>
        <strong>Mise à jour {version} prête</strong>
        <small className="call-notice__file">
          {active
            ? 'Redémarrer coupera l’appel en cours.'
            : 'Redémarrez pour l’installer. Sinon, elle s’installera à la prochaine fermeture.'}
        </small>
      </span>
      <button
        type="button"
        className="button button--small button--primary"
        disabled={restarting}
        onClick={() => {
          setRestarting(true);
          void window.bureau.app.installUpdate().then((r) => {
            if (!r.restarting) setRestarting(false);
          });
        }}
      >
        {restarting ? 'Redémarrage…' : 'Redémarrer maintenant'}
      </button>
      <button type="button" className="link" onClick={() => setLater(version)}>
        Plus tard
      </button>
    </div>
  );
}

/** Enregistrement d'appel sauvegardé : où le trouver. */
function RecordingSaved() {
  const { savedRecording, revealRecording, dismissSavedRecording } = useCalls();
  if (!savedRecording) return null;
  return (
    <div className="call-notice call-notice--saved" role="status" data-testid="recording-saved">
      <Icon name="record" size={18} />
      <span>
        Enregistrement sauvegardé dans Documents › Mosika-Desk › Enregistrements
        <small className="call-notice__file">{savedRecording.fileName}</small>
      </span>
      <button type="button" className="link" onClick={revealRecording}>
        Afficher
      </button>
      <button type="button" className="link" onClick={dismissSavedRecording}>
        OK
      </button>
    </div>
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

const SIDEBAR_KEY = 'bureau.sidebar-collapsed';

/** Échelle de l'écran courant ; change si la fenêtre passe sur un autre écran. */
function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(window.devicePixelRatio || 1);
  useEffect(() => {
    const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
    const update = () => setDpr(window.devicePixelRatio || 1);
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [dpr]);
  return dpr;
}

function ShellContent({ user }: { user: PublicUser }) {
  const { section: active, go, badges } = useNavigation();

  // Pastille des messages non lus sur l'icône de l'application (barre des tâches).
  const unread = badges.conversations ?? 0;
  const scale = useDevicePixelRatio();
  useEffect(() => {
    const badge = drawBadge(unread, scale);
    void window.bureau.app.setBadge(unread, badge?.png ?? null, badge?.scale ?? 1);
  }, [unread, scale]);
  const setActive = go;
  const section = sections.find((s) => s.id === active) ?? sections[0];

  // Barre latérale rétractable ; le choix est mémorisé sur cet ordinateur.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(SIDEBAR_KEY) === '1');
  useEffect(() => {
    localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0');
  }, [collapsed]);

  // Ctrl/Cmd + chiffre pour naviguer entre les sections ; Ctrl/Cmd + B replie la barre latérale.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === 'b' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setCollapsed((c) => !c);
        return;
      }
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
    <div className={`shell${collapsed ? ' shell--collapsed' : ''}`}>
      <Sidebar
        active={active}
        onSelect={setActive}
        user={user}
        collapsed={collapsed}
        onToggle={() => setCollapsed((c) => !c)}
      />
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
          ) : active === 'recordings' ? (
            <RecordingsScreen />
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
