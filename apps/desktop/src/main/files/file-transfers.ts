import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { type FileHandle, mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  downloadUrlSchema,
  type FileInfo,
  fileSchema,
  type FileTransferEvent,
  guessMimeType,
  hasControlChar,
  type IpcError,
  PREVIEW_MAX_BYTES,
  PREVIEWABLE_IMAGE_TYPES,
  startUploadResponseSchema,
} from '@bureau/shared';
import { z } from 'zod';
import type { ApiGateway } from '../auth/api-gateway';

type Result<T> = { ok: true; data: T } | { ok: false; error: IpcError };
type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface FileTransferDeps {
  gateway: Pick<ApiGateway, 'request'>;
  /** Boîte de dialogue native d'ouverture : seul moyen de désigner un fichier à envoyer. */
  chooseFileToUpload(): Promise<string | null>;
  /** Boîte de dialogue « Enregistrer sous ». */
  chooseSavePath(suggestedName: string): Promise<string | null>;
  emit(event: FileTransferEvent): void;
  fetch?: FetchFn;
  /**
   * Miniature PNG d'un document (PDF, Office, vidéo…) produite par le système, ou null. Absente
   * dans les tests et sur les plateformes sans générateur de miniatures.
   */
  thumbnail?(bytes: Buffer, fileName: string): Promise<Buffer | null>;
}

/** Fichiers texte : on n'en lit que le début pour l'aperçu. */
const TEXT_PREVIEW_BYTES = 4 * 1024;
/** PDF : envoyés tels quels, le renderer dessine la première page (pdf.js, sans réseau). */
const PDF_PREVIEW_MAX_BYTES = 15 * 1024 * 1024;
const AUDIO_TYPES = new Set(['audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/wav']);
const AUDIO_MAX_BYTES = 10 * 1024 * 1024;
/** Documents dont le système fournit une miniature (première page, image de la vidéo…). */
const THUMBNAIL_MAX_BYTES = 25 * 1024 * 1024;
const THUMBNAIL_EXTENSIONS = new Set([
  'doc',
  'docx',
  'odt',
  'rtf',
  'xls',
  'xlsx',
  'ods',
  'ppt',
  'pptx',
  'odp',
  'mp4',
  'mov',
  'webm',
  'mkv',
  'avi',
  'svg',
  'bmp',
  'tif',
  'tiff',
  'heic',
]);
const isTextLike = (mime: string) =>
  mime.startsWith('text/') || ['application/json', 'application/xml'].includes(mime);
const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

const fail = (code: string, message: string): Result<never> => ({ ok: false, error: { code, message } });

