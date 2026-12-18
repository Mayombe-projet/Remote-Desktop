import type { AppSettings, AppSettingsPatch, UpdateState } from '@bureau/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { Icon, type IconName } from '../../components/Icon';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { useSettings } from './SettingsContext';

type AppInfo = Awaited<ReturnType<Window['bureau']['app']['getInfo']>>;

const GROUPS: { id: string; label: string; icon: IconName }[] = [
  { id: 'set-appearance', label: 'Apparence', icon: 'eye' },
  { id: 'set-notifications', label: 'Notifications', icon: 'bell' },
  { id: 'set-chat', label: 'Conversations', icon: 'chat' },
  { id: 'set-calls', label: 'Appels', icon: 'phone' },
  { id: 'set-system', label: 'Démarrage', icon: 'power' },
  { id: 'set-about', label: 'À propos', icon: 'info' },
];

/** Paramètres : enregistrés aussitôt modifiés, conservés après redémarrage et mise à jour. */
export function SettingsPanel() {
  const { settings, update, reset } = useSettings();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.bureau.app.getInfo().then(setInfo, () => setError('Informations indisponibles'));
  }, []);

  const save = (patch: AppSettingsPatch) => {
    setError(null);
    update(patch).catch(() => setError('Préférence non enregistrée. Réessayez.'));
  };
  const a = settings.appearance;
  const n = settings.notifications;
  const c = settings.chat;
  const k = settings.calls;
  const sys = settings.system;

  return (
    <div className="settings">
      <nav className="settings__nav" aria-label="Sections des paramètres">
        {GROUPS.map((g) => (
          <a key={g.id} href={`#${g.id}`} className="settings__nav-link">
            <Icon name={g.icon} size={16} />
            {g.label}
          </a>
        ))}
        <button
          type="button"
          className="button button--ghost settings__reset"
          onClick={() => setConfirmReset(true)}
        >
          <Icon name="refresh" size={16} />
          Rétablir les réglages
        </button>
      </nav>

      <div className="settings__groups">
        <p className="settings__saved muted">
          <Icon name="check" size={14} /> Chaque réglage est enregistré sur cet ordinateur dès que vous le
          changez, et conservé après un redémarrage ou une mise à jour.
        </p>

        <Group id="set-appearance" title="Apparence">
          <Row label="Thème" hint="« Système » suit le mode clair ou sombre de Windows.">
            <Segmented
              name="theme"
              value={a.theme}
              options={[
                ['system', 'Système'],
                ['light', 'Clair'],
                ['dark', 'Sombre'],
              ]}
              onChange={(theme) => save({ appearance: { theme } })}
            />
          </Row>
          <Row label="Taille du texte">
            <Segmented
              name="text-size"
              value={a.textSize}
              options={[
                ['small', 'Petite'],
                ['normal', 'Normale'],
                ['large', 'Grande'],
              ]}
              onChange={(textSize) => save({ appearance: { textSize } })}
            />
          </Row>
          <Row label="Densité" hint="« Compacte » affiche plus de messages et de conversations à l'écran.">
            <Segmented
              name="density"
              value={a.density}
              options={[
                ['comfortable', 'Confortable'],
                ['compact', 'Compacte'],
              ]}
              onChange={(density) => save({ appearance: { density } })}
            />
          </Row>
          <Switch
            label="Réduire les animations"
            checked={a.reduceMotion}
            onChange={(reduceMotion) => save({ appearance: { reduceMotion } })}
          />
        </Group>

        <Group
          id="set-notifications"
          title="Notifications"
          aside={
            <button
              type="button"
              className="button"
              disabled={!n.enabled}
              onClick={() => void window.bureau.notifications.test()}
            >
              <Icon name="bell" size={16} />
              Envoyer une notification d'essai
            </button>
          }
        >
          <Switch
            label="Afficher les notifications"
            hint="Dans le centre de notifications de Windows, même quand l'application est réduite."
            checked={n.enabled}
            onChange={(enabled) => save({ notifications: { enabled } })}
          />
          <Switch
            label="Messages reçus"
            disabled={!n.enabled}
            checked={n.messages}
            onChange={(messages) => save({ notifications: { messages } })}
          />
          <Switch
            label="Appels entrants et manqués"
            disabled={!n.enabled}
            checked={n.calls}
            onChange={(calls) => save({ notifications: { calls } })}
          />
          <Switch
            label="Demandes de contrôle à distance"
            hint="Et les réponses à vos propres demandes."
            disabled={!n.enabled}
            checked={n.remote}
            onChange={(remote) => save({ notifications: { remote } })}
          />
          <Switch
            label="Fichiers partagés avec moi"
            hint="Quand une personne de confiance ou un de vos groupes vous partage un fichier."
            disabled={!n.enabled}
            checked={n.files}
            onChange={(files) => save({ notifications: { files } })}
          />
          <Switch
            label="Afficher le contenu des messages"
            hint="Sinon, la notification indique seulement « Nouveau message »."
            disabled={!n.enabled || !n.messages}
            checked={n.preview}
            onChange={(preview) => save({ notifications: { preview } })}
          />
          <Switch
            label="Jouer un son"
            disabled={!n.enabled}
            checked={n.sound}
            onChange={(sound) => save({ notifications: { sound } })}
          />
          <Switch
            label="Heures calmes"
            hint="Aucune notification pendant cette plage horaire."
            disabled={!n.enabled}
            checked={n.quietHours.enabled}
            onChange={(enabled) => save({ notifications: { quietHours: { enabled } } })}
          />
          {n.quietHours.enabled && n.enabled && (
            <div className="settings__sub">
              <label className="settings__time">
                De
                <input
                  type="time"
                  value={n.quietHours.from}
                  onChange={(e) =>
                    e.target.value && save({ notifications: { quietHours: { from: e.target.value } } })
                  }
                />
              </label>
              <label className="settings__time">
                à
                <input
                  type="time"
                  value={n.quietHours.to}
                  onChange={(e) =>
                    e.target.value && save({ notifications: { quietHours: { to: e.target.value } } })
                  }
                />
              </label>
              <Switch
                label="Laisser passer les appels"
                checked={n.quietHours.allowCalls}
                onChange={(allowCalls) => save({ notifications: { quietHours: { allowCalls } } })}
              />
            </div>
          )}
          {n.mutedConversations.length > 0 && (
            <p className="settings__note muted">
              <Icon name="bellOff" size={14} /> {n.mutedConversations.length}{' '}
              {n.mutedConversations.length > 1 ? 'conversations en sourdine' : 'conversation en sourdine'}.
              Réactivez-les depuis l'en-tête de chaque conversation.
            </p>
          )}
        </Group>

        <Group id="set-chat" title="Conversations">
          <Switch
            label="Entrée envoie le message"
            hint={
              c.enterToSend
                ? 'Maj+Entrée pour aller à la ligne.'
                : 'Ctrl+Entrée envoie, Entrée va à la ligne.'
            }
            checked={c.enterToSend}
            onChange={(enterToSend) => save({ chat: { enterToSend } })}
          />
          <Switch
            label="Indiquer quand j'écris"
            hint="Vos interlocuteurs voient « … est en train d'écrire »."
            checked={c.shareTyping}
            onChange={(shareTyping) => save({ chat: { shareTyping } })}
          />
          <Switch
            label="Regrouper les messages consécutifs"
            checked={c.groupMessages}
            onChange={(groupMessages) => save({ chat: { groupMessages } })}
          />
          <Switch
            label="Afficher l'heure de chaque message"
            hint="Sinon, l'heure apparaît au survol."
            checked={c.showTimestamps}
            onChange={(showTimestamps) => save({ chat: { showTimestamps } })}
          />
          <Switch
            label="Garder les brouillons"
            hint="Un message commencé reste dans sa conversation quand vous en ouvrez une autre."
            checked={c.keepDrafts}
            onChange={(keepDrafts) => save({ chat: { keepDrafts } })}
          />
        </Group>

        <Group id="set-calls" title="Appels">
          <DevicePickers calls={k} onChange={(calls) => save({ calls })} />
          <Switch
            label="Rejoindre micro coupé"
            checked={k.joinMuted}
            onChange={(joinMuted) => save({ calls: { joinMuted } })}
          />
          <Switch
            label="Rejoindre caméra éteinte"
            hint="Pour les appels vidéo : vous l'allumez quand vous êtes prêt."
            checked={k.joinCameraOff}
            onChange={(joinCameraOff) => save({ calls: { joinCameraOff } })}
          />
          <Switch
            label="Réduction du bruit"
            checked={k.noiseSuppression}
            onChange={(noiseSuppression) => save({ calls: { noiseSuppression } })}
          />
          <Switch
            label="Annulation de l'écho"
            hint="À désactiver seulement avec un casque."
            checked={k.echoCancellation}
            onChange={(echoCancellation) => save({ calls: { echoCancellation } })}
          />
          <Switch
            label="Sonnerie des appels entrants"
            checked={k.ringtone}
            onChange={(ringtone) => save({ calls: { ringtone } })}
          />
        </Group>

        <Group id="set-system" title="Démarrage">
          <Switch
            label="Lancer à l'ouverture de session"
            hint="Pour recevoir messages, appels et demandes de contrôle sans ouvrir l'application."
            checked={sys.launchAtLogin}
            onChange={(launchAtLogin) => save({ system: { launchAtLogin } })}
          />
          <Switch
            label="Démarrer réduit"
            hint="Au lancement automatique, la fenêtre reste dans la barre des tâches."
            disabled={!sys.launchAtLogin}
            checked={sys.startMinimized}
            onChange={(startMinimized) => save({ system: { startMinimized } })}
          />
          <Switch
            label="Garder dans la zone de notification à la fermeture"
            hint="Fermer la fenêtre range l'application près de l'horloge : messages et appels continuent d'arriver, et la sonnerie retentit."
            checked={sys.closeToTray}
            onChange={(closeToTray) => save({ system: { closeToTray } })}
          />
          <p className="settings__note muted">
            <Icon name="shield" size={14} /> Votre session reste ouverte sur cet ordinateur entre deux
            lancements, jusqu'à ce que vous vous déconnectiez.
          </p>
        </Group>

        <Group id="set-about" title="À propos">
          <dl className="about">
            <dt>Version</dt>
            <dd>{info?.version ?? '…'}</dd>
            <dt>Electron</dt>
            <dd>{info?.electron ?? '…'}</dd>
            <dt>Plateforme</dt>
            <dd>{info?.platform ?? '…'}</dd>
          </dl>
          <UpdatesSection />
        </Group>

        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </div>

      <ConfirmDialog
        open={confirmReset}
        title="Rétablir les réglages ?"
        icon="refresh"
        confirmLabel="Rétablir"
        onConfirm={() => {
          setConfirmReset(false);
          void reset();
        }}
        onCancel={() => setConfirmReset(false)}
      >
        Apparence, notifications, conversations, appels et démarrage reprennent leurs valeurs d'origine. Les
        conversations en sourdine le restent.
      </ConfirmDialog>
    </div>
  );
}

