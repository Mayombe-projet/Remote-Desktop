import type { Call, CallType, MediaState } from '@bureau/shared';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { useAuth } from '../auth/AuthContext';
import { participantForPeer, peersToCall, stillInCall } from './call-state';
import { type CallTransport, MeshTransport, type Route } from './call-transport';

export interface RemoteParticipant {
  camera?: MediaStream;
  screen?: MediaStream;
  media?: MediaState;
  route?: Route;
}

export interface ActiveCall {
  call: Call;
  localStream: MediaStream;
  screenStream: MediaStream | null;
  local: MediaState;
  remotes: Record<string, RemoteParticipant>;
}

interface CallsApi {
  incoming: Call[];
  active: ActiveCall | null;
  notice: string | null;
  startCall(conversationId: string, type: CallType): Promise<void>;
  accept(call: Call): Promise<void>;
  reject(call: Call): Promise<void>;
  hangUp(): Promise<void>;
  toggleAudio(): void;
  toggleVideo(): void;
  /** Démarre le partage de la source choisie dans le sélecteur (identifiant desktopCapturer). */
  shareScreen(sourceId: string): Promise<void>;
  stopScreen(): void;
  switchDevice(kind: 'audioinput' | 'videoinput', deviceId: string): Promise<void>;
  dismissNotice(): void;
}

const CallsContext = createContext<CallsApi | null>(null);

function mediaError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError') return 'Accès au micro ou à la caméra refusé.';
  if (name === 'NotFoundError') return 'Aucun micro ou aucune caméra détecté.';
  return 'Impossible d’accéder au micro ou à la caméra.';
}

