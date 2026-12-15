import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FilesService } from '../src/modules/files/files.service';
import {
  bearer,
  createTestApp,
  type LoggedIn,
  registerAndLogin,
  resetDatabase,
  type TestApp,
} from './support';

let t: TestApp;
const http = () => request(t.app.getHttpServer());

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n% document de test\n'), randomBytes(2000)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(500)]);
const EXE = Buffer.concat([Buffer.from('MZ'), randomBytes(1000)]);
const sha = (b: Buffer | Uint8Array) => createHash('sha256').update(b).digest('hex');

function s3() {
  return new S3Client({
    endpoint: t.env.S3_ENDPOINT,
    region: t.env.S3_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: t.env.S3_ACCESS_KEY, secretAccessKey: t.env.S3_SECRET_KEY },
  });
}

async function emptyBucket() {
  const client = s3();
  for (;;) {
    const list = await client.send(new ListObjectsV2Command({ Bucket: t.env.S3_BUCKET }));
    const keys = (list.Contents ?? []).map((o) => ({ Key: o.Key ?? '' }));
    if (keys.length === 0) return;
    await client.send(new DeleteObjectsCommand({ Bucket: t.env.S3_BUCKET, Delete: { Objects: keys } }));
  }
}

beforeAll(async () => {
  t = await createTestApp();
  await emptyBucket();
});
afterAll(async () => {
  await emptyBucket();
  await t.close();
});
beforeEach(async () => resetDatabase(t.prisma));

interface Started {
  file: { id: string; status: string };
  upload:
    | { kind: 'single'; url: string; headers: Record<string, string> }
    | { kind: 'multipart'; partSize: number; parts: { partNumber: number; url: string }[] };
}

function start(u: LoggedIn, name: string, mimeType: string, sizeBytes: number) {
  return http().post('/api/v1/files/uploads').set(bearer(u.accessToken)).send({ name, mimeType, sizeBytes });
}

/** Dépose le contenu directement sur le stockage (comme le client), puis finalise. */
async function upload(
  u: LoggedIn,
  name: string,
  mimeType: string,
  content: Buffer,
  opts: { declaredSize?: number } = {},
) {
  const res = await start(u, name, mimeType, opts.declaredSize ?? content.length).expect(201);
  const started = res.body as Started;
  let parts: { partNumber: number; etag: string }[] | undefined;
  if (started.upload.kind === 'single') {
    const put = await fetch(started.upload.url, {
      method: 'PUT',
      headers: started.upload.headers,
      body: content,
    });
    expect(put.status).toBe(200);
  } else {
    const { partSize } = started.upload;
    parts = [];
    for (const p of started.upload.parts) {
      const chunk = content.subarray((p.partNumber - 1) * partSize, p.partNumber * partSize);
      const put = await fetch(p.url, { method: 'PUT', body: chunk });
      expect(put.status).toBe(200);
      parts.push({ partNumber: p.partNumber, etag: put.headers.get('etag') ?? '' });
    }
  }
  const done = await http()
    .post(`/api/v1/files/${started.file.id}/complete`)
    .set(bearer(u.accessToken))
    .send(parts ? { parts } : {});
  return { id: started.file.id, complete: done };
}

async function download(u: LoggedIn, fileId: string) {
  const res = await http().get(`/api/v1/files/${fileId}/download`).set(bearer(u.accessToken));
  if (res.status !== 200) return { status: res.status, body: null, headers: null };
  const obj = await fetch(res.body.url);
  return { status: obj.status, body: Buffer.from(await obj.arrayBuffer()), headers: obj.headers };
}

async function direct(a: LoggedIn, b: LoggedIn): Promise<string> {
  const res = await http()
    .post('/api/v1/conversations')
    .set(bearer(a.accessToken))
    .send({ type: 'DIRECT', userId: b.userId });
  return res.body.conversation.id;
}

