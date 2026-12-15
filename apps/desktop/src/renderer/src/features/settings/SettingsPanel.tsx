import type { UpdateState } from '@bureau/shared';
import { useEffect, useState } from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';

type ThemeMode = 'light' | 'dark' | 'system';
type AppInfo = Awaited<ReturnType<Window['bureau']['app']['getInfo']>>;

const THEME_KEY = 'bureau.theme';

export function SettingsPanel() {
  const [theme, setTheme] = useState<ThemeMode>(
    () => (localStorage.getItem(THEME_KEY) as ThemeMode | null) ?? 'system',
  );
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.bureau.app.getInfo().then(setInfo, () => setError('Informations indisponibles'));
  }, []);

  const changeTheme = (mode: ThemeMode) => {
    setTheme(mode);
    localStorage.setItem(THEME_KEY, mode);
    window.bureau.theme.set(mode).catch(() => setError('Impossible de changer le thème'));
  };

  return (
    <div className="panel">
      <fieldset className="field">
        <legend>Thème</legend>
        {(['system', 'light', 'dark'] as const).map((mode) => (
          <label key={mode} className="radio">
            <input
              type="radio"
              name="theme"
              value={mode}
              checked={theme === mode}
              onChange={() => changeTheme(mode)}
            />
            {mode === 'system' ? 'Système' : mode === 'light' ? 'Clair' : 'Sombre'}
          </label>
        ))}
      </fieldset>

      <dl className="about">
        <dt>Version</dt>
        <dd>{info?.version ?? '…'}</dd>
        <dt>Electron</dt>
        <dd>{info?.electron ?? '…'}</dd>
        <dt>Plateforme</dt>
        <dd>{info?.platform ?? '…'}</dd>
      </dl>
      <UpdatesSection />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}

function updateLabel(s: UpdateState | null): string {
  switch (s?.status) {
    case undefined:
      return '…';
    case 'disabled':
      return 'Indisponibles dans cette version (développement ou installation sans serveur de mises à jour).';
    case 'idle':
      return 'Aucune vérification pour l’instant.';
    case 'checking':
      return 'Recherche en cours…';
    case 'up-to-date':
      return `Application à jour (vérifié à ${new Date(s.checkedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}).`;
    case 'downloading':
      return `Téléchargement de la version ${s.version} : ${s.percent} %`;
    case 'ready':
      return `Version ${s.version} prête : elle sera installée au prochain redémarrage.`;
    case 'error':
      return s.message;
  }
}

/** Mises à jour automatiques : état, vérification manuelle, installation immédiate. */
function UpdatesSection() {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    void window.bureau.app.updateState().then(setState);
  }, []);
  useRendererEvents((e) => {
    if (e.type === 'app:update') setState(e.payload);
  });
  const busy = state?.status === 'checking' || state?.status === 'downloading';
  return (
    <section className="field field--stacked" aria-labelledby="updates-title">
      <h2 id="updates-title" className="field__title">
        Mises à jour
      </h2>
      <p className="muted" role="status" data-testid="update-status">
        {updateLabel(state)}
      </p>
      {state && state.status !== 'disabled' && (
        <div className="card__actions">
          {state.status === 'ready' ? (
            <button
              type="button"
              className="button button--primary"
              onClick={() => void window.bureau.app.installUpdate()}
            >
              Redémarrer et installer
            </button>
          ) : (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void window.bureau.app.checkForUpdate().then(setState)}
            >
              Rechercher une mise à jour
            </button>
          )}
        </div>
      )}
    </section>
  );
}
