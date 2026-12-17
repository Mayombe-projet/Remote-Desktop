import { z } from 'zod';

/**
 * Contrats du module Appels (phase 4.5). Documentation : docs/API.md, docs/WEBRTC.md.
 *
 * Signalisation : l'API et Socket.IO décident QUI participe (invitations, acceptation, fin) ;
 * PeerJS/WebRTC transporte les médias (DTLS-SRTP), en direct ou via le relais TURN.
 */

const uuid = z.uuid();

export const callTypeSchema = z.enum(['AUDIO', 'VIDEO']);
export type CallType = z.infer<typeof callTypeSchema>;

export const callStatusSchema = z.enum(['RINGING', 'ACTIVE', 'ENDED', 'MISSED', 'REJECTED']);
export type CallStatus = z.infer<typeof callStatusSchema>;

export const participantStatusSchema = z.enum(['INVITED', 'JOINED', 'LEFT', 'REJECTED']);

export const startCallSchema = z.object({ conversationId: uuid, type: callTypeSchema });
export type StartCallInput = z.input<typeof startCallSchema>;

/** État des médias d'un participant, diffusé aux autres (micro, caméra, partage d'écran). */
export const mediaStateSchema = z.object({
  audio: z.boolean(),
  video: z.boolean(),
  screen: z.boolean(),
  /** Ce participant enregistre l'appel : tous les autres en sont avertis. */
  recording: z.boolean().default(false),
});
export type MediaState = z.infer<typeof mediaStateSchema>;

export const callParticipantSchema = z.object({
  user: z.object({ id: uuid, username: z.string(), fullName: z.string(), avatarId: uuid.nullable() }),
  status: participantStatusSchema,
  /** Identifiant PeerJS signé (participants ayant rejoint uniquement). */
  peerId: z.string().nullable(),
  joinedAt: z.string().nullable(),
  leftAt: z.string().nullable(),
});
export type CallParticipant = z.infer<typeof callParticipantSchema>;

export const callSchema = z.object({
  id: uuid,
  conversationId: uuid.nullable(),
  /** Titre de la conversation (groupe) ou nom de l'interlocuteur. */
  title: z.string(),
  type: callTypeSchema,
  status: callStatusSchema,
  topology: z.enum(['MESH', 'SFU']),
  initiator: z.object({ id: uuid, username: z.string(), fullName: z.string(), avatarId: uuid.nullable() }),
  participants: z.array(callParticipantSchema),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
});
export type Call = z.infer<typeof callSchema>;

/** Configuration ICE : STUN + TURN avec identifiants éphémères (RFC « TURN REST API »). */
export const iceServerSchema = z.object({
  urls: z.array(z.string()),
  username: z.string().optional(),
  credential: z.string().optional(),
});
export type IceServer = z.infer<typeof iceServerSchema>;

/** Connexion au PeerServer pour CE participant. */
export const peerConfigSchema = z.object({
  peerId: z.string(),
  host: z.string(),
  port: z.number().int(),
  path: z.string(),
  secure: z.boolean(),
  key: z.string(),
});
export type PeerConfig = z.infer<typeof peerConfigSchema>;

/** Réponse au démarrage ou à l'acceptation d'un appel : de quoi établir les médias. */
export const callSessionSchema = z.object({
  call: callSchema,
  peer: peerConfigSchema,
  iceServers: z.array(iceServerSchema),
  /** Nombre maximal de participants simultanés (topologie mesh). */
  maxParticipants: z.number().int(),
});
export type CallSession = z.infer<typeof callSessionSchema>;

// ─────────────────────── Événements serveur → clients ───────────────────────

export const callEventSchema = z.object({ call: callSchema });
export const callEndedEventSchema = z.object({
  callId: uuid,
  reason: z.enum(['ended', 'missed', 'rejected', 'empty']),
});
export const callParticipantEventSchema = z.object({
  callId: uuid,
  userId: uuid,
  /** Renseigné pour `call:participant-joined` : identifiant PeerJS à appeler/accepter. */
  peerId: z.string().nullable(),
});
export const callMediaEventSchema = z.object({ callId: uuid, userId: uuid, media: mediaStateSchema });

/** Client → serveur (Socket.IO) : changement d'état des médias. */
export const mediaStateInputSchema = z.object({ callId: uuid, media: mediaStateSchema });

export const CALL_MESH_MAX_PARTICIPANTS = 6;