function Group({
  id,
  title,
  aside,
  children,
}: {
  id: string;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="settings__group" id={id} aria-labelledby={`${id}-title`}>
      <header className="settings__group-head">
        <h2 id={`${id}-title`}>{title}</h2>
        {aside}
      </header>
      <div className="settings__rows">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="settings__row">
      <div className="settings__label">
        <span>{label}</span>
        {hint && <span className="toggle__hint">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function Switch({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange(value: boolean): void;
}) {
  return (
    <label className="settings__row settings__row--switch toggle">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="toggle__track" aria-hidden="true" />
      <span className="toggle__text">
        {label}
        {hint && <span className="toggle__hint">{hint}</span>}
      </span>
    </label>
  );
}

function Segmented<T extends string>({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: T;
  options: [T, string][];
  onChange(value: T): void;
}) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map(([v, label]) => (
        <label key={v} className={`segmented__item ${v === value ? 'segmented__item--on' : ''}`}>
          <input type="radio" name={name} value={v} checked={v === value} onChange={() => onChange(v)} />
          {label}
        </label>
      ))}
    </div>
  );
}

/** Choix du micro, de la caméra et du haut-parleur (les noms n'apparaissent qu'après un premier accès). */
function DevicePickers({
  calls,
  onChange,
}: {
  calls: AppSettings['calls'];
  onChange(calls: Partial<AppSettings['calls']>): void;
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const load = () => void navigator.mediaDevices?.enumerateDevices().then(setDevices, () => setDevices([]));
    load();
    navigator.mediaDevices?.addEventListener('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', load);
  }, []);

  const pick = (
    kind: MediaDeviceKind,
    label: string,
    value: string | null,
    key: 'microphoneId' | 'cameraId' | 'speakerId',
  ) => {
    const list = devices.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default');
    return (
      <Row label={label}>
        <select
          className="settings__select"
          aria-label={label}
          value={value ?? ''}
          onChange={(e) => onChange({ [key]: e.target.value || null })}
        >
          <option value="">Par défaut du système</option>
          {list.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `${label} ${i + 1}`}
            </option>
          ))}
          {value && !list.some((d) => d.deviceId === value) && (
            <option value={value}>Appareil débranché</option>
          )}
        </select>
      </Row>
    );
  };
  return (
    <>
      {pick('audioinput', 'Micro', calls.microphoneId, 'microphoneId')}
      {pick('videoinput', 'Caméra', calls.cameraId, 'cameraId')}
      {pick('audiooutput', 'Haut-parleur', calls.speakerId, 'speakerId')}
    </>
  );
}

