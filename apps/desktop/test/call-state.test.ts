import type { Call } from '@bureau/shared';
import { describe, expect, it } from 'vitest';
import {
  callDuration,
  historyLabel,
  isInvited,
  participantForPeer,
  peersToCall,
  stillInCall,
} from '../src/renderer/src/features/calls/call-state';

const user = (id: string) => ({ id, username: id, fullName: id.toUpperCase(), avatarId: null });
const participant = (id: string, status: Call['participants'][number]['status'], peerId: string | null) => ({
  user: user(id),
  status,
  peerId,
  joinedAt: null,
  leftAt: null,
});

const call = (participants: Call['participants'], extra: Partial<Call> = {}): Call => ({
  id: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4d01',
  conversationId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4d02',
  title: 'Équipe',
  type: 'VIDEO',
  status: 'ACTIVE',
  topology: 'MESH',
  initiator: user('alice'),
  participants,
  createdAt: '2026-12-03T10:00:00.000Z',
  startedAt: null,
  endedAt: null,
  ...extra,
});

describe('peersToCall', () => {
  it('le nouvel arrivant appelle tous les présents (sauf lui-même), jamais les invités', () => {
    const c = call([
      participant('alice', 'JOINED', 'bd-a'),
      participant('bob', 'JOINED', 'bd-b'),
      participant('carol', 'INVITED', null),
      participant('dave', 'LEFT', null),
      participant('me', 'JOINED', 'bd-me'),
    ]);
    expect(peersToCall(c, 'me')).toEqual([
      { userId: 'alice', peerId: 'bd-a' },
      { userId: 'bob', peerId: 'bd-b' },
    ]);
  });
});

describe('participantForPeer', () => {
  it('n’accepte que les pairs annoncés par le serveur', () => {
    const c = call([participant('alice', 'JOINED', 'bd-a'), participant('bob', 'LEFT', 'bd-b')]);
    expect(participantForPeer(c, 'bd-a')).toBe('alice');
    expect(participantForPeer(c, 'bd-b')).toBeNull();
    expect(participantForPeer(c, 'bd-pirate')).toBeNull();
  });
});

describe('isInvited', () => {
  it('reconnaît une invitation en attente', () => {
    const c = call([participant('alice', 'JOINED', 'x'), participant('me', 'INVITED', null)]);
    expect(isInvited(c, 'me')).toBe(true);
    expect(isInvited(c, 'alice')).toBe(false);
  });
});

describe('historique', () => {
  it('durée lisible', () => {
    expect(callDuration({ startedAt: '2026-12-03T10:00:00Z', endedAt: '2026-12-03T10:03:05Z' })).toBe(
      '3 min 05 s',
    );
    expect(callDuration({ startedAt: '2026-12-03T10:00:00Z', endedAt: '2026-12-03T10:00:42Z' })).toBe('42 s');
    expect(callDuration({ startedAt: '2026-12-03T10:00:00Z', endedAt: '2026-12-03T11:07:00Z' })).toBe(
      '1 h 07 min',
    );
    expect(callDuration({ startedAt: null, endedAt: '2026-12-03T10:00:00Z' })).toBeNull();
  });

  it('libellé selon le sens et l’issue', () => {
    const base = [participant('alice', 'LEFT', null), participant('me', 'LEFT', null)];
    expect(historyLabel(call(base, { status: 'MISSED' }), 'me')).toBe('Appel manqué');
    expect(historyLabel(call(base, { status: 'MISSED' }), 'alice')).toBe('Sans réponse');
    expect(historyLabel(call(base, { status: 'REJECTED' }), 'me')).toBe('Vous avez refusé');
    expect(
      historyLabel(
        call(base, { status: 'ENDED', startedAt: '2026-12-03T10:00:00Z', endedAt: '2026-12-03T10:01:00Z' }),
        'alice',
      ),
    ).toBe('Appel sortant · 1 min 00 s');
  });
});

describe('stillInCall (après une reconnexion)', () => {
  it('toujours présent dans un appel actif', () => {
    expect(stillInCall(call([participant('me', 'JOINED', 'bd-me')]), 'me')).toBe(true);
  });
  it('retiré par le serveur pendant la coupure, ou appel terminé', () => {
    expect(stillInCall(call([participant('me', 'LEFT', null)]), 'me')).toBe(false);
    expect(stillInCall(call([participant('me', 'JOINED', 'bd-me')], { status: 'ENDED' }), 'me')).toBe(false);
  });
});
