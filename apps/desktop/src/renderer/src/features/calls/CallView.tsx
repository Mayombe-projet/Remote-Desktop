import type { Call } from '@bureau/shared';
import { useEffect, useRef, useState } from 'react';
import { Avatar } from '../../components/Avatar';
import { Icon, type IconName } from '../../components/Icon';
import { useAuth } from '../auth/AuthContext';
import { useSettings } from '../settings/SettingsContext';
import { type ActiveCall, useCalls } from './CallContext';
import { watchLevel } from './ringer';
import { ScreenPicker } from './ScreenPicker';

/** Seuil au-delà duquel un participant est considéré comme en train de parler. */
const SPEAKING = 0.08;

type SinkElement = HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> };

function useSink(ref: React.RefObject<SinkElement | null>) {
  const { settings } = useSettings();
  const speaker = settings.calls.speakerId;
  useEffect(() => {
    const el = ref.current;
    if (el?.setSinkId) void el.setSinkId(speaker ?? '').catch(() => undefined);
  }, [ref, speaker]);
}

function Video({
  stream,
  muted,
  label,
  testId,
  mirrored,
}: {
  stream: MediaStream;
  muted?: boolean;
  label: string;
  testId?: string;
  mirrored?: boolean;
}) {
  const ref = useRef<SinkElement>(null);
  useSink(ref);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return (
    <video
      ref={ref as React.RefObject<HTMLVideoElement>}
      className={mirrored ? 'call__video--mirrored' : undefined}
      autoPlay
      playsInline
      muted={muted}
      aria-label={label}
      data-testid={testId}
    />
  );
}

function Audio({ stream }: { stream: MediaStream }) {
  const ref = useRef<SinkElement>(null);
  useSink(ref);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return <audio ref={ref as React.RefObject<HTMLAudioElement>} autoPlay />;
}

/** Niveaux sonores des interlocuteurs (et le mien), pour signaler qui parle. */
function useLevels(active: ActiveCall | null): Record<string, number> {
  const [levels, setLevels] = useState<Record<string, number>>({});
  const streams = active
    ? [
        ['me', active.localStream] as const,
        ...Object.entries(active.remotes).flatMap(([id, r]) => (r.camera ? [[id, r.camera] as const] : [])),
      ]
    : [];
  const key = streams.map(([id, s]) => `${id}:${s.id}`).join('|');
  useEffect(() => {
    const stops = streams.map(([id, stream]) =>
      watchLevel(stream, (level) =>
        setLevels((l) => (Math.abs((l[id] ?? 0) - level) < 0.02 ? l : { ...l, [id]: level })),
      ),
    );
    return () => stops.forEach((stop) => stop());
    // `key` résume la liste des flux suivis.
  }, [key]);
  return levels;
}

function formatClock(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function useClock(call: Call | undefined, connectedAt: number | null | undefined): string | null {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const since = call?.startedAt ? Date.parse(call.startedAt) : (connectedAt ?? null);
  return since === null ? null : formatClock(Math.max(0, Math.floor((now - since) / 1000)));
}

function ControlButton({
  icon,
  label,
  caption,
  onClick,
  pressed,
  expanded,
  tone,
}: {
  icon: IconName;
  label: string;
  caption: string;
  onClick(): void;
  pressed?: boolean;
  expanded?: boolean;
  tone?: 'off' | 'danger' | 'live';
}) {
  return (
    <button
      type="button"
      className={`call__btn ${tone ? `call__btn--${tone}` : ''}`}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      onClick={onClick}
    >
      <span className="call__btn-icon">
        <Icon name={icon} size={20} />
      </span>
      <span className="call__btn-caption" aria-hidden="true">
        {caption}
      </span>
    </button>
  );
}

/** Durée de l'enregistrement en cours (mm:ss). */
function RecordingClock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <span className="call__recording-time">
      {String(Math.floor(s / 60)).padStart(2, '0')}:{String(s % 60).padStart(2, '0')}
    </span>
  );
}

