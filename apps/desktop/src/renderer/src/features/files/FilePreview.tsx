import { PREVIEWABLE_IMAGE_TYPES } from '@bureau/shared';
import { useEffect, useState } from 'react';

export const isPreviewable = (mimeType: string) =>
  (PREVIEWABLE_IMAGE_TYPES as readonly string[]).includes(mimeType);

/**
 * Aperçu d'image : les octets sont récupérés par le processus principal puis affichés via une URL
 * `blob:` locale (le renderer n'accède jamais directement au stockage, la CSP reste stricte).
 */
export function FilePreview({ fileId, alt, className }: { fileId: string; alt: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let url: string | null = null;
    let active = true;
    void window.bureau.files.preview(fileId).then((r) => {
      if (!active || !r.ok) return;
      const bytes = Uint8Array.from(atob(r.data.base64), (c) => c.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: r.data.mimeType }));
      setSrc(url);
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [fileId]);

  return src ? (
    <img src={src} alt={alt} className={className} />
  ) : (
    <span className={`${className ?? ''} preview--loading`} aria-hidden="true" />
  );
}