/** Nom de fichier sans séparateurs ni caractères interdits par Windows. */
export function safeFileName(name: string): string {
  const cleaned = Array.from(name, (c) => (/[<>:"/\\|?*]/.test(c) || hasControlChar(c) ? '_' : c))
    .join('')
    .replace(/[. ]+$/, '');
  return cleaned.slice(0, 200) || 'fichier';
}

/**
 * Transferts de fichiers exécutés par le processus principal :
 *  - dépôt direct vers le stockage via les URLs présignées (simple ou multipart, lecture par morceaux) ;
 *  - téléchargement en flux vers l'emplacement choisi par l'utilisateur ;
 *  - progression poussée vers l'interface ; annulation possible.
 */
export class FileTransfers {
  private readonly controllers = new Map<string, AbortController>();
  /** Fichiers téléchargés pendant la session : seul moyen de les « afficher dans le dossier ». */
  private readonly downloads = new Map<string, string>();
  private readonly fetchFn: FetchFn;

  constructor(private readonly deps: FileTransferDeps) {
    this.fetchFn = deps.fetch ?? ((url, init) => fetch(url, init));
  }

  downloadedPath(transferId: string): string | undefined {
    return this.downloads.get(transferId);
  }

  cancel(transferId: string): boolean {
    const c = this.controllers.get(transferId);
    if (!c) return false;
    c.abort();
    return true;
  }

  async pickAndUpload(): Promise<Result<FileInfo | null>> {
    const path = await this.deps.chooseFileToUpload();
    if (!path) return { ok: true, data: null };
    return this.upload(path);
  }

  /**
   * Note vocale : les octets enregistrés par l'interface sont écrits dans un dossier temporaire
   * (nom choisi ici, jamais par l'interface), déposés comme n'importe quel fichier, puis effacés.
   */
  async uploadVoice(data: Uint8Array, now = new Date()): Promise<Result<FileInfo>> {
    const dir = await mkdtemp(join(tmpdir(), 'mosika-voice-'));
    const pad = (n: number) => String(n).padStart(2, '0');
    const path = join(dir, `Note vocale ${pad(now.getHours())}h${pad(now.getMinutes())}.weba`);
    try {
      await writeFile(path, data);
      return await this.upload(path);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Octets d'une note vocale, pour la lecture dans le fil (types audio sûrs, taille bornée). */
  async audio(fileId: string): Promise<Result<{ mimeType: string; base64: string }>> {
    const meta = await this.deps.gateway.request(
      'GET',
      `/files/${encodeURIComponent(fileId)}`,
      z.object({ file: fileSchema }),
    );
    if (!meta.ok) return meta;
    const { mimeType, sizeBytes } = meta.data.file;
    if (!AUDIO_TYPES.has(mimeType) || sizeBytes > AUDIO_MAX_BYTES)
      return fail('NO_PREVIEW', 'Lecture impossible.');
    const link = await this.deps.gateway.request(
      'GET',
      `/files/${encodeURIComponent(fileId)}/download`,
      downloadUrlSchema,
    );
    if (!link.ok) return link;
    const res = await this.fetchFn(link.data.url);
    if (!res.ok) return fail('NO_PREVIEW', 'Lecture impossible.');
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > AUDIO_MAX_BYTES) return fail('NO_PREVIEW', 'Lecture impossible.');
    return { ok: true, data: { mimeType, base64: bytes.toString('base64') } };
  }

  /** Visible pour les tests ; en production, `path` provient toujours de la boîte de dialogue. */
  async upload(path: string): Promise<Result<FileInfo>> {
    const name = basename(path);
    const size = (await stat(path)).size;
    if (size === 0) return fail('VALIDATION_FAILED', 'Le fichier est vide.');

    const started = await this.deps.gateway.request('POST', '/files/uploads', startUploadResponseSchema, {
      name,
      sizeBytes: size,
      mimeType: guessMimeType(name),
    });
    if (!started.ok) return started;

    const transferId = randomUUID();
    const controller = new AbortController();
    this.controllers.set(transferId, controller);
    const fileId = started.data.file.id;
    const progress = (loaded: number, state: FileTransferEvent['state'], error?: string) =>
      this.deps.emit({
        transferId,
        direction: 'upload',
        name,
        loaded,
        total: size,
        state,
        ...(error ? { error } : {}),
      });
    progress(0, 'running');

    const handle = await open(path, 'r');
    try {
      const plan = started.data.upload;
      let parts: { partNumber: number; etag: string }[] | undefined;
      if (plan.kind === 'single') {
        const body = await readChunk(handle, 0, size);
        await this.put(plan.url, body, plan.headers, controller.signal);
        progress(size, 'running');
      } else {
        parts = [];
        let loaded = 0;
        for (const part of plan.parts) {
          const offset = (part.partNumber - 1) * plan.partSize;
          const body = await readChunk(handle, offset, Math.min(plan.partSize, size - offset));
          const etag = await this.put(part.url, body, {}, controller.signal);
          parts.push({ partNumber: part.partNumber, etag });
          loaded += body.length;
          progress(loaded, 'running');
        }
      }

      const done = await this.deps.gateway.request(
        'POST',
        `/files/${encodeURIComponent(fileId)}/complete`,
        z.object({ file: fileSchema }),
        parts ? { parts } : {},
      );
      if (!done.ok) throw new Error(done.error.message);
      if (done.data.file.status !== 'READY') {
        const reason =
          'Fichier refusé : son contenu ne correspond pas à son type, ou il s’agit d’un exécutable.';
        progress(size, 'failed', reason);
        return fail('FILE_REJECTED', reason);
      }
      progress(size, 'done');
      return { ok: true, data: done.data.file };
    } catch (err) {
      const canceled = controller.signal.aborted;
      // Dépôt abandonné : on libère tout de suite le fichier en attente côté serveur.
      await this.deps.gateway
        .request('DELETE', `/files/${encodeURIComponent(fileId)}`, z.null())
        .catch(() => undefined);
      const message = canceled ? 'Envoi annulé.' : 'Échec de l’envoi du fichier.';
      progress(0, canceled ? 'canceled' : 'failed', message);
      return fail(
        canceled ? 'CANCELED' : 'UPLOAD_FAILED',
        err instanceof Error && !canceled ? `${message} ${err.message}` : message,
      );
    } finally {
      await handle.close();
      this.controllers.delete(transferId);
    }
  }

  async download(fileId: string): Promise<Result<{ transferId: string; fileName: string } | null>> {
    const meta = await this.deps.gateway.request(
      'GET',
      `/files/${encodeURIComponent(fileId)}`,
      z.object({ file: fileSchema }),
    );
    if (!meta.ok) return meta;
    const fileName = safeFileName(meta.data.file.displayName);
    const target = await this.deps.chooseSavePath(fileName);
    if (!target) return { ok: true, data: null };

    const link = await this.deps.gateway.request(
      'GET',
      `/files/${encodeURIComponent(fileId)}/download`,
      downloadUrlSchema,
    );
    if (!link.ok) return link;

    const transferId = randomUUID();
    const controller = new AbortController();
    this.controllers.set(transferId, controller);
    const total = meta.data.file.sizeBytes;
    const progress = (loaded: number, state: FileTransferEvent['state'], error?: string) =>
      this.deps.emit({
        transferId,
        direction: 'download',
        name: fileName,
        loaded,
        total,
        state,
        ...(error ? { error } : {}),
      });
    progress(0, 'running');
    try {
      const res = await this.fetchFn(link.data.url, { signal: controller.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      let loaded = 0;
      let lastEmit = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          loaded += chunk.length;
          if (loaded - lastEmit > 256 * 1024) {
            lastEmit = loaded;
            progress(loaded, 'running');
          }
          cb(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body as NodeReadableStream), counter, createWriteStream(target), {
        signal: controller.signal,
      });
      this.downloads.set(transferId, target);
      progress(total, 'done');
      return { ok: true, data: { transferId, fileName: basename(target) } };
    } catch {
      await rm(target, { force: true }).catch(() => undefined);
      const canceled = controller.signal.aborted;
      progress(
        0,
        canceled ? 'canceled' : 'failed',
        canceled ? 'Téléchargement annulé.' : 'Échec du téléchargement.',
      );
      return fail(
        canceled ? 'CANCELED' : 'DOWNLOAD_FAILED',
        canceled ? 'Téléchargement annulé.' : 'Échec du téléchargement.',
      );
    } finally {
      this.controllers.delete(transferId);
    }
  }

  /** Aperçus déjà calculés (miniatures et extraits de texte, petits) : évite de retélécharger. */
  private readonly previews = new Map<string, { mimeType: string; base64: string }>();

  /**
   * Aperçu renvoyé en base64 (le renderer n'accède pas au stockage) :
   *  - images sûres, telles quelles, bornées en taille ;
   *  - fichiers texte : leurs premiers octets ;
   *  - documents et vidéos : miniature PNG fournie par le système, si disponible.
   */
  async preview(fileId: string): Promise<Result<{ mimeType: string; base64: string }>> {
    const cached = this.previews.get(fileId);
    if (cached) return { ok: true, data: cached };
    const meta = await this.deps.gateway.request(
      'GET',
      `/files/${encodeURIComponent(fileId)}`,
      z.object({ file: fileSchema }),
    );
    if (!meta.ok) return meta;
    const { mimeType, sizeBytes, displayName } = meta.data.file;
    const image =
      (PREVIEWABLE_IMAGE_TYPES as readonly string[]).includes(mimeType) && sizeBytes <= PREVIEW_MAX_BYTES;
    const text = isTextLike(mimeType);
    const pdf =
      (mimeType === 'application/pdf' || extensionOf(displayName) === 'pdf') &&
      sizeBytes <= PDF_PREVIEW_MAX_BYTES;
    const thumb =
      !!this.deps.thumbnail &&
      THUMBNAIL_EXTENSIONS.has(extensionOf(displayName)) &&
      sizeBytes <= THUMBNAIL_MAX_BYTES;
    if (!image && !text && !pdf && !thumb) return fail('NO_PREVIEW', 'Aperçu indisponible.');

    const link = await this.deps.gateway.request(
      'GET',
      // L'API ne sert « inline » que les images sûres ; pour les autres types, les octets sont lus ici
      // par le processus principal et jamais affichés tels quels : l'URL normale suffit.
      `/files/${encodeURIComponent(fileId)}/download${image ? '?inline=true' : ''}`,
      downloadUrlSchema,
    );
    if (!link.ok) return link;
    const res = await this.fetchFn(
      link.data.url,
      text ? { headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` } } : undefined,
    );
    if (!res.ok) return fail('NO_PREVIEW', 'Aperçu indisponible.');
    let bytes = Buffer.from(await res.arrayBuffer());

    let data: { mimeType: string; base64: string };
    if (image) {
      if (bytes.length > PREVIEW_MAX_BYTES) return fail('NO_PREVIEW', 'Aperçu indisponible.');
      data = { mimeType, base64: bytes.toString('base64') };
    } else if (pdf) {
      // Pas de mise en cache : les octets peuvent peser plusieurs Mo.
      return { ok: true, data: { mimeType: 'application/pdf', base64: bytes.toString('base64') } };
    } else if (text) {
      bytes = bytes.subarray(0, TEXT_PREVIEW_BYTES);
      data = { mimeType: 'text/plain', base64: bytes.toString('base64') };
    } else {
      const png = await (this.deps.thumbnail?.(bytes, displayName) ?? Promise.resolve(null)).catch(
        () => null,
      );
      if (!png?.length) return fail('NO_PREVIEW', 'Aperçu indisponible.');
      data = { mimeType: 'image/png', base64: png.toString('base64') };
    }
    if (!image) this.previews.set(fileId, data);
    return { ok: true, data };
  }

  private async put(
    url: string,
    body: Buffer,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<string> {
    const res = await this.fetchFn(url, { method: 'PUT', body: new Uint8Array(body), headers, signal });
    if (!res.ok) throw new Error(`stockage : HTTP ${res.status}`);
    return res.headers.get('etag') ?? '';
  }
}

async function readChunk(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);
  return bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
}
