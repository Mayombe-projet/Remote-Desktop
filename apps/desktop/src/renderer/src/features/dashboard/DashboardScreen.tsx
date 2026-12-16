import type { PublicUser, RemoteDevice, RemoteSession } from '@bureau/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigation } from '../../app/NavigationContext';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { useCalls } from '../calls/CallContext';
import { excerpt, formatTime } from '../chat/chat-state';
import { useSettings } from '../settings/SettingsContext';
import { inQuietHours } from '@bureau/shared';

function greeting(now: Date): string {
  const h = now.getHours();
  if (h < 5 || h >= 18) return 'Bonsoir';
  return 'Bonjour';
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n > 1 ? many : one}`;
}

/** Résumé en une phrase : ce qui attend l'utilisateur, ou rien. */
function summary(unread: number, unreadConvs: number, missed: number): string {
  const parts: string[] = [];
  if (unread > 0)
    parts.push(
      `${plural(unread, 'message non lu', 'messages non lus')}${unreadConvs > 1 ? ` dans ${unreadConvs} conversations` : ''}`,
    );
  if (missed > 0) parts.push(plural(missed, 'appel manqué', 'appels manqués'));
  if (parts.length === 0) return 'Tout est à jour.';
  return `Vous avez ${parts.join(' et ')}.`;
}

/** Accueil : ce qui attend une réponse, les appareils disponibles et les accès directs. */
export function DashboardScreen({ user }: { user: PublicUser }) {
  const { conversations, calls, go, badges } = useNavigation();
  const { startCall, active } = useCalls();
  const { settings } = useSettings();
  const [devices, setDevices] = useState<RemoteDevice[] | null>(null);
  const [sessions, setSessions] = useState<RemoteSession[]>([]);

  const loadDevices = useCallback(() => {
    void window.bureau.remote.devices().then((r) => r.ok && setDevices(r.data));
    void window.bureau.remote.history().then((r) => r.ok && setSessions(r.data));
  }, []);
  useEffect(loadDevices, [loadDevices]);
  useRendererEvents((e) => {
    if (e.type === 'device:online' || e.type === 'device:offline' || e.type === 'device:changed')
      loadDevices();
    if (e.type === 'remote:terminated' || e.type === 'remote:accepted') loadDevices();
  });

  const unreadConvs = useMemo(() => (conversations ?? []).filter((c) => c.unreadCount > 0), [conversations]);
  const unread = unreadConvs.reduce((n, c) => n + c.unreadCount, 0);
  const recent = useMemo(
    () => (conversations ?? []).filter((c) => c.unreadCount === 0 && c.lastMessage).slice(0, 4),
    [conversations],
  );
  const missedCalls = useMemo(
    () =>
      (calls ?? [])
        .filter((c) => c.initiator.id !== user.id && (c.status === 'MISSED' || c.status === 'REJECTED'))
        .slice(0, 3),
    [calls, user.id],
  );
  const onlinePeople = useMemo(
    () => (conversations ?? []).filter((c) => c.peer?.presence?.online).slice(0, 8),
    [conversations],
  );
  const activeSession = sessions.find((s) => s.status === 'ACTIVE' || s.status === 'PENDING');
  const n = settings.notifications;
  const quiet = inQuietHours(n.quietHours, new Date());
  const today = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="dash">
      <section className="dash__hero" aria-labelledby="dash-title">
        <p className="dash__date">{today.charAt(0).toUpperCase() + today.slice(1)}</p>
        <h2 id="dash-title" className="dash__greeting">
          {greeting(new Date())}, {user.fullName.split(' ')[0]}.
        </h2>
        <p className="dash__summary">{summary(unread, unreadConvs.length, badges.calls ?? 0)}</p>
        {(!n.enabled || quiet) && (
          <p className="dash__notice">
            <Icon name="bellOff" size={16} />
            {!n.enabled
              ? 'Les notifications sont désactivées : vous ne serez pas prévenu des nouveaux messages.'
              : `Heures calmes jusqu'à ${n.quietHours.to} : les notifications sont suspendues.`}
            <button type="button" className="link" onClick={() => go('settings')}>
              Régler
            </button>
          </p>
        )}
      </section>

      <div className="dash__grid">
        <section className="dash__panel dash__panel--wide" aria-labelledby="dash-inbox">
          <header className="dash__panel-head">
            <h3 id="dash-inbox">À lire</h3>
            <button type="button" className="link" onClick={() => go('conversations')}>
              Toutes les discussions
            </button>
          </header>
          {conversations === null ? (
            <p className="muted dash__empty">Chargement…</p>
          ) : unreadConvs.length === 0 && recent.length === 0 ? (
            <div className="dash__empty">
              <p>Aucune discussion pour l'instant.</p>
              <button type="button" className="button button--primary" onClick={() => go('conversations')}>
                Écrire un premier message
              </button>
            </div>
          ) : (
            <ul className="dash__list">
              {[...unreadConvs, ...recent].slice(0, 6).map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={`dash__row ${c.unreadCount > 0 ? 'dash__row--unread' : ''}`}
                    onClick={() => go('conversations', c.id)}
                  >
                    {c.peer ? (
                      <Avatar user={c.peer} size={36} />
                    ) : (
                      <span className="conv-item__group dash__group" aria-hidden="true">
                        <Icon name="users" size={16} />
                      </span>
                    )}
                    <span className="dash__row-main">
                      <strong>{c.title}</strong>
                      <span className="muted">
                        {c.type === 'GROUP' && c.lastMessage && !c.lastMessage.deletedAt
                          ? `${c.lastMessage.sender.fullName.split(' ')[0]} : `
                          : ''}
                        {excerpt(c.lastMessage, 70)}
                      </span>
                    </span>
                    <span className="dash__row-side">
                      {c.lastMessage && <time className="muted">{formatTime(c.lastMessage.createdAt)}</time>}
                      {c.unreadCount > 0 && <span className="unread dash__unread">{c.unreadCount}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="dash__panel" aria-labelledby="dash-missed">
          <header className="dash__panel-head">
            <h3 id="dash-missed">Appels manqués</h3>
            <button type="button" className="link" onClick={() => go('calls')}>
              Journal
            </button>
          </header>
          {missedCalls.length === 0 ? (
            <p className="muted dash__empty">Aucun appel manqué.</p>
          ) : (
            <ul className="dash__list">
              {missedCalls.map((c) => (
                <li key={c.id} className="dash__row dash__row--static">
                  <Avatar user={c.initiator} size={36} />
                  <span className="dash__row-main">
                    <strong>{c.title}</strong>
                    <span className="dash__missed">
                      <Icon name="phoneMissed" size={13} />
                      {new Date(c.createdAt).toLocaleString('fr-FR', {
                        weekday: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </span>
                  {c.conversationId && !active && (
                    <button
                      type="button"
                      className="call-log__redial"
                      aria-label={`Rappeler ${c.title}`}
                      title={`Rappeler ${c.title}`}
                      onClick={() => void startCall(c.conversationId as string, c.type)}
                    >
                      <Icon name={c.type === 'VIDEO' ? 'video' : 'phone'} size={16} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="dash__panel" aria-labelledby="dash-people">
          <header className="dash__panel-head">
            <h3 id="dash-people">En ligne</h3>
          </header>
          {onlinePeople.length === 0 ? (
            <p className="muted dash__empty">Aucun de vos contacts n'est connecté.</p>
          ) : (
            <ul className="dash__people">
              {onlinePeople.map((c) =>
                c.peer ? (
                  <li key={c.id}>
                    <button
                      type="button"
                      className="dash__person"
                      onClick={() => go('conversations', c.id)}
                      title={`Écrire à ${c.peer.fullName}`}
                    >
                      <span className="dash__person-avatar">
                        <Avatar user={c.peer} size={40} />
                        <span className="dot dot--on" aria-hidden="true" />
                      </span>
                      <span>{c.peer.fullName.split(' ')[0]}</span>
                    </button>
                  </li>
                ) : null,
              )}
            </ul>
          )}
        </section>

        <section className="dash__panel" aria-labelledby="dash-devices">
          <header className="dash__panel-head">
            <h3 id="dash-devices">Ordinateurs accessibles</h3>
            <button type="button" className="link" onClick={() => go('remote')}>
              Bureau distant
            </button>
          </header>
          {activeSession && (
            <p className="dash__live">
              <span className="dash__live-dot" aria-hidden="true" />
              {activeSession.status === 'PENDING'
                ? 'Demande de contrôle en attente'
                : activeSession.myRole === 'HOST'
                  ? `${activeSession.controller.user.fullName} contrôle cet ordinateur`
                  : `Vous contrôlez ${activeSession.host.device.name}`}
            </p>
          )}
          {devices === null ? (
            <p className="muted dash__empty">Chargement…</p>
          ) : devices.length === 0 ? (
            <p className="muted dash__empty">Aucun ordinateur partagé avec vous.</p>
          ) : (
            <ul className="dash__list">
              {devices.slice(0, 4).map((d) => (
                <li key={d.device.id} className="dash__row dash__row--static">
                  <span className={`dash__device ${d.online ? 'dash__device--on' : ''}`} aria-hidden="true">
                    <Icon name="devices" size={16} />
                  </span>
                  <span className="dash__row-main">
                    <strong>{d.device.name}</strong>
                    <span className="muted">
                      {d.mine ? 'À vous' : d.owner.fullName}, {d.online ? 'en ligne' : 'hors ligne'}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="dash__panel" aria-labelledby="dash-shortcuts">
          <header className="dash__panel-head">
            <h3 id="dash-shortcuts">Raccourcis</h3>
          </header>
          <ul className="dash__shortcuts">
            {(
              [
                ['chat', 'Nouvelle discussion', 'conversations', 'Ctrl+1'],
                ['folder', 'Mes fichiers', 'files', 'Ctrl+3'],
                ['remote', 'Prendre la main', 'remote', 'Ctrl+5'],
                ['settings', 'Réglages', 'settings', 'Ctrl+7'],
              ] as const
            ).map(([icon, label, target, key]) => (
              <li key={label}>
                <button type="button" className="dash__shortcut" onClick={() => go(target)}>
                  <Icon name={icon} size={18} />
                  <span>{label}</span>
                  <kbd>{key}</kbd>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
