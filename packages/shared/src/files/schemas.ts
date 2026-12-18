import { z } from 'zod';

/**
 * Contrats du module Fichiers (phase 4.4). Documentation : docs/API.md.
 *
 * Principe : le contenu ne transite jamais par l'API. Le client dépose et télécharge directement sur le
 * stockage S3 au moyen d'URLs présignées à courte durée de vie, émises après vérification des droits.
 */

const uuid = z.uuid();

/** Extensions refusées : exécutables et scripts directement lançables sous Windows, macOS ou Linux. */
export const BLOCKED_EXTENSIONS = [
  'exe',
  'msi',
  'msix',
  'bat',
  'cmd',
  'com',
  'scr',
  'pif',
  'cpl',
  'dll',
  'sys',
  'ps1',
  'psm1',
  'vbs',
  'vbe',
  'js',
  'jse',
  'wsf',
  'wsh',
  'hta',
  'lnk',
  'reg',
  'jar',
  'app',
  'dmg',
  'pkg',
  'sh',
  'run',
  'appimage',
] as const;

/** Vrai si la chaîne contient un caractère de contrôle (U+0000 à U+001F ou U+007F). */
export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export const fileNameSchema = z
  .string()
  .trim()
  .min(1, { message: 'Nom requis' })
  .max(255)
  // Pas de séparateurs de chemin ni de caractères de contrôle.
  .refine((n) => !/[\\/]/.test(n) && !hasControlChar(n), { message: 'Nom de fichier invalide' })
  .refine((n) => !(BLOCKED_EXTENSIONS as readonly string[]).includes(fileExtension(n)), {
    message: 'Type de fichier non autorisé (exécutable ou script)',
  });

/** Types déclarés interdits (exécution directe par le système), quel que soit le contenu. */
export const FORBIDDEN_MIME_TYPES = [
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-sh',
  'application/x-bat',
  'application/vnd.microsoft.portable-executable',
  'application/hta',
  'text/javascript',
  'application/javascript',
] as const;

export const mimeTypeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/, { message: 'Type MIME invalide' })
  .max(127)
  .refine((m) => !(FORBIDDEN_MIME_TYPES as readonly string[]).includes(m), {
    message: 'Type de fichier non autorisé (exécutable ou script)',
  });

export const startUploadSchema = z.object({
  name: fileNameSchema,
  sizeBytes: z.number().int().min(1, { message: 'Fichier vide' }),
  mimeType: mimeTypeSchema.default('application/octet-stream'),
});
export type StartUploadInput = z.input<typeof startUploadSchema>;

export const completeUploadSchema = z.object({
  /** Parties déposées (upload multipart uniquement), avec l'ETag renvoyé par le stockage. */
  parts: z
    .array(z.object({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().min(1).max(200) }))
    .max(10_000)
    .optional(),
});

export const renameFileSchema = z.object({ displayName: fileNameSchema });

export const shareFileSchema = z.union([
  z.object({ userId: uuid }).strict(),
  z.object({ conversationId: uuid }).strict(),
]);

export const createLinkSchema = z.object({
  /** Durée de validité, 1 heure à 7 jours. */
  expiresInHours: z.number().int().min(1).max(168),
  maxDownloads: z.number().int().min(1).max(1000).optional(),
});

export const listFilesSchema = z.object({ scope: z.enum(['mine', 'shared']).default('mine') });

// ───────────────────────────── Sorties ─────────────────────────────

export const fileStatusSchema = z.enum(['PENDING', 'READY', 'QUARANTINED', 'DELETED']);

export const fileSchema = z.object({
  id: uuid,
  displayName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  status: fileStatusSchema,
  owner: z.object({ id: uuid, username: z.string(), fullName: z.string() }),
  mine: z.boolean(),
  createdAt: z.string(),
});
export type FileInfo = z.infer<typeof fileSchema>;

/** Instructions de dépôt : URL unique, ou URLs par partie pour un upload multipart. */
export const uploadPlanSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('single'), url: z.string(), headers: z.record(z.string(), z.string()) }),
  z.object({
    kind: z.literal('multipart'),
    partSize: z.number().int(),
    parts: z.array(z.object({ partNumber: z.number().int(), url: z.string() })),
  }),
]);
export type UploadPlan = z.infer<typeof uploadPlanSchema>;

export const startUploadResponseSchema = z.object({
  file: fileSchema,
  upload: uploadPlanSchema,
  expiresAt: z.string(),
});

export const downloadUrlSchema = z.object({ url: z.string(), expiresAt: z.string() });

export const filePermissionSchema = z.object({
  id: uuid,
  user: z.object({ id: uuid, username: z.string(), fullName: z.string() }).nullable(),
  conversation: z.object({ id: uuid, title: z.string() }).nullable(),
  createdAt: z.string(),
});
export type FilePermissionInfo = z.infer<typeof filePermissionSchema>;

export const fileLinkSchema = z.object({
  id: uuid,
  expiresAt: z.string(),
  maxDownloads: z.number().int().nullable(),
  downloadCount: z.number().int(),
  revoked: z.boolean(),
  createdAt: z.string(),
});
export type FileLinkInfo = z.infer<typeof fileLinkSchema>;

/** Lien créé : l'URL contenant le jeton n'est renvoyée qu'une seule fois. */
export const createdLinkSchema = z.object({ link: fileLinkSchema, url: z.string() });

/** Notification : un fichier vient d'être partagé avec moi. */
export const fileSharedEventSchema = z.object({
  file: z.object({ id: uuid, displayName: z.string(), mimeType: z.string(), sizeBytes: z.number().int() }),
  sharedBy: z.object({ id: uuid, username: z.string(), fullName: z.string(), avatarId: uuid.nullable() }),
  /** Partage à un groupe : sa conversation ; partage direct : null. */
  conversation: z.object({ id: uuid, title: z.string() }).nullable(),
});
export type FileSharedEvent = z.infer<typeof fileSharedEventSchema>;

/** Pièce jointe d'un message. */
export const attachmentSchema = z.object({
  id: uuid,
  displayName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  /** `false` si le fichier a été supprimé par son propriétaire. */
  available: z.boolean(),
});
export type Attachment = z.infer<typeof attachmentSchema>;

/** Types d'images prévisualisables sans risque (rendu par le navigateur, pas de script). */
export const PREVIEWABLE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const PREVIEW_MAX_BYTES = 8 * 1024 * 1024;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} o`;
  const units = ['Kio', 'Mio', 'Gio', 'Tio'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v < 10 ? 1 : 0).replace('.', ',')} ${units[i]}`;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  txt: 'text/plain',
  csv: 'text/csv',
  md: 'text/markdown',
  json: 'application/json',
  zip: 'application/zip',
  gz: 'application/gzip',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',
  mp4: 'video/mp4',
  webm: 'video/webm',
  /** Notes vocales (WebM audio seul, Opus). */
  weba: 'audio/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
};

/** Type MIME déduit de l'extension (le serveur vérifie ensuite le contenu réel). */
export function guessMimeType(name: string): string {
  return MIME_BY_EXTENSION[fileExtension(name)] ?? 'application/octet-stream';
}

/** Progression d'un transfert, poussée par le processus principal vers l'interface. */
export const fileTransferEventSchema = z.object({
  transferId: z.uuid(),
  direction: z.enum(['upload', 'download']),
  name: z.string(),
  loaded: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  state: z.enum(['running', 'done', 'failed', 'canceled']),
  error: z.string().optional(),
});
export type FileTransferEvent = z.infer<typeof fileTransferEventSchema>;
