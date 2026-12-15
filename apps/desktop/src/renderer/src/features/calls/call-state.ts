import type { Call, CallStatus } from '@bureau/shared';

/**
 * Logique d'appel sans React ni WebRTC (testée dans apps/desktop/test/call-state.test.ts).
 */

/**
 * Pairs à appeler en arrivant dans un appel : tous les autres participants déjà présents.
 * Règle anti-collision du mesh : c'est toujours le NOUVEL arrivant qui appelle les présents ;
 * les présents se contentent d'accepter.
 */
export function peersToCall(call: Call, myUserId: string): { userId: string; peerId: string }[] {
  return call.participants
    .filter((p) => p.status === 'JOINED' && p.user.id !== myUserId && p.peerId)
    .map((p) => ({ userId: p.user.id, peerId: p.peerId as string }));
}

/**
 * Identifie l'auteur d'une connexion entrante : seuls les participants annoncés par le serveur sont
 * acceptés (un identifiant de pair inconnu est refusé, même signé).
 */
export function participantForPeer(call: Call, peerId: string): string | null {
  const p = call.participants.find((x) => x.status === 'JOINED' && x.peerId === peerId);
  return p ? p.user.id : null;
}

/** Ma participation est-elle encore une invitation en attente ? */
/**
 * Après une reconnexion : l'appel est-il toujours en cours pour moi ? (Le serveur retire un participant
 * injoignable au-delà du délai de grâce ; il ne doit pas continuer seul, hors de tout contrôle.)
 */
export function stillInCall(call: Call, myUserId: string): boolean {
  if (call.status !== 'ACTIVE' && call.status !== 'RINGING') return false;
  return call.participants.some((p) => p.user.id === myUserId && p.status === 'JOINED');
}

export function isInvited(call: Call, myUserId: string): boolean {
  return call.participants.some((p) => p.user.id === myUserId && p.status === 'INVITED');
}

export const STATUS_LABEL: Record<CallStatus, string> = {
  RINGING: 'En cours de sonnerie',
  ACTIVE: 'En cours',
  ENDED: 'Terminé',
  MISSED: 'Manqué',
  REJECTED: 'Refusé',
};

/** Durée lisible d'un appel terminé (ex. « 3 min 05 s »), ou null s'il n'a jamais commencé. */
export function callDuration(call: Pick<Call, 'startedAt' | 'endedAt'>): string | null {
  if (!call.startedAt || !call.endedAt) return null;
  const seconds = Math.max(0, Math.round((Date.parse(call.endedAt) - Date.parse(call.startedAt)) / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) return `${h} h ${pad(m)} min`;
  if (m > 0) return `${m} min ${pad(s)} s`;
  return `${s} s`;
}

/** Libellé de l'historique, du point de vue de l'utilisateur. */
export function historyLabel(call: Call, myUserId: string): string {
  const outgoing = call.initiator.id === myUserId;
  if (call.status === 'MISSED') return outgoing ? 'Sans réponse' : 'Appel manqué';
  if (call.status === 'REJECTED') return outgoing ? 'Refusé' : 'Vous avez refusé';
  const duration = callDuration(call);
  const direction = outgoing ? 'Appel sortant' : 'Appel entrant';
  return duration ? `${direction} · ${duration}` : direction;
}
