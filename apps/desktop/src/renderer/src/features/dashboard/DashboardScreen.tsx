import {
  type FileInfo,
  formatBytes,
  type PublicUser,
  type RemoteDevice,
  type RemoteSession,
  type UserSummary,
} from '@bureau/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigation } from '../../app/NavigationContext';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { useCalls } from '../calls/CallContext';
import { excerpt, formatTime } from '../chat/chat-state';
import { extensionOf, kindOf, usePreview, WANTS_PREVIEW } from '../files/file-preview';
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

type Activity = {
  id: string;
  at: string;
  icon: 'phoneIn' | 'phoneOut' | 'phoneMissed' | 'remote' | 'file';
  tone: 'ok' | 'alert' | 'signal' | 'neutral';
  text: string;
  onOpen: () => void;
};

const dayKey = (iso: string) => new Date(iso).toDateString();
function dayTitle(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Aujourd'hui";
  if (d.toDateString() === yesterday.toDateString()) return 'Hier';
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** Fichier récent : aperçu réduit (image, première page, extrait) ou feuille colorée au type. */
function RecentFile({ file, onOpen }: { file: FileInfo; onOpen: () => void }) {
  const kind = kindOf(file);
  const { preview } = usePreview(file.id, WANTS_PREVIEW.has(kind));
  const ext = extensionOf(file.displayName).toUpperCase().slice(0, 4) || 'FIC';
  return (
    <li>
      <button
        type="button"
        className={`dash-file attachment--${kind}`}
        onClick={onOpen}
        title={file.displayName}
      >
        <span className="dash-file__preview" aria-hidden="true">
          {preview?.kind === 'image' ? (
            <img src={preview.src} alt="" />
          ) : preview?.kind === 'text' ? (
            <pre>{preview.text.split('\n').slice(0, 9).join('\n')}</pre>
          ) : (
            <span className="dash-file__sheet">{ext}</span>
          )}
        </span>
        <span className="dash-file__name">{file.displayName}</span>
        <span className="dash-file__meta">
          {file.mine ? formatBytes(file.sizeBytes) : `De ${file.owner.fullName.split(' ')[0]}`}
        </span>
      </button>
    </li>
  );
}

/** Accueil : ce qui attend une réponse, les appareils disponibles et les accès directs. */
export function DashboardScreen({ user }: { user: PublicUser }) {
  const { conversations, calls, go, badges } = useNavigation();
  const { startCall, active } = useCalls();
  const { settings } = useSettings();
  const [devices, setDevices] = useState<RemoteDevice[] | null>(null);
  const [sessions, setSessions] = useState<RemoteSession[]>([]);
  const [files, setFiles] = useState<FileInfo[] | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const loadFiles = useCallback(() => {
    void Promise.all([window.bureau.files.list('mine'), window.bureau.files.list('shared')]).then(
      ([mine, shared]) => {
        const all = [...(mine.ok ? mine.data : []), ...(shared.ok ? shared.data : [])];
        all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setFiles(all);
      },
    );
  }, []);
  useEffect(loadFiles, [loadFiles]);

  async function upload() {
    setUploadError(null);
    const r = await window.bureau.files.pickAndUpload();
    if (!r.ok && r.error.code !== 'CANCELED') setUploadError(r.error.message);
    loadFiles();
  }

  const loadDevices = useCallback(() => {
    void window.bureau.remote.devices().then((r) => r.ok && setDevices(r.data));
    void window.bureau.remote.history().then((r) => r.ok && setSessions(r.data));
  }, []);
  useEffect(loadDevices, [loadDevices]);
  useRendererEvents((e) => {
    if (e.type === 'device:online' || e.type === 'device:offline' || e.type === 'device:changed')
      loadDevices();
    if (e.type === 'remote:terminated' || e.type === 'remote:accepted') loadDevices();
    if (e.type === 'message:new' && e.payload.message.attachments.length > 0) loadFiles();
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
  // « En ligne » : uniquement mes contacts (conversations, groupes, listes de confiance), filtrés
  // par le serveur ; personne d'autre de la plateforme.
  const [onlineContacts, setOnlineContacts] = useState<UserSummary[] | null>(null);
  const loadOnline = useCallback(() => {
    void window.bureau.users.onlineContacts().then((r) => r.ok && setOnlineContacts(r.data));
  }, []);
  useEffect(loadOnline, [loadOnline]);
  useRendererEvents((e) => {
    if (
      e.type === 'user:online' ||
      e.type === 'user:offline' ||
      e.type === 'conversation:join' ||
      e.type === 'conversation:leave' ||
      (e.type === 'realtime:status' && e.payload.connected)
    )
      loadOnline();
  });
  const onlinePeople = (onlineContacts ?? []).slice(0, 8);
  /** Conversation privée avec cette personne (créée au besoin : membre d'un groupe, de confiance). */
  const directWith = useCallback(
    async (userId: string): Promise<string | null> => {
      const known = (conversations ?? []).find((c) => c.type === 'DIRECT' && c.peer?.id === userId);
      if (known) return known.id;
      const r = await window.bureau.conversations.create({ type: 'DIRECT', userId });
      return r.ok ? r.data.id : null;
    },
    [conversations],
  );
  const activity = useMemo<Activity[]>(() => {
    const items: Activity[] = [];
    for (const c of (calls ?? []).slice(0, 12)) {
      const incoming = c.initiator.id !== user.id;
      const missed = incoming && (c.status === 'MISSED' || c.status === 'REJECTED');
      const kind = c.type === 'VIDEO' ? 'Appel vidéo' : 'Appel audio';
      items.push({
        id: `call-${c.id}`,
        at: c.createdAt,
        icon: missed ? 'phoneMissed' : incoming ? 'phoneIn' : 'phoneOut',
        tone: missed ? 'alert' : 'ok',
        text: missed
          ? `${kind} manqué de ${c.title}`
          : incoming
            ? `${kind} de ${c.title}`
            : `${kind} à ${c.title}`,
        onOpen: () => go('calls'),
      });
    }
    for (const r of sessions.slice(0, 8)) {
      const other = r.myRole === 'HOST' ? r.controller.user.fullName : r.host.user.fullName;
      items.push({
        id: `remote-${r.id}`,
        at: r.requestedAt,
        icon: 'remote',
        tone: 'signal',
        text:
          r.myRole === 'HOST'
            ? `${other} a demandé le contrôle de cet ordinateur`
            : `Contrôle de ${r.host.device.name} (${other})`,
        onOpen: () => go('remote'),
      });
    }
    for (const f of (files ?? []).filter((x) => !x.mine).slice(0, 6)) {
      items.push({
        id: `file-${f.id}`,
        at: f.createdAt,
        icon: 'file',
        tone: 'neutral',
        text: `${f.owner.fullName} a partagé « ${f.displayName} »`,
        onOpen: () => go('files'),
      });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  }, [calls, sessions, files, user.id, go]);
  const activityDays = useMemo(() => {
    const groups: { key: string; title: string; items: Activity[] }[] = [];
    for (const a of activity) {
      const key = dayKey(a.at);
      const last = groups.at(-1);
      if (last?.key === key) last.items.push(a);
      else groups.push({ key, title: dayTitle(a.at), items: [a] });
    }
    return groups;
  }, [activity]);
  const onlineDevices = (devices ?? []).filter((d) => d.online && !d.mine).length;

  const activeSession = sessions.find((s) => s.status === 'ACTIVE' || s.status === 'PENDING');
  const n = settings.notifications;
  const quiet = inQuietHours(n.quietHours, new Date());
  const today = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="dash">
      <section className="dash__hero" aria-labelledby="dash-title">
        <div className="dash__intro">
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
        </div>
        <nav className="dash__actions" aria-label="Actions rapides">
          <button
            type="button"
            className="dash__action dash__action--main"
            onClick={() => go('conversations')}
          >
            <Icon name="chat" size={18} />
            <span>Nouvelle discussion</span>
            <kbd>Ctrl+1</kbd>
          </button>
          <button type="button" className="dash__action" onClick={() => void upload()}>
            <Icon name="upload" size={18} />
            <span>Déposer un fichier</span>
          </button>
          <button type="button" className="dash__action" onClick={() => go('remote')}>
            <Icon name="remote" size={18} />
            <span>Prendre la main</span>
            {onlineDevices > 0 && <span className="dash__action-hint">{onlineDevices} en ligne</span>}
          </button>
          <button type="button" className="dash__action" onClick={() => go('settings')}>
            <Icon name="settings" size={18} />
            <span>Réglages</span>
          </button>
          {uploadError && (
            <p className="form__error" role="alert">
              {uploadError}
            </p>
          )}
        </nav>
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
              {onlinePeople.map((p) => (
                <li key={p.id} className="dash__person-item">
                  <button
                    type="button"
                    className="dash__person"
                    onClick={() =>
                      void directWith(p.id).then((id) => {
                        if (id) go('conversations', id);
                      })
                    }
                    title={`Écrire à ${p.fullName}`}
                  >
                    <span className="dash__person-avatar">
                      <Avatar user={p} size={40} />
                      <span className="dot dot--on" aria-hidden="true" />
                    </span>
                    <span>{p.fullName.split(' ')[0]}</span>
                  </button>
                  {!active && (
                    <button
                      type="button"
                      className="dash__person-call"
                      aria-label={`Appeler ${p.fullName}`}
                      title={`Appeler ${p.fullName}`}
                      onClick={() =>
                        void directWith(p.id).then((id) => {
                          if (id) void startCall(id, 'AUDIO');
                        })
                      }
                    >
                      <Icon name="phone" size={13} />
                    </button>
                  )}
                </li>
              ))}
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

        <section className="dash__panel dash__panel--files" aria-labelledby="dash-files">
          <header className="dash__panel-head">
            <h3 id="dash-files">Fichiers récents</h3>
            <button type="button" className="link" onClick={() => go('files')}>
              Tous les fichiers
            </button>
          </header>
          {files === null ? (
            <p className="muted dash__empty">Chargement…</p>
          ) : files.length === 0 ? (
            <div className="dash__empty">
              <p className="muted">Aucun fichier pour l'instant.</p>
              <button type="button" className="button" onClick={() => void upload()}>
                Déposer un fichier
              </button>
            </div>
          ) : (
            <ul className="dash-files">
              {files.slice(0, 4).map((f) => (
                <RecentFile key={f.id} file={f} onOpen={() => go('files')} />
              ))}
            </ul>
          )}
        </section>

        <section className="dash__panel dash__panel--activity" aria-labelledby="dash-activity">
          <header className="dash__panel-head">
            <h3 id="dash-activity">Activité récente</h3>
          </header>
          {activity.length === 0 ? (
            <p className="muted dash__empty">Les appels, partages et prises de contrôle apparaîtront ici.</p>
          ) : (
            <ol className="dash-feed">
              {activityDays.map((g) => (
                <li key={g.key}>
                  <p className="dash-feed__day">{g.title}</p>
                  <ol>
                    {g.items.map((a) => (
                      <li key={a.id}>
                        <button
                          type="button"
                          className={`dash-feed__item dash-feed__item--${a.tone}`}
                          onClick={a.onOpen}
                        >
                          <span className="dash-feed__icon" aria-hidden="true">
                            <Icon name={a.icon} size={14} />
                          </span>
                          <span className="dash-feed__text">{a.text}</span>
                          <time dateTime={a.at}>{clock(a.at)}</time>
                        </button>
                      </li>
                    ))}
                  </ol>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
