import { useEffect, useState } from 'react';

type Source = { id: string; name: string; kind: 'screen' | 'window'; thumbnail: string };

/**
 * Sélecteur de partage d'écran : l'utilisateur choisit explicitement l'écran ou la fenêtre partagé.
 * Rien n'est partagé sans ce choix.
 */
export function ScreenPicker({ onPick, onClose }: { onPick(sourceId: string): void; onClose(): void }) {
  const [sources, setSources] = useState<Source[] | null>(null);

  useEffect(() => {
    void window.bureau.screen.listSources().then(setSources);
  }, []);

  return (
    <div className="screen-picker" role="dialog" aria-modal="true" aria-labelledby="screen-picker-title">
      <div className="screen-picker__panel">
        <header className="side-panel__head">
          <h2 id="screen-picker-title">Que voulez-vous partager ?</h2>
          <button type="button" className="link" onClick={onClose}>
            Annuler
          </button>
        </header>
        {sources === null ? (
          <p className="muted">Recherche des écrans et fenêtres…</p>
        ) : (
          <ul className="screen-picker__grid">
            {sources.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="screen-picker__item"
                  onClick={() => onPick(s.id)}
                  data-testid="screen-source"
                >
                  <img src={s.thumbnail} alt="" />
                  <span>
                    {s.kind === 'screen' ? 'Écran — ' : ''}
                    {s.name}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
