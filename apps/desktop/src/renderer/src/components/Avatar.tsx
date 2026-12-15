import { useEffect, useState } from 'react';

/** Photos déjà chargées pendant la session de la fenêtre (le main garde aussi son propre cache). */
const loaded = new Map<string, string | null>();

/** Data URL de la photo d'un utilisateur, ou null (pas de photo, ou chargement en cours). */
export function useAvatar(userId: string, avatarId: string | null | undefined): string | null {
  const [src, setSrc] = useState<string | null>(() => (avatarId ? (loaded.get(avatarId) ?? null) : null));

  useEffect(() => {
    if (!avatarId) {
      setSrc(null);
      return;
    }
    if (loaded.has(avatarId)) {
      setSrc(loaded.get(avatarId) ?? null);
      return;
    }
    let active = true;
    void window.bureau.users.getAvatar(userId, avatarId).then((r) => {
      if (!r.ok) return;
      loaded.set(avatarId, r.data);
      if (active) setSrc(r.data);
    });
    return () => {
      active = false;
    };
  }, [userId, avatarId]);

  return src;
}

/** Une photo que l'on vient d'envoyer s'affiche partout sans attendre un aller-retour. */
export function rememberAvatar(avatarId: string, dataUrl: string): void {
  loaded.set(avatarId, dataUrl);
}

export function initials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase() || '?';
}

/** Teinte stable par utilisateur, pour distinguer les initiales sans photo. */
const TONES = ['amber', 'blue', 'green', 'rose', 'violet', 'teal'] as const;
function toneFor(id: string): (typeof TONES)[number] {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length] ?? 'amber';
}

interface AvatarProps {
  user: { id: string; fullName: string; avatarId?: string | null };
  size?: number;
  className?: string;
}

/**
 * Photo de profil, ou initiales sur une teinte propre à l'utilisateur. Décorative : le nom est
 * toujours écrit à côté.
 */
export function Avatar({ user, size = 36, className }: AvatarProps) {
  const src = useAvatar(user.id, user.avatarId);
  const classes = ['avatar', `avatar--${toneFor(user.id)}`, className].filter(Boolean).join(' ');
  return (
    <span
      className={classes}
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)) }}
      aria-hidden="true"
    >
      {src ? <img src={src} alt="" draggable={false} /> : initials(user.fullName)}
    </span>
  );
}
