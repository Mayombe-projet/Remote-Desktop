import { type FileTransferEvent, formatBytes } from '@bureau/shared';
import { useState } from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';

/** Suit les transferts poussés par le processus principal (dépôts et téléchargements). */
export function useTransfers(): FileTransferEvent[] {
  const [transfers, setTransfers] = useState<FileTransferEvent[]>([]);
  useRendererEvents((event) => {
    if (event.type !== 'file:transfer') return;
    const t = event.payload;
    setTransfers((list) => [t, ...list.filter((x) => x.transferId !== t.transferId)].slice(0, 20));
    // Les transferts réussis disparaissent après quelques secondes.
    if (t.state === 'done') {
      setTimeout(
        () =>
          setTransfers((list) => list.filter((x) => !(x.transferId === t.transferId && x.state === 'done'))),
        6_000,
      );
    }
  });
  return transfers;
}

const STATE_LABEL: Record<FileTransferEvent['state'], string> = {
  running: 'en cours',
  done: 'terminé',
  failed: 'échec',
  canceled: 'annulé',
};

export function TransferList({ transfers }: { transfers: FileTransferEvent[] }) {
  if (transfers.length === 0) return null;
  return (
    <ul className="transfers" aria-label="Transferts" aria-live="polite">
      {transfers.map((t) => {
        const pct = t.total > 0 ? Math.round((t.loaded / t.total) * 100) : 0;
        return (
          <li key={t.transferId} className={`transfer transfer--${t.state}`} data-testid="transfer">
            <div className="transfer__head">
              <span>
                {t.direction === 'upload' ? 'Envoi' : 'Téléchargement'} · <strong>{t.name}</strong>
              </span>
              <span className="muted">
                {t.state === 'running'
                  ? `${pct} % · ${formatBytes(t.loaded)} / ${formatBytes(t.total)}`
                  : STATE_LABEL[t.state]}
              </span>
            </div>
            {t.state === 'running' && (
              <div className="transfer__bar">
                <progress max={100} value={pct} aria-label={`Progression de ${t.name}`} />
                <button
                  type="button"
                  className="link"
                  onClick={() => void window.bureau.files.cancelTransfer(t.transferId)}
                >
                  Annuler
                </button>
              </div>
            )}
            {t.error && t.state !== 'running' && <p className="form__error">{t.error}</p>}
            {t.direction === 'download' && t.state === 'done' && (
              <button
                type="button"
                className="link"
                onClick={() => void window.bureau.files.reveal(t.transferId)}
              >
                Afficher dans le dossier
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