function updateLabel(s: UpdateState | null): string {
  switch (s?.status) {
    case undefined:
      return '…';
    case 'disabled':
      return 'Indisponibles dans cette version (développement ou installation sans serveur de mises à jour).';
    case 'idle':
      return 'Aucune vérification pour l’instant.';
    case 'checking':
      return 'Recherche en cours…';
    case 'up-to-date':
      return `Application à jour (vérifié à ${new Date(s.checkedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}).`;
    case 'downloading':
      return `Téléchargement de la version ${s.version} : ${s.percent} %`;
    case 'ready':
      return `Version ${s.version} prête : elle sera installée au prochain redémarrage.`;
    case 'error':
      return s.message;
  }
}

/** Mises à jour automatiques : état, vérification manuelle, installation immédiate. */
function UpdatesSection() {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    void window.bureau.app.updateState().then(setState);
  }, []);
  useRendererEvents((e) => {
    if (e.type === 'app:update') setState(e.payload);
  });
  const busy = state?.status === 'checking' || state?.status === 'downloading';
  return (
    <section className="field field--stacked" aria-labelledby="updates-title">
      <h2 id="updates-title" className="field__title">
        Mises à jour
      </h2>
      <p className="muted" role="status" data-testid="update-status">
        {updateLabel(state)}
      </p>
      {state && state.status !== 'disabled' && (
        <div className="card__actions">
          {state.status === 'ready' ? (
            <button
              type="button"
              className="button button--primary"
              onClick={() => void window.bureau.app.installUpdate()}
            >
              Redémarrer et installer
            </button>
          ) : (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void window.bureau.app.checkForUpdate().then(setState)}
            >
              Rechercher une mise à jour
            </button>
          )}
        </div>
      )}
    </section>
  );
}
