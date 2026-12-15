import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useCalls } from './CallContext';
import { ScreenPicker } from './ScreenPicker';
import { Avatar } from '../../components/Avatar';

function Video({
  stream,
  muted,
  label,
  testId,
}: {
  stream: MediaStream;
  muted?: boolean;
  label: string;
  testId?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} aria-label={label} data-testid={testId} />;
}

function Audio({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return <audio ref={ref} autoPlay />;
}

/** Vue plein écran d'un appel en cours : vignettes, partage d'écran, contrôles. */
export function CallView() {
  const { active, hangUp, toggleAudio, toggleVideo, shareScreen, stopScreen, switchDevice } = useCalls();
  const { state } = useAuth();
  const myName = state.status === 'authenticated' ? state.user.fullName : 'Moi';
  const me = state.status === 'authenticated' ? state.user : null;
  const [picker, setPicker] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [settings, setSettings] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (settings) void navigator.mediaDevices.enumerateDevices().then(setDevices);
  }, [settings]);

  if (!active) return null;
  const { call, local } = active;
  const others = call.participants.filter(
    (p) => p.status === 'JOINED' && p.user.id !== (state.status === 'authenticated' ? state.user.id : ''),
  );
  const sharer = Object.entries(active.remotes).find(([, r]) => r.screen);
  const sharerName = sharer ? call.participants.find((p) => p.user.id === sharer[0])?.user.fullName : null;
  const elapsed = call.startedAt ? Math.max(0, Math.floor((now - Date.parse(call.startedAt)) / 1000)) : null;
  const clock =
    elapsed === null
      ? 'Appel en cours…'
      : `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
  const routes = Object.values(active.remotes)
    .map((r) => r.route)
    .filter(Boolean);
  const route = routes.length === 0 ? null : routes.includes('relay') ? 'Relais TURN' : 'Connexion directe';

  return (
    <section
      className="call"
      role="dialog"
      aria-modal="true"
      aria-labelledby="call-title"
      data-testid="call-view"
    >
      <header className="call__head">
        <div>
          <h2 id="call-title">{call.title}</h2>
          <p className="muted">
            {call.type === 'VIDEO' ? 'Appel vidéo' : 'Appel audio'} ·{' '}
            {call.status === 'RINGING' ? 'Sonnerie…' : clock}
            {route && (
              <span data-testid="connection-route" title="Chemin réseau des médias (chiffrés DTLS-SRTP)">
                {' '}
                · {route}
              </span>
            )}
          </p>
        </div>
        {local.screen && (
          <p className="call__sharing" role="status" data-testid="sharing-indicator">
            Vous partagez votre écran
          </p>
        )}
      </header>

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

      <div className={`call__grid ${sharer ? 'call__grid--strip' : ''}`}>
        {others.length === 0 && <p className="muted call__waiting">En attente des autres participants…</p>}
        {others.map((p) => {
          const remote = active.remotes[p.user.id];
          const videoOn = call.type === 'VIDEO' && remote?.camera && remote.media?.video !== false;
          return (
            <div key={p.user.id} className="call__tile" data-testid="remote-tile" data-user={p.user.username}>
              {remote?.camera &&
                (videoOn ? (
                  <Video stream={remote.camera} label={`Vidéo de ${p.user.fullName}`} testId="remote-video" />
                ) : (
                  <Audio stream={remote.camera} />
                ))}
              {!videoOn && <Avatar user={p.user} size={88} className="call__avatar" />}
              {!remote?.camera && <span className="muted call__connecting">Connexion…</span>}
              <p className="call__tile-name">
                {p.user.fullName}
                {remote?.media?.audio === false && <span data-testid="remote-muted"> · micro coupé</span>}
              </p>
            </div>
          );
        })}
        <div className="call__tile call__tile--self">
          {call.type === 'VIDEO' && local.video ? (
            <Video stream={active.localStream} muted label="Votre vidéo" testId="local-video" />
          ) : me ? (
            <Avatar user={me} size={88} className="call__avatar" />
          ) : (
            <span className="call__avatar">{myName.slice(0, 1)}</span>
          )}
          <p className="call__tile-name">Vous{!local.audio && ' · micro coupé'}</p>
        </div>
      </div>

      {settings && (
        <div className="call__settings">
          {(['audioinput', 'videoinput'] as const)
            .filter((k) => k === 'audioinput' || call.type === 'VIDEO')
            .map((kind) => (
              <label key={kind} className="text-field">
                {kind === 'audioinput' ? 'Micro' : 'Caméra'}
                <select onChange={(e) => void switchDevice(kind, e.target.value)} defaultValue="">
                  <option value="" disabled>
                    Choisir…
                  </option>
                  {devices
                    .filter((d) => d.kind === kind)
                    .map((d, i) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || `${kind === 'audioinput' ? 'Micro' : 'Caméra'} ${i + 1}`}
                      </option>
                    ))}
                </select>
              </label>
            ))}
        </div>
      )}

      <div className="call__controls" role="toolbar" aria-label="Contrôles de l'appel">
        <button type="button" className="call__btn" aria-pressed={!local.audio} onClick={toggleAudio}>
          {local.audio ? 'Couper le micro' : 'Activer le micro'}
        </button>
        {call.type === 'VIDEO' && (
          <button type="button" className="call__btn" aria-pressed={!local.video} onClick={toggleVideo}>
            {local.video ? 'Couper la caméra' : 'Activer la caméra'}
          </button>
        )}
        <button
          type="button"
          className="call__btn"
          onClick={() => (local.screen ? stopScreen() : setPicker(true))}
        >
          {local.screen ? 'Arrêter le partage' : "Partager l'écran"}
        </button>
        <button
          type="button"
          className="call__btn"
          aria-expanded={settings}
          onClick={() => setSettings((v) => !v)}
        >
          Périphériques
        </button>
        <button type="button" className="call__btn call__btn--hangup" onClick={() => void hangUp()}>
          Raccrocher
        </button>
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
