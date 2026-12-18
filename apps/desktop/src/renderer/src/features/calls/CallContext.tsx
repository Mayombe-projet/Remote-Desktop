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
import { useSettings } from '../settings/SettingsContext';
import { CallRecorder } from './call-recorder';
import { Ringer } from './ringer';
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
  /** Début de la conversation (premier interlocuteur connecté), pour la durée affichée. */
  connectedAt: number | null;
  /** Appel réduit en vignette : l'utilisateur continue à naviguer dans l'application. */
  minimized: boolean;
  /** Enregistrement local en cours (début, pour la durée affichée). */
  recordingSince: number | null;
}

interface CallsApi {
  incoming: Call[];
  active: ActiveCall | null;
  notice: string | null;
  startCall(conversationId: string, type: CallType): Promise<void>;
  /** `audioOnly` : répondre à un appel vidéo sans caméra. */
  accept(call: Call, options?: { audioOnly?: boolean }): Promise<void>;
  /** Refuser en envoyant un court message dans la conversation. */
  rejectWithMessage(call: Call, message: string): Promise<void>;
  reject(call: Call): Promise<void>;
  hangUp(): Promise<void>;
  toggleAudio(): void;
  toggleVideo(): void;
  /** Démarre le partage de la source choisie dans le sélecteur (identifiant desktopCapturer). */
  shareScreen(sourceId: string): Promise<void>;
  stopScreen(): void;
  switchDevice(kind: 'audioinput' | 'videoinput', deviceId: string): Promise<void>;
  dismissNotice(): void;
  setMinimized(minimized: boolean): void;
  /** Enregistre l'appel (son et images) dans un fichier sur cet ordinateur ; les autres sont prévenus. */
  startRecording(): Promise<void>;
  stopRecording(): Promise<void>;
  /** Dernier enregistrement sauvegardé, pour l'afficher dans l'explorateur. */
  savedRecording: { id: string; fileName: string } | null;
  revealRecording(): void;
  dismissSavedRecording(): void;
  /**
   * Appels en cours dans mes conversations auxquels je ne participe pas (refusé, quitté, ajouté au
   * groupe après le début…) : je peux les rejoindre avec `accept`.
   */
  ongoing: Call[];
}

const CallsContext = createContext<CallsApi | null>(null);

