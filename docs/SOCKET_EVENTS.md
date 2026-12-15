# Socket.IO — événements temps réel

Statut : **phase 4.5** — connexion authentifiée, révocation, présence, chat, appels.
Les événements métier suivants (chat, appels, bureau distant) sont déclarés dans
`packages/shared/src/socket/events.ts` et seront implémentés avec leurs modules ; ce document ne décrit que
ce qui fonctionne.

## Connexion

Même hôte que l'API (`/socket.io`), transport WebSocket.

```ts
io(REALTIME_URL, { auth: { token: accessToken }, transports: ['websocket'] });
```

| Situation                                                                                                                 | Résultat                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Jeton absent, invalide, expiré, session révoquée ou compte désactivé                                                      | `connect_error` avec `message === 'UNAUTHENTICATED'`                                                       |
| Jeton valide                                                                                                              | connexion ; le socket rejoint `user:<userId>` et `session:<sessionId>`, puis reçoit `session:ready`        |
| Expiration de l'access token                                                                                              | le serveur déconnecte le socket (`io server disconnect`) ; le client se reconnecte avec un jeton renouvelé |
| Logout, logout-all, révocation de session ou d'appareil, réutilisation de refresh token, réinitialisation du mot de passe | déconnexion **immédiate** des sockets concernés                                                            |

Limites : messages ≤ 64 Kio, CORS restreint à `CORS_ORIGINS`.

Côté Desktop, la connexion est tenue par le **processus principal** (le renderer ne détient aucun jeton) ;
les événements ci-dessous sont validés puis relayés à l'interface.

## Événements serveur → client

| Événement        | Destinataires                                         | Contenu                                                           |
| ---------------- | ----------------------------------------------------- | ----------------------------------------------------------------- |
| `session:ready`  | le socket qui vient de se connecter                   | `{ sessionId }` — présence enregistrée                            |
| `user:online`    | utilisateurs partageant une conversation active       | `{ userId, status }` (`AVAILABLE`/`BUSY`/`AWAY`)                  |
| `user:offline`   | idem                                                  | `{ userId, lastSeenAt }`                                          |
| `device:online`  | toutes les sessions du **propriétaire** de l'appareil | `{ deviceId }`                                                    |
| `device:offline` | idem                                                  | `{ deviceId, lastSeenAt }`                                        |
| `device:changed` | idem                                                  | `{ deviceId }` — renommé, modifié ou révoqué : recharger la liste |

Règles de présence :

- Un utilisateur est en ligne tant qu'au moins un de ses sockets est connecté ; un second appareil ne
  rediffuse pas `user:online`.
- `INVISIBLE` : l'utilisateur apparaît hors ligne. Passer en invisible diffuse `user:offline` ; revenir
  diffuse `user:online` avec le nouveau statut. Un changement entre statuts visibles rediffuse `user:online`.
