import type { Call } from '@bureau/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Avatar } from '../../components/Avatar';
import { Icon, type IconName } from '../../components/Icon';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { useAuth } from '../auth/AuthContext';
import { dayLabel } from '../chat/chat-state';
import { callDuration, historyLabel } from './call-state';
import { useCalls } from './CallContext';

type Filter = 'all' | 'missed' | 'incoming' | 'outgoing';

const FILTERS: [Filter, string][] = [
  ['all', 'Tous'],
  ['missed', 'Manqués'],
  ['incoming', 'Reçus'],
  ['outgoing', 'Émis'],
];

function direction(c: Call, myId: string): { icon: IconName; tone: string } {
  const outgoing = c.initiator.id === myId;
  if (!outgoing && (c.status === 'MISSED' || c.status === 'REJECTED'))
    return { icon: 'phoneMissed', tone: 'missed' };
  return outgoing ? { icon: 'phoneOut', tone: 'out' } : { icon: 'phoneIn', tone: 'in' };
}

/** Journal des appels : filtres, regroupement par jour, rappel audio ou vidéo en un clic. */
export function CallsScreen() {
  const { state } = useAuth();
  const myId = state.status === 'authenticated' ? state.user.id : '';
  const { startCall, active, ongoing, accept } = useCalls();
  const [calls, setCalls] = useState<Call[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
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

  const visible = useMemo(
    () =>
      (calls ?? []).filter((c) => {
        const outgoing = c.initiator.id === myId;
        if (filter === 'missed') return !outgoing && (c.status === 'MISSED' || c.status === 'REJECTED');
        if (filter === 'incoming') return !outgoing;
        if (filter === 'outgoing') return outgoing;
        return true;
      }),
    [calls, filter, myId],
  );

  const groups = useMemo(() => {
    const out: { day: string; items: Call[] }[] = [];
    for (const c of visible) {
      const day = dayLabel(c.createdAt);
      const last = out.at(-1);
      if (last?.day === day) last.items.push(c);
      else out.push({ day, items: [c] });
    }
    return out;
  }, [visible]);

  if (calls === null) {
    return (
      <p className="muted" aria-busy="true">
        {error ?? 'Chargement de l’historique…'}
      </p>
    );
  }

  const missedCount = calls.filter(
    (c) => c.initiator.id !== myId && (c.status === 'MISSED' || c.status === 'REJECTED'),
  ).length;
  const talkSeconds = calls.reduce(
    (sum, c) =>
      c.startedAt && c.endedAt
        ? sum + Math.max(0, (Date.parse(c.endedAt) - Date.parse(c.startedAt)) / 1000)
        : sum,
    0,
  );

  return (
    <div className="call-log">
      <div className="call-log__bar">
        <div className="segmented" role="radiogroup" aria-label="Filtrer les appels">
          {FILTERS.map(([id, label]) => (
            <label key={id} className={`segmented__item ${filter === id ? 'segmented__item--on' : ''}`}>
              <input type="radio" name="call-filter" checked={filter === id} onChange={() => setFilter(id)} />
              {label}
              {id === 'missed' && missedCount > 0 && <span className="call-log__count">{missedCount}</span>}
            </label>
          ))}
        </div>
        {calls.length > 0 && (
          <p className="muted call-log__summary">
            {calls.length} appel{calls.length > 1 ? 's' : ''}, {Math.round(talkSeconds / 60)} min de
            conversation
          </p>
        )}
      </div>

      {ongoing.length > 0 && (
        <section className="call-log__day" aria-label="En cours">
          <h2 className="call-log__day-title">En cours</h2>
          <ul className="call-log__list">
            {ongoing.map((c) => {
              const n = c.participants.filter((p) => p.status === 'JOINED').length;
              return (
                <li
                  key={c.id}
                  className="call-log__item call-log__item--live"
                  data-testid="ongoing-call-item"
                >
                  <span className="thread__ongoing-icon" aria-hidden="true">
                    <Icon name={c.type === 'VIDEO' ? 'video' : 'phone'} size={18} />
                  </span>
                  <div className="call-log__main">
                    <strong>{c.title}</strong>
                    <span className="muted">
                      {c.type === 'VIDEO' ? 'Appel vidéo' : 'Appel audio'} en cours · {n} participant
                      {n > 1 ? 's' : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="button button--small button--primary"
                    disabled={active !== null}
                    onClick={() => void accept(c)}
                  >
                    Rejoindre
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {calls.length === 0 ? (
        <div className="call-log__empty">
          <Icon name="phone" size={28} />
          <p>Aucun appel pour l'instant.</p>
          <p className="muted">Ouvrez une conversation et choisissez Appel audio ou Appel vidéo.</p>
        </div>
      ) : visible.length === 0 ? (
        <p className="muted call-log__none">Aucun appel dans cette catégorie.</p>
      ) : (
        groups.map((g) => (
          <section key={g.day} className="call-log__day" aria-label={g.day}>
            <h2 className="call-log__day-title">{g.day}</h2>
            <ul className="call-log__list" aria-label="Historique des appels">
              {g.items.map((c) => {
                const d = direction(c, myId);
                const other =
                  c.initiator.id === myId
                    ? (c.participants.find((p) => p.user.id !== myId)?.user ?? c.initiator)
                    : c.initiator;
                const group = c.participants.length > 2;
                const duration = callDuration(c);
                return (
                  <li
                    key={c.id}
                    className={`call-log__item call-log__item--${d.tone}`}
                    data-testid="call-history-item"
                  >
                    <Avatar user={other} size={40} />
                    <div className="call-log__main">
                      <strong>{c.title}</strong>
                      <span className="call-log__meta">
                        <Icon name={d.icon} size={14} />
                        {historyLabel(c, myId)}
                        {group && ` · ${c.participants.length} participants`}
                      </span>
                    </div>
                    <span
                      className="call-log__type"
                      title={c.type === 'VIDEO' ? 'Appel vidéo' : 'Appel audio'}
                    >
                      <Icon name={c.type === 'VIDEO' ? 'video' : 'phone'} size={14} />
                      {duration ?? '—'}
                    </span>
                    <time className="call-log__time" dateTime={c.createdAt}>
                      {new Date(c.createdAt).toLocaleTimeString('fr-FR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                    {c.conversationId && !active ? (
                      <span className="call-log__actions">
                        <button
                          type="button"
                          className="call-log__redial"
                          title={`Rappeler ${c.title} en audio`}
                          aria-label={`Rappeler ${c.title} en audio`}
                          onClick={() => void startCall(c.conversationId as string, 'AUDIO')}
                        >
                          <Icon name="phone" size={16} />
                        </button>
                        <button
                          type="button"
                          className="call-log__redial"
                          title={`Rappeler ${c.title} en vidéo`}
                          aria-label={`Rappeler ${c.title} en vidéo`}
                          onClick={() => void startCall(c.conversationId as string, 'VIDEO')}
                        >
                          <Icon name="video" size={16} />
                        </button>
                      </span>
                    ) : (
                      <span />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