/** Appel en cours : scène plein écran, ou vignette flottante quand il est réduit. */
export function CallView() {
  const calls = useCalls();
  const { active, hangUp, toggleAudio, toggleVideo, shareScreen, stopScreen, setMinimized } = calls;
  const { startRecording, stopRecording } = calls;
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const [picker, setPicker] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const levels = useLevels(active);
  const clock = useClock(active?.call, active?.connectedAt);

  // Échap réduit l'appel plutôt que de le couper.
  useEffect(() => {
    if (!active || active.minimized) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !picker) setMinimized(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, picker, setMinimized]);

  if (!active) return null;
  const { call, local, minimized } = active;
  const others = call.participants.filter((p) => p.status === 'JOINED' && p.user.id !== me?.id);
  const invited = call.participants.filter((p) => p.status === 'INVITED' && p.user.id !== me?.id);
  const sharer = Object.entries(active.remotes).find(([, r]) => r.screen);
  const sharerName = sharer ? call.participants.find((p) => p.user.id === sharer[0])?.user.fullName : null;
  const routes = Object.values(active.remotes)
    .map((r) => r.route)
    .filter(Boolean);
  const route = routes.length === 0 ? null : routes.includes('relay') ? 'Relais TURN' : 'Connexion directe';
  // Qui enregistre l'appel : moi et/ou d'autres participants (chacun en est averti).
  const recorders = Object.entries(active.remotes)
    .filter(([, r]) => r.media?.recording)
    .map(([id]) => call.participants.find((p) => p.user.id === id)?.user.fullName ?? 'Un participant');
  const waiting = others.length === 0;
  const status = waiting
    ? call.status === 'RINGING'
      ? 'Sonnerie…'
      : 'En attente des autres participants…'
    : (clock ?? 'Connexion…');
  const solo = others.length <= 1 && !sharer;
  const speaking = (id: string) => (levels[id] ?? 0) > SPEAKING;
  const focusId = others[0]?.user.id;

  const selfTile = (
    <div
      className={`call__tile call__tile--self ${local.audio && speaking('me') ? 'call__tile--speaking' : ''}`}
      style={{ '--level': local.audio ? (levels['me'] ?? 0) : 0 } as React.CSSProperties}
    >
      {local.video ? (
        <Video stream={active.localStream} muted mirrored label="Votre vidéo" testId="local-video" />
      ) : (
        me && <Avatar user={me} size={solo ? 56 : 88} className="call__avatar" />
      )}
      <p className="call__tile-name">
        Vous
        {!local.audio && (
          <span className="call__muted-chip" title="Micro coupé">
            <Icon name="micOff" size={12} />
          </span>
        )}
      </p>
    </div>
  );

  return (
    <section
      className={`call ${minimized ? 'call--mini' : ''} ${solo ? 'call--solo' : ''}`}
      role={minimized ? 'region' : 'dialog'}
      aria-modal={minimized ? undefined : true}
      aria-labelledby="call-title"
      data-testid="call-view"
    >
      <header className="call__head">
        <div className="call__identity">
          <h2 id="call-title">{call.title}</h2>
          <p className="call__sub">
            <span className={`call__live ${waiting ? 'call__live--waiting' : ''}`} aria-hidden="true" />
            {call.type === 'VIDEO' ? 'Appel vidéo' : 'Appel audio'}
            {route && (
              <span
                className="call__route"
                data-testid="connection-route"
                title="Chemin réseau des médias (chiffrés de bout en bout par DTLS-SRTP)"
              >
                {route}
              </span>
            )}
          </p>
        </div>
        <p className="call__clock" aria-live="off">
          {status}
        </p>
        <button
          type="button"
          className="call__icon-btn"
          aria-label={minimized ? 'Agrandir l’appel' : 'Réduire l’appel'}
          title={minimized ? 'Agrandir' : 'Réduire (Échap) : continuez à utiliser l’application'}
          onClick={() => setMinimized(!minimized)}
        >
          <Icon name={minimized ? 'grid' : 'stop'} size={16} />
        </button>
      </header>

      {(local.recording || recorders.length > 0) && (
        <p className="call__recording" role="status" data-testid="recording-indicator">
          <span className="call__recording-dot" aria-hidden="true" />
          {local.recording
            ? recorders.length > 0
              ? `Vous et ${recorders.join(', ')} enregistrez l’appel`
              : 'Vous enregistrez l’appel'
            : `${recorders.join(', ')} enregistre${recorders.length > 1 ? 'nt' : ''} l’appel`}
          {local.recording && active.recordingSince !== null && !minimized && (
            <RecordingClock since={active.recordingSince} />
          )}
          {local.recording && (
            <button type="button" className="call__sharing-stop" onClick={() => void stopRecording()}>
              Arrêter
            </button>
          )}
        </p>
      )}

      {local.screen && !minimized && (
        <p className="call__sharing" role="status" data-testid="sharing-indicator">
          <Icon name="screen" size={16} /> Vous partagez votre écran
          <button type="button" className="call__sharing-stop" onClick={stopScreen}>
            Arrêter
          </button>
        </p>
      )}

      <div className="call__stage">
        {sharer?.[1].screen && (
          <div className="call__screen">
            <Video
              stream={sharer[1].screen}
              label={`Écran partagé par ${sharerName ?? ''}`}
              testId="remote-screen"
            />
            <p className="call__tile-name">Écran de {sharerName}</p>
          </div>
        )}

        <div className={`call__grid ${sharer ? 'call__grid--strip' : ''}`} data-count={others.length}>
          {waiting && (
            <div className="call__waiting">
              {invited.slice(0, 3).map((p) => (
                <Avatar key={p.user.id} user={p.user} size={96} className="call__waiting-avatar" />
              ))}
              <p>
                {call.status === 'RINGING'
                  ? `Appel de ${invited.map((p) => p.user.fullName).join(', ') || call.title}…`
                  : 'Personne d’autre n’est encore là.'}
              </p>
            </div>
          )}
          {others.map((p) => {
            const remote = active.remotes[p.user.id];
            const videoOn = call.type === 'VIDEO' && remote?.camera && remote.media?.video !== false;
            const muted = remote?.media?.audio === false;
            return (
              <div
                key={p.user.id}
                className={`call__tile ${!muted && speaking(p.user.id) ? 'call__tile--speaking' : ''} ${p.user.id === focusId ? 'call__tile--focus' : ''}`}
                style={{ '--level': muted ? 0 : (levels[p.user.id] ?? 0) } as React.CSSProperties}
                data-testid="remote-tile"
                data-user={p.user.username}
              >
                {remote?.camera &&
                  (videoOn ? (
                    <Video
                      stream={remote.camera}
                      label={`Vidéo de ${p.user.fullName}`}
                      testId="remote-video"
                    />
                  ) : (
                    <Audio stream={remote.camera} />
                  ))}
                {!videoOn && <Avatar user={p.user} size={minimized ? 44 : 112} className="call__avatar" />}
                {!remote?.camera && <span className="call__connecting">Connexion…</span>}
                <p className="call__tile-name">
                  {p.user.fullName}
                  {muted && (
                    <span className="call__muted-chip" data-testid="remote-muted" title="Micro coupé">
                      <Icon name="micOff" size={12} /> micro coupé
                    </span>
                  )}
                </p>
              </div>
            );
          })}
          {!solo && selfTile}
        </div>
        {solo && <div className="call__pip">{selfTile}</div>}
      </div>

      {devicesOpen && !minimized && (
        <DevicePanel onClose={() => setDevicesOpen(false)} video={call.type === 'VIDEO'} />
      )}

      <div className="call__controls" role="toolbar" aria-label="Contrôles de l'appel">
        <ControlButton
          icon={local.audio ? 'mic' : 'micOff'}
          label={local.audio ? 'Couper le micro' : 'Activer le micro'}
          caption={local.audio ? 'Micro' : 'Micro coupé'}
          pressed={!local.audio}
          tone={local.audio ? undefined : 'off'}
          onClick={toggleAudio}
        />
        {active.localStream.getVideoTracks().length > 0 && (
          <ControlButton
            icon={local.video ? 'video' : 'videoOff'}
            label={local.video ? 'Couper la caméra' : 'Activer la caméra'}
            caption={local.video ? 'Caméra' : 'Caméra éteinte'}
            pressed={!local.video}
            tone={local.video ? undefined : 'off'}
            onClick={toggleVideo}
          />
        )}
        {!minimized && (
          <>
            <ControlButton
              icon="screen"
              label={local.screen ? 'Arrêter le partage' : "Partager l'écran"}
              caption={local.screen ? 'Arrêter' : 'Écran'}
              tone={local.screen ? 'live' : undefined}
              onClick={() => (local.screen ? stopScreen() : setPicker(true))}
            />
            <ControlButton
              icon="record"
              label={local.recording ? 'Arrêter l’enregistrement' : 'Enregistrer l’appel'}
              caption={local.recording ? 'Arrêter' : 'Enregistrer'}
              pressed={local.recording}
              tone={local.recording ? 'danger' : undefined}
              onClick={() => void (local.recording ? stopRecording() : startRecording())}
            />
            <ControlButton
              icon="settings"
              label="Périphériques"
              caption="Réglages"
              expanded={devicesOpen}
              onClick={() => setDevicesOpen((v) => !v)}
            />
          </>
        )}
        <ControlButton
          icon="hangup"
          label="Raccrocher"
          caption="Raccrocher"
          tone="danger"
          onClick={() => void hangUp()}
        />
      </div>

      {picker && (
        <ScreenPicker
          onClose={() => setPicker(false)}
          onPick={(id) => {
            setPicker(false);
            void shareScreen(id);
          }}
        />
      )}
    </section>
  );
}

