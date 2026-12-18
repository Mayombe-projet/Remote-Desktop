import { formatBytes } from '@bureau/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/Icon';
import { useCalls } from '../calls/CallContext';
import { dayLabel } from '../chat/chat-state';

interface Item {
  name: string;
  bytes: number;
  createdAt: string;
  recording: boolean;
}

/** « Appel Bob Martin 2026-12-17_18h07-a1b2.webm » → « Bob Martin ». */
export function recordingTitle(name: string): string {
  const m = /^Appel (.+?) \d{4}-\d{2}-\d{2}_\d{2}h\d{2}(?:-[0-9a-f]{4})?\.webm$/i.exec(name);
  return m?.[1] ?? name.replace(/\.webm$/i, '');
}

const recordingUrl = (name: string) => `mosika-rec://local/${encodeURIComponent(name)}`;

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** Enregistrements d'appels sur cet ordinateur : liste par jour, lecture intégrée, corbeille. */
export function RecordingsScreen() {
  const { savedRecording, active } = useCalls();
  const [items, setItems] = useState<Item[] | null>(null);
  const [folder, setFolder] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const reload = useCallback(async () => {
    const r = await window.bureau.recordings.list();
    if (!r.ok) return setError(r.error.message);
    setItems(r.data.items);
    setFolder(r.data.folder);
    setSelected((s) =>
      s && r.data.items.some((i) => i.name === s)
        ? s
        : (r.data.items.find((i) => !i.recording)?.name ?? null),
    );
  }, []);

  // Recharger quand un enregistrement se termine ou qu'un appel commence/finit.
  useEffect(() => {
    void reload();
  }, [reload, savedRecording, active?.call.id]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((i) => !q || recordingTitle(i.name).toLowerCase().includes(q));
  }, [items, query]);

  const groups = useMemo(() => {
    const out: { day: string; items: Item[] }[] = [];
    for (const i of visible) {
      const day = dayLabel(i.createdAt);
      const last = out.at(-1);
      if (last?.day === day) last.items.push(i);
      else out.push({ day, items: [i] });
    }
    return out;
  }, [visible]);

  const current = items?.find((i) => i.name === selected) ?? null;

  async function trash() {
    if (!confirm) return;
    setPending(true);
    const r = await window.bureau.recordings.trash(confirm);
    setPending(false);
    setConfirm(null);
    if (!r.ok) return setError(r.error.message);
    setError(null);
    await reload();
  }

  if (items === null)
    return (
      <p className="muted" role="status">
        Chargement…
      </p>
    );

  if (items.length === 0)
    return (
      <section className="recs__empty" data-testid="recordings-empty">
        <span className="recs__empty-icon" aria-hidden="true">
          <Icon name="record" size={28} />
        </span>
        <h2>Aucun enregistrement</h2>
        <p className="muted">
          Pendant un appel, cliquez sur <strong>Enregistrer</strong>. Les autres participants en sont avertis,
          et le fichier apparaîtra ici.
        </p>
        <button
          type="button"
          className="button button--small"
          onClick={() => void window.bureau.recordings.openFolder()}
        >
          <Icon name="folder" size={16} /> Ouvrir le dossier
        </button>
      </section>
    );

  return (
    <div className="recs" data-testid="recordings">
      <section className="recs__player" aria-label="Lecture">
        {current ? (
          <>
            {/* key : un nouvel élément par fichier, la lecture précédente s'arrête. */}
            <Player key={current.name} name={current.name} />
            <div className="recs__meta">
              <div>
                <h2>Appel avec {recordingTitle(current.name)}</h2>
                <p className="muted">
                  {dayLabel(current.createdAt)} à {time(current.createdAt)} · {formatBytes(current.bytes)}
                </p>
              </div>
              <div className="recs__actions">
                <button
                  type="button"
                  className="button button--small"
                  onClick={() => void window.bureau.recordings.reveal(current.name)}
                >
                  <Icon name="folder" size={16} /> Afficher dans l’explorateur
                </button>
                <button
                  type="button"
                  className="button button--small button--danger"
                  onClick={() => setConfirm(current.name)}
                >
                  <Icon name="trash" size={16} /> Supprimer
                </button>
              </div>
            </div>
          </>
        ) : (
          <p className="muted recs__placeholder">Choisissez un enregistrement dans la liste.</p>
        )}
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
      </section>

      <aside className="recs__side" aria-label="Enregistrements">
        <div className="recs__tools">
          <div className="rhistory__search recs__search">
            <Icon name="search" size={15} aria-hidden="true" />
            <input
              type="search"
              placeholder="Rechercher un contact"
              aria-label="Rechercher un enregistrement"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="button button--small button--ghost"
            title={`Ouvrir le dossier (${folder})`}
            aria-label="Ouvrir le dossier des enregistrements"
            onClick={() => void window.bureau.recordings.openFolder()}
          >
            <Icon name="folder" size={18} />
          </button>
        </div>
        <div className="recs__list">
          {groups.length === 0 && <p className="muted">Aucun enregistrement ne correspond.</p>}
          {groups.map((g) => (
            <section key={g.day}>
              <h3 className="recs__day">{g.day}</h3>
              <ul role="list">
                {g.items.map((i) => (
                  <li key={i.name}>
                    <button
                      type="button"
                      className="recs__item"
                      aria-current={i.name === selected ? 'true' : undefined}
                      disabled={i.recording}
                      onClick={() => setSelected(i.name)}
                      data-testid="recording-item"
                    >
                      <span className="recs__item-icon" aria-hidden="true">
                        <Icon name={i.recording ? 'record' : 'play'} size={16} />
                      </span>
                      <span className="recs__item-text">
                        <strong>{recordingTitle(i.name)}</strong>
                        <small>
                          {i.recording
                            ? 'Enregistrement en cours…'
                            : `${time(i.createdAt)} · ${formatBytes(i.bytes)}`}
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </aside>

      <ConfirmDialog
        open={confirm !== null}
        icon="trash"
        title="Supprimer cet enregistrement ?"
        confirmLabel="Mettre à la corbeille"
        pending={pending}
        pendingLabel="Suppression…"
        onConfirm={() => void trash()}
        onCancel={() => setConfirm(null)}
      >
        <p>Le fichier part dans la corbeille de Windows : vous pourrez encore le récupérer.</p>
      </ConfirmDialog>
    </div>
  );
}

/**
 * Lecteur. Les fichiers de MediaRecorder n'annoncent pas leur durée : on la fait calculer en
 * demandant une position très lointaine, puis on revient au début (la barre devient utilisable).
 */
function Player({ name }: { name: string }) {
  return (
    <video
      className="recs__video"
      data-testid="recording-player"
      src={recordingUrl(name)}
      controls
      preload="metadata"
      onLoadedMetadata={(e) => {
        const v = e.currentTarget;
        if (Number.isFinite(v.duration)) return;
        const back = () => {
          v.removeEventListener('durationchange', back);
          v.currentTime = 0;
        };
        v.addEventListener('durationchange', back);
        v.currentTime = Number.MAX_SAFE_INTEGER;
      }}
    />
  );
}