describe('Scénario 4 — envoyer un fichier à un autre utilisateur', () => {
  it('Alice joint un fichier à un message ; Bob le télécharge ; un tiers n’y a pas accès', async () => {
    const [alice, bob, carol] = await Promise.all(
      ['alice', 'bob', 'carol'].map((n) => registerAndLogin(t, n)),
    );
    if (!alice || !bob || !carol) throw new Error('setup');
    const conv = await direct(alice, bob);
    const { id, complete } = await upload(alice, 'Compte rendu.pdf', 'application/pdf', PDF);
    expect(complete.status).toBe(200);
    expect(complete.body.file).toMatchObject({ status: 'READY', sizeBytes: PDF.length, mine: true });

    const msg = await http()
      .post(`/api/v1/conversations/${conv}/messages`)
      .set(bearer(alice.accessToken))
      .send({ clientMessageId: randomUUID(), body: '', attachmentFileIds: [id] })
      .expect(201);
    expect(msg.body.message.attachments).toEqual([
      {
        id,
        displayName: 'Compte rendu.pdf',
        mimeType: 'application/pdf',
        sizeBytes: PDF.length,
        available: true,
      },
    ]);

    const got = await download(bob, id);
    expect(got.status).toBe(200);
    expect(sha(got.body ?? Buffer.alloc(0))).toBe(sha(PDF));
    // Téléchargement forcé, jamais interprété par un navigateur.
    expect(got.headers?.get('content-disposition')).toContain('attachment');
    expect(got.headers?.get('content-type')).toBe('application/octet-stream');

    expect((await download(carol, id)).status).toBe(404);
    expect((await http().get(`/api/v1/files/${id}`).set(bearer(carol.accessToken))).status).toBe(404);
    const shared = await http().get('/api/v1/files?scope=shared').set(bearer(bob.accessToken));
    expect(shared.body.files.map((f: { id: string }) => f.id)).toEqual([id]);
  });

  it('supprimer le message retire l’accès accordé par la pièce jointe', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await direct(alice, bob);
    const { id } = await upload(alice, 'photo.png', 'image/png', PNG);
    const msg = await http()
      .post(`/api/v1/conversations/${conv}/messages`)
      .set(bearer(alice.accessToken))
      .send({ clientMessageId: randomUUID(), body: 'photo', attachmentFileIds: [id] });
    expect((await download(bob, id)).status).toBe(200);
    await http().delete(`/api/v1/messages/${msg.body.message.id}`).set(bearer(alice.accessToken)).expect(204);
    expect((await download(bob, id)).status).toBe(404);
  });

  it('on ne joint que ses propres fichiers prêts ; un message vide sans pièce jointe est refusé', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const conv = await direct(alice, bob);
    const bobs = await upload(bob, 'b.pdf', 'application/pdf', PDF);
    const pending = await start(alice, 'p.pdf', 'application/pdf', PDF.length);
    const send = (attachmentFileIds: string[], body = '') =>
      http()
        .post(`/api/v1/conversations/${conv}/messages`)
        .set(bearer(alice.accessToken))
        .send({ clientMessageId: randomUUID(), body, attachmentFileIds });
    expect((await send([bobs.id])).status).toBe(400);
    expect((await send([pending.body.file.id])).status).toBe(400);
    expect((await send([])).status).toBe(400);
  });
});

