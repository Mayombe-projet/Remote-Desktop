import { z } from 'zod';
import { appSettingsPatchSchema, appSettingsSchema } from '../settings/schemas.js';
import {
  emailSchema,
  passwordSchema,
  publicUserSchema,
  registerSchema,
  sessionSummarySchema,
} from '../auth/schemas.js';
import {
  mfaChallengeSchema,
  mfaEnableResultSchema,
  mfaMethodSchema,
  mfaStatusSchema,
  totpSetupSchema,
} from '../auth/mfa.js';
import {
  addMembersSchema,
  conversationDetailSchema,
  conversationEventSchema,
  conversationSummarySchema,
  createConversationSchema,
  editMessageSchema,
  messageDeleteEventSchema,
  messageNewEventSchema,
  messagePageSchema,
  messageSchema,
  messageUpdateEventSchema,
  reactionSchema,
  receiptEventSchema,
  sendMessageSchema,
  setRoleSchema,
  typingEventSchema,
  updateConversationSchema,
} from '../chat/schemas.js';
import {
  callEndedEventSchema,
  callEventSchema,
  callMediaEventSchema,
  callParticipantEventSchema,
  callSchema,
  callSessionSchema,
  mediaStateSchema,
  startCallSchema,
} from '../calls/schemas.js';
import {
  remoteAcceptedEventSchema,
  remoteConnectionSchema,
  remoteControllerReadyEventSchema,
  remoteDeviceSchema,
  remoteRejectedEventSchema,
  remoteRequestEventSchema,
  remoteSessionSchema,
  trustedPersonSchema,
  remoteTerminatedEventSchema,
} from '../remote/schemas.js';
import {
  filePermissionSchema,
  fileSchema,
  fileSharedEventSchema,
  fileTransferEventSchema,
  renameFileSchema,
} from '../files/schemas.js';
import {
  deviceChangedEventSchema,
  userEmailVerifiedEventSchema,
  deviceOfflineEventSchema,
  deviceOnlineEventSchema,
  deviceSummarySchema,
  deviceUpdateSchema,
  myProfileSchema,
  updateProfileSchema,
  userOfflineEventSchema,
  userSearchSchema,
  avatarUploadSchema,
  userSummarySchema,
  userOnlineEventSchema,
} from '../users/schemas.js';

/** Résultat d'une opération exposée au renderer : jamais d'exception brute à travers l'IPC. */
const ipcError = z.object({
  code: z.string(),
  message: z.string(),
  details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});
export type IpcError = z.infer<typeof ipcError>;

function result<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), data }),
    z.object({ ok: z.literal(false), error: ipcError }),
  ]);
}

/**
 * Session exposée au renderer : l'utilisateur uniquement. Les jetons (access et refresh) restent dans
 * le processus principal, qui effectue tous les appels réseau authentifiés.
 */
export const rendererSessionSchema = z.object({ user: publicUserSchema });
export type RendererSession = z.infer<typeof rendererSessionSchema>;

/** Second facteur attendu. L'identifiant du défi reste dans le processus principal. */
export const rendererMfaChallengeSchema = mfaChallengeSchema.omit({ challengeId: true });
export type RendererMfaChallenge = z.infer<typeof rendererMfaChallengeSchema>;
export const rendererLoginSchema = z.union([
  rendererSessionSchema,
  z.object({ mfa: rendererMfaChallengeSchema }),
]);

export const VOICE_NOTE_MAX_BYTES = 10 * 1024 * 1024;
/** Durée maximale d'une note vocale. */
export const VOICE_NOTE_MAX_SECONDS = 5 * 60;

/** Nom de fichier d'enregistrement : jamais de chemin (pas de « / », « \\ » ni « .. »). */
const recordingName = z
  .string()
  .min(6)
  .max(200)
  .regex(/^[^\\/:*?"<>|]+\.webm$/)
  .refine((n) => !n.includes('..'));

const passwordOnly = z.object({ password: z.string().min(1).max(128) });

export const appSectionSchema = z.enum([
  'dashboard',
  'conversations',
  'calls',
  'recordings',
  'files',
  'devices',
  'remote',
  'profile',
  'settings',
]);
export type AppSection = z.infer<typeof appSectionSchema>;
const codeOnly = z.object({ code: z.string().min(1).max(32) });

const uuid = z.uuid();

/**
 * État de la mise à jour automatique du Desktop (application installée uniquement).
 * `disabled` : application non empaquetée, ou aucune adresse de mise à jour configurée.
 */
export const updateStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('disabled') }),
  z.object({ status: z.literal('idle') }),
  z.object({ status: z.literal('checking') }),
  z.object({ status: z.literal('up-to-date'), checkedAt: z.string() }),
  z.object({ status: z.literal('downloading'), version: z.string(), percent: z.number().min(0).max(100) }),
  /** Téléchargée et vérifiée (empreinte SHA-512, et signature si l'application est signée). */
  z.object({ status: z.literal('ready'), version: z.string() }),
  z.object({ status: z.literal('error'), message: z.string() }),
]);
export type UpdateState = z.infer<typeof updateStateSchema>;

