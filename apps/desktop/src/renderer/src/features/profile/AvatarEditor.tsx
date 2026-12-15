import { AVATAR_MAX_BYTES, type MyProfile } from '@bureau/shared';
import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { Avatar, rememberAvatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';

/** Côté de l'image envoyée, en pixels. */
const OUTPUT = 256;
/** Côté de la zone de recadrage affichée, en pixels. */
const FRAME = 220;
/** Fichier choisi : au-delà, on refuse avant même de décoder l'image. */
const MAX_SOURCE_BYTES = 15 * 1024 * 1024;

interface Crop {
  image: HTMLImageElement;
  url: string;
  zoom: number;
  /** Décalage du centre de l'image par rapport au centre du cadre, en pixels affichés. */
  x: number;
  y: number;
}

/** Échelle de base : l'image couvre entièrement le cadre carré. */
function coverScale(img: HTMLImageElement): number {
  return FRAME / Math.min(img.naturalWidth, img.naturalHeight);
}

/** Garde l'image collée aux bords du cadre (jamais de vide dans le cercle). */
function clamp(crop: Crop): Crop {
  const scale = coverScale(crop.image) * crop.zoom;
  const maxX = Math.max(0, (crop.image.naturalWidth * scale - FRAME) / 2);
  const maxY = Math.max(0, (crop.image.naturalHeight * scale - FRAME) / 2);
  return {
    ...crop,
    x: Math.min(maxX, Math.max(-maxX, crop.x)),
    y: Math.min(maxY, Math.max(-maxY, crop.y)),
  };
}

/** Rend le recadrage en JPEG 256 × 256, en baissant la qualité jusqu'à tenir sous la limite. */
async function exportCrop(crop: Crop): Promise<{ data: string; dataUrl: string }> {
  const canvas = document.createElement('canvas');
  canvas.width = OUTPUT;
  canvas.height = OUTPUT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponible');
  const ratio = OUTPUT / FRAME;
  const scale = coverScale(crop.image) * crop.zoom * ratio;
  const w = crop.image.naturalWidth * scale;
  const h = crop.image.naturalHeight * scale;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, OUTPUT, OUTPUT);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(crop.image, OUTPUT / 2 - w / 2 + crop.x * ratio, OUTPUT / 2 - h / 2 + crop.y * ratio, w, h);

  for (const quality of [0.9, 0.82, 0.72, 0.6, 0.5]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if ((data.length * 3) / 4 <= AVATAR_MAX_BYTES) return { data, dataUrl };
  }
  throw new Error('Image trop détaillée pour être compressée.');
}

function loadImage(file: File): Promise<{ image: HTMLImageElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({ image, url });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image illisible'));
    };
    image.src = url;
  });
}

interface AvatarEditorProps {
  profile: MyProfile;
  onChange(profile: MyProfile): void;
}

/** Photo de profil : choix d'une image, recadrage en cercle (glisser, zoomer), envoi ou retrait. */
export function AvatarEditor({ profile, onChange }: AvatarEditorProps) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Libère l'image source quand on change d'image ou qu'on quitte l'écran.
  const cropUrl = crop?.url;
  useEffect(
    () => () => {
      if (cropUrl) URL.revokeObjectURL(cropUrl);
    },
    [cropUrl],
  );

  async function pick(file: File | undefined) {
    if (!file) return;
    setMessage(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setMessage({ ok: false, text: 'Choisissez une image JPEG, PNG ou WebP.' });
      return;
    }
    if (file.size > MAX_SOURCE_BYTES) {
      setMessage({ ok: false, text: 'Image trop lourde (15 Mo maximum).' });
      return;
    }
    try {
      const { image, url } = await loadImage(file);
      setCrop({ image, url, zoom: 1, x: 0, y: 0 });
    } catch {
      setMessage({ ok: false, text: 'Cette image ne peut pas être lue.' });
    }
  }

  async function save() {
    if (!crop) return;
    setPending(true);
    setMessage(null);
    try {
      const { data, dataUrl } = await exportCrop(crop);
      const r = await window.bureau.users.setAvatar({ contentType: 'image/jpeg', data });
      if (!r.ok) {
        setMessage({ ok: false, text: r.error.message });
        return;
      }
      if (r.data.avatarId) rememberAvatar(r.data.avatarId, dataUrl);
      onChange(r.data);
      setCrop(null);
      setMessage({ ok: true, text: 'Photo enregistrée.' });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Envoi impossible.' });
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    setPending(true);
    setMessage(null);
    const r = await window.bureau.users.removeAvatar().catch(() => null);
    setPending(false);
    if (!r) return setMessage({ ok: false, text: 'Erreur inattendue.' });
    if (!r.ok) return setMessage({ ok: false, text: r.error.message });
    onChange(r.data);
    setMessage({ ok: true, text: 'Photo retirée.' });
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!crop) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, x: crop.x, y: crop.y };
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || !crop) return;
    setCrop(clamp({ ...crop, x: start.x + e.clientX - start.px, y: start.y + e.clientY - start.py }));
  }

  const scale = crop ? coverScale(crop.image) * crop.zoom : 1;

  return (
    <section className="avatar-editor" aria-labelledby="avatar-title">
      <h2 id="avatar-title" className="avatar-editor__title">
        Photo de profil
      </h2>

      {crop ? (
        <div className="avatar-editor__crop">
          <div
            className="avatar-editor__frame"
            style={{ width: FRAME, height: FRAME }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
            role="img"
            aria-label="Aperçu du recadrage. Faites glisser l'image pour la placer."
          >
            <img
              src={crop.url}
              alt=""
              draggable={false}
              style={{
                width: crop.image.naturalWidth * scale,
                height: crop.image.naturalHeight * scale,
                transform: `translate(calc(-50% + ${crop.x}px), calc(-50% + ${crop.y}px))`,
              }}
            />
          </div>
          <div className="avatar-editor__controls">
            <label className="avatar-editor__zoom">
              <span>Zoom</span>
              <input
                type="range"
                min={1}
                max={3}
                step={0.01}
                value={crop.zoom}
                onChange={(e) => setCrop(clamp({ ...crop, zoom: Number(e.target.value) }))}
              />
            </label>
            <p className="muted">Faites glisser l'image pour choisir le cadrage.</p>
            <div className="avatar-editor__actions">
              <button type="button" className="button" onClick={() => setCrop(null)} disabled={pending}>
                Annuler
              </button>
              <button
                type="button"
                className="button button--primary"
                onClick={() => void save()}
                disabled={pending}
              >
                <Icon name="check" size={16} />
                {pending ? 'Enregistrement…' : 'Enregistrer la photo'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="avatar-editor__current">
          <Avatar user={profile} size={88} className="avatar--large" />
          <div className="avatar-editor__actions">
            <button
              type="button"
              className="button"
              onClick={() => input.current?.click()}
              disabled={pending}
            >
              <Icon name="upload" size={16} />
              {profile.avatarId ? 'Changer la photo' : 'Ajouter une photo'}
            </button>
            {profile.avatarId && (
              <button
                type="button"
                className="button button--ghost"
                onClick={() => void remove()}
                disabled={pending}
              >
                <Icon name="trash" size={16} />
                Retirer
              </button>
            )}
          </div>
        </div>
      )}

      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(e) => {
          void pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {message && (
        <p className={message.ok ? 'notice' : 'form__error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
    </section>
  );
}
