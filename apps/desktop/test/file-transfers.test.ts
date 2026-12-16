import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FileTransferEvent } from '@bureau/shared';
import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type { ApiGateway } from '../src/main/auth/api-gateway';
import { FileTransfers, safeFileName } from '../src/main/files/file-transfers';

const FILE_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4c01';
const OWNER = { id: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4c02', username: 'alice', fullName: 'Alice' };
const fileInfo = (status = 'READY', extra: object = {}) => ({
  id: FILE_ID,
  displayName: 'rapport.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 10,
  status,
  owner: OWNER,
  mine: true,
  createdAt: '2026-12-02T10:00:00.000Z',
  ...extra,
});

type Route = (method: string, path: string, body: unknown) => unknown;

/** Passerelle API factice : chaque réponse est validée par le schéma demandé, comme la vraie. */
function gatewayFor(route: Route) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const gateway = {
    request: vi.fn(async (method: string, path: string, schema: z.ZodType, body?: unknown) => {
      calls.push({ method, path, body });
      const data = route(method, path, body);
      if (data instanceof Error) return { ok: false as const, error: { code: 'X', message: data.message } };
      return { ok: true as const, data: schema.parse(data) };
    }),
  } as unknown as Pick<ApiGateway, 'request'>;
  return { gateway, calls };
}

function tempFile(content: Buffer, name = 'rapport.pdf') {
  const path = join(mkdtempSync(join(tmpdir(), 'bureau-ft-')), name);
  writeFileSync(path, content);
  return path;
}

function storageFetch() {
  const received: { url: string; body: Buffer; headers: Record<string, string> }[] = [];
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      received.push({
        url,
        body: Buffer.from(init.body as Uint8Array),
        headers: (init.headers ?? {}) as Record<string, string>,
      });
      return new Response(null, { status: 200, headers: { ETag: `"etag-${received.length}"` } });
    }
    return new Response(Buffer.from('contenu téléchargé'), { status: 200 });
  });
  return { fetchFn, received };
}

const EXPIRES = '2026-12-02T11:00:00.000Z';

describe('FileTransfers — dépôt', () => {
  it('dépôt simple : PUT avec les en-têtes signés puis finalisation', async () => {
    const content = Buffer.from('%PDF-1.4 x');
    const { fetchFn, received } = storageFetch();
    const { gateway, calls } = gatewayFor((method, path) => {
      if (path === '/files/uploads')
        return {
          file: fileInfo('PENDING'),
          upload: { kind: 'single', url: 'http://s3/put', headers: { 'Content-Type': 'application/pdf' } },
          expiresAt: EXPIRES,
        };
      if (path.endsWith('/complete')) return { file: fileInfo('READY') };
      throw new Error(`${method} ${path}`);
    });
    const events: FileTransferEvent[] = [];
    const ft = new FileTransfers({
      gateway,
      chooseFileToUpload: async () => tempFile(content),
      chooseSavePath: async () => null,
      emit: (e) => events.push(e),
      fetch: fetchFn,
    });
    const r = await ft.pickAndUpload();
    expect(r).toMatchObject({ ok: true, data: { id: FILE_ID, status: 'READY' } });
    expect(calls[0]?.body).toEqual({
      name: 'rapport.pdf',
      sizeBytes: content.length,
      mimeType: 'application/pdf',
    });
    expect(received[0]?.body.equals(content)).toBe(true);
    expect(received[0]?.headers).toEqual({ 'Content-Type': 'application/pdf' });
    expect(events.at(-1)).toMatchObject({ direction: 'upload', state: 'done', loaded: content.length });
  });

  it('dépôt multipart : chaque partie est envoyée avec le bon morceau, puis assemblée avec les ETags', async () => {
    const content = randomBytes(25);
    const { fetchFn, received } = storageFetch();
    const { gateway, calls } = gatewayFor((_m, path) => {
      if (path === '/files/uploads')
        return {
          file: fileInfo('PENDING'),
          upload: {
            kind: 'multipart',
            partSize: 10,
            parts: [1, 2, 3].map((n) => ({ partNumber: n, url: `http://s3/part/${n}` })),
          },
          expiresAt: EXPIRES,
        };
      return { file: fileInfo('READY') };
    });
    const ft = new FileTransfers({
      gateway,
      chooseFileToUpload: async () => null,
      chooseSavePath: async () => null,
      emit: () => undefined,
      fetch: fetchFn,
    });
    const r = await ft.upload(tempFile(content, 'donnees.bin'));
    expect(r.ok).toBe(true);
    expect(Buffer.concat(received.map((x) => x.body)).equals(content)).toBe(true);
    expect(received.map((x) => x.body.length)).toEqual([10, 10, 5]);
    expect(calls.at(-1)?.body).toEqual({
      parts: [
        { partNumber: 1, etag: '"etag-1"' },
        { partNumber: 2, etag: '"etag-2"' },
        { partNumber: 3, etag: '"etag-3"' },
      ],
    });
  });

  it('fichier refusé par le serveur (quarantaine) : erreur explicite', async () => {
    const { fetchFn } = storageFetch();
    const { gateway } = gatewayFor((_m, path) =>
      path === '/files/uploads'
        ? {
            file: fileInfo('PENDING'),
            upload: { kind: 'single', url: 'http://s3/put', headers: {} },
            expiresAt: EXPIRES,
          }
        : { file: fileInfo('QUARANTINED') },
    );
    const events: FileTransferEvent[] = [];
    const ft = new FileTransfers({
      gateway,
      chooseFileToUpload: async () => null,
      chooseSavePath: async () => null,
      emit: (e) => events.push(e),
      fetch: fetchFn,
    });
    const r = await ft.upload(tempFile(Buffer.from('MZ....')));
    expect(r).toMatchObject({ ok: false, error: { code: 'FILE_REJECTED' } });
    expect(events.at(-1)?.state).toBe('failed');
  });

  it('échec de dépôt : le fichier en attente est supprimé côté serveur', async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 403 }));
    const { gateway, calls } = gatewayFor((method, path) =>
      path === '/files/uploads'
        ? {
            file: fileInfo('PENDING'),
            upload: { kind: 'single', url: 'http://s3/put', headers: {} },
            expiresAt: EXPIRES,
          }
        : method === 'DELETE'
          ? null
          : new Error('inattendu'),
    );
    const ft = new FileTransfers({
      gateway,
      chooseFileToUpload: async () => null,
      chooseSavePath: async () => null,
      emit: () => undefined,
      fetch: fetchFn,
    });
    const r = await ft.upload(tempFile(Buffer.from('abc')));
    expect(r).toMatchObject({ ok: false, error: { code: 'UPLOAD_FAILED' } });
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: `/files/${FILE_ID}` });
  });

  it('annulation par l’utilisateur', async () => {
    const ref: { ft?: FileTransfers } = {};
    const events: FileTransferEvent[] = [];
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const id = events[0]?.transferId ?? '';
      ref.ft?.cancel(id);
      init?.signal?.throwIfAborted();
      return new Response(null, { status: 200 });
    });
    const { gateway } = gatewayFor((method, path) =>
      path === '/files/uploads'
        ? {
            file: fileInfo('PENDING'),
            upload: { kind: 'single', url: 'http://s3/put', headers: {} },
            expiresAt: EXPIRES,
          }
        : method === 'DELETE'
          ? null
          : { file: fileInfo('READY') },
    );
    const ft = new FileTransfers({
      gateway,
      chooseFileToUpload: async () => null,
      chooseSavePath: async () => null,
      emit: (e) => events.push(e),
      fetch: fetchFn,
    });
    ref.ft = ft;
    const r = await ft.upload(tempFile(Buffer.from('abc')));
    expect(r).toMatchObject({ ok: false, error: { code: 'CANCELED' } });
    expect(events.at(-1)?.state).toBe('canceled');
  });

  it('boîte de dialogue annulée : rien n’est envoyé', async () => {
    const { gateway, calls } = gatewayFor(() => null);
    const ft = new FileTransfers({
      gateway,
      chooseFileToUpload: async () => null,
      chooseSavePath: async () => null,
      emit: () => undefined,
    });
    expect(await ft.pickAndUpload()).toEqual({ ok: true, data: null });
    expect(calls).toHaveLength(0);
  });
});

