import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RetentionService } from '../src/modules/maintenance/retention.service';
import { bearer, createTestApp, registerAndLogin, resetDatabase, type TestApp } from './support';

let t: TestApp;
let retention: RetentionService;
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);

beforeAll(async () => {
  t = await createTestApp();
  retention = t.app.get(RetentionService);
});
afterAll(async () => t.close());
beforeEach(async () => resetDatabase(t.prisma));

/** Alice : une session active, une session fermée, un e-mail de vérification, des journaux. */
async function fixtures() {
  const alice = await registerAndLogin(t, 'alice');
  const old = await registerAndLogin(t, 'alice', { register: false });
  await request(t.app.getHttpServer()).post('/api/v1/auth/logout').set(bearer(old.accessToken)).expect(204);

  const conv = await t.prisma.conversation.create({
    data: {
      type: 'GROUP',
      title: 'r',
      createdById: alice.userId,
      members: { create: { userId: alice.userId } },
    },
  });
  const file = (displayName: string) =>
    t.prisma.file.create({
      data: {
        ownerId: alice.userId,
        bucket: 'b',
        objectKey: `k/${randomUUID()}`,
        originalName: displayName,
        displayName,
        mimeType: 'text/plain',
        sizeBytes: 1n,
        status: 'DELETED',
        deletedAt: new Date(),
      },
    });
  const orphan = await file('orpheline.txt');
  const attached = await file('jointe.txt');
  await t.prisma.message.create({
    data: {
      conversationId: conv.id,
      senderId: alice.userId,
      clientMessageId: randomUUID(),
      body: 'pièce jointe',
      attachments: { create: { fileId: attached.id } },
    },
  });
  const call = await t.prisma.call.create({
    data: { initiatorId: alice.userId, type: 'AUDIO', events: { create: { type: 'started' } } },
  });
  return { alice, old, orphan, attached, call };
}

describe('Purges de rétention', () => {
  it('ne supprime rien de récent', async () => {
    await fixtures();
    const report = await retention.run(inDays(1));
    expect(report).not.toBeNull();
    expect(Object.values(report ?? {}).every((n) => n === 0)).toBe(true);
  });

  it('applique chaque durée de conservation, sans toucher aux données encore utiles', async () => {
    const { alice, orphan, attached, call } = await fixtures();
    const auditBefore = await t.prisma.auditLog.count();
    expect(auditBefore).toBeGreaterThan(0);

    // J+31 : métadonnées du fichier supprimé non joint ; jetons de vérification et de rafraîchissement
    // consommés depuis plus de 7 jours ; sessions et journaux encore conservés.
    const d31 = await retention.run(inDays(31));
    expect(d31?.deletedFilesDays).toBe(1);
    expect(await t.prisma.file.findUnique({ where: { id: orphan.id } })).toBeNull();
    expect(await t.prisma.file.findUnique({ where: { id: attached.id } })).not.toBeNull();
    expect(d31?.verificationTokensDays).toBeGreaterThan(0);
    expect(d31?.auditLogsDays).toBe(0);
    expect(await t.prisma.callEvent.count({ where: { callId: call.id } })).toBe(1);

    // J+200 : journaux d'appel (180 j) ; la session fermée (90 j) ; journaux d'audit encore là (1 an).
    const d200 = await retention.run(inDays(200));
    expect(d200?.callEventsDays).toBe(1);
    expect(d200?.sessionsDays).toBeGreaterThan(0);
    expect(d200?.auditLogsDays).toBe(0);

    // J+400 : journaux d'audit purgés ; le compte, lui, n'est jamais supprimé par la rétention.
    const d400 = await retention.run(inDays(400));
    expect(d400?.auditLogsDays).toBe(auditBefore);
    expect(await t.prisma.user.findUnique({ where: { id: alice.userId } })).not.toBeNull();
  });

  it('une seule instance purge à la fois (verrou consultatif)', async () => {
    await fixtures();
    let concurrent: Awaited<ReturnType<RetentionService['run']>> | undefined;
    await t.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${0x6275_7265})`;
      concurrent = await retention.run(inDays(400));
    });
    expect(concurrent).toBeNull();
    expect(await retention.run(inDays(1))).not.toBeNull();
  });
});
