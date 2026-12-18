/**
 * Pastille des non-lus pour l'icône de la barre des tâches (comme les messageries) : disque vif
 * avec le nombre, « 99+ » au-delà.
 *
 * Windows affiche cette pastille sur 16 px « logiques », soit 16 × l'échelle de l'écran (24 px à
 * 150 %, 32 px à 200 %). Elle est dessinée à cette taille EXACTE et déclarée à cette échelle :
 * Windows n'a rien à redimensionner, donc rien de flou.
 */
export function drawBadge(
  count: number,
  scale = window.devicePixelRatio || 1,
): { png: string; scale: number } | null {
  if (count <= 0) return null;
  const size = Math.round(16 * scale);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const text = count > 99 ? '99+' : String(count);
  const r = size / 2;
  ctx.fillStyle = '#e8590c';
  ctx.beginPath();
  ctx.arc(r, r, r, 0, Math.PI * 2);
  ctx.fill();
  // Chiffres pleins et centrés optiquement (boîte réelle des glyphes, pas la ligne de base).
  const px = Math.round(size * (text.length === 1 ? 0.72 : text.length === 2 ? 0.6 : 0.44));
  ctx.font = `700 ${px}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const m = ctx.measureText(text);
  const y = r + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
  ctx.fillText(text, Math.round(r), Math.round(y));
  return { png: canvas.toDataURL('image/png'), scale: size / 16 };
}
