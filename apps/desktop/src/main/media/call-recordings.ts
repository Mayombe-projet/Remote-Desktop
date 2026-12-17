import { randomUUID } from 'node:crypto';
import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

/** Au-delà, l'enregistrement est refusé (≈ 4 h à 1 Mbit/s) : protège le disque. */
const MAX_BYTES = 2 * 1024 * 1024 * 1024;

interface Recording {
  path: string;
  fileName: string;
  stream: WriteStream;
  bytes: number;
}

/**
 * Enregistrements d'appels, écrits au fil de l'eau dans « Documents/Mosika-Desk/Enregistrements ».
 * L'interface n'envoie que des morceaux de données : elle ne choisit jamais le chemin du fichier.
 */
export class CallRecordings {
  private readonly open = new Map<string, Recording>();
  private readonly done = new Map<string, string>();

  constructor(private readonly deps: { folder(): string; reveal(path: string): void }) {}

  async start(title: string, now = new Date()): Promise<string> {
    const folder = this.deps.folder();
    await mkdir(folder, { recursive: true });
    // Heure locale (celle que l'utilisateur lit sur son horloge).
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}h${pad(now.getMinutes())}`;
    const safe =
      title
        .replace(/[^\p{L}\p{N} _-]+/gu, '')
        .trim()
        .slice(0, 60) || 'Appel';
    const fileName = `Appel ${safe} ${stamp}-${randomUUID().slice(0, 4)}.webm`;
    const path = join(folder, fileName);
    const stream = createWriteStream(path, { flags: 'wx' });
    await new Promise<void>((resolve, reject) => {
      stream.once('open', () => resolve());
      stream.once('error', reject);
    });
    const id = randomUUID();
    this.open.set(id, { path, fileName, stream, bytes: 0 });
    return id;
  }

  async append(id: string, data: Uint8Array): Promise<void> {
    const r = this.open.get(id);
    if (!r) throw new Error('Enregistrement introuvable');
    if (r.bytes + data.byteLength > MAX_BYTES) throw new Error('Enregistrement trop volumineux');
    r.bytes += data.byteLength;
    if (!r.stream.write(data)) await new Promise<void>((resolve) => r.stream.once('drain', () => resolve()));
  }

  async stop(id: string): Promise<{ fileName: string; bytes: number }> {
    const r = this.open.get(id);
    if (!r) throw new Error('Enregistrement introuvable');
    this.open.delete(id);
    await new Promise<void>((resolve) => r.stream.end(() => resolve()));
    this.done.set(id, r.path);
    return { fileName: r.fileName, bytes: r.bytes };
  }

  reveal(id: string): boolean {
    const path = this.done.get(id);
    if (!path) return false;
    this.deps.reveal(path);
    return true;
  }

  /** Fermeture de l'application : les fichiers en cours sont refermés (lisibles jusqu'au dernier morceau). */
  closeAll(): void {
    for (const r of this.open.values()) r.stream.end();
    this.open.clear();
  }
}