describe('Dépôt et contrôle du contenu', () => {
  let alice: LoggedIn;
  beforeEach(async () => {
    alice = await registerAndLogin(t, 'alice');
  });

  it('dépôt simple : URL présignée, puis READY après contrôle', async () => {
    const res = await start(alice, 'notes.txt', 'text/plain', 12).expect(201);
    expect(res.body.file.status).toBe('PENDING');
    expect(res.body.upload.kind).toBe('single');
    expect(res.body.upload.url).toContain('X-Amz-Signature');
    const put = await fetch(res.body.upload.url, {
      method: 'PUT',
      headers: res.body.upload.headers,
      body: 'Bonjour test',
    });
    expect(put.status).toBe(200);
    const done = await http()
      .post(`/api/v1/files/${res.body.file.id}/complete`)
      .set(bearer(alice.accessToken))
      .send({});
    expect(done.body.file.status).toBe('READY');
    const mine = await http().get('/api/v1/files').set(bearer(alice.accessToken));
    expect(mine.body.files).toHaveLength(1);
    // Finaliser deux fois est refusé.
    expect(
      (
        await http()
          .post(`/api/v1/files/${res.body.file.id}/complete`)
          .set(bearer(alice.accessToken))
          .send({})
      ).status,
    ).toBe(409);
  });

  it('dépôt multipart (gros fichier) : contenu intact après assemblage', async () => {
    const big = randomBytes(11 * 1024 * 1024);
    const { id, complete } = await upload(alice, 'archive.bin', 'application/octet-stream', big);
    expect(complete.status).toBe(200);
    expect(complete.body.file.status).toBe('READY');
    const got = await download(alice, id);
    expect(sha(got.body ?? Buffer.alloc(0))).toBe(sha(big));
  });

  it('multipart : finalisation refusée s’il manque des parties', async () => {
    const res = await start(alice, 'gros.bin', 'application/octet-stream', 11 * 1024 * 1024).expect(201);
    expect(res.body.upload.parts).toHaveLength(3);
    const done = await http()
      .post(`/api/v1/files/${res.body.file.id}/complete`)
      .set(bearer(alice.accessToken))
      .send({ parts: [{ partNumber: 1, etag: '"x"' }] });
    expect(done.status).toBe(400);
  });

  it('URL présignée liée au type déclaré : un autre Content-Type est refusé par le stockage', async () => {
    const res = await start(alice, 'a.txt', 'text/plain', 5).expect(201);
    const put = await fetch(res.body.upload.url, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html' },
      body: 'hello',
    });
    expect(put.status).toBe(403);
  });

  it('taille réelle différente de la taille déclarée : mise en quarantaine et contenu supprimé', async () => {
    const { id, complete } = await upload(alice, 'doc.pdf', 'application/pdf', PDF, {
      declaredSize: PDF.length + 10,
    });
    expect(complete.body.file.status).toBe('QUARANTINED');
    const row = await t.prisma.file.findUniqueOrThrow({ where: { id } });
    const head = await fetch(`${t.env.S3_ENDPOINT}/${t.env.S3_BUCKET}/${row.objectKey}`);
    expect(head.status).not.toBe(200);
  });

  it('exécutable déguisé en PDF : quarantaine et journalisation', async () => {
    const { complete } = await upload(alice, 'facture.pdf', 'application/pdf', EXE);
    expect(complete.body.file.status).toBe('QUARANTINED');
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'file.quarantined' } });
    expect(audit.metadata).toMatchObject({ reason: 'executable' });
  });

  it('contenu incohérent avec le type déclaré : quarantaine', async () => {
    const { complete } = await upload(alice, 'image.png', 'image/png', PDF);
    expect(complete.body.file.status).toBe('QUARANTINED');
  });

  it('refuse extensions exécutables, types interdits, fichiers vides et trop volumineux', async () => {
    expect((await start(alice, 'setup.exe', 'application/octet-stream', 10)).status).toBe(400);
    expect((await start(alice, 'script.PS1', 'text/plain', 10)).status).toBe(400);
    expect((await start(alice, 'x.txt', 'application/x-msdownload', 10)).status).toBe(400);
    expect((await start(alice, '../../etc/passwd', 'text/plain', 10)).status).toBe(400);
    expect((await start(alice, 'vide.txt', 'text/plain', 0)).status).toBe(400);
    expect((await start(alice, 'enorme.bin', 'application/octet-stream', 51 * 1024 * 1024)).status).toBe(413);
  });

  it('seul le propriétaire finalise, renomme ou supprime ; suppression effective', async () => {
    const bob = await registerAndLogin(t, 'bob');
    const res = await start(alice, 'a.txt', 'text/plain', 5).expect(201);
    expect(
      (await http().post(`/api/v1/files/${res.body.file.id}/complete`).set(bearer(bob.accessToken)).send({}))
        .status,
    ).toBe(404);

    const { id } = await upload(alice, 'rapport.pdf', 'application/pdf', PDF);
    expect(
      (await http().patch(`/api/v1/files/${id}`).set(bearer(bob.accessToken)).send({ displayName: 'x.pdf' }))
        .status,
    ).toBe(404);
    const renamed = await http()
      .patch(`/api/v1/files/${id}`)
      .set(bearer(alice.accessToken))
      .send({ displayName: 'Rapport final.pdf' })
      .expect(200);
    expect(renamed.body.file.displayName).toBe('Rapport final.pdf');
    expect(
      (
        await http()
          .patch(`/api/v1/files/${id}`)
          .set(bearer(alice.accessToken))
          .send({ displayName: 'virus.exe' })
      ).status,
    ).toBe(400);

    expect((await http().delete(`/api/v1/files/${id}`).set(bearer(bob.accessToken))).status).toBe(404);
    await http().delete(`/api/v1/files/${id}`).set(bearer(alice.accessToken)).expect(204);
    expect((await download(alice, id)).status).toBe(404);
  });

  it('aperçu « inline » réservé aux images sûres', async () => {
    const img = await upload(alice, 'photo.png', 'image/png', PNG);
    const preview = await http()
      .get(`/api/v1/files/${img.id}/download?inline=true`)
      .set(bearer(alice.accessToken))
      .expect(200);
    const obj = await fetch(preview.body.url);
    expect(obj.headers.get('content-type')).toBe('image/png');
    expect(obj.headers.get('content-disposition')).toContain('inline');
    const pdf = await upload(alice, 'doc.pdf', 'application/pdf', PDF);
    expect(
      (await http().get(`/api/v1/files/${pdf.id}/download?inline=true`).set(bearer(alice.accessToken)))
        .status,
    ).toBe(400);
  });

  it('les dépôts abandonnés sont nettoyés', async () => {
    const res = await start(alice, 'gros.bin', 'application/octet-stream', 11 * 1024 * 1024).expect(201);
    await t.prisma.file.update({
      where: { id: res.body.file.id },
      data: { createdAt: new Date(Date.now() - 2 * 86_400_000) },
    });
    const cleaned = await t.app.get(FilesService).cleanupPending(new Date(Date.now() - 86_400_000));
    expect(cleaned).toBe(1);
    expect((await t.prisma.file.findUniqueOrThrow({ where: { id: res.body.file.id } })).status).toBe(
      'DELETED',
    );
  });
});

