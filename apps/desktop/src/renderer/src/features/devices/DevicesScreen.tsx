import type { DeviceSummary, SessionSummary } from '@bureau/shared';
import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/Icon';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { TrustedPeople } from './TrustedPeople';

const PLATFORM: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : 'jamais';
}

/** « il y a 5 min », « hier à 14:02 »… pour la dernière présence d'un appareil hors ligne. */
function formatSeen(iso: string | null): string {
  if (!iso) return 'jamais vu';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return "vu à l'instant";
  if (diff < 3600) return `vu il y a ${Math.round(diff / 60)} min`;
  if (diff < 86_400) return `vu il y a ${Math.round(diff / 3600)} h`;
  return `vu le ${formatDate(iso)}`;
}

type Confirm = { kind: 'revoke-device'; device: DeviceSummary } | { kind: 'revoke-all' } | null;

export function DevicesScreen() {
  const [devices, setDevices] = useState<DeviceSummary[] | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);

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

  async function confirmAction() {
    if (!confirm) return;
    setBusy(true);
    if (confirm.kind === 'revoke-device') {
      const id = confirm.device.id;
      await run(() => window.bureau.devices.revoke(id));
    } else {
      await window.bureau.sessions.revokeAll();
    }
    setBusy(false);
    setConfirm(null);
  }

  if (!devices || !sessions) {
    return (
      <p className="muted" aria-busy="true">
        {error ?? 'Chargement des appareils…'}
      </p>
    );
  }

  // L'appareil courant en premier, puis ceux en ligne.
  const ordered = [...devices].sort(
    (a, b) => Number(b.current) - Number(a.current) || Number(b.online) - Number(a.online),
  );

  return (
    <div className="devices-page">
      {error && (
        <p className="form__error devices-page__error" role="alert">
          {error}
        </p>
      )}

      <div className="devices-page__main">
        <section aria-labelledby="devices-title">
          <h2 id="devices-title">Appareils</h2>
          <ul className="cards">
            {ordered.map((d) => (
              <li
                key={d.id}
                className={`card device${d.online ? ' device--online' : ''}${d.current ? ' device--current' : ''}`}
                data-testid={`device-${d.id}`}
              >
                <div className="device__main">
                  <span className="device__icon" aria-hidden="true">
                    <Icon
                      name={d.platform === 'win32' || d.platform === 'linux' ? 'devices' : 'remote'}
                      size={24}
                    />
                    <span className={`dot ${d.online ? 'dot--on' : ''}`} />
                  </span>

                  <div className="device__body">
                    <div className="device__title">
                      {renaming?.id === d.id ? (
                        <form
                          className="inline-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            const name = renaming.name.trim();
                            setRenaming(null);
                            if (name && name !== d.name) {
                              void run(() => window.bureau.devices.update(d.id, { name }));
                            }
                          }}
                        >
                          <input
                            aria-label="Nouveau nom de l'appareil"
                            value={renaming.name}
                            maxLength={64}
                            autoFocus
                            onChange={(e) => setRenaming({ id: d.id, name: e.target.value })}
                            onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
                          />
                          <button className="button button--small button--primary" type="submit">
                            OK
                          </button>
                          <button
                            className="button button--small"
                            type="button"
                            onClick={() => setRenaming(null)}
                          >
                            Annuler
                          </button>
                        </form>
                      ) : (
                        <strong className="device__name">{d.name}</strong>
                      )}
                      {d.current && <span className="badge">Cet appareil</span>}
                    </div>
                    <p className="device__meta">
                      {PLATFORM[d.platform] ?? d.platform} {d.osVersion}
                      <span aria-hidden="true" className="device__sep" />
                      Application {d.appVersion}
                    </p>
                  </div>

                  <span className={`device__state${d.online ? ' device__state--on' : ''}`}>
                    {d.online ? 'en ligne' : formatSeen(d.lastSeenAt)}
                  </span>
                </div>

                <div className="device__footer">
                  <label className="toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={d.remoteControlEnabled}
                      disabled={!d.current && !d.remoteControlEnabled}
                      onChange={(e) =>
                        void run(() =>
                          window.bureau.devices.update(d.id, { remoteControlEnabled: e.target.checked }),
                        )
                      }
                    />
                    <span className="toggle__track" aria-hidden="true" />
                    <span className="toggle__text">
                      Autoriser les demandes de contrôle à distance
                      <span className="toggle__hint">
                        {!d.current && !d.remoteControlEnabled
                          ? "Ne peut être activé que depuis l'appareil lui-même."
                          : d.remoteControlEnabled
                            ? 'Chaque demande vous sera soumise : vous choisissez vue seule ou contrôle.'
                            : 'Personne ne peut demander à voir ou contrôler cet écran.'}
                      </span>
                    </span>
                  </label>

                  <div className="device__actions">
                    {renaming?.id !== d.id && (
                      <button
                        type="button"
                        className="button button--small button--ghost"
                        onClick={() => setRenaming({ id: d.id, name: d.name })}
                      >
                        <Icon name="edit" size={16} />
                        Renommer
                      </button>
                    )}
                    {!d.current && (
                      <button
                        type="button"
                        className="button button--small button--ghost button--danger-text"
                        onClick={() => setConfirm({ kind: 'revoke-device', device: d })}
                      >
                        <Icon name="trash" size={16} />
                        Dissocier
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="sessions-title">
          <h2 id="sessions-title">Sessions ouvertes</h2>
          <ul className="cards">
            {sessions.map((s) => (
              <li key={s.id} className="card session">
                <span className="session__icon" aria-hidden="true">
                  <Icon name="shield" size={20} />
                </span>
                <div className="session__body">
                  <div className="card__head">
                    <strong>{s.device?.name ?? 'Appareil inconnu'}</strong>
                    {s.current && <span className="badge">Session actuelle</span>}
                  </div>
                  <p className="device__meta">
                    Ouverte le {formatDate(s.createdAt)}
                    <span aria-hidden="true" className="device__sep" />
                    dernière activité {formatDate(s.lastUsedAt)}
                    {s.ip && (
                      <>
                        <span aria-hidden="true" className="device__sep" />
                        {s.ip}
                      </>
                    )}
                  </p>
                </div>
                {!s.current && (
                  <button
                    type="button"
                    className="button button--small"
                    onClick={() => void run(() => window.bureau.sessions.revoke(s.id))}
                  >
                    Fermer cette session
                  </button>
                )}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="button button--danger"
            onClick={() => setConfirm({ kind: 'revoke-all' })}
          >
            <Icon name="logout" size={16} />
            Déconnecter tous les appareils
          </button>
        </section>
      </div>

      <aside className="devices-page__side">
        <TrustedPeople />
      </aside>

      <ConfirmDialog
        open={confirm !== null}
        icon={confirm?.kind === 'revoke-device' ? 'trash' : 'logout'}
        title={
          confirm?.kind === 'revoke-device'
            ? `Dissocier « ${confirm.device.name} » ?`
            : 'Déconnecter tous les appareils ?'
        }
        confirmLabel={confirm?.kind === 'revoke-device' ? 'Dissocier' : 'Tout déconnecter'}
        pending={busy}
        pendingLabel="En cours…"
        onCancel={() => setConfirm(null)}
        onConfirm={() => void confirmAction()}
      >
        <p>
          {confirm?.kind === 'revoke-device'
            ? 'Ses sessions seront fermées immédiatement. Il devra se reconnecter pour réapparaître ici.'
            : 'Toutes les sessions seront fermées, y compris celle-ci. Vous devrez vous reconnecter.'}
        </p>
      </ConfirmDialog>
    </div>
  );
}
