import { VOICE_NOTE_MAX_SECONDS } from '@bureau/shared';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';

/**
 * Enregistrement d'une note vocale à la place de la zone de saisie : durée, niveau du micro,
 * Annuler ou Envoyer. Arrêt automatique (et envoi) à la durée maximale.
 */
export function VoiceRecorder({
  deviceId,
  onSend,
  onCancel,
  onError,
}: {
  deviceId: string | null;
  onSend(data: Uint8Array): void;
  onCancel(): void;
  onError(message: string): void;
}) {
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const sendOnStop = useRef(false);
  const cbs = useRef({ onSend, onCancel, onError });
  cbs.current = { onSend, onCancel, onError };

  useEffect(() => {
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let disposed = false;
    const started = Date.now();

    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { ideal: deviceId } } : true,
        });
      } catch {
        cbs.current.onError('Micro inaccessible : vérifiez qu’il est branché et autorisé.');
        return cbs.current.onCancel();
      }
      if (disposed) return stream.getTracks().forEach((t) => t.stop());
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 48_000,
      });
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.current.push(e.data);
      };
      rec.onstop = async () => {
        stream?.getTracks().forEach((t) => t.stop());
        if (!sendOnStop.current) return;
        const blob = new Blob(chunks.current, { type: 'audio/webm' });
        if (blob.size === 0) return cbs.current.onCancel();
        cbs.current.onSend(new Uint8Array(await blob.arrayBuffer()));
      };
      rec.start(1000);
      recorder.current = rec;

      // Niveau du micro : montre que le son est bien capté.
      ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      timer = setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        setLevel(Math.min(1, peak / 64));
        const s = Math.floor((Date.now() - started) / 1000);
        setSeconds(s);
        if (s >= VOICE_NOTE_MAX_SECONDS) stop(true);
      }, 100);
    })();

    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
      void ctx?.close().catch(() => undefined);
      if (recorder.current?.state === 'recording') recorder.current.stop();
      else stream?.getTracks().forEach((t) => t.stop());
    };
  }, [deviceId]);

  function stop(send: boolean) {
    sendOnStop.current = send;
    if (recorder.current?.state === 'recording') recorder.current.stop();
    if (!send) cbs.current.onCancel();
  }

  const left = VOICE_NOTE_MAX_SECONDS - seconds;

  return (
    <div className="voice-rec" role="group" aria-label="Note vocale en cours" data-testid="voice-recorder">
      <button
        type="button"
        className="composer__icon"
        aria-label="Annuler la note vocale"
        title="Annuler"
        onClick={() => stop(false)}
      >
        <Icon name="trash" size={18} />
      </button>
      <span className="voice-rec__dot" aria-hidden="true" />
      <span className="voice-rec__time" aria-live="off">
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
      </span>
      <span className="voice-rec__meter" aria-hidden="true">
        <span style={{ transform: `scaleX(${0.04 + level * 0.96})` }} />
      </span>
      <span className="voice-rec__hint muted">{left <= 30 ? `Encore ${left} s` : 'Enregistrement…'}</span>
      <button
        type="button"
        className="composer__send"
        aria-label="Envoyer la note vocale"
        title="Envoyer"
        onClick={() => stop(true)}
      >
        <Icon name="send" size={18} />
      </button>
    </div>
  );
}