export function CallsProvider({ children }: { children: ReactNode }) {
  const { state: auth } = useAuth();
  const myId = auth.status === 'authenticated' ? auth.user.id : '';
  const [incoming, setIncoming] = useState<Call[]>([]);
  const [active, setActive] = useState<ActiveCall | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const transport = useRef<CallTransport | null>(null);
  const activeRef = useRef<ActiveCall | null>(null);
  activeRef.current = active;

  const patchRemote = useCallback((userId: string, patch: Partial<RemoteParticipant>) => {
    setActive((a) =>
      a ? { ...a, remotes: { ...a.remotes, [userId]: { ...a.remotes[userId], ...patch } } } : a,
    );
  }, []);

  const cleanup = useCallback((message?: string) => {
    transport.current?.close();
    transport.current = null;
    const a = activeRef.current;
    for (const t of [...(a?.localStream.getTracks() ?? []), ...(a?.screenStream?.getTracks() ?? [])])
      t.stop();
    setActive(null);
    if (message) setNotice(message);
  }, []);

  /** Établit les médias à partir de la session renvoyée par l'API (démarrage ou acceptation). */
  const connect = useCallback(
    async (
      session: Awaited<ReturnType<typeof window.bureau.calls.join>> & { ok: true },
      localStream: MediaStream,
    ) => {
      const { call, peer, iceServers, iceTransportPolicy } = session.data;
      const t = new MeshTransport(
        { peer, iceServers, iceTransportPolicy },
        localStream,
        async (peerId) => {
          const current = activeRef.current?.call ?? call;
          const known = participantForPeer(current, peerId);
          if (known) return known;
          // Annonce éventuellement pas encore reçue : on relit l'appel auprès du serveur.
          const r = await window.bureau.calls.get(call.id);
          if (!r.ok) return null;
          setActive((a) => (a ? { ...a, call: r.data } : a));
          return participantForPeer(r.data, peerId);
        },
        {
          onRemoteStream: (userId, kind, stream) => patchRemote(userId, { [kind]: stream }),
          onRemoteClosed: (userId, kind) => patchRemote(userId, { [kind]: undefined }),
          onRoute: (userId, route) => patchRemote(userId, { route }),
          onError: (message) => setNotice(message),
        },
      );
      transport.current = t;
      setActive({
        call,
        localStream,
        screenStream: null,
        local: { audio: true, video: call.type === 'VIDEO', screen: false },
        remotes: {},
      });
      await t.open();
      for (const p of peersToCall(call, myId)) t.connect(p.userId, p.peerId);
    },
    [myId, patchRemote],
  );

  const acquire = (type: CallType) =>
    navigator.mediaDevices.getUserMedia({
      audio: true,
      video: type === 'VIDEO' ? { width: 1280, height: 720 } : false,
    });

  const api = useMemo<CallsApi>(
    () => ({
      incoming,
      active,
      notice,
      async startCall(conversationId, type) {
        if (activeRef.current) return setNotice('Un appel est déjà en cours.');
        let stream: MediaStream;
        try {
          stream = await acquire(type);
        } catch (err) {
          return setNotice(mediaError(err));
        }
        const r = await window.bureau.calls.start(conversationId, type);
        if (!r.ok) {
          stream.getTracks().forEach((t) => t.stop());
          return setNotice(r.error.message);
        }
        try {
          await connect(r, stream);
        } catch (err) {
          await window.bureau.calls.end(r.data.call.id);
          cleanup(err instanceof Error ? err.message : 'Échec de la connexion à l’appel.');
        }
      },
      async accept(call) {
        setIncoming((list) => list.filter((c) => c.id !== call.id));
        if (activeRef.current) await api.hangUp();
        let stream: MediaStream;
        try {
          stream = await acquire(call.type);
        } catch (err) {
          await window.bureau.calls.reject(call.id);
          return setNotice(mediaError(err));
        }
        const r = await window.bureau.calls.join(call.id);
        if (!r.ok) {
          stream.getTracks().forEach((t) => t.stop());
          return setNotice(r.error.message);
        }
        try {
          await connect(r, stream);
        } catch (err) {
          await window.bureau.calls.leave(call.id);
          cleanup(err instanceof Error ? err.message : 'Échec de la connexion à l’appel.');
        }
      },
      async reject(call) {
        setIncoming((list) => list.filter((c) => c.id !== call.id));
        await window.bureau.calls.reject(call.id);
      },
      async hangUp() {
        const a = activeRef.current;
        if (!a) return;
        cleanup();
        await window.bureau.calls.end(a.call.id);
      },
      toggleAudio() {
        const a = activeRef.current;
        if (!a) return;
        const audio = !a.local.audio;
        a.localStream.getAudioTracks().forEach((t) => (t.enabled = audio));
        const local = { ...a.local, audio };
        setActive({ ...a, local });
        void window.bureau.calls.setMediaState(a.call.id, local);
      },
      toggleVideo() {
        const a = activeRef.current;
        if (!a || a.call.type !== 'VIDEO') return;
        const video = !a.local.video;
        a.localStream.getVideoTracks().forEach((t) => (t.enabled = video));
        const local = { ...a.local, video };
        setActive({ ...a, local });
        void window.bureau.calls.setMediaState(a.call.id, local);
      },
      async shareScreen(sourceId) {
        const a = activeRef.current;
        if (!a || !transport.current) return;
        // Le processus principal ne fournira QUE cette source, une seule fois.
        await window.bureau.screen.selectSource(sourceId);
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
        } catch {
          return setNotice('Le partage d’écran n’a pas pu démarrer.');
        }
        stream.getVideoTracks()[0]?.addEventListener('ended', () => api.stopScreen());
        transport.current.setScreen(stream);
        const local = { ...a.local, screen: true };
        setActive({ ...a, screenStream: stream, local });
        void window.bureau.calls.setMediaState(a.call.id, local);
      },
      stopScreen() {
        const a = activeRef.current;
        if (!a?.screenStream) return;
        transport.current?.setScreen(null);
        a.screenStream.getTracks().forEach((t) => t.stop());
        const local = { ...a.local, screen: false };
        setActive({ ...a, screenStream: null, local });
        void window.bureau.calls.setMediaState(a.call.id, local);
      },
      async switchDevice(kind, deviceId) {
        const a = activeRef.current;
        if (!a || !transport.current) return;
        const constraints =
          kind === 'audioinput'
            ? { audio: { deviceId: { exact: deviceId } } }
            : { video: { deviceId: { exact: deviceId } } };
        const fresh = await navigator.mediaDevices.getUserMedia(constraints);
        const track = fresh.getTracks()[0];
        if (!track) return;
        const old =
          kind === 'audioinput' ? a.localStream.getAudioTracks()[0] : a.localStream.getVideoTracks()[0];
        track.enabled = kind === 'audioinput' ? a.local.audio : a.local.video;
        await transport.current.replaceTrack(track);
        if (old) {
          a.localStream.removeTrack(old);
          old.stop();
        }
        a.localStream.addTrack(track);
        setActive({ ...a });
      },
      dismissNotice() {
        setNotice(null);
      },
    }),
    [incoming, active, notice, connect, cleanup],
  );

  useRendererEvents((event) => {
    switch (event.type) {
      case 'call:incoming': {
        const call = event.payload.call;
        if (activeRef.current?.call.id === call.id) return;
        setIncoming((list) => [...list.filter((c) => c.id !== call.id), call]);
        return;
      }
      case 'call:accepted':
      case 'call:rejected': {
        const call = event.payload.call;
        if (activeRef.current?.call.id === call.id) setActive((a) => (a ? { ...a, call } : a));
        // Décroché ou refusé depuis un autre de mes appareils : la sonnerie s'arrête ici.
        const mine = call.participants.find((p) => p.user.id === myId);
        if (mine && mine.status !== 'INVITED') setIncoming((list) => list.filter((c) => c.id !== call.id));
        return;
      }
      case 'call:ended':
        setIncoming((list) => list.filter((c) => c.id !== event.payload.callId));
        if (activeRef.current?.call.id === event.payload.callId) {
          const reasons = {
            ended: 'Appel terminé.',
            missed: 'Sans réponse.',
            rejected: 'Appel refusé.',
            empty: 'Appel terminé.',
          };
          cleanup(reasons[event.payload.reason]);
        }
        return;
      case 'call:participant-left':
        if (activeRef.current?.call.id === event.payload.callId) {
          transport.current?.disconnect(event.payload.userId);
          setActive((a) => {
            if (!a) return a;
            const remotes = Object.fromEntries(
              Object.entries(a.remotes).filter(([id]) => id !== event.payload.userId),
            );
            return { ...a, remotes };
          });
        }
        return;
      case 'call:media-state':
        if (activeRef.current?.call.id === event.payload.callId)
          patchRemote(event.payload.userId, { media: event.payload.media });
        return;
      case 'auth:expired':
        cleanup();
        setIncoming([]);
        return;
      case 'realtime:status': {
        const a = activeRef.current;
        if (!event.payload.connected || !a) return;
        // Reconnexion : l'appel a pu se terminer, ou m'avoir retiré, pendant la coupure.
        const callId = a.call.id;
        void window.bureau.calls.get(callId).then((r) => {
          if (activeRef.current?.call.id !== callId) return;
          if (r.ok && stillInCall(r.data, myId)) {
            setActive((x) => (x ? { ...x, call: r.data } : x));
            return;
          }
          if (!r.ok && r.error.code === 'NETWORK') return;
          cleanup('L’appel s’est terminé pendant la coupure réseau.');
        });
        return;
      }
      default:
    }
  });

  // Déconnexion de l'utilisateur : on libère caméra et micro.
  useEffect(() => {
    if (auth.status !== 'authenticated') {
      cleanup();
      setIncoming([]);
    }
  }, [auth.status, cleanup]);

  return <CallsContext.Provider value={api}>{children}</CallsContext.Provider>;
}

export function useCalls(): CallsApi {
  const ctx = useContext(CallsContext);
  if (!ctx) throw new Error('useCalls doit être utilisé dans <CallsProvider>');
  return ctx;
}
