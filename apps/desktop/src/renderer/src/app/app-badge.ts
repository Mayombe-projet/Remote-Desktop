/**
 * Pastille des non-lus dessinée pour l'icône de la barre des tâches (comme les messageries) :
 * disque vif avec le nombre, « 99+ » au-delà. Renvoie un PNG en data URL, ou null sans non-lus.
 */
export function drawBadge(count: number): string | null {
  if (count <= 0) return null;
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const text = count > 99 ? '99+' : String(count);
  ctx.fillStyle = '#e8590c';
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const px = text.length === 1 ? 22 : text.length === 2 ? 18 : 13;
  ctx.font = `700 ${px}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillText(text, size / 2, size / 2 + 1);
  return canvas.toDataURL('image/png');
}
