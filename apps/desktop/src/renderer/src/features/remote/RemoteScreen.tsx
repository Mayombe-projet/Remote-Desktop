import type { RemoteConnection, RemoteDevice, RemoteSession } from '@bureau/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { endReasonLabel } from './remote-input';
import { RemoteViewer } from './RemoteViewer';

type Phase =
  | { kind: 'idle' }
  | { kind: 'pending'; session: RemoteSession }
  | { kind: 'joining'; session: RemoteSession }
  | { kind: 'active'; connection: RemoteConnection; iceTransportPolicy: RTCIceTransportPolicy };

const STATUS: Record<RemoteSession['status'], string> = {
  PENDING: 'En attente',
  ACTIVE: 'En cours',
  REJECTED: 'Refusée',
  TERMINATED: 'Terminée',
  EXPIRED: 'Expirée',
};

function sessionOf(p: Exclude<Phase, { kind: 'idle' }>): string {
  return p.kind === 'active' ? p.connection.session.id : p.session.id;
}

/** Côté contrôleur : choix d'un ordinateur, demande, puis visionneuse. */
export function RemoteScreen() {
  const [devices, setDevices] = useState<RemoteDevice[] | null>(null);
  const [history, setHistory] = useState<RemoteSession[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [d, h] = await Promise.all([window.bureau.remote.devices(), window.bureau.remote.history()]);
    if (d.ok) setDevices(d.data);
    else setError(d.error.message);
    if (h.ok) setHistory(h.data);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const currentId =
    phase.kind === 'active' ? phase.connection.session.id : phase.kind === 'idle' ? null : phase.session.id;

  // Quitter l'écran met fin à la session en cours (aucune session ne reste ouverte sans visionneuse).
  const openSession = useRef<string | null>(null);
  openSession.current = currentId;
  useEffect(
    () => () => {
      if (openSession.current) void window.bureau.remote.terminate(openSession.current);
    },
    [],
  );

  const join = useCallback(async (session: RemoteSession) => {
    setPhase({ kind: 'joining', session });
    const r = await window.bureau.remote.join(session.id);
    if (!r.ok) {
      setNotice(r.error.message);
      setPhase({ kind: 'idle' });
      return;
    }
    const { iceTransportPolicy, ...connection } = r.data;
    setPhase({ kind: 'active', connection, iceTransportPolicy });
  }, []);

  useRendererEvents((e) => {
    if (e.type === 'realtime:status' && e.payload.connected && currentId) {
      // Reconnexion : la session a pu être close pendant la coupure (événement manqué).
      const id = currentId;
      void window.bureau.remote.get(id).then((r) => {
        if (!r.ok || r.data.status === 'ACTIVE' || r.data.status === 'PENDING') return;
        setNotice(endReasonLabel(r.data.endReason));
        setPhase((p) => (p.kind !== 'idle' && sessionOf(p) === id ? { kind: 'idle' } : p));
        void reload();
      });
      return;
    }
    if (e.type === 'device:online' || e.type === 'device:offline' || e.type === 'device:changed')
      void reload();
    if (!currentId) return;
    if (e.type === 'remote:accepted' && e.payload.session.id === currentId && phase.kind === 'pending') {
      void join(e.payload.session);
    } else if (e.type === 'remote:rejected' && e.payload.sessionId === currentId) {
      setNotice('Le propriétaire a refusé la demande.');
      setPhase({ kind: 'idle' });
      void reload();
    } else if (e.type === 'remote:terminated' && e.payload.sessionId === currentId) {
      setNotice(endReasonLabel(e.payload.reason));
      setPhase({ kind: 'idle' });
      void reload();
    }
  });

  const request = async (device: RemoteDevice) => {
    setNotice(null);
    const r = await window.bureau.remote.request(device.device.id);
    if (r.ok) setPhase({ kind: 'pending', session: r.data });
    else setNotice(r.error.message);
  };

  const end = async () => {
    if (!currentId) return;
    setPhase({ kind: 'idle' });
    await window.bureau.remote.terminate(currentId);
    void reload();
  };

  if (devices === null) {
    return (
      <p className="muted" aria-busy="true">
        {error ?? 'Chargement des ordinateurs…'}
      </p>
    );
  }

  const others = devices.filter((d) => !d.mine);

  return (
    <div className="stack">
      {notice && (
        <p className="notice" role="status" data-testid="remote-notice">
          {notice}
        </p>
      )}

      {phase.kind === 'pending' || phase.kind === 'joining' ? (
        <section className="card" aria-live="polite" data-testid="remote-pending">
          <div className="card__head">
            <strong>{phase.session.host.device.name}</strong>
            <span className="badge">{phase.kind === 'pending' ? 'Demande envoyée' : 'Connexion…'}</span>
          </div>
          <p className="muted">
            {phase.kind === 'pending'
              ? `En attente de l’accord de ${phase.session.host.user.fullName} sur son ordinateur.`
              : 'Accord reçu, connexion à l’écran distant…'}
          </p>
          <div className="card__actions">
            <button type="button" className="button" onClick={() => void end()}>
              Annuler
            </button>
          </div>
        </section>
      ) : null}

      <section aria-labelledby="remote-devices-title" className="stack">
        <h2 id="remote-devices-title">Ordinateurs disponibles</h2>
        {others.length === 0 ? (
          <p className="muted">
            Aucun ordinateur disponible. Le propriétaire doit vous avoir ajouté à ses personnes de confiance,
            être connecté et avoir activé « Autoriser le contrôle à distance » dans ses appareils.
          </p>
        ) : (
          <ul className="cards">
            {others.map((d) => (
              <li key={d.device.id} className="card" data-testid="remote-device-item">
                <div className="card__head">
                  <strong>{d.device.name}</strong>
                  <span className={d.online ? 'badge badge--ok' : 'badge'}>
                    {d.online ? 'En ligne' : 'Hors ligne'}
                  </span>
                </div>
                <p className="muted">
                  {d.owner.fullName} (@{d.owner.username}) · {d.device.platform}
                </p>
                <div className="card__actions">
                  <button
                    type="button"
                    className="button button--primary"
                    disabled={!d.online || phase.kind !== 'idle'}
                    onClick={() => void request(d)}
                    data-testid="remote-request"
                  >
                    Demander le contrôle
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="muted">
          Le propriétaire doit accepter sur son ordinateur ; il peut choisir la vue seule et arrêter à tout
          moment.
        </p>
      </section>

      <section aria-labelledby="remote-history-title" className="stack">
        <h2 id="remote-history-title">Historique</h2>
        {history.length === 0 ? (
          <p className="muted">Aucune session pour l’instant.</p>
        ) : (
          <ul className="cards" aria-label="Historique des sessions de bureau à distance">
            {history.map((s) => (
              <li key={s.id} className="card" data-testid="remote-history-item">
                <div className="card__head">
                  <strong>
                    {s.myRole === 'CONTROLLER'
                      ? `Vous → ${s.host.device.name}`
                      : `${s.controller.user.fullName} → cet appareil (${s.host.device.name})`}
                  </strong>
                  <span className="badge">{STATUS[s.status]}</span>
                </div>
                <p className="muted">
                  {new Date(s.requestedAt).toLocaleString('fr-FR', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                  {s.permissions &&
                    ` · ${s.permissions.allowMouse || s.permissions.allowKeyboard ? 'vue et contrôle' : 'vue seulement'}`}
                  {s.endReason && ` · ${endReasonLabel(s.endReason)}`}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {phase.kind === 'active' && (
        <RemoteViewer
          connection={phase.connection}
          iceTransportPolicy={phase.iceTransportPolicy}
          onDisconnect={() => void end()}
        />
      )}
    </div>
  );
}