- `devices.last_seen_at` est mis à jour à la connexion et à la déconnexion de chaque appareil.
- Registre de présence **en mémoire** (une instance d'API) ; à déporter vers Redis pour un déploiement
  multi-instance.

## Chat — serveur → clients

Diffusés aux **membres actifs** de la conversation (toutes leurs sessions, y compris l'expéditeur sur ses
autres appareils).

| Événement                      | Contenu                          | Déclencheur                                                                    |
| ------------------------------ | -------------------------------- | ------------------------------------------------------------------------------ |
| `message:new`                  | `{ message }`                    | message persisté (jamais rediffusé lors d'un renvoi idempotent)                |
| `message:update`               | `{ message }`                    | modification ou réaction ; `reactions[].mine` calculé pour chaque destinataire |
| `message:delete`               | `{ conversationId, messageId }`  | suppression                                                                    |
| `message:read`                 | `{ conversationId, userId, at }` | pointeur de lecture avancé                                                     |
| `message:delivered`            | `{ conversationId, userId, at }` | pointeur de réception avancé                                                   |
| `typing:start` / `typing:stop` | `{ conversationId, userId }`     | aux **autres** membres seulement                                               |
| `conversation:join`            | `{ conversationId }`             | création, ou ajout au groupe                                                   |
| `conversation:leave`           | `{ conversationId }`             | retrait, départ ou suppression du groupe                                       |
| `conversation:updated`         | `{ conversationId }`             | titre, membres ou rôles modifiés : recharger                                   |

## Chat — client → serveur

Chaque événement renvoie un accusé `SocketAck` ; il est validé (zod) et l'appartenance à la conversation est
revérifiée (`NOT_FOUND` sinon). Limite : **30 événements par seconde et par socket** (`RATE_LIMITED`).

| Événement                      | Contenu                         | Effet                           |
| ------------------------------ | ------------------------------- | ------------------------------- |
| `typing:start` / `typing:stop` | `{ conversationId }`            | relayé aux autres membres       |
| `message:delivered`            | `{ conversationId, messageId }` | avance le pointeur de réception |

L'envoi de messages passe par l'API REST (persistance avant diffusion, idempotence par `clientMessageId`).
Côté Desktop, le processus principal accuse automatiquement réception de tout message d'un autre utilisateur
arrivé sur l'appareil, et émet l'indicateur de saisie (au plus toutes les 3 s, arrêt après 4 s d'inactivité).

## Appels — serveur → clients

| Événement                 | Destinataires                              | Contenu                                                            |
| ------------------------- | ------------------------------------------ | ------------------------------------------------------------------ |
| `call:incoming`           | invités (toutes leurs sessions)            | `{ call }`                                                         |
| `call:accepted`           | membres de la conversation et participants | `{ call }` (état à jour : quelqu'un a rejoint ou quitté)           |
| `call:rejected`           | idem                                       | `{ call }`                                                         |
| `call:ended`              | idem                                       | `{ callId, reason: 'ended' \| 'missed' \| 'rejected' \| 'empty' }` |
| `call:participant-joined` | participants ayant rejoint                 | `{ callId, userId, peerId }`                                       |
| `call:participant-left`   | participants ayant rejoint                 | `{ callId, userId, peerId: null }`                                 |
| `call:media-state`        | participants ayant rejoint                 | `{ callId, userId, media: { audio, video, screen } }`              |

Les identifiants de pair ne sont transmis qu'aux participants ayant rejoint.

## Appels — client → serveur

| Événement          | Contenu             | Effet                                                           |
| ------------------ | ------------------- | --------------------------------------------------------------- |
| `call:media-state` | `{ callId, media }` | relayé aux autres participants ; 10 événements/s/socket au plus |

## Bureau distant — serveur → clients

Voir aussi [REMOTE_DESKTOP.md](REMOTE_DESKTOP.md). Ces événements visent un **appareil** précis (salle
`device:{deviceId}`, rejointe à la connexion), jamais toutes les sessions d'un utilisateur.

| Événement                 | Destinataire                 | Contenu                                                                                                                             |
| ------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `remote:request`          | appareil hôte                | `{ session }` — déclenche la boîte de dialogue native de consentement                                                               |
| `remote:accepted`         | appareil contrôleur          | `{ session }` (permissions accordées)                                                                                               |
| `remote:rejected`         | appareil contrôleur          | `{ sessionId }`                                                                                                                     |
| `remote:controller-ready` | appareil hôte                | `{ sessionId, peerId }` — seul pair dont l'hôte accepte la connexion                                                                |
| `remote:terminated`       | appareils hôte et contrôleur | `{ sessionId, reason }`, `reason` ∈ `host_stopped`, `controller_stopped`, `expired`, `request_expired`, `device_offline`, `revoked` |

Aucun événement client → serveur : les actions passent par l'API REST ; les commandes de contrôle passent
par le DataChannel WebRTC, jamais par Socket.IO.

## Règles d'autorisation

- Les rooms servent uniquement à **diffuser**. Être dans une room ne prouve jamais un droit : chaque
  événement entrant revalide le schéma (zod) et les droits côté serveur.
- Accusés de réception : `SocketAck<T> = { ok: true, data } | { ok: false, error: { code, message } }`.
