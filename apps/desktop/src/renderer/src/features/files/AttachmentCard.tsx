import { type Attachment, formatBytes } from '@bureau/shared';
import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { isPreviewable } from './FilePreview';
import { extensionOf, KIND_LABEL, kindOf, Lightbox, usePreview, WANTS_PREVIEW } from './file-preview';

/** Pièce jointe d'un message : aperçu (image, première page, extrait de texte), type, taille, téléchargement. */
export function AttachmentCard({ attachment }: { attachment: Attachment }) {
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const kind = kindOf(attachment);
  const ext = extensionOf(attachment.displayName).toUpperCase().slice(0, 4) || 'FIC';
  const { preview, loading } = usePreview(attachment.id, attachment.available && WANTS_PREVIEW.has(kind));

  if (!attachment.available) {
    return (
      <div className="attachment attachment--gone" data-testid="attachment">
        <Icon name="file" size={16} />
        <span>Fichier supprimé : {attachment.displayName}</span>
      </div>
    );
  }

  const download = () =>
    void window.bureau.files.download(attachment.id).then((r) => setError(r.ok ? null : r.error.message));
  const photo = isPreviewable(attachment.mimeType) && preview?.kind === 'image';

  return (
    <div
      className={`attachment attachment--${kind}${photo ? ' attachment--photo' : ''}`}
      data-testid="attachment"
    >
      {preview?.kind === 'image' ? (
        <button
          type="button"
          className="attachment__preview"
          onClick={() => setZoomed(true)}
          aria-label={`Agrandir l'aperçu de ${attachment.displayName}`}
        >
          <img src={preview.src} alt="" />
          {kind === 'video' && (
            <span className="attachment__play" aria-hidden="true">
              <Icon name="video" size={18} />
            </span>
          )}
        </button>
      ) : preview?.kind === 'text' ? (
        <pre className="attachment__text" aria-label={`Début de ${attachment.displayName}`}>
          {preview.text.split('\n').slice(0, 8).join('\n')}
        </pre>
      ) : loading ? (
        <span className="attachment__preview attachment__preview--loading" aria-hidden="true" />
      ) : null}

      <div className="attachment__row">
        <span className="attachment__type" aria-hidden="true">
          {ext}
        </span>
        <span className="attachment__info">
          <span className="attachment__name" title={attachment.displayName}>
            {attachment.displayName}
          </span>
          <span className="attachment__meta">
            {KIND_LABEL[kind]} · {formatBytes(attachment.sizeBytes)}
          </span>
        </span>
        <button
          type="button"
          className="attachment__download"
          onClick={download}
          aria-label={`Télécharger ${attachment.displayName}`}
          title="Télécharger"
        >
          <Icon name="download" size={18} />
        </button>
      </div>
      {error && <p className="form__error">{error}</p>}
      {zoomed && preview?.kind === 'image' && (
        <Lightbox
          src={preview.src}
          name={attachment.displayName}
          onClose={() => setZoomed(false)}
          onDownload={download}
        />
      )}
    </div>
  );
}
