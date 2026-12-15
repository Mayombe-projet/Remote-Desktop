import type { RemoteConnection, RemoteSession } from '@bureau/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { HostLink } from './remote-links';

interface Hosting {
  session: RemoteSession;
  controllerConnected: boolean;
  stopping: boolean;
}

/**
 * Agent de l'ordinateur contrôlé. Il ne démarre que sur `remote:host-start`, émis par le processus
 * principal APRÈS le consentement donné dans la boîte de dialogue native. Il diffuse l'écran et
 * transmet les messages reçus au processus principal, qui seul décide de les exécuter.
 */
export function RemoteHostAgent() {
  const [hosting, setHosting] = useState<Hosting | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const sessionId = useRef<string | null>(null);
  const link = useRef<HostLink | null>(null);
  const stream = useRef<MediaStream | null>(null);
  /** Annonce du contrôleur reçue avant que la liaison soit prête. */
  const pendingController = useRef<string | null>(null);
  /** Dernière annonce de contrôleur reçue, quelle que soit la session. */
  const lastAnnounce = useRef<{ sessionId: string; peerId: string } | null>(null);

  const cleanup = useCallback(() => {
    link.current?.close();
    link.current = null;
    for (const t of stream.current?.getTracks() ?? []) t.stop();
    stream.current = null;
    sessionId.current = null;
    pendingController.current = null;
    setHosting(null);
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const stop = useCallback(async () => {
    setHosting((h) => (h ? { ...h, stopping: true } : h));
    cleanup();
    await window.bureau.remote.hostStop();
  }, [cleanup]);

  useRendererEvents((e) => {
    if (e.type === 'remote:host-start') {
      void start(e.payload.connection, e.payload.iceTransportPolicy);
    } else if (e.type === 'remote:controller-ready') {
      // L'annonce peut précéder `remote:host-start` (préparation de la capture) : elle est gardée.
      lastAnnounce.current = e.payload;
      if (e.payload.sessionId !== sessionId.current) return;
      if (link.current) link.current.expectController(e.payload.peerId);
      else pendingController.current = e.payload.peerId;
    } else if (e.type === 'remote:terminated' && e.payload.sessionId === sessionId.current) {
      cleanup();
      setNotice('La session de contrôle à distance est terminée.');
    }
  });

  async function start(connection: RemoteConnection, iceTransportPolicy: RTCIceTransportPolicy) {
    cleanup();
    const { session } = connection;
    sessionId.current = session.id;
    if (connection.remotePeerId) pendingController.current = connection.remotePeerId;
    if (lastAnnounce.current?.sessionId === session.id)
      pendingController.current = lastAnnounce.current.peerId;
    setHosting({ session, controllerConnected: false, stopping: false });

    let media: MediaStream;
    try {
      // La source (écran principal) a été choisie par le processus principal ; usage unique.
      media = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
    } catch (err) {
      // La cause précise (refus, écran introuvable…) aide à diagnostiquer depuis le poste de l'utilisateur.
      const detail = err instanceof Error ? `${err.name} : ${err.message}` : String(err);
      setNotice(`La diffusion de l’écran n’a pas pu démarrer (${detail}) : la session est arrêtée.`);
      await stop();
      return;
    }
    if (sessionId.current !== session.id) {
      for (const t of media.getTracks()) t.stop();
      return;
    }
    stream.current = media;
    media.getVideoTracks()[0]?.addEventListener('ended', () => void stop());

    const l = new HostLink(
      { peer: connection.peer, iceServers: connection.iceServers, iceTransportPolicy },
      media,
      {
        onMessage: (message) => void window.bureau.remote.hostInput(session.id, message),
        onControllerChange: (connected) =>
          setHosting((h) =>
            h && h.session.id === session.id ? { ...h, controllerConnected: connected } : h,
          ),
        onError: (message) => setNotice(message),
      },
    );
    link.current = l;
    try {
      await l.open();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Connexion impossible.');
      await stop();
      return;
    }
    if (pendingController.current) l.expectController(pendingController.current);
  }

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8_000);
    return () => clearTimeout(t);
  }, [notice]);

  return (
    <>
      {hosting && (
        <div className="remote-host-banner" role="alert" data-testid="remote-host-banner">
          <span className="remote-host-banner__dot" aria-hidden="true" />
          <span>
            <strong>{hosting.session.controller.user.fullName}</strong>{' '}
            {hosting.controllerConnected ? 'voit' : 'va voir'} votre écran
            {hosting.session.permissions?.allowMouse ? ' et peut le contrôler' : ' (vue seulement)'}.
          </span>
          <button
            type="button"
            className="button button--danger"
            disabled={hosting.stopping}
            onClick={() => void stop()}
            data-testid="remote-host-stop"
          >
            Arrêter
          </button>
        </div>
      )}
      {notice && (
        <div className="call-notice" role="status" data-testid="remote-host-notice">
          {notice}
          <button type="button" className="link" onClick={() => setNotice(null)}>
            OK
          </button>
        </div>
      )}
    </>
  );
}