/**
 * Contrat IPC Electron (renderer -> main). Le preload n'expose que ces canaux ;
 * le main valide chaque requête et chaque réponse avec ces schémas.
 */
export const ipcContract = {
  'app:get-info': {
    request: z.undefined(),
    response: z.object({
      version: z.string(),
      platform: z.string(),
      electron: z.string(),
    }),
  },
  'app:update-state': { request: z.undefined(), response: updateStateSchema },
  'app:update-check': { request: z.undefined(), response: updateStateSchema },
  /** Redémarre pour installer une mise à jour prête ; refusé dans tout autre état. */
  'app:update-install': { request: z.undefined(), response: z.object({ restarting: z.boolean() }) },
  /** Ce que l'utilisateur regarde : évite de notifier une conversation déjà ouverte à l'écran. */
  'app:set-context': {
    request: z.object({ section: appSectionSchema, conversationId: uuid.nullable() }),
    response: z.null(),
  },
  /** Pastille des messages non lus sur l'icône de l'application (image PNG dessinée par l'interface). */
  'app:set-badge': {
    request: z.object({
      count: z.number().int().min(0).max(100_000),
      overlay: z
        .string()
        .max(40_000)
        .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
        .nullable(),
      /** Échelle de l'écran pour laquelle la pastille est dessinée (1 = 16 px, 1,5 = 24 px…). */
      scale: z.number().min(1).max(4).default(1),
    }),
    response: z.null(),
  },
  'settings:get': { request: z.undefined(), response: appSettingsSchema },
  'settings:update': { request: appSettingsPatchSchema, response: appSettingsSchema },
  'settings:reset': { request: z.undefined(), response: appSettingsSchema },
  'notifications:mute': {
    request: z.object({ conversationId: uuid, muted: z.boolean() }),
    response: appSettingsSchema,
  },
  'notifications:test': { request: z.undefined(), response: z.null() },
  'theme:set': {
    request: z.object({ mode: z.enum(['light', 'dark', 'system']) }),
    response: z.object({ shouldUseDarkColors: z.boolean() }),
  },
  // ── Authentification ──
  'auth:register': {
    request: registerSchema,
    response: result(z.object({ user: publicUserSchema })),
  },
  'auth:login': {
    request: z.object({ identifier: z.string().min(1).max(254), password: z.string().min(1).max(128) }),
    response: result(rendererLoginSchema),
  },
  /** Seconde étape de la connexion en cours (défi conservé par le processus principal). */
  'auth:mfa-verify': {
    request: z.object({ method: mfaMethodSchema, code: z.string().min(1).max(32) }),
    response: result(rendererSessionSchema),
  },
  'auth:mfa-send-email': { request: z.undefined(), response: result(z.null()) },
  // ── Double authentification (réglages) ──
  'mfa:status': { request: z.undefined(), response: result(mfaStatusSchema) },
  'mfa:totp-setup': { request: passwordOnly, response: result(totpSetupSchema) },
  'mfa:totp-enable': { request: codeOnly, response: result(mfaEnableResultSchema) },
  'mfa:totp-disable': { request: passwordOnly, response: result(mfaStatusSchema) },
  'mfa:email-setup': { request: passwordOnly, response: result(z.null()) },
  'mfa:email-enable': { request: codeOnly, response: result(mfaEnableResultSchema) },
  'mfa:email-disable': { request: passwordOnly, response: result(mfaStatusSchema) },
  'mfa:recovery-codes': { request: passwordOnly, response: result(z.array(z.string())) },
  /** Restaure la session au démarrage à partir du refresh token chiffré (null si aucune). */
  'auth:restore': {
    request: z.undefined(),
    response: result(rendererSessionSchema.nullable()),
  },
  'auth:logout': {
    request: z.undefined(),
    response: result(z.null()),
  },
  'auth:forgot-password': {
    request: z.object({ email: emailSchema }),
    response: result(z.object({ message: z.string() })),
  },
  'auth:reset-password': {
    request: z.object({ token: z.string().trim().min(20).max(200), password: passwordSchema }),
    response: result(z.null()),
  },
  'auth:change-password': {
    request: z.object({ currentPassword: z.string().min(1).max(256), newPassword: passwordSchema }),
    response: result(z.null()),
  },
  'auth:resend-verification': {
    request: z.undefined(),
    response: result(z.null()),
  },
  // ── Profil ──
  'users:get-me': {
    request: z.undefined(),
    response: result(myProfileSchema),
  },
  'users:update-me': {
    request: updateProfileSchema,
    response: result(myProfileSchema),
  },
  /** Accueil : mes contacts (conversations, groupes, listes de confiance) connectés. */
  'users:online-contacts': {
    request: z.undefined(),
    response: result(z.array(userSummarySchema)),
  },
  'users:search': {
    request: userSearchSchema,
    response: result(z.array(userSummarySchema)),
  },
  /** Remplace la photo de profil (image déjà recadrée et compressée par le renderer). */
  'users:set-avatar': {
    request: avatarUploadSchema,
    response: result(myProfileSchema),
  },
  'users:remove-avatar': {
    request: z.undefined(),
    response: result(myProfileSchema),
  },
  /** Photo d'un utilisateur, en data URL ; null s'il n'en a pas. Mise en cache par le main. */
  'users:get-avatar': {
    request: z.object({ userId: z.uuid(), avatarId: z.uuid() }),
    response: result(z.string().nullable()),
  },
  // ── Chat ──
  'conversations:list': {
    request: z.undefined(),
    response: result(z.array(conversationSummarySchema)),
  },
  'conversations:get': {
    request: z.object({ conversationId: uuid }),
    response: result(conversationDetailSchema),
  },
  'conversations:create': {
    request: createConversationSchema,
    response: result(conversationDetailSchema),
  },
  'conversations:update': {
    request: z.object({ conversationId: uuid, changes: updateConversationSchema }),
    response: result(conversationDetailSchema),
  },
  'conversations:delete': {
    request: z.object({ conversationId: uuid }),
    response: result(z.null()),
  },
  'conversations:add-members': {
    request: addMembersSchema.extend({ conversationId: uuid }),
    response: result(conversationDetailSchema),
  },
  /** Retrait d'un membre, ou départ volontaire si `userId` est l'utilisateur courant. */
  'conversations:remove-member': {
    request: z.object({ conversationId: uuid, userId: uuid }),
    response: result(z.null()),
  },
  'conversations:set-role': {
    request: setRoleSchema.extend({ conversationId: uuid, userId: uuid }),
    response: result(conversationDetailSchema),
  },
  'messages:list': {
    request: z.object({
      conversationId: uuid,
      before: uuid.optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    response: result(messagePageSchema),
  },
  'messages:send': {
    request: sendMessageSchema.extend({ conversationId: uuid }),
    response: result(messageSchema),
  },
  'messages:edit': {
    request: editMessageSchema.extend({ messageId: uuid }),
    response: result(messageSchema),
  },
  'messages:delete': {
    request: z.object({ messageId: uuid }),
    response: result(z.null()),
  },
  'messages:react': {
    request: z.object({ messageId: uuid, emoji: reactionSchema, add: z.boolean() }),
    response: result(messageSchema),
  },
  'messages:mark-read': {
    request: z.object({ conversationId: uuid, messageId: uuid }),
    response: result(z.null()),
  },
  /** Indicateur de saisie, transmis par la connexion temps réel du processus principal. */
  'typing:set': {
    request: z.object({ conversationId: uuid, typing: z.boolean() }),
    response: z.object({ sent: z.boolean() }),
  },
  // ── Fichiers ──
  'files:list': {
    request: z.object({ scope: z.enum(['mine', 'shared']) }),
    response: result(z.array(fileSchema)),
  },
  /**
   * Ouvre la boîte de dialogue native, puis dépose le fichier choisi (progression via `file:transfer`).
   * Le renderer ne transmet jamais de chemin : seul le fichier choisi par l'utilisateur peut partir.
   * `data` vaut null si l'utilisateur annule.
   */
  'files:pick-and-upload': {
    request: z.undefined(),
    response: result(fileSchema.nullable()),
  },
  /** Note vocale enregistrée dans l'application : déposée comme un fichier (WebM audio, 10 Mo max). */
  'files:upload-voice': {
    request: z.object({
      data: z.instanceof(Uint8Array).refine((d) => d.byteLength > 0 && d.byteLength <= VOICE_NOTE_MAX_BYTES),
    }),
    response: result(fileSchema),
  },
  /** Octets d'une note vocale (audio/webm, ogg, mpeg, wav ; 10 Mo max), pour la lire dans le fil. */
  'files:audio': {
    request: z.object({ fileId: uuid }),
    response: result(z.object({ mimeType: z.string(), base64: z.string() })),
  },
  'files:cancel-transfer': {
    request: z.object({ transferId: uuid }),
    response: z.object({ canceled: z.boolean() }),
  },
  /** Ouvre « Enregistrer sous », puis télécharge. `data` vaut null si l'utilisateur annule. */
  'files:download': {
    request: z.object({ fileId: uuid }),
    response: result(z.object({ transferId: uuid, fileName: z.string() }).nullable()),
  },
  /** Affiche dans l'explorateur un fichier téléchargé pendant cette session (par son identifiant de transfert). */
  'files:reveal': {
    request: z.object({ transferId: uuid }),
    response: z.object({ shown: z.boolean() }),
  },
  /** Aperçu d'une image (types sûrs uniquement, taille bornée), renvoyé en base64. */
  'files:preview': {
    request: z.object({ fileId: uuid }),
    response: result(z.object({ mimeType: z.string(), base64: z.string() })),
  },
  'files:rename': {
    request: renameFileSchema.extend({ fileId: uuid }),
    response: result(fileSchema),
  },
  'files:delete': {
    request: z.object({ fileId: uuid }),
    response: result(z.null()),
  },
  'files:permissions': {
    request: z.object({ fileId: uuid }),
    response: result(z.array(filePermissionSchema)),
  },
  'files:share': {
    request: z.object({ fileId: uuid, userId: uuid.optional(), conversationId: uuid.optional() }),
    response: result(filePermissionSchema),
  },
  'files:unshare': {
    request: z.object({ fileId: uuid, permissionId: uuid }),
    response: result(z.null()),
  },
  /** Copie de texte dans le presse-papiers (le renderer n'a pas la permission d'écrire). */
  'clipboard:write-text': {
    request: z.object({ text: z.string().min(1).max(2048) }),
    response: z.object({ copied: z.boolean() }),
  },
  // ── Appels ──
  /** `iceTransportPolicy: 'relay'` force le passage par TURN (diagnostic, réseaux restrictifs). */
  'calls:start': {
    request: startCallSchema,
    response: result(callSessionSchema.extend({ iceTransportPolicy: z.enum(['all', 'relay']) })),
  },
  'calls:join': {
    request: z.object({ callId: uuid }),
    response: result(callSessionSchema.extend({ iceTransportPolicy: z.enum(['all', 'relay']) })),
  },
  'calls:reject': { request: z.object({ callId: uuid }), response: result(z.null()) },
  'calls:leave': { request: z.object({ callId: uuid }), response: result(z.null()) },
  'calls:end': { request: z.object({ callId: uuid }), response: result(z.null()) },
  'calls:get': { request: z.object({ callId: uuid }), response: result(callSchema) },
  'calls:history': { request: z.undefined(), response: result(z.array(callSchema)) },
  /** Appels en cours dans mes conversations, que je peux rejoindre. */
  'calls:ongoing': { request: z.undefined(), response: result(z.array(callSchema)) },
  /** Enregistrement local d'un appel : fichier écrit par morceaux par le processus principal. */
  'calls:recording-start': {
    request: z.object({ callId: uuid, title: z.string().max(200) }),
    response: result(z.object({ recordingId: uuid })),
  },
  'calls:recording-chunk': {
    request: z.object({
      recordingId: uuid,
      data: z.instanceof(Uint8Array).refine((d) => d.byteLength <= 16 * 1024 * 1024),
    }),
    response: result(z.null()),
  },
  'calls:recording-stop': {
    request: z.object({ recordingId: uuid }),
    response: result(z.object({ fileName: z.string(), bytes: z.number().int() })),
  },
  /** Enregistrements présents dans le dossier (les plus récents d'abord). */
  'recordings:list': {
    request: z.undefined(),
    response: result(
      z.object({
        folder: z.string(),
        items: z.array(
          z.object({
            name: z.string(),
            bytes: z.number().int(),
            createdAt: z.string(),
            /** Encore en cours d'écriture. */
            recording: z.boolean(),
          }),
        ),
      }),
    ),
  },
  'recordings:reveal': { request: z.object({ name: recordingName }), response: result(z.null()) },
  /** Mise à la corbeille Windows (récupérable). */
  'recordings:trash': { request: z.object({ name: recordingName }), response: result(z.null()) },
  'recordings:open-folder': { request: z.undefined(), response: result(z.null()) },
  /** Montre le dernier enregistrement terminé dans l'explorateur de fichiers. */
  'calls:recording-reveal': { request: z.object({ recordingId: uuid }), response: result(z.null()) },
  'calls:media-state': {
    request: z.object({ callId: uuid, media: mediaStateSchema }),
    response: z.object({ sent: z.boolean() }),
  },
  /** Sources de partage d'écran (écrans et fenêtres) avec miniatures. */
  'screen:list-sources': {
    request: z.undefined(),
    response: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.enum(['screen', 'window']),
        thumbnail: z.string(),
      }),
    ),
  },
  /** Choix de l'utilisateur dans le sélecteur ; valable une fois, 15 secondes. */
  'screen:select-source': {
    request: z.object({ sourceId: z.string().min(1).max(200) }),
    response: z.object({ selected: z.boolean() }),
  },
  // ── Bureau à distance : contrôleur ──
  'remote:devices': { request: z.undefined(), response: result(z.array(remoteDeviceSchema)) },
  'remote:history': { request: z.undefined(), response: result(z.array(remoteSessionSchema)) },
  'remote:request': { request: z.object({ deviceId: uuid }), response: result(remoteSessionSchema) },
  'remote:join': {
    request: z.object({ sessionId: uuid }),
    response: result(remoteConnectionSchema.extend({ iceTransportPolicy: z.enum(['all', 'relay']) })),
  },
  'remote:terminate': { request: z.object({ sessionId: uuid }), response: result(z.null()) },
  /** État courant d'une session (revérification après une reconnexion). */
  'remote:hide': { request: z.object({ sessionId: uuid }), response: result(z.null()) },
  'remote:clear-history': { request: z.undefined(), response: result(z.number().int()) },
  'remote:trusted': { request: z.undefined(), response: result(z.array(trustedPersonSchema)) },
  /** Personnes de confiance pour MES fichiers (seules destinataires possibles d'un partage direct). */
  'files:trusted': { request: z.undefined(), response: result(z.array(trustedPersonSchema)) },
  'files:trust': { request: z.object({ userId: uuid }), response: result(z.array(trustedPersonSchema)) },
  'files:untrust': { request: z.object({ userId: uuid }), response: result(z.array(trustedPersonSchema)) },
  'remote:trust': { request: z.object({ userId: uuid }), response: result(z.array(trustedPersonSchema)) },
  'remote:untrust': { request: z.object({ userId: uuid }), response: result(z.array(trustedPersonSchema)) },
  'remote:get': { request: z.object({ sessionId: uuid }), response: result(remoteSessionSchema) },
  // ── Bureau à distance : ordinateur contrôlé ──
  /**
   * Message reçu du contrôleur sur le DataChannel, transmis au processus principal qui le valide
   * (session, portée, durée, séquence, débit) avant toute exécution.
   */
  'remote:host-input': {
    request: z.object({ sessionId: uuid, message: z.string().max(512) }),
    response: z.object({ accepted: z.boolean(), reason: z.string().optional() }),
  },
  /** Arrêt immédiat demandé depuis la fenêtre principale de l'ordinateur contrôlé. */
  'remote:host-stop': { request: z.undefined(), response: result(z.null()) },
  // ── Appareils et sessions ──
  'devices:list': {
    request: z.undefined(),
    response: result(z.array(deviceSummarySchema)),
  },
  'devices:update': {
    request: z.object({ deviceId: uuid, changes: deviceUpdateSchema }),
    response: result(deviceSummarySchema),
  },
  'devices:revoke': {
    request: z.object({ deviceId: uuid }),
    response: result(z.null()),
  },
  'sessions:list': {
    request: z.undefined(),
    response: result(z.array(sessionSummarySchema)),
  },
  'sessions:revoke': {
    request: z.object({ sessionId: uuid }),
    response: result(z.null()),
  },
  'sessions:revoke-all': {
    request: z.undefined(),
    response: result(z.null()),
  },
  // ── Temps réel ──
  'realtime:get-status': {
    request: z.undefined(),
    response: z.object({ connected: z.boolean() }),
  },
} as const;

