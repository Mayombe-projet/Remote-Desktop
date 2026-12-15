import { describe, expect, it } from 'vitest';
import { CONTROL_MESSAGE_MAX_LENGTH, parseControlMessage } from '../src/remote/control-events.js';
import { deliveryStatus, sendMessageSchema } from '../src/chat/schemas.js';
import { isIpcChannel } from '../src/ipc/channels.js';

describe('parseControlMessage', () => {
  it('accepte un déplacement de souris normalisé', () => {
    const r = parseControlMessage(JSON.stringify({ type: 'mouse.move', seq: 1, x: 0.5, y: 0.25 }));
    expect(r).toEqual({ ok: true, event: { type: 'mouse.move', seq: 1, x: 0.5, y: 0.25 } });
  });

  it.each([
    ['coordonnée hors écran', { type: 'mouse.move', seq: 1, x: 1.5, y: 0 }],
    ['coordonnée nulle (NaN sérialisé)', { type: 'mouse.move', seq: 1, x: null, y: 0 }],
    ['type inconnu', { type: 'shell.exec', seq: 1, cmd: 'rm -rf /' }],
    ['touche non listée', { type: 'key.down', seq: 1, key: 'PrintScreenAndFormat' }],
    ['seq négatif', { type: 'mouse.down', seq: -1, button: 'left' }],
    ['défilement excessif', { type: 'mouse.scroll', seq: 1, dx: 0, dy: 10_000 }],
  ])('rejette : %s', (_label, payload) => {
    expect(parseControlMessage(JSON.stringify(payload))).toEqual({ ok: false, reason: 'invalid_schema' });
  });

  it('rejette le JSON invalide', () => {
    expect(parseControlMessage('{oops')).toEqual({ ok: false, reason: 'invalid_json' });
  });

  it('rejette un message trop volumineux avant de le parser', () => {
    expect(parseControlMessage('x'.repeat(CONTROL_MESSAGE_MAX_LENGTH + 1))).toEqual({
      ok: false,
      reason: 'too_large',
    });
  });

  it('accepte les touches spéciales et imprimables', () => {
    for (const key of ['Enter', 'a', 'É', '7', '@']) {
      expect(parseControlMessage(JSON.stringify({ type: 'key.down', seq: 2, key })).ok).toBe(true);
    }
  });
});

const id = '7f1c2a7e-3a1b-4c55-9d1e-2b6f0f0a9c11';

describe('sendMessageSchema', () => {
  it('normalise le corps et applique les valeurs par défaut', () => {
    const r = sendMessageSchema.parse({ clientMessageId: id, body: '  salut  ' });
    expect(r.body).toBe('salut');
    expect(r.attachmentFileIds).toEqual([]);
  });

  it('exige un identifiant client ; un texte vide est accepté par le schéma (pièce jointe seule)', () => {
    // La règle « texte ou pièce jointe » est appliquée par le serveur (testée dans chat.int.test.ts).
    expect(sendMessageSchema.parse({ clientMessageId: id, body: '   ' }).body).toBe('');
    expect(sendMessageSchema.safeParse({ body: 'x' }).success).toBe(false);
  });
});

describe('isIpcChannel', () => {
  it('ne reconnaît que les canaux déclarés', () => {
    expect(isIpcChannel('app:get-info')).toBe(true);
    expect(isIpcChannel('constructor')).toBe(false);
    expect(isIpcChannel('fs:read')).toBe(false);
  });
});

describe('deliveryStatus', () => {
  const at = (iso: string | null) => iso;
  const member = (userId: string, lastDeliveredAt: string | null, lastReadAt: string | null) => ({
    user: { id: userId, username: userId, fullName: userId },
    role: 'MEMBER' as const,
    joinedAt: '2026-01-01T00:00:00.000Z',
    lastDeliveredAt: at(lastDeliveredAt),
    lastReadAt: at(lastReadAt),
  });
  const me = '00000000-0000-7000-8000-000000000001';
  const msg = { createdAt: '2026-01-01T10:00:00.000Z', sender: { id: me, username: 'me', fullName: 'Moi' } };

  it('envoyé tant qu’un destinataire ne l’a pas reçu', () => {
    expect(deliveryStatus(msg, [member(me, null, null), member('b', '2026-01-01T09:00:00.000Z', null)])).toBe(
      'sent',
    );
  });
  it('reçu quand tous les destinataires l’ont reçu', () => {
    const members = [
      member('b', '2026-01-01T10:00:00.000Z', null),
      member('c', null, '2026-01-01T11:00:00.000Z'),
    ];
    expect(deliveryStatus(msg, members)).toBe('delivered');
  });
  it('lu quand tous les destinataires l’ont lu', () => {
    const members = [
      member('b', null, '2026-01-01T10:00:00.000Z'),
      member('c', null, '2026-01-02T00:00:00.000Z'),
    ];
    expect(deliveryStatus(msg, members)).toBe('read');
  });
  it('envoyé dans une conversation sans autre membre', () => {
    expect(deliveryStatus(msg, [member(me, null, null)])).toBe('sent');
  });
});
