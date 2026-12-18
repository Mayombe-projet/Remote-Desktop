/**
 * Catalogue des événements Socket.IO (documentation : docs/SOCKET_EVENTS.md).
 * Règle : être membre d'une room n'est jamais une preuve d'autorisation ; chaque événement
 * entrant est revalidé côté serveur (schéma + droits).
 */
export const SocketEvent = {
  /** Émis par le serveur quand la connexion est entièrement prise en compte (présence enregistrée). */
  SessionReady: 'session:ready',
  // Chat
  MessageNew: 'message:new',
  MessageUpdate: 'message:update',
  MessageDelete: 'message:delete',
  MessageRead: 'message:read',
  /** Client → serveur : messages reçus par l'appareil ; serveur → clients : pointeur de réception mis à jour. */
  MessageDelivered: 'message:delivered',
  TypingStart: 'typing:start',
  TypingStop: 'typing:stop',
  ConversationJoin: 'conversation:join',
  ConversationLeave: 'conversation:leave',
  /** Titre, description, membres ou rôles modifiés : recharger la conversation. */
  ConversationUpdated: 'conversation:updated',
  // Présence
  UserOnline: 'user:online',
  UserOffline: 'user:offline',
  /** Compte : adresse e-mail confirmée (diffusé aux sessions de l'utilisateur concerné). */
  UserEmailVerified: 'user:email-verified',
  // Appareils (diffusés uniquement aux sessions de leur propriétaire)
  DeviceOnline: 'device:online',
  DeviceOffline: 'device:offline',
  /** Un appareil a été renommé, modifié ou révoqué : la liste doit être rechargée. */
  DeviceChanged: 'device:changed',
  // Appels
  CallIncoming: 'call:incoming',
  CallAccepted: 'call:accepted',
  CallRejected: 'call:rejected',
  CallEnded: 'call:ended',
  CallParticipantJoined: 'call:participant-joined',
  CallParticipantLeft: 'call:participant-left',
  /** Micro, caméra ou partage d'écran d'un participant modifié (dans les deux sens). */
  CallMediaState: 'call:media-state',
  // Bureau distant
  RemoteRequest: 'remote:request',
  RemoteAccepted: 'remote:accepted',
  RemoteRejected: 'remote:rejected',
  RemoteTerminated: 'remote:terminated',
  /** À l'appareil hôte : le contrôleur a rejoint la session (identifiant de pair à appeler). */
  RemoteControllerReady: 'remote:controller-ready',
  // Fichiers
  /** Un fichier vient d'être partagé avec moi (directement ou avec un de mes groupes). */
  FileShared: 'file:shared',
} as const;

export type SocketEventName = (typeof SocketEvent)[keyof typeof SocketEvent];

/** Accusé de réception standard renvoyé par le serveur via le callback `ack` de Socket.IO. */
export type SocketAck<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
