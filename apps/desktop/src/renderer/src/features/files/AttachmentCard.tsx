import { type Attachment, formatBytes } from '@bureau/shared';
import { useState } from 'react';
import { FilePreview, isPreviewable } from './FilePreview';

/** Pièce jointe d'un message : aperçu (images), nom, taille, téléchargement. */
export function AttachmentCard({ attachment }: { attachment: Attachment }) {
  const [error, setError] = useState<string | null>(null);

  if (!attachment.available) {
    return (
      <div className="attachment attachment--gone" data-testid="attachment">
        <span className="muted">Fichier supprimé : {attachment.displayName}</span>
      </div>
    );
  }

  return (
    <div className="attachment" data-testid="attachment">
      {isPreviewable(attachment.mimeType) && (
        <FilePreview fileId={attachment.id} alt={attachment.displayName} className="attachment__preview" />
      )}
      <div className="attachment__row">
        <span className="attachment__name" title={attachment.displayName}>
          {attachment.displayName}
        </span>
        <span className="muted">{formatBytes(attachment.sizeBytes)}</span>
        <button
          type="button"
          className="link"
          onClick={() =>
            void window.bureau.files
              .download(attachment.id)
              .then((r) => setError(r.ok ? null : r.error.message))
          }
        >
          Télécharger
        </button>
      </div>
      {error && <p className="form__error">{error}</p>}
    </div>
  );
}
