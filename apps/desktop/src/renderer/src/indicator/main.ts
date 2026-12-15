/**
 * Indicateur permanent de session de bureau à distance (fenêtre toujours au premier plan sur
 * l'ordinateur contrôlé). Une seule action possible : arrêter immédiatement.
 */
interface IndicatorInfo {
  controllerName: string;
  deviceName: string | null;
  allowMouse: boolean;
  allowKeyboard: boolean;
  expiresAt: string;
}

declare global {
  interface Window {
    indicator: { stop(): void; onInfo(cb: (info: IndicatorInfo) => void): void };
  }
}

const who = document.getElementById('who');
const scope = document.getElementById('scope');
const stop = document.getElementById('stop');

window.indicator.onInfo((info) => {
  if (who) who.textContent = `${info.controllerName} contrôle cet ordinateur`;
  const rights = info.allowMouse || info.allowKeyboard ? 'vue et contrôle' : 'vue seulement';
  const until = new Date(info.expiresAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (scope) scope.textContent = ` — ${rights}, jusqu'à ${until} · Ctrl+Alt+Fin pour arrêter`;
});

stop?.addEventListener('click', () => {
  if (stop instanceof HTMLButtonElement) {
    stop.disabled = true;
    stop.textContent = 'Arrêt…';
  }
  window.indicator.stop();
});

export {};
