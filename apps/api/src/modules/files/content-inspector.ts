import { FORBIDDEN_MIME_TYPES } from '@bureau/shared';

/**
 * Inspection du contenu réel d'un fichier à partir de ses premiers octets (« magic bytes »).
 * Le type déclaré par le client n'est jamais cru sur parole :
 *  - un exécutable ou un script est refusé quel que soit son nom ;
 *  - un type déclaré dont la signature est connue doit correspondre au contenu.
 */

export const INSPECT_BYTES = 4100;

type Kind =
  | 'executable'
  | 'script'
  | 'png'
  | 'jpeg'
  | 'gif'
  | 'webp'
  | 'pdf'
  | 'zip'
  | 'gzip'
  | '7z'
  | 'rar'
  | 'mp4'
  | 'mp3'
  | 'wav'
  | 'ogg'
  | 'webm'
  | 'ole'
  | 'unknown';

const starts = (b: Uint8Array, sig: number[], offset = 0) => sig.every((v, i) => b[offset + i] === v);
const ascii = (b: Uint8Array, text: string, offset = 0) =>
  starts(
    b,
    [...text].map((c) => c.charCodeAt(0)),
    offset,
  );

export function detectKind(b: Uint8Array): Kind {
  // Exécutables : Windows (MZ), Linux (ELF), macOS (Mach-O, binaires universels).
  if (ascii(b, 'MZ') || starts(b, [0x7f, 0x45, 0x4c, 0x46])) return 'executable';
  if (
    starts(b, [0xfe, 0xed, 0xfa, 0xce]) ||
    starts(b, [0xfe, 0xed, 0xfa, 0xcf]) ||
    starts(b, [0xce, 0xfa, 0xed, 0xfe]) ||
    starts(b, [0xcf, 0xfa, 0xed, 0xfe]) ||
    starts(b, [0xca, 0xfe, 0xba, 0xbe])
  ) {
    return 'executable';
  }
  if (ascii(b, '#!')) return 'script';
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (starts(b, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (ascii(b, 'GIF87a') || ascii(b, 'GIF89a')) return 'gif';
  if (ascii(b, 'RIFF') && ascii(b, 'WEBP', 8)) return 'webp';
  if (ascii(b, 'RIFF') && ascii(b, 'WAVE', 8)) return 'wav';
  if (ascii(b, '%PDF-')) return 'pdf';
  if (starts(b, [0x50, 0x4b, 0x03, 0x04]) || starts(b, [0x50, 0x4b, 0x05, 0x06])) return 'zip';
  if (starts(b, [0x1f, 0x8b])) return 'gzip';
  if (starts(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return '7z';
  if (ascii(b, 'Rar!')) return 'rar';
  if (ascii(b, 'ftyp', 4)) return 'mp4';
  if (ascii(b, 'ID3') || starts(b, [0xff, 0xfb]) || starts(b, [0xff, 0xf3])) return 'mp3';
  if (ascii(b, 'OggS')) return 'ogg';
  if (starts(b, [0x1a, 0x45, 0xdf, 0xa3])) return 'webm';
  if (starts(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole';
  return 'unknown';
}

/** Signatures attendues pour les types MIME dont le format est vérifiable. */
const EXPECTED: Record<string, Kind[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpeg'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
  'application/zip': ['zip'],
  'application/gzip': ['gzip'],
  'application/x-7z-compressed': ['7z'],
  'application/vnd.rar': ['rar'],
  'video/mp4': ['mp4'],
  'audio/mpeg': ['mp3'],
  'audio/wav': ['wav'],
  'audio/ogg': ['ogg'],
  'video/webm': ['webm'],
  'audio/webm': ['webm'],
  // Formats Office : OOXML (zip) et anciens formats (OLE).
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['zip'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['zip'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['zip'],
  'application/msword': ['ole'],
  'application/vnd.ms-excel': ['ole'],
  'application/vnd.ms-powerpoint': ['ole'],
};

/** Défense en profondeur : la liste est aussi appliquée à l'entrée du dépôt (schéma partagé). */
const FORBIDDEN_MIME = new Set<string>(FORBIDDEN_MIME_TYPES);

export type InspectionResult =
  { ok: true } | { ok: false; reason: 'executable' | 'mime_mismatch' | 'forbidden_type' };

export function inspect(head: Uint8Array, declaredMime: string): InspectionResult {
  if (FORBIDDEN_MIME.has(declaredMime)) return { ok: false, reason: 'forbidden_type' };
  const kind = detectKind(head);
  if (kind === 'executable' || kind === 'script') return { ok: false, reason: 'executable' };
  const expected = EXPECTED[declaredMime];
  if (expected && !expected.includes(kind)) return { ok: false, reason: 'mime_mismatch' };
  return { ok: true };
}
