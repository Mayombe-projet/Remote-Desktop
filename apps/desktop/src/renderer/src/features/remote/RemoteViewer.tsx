import type { RemoteConnection } from '@bureau/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type ControlInput,
  ControlSequencer,
  normalizePoint,
  toControlButton,
  toControlKey,
  toScrollSteps,
} from './remote-input';
import { ControllerLink } from './remote-links';

interface Props {
  connection: RemoteConnection;
  iceTransportPolicy: RTCIceTransportPolicy;
  onDisconnect(): void;
}

/**
 * Visionneuse du contrôleur : affiche l'écran distant et, si le propriétaire l'a autorisé, envoie
 * souris et clavier. L'hôte revalide chaque événement : cette interface n'est pas une barrière de
 * sécurité, seulement une commodité.
 */
export function RemoteViewer({ connection, iceTransportPolicy, onDisconnect }: Props) {
  const { session } = connection;
  const allowMouse = session.permissions?.allowMouse ?? false;
  const allowKeyboard = session.permissions?.allowKeyboard ?? false;
  const video = useRef<HTMLVideoElement>(null);
  const link = useRef<ControllerLink | null>(null);
  const seq = useRef(new ControlSequencer());
  const pressedKeys = useRef(new Set<string>());
  const pendingMove = useRef<{ x: number; y: number } | null>(null);
  const frame = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [hasVideo, setHasVideo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = useCallback((event: ControlInput) => {
    link.current?.send(seq.current.next(event));
  }, []);

  useEffect(() => {
    const hostPeerId = connection.remotePeerId;
    if (!hostPeerId) {
      setError('L’ordinateur distant n’est pas prêt. Réessayez dans un instant.');
      return;
    }
    const l = new ControllerLink(
      { peer: connection.peer, iceServers: connection.iceServers, iceTransportPolicy },
      hostPeerId,
      {
        onStream: (stream) => {
          if (video.current) video.current.srcObject = stream;
          setHasVideo(true);
        },
        onReady: setReady,
        onError: setError,
      },
    );
    link.current = l;
    l.open().catch((err: unknown) => setError(err instanceof Error ? err.message : 'Connexion impossible.'));
    return () => {
      link.current = null;
      l.close();
    };
  }, [connection, iceTransportPolicy]);

  // Clavier : capturé au niveau de la fenêtre (avant les raccourcis de l'application).
  useEffect(() => {
    if (!allowKeyboard) return;
    const onKey = (e: KeyboardEvent) => {
      const key = toControlKey(e.key);
      e.preventDefault();
      e.stopPropagation();
      if (!key) return;
      const down = e.type === 'keydown';
      if (down) pressedKeys.current.add(key);
      else if (!pressedKeys.current.delete(key)) return;
      send({ type: down ? 'key.down' : 'key.up', key });
    };
    // Perte du focus : les touches restées enfoncées sont relâchées chez l'hôte.
    const releaseAll = () => {
      for (const key of pressedKeys.current) send({ type: 'key.up', key });
      pressedKeys.current.clear();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', releaseAll);
    return () => {
      releaseAll();
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', releaseAll);
    };
  }, [allowKeyboard, send]);

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const point = (e: React.MouseEvent<HTMLVideoElement>) => {
    const v = e.currentTarget;
    return normalizePoint(e.clientX, e.clientY, v.getBoundingClientRect(), v.videoWidth, v.videoHeight);
  };

  const onMove = (e: React.MouseEvent<HTMLVideoElement>) => {
    if (!allowMouse) return;
    const p = point(e);
    if (!p) return;
    pendingMove.current = p;
    // Un déplacement par image affichée au plus.
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null;
      const m = pendingMove.current;
      pendingMove.current = null;
      if (m) send({ type: 'mouse.move', x: m.x, y: m.y });
    });
  };

  const onButton = (e: React.MouseEvent<HTMLVideoElement>, down: boolean) => {
    if (!allowMouse) return;
    e.preventDefault();
    const button = toControlButton(e.button);
    const p = point(e);
    if (!button || !p) return;
    send({ type: 'mouse.move', x: p.x, y: p.y });
    send({ type: down ? 'mouse.down' : 'mouse.up', button });
  };

  const onWheel = (e: React.WheelEvent<HTMLVideoElement>) => {
    if (!allowMouse) return;
    const dx = toScrollSteps(e.deltaX, e.deltaMode);
    const dy = toScrollSteps(e.deltaY, e.deltaMode);
    if (dx || dy) send({ type: 'mouse.scroll', dx, dy });
  };

  const rights = allowMouse || allowKeyboard ? 'Vue et contrôle' : 'Vue seulement';
  const until = session.permissions
    ? new Date(session.permissions.expiresAt).toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  return (
    <div className="remote-viewer" role="dialog" aria-label="Écran distant" data-testid="remote-viewer">
      <header className="remote-viewer__head">
        <div>
          <h2>
            {session.host.device.name} — {session.host.user.fullName}
          </h2>
          <p className="muted">
            {rights}
            {until && ` · jusqu’à ${until}`} ·{' '}
            <span data-testid="remote-status">
              {error ?? (hasVideo ? (ready ? 'Connecté' : 'Canal de contrôle en attente…') : 'Connexion…')}
            </span>
          </p>
        </div>
        <button
          type="button"
          className="button button--danger"
          onClick={onDisconnect}
          data-testid="remote-disconnect"
        >
          Déconnecter
        </button>
      </header>
      <video
        ref={video}
        className="remote-viewer__video"
        autoPlay
        playsInline
        muted
        data-testid="remote-screen-video"
        style={{ cursor: allowMouse ? 'default' : 'not-allowed' }}
        onMouseMove={onMove}
        onMouseDown={(e) => onButton(e, true)}
        onMouseUp={(e) => onButton(e, false)}
        onContextMenu={(e) => e.preventDefault()}
        onWheel={onWheel}
      />
    </div>
  );
}
