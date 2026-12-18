import { type Attachment, VOICE_NOTE_MAX_SECONDS } from '@bureau/shared';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';

export const isVoiceNote = (a: Attachment) => a.available && a.mimeType.startsWith('audio/');

const clock = (s: number) => {
  const t = Math.max(0, Math.floor(Number.isFinite(s) ? s : 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

/**
 * Lecture d'une note vocale dans le fil : le son n'est téléchargé qu'au premier appui sur Lecture,
 * puis lu depuis la mémoire (URL blob). Barre de progression cliquable, durée affichée.
 */
export function VoiceNote({ attachment }: { attachment: Attachment }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused' | 'error'>('idle');
  const [pos, setPos] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );

  async function toggle() {
    const el = audio.current;
    if (url && el) {
      if (el.paused) void el.play();
      else el.pause();
      return;
    }
    setState('loading');
    const r = await window.bureau.files.audio(attachment.id);
    if (!r.ok) return setState('error');
    const bytes = Uint8Array.from(atob(r.data.base64), (c) => c.charCodeAt(0));
    setUrl(URL.createObjectURL(new Blob([bytes], { type: r.data.mimeType })));
  }

  // Les WebM de MediaRecorder n'annoncent pas leur durée : on la fait calculer avant la lecture.
  function onLoaded() {
    const el = audio.current;
    if (!el) return;
    const start = () => {
      el.currentTime = 0;
      setDuration(el.duration);
      void el.play();
    };
    if (Number.isFinite(el.duration)) return start();
    const done = () => {
      el.removeEventListener('durationchange', done);
      start();
    };
    el.addEventListener('durationchange', done);
    el.currentTime = VOICE_NOTE_MAX_SECONDS * 10;
  }

  const progress = duration > 0 ? Math.min(1, pos / duration) : 0;

  return (
    <div className="voice" data-testid="voice-note">
      <button
        type="button"
        className="voice__play"
        aria-label={state === 'playing' ? 'Mettre en pause' : 'Écouter la note vocale'}
        onClick={() => void toggle()}
        disabled={state === 'loading'}
      >
        <Icon name={state === 'playing' ? 'pause' : 'play'} size={16} />
      </button>
      <div className="voice__body">
        <input
          type="range"
          className="voice__bar"
          aria-label="Position dans la note vocale"
          min={0}
          max={1000}
          value={Math.round(progress * 1000)}
          disabled={!url || duration === 0}
          style={{ '--p': `${progress * 100}%` } as React.CSSProperties}
          onChange={(e) => {
            const el = audio.current;
            if (el && duration) el.currentTime = (Number(e.target.value) / 1000) * duration;
          }}
        />
        <span className="voice__time">
          {state === 'error'
            ? 'Lecture impossible'
            : state === 'loading'
              ? 'Chargement…'
              : duration
                ? `${clock(pos)} / ${clock(duration)}`
                : 'Note vocale'}
        </span>
      </div>
      <Icon name="mic" size={16} className="voice__mic" />
      {url && (
        <audio
          ref={audio}
          src={url}
          preload="auto"
          onLoadedMetadata={onLoaded}
          onTimeUpdate={(e) => duration && setPos(e.currentTarget.currentTime)}
          onPlay={() => setState('playing')}
          onPause={() => setState('paused')}
          onEnded={() => {
            setState('paused');
            setPos(0);
          }}
        />
      )}
    </div>
  );
}
