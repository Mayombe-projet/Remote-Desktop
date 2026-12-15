import { type FileInfo, formatBytes } from '@bureau/shared';
import { useCallback, useEffect, useState } from 'react';
import { FilePreview, isPreviewable } from './FilePreview';
import { SharePanel } from './SharePanel';
import { TransferList, useTransfers } from './Transfers';

type Scope = 'mine' | 'shared';

/** Gestion des fichiers : les miens, ceux partagés avec moi ; dépôt, téléchargement, partage. */
export function FilesScreen() {
  const [scope, setScope] = useState<Scope>('mine');
  const [files, setFiles] = useState<FileInfo[] | null>(null);
  const [sharing, setSharing] = useState<FileInfo | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const transfers = useTransfers();

  const reload = useCallback(async () => {
    const r = await window.bureau.files.list(scope);
    if (r.ok) setFiles(r.data);
    else setError(r.error.message);
  }, [scope]);

  useEffect(() => {
    setFiles(null);
    void reload();
  }, [reload]);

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
                    {renaming?.id === f.id ? (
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
                    ) : (
                      <span>{f.displayName}</span>
                    )}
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
                      <button
                        type="button"
                        className="link link--danger"
                        onClick={() => {
                          if (
                            window.confirm(
                              `Supprimer « ${f.displayName} » ? Les personnes et liens qui y avaient accès le perdront.`,
                            )
                          ) {
                            void run(window.bureau.files.remove(f.id));
                          }
                        }}
                      >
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
