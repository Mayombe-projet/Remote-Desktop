import { describe, expect, it } from 'vitest';
import { issuePeerId, verifyPeerId } from '../src/node/peer-id.js';

const secret = 's'.repeat(40);
const PEERJS_ID_RULE = /^[A-Za-z0-9]+(?:[ _-][A-Za-z0-9]+)*$/;

describe('peer-id', () => {
  it('émet un ID compatible PeerJS et vérifiable', () => {
    const id = issuePeerId(secret, 60);
    expect(id).toMatch(PEERJS_ID_RULE);
    expect(verifyPeerId(secret, id).valid).toBe(true);
  });

  it('rejette un ID expiré', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const id = issuePeerId(secret, 60, now);
    expect(verifyPeerId(secret, id, new Date('2026-01-01T00:01:01Z'))).toEqual({
      valid: false,
      reason: 'expired',
    });
  });

  it('rejette une signature falsifiée ou un autre secret', () => {
    const id = issuePeerId(secret, 60);
    const tampered = id.slice(0, -1) + (id.endsWith('0') ? '1' : '0');
    expect(verifyPeerId(secret, tampered)).toEqual({ valid: false, reason: 'bad_signature' });
    expect(verifyPeerId('x'.repeat(40), id)).toEqual({ valid: false, reason: 'bad_signature' });
  });

  it('rejette un ID libre choisi par le client', () => {
    expect(verifyPeerId(secret, 'alice')).toEqual({ valid: false, reason: 'malformed' });
  });

  it('refuse un secret trop court', () => {
    expect(() => issuePeerId('court', 60)).toThrow();
  });
});