/** Changement de micro, caméra ou haut-parleur pendant l'appel (mémorisé pour les suivants). */
function DevicePanel({ video, onClose }: { video: boolean; onClose(): void }) {
  const { switchDevice, active } = useCalls();
  const { settings, update } = useSettings();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    void navigator.mediaDevices.enumerateDevices().then(setDevices);
  }, []);
  const current = (kind: 'audioinput' | 'videoinput') =>
    (kind === 'audioinput'
      ? active?.localStream.getAudioTracks()
      : active?.localStream.getVideoTracks())?.[0]?.getSettings().deviceId ?? '';

  const select = (kind: MediaDeviceKind, label: string, value: string, onChange: (id: string) => void) => (
    <label className="call__device">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {kind === 'audiooutput' && <option value="">Par défaut du système</option>}
        {devices
          .filter((d) => d.kind === kind && (kind !== 'audiooutput' || d.deviceId !== 'default'))
          .map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `${label} ${i + 1}`}
            </option>
          ))}
      </select>
    </label>
  );

  return (
    <div className="call__devices" role="group" aria-label="Périphériques de l'appel">
      {select('audioinput', 'Micro', current('audioinput'), (id) => {
        void switchDevice('audioinput', id);
        void update({ calls: { microphoneId: id } });
      })}
      {video &&
        select('videoinput', 'Caméra', current('videoinput'), (id) => {
          void switchDevice('videoinput', id);
          void update({ calls: { cameraId: id } });
        })}
      {select(
        'audiooutput',
        'Haut-parleur',
        settings.calls.speakerId ?? '',
        (id) => void update({ calls: { speakerId: id || null } }),
      )}
      <button type="button" className="call__icon-btn" aria-label="Fermer les réglages" onClick={onClose}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
