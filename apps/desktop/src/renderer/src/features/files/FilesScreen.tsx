import { type FileInfo, formatBytes } from '@bureau/shared';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useRendererEvents } from '../../hooks/useRendererEvents';
import { FilePreview, isPreviewable } from './FilePreview';
import { extensionOf, KIND_LABEL, kindOf, Lightbox, usePreview, WANTS_PREVIEW } from './file-preview';
import { SharePanel } from './SharePanel';
import { TransferList, useTransfers } from './Transfers';

type Scope = 'mine' | 'shared';
type View = 'list' | 'grid';

const VIEW_KEY = 'bureau.files-view';
const readView = (): View => (localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list');

/** Gestion des fichiers : les miens, ceux partagés avec moi ; dépôt, téléchargement, partage. */
export function FilesScreen() {
  const [scope, setScope] = useState<Scope>('mine');
  const [files, setFiles] = useState<FileInfo[] | null>(null);
  const [sharing, setSharing] = useState<FileInfo | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setViewState] = useState<View>(readView);
  const transfers = useTransfers();

  const setView = (v: View) => {
    setViewState(v);
    localStorage.setItem(VIEW_KEY, v);
  };

  const confirmRemove = (f: FileInfo) => {
    if (
      window.confirm(
        `Supprimer « ${f.displayName} » ? Les personnes et liens qui y avaient accès le perdront.`,
      )
    ) {
      void run(window.bureau.files.remove(f.id));
    }
  };

  const renameForm = (f: FileInfo) =>
    renaming?.id === f.id ? (
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          const name = renaming.name;
          setRenaming(null);
          void run(window.bureau.files.rename(f.id, name));
        }}
      >
        <input
          aria-label="Nouveau nom du fichier"
          value={renaming.name}
          maxLength={255}
          autoFocus
          onChange={(e) => setRenaming({ id: f.id, name: e.target.value })}
        />
        <button type="submit" className="button">
          OK
        </button>
      </form>
    ) : null;

  const reload = useCallback(async () => {
    const r = await window.bureau.files.list(scope);
    if (r.ok) setFiles(r.data);
    else setError(r.error.message);
  }, [scope]);

  useEffect(() => {
    setFiles(null);
    void reload();
  }, [reload]);

  // Nouveau fichier partagé avec moi : la liste « Partagés avec moi » se met à jour toute seule.
  useRendererEvents((e) => {
    if (e.type === 'file:shared' && scope === 'shared') void reload();
  });

  async function run(action: Promise<{ ok: boolean; error?: { message: string } }>) {
    setError(null);
    const r = await action;
    if (!r.ok) setError(r.error?.message ?? 'Erreur inattendue.');
    await reload();
  }

  async function upload() {
    setError(null);
    const r = await window.bureau.files.pickAndUpload();
    if (!r.ok && r.error.code !== 'CANCELED') setError(r.error.message);
    if (scope === 'mine') await reload();
    else setScope('mine');
  }

  return (
    <div className="files">
      <div className="files__toolbar">
        <div className="segmented" role="tablist" aria-label="Fichiers">
          <button type="button" role="tab" aria-selected={scope === 'mine'} onClick={() => setScope('mine')}>
            Mes fichiers
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'shared'}
            onClick={() => setScope('shared')}
          >
            Partagés avec moi
          </button>
        </div>
        <div className="files__view" role="radiogroup" aria-label="Affichage">
          <button
            type="button"
            role="radio"
            aria-checked={view === 'list'}
            aria-label="Affichage en liste"
            title="Liste"
            onClick={() => setView('list')}
          >
            <Icon name="list" size={18} />
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={view === 'grid'}
            aria-label="Affichage en grille avec aperçus"
            title="Grille"
            onClick={() => setView('grid')}
          >
            <Icon name="grid" size={18} />
          </button>
        </div>
        <button type="button" className="button button--primary" onClick={() => void upload()}>
          Déposer un fichier
        </button>
      </div>

      <TransferList transfers={transfers} />
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      {files === null ? (
        <p className="muted" aria-busy="true">
          Chargement…
        </p>
      ) : files.length === 0 ? (
        <p className="muted files__empty">
          {scope === 'mine'
            ? 'Aucun fichier. Déposez-en un, ou joignez-en un dans une conversation.'
            : 'Aucun fichier partagé avec vous pour l’instant.'}
        </p>
      ) : view === 'grid' ? (
        <ul className="files__grid">
          {files.map((f) => (
            <FileCard
              key={f.id}
              file={f}
              detail={scope === 'mine' ? new Date(f.createdAt).toLocaleDateString('fr-FR') : f.owner.fullName}
              renameForm={renameForm(f)}
              onDownload={() => void run(window.bureau.files.download(f.id))}
              onShare={() => setSharing(f)}
              onRename={() => setRenaming({ id: f.id, name: f.displayName })}
              onRemove={() => confirmRemove(f)}
            />
          ))}
        </ul>
      ) : (
        <table className="files__table">
          <thead>
            <tr>
              <th scope="col">Nom</th>
              <th scope="col">Taille</th>
              <th scope="col">{scope === 'mine' ? 'Ajouté le' : 'Propriétaire'}</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.id} data-testid="file-row">
                <td>
                  <span className="files__name">
                    {isPreviewable(f.mimeType) ? (
                      <FilePreview fileId={f.id} alt="" className="files__thumb" />
                    ) : (
                      <span className="files__icon" aria-hidden="true">
                        {f.displayName.split('.').pop()?.slice(0, 4).toUpperCase() || 'FIC'}
                      </span>
                    )}
                    {renameForm(f) ?? <span>{f.displayName}</span>}
                  </span>
                </td>
                <td>{formatBytes(f.sizeBytes)}</td>
                <td>
                  {scope === 'mine' ? new Date(f.createdAt).toLocaleDateString('fr-FR') : f.owner.fullName}
                </td>
                <td className="files__actions">
                  <button
                    type="button"
                    className="link"
                    onClick={() => void run(window.bureau.files.download(f.id))}
                  >
                    Télécharger
                  </button>
                  {f.mine && (
                    <>
                      <button type="button" className="link" onClick={() => setSharing(f)}>
                        Partager
                      </button>
                      <button
                        type="button"
                        className="link"
                        onClick={() => setRenaming({ id: f.id, name: f.displayName })}
                      >
                        Renommer
                      </button>
                      <button type="button" className="link link--danger" onClick={() => confirmRemove(f)}>
                        Supprimer
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {sharing && <SharePanel file={sharing} onClose={() => setSharing(null)} />}
    </div>
  );
}

/** Fichier en grille : grand aperçu (image, première page, extrait), type, nom, actions. */
function FileCard({
  file: f,
  detail,
  renameForm,
  onDownload,
  onShare,
  onRename,
  onRemove,
}: {
  file: FileInfo;
  detail: string;
  renameForm: ReactNode;
  onDownload: () => void;
  onShare: () => void;
  onRename: () => void;
  onRemove: () => void;
}) {
  const kind = kindOf(f);
  const ext = extensionOf(f.displayName).toUpperCase().slice(0, 4) || 'FIC';
  const { preview, loading } = usePreview(f.id, WANTS_PREVIEW.has(kind));
  const [zoomed, setZoomed] = useState(false);
  const photo = isPreviewable(f.mimeType) && preview?.kind === 'image';

  return (
    <li className={`file-card attachment--${kind}${photo ? ' file-card--photo' : ''}`} data-testid="file-row">
      <div className="file-card__preview">
        {preview?.kind === 'image' ? (
          <button
            type="button"
            onClick={() => setZoomed(true)}
            aria-label={`Agrandir l'aperçu de ${f.displayName}`}
          >
            <img src={preview.src} alt="" />
          </button>
        ) : preview?.kind === 'text' ? (
          <pre aria-label={`Début de ${f.displayName}`}>
            {preview.text.split('\n').slice(0, 14).join('\n')}
          </pre>
        ) : loading ? (
          <span className="file-card__loading" aria-hidden="true" />
        ) : (
          <span className="file-card__big-type" aria-hidden="true">
            {ext}
          </span>
        )}
      </div>
      <div className="file-card__body">
        <span className="attachment__type file-card__type" aria-hidden="true">
          {ext}
        </span>
        <div className="file-card__info">
          {renameForm ?? (
            <span className="file-card__name" title={f.displayName}>
              {f.displayName}
            </span>
          )}
          <span className="file-card__meta">
            {KIND_LABEL[kind]} · {formatBytes(f.sizeBytes)} · {detail}
          </span>
        </div>
      </div>
      <div className="file-card__actions">
        <button type="button" className="link" onClick={onDownload}>
          Télécharger
        </button>
        {f.mine && (
          <>
            <button type="button" className="link" onClick={onShare}>
              Partager
            </button>
            <button type="button" className="link" onClick={onRename}>
              Renommer
            </button>
            <button type="button" className="link link--danger" onClick={onRemove}>
              Supprimer
            </button>
          </>
        )}
      </div>
      {zoomed && preview?.kind === 'image' && (
        <Lightbox
          src={preview.src}
          name={f.displayName}
          onClose={() => setZoomed(false)}
          onDownload={onDownload}
        />
      )}
    </li>
  );
}
