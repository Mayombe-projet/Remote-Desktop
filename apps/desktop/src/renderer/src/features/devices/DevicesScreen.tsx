import type { DeviceSummary, SessionSummary } from '@bureau/shared';
import { useCallback, useEffect, useState } from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';

const PLATFORM: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : 'jamais';
}

export function DevicesScreen() {
  const [devices, setDevices] = useState<DeviceSummary[] | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  /** Recharge les listes ; ne touche au message d'erreur qu'en cas d'échec du chargement lui-même. */
  const load = useCallback(async () => {
    const [d, s] = await Promise.all([window.bureau.devices.list(), window.bureau.sessions.list()]);
    if (d.ok) setDevices(d.data);
    if (s.ok) setSessions(s.data);
    if (!d.ok || !s.ok) setError(!d.ok ? d.error.message : !s.ok ? s.error.message : null);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Mise à jour en direct : connexion/déconnexion d'un appareil, modification depuis un autre appareil.
  useRendererEvents((event) => {
    if (event.type === 'device:online' || event.type === 'device:offline') {
      const online = event.type === 'device:online';
      const lastSeenAt = event.type === 'device:offline' ? event.payload.lastSeenAt : null;
      setDevices(
        (list) =>
          list?.map((d) =>
            d.id === event.payload.deviceId ? { ...d, online, lastSeenAt: lastSeenAt ?? d.lastSeenAt } : d,
          ) ?? null,
      );
    }
    if (event.type === 'device:changed') void load();
  });

  /** Exécute une action puis recharge ; le message d'échec de l'action reste affiché après rechargement. */
  async function run(action: () => Promise<{ ok: boolean; error?: { message: string } }>) {
    setError(null);
    const r = await action();
    await load();
    if (!r.ok) setError(r.error?.message ?? 'Erreur inattendue.');
  }

  if (!devices || !sessions) {
    return (
      <p className="muted" aria-busy="true">
        {error ?? 'Chargement des appareils…'}
      </p>
    );
  }

  return (
    <div className="stack">
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      <section aria-labelledby="devices-title">
        <h2 id="devices-title">Appareils</h2>
        <ul className="cards">
          {devices.map((d) => (
            <li key={d.id} className="card" data-testid={`device-${d.id}`}>
              <div className="card__head">
                <span className={`dot ${d.online ? 'dot--on' : ''}`} aria-hidden="true" />
                {renaming?.id === d.id ? (
                  <form
                    className="inline-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const name = renaming.name;
                      setRenaming(null);
                      void run(() => window.bureau.devices.update(d.id, { name }));
                    }}
                  >
                    <input
                      aria-label="Nouveau nom de l'appareil"
                      value={renaming.name}
                      maxLength={64}
                      autoFocus
                      onChange={(e) => setRenaming({ id: d.id, name: e.target.value })}
                    />
                    <button className="button" type="submit">
                      OK
                    </button>
                  </form>
                ) : (
                  <strong>{d.name}</strong>
                )}
                {d.current && <span className="badge">Cet appareil</span>}
              </div>
              <p className="muted">
                {PLATFORM[d.platform] ?? d.platform} {d.osVersion} · application {d.appVersion} ·{' '}
                {d.online ? 'en ligne' : `vu ${formatDate(d.lastSeenAt)}`}
              </p>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={d.remoteControlEnabled}
                  disabled={!d.current && !d.remoteControlEnabled}
                  onChange={(e) =>
                    void run(() =>
                      window.bureau.devices.update(d.id, { remoteControlEnabled: e.target.checked }),
                    )
                  }
                />
                Autoriser les demandes de contrôle à distance
              </label>
              {!d.current && !d.remoteControlEnabled && (
                <p className="text-field__hint">Ne peut être activé que depuis l'appareil lui-même.</p>
              )}
              <div className="card__actions">
                <button
                  type="button"
                  className="button"
                  onClick={() => setRenaming({ id: d.id, name: d.name })}
                >
                  Renommer
                </button>
                {!d.current && (
                  <button
                    type="button"
                    className="button button--danger"
                    onClick={() => {
                      if (
                        window.confirm(`Dissocier « ${d.name} » ? Ses sessions seront fermées immédiatement.`)
                      ) {
                        void run(() => window.bureau.devices.revoke(d.id));
                      }
                    }}
                  >
                    Dissocier
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="sessions-title">
        <h2 id="sessions-title">Sessions ouvertes</h2>
        <ul className="cards">
          {sessions.map((s) => (
            <li key={s.id} className="card">
              <div className="card__head">
                <strong>{s.device?.name ?? 'Appareil inconnu'}</strong>
                {s.current && <span className="badge">Session actuelle</span>}
              </div>
              <p className="muted">
                Ouverte le {formatDate(s.createdAt)} · dernière activité {formatDate(s.lastUsedAt)}
                {s.ip ? ` · ${s.ip}` : ''}
              </p>
              {!s.current && (
                <div className="card__actions">
                  <button
                    type="button"
                    className="button"
                    onClick={() => void run(() => window.bureau.sessions.revoke(s.id))}
                  >
                    Fermer cette session
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="button button--danger"
          onClick={() => {
            if (window.confirm('Fermer toutes les sessions, y compris celle-ci ?')) {
              void window.bureau.sessions.revokeAll();
            }
          }}
        >
          Déconnecter tous les appareils
        </button>
      </section>
    </div>
  );
}