describe('Partage', () => {
  it('partage direct avec un utilisateur, puis retrait', async () => {
    const alice = await registerAndLogin(t, 'alice');
    const bob = await registerAndLogin(t, 'bob');
    const { id } = await upload(alice, 'plan.pdf', 'application/pdf', PDF);
    expect((await download(bob, id)).status).toBe(404);
    const shared = await http()
      .post(`/api/v1/files/${id}/share`)
      .set(bearer(alice.accessToken))
      .send({ userId: bob.userId })
      .expect(201);
    expect(shared.body.permission.user.username).toBe('bob');
    expect((await download(bob, id)).status).toBe(200);
    // Le bénéficiaire ne peut pas repartager ni voir les partages.
    expect((await http().get(`/api/v1/files/${id}/permissions`).set(bearer(bob.accessToken))).status).toBe(
      404,
    );
    await http()
      .delete(`/api/v1/files/${id}/permissions/${shared.body.permission.id}`)
      .set(bearer(alice.accessToken))
      .expect(204);
    expect((await download(bob, id)).status).toBe(404);
  });

  it('partage avec un groupe : membres actifs uniquement', async () => {
    const [alice, bob, carol] = await Promise.all(
      ['alice', 'bob', 'carol'].map((n) => registerAndLogin(t, n)),
    );
    if (!alice || !bob || !carol) throw new Error('setup');
    const g = await http()
      .post('/api/v1/conversations')
      .set(bearer(alice.accessToken))
      .send({ type: 'GROUP', title: 'Projet', memberIds: [bob.userId] });
    const groupId = g.body.conversation.id;
    const { id } = await upload(alice, 'specs.pdf', 'application/pdf', PDF);
    await http()
      .post(`/api/v1/files/${id}/share`)
      .set(bearer(alice.accessToken))
      .send({ conversationId: groupId })
      .expect(201);
    expect((await download(bob, id)).status).toBe(200);
    expect((await download(carol, id)).status).toBe(404);
    await http()
      .delete(`/api/v1/conversations/${groupId}/members/${bob.userId}`)
      .set(bearer(alice.accessToken))
      .expect(204);
    expect((await download(bob, id)).status).toBe(404);
  });

  it('impossible de partager avec une conversation dont on n’est pas membre', async () => {
    const [alice, bob, carol] = await Promise.all(
      ['alice', 'bob', 'carol'].map((n) => registerAndLogin(t, n)),
    );
    if (!alice || !bob || !carol) throw new Error('setup');
    const conv = await direct(bob, carol);
    const { id } = await upload(alice, 'a.pdf', 'application/pdf', PDF);
    expect(
      (
        await http()
          .post(`/api/v1/files/${id}/share`)
          .set(bearer(alice.accessToken))
          .send({ conversationId: conv })
      ).status,
    ).toBe(404);
  });
});

