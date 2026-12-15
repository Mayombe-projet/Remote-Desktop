import type { RendererEvent } from '@bureau/shared';
import { useEffect, useRef, useState } from 'react';

/** S'abonne aux événements poussés par le processus principal pendant la vie du composant. */
export function useRendererEvents(listener: (event: RendererEvent) => void): void {
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => window.bureau.events.subscribe((e) => ref.current(e)), []);
}

/** État de la connexion temps réel. */
export function useRealtimeStatus(): boolean {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let active = true;
    void window.bureau.realtime.getStatus().then((s) => active && setConnected(s.connected));
    const unsubscribe = window.bureau.events.subscribe((e) => {
      if (e.type === 'realtime:status') setConnected(e.payload.connected);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return connected;
}