describe('FileTransfers — téléchargement et aperçu', () => {
  it('télécharge vers l’emplacement choisi et mémorise le chemin pour « afficher dans le dossier »', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bureau-dl-'));
    const target = join(dir, 'rapport.pdf');
    const { fetchFn } = storageFetch();
    const { gateway } = gatewayFor((_m, path) =>
      path.endsWith('/download') ? { url: 'http://s3/get', expiresAt: EXPIRES } : { file: fileInfo('READY') },
    );
    const suggested: string[] = [];
    const ft = new FileTransfers({
      gateway,
      chooseFileToUpload: async () => null,
      chooseSavePath: async (name) => {
        suggested.push(name);
        return target;
      },
      emit: () => undefined,
      fetch: fetchFn,
    });
    const r = await ft.download(FILE_ID);
    expect(r.ok).toBe(true);
    if (!r.ok || !r.data) return;
    expect(suggested).toEqual(['rapport.pdf']);
    expect(readFileSync(target, 'utf8')).toBe('contenu téléchargé');
    expect(ft.downloadedPath(r.data.transferId)).toBe(target);
    expect(ft.downloadedPath('0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4fff')).toBeUndefined();
  });

  it('pas d’aperçu pour un type non pris en charge', async () => {
    const { fetchFn } = storageFetch();
    const { gateway } = gatewayFor(() => ({
      file: fileInfo('READY', { displayName: 'outil.exe', mimeType: 'application/octet-stream' }),
    }));
    const ft = new FileTransfers({
      gateway,
      chooseFileToUpload: async () => null,
      chooseSavePath: async () => null,
      emit: () => undefined,
      fetch: fetchFn,
    });
    expect(await ft.preview(FILE_ID)).toMatchObject({ ok: false, error: { code: 'NO_PREVIEW' } });
  });

  it('nom de fichier assaini avant « Enregistrer sous »', () => {
    expect(safeFileName('..\\..\\Windows\\evil.pdf')).toBe('.._.._Windows_evil.pdf');
    expect(safeFileName('rapport: final?.pdf')).toBe('rapport_ final_.pdf');
    expect(safeFileName('   ')).toBe('fichier');
  });
});
