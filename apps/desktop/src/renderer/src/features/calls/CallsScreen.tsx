import type { Call } from '@bureau/shared';
import { useCallback, useEffect, useState } from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { useAuth } from '../auth/AuthContext';
import { historyLabel } from './call-state';
import { useCalls } from './CallContext';

/** Historique des appels, avec rappel en un clic. */
export function CallsScreen() {
  const { state } = useAuth();
  const myId = state.status === 'authenticated' ? state.user.id : '';
  const { startCall, active } = useCalls();
  const [calls, setCalls] = useState<Call[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const r = await window.bureau.calls.history();
    if (r.ok) setCalls(r.data);
    else setError(r.error.message);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useRendererEvents((e) => {
    if (e.type === 'call:ended' || e.type === 'call:incoming') void reload();
  });

  if (calls === null) {
    return (
      <p className="muted" aria-busy="true">
        {error ?? 'Chargement de l’historique…'}
      </p>
    );
  }

  return (
    <div className="stack">
      {calls.length === 0 ? (
        <p className="muted">Aucun appel pour l'instant. Lancez-en un depuis une conversation.</p>
      ) : (
        <ul className="cards" aria-label="Historique des appels">
          {calls.map((c) => {
            const missed = c.status === 'MISSED' && c.initiator.id !== myId;
            return (
              <li key={c.id} className="card" data-testid="call-history-item">
                <div className="card__head">
                  <strong className={missed ? 'text-danger' : undefined}>{c.title}</strong>
                  <span className="badge">{c.type === 'VIDEO' ? 'Vidéo' : 'Audio'}</span>
                </div>
                <p className="muted">
                  {historyLabel(c, myId)} ·{' '}
                  {new Date(c.createdAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
                  {c.participants.length > 2 && ` · ${c.participants.length} participants`}
                </p>
                {c.conversationId && !active && (
                  <div className="card__actions">
                    <button
                      type="button"
                      className="button"
                      onClick={() => void startCall(c.conversationId as string, c.type)}
                    >
                      Rappeler
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
