import { z } from 'zod';
import { iceServerSchema, peerConfigSchema } from '../calls/schemas.js';

/**
 * Contrats du module Bureau à distance (phase 4.6). Documentation : docs/REMOTE_DESKTOP.md.
 *
 * Principes : aucune session sans consentement explicite donné SUR l'appareil contrôlé ; permissions
 * limitées à la session et dans le temps ; arrêt immédiat possible des deux côtés.
 */

const uuid = z.uuid();
const userRef = z.object({ id: uuid, username: z.string(), fullName: z.string() });
const deviceRef = z.object({ id: uuid, name: z.string(), platform: z.string() });

export const REMOTE_REQUEST_TTL_SECONDS = 60;
/**
 * Délai de grâce d'une coupure : le serveur clôt la session d'un appareil injoignable au-delà, et
 * l'ordinateur contrôlé, s'il perd lui-même le serveur, cesse d'exécuter les commandes au même terme.
 */
export const REMOTE_DISCONNECT_GRACE_SECONDS = 15;
export const REMOTE_DEFAULT_DURATION_MINUTES = 60;
export const REMOTE_MAX_DURATION_MINUTES = 480;

export const remoteStatusSchema = z.enum(['PENDING', 'ACTIVE', 'REJECTED', 'TERMINATED', 'EXPIRED']);
export type RemoteStatus = z.infer<typeof remoteStatusSchema>;

export const remotePermissionsSchema = z.object({
  allowView: z.boolean(),
  allowMouse: z.boolean(),
  allowKeyboard: z.boolean(),
  expiresAt: z.string(),
});
export type RemotePermissions = z.infer<typeof remotePermissionsSchema>;

export const remoteSessionSchema = z.object({
  id: uuid,
  status: remoteStatusSchema,
  host: z.object({ user: userRef, device: deviceRef }),
  controller: z.object({ user: userRef, device: deviceRef.nullable() }),
  /** Rôle de l'utilisateur qui lit la session. */
  myRole: z.enum(['HOST', 'CONTROLLER']),
  permissions: remotePermissionsSchema.nullable(),
  requestedAt: z.string(),
  requestExpiresAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  endReason: z.string().nullable(),
});
export type RemoteSession = z.infer<typeof remoteSessionSchema>;

/** Appareil pouvant être contrôlé (propriétaire consentant, en ligne, contrôle à distance activé). */
export const remoteDeviceSchema = z.object({
  device: deviceRef,
  owner: userRef,
  mine: z.boolean(),
  online: z.boolean(),
});
export type RemoteDevice = z.infer<typeof remoteDeviceSchema>;

export const requestRemoteSchema = z.object({ deviceId: uuid });

export const acceptRemoteSchema = z.object({
  allowMouse: z.boolean(),
  allowKeyboard: z.boolean(),
  durationMinutes: z
    .number()
    .int()
    .min(5)
    .max(REMOTE_MAX_DURATION_MINUTES)
    .default(REMOTE_DEFAULT_DURATION_MINUTES),
});
export type AcceptRemoteInput = z.input<typeof acceptRemoteSchema>;

/** Connexion WebRTC de l'un des deux appareils (hôte ou contrôleur). */
export const remoteConnectionSchema = z.object({
  session: remoteSessionSchema,
  peer: peerConfigSchema,
  iceServers: z.array(iceServerSchema),
  /** Identifiant de pair de l'autre appareil, quand il est connu. */
  remotePeerId: z.string().nullable(),
});
export type RemoteConnection = z.infer<typeof remoteConnectionSchema>;

// ─────────────────────── Événements serveur → clients ───────────────────────

/** À l'appareil hôte : demande de contrôle à soumettre au propriétaire. */
export const remoteRequestEventSchema = z.object({ session: remoteSessionSchema });
/** Au contrôleur : le propriétaire a accepté. */
export const remoteAcceptedEventSchema = z.object({ session: remoteSessionSchema });
export const remoteRejectedEventSchema = z.object({ sessionId: uuid });
export const remoteTerminatedEventSchema = z.object({
  sessionId: uuid,
  reason: z.enum([
    'host_stopped',
    'controller_stopped',
    'expired',
    'request_expired',
    'device_offline',
    'revoked',
    'trust_revoked',
  ]),
});
/** À l'hôte : le contrôleur est prêt (identifiant de pair à appeler). */
export const remoteControllerReadyEventSchema = z.object({ sessionId: uuid, peerId: z.string() });

/**
 * Personne de confiance : autorisée à DEMANDER le contrôle des ordinateurs de l'utilisateur (chaque
 * demande reste soumise à son accord). Partager une conversation ne suffit pas.
 */
export const trustedPersonSchema = z.object({
  id: uuid,
  username: z.string(),
  fullName: z.string(),
  avatarId: uuid.nullable(),
  addedAt: z.string(),
});
export type TrustedPerson = z.infer<typeof trustedPersonSchema>;
export const MAX_TRUSTED_PEOPLE = 50;