/** Ce que l'enregistrement capte : partages d'écran, caméras (la mienne comprise) et toutes les voix. */
function recordingSources(a: ActiveCall | null, myId: string) {
  if (!a) return { videos: [], audios: [] };
  const name = (userId: string) =>
    a.call.participants.find((p) => p.user.id === userId)?.user.fullName ?? 'Participant';
  const videos: { stream: MediaStream; label: string }[] = [];
  for (const [userId, r] of Object.entries(a.remotes)) {
    if (r.screen) videos.push({ stream: r.screen, label: `Écran de ${name(userId)}` });
  }
  if (a.screenStream) videos.push({ stream: a.screenStream, label: 'Votre écran' });
  for (const [userId, r] of Object.entries(a.remotes)) {
    if (r.camera) videos.push({ stream: r.camera, label: name(userId) });
  }
  videos.push({ stream: a.localStream, label: `${name(myId)} (vous)` });
  const audios = [a.localStream, ...Object.values(a.remotes).flatMap((r) => (r.camera ? [r.camera] : []))];
  return { videos, audios };
}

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
  const { settings } = useSettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const ringer = useRef(new Ringer());
  const activeRef = useRef<ActiveCall | null>(null);
  activeRef.current = active;
  const recorder = useRef<{ id: string; rec: CallRecorder } | null>(null);
  const [ongoingCalls, setOngoingCalls] = useState<Call[]>([]);
  const upsertOngoing = useCallback((call: Call) => {
    setOngoingCalls((list) => {
      const rest = list.filter((c) => c.id !== call.id);
      return call.status === 'RINGING' || call.status === 'ACTIVE' ? [call, ...rest] : rest;
    });
  }, []);
  const refreshOngoing = useCallback(async () => {
    const r = await window.bureau.calls.ongoing();
    if (r.ok) setOngoingCalls(r.data);
  }, []);
  const [savedRecording, setSavedRecording] = useState<{ id: string; fileName: string } | null>(null);

  /** Arrête l'enregistrement en cours et referme le fichier (fin d'appel comprise). */
  const finishRecording = useCallback(async (): Promise<void> => {
    const current = recorder.current;
    if (!current) return;
    recorder.current = null;
    const writeError = await current.rec.stop();
    const r = await window.bureau.calls.recordingStop(current.id);
    if (!r.ok) return setNotice('L’enregistrement n’a pas pu être finalisé.');
    setSavedRecording({ id: current.id, fileName: r.data.fileName });
    if (writeError) setNotice(`Enregistrement interrompu : ${writeError}`);
  }, []);

  const patchRemote = useCallback((userId: string, patch: Partial<RemoteParticipant>) => {
    setActive((a) =>
      a ? { ...a, remotes: { ...a.remotes, [userId]: { ...a.remotes[userId], ...patch } } } : a,
    );
  }, []);

  const cleanup = useCallback(
    (message?: string) => {
      void finishRecording();
      transport.current?.close();
      transport.current = null;
      const a = activeRef.current;
      for (const t of [...(a?.localStream.getTracks() ?? []), ...(a?.screenStream?.getTracks() ?? [])])
        t.stop();
      setActive(null);
      if (message) setNotice(message);
    },
    [finishRecording],
  );

  /**
   * Piste locale arrêtée sans que l'application l'ait demandé (périphérique débranché, capture
   * interrompue par le système) : on la relance et on la remplace dans l'appel, sans raccrocher.
   * Un `stop()` volontaire ne déclenche pas l'événement « ended ».
   */
  const watchTrack = useCallback((track: MediaStreamTrack) => {
    track.addEventListener('ended', () => {
      const a = activeRef.current;
      if (!a || !transport.current || !a.localStream.getTracks().includes(track)) return;
      const c = settingsRef.current.calls;
      const constraints: MediaStreamConstraints =
        track.kind === 'audio'
          ? { audio: { noiseSuppression: c.noiseSuppression, echoCancellation: c.echoCancellation } }
          : { video: { width: 1280, height: 720 } };
      void navigator.mediaDevices
        .getUserMedia(constraints)
        .then(async (fresh) => {
          const next = fresh.getTracks()[0];
          const current = activeRef.current;
          if (!next || !current || current.call.id !== a.call.id || !transport.current) {
            fresh.getTracks().forEach((t) => t.stop());
            return;
          }
          next.enabled = track.kind === 'audio' ? current.local.audio : current.local.video;
          await transport.current.replaceTrack(next);
          current.localStream.removeTrack(track);
          current.localStream.addTrack(next);
          watchTrack(next);
          setActive({ ...current });
        })
        .catch(() =>
          setNotice(track.kind === 'audio' ? 'Le micro s’est arrêté.' : 'La caméra s’est arrêtée.'),
        );
    });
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
          onRemoteStream: (userId, kind, stream) => {
            patchRemote(userId, { [kind]: stream });
            setActive((a) => (a && a.connectedAt === null ? { ...a, connectedAt: Date.now() } : a));
          },
          onRemoteClosed: (userId, kind) => patchRemote(userId, { [kind]: undefined }),
          onRoute: (userId, route) => patchRemote(userId, { route }),
          onError: (message) => setNotice(message),
        },
      );
      transport.current = t;
      // Préférences : rejoindre micro coupé et/ou caméra éteinte.
      const prefs = settingsRef.current.calls;
      const hasCamera = localStream.getVideoTracks().length > 0;
      const local = {
        audio: !prefs.joinMuted,
        video: hasCamera && !prefs.joinCameraOff,
        screen: false,
        recording: false,
      };
      localStream.getAudioTracks().forEach((track) => (track.enabled = local.audio));
      localStream.getVideoTracks().forEach((track) => (track.enabled = local.video));
      setActive({
        call,
        localStream,
        screenStream: null,
        local,
        remotes: {},
        connectedAt: null,
        minimized: false,
        recordingSince: null,
      });
      if (!local.audio || (call.type === 'VIDEO' && !local.video))
        void window.bureau.calls.setMediaState(call.id, local);
      for (const track of localStream.getTracks()) watchTrack(track);
      await t.open();
      for (const p of peersToCall(call, myId)) t.connect(p.userId, p.peerId);
    },
    [myId, patchRemote, watchTrack],
  );

  /** Micro et caméra choisis dans les paramètres ; repli sur ceux du système s'ils sont débranchés. */
  const acquire = async (type: CallType) => {
    const c = settingsRef.current.calls;
    const audio = (id: string | null): MediaTrackConstraints => ({
      noiseSuppression: c.noiseSuppression,
      echoCancellation: c.echoCancellation,
      autoGainControl: true,
      ...(id ? { deviceId: { exact: id } } : {}),
    });
    const video = (id: string | null): MediaTrackConstraints | false =>
      type === 'VIDEO' ? { width: 1280, height: 720, ...(id ? { deviceId: { exact: id } } : {}) } : false;
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: audio(c.microphoneId),
        video: video(c.cameraId),
      });
    } catch (err) {
      const chosen = c.microphoneId || c.cameraId;
      if (!chosen || !(err instanceof DOMException) || err.name !== 'OverconstrainedError') throw err;
      return navigator.mediaDevices.getUserMedia({ audio: audio(null), video: video(null) });
    }
  };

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
      async accept(call, options) {
        setIncoming((list) => list.filter((c) => c.id !== call.id));
        if (activeRef.current) await api.hangUp();
        let stream: MediaStream;
        try {
          stream = await acquire(options?.audioOnly ? 'AUDIO' : call.type);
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
      async rejectWithMessage(call, message) {
        await api.reject(call);
        if (!call.conversationId) return;
        const r = await window.bureau.messages.send(call.conversationId, {
          clientMessageId: crypto.randomUUID(),
          body: message,
        });
        if (!r.ok) setNotice('Appel refusé, mais le message n’a pas pu être envoyé.');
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
        if (!a || a.localStream.getVideoTracks().length === 0) return;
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
        watchTrack(track);
        setActive({ ...a });
      },
      dismissNotice() {
        setNotice(null);
      },
      setMinimized(minimized) {
        setActive((a) => (a ? { ...a, minimized } : a));
      },
      async startRecording() {
        const a = activeRef.current;
        if (!a || recorder.current) return;
        const r = await window.bureau.calls.recordingStart(a.call.id, a.call.title);
        if (!r.ok) return setNotice(r.error.message);
        const id = r.data.recordingId;
        let rec: CallRecorder;
        try {
          rec = new CallRecorder(
            () => recordingSources(activeRef.current, myId),
            async (chunk) => {
              const w = await window.bureau.calls.recordingChunk(id, chunk);
              return w.ok ? null : w.error.message;
            },
          );
          rec.start();
        } catch {
          await window.bureau.calls.recordingStop(id);
          return setNotice('L’enregistrement n’a pas pu démarrer.');
        }
        recorder.current = { id, rec };
        setSavedRecording(null);
        const current = activeRef.current ?? a;
        const local = { ...current.local, recording: true };
        setActive({ ...current, local, recordingSince: Date.now() });
        // Les autres participants voient aussitôt que l'appel est enregistré.
        void window.bureau.calls.setMediaState(current.call.id, local);
      },
      async stopRecording() {
        const a = activeRef.current;
        await finishRecording();
        if (!a) return;
        const current = activeRef.current ?? a;
        const local = { ...current.local, recording: false };
        setActive({ ...current, local, recordingSince: null });
        void window.bureau.calls.setMediaState(current.call.id, local);
      },
      savedRecording,
      revealRecording() {
        if (savedRecording) void window.bureau.calls.recordingReveal(savedRecording.id);
      },
      dismissSavedRecording() {
        setSavedRecording(null);
      },
      ongoing: ongoingCalls.filter(
        (c) =>
          c.id !== active?.call.id &&
          !incoming.some((i) => i.id === c.id) &&
          // Déjà dans l'appel depuis un autre de mes appareils : rien à rejoindre ici.
          !c.participants.some((p) => p.user.id === myId && p.status === 'JOINED') &&
          c.participants.some((p) => p.status === 'JOINED'),
      ),
    }),
    [
      incoming,
      active,
      notice,
      connect,
      cleanup,
      watchTrack,
      finishRecording,
      savedRecording,
      myId,
      ongoingCalls,
    ],
  );

  useRendererEvents((event) => {
    switch (event.type) {
      case 'call:popup-action': {
        // Décroché ou refusé depuis la carte flottante (application réduite ou en arrière-plan).
        const call = incoming.find((c) => c.id === event.payload.callId);
        if (!call) return;
        if (event.payload.action === 'reject') void api.reject(call);
        else void api.accept(call, { audioOnly: event.payload.action === 'accept-audio' });
        return;
      }
      case 'call:incoming': {
        const call = event.payload.call;
        upsertOngoing(call);
        if (activeRef.current?.call.id === call.id) return;
        setIncoming((list) => [...list.filter((c) => c.id !== call.id), call]);
        return;
      }
      case 'call:accepted':
      case 'call:rejected': {
        const call = event.payload.call;
        upsertOngoing(call);
        if (activeRef.current?.call.id === call.id) setActive((a) => (a ? { ...a, call } : a));
        // Décroché ou refusé depuis un autre de mes appareils : la sonnerie s'arrête ici.
        const mine = call.participants.find((p) => p.user.id === myId);
        if (mine && mine.status !== 'INVITED') setIncoming((list) => list.filter((c) => c.id !== call.id));
        return;
      }
      case 'call:ended':
        setIncoming((list) => list.filter((c) => c.id !== event.payload.callId));
        setOngoingCalls((list) => list.filter((c) => c.id !== event.payload.callId));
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
        if (event.payload.connected) void refreshOngoing();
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

  // Sonnerie : appel entrant (si aucun appel en cours), ou tonalité d'attente tant que personne n'a répondu.
  const waiting = active !== null && active.connectedAt === null && active.call.status === 'RINGING';
  const ringing = incoming.length > 0 && active === null;
  useEffect(() => {
    const r = ringer.current;
    if (!settings.calls.ringtone) r.stop();
    else if (ringing) r.start('incoming');
    else if (waiting) r.start('outgoing');
    else r.stop();
  }, [ringing, waiting, settings.calls.ringtone]);
  useEffect(() => () => ringer.current.stop(), []);

  // Déconnexion de l'utilisateur : on libère caméra et micro.
  useEffect(() => {
    if (auth.status !== 'authenticated') {
      cleanup();
      setIncoming([]);
      setOngoingCalls([]);
    } else void refreshOngoing();
  }, [auth.status, cleanup, refreshOngoing]);

  return <CallsContext.Provider value={api}>{children}</CallsContext.Provider>;
}

export function useCalls(): CallsApi {
  const ctx = useContext(CallsContext);
  if (!ctx) throw new Error('useCalls doit être utilisé dans <CallsProvider>');
  return ctx;
}