export type IpcChannel = keyof typeof ipcContract;
export type IpcRequest<C extends IpcChannel> = z.input<(typeof ipcContract)[C]['request']>;
export type IpcResponse<C extends IpcChannel> = z.output<(typeof ipcContract)[C]['response']>;

export function isIpcChannel(value: unknown): value is IpcChannel {
  return typeof value === 'string' && Object.hasOwn(ipcContract, value);
}

/**
 * Événements poussés par le main vers le renderer (sens unique). Seuls ces types sont relayés,
 * après validation de leur contenu.
 */
export const rendererEventContract = {
  'realtime:status': z.object({ connected: z.boolean() }),
  'app:update': updateStateSchema,
  /** Préférences modifiées (autre fenêtre ou processus principal). */
  'settings:changed': appSettingsSchema,
  /** Clic sur une notification : ouvrir la section (et la conversation) concernée. */
  'app:navigate': z.object({ section: appSectionSchema, conversationId: uuid.nullable() }),
  /** La session a expiré ou a été révoquée (depuis un autre appareil, par exemple). */
  'auth:expired': z.object({ message: z.string() }),
  'user:online': userOnlineEventSchema,
  'user:offline': userOfflineEventSchema,
  'device:online': deviceOnlineEventSchema,
  'device:offline': deviceOfflineEventSchema,
  'device:changed': deviceChangedEventSchema,
  'user:email-verified': userEmailVerifiedEventSchema,
  'message:new': messageNewEventSchema,
  'message:update': messageUpdateEventSchema,
  'message:delete': messageDeleteEventSchema,
  'message:read': receiptEventSchema,
  'message:delivered': receiptEventSchema,
  'typing:start': typingEventSchema,
  'typing:stop': typingEventSchema,
  'conversation:join': conversationEventSchema,
  'conversation:leave': conversationEventSchema,
  'conversation:updated': conversationEventSchema,
  'file:transfer': fileTransferEventSchema,
  'call:incoming': callEventSchema,
  /** Son d'une carte de notification (joué par l'interface, même application en arrière-plan). */
  'app:chime': z.object({ urgent: z.boolean() }),
  /** Bouton de la carte d'appel flottante (hors de la fenêtre) : décrocher ou refuser. */
  'call:popup-action': z.object({ callId: uuid, action: z.enum(['accept', 'accept-audio', 'reject']) }),
  'call:accepted': callEventSchema,
  'call:rejected': callEventSchema,
  'call:ended': callEndedEventSchema,
  'call:participant-joined': callParticipantEventSchema,
  'call:participant-left': callParticipantEventSchema,
  'call:media-state': callMediaEventSchema,
  'remote:request': remoteRequestEventSchema,
  'remote:accepted': remoteAcceptedEventSchema,
  'remote:rejected': remoteRejectedEventSchema,
  'remote:terminated': remoteTerminatedEventSchema,
  'remote:controller-ready': remoteControllerReadyEventSchema,
  'file:shared': fileSharedEventSchema,
  /** Ordinateur contrôlé : le propriétaire a consenti, démarrer la diffusion de l'écran. */
  'remote:host-start': z.object({
    connection: remoteConnectionSchema,
    iceTransportPolicy: z.enum(['all', 'relay']),
  }),
} as const;

export type RendererEventType = keyof typeof rendererEventContract;
export type RendererEvent = {
  [K in RendererEventType]: { type: K; payload: z.output<(typeof rendererEventContract)[K]> };
}[RendererEventType];

export function isRendererEventType(value: unknown): value is RendererEventType {
  return typeof value === 'string' && Object.hasOwn(rendererEventContract, value);
}

/** Valide un événement avant de le relayer ; `null` s'il est inconnu ou mal formé. */
export function parseRendererEvent(type: unknown, payload: unknown): RendererEvent | null {
  if (!isRendererEventType(type)) return null;
  const parsed = rendererEventContract[type].safeParse(payload);
  return parsed.success ? ({ type, payload: parsed.data } as RendererEvent) : null;
}