describe('Liens temporaires', () => {
  let alice: LoggedIn;
  let fileId: string;
  beforeEach(async () => {
    alice = await registerAndLogin(t, 'alice');
    fileId = (await upload(alice, 'public.pdf', 'application/pdf', PDF)).id;
  });
  const link = (body: object) =>
    http().post(`/api/v1/files/${fileId}/links`).set(bearer(alice.accessToken)).send(body);
  const open = (url: string) => http().get(new URL(url).pathname).redirects(0);

  it('lien public : redirection vers le contenu, jeton stocké haché', async () => {
    const res = await link({ expiresInHours: 24 }).expect(201);
    const token = res.body.url.split('/').at(-1);
    const hit = await open(res.body.url).expect(302);
    const obj = await fetch(hit.headers['location'] ?? '');
    expect(sha(Buffer.from(await obj.arrayBuffer()))).toBe(sha(PDF));
    const rows = await t.prisma.fileShare.findMany();
    expect(rows[0]?.tokenHash).not.toBe(token);
    expect(rows[0]?.downloadCount).toBe(1);
  });

  it('quota de téléchargements, révocation, expiration, jeton inconnu', async () => {
    const once = await link({ expiresInHours: 1, maxDownloads: 1 }).expect(201);
    await open(once.body.url).expect(302);
    expect((await open(once.body.url)).status).toBe(410);

    const revoked = await link({ expiresInHours: 1 }).expect(201);
    await http()
      .delete(`/api/v1/files/${fileId}/links/${revoked.body.link.id}`)
      .set(bearer(alice.accessToken))
      .expect(204);
    expect((await open(revoked.body.url)).status).toBe(404);

    const expired = await link({ expiresInHours: 1 }).expect(201);
    await t.prisma.fileShare.update({
      where: { id: expired.body.link.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await open(expired.body.url)).status).toBe(410);

    expect(
      (
        await http()
          .get(`/api/v1/links/${'x'.repeat(43)}`)
          .redirects(0)
      ).status,
    ).toBe(404);
    expect((await link({ expiresInHours: 500 })).status).toBe(400);
  });

  it('supprimer le fichier invalide ses liens', async () => {
    const res = await link({ expiresInHours: 24 }).expect(201);
    await http().delete(`/api/v1/files/${fileId}`).set(bearer(alice.accessToken)).expect(204);
    expect((await open(res.body.url)).status).toBe(404);
  });
});
