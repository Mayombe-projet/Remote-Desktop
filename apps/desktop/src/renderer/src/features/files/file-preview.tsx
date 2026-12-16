import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';

/**
 * Aperçus de fichiers partagés par les conversations et l'écran Fichiers : famille de fichier
 * (couleur, libellé), aperçu calculé par le processus principal (image, extrait de texte, miniature)
 * ou dessiné ici (première page d'un PDF), agrandissement plein écran.
 */
export type Kind =
  'pdf' | 'word' | 'sheet' | 'slides' | 'archive' | 'audio' | 'video' | 'image' | 'text' | 'other';

const KIND_BY_EXT: Record<string, Kind> = {
  pdf: 'pdf',
  doc: 'word',
  docx: 'word',
  odt: 'word',
  rtf: 'word',
  xls: 'sheet',
  xlsx: 'sheet',
  ods: 'sheet',
  csv: 'sheet',
  ppt: 'slides',
  pptx: 'slides',
  odp: 'slides',
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  m4a: 'audio',
  flac: 'audio',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
  avi: 'video',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  bmp: 'image',
  txt: 'text',
  md: 'text',
  log: 'text',
  json: 'text',
  xml: 'text',
};

export const KIND_LABEL: Record<Kind, string> = {
  pdf: 'Document PDF',
  word: 'Document texte',
  sheet: 'Feuille de calcul',
  slides: 'Présentation',
  archive: 'Archive',
  audio: 'Audio',
  video: 'Vidéo',
  image: 'Image',
  text: 'Texte',
  other: 'Fichier',
};

export const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

export function kindOf(a: { displayName: string; mimeType: string }): Kind {
  const byExt = KIND_BY_EXT[extensionOf(a.displayName)];
  if (byExt) return byExt;
  if (a.mimeType.startsWith('image/')) return 'image';
  if (a.mimeType.startsWith('video/')) return 'video';
  if (a.mimeType.startsWith('audio/')) return 'audio';
  if (a.mimeType.startsWith('text/')) return 'text';
  return 'other';
}

/** Types dont le processus principal sait produire un aperçu (image, extrait, miniature système). */
export const WANTS_PREVIEW = new Set<Kind>(['pdf', 'word', 'sheet', 'slides', 'video', 'image', 'text']);

export type Preview = { kind: 'image'; src: string } | { kind: 'text'; text: string };

/** Aperçu demandé au processus principal ; null tant qu'il n'est pas prêt ou s'il n'existe pas. */
export function usePreview(fileId: string, enabled: boolean): { preview: Preview | null; loading: boolean } {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(enabled);

  useEffect(() => {
    if (!enabled) return;
    let url: string | null = null;
    let active = true;
    void window.bureau.files.preview(fileId).then((r) => {
      if (!active) return;
      setLoading(false);
      if (!r.ok) return;
      const bytes = Uint8Array.from(atob(r.data.base64), (c) => c.charCodeAt(0));
      if (r.data.mimeType === 'text/plain') {
        setPreview({ kind: 'text', text: new TextDecoder().decode(bytes) });
      } else if (r.data.mimeType === 'application/pdf') {
        setLoading(true);
        void import('./pdf-thumbnail')
          .then(({ pdfFirstPage }) => pdfFirstPage(bytes))
          .then((png) => {
            if (!active) return;
            setLoading(false);
            if (!png) return;
            url = URL.createObjectURL(png);
            setPreview({ kind: 'image', src: url });
          });
      } else {
        url = URL.createObjectURL(new Blob([bytes], { type: r.data.mimeType }));
        setPreview({ kind: 'image', src: url });
      }
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [fileId, enabled]);

  return { preview, loading };
}

/** Aperçu agrandi ; Échap ou clic à côté pour fermer. */
export function Lightbox({
  src,
  name,
  onClose,
  onDownload,
}: {
  src: string;
  name: string;
  onClose: () => void;
  onDownload: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className="lightbox"
      aria-label={name}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) ref.current?.close();
      }}
    >
      <div className="lightbox__bar">
        <span className="lightbox__name">{name}</span>
        <button
          type="button"
          className="lightbox__btn"
          onClick={onDownload}
          aria-label="Télécharger le fichier"
        >
          <Icon name="download" size={18} />
        </button>
        <button
          type="button"
          className="lightbox__btn"
          onClick={() => ref.current?.close()}
          aria-label="Fermer"
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <img src={src} alt={name} className="lightbox__img" />
    </dialog>
  );
}
