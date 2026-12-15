# API REST — `/api/v1`

Statut : **phase 4.5** — authentification, sessions, profils, appareils, conversations, messages, fichiers, appels, santé.
Les schémas de validation sont dans `packages/shared/src/auth/schemas.ts` (partagés avec le Desktop).

## Conventions

- JSON uniquement. Champs inconnus ignorés (jamais persistés).
- Authentification : `Authorization: Bearer <access token>`. **Toutes les routes sont protégées par défaut** ;
  les exceptions sont listées « publique » ci-dessous.
- Erreurs : `{ "error": { "code", "message", "requestId", "details?" } }`.

| Code                | HTTP | Sens                                                |
| ------------------- | ---- | --------------------------------------------------- |
| `VALIDATION_FAILED` | 400  | `details: [{ path, message }]`                      |
| `UNAUTHENTICATED`   | 401  | jeton absent, invalide, expiré ou session révoquée  |
| `FORBIDDEN`         | 403  | authentifié mais non autorisé                       |
| `NOT_FOUND`         | 404  | ressource inexistante **ou inaccessible**           |
| `CONFLICT`          | 409  | unicité violée                                      |
| `RATE_LIMITED`      | 429  | limite de débit ou compte temporairement verrouillé |
| `UNAVAILABLE`       | 503  | dépendance indisponible                             |

Limite globale : 120 requêtes/min/IP. Limites spécifiques indiquées par route.

## Santé (publique)

| Méthode | Route           | Réponse                                                              |
| ------- | --------------- | -------------------------------------------------------------------- |
| GET     | `/health`       | `200 { status: "ok" }`                                               |
| GET     | `/health/ready` | `200 { status, checks: { database: "up", storage: "up" } }` ou `503` |

## Authentification

| Méthode | Route                        | Accès    | Limite | Corps → Réponse                                                                                                           |
| ------- | ---------------------------- | -------- | ------ | ------------------------------------------------------------------------------------------------------------------------- |
| POST    | `/auth/register`             | publique | 5/min  | `{ email, username, fullName, password }` → `201 { user }` ; e-mail de vérification envoyé                                |
| POST    | `/auth/login`                | publique | 10/min | `{ identifier, password, device }` → `200 { accessToken, accessTokenExpiresIn, refreshToken, sessionId, deviceId, user }` |
| POST    | `/auth/refresh`              | publique | 30/min | `{ refreshToken }` → `200 { accessToken, accessTokenExpiresIn, refreshToken, sessionId }`                                 |
| POST    | `/auth/logout`               | auth     | —      | → `204` (session courante révoquée)                                                                                       |
| POST    | `/auth/logout-all`           | auth     | —      | → `200 { revoked }` (tous les appareils)                                                                                  |
| GET     | `/auth/sessions`             | auth     | —      | → `{ sessions: [{ id, current, createdAt, lastUsedAt, expiresAt, ip, device }] }`                                         |
| DELETE  | `/auth/sessions/{sessionId}` | auth     | —      | → `204` ; `404` si la session n'appartient pas à l'utilisateur                                                            |
| POST    | `/auth/forgot-password`      | publique | 3/min  | `{ email }` → `202` (réponse identique que le compte existe ou non)                                                       |
| POST    | `/auth/reset-password`       | publique | 10/min | `{ token, password }` → `204` ; révoque toutes les sessions                                                               |
| POST    | `/auth/verify-email`         | publique | 10/min | `{ token }` → `204`                                                                                                       |
| GET     | `/auth/verify-email?token=`  | publique | 10/min | page HTML (cible du lien envoyé par e-mail)                                                                               |
| POST    | `/auth/verify-email/resend`  | auth     | 3/min  | → `202` ; `409` si déjà vérifiée                                                                                          |

Règles :

- `email` et `username` normalisés en minuscules ; `username` : 3–32 caractères `[a-z0-9._-]`.
- Mot de passe : 12 à 128 caractères.
- `device` : `{ installationId (UUID), name, platform, osVersion, appVersion }` — l'appareil est créé ou mis
  à jour (une ligne par installation et par utilisateur).
- Connexion : même message `Identifiants invalides` pour un compte inconnu ou un mauvais mot de passe ;
  après 5 échecs en 15 minutes, le compte répond `429` pendant la fenêtre, même avec le bon mot de passe.
- Access token : JWT HS256, 15 minutes, porte `sub`, `sid` (session), `did` (appareil). La session est
  revérifiée en base à chaque requête : une révocation est **immédiate**.
- Refresh token : opaque (256 bits), 30 jours glissants, **à usage unique**. Réutiliser un jeton déjà consommé
  révoque toute la session.
- Code de réinitialisation : 30 minutes, usage unique ; un nouveau code invalide le précédent.
- Lien de vérification : 24 heures, usage unique.

## Utilisateurs

| Méthode | Route             | Accès | Corps → Réponse                                                                                                  |
| ------- | ----------------- | ----- | ---------------------------------------------------------------------------------------------------------------- |
| GET     | `/users/me`       | auth  | → `{ user: { id, email, username, fullName, emailVerified, createdAt, statusMessage, presenceStatus, locale } }` |
| PATCH   | `/users/me`       | auth  | `{ fullName?, statusMessage?, presenceStatus?, locale? }` (au moins un champ) → `{ user }`                       |
| GET     | `/users?q=`       | auth  | `q` : 2–64 caractères → `{ users: UserSummary[] }` (20 max, soi-même exclu)                                      |
| GET     | `/users/{userId}` | auth  | → `{ user: UserSummary }` ; `404` si inexistant, désactivé ou supprimé                                           |

`UserSummary = { id, username, fullName, statusMessage, presence }` — **jamais d'adresse e-mail**.

- `presenceStatus` : `AVAILABLE`, `BUSY`, `AWAY`, `INVISIBLE`. Un message de statut vide est effacé (`null`).
- `email` et `username` ne sont pas modifiables par `PATCH /users/me` (champs ignorés).
- Recherche : préfixe du nom d'utilisateur ou fragment du nom complet (insensible à la casse). L'adresse e-mail
  n'est pas un critère (pas de découverte des adresses).
- `presence` : `{ online, status, lastSeenAt }` uniquement si le demandeur partage une conversation active avec
  l'utilisateur (ou s'il s'agit de lui-même), sinon `null`. Un utilisateur `INVISIBLE` apparaît hors ligne,
  sans date de dernière activité.

## Appareils

| Méthode | Route                 | Accès | Corps → Réponse                                                  |
| ------- | --------------------- | ----- | ---------------------------------------------------------------- |
| GET     | `/devices`            | auth  | → `{ devices: DeviceSummary[] }` (appareils non révoqués)        |
| PATCH   | `/devices/{deviceId}` | auth  | `{ name?, remoteControlEnabled? }` → `{ device: DeviceSummary }` |
| DELETE  | `/devices/{deviceId}` | auth  | → `204` ; révoque l'appareil et toutes ses sessions              |

`DeviceSummary = { id, name, platform, osVersion, appVersion, remoteControlEnabled, online, current, lastSeenAt, createdAt }`.

- **Enregistrement** : un appareil est créé (ou réactivé) par `POST /auth/login` à partir de son `installationId`.
  Il n'existe pas de route d'enregistrement séparée : un appareil est toujours rattaché à une session
  authentifiée par mot de passe.
- **Contrôle à distance** : l'activation (`remoteControlEnabled: true`) n'est acceptée que **depuis l'appareil
  concerné** (session courante) et avec une **adresse e-mail vérifiée** ; sinon `403`. La désactivation est
  permise depuis n'importe quel appareil.
- **Dissociation** : sessions révoquées, connexions temps réel coupées immédiatement, contrôle à distance
  désactivé. Se reconnecter depuis cette installation recrée la session (contrôle à distance toujours désactivé).
- `404` identique pour un appareil inexistant, révoqué ou appartenant à un autre utilisateur.
- Chaque modification émet `device:changed` vers les autres sessions du propriétaire.

## Conversations

Toutes les routes exigent d'être **membre actif** : une conversation inexistante, supprimée ou dont on n'est
pas membre renvoie le même `404`.

| Méthode | Route                                         | Rôle minimal          | Corps → Réponse                                                                                                                                               |
| ------- | --------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET     | `/conversations`                              | membre                | → `{ conversations: ConversationSummary[] }` (100 plus récentes)                                                                                              |
| POST    | `/conversations`                              | —                     | `{ type: 'DIRECT', userId }` ou `{ type: 'GROUP', title, description?, memberIds[] }` → `{ conversation }` ; `201` créée, `200` conversation privée existante |
| GET     | `/conversations/{id}`                         | membre                | → `{ conversation: ConversationDetail }` (avec membres et pointeurs d'accusés)                                                                                |
| PATCH   | `/conversations/{id}`                         | admin (groupe)        | `{ title?, description? }` → `{ conversation }`                                                                                                               |
| DELETE  | `/conversations/{id}`                         | propriétaire (groupe) | → `204` (suppression logique)                                                                                                                                 |
| POST    | `/conversations/{id}/members`                 | admin (groupe)        | `{ userIds[] }` → `{ conversation }`                                                                                                                          |
| DELETE  | `/conversations/{id}/members/{userId}`        | admin, ou soi-même    | → `204` ; retrait, ou départ si `userId` = soi                                                                                                                |
| PATCH   | `/conversations/{id}/members/{userId}`        | propriétaire (groupe) | `{ role: 'ADMIN' \| 'MEMBER' }` → `{ conversation }`                                                                                                          |
| GET     | `/conversations/{id}/messages?before=&limit=` | membre                | → `{ messages: Message[], nextBefore }` (ordre chronologique, `limit` 1–100, défaut 30)                                                                       |
| POST    | `/conversations/{id}/messages`                | membre                | `{ clientMessageId, body, replyToId? }` → `{ message }` ; `201` créé, `200` renvoi déjà reçu                                                                  |
| POST    | `/conversations/{id}/read`                    | membre                | `{ messageId }` → `204`                                                                                                                                       |

Règles :

- **Conversation privée** : unique par paire d'utilisateurs (`direct_key`), création idempotente, y compris
  en cas de requêtes concurrentes ; ni ajout ni départ de membres. Impossible avec soi-même.
- **Groupe** : jusqu'à 256 membres. Rôles `OWNER` > `ADMIN` > `MEMBER`. On ne retire qu'un membre de rang
  inférieur ; personne ne retire le propriétaire. Si le propriétaire part, la propriété passe au plus ancien
  administrateur, sinon au plus ancien membre ; le départ du dernier membre supprime le groupe. Un ancien
  membre réintégré repart comme simple membre.
- `ConversationSummary = { id, type, title, description, myRole, peer, memberCount, lastMessage, unreadCount, updatedAt }`
  — `title` d'une conversation privée = nom de l'interlocuteur ; `peer` inclut sa présence (règles de la phase 4.2).
- Les actions de gestion des groupes sont journalisées (`audit_logs`).

## Messages

| Méthode | Route                              | Accès                      | Corps → Réponse                                   |
| ------- | ---------------------------------- | -------------------------- | ------------------------------------------------- |
| PATCH   | `/messages/{id}`                   | auteur                     | `{ body }` → `{ message }` (`editedAt` renseigné) |
| DELETE  | `/messages/{id}`                   | auteur, ou admin du groupe | → `204` (contenu et réactions effacés)            |
| PUT     | `/messages/{id}/reactions/{emoji}` | membre                     | → `{ message }` (idempotent)                      |
| DELETE  | `/messages/{id}/reactions/{emoji}` | membre                     | → `{ message }`                                   |

`Message = { id, conversationId, clientMessageId, sender, body, replyTo, reactions[{ emoji, count, mine }], attachments[{ id, displayName, mimeType, sizeBytes, available }], createdAt, editedAt, deletedAt }`.

- **Envoi idempotent** : `clientMessageId` (UUID généré par le client) est unique par expéditeur. Un renvoi
  après coupure renvoie le message existant (`200`) sans doublon ni nouvelle diffusion ; réutiliser un même
  identifiant dans une autre conversation est refusé (`400`).
- Le message est **persisté avant toute diffusion** temps réel.
- Corps : jusqu'à 10 000 caractères, non vide sauf si le message porte une pièce jointe (espaces retirés en bordure). `replyToId` doit appartenir à la même conversation.
- Réactions : liste fermée `👍 ❤️ 😂 😮 😢 🙏 🎉 ✅` (emoji encodé dans l'URL).
- Pièces jointes : `attachmentFileIds` (10 au plus) — fichiers `READY` appartenant à l'expéditeur ; le texte peut
  alors être vide. Joindre un fichier donne aux membres de la conversation le droit de le télécharger.
- **Accusés** : pointeur par membre (`lastReadAt`, `lastDeliveredAt`) qui n'avance jamais en arrière ; lire
  implique avoir reçu ; l'expéditeur a lu et reçu son propre message. Le statut d'un message (`envoyé`,
  `reçu`, `lu`) se déduit des pointeurs des autres membres (`deliveryStatus` dans `@bureau/shared`).

## Fichiers

Le contenu ne transite jamais par l'API : le client dépose et télécharge directement sur le stockage S3
(MinIO) au moyen d'**URLs présignées** valables `S3_PRESIGN_EXPIRES_IN` secondes (300 par défaut), émises après
vérification des droits.

| Méthode | Route                                    | Accès                 | Corps → Réponse                                                                           |
| ------- | ---------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------- |
| GET     | `/files?scope=mine\|shared`              | auth                  | → `{ files: FileInfo[] }`                                                                 |
| POST    | `/files/uploads`                         | auth                  | `{ name, sizeBytes, mimeType }` → `201 { file, upload, expiresAt }`                       |
| POST    | `/files/{id}/complete`                   | propriétaire          | `{ parts?: [{ partNumber, etag }] }` → `{ file }` (`READY` ou `QUARANTINED`)              |
| GET     | `/files/{id}`                            | lecteur               | → `{ file }`                                                                              |
| GET     | `/files/{id}/download?inline=`           | lecteur               | → `{ url, expiresAt }`                                                                    |
| PATCH   | `/files/{id}`                            | propriétaire          | `{ displayName }` → `{ file }` (renommage logique)                                        |
| DELETE  | `/files/{id}`                            | propriétaire          | → `204` (dépôt annulé, ou fichier supprimé avec son contenu et ses liens)                 |
| GET     | `/files/{id}/permissions`                | propriétaire          | → `{ permissions }`                                                                       |
| POST    | `/files/{id}/share`                      | propriétaire          | `{ userId }` ou `{ conversationId }` → `201 { permission }`                               |
| DELETE  | `/files/{id}/permissions/{permissionId}` | propriétaire          | → `204`                                                                                   |
| GET     | `/files/{id}/links`                      | propriétaire          | → `{ links }`                                                                             |
| POST    | `/files/{id}/links`                      | propriétaire          | `{ expiresInHours: 1–168, maxDownloads? }` → `201 { link, url }`                          |
| DELETE  | `/files/{id}/links/{linkId}`             | propriétaire          | → `204` (révocation)                                                                      |
| GET     | `/links/{token}`                         | **publique** (30/min) | → `302` vers une URL présignée ; `404` invalide ou révoqué, `410` expiré ou quota atteint |

`FileInfo = { id, displayName, mimeType, sizeBytes, status, owner, mine, createdAt }`.

**Dépôt** :

1. `POST /files/uploads` crée le fichier `PENDING`. Jusqu'à `FILE_MULTIPART_THRESHOLD` (16 Mio) :
   `upload = { kind: 'single', url, headers }` — un `PUT` dont le `Content-Type` est imposé par la signature.
   Au-delà : `upload = { kind: 'multipart', partSize, parts: [{ partNumber, url }] }` — un `PUT` par partie,
   en conservant l'en-tête `ETag` renvoyé.
2. `POST /files/{id}/complete` assemble les parties, vérifie que la **taille réelle** égale la taille déclarée,
   puis inspecte les **premiers octets** : exécutables (PE, ELF, Mach-O), scripts (`#!`) et contenus
   incohérents avec le type déclaré (signature connue) passent en `QUARANTINED` ; leur contenu est
   supprimé et l'événement est journalisé.
3. Les dépôts non finalisés sous 24 h sont nettoyés automatiquement (parties S3 comprises).

Refus dès le départ (`400`) : extensions exécutables (`exe`, `msi`, `bat`, `cmd`, `ps1`, `vbs`, `js`, `jar`,
`sh`, `dmg`, …), types MIME exécutables, noms avec séparateurs de chemin ou caractères de contrôle, fichier vide.
Au-delà de `FILE_MAX_SIZE` (2 Gio) : `413`.

**Droits de lecture** (règle unique, `404` sinon) : propriétaire ; partage direct ; partage avec une
conversation dont on est membre actif ; pièce jointe d'un message non supprimé d'une conversation dont on est
membre actif. Retirer un membre, supprimer le message ou le partage retire l'accès immédiatement.

**Téléchargement** : toujours `Content-Disposition: attachment` et `Content-Type: application/octet-stream`
(jamais interprété par un navigateur). `inline=true` n'est accepté que pour les images PNG, JPEG, GIF et WebP.

**Liens temporaires** : jeton opaque de 256 bits stocké haché, renvoyé une seule fois ; décompte atomique
des téléchargements.

## Appels

Voir aussi [WEBRTC.md](WEBRTC.md).

| Méthode | Route                | Accès                     | Corps → Réponse                                                                                                             |
| ------- | -------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| GET     | `/calls`             | auth                      | → `{ calls: Call[] }` (50 derniers appels auxquels l'utilisateur a participé ou été invité)                                 |
| GET     | `/calls/ice`         | auth                      | → `{ iceServers }` (diagnostic)                                                                                             |
| POST    | `/calls`             | membre de la conversation | `{ conversationId, type: 'AUDIO' \| 'VIDEO' }` → `201 CallSession` ; `409` si un appel est déjà en cours (`details.callId`) |
| GET     | `/calls/{id}`        | participant ou membre     | → `{ call }`                                                                                                                |
| POST    | `/calls/{id}/join`   | membre                    | → `CallSession` ; `409` appel complet, terminé, ou déjà rejoint depuis un autre appareil                                    |
| POST    | `/calls/{id}/reject` | invité                    | → `204`                                                                                                                     |
| POST    | `/calls/{id}/leave`  | participant               | → `204`                                                                                                                     |
| POST    | `/calls/{id}/end`    | participant               | → `204` ; fin pour tous en conversation privée ou pour l'initiateur, sinon équivaut à quitter                               |

`CallSession = { call, peer: { peerId, host, port, path, secure, key }, iceServers, maxParticipants }`.

- `Call.participants[].peerId` n'est renseigné que pour un lecteur ayant lui-même rejoint l'appel.
- Statuts : `RINGING` → `ACTIVE` → `ENDED` ; ou `MISSED` (sans réponse, délai `CALL_RING_TIMEOUT_SECONDS`),
  `REJECTED` (tous les invités ont refusé).
- Identifiants TURN : `username = <expiration>:<userId>`, `credential = base64(HMAC-SHA1(secret, username))`.

## Bureau à distance

Voir aussi [REMOTE_DESKTOP.md](REMOTE_DESKTOP.md).

| Méthode | Route                             | Accès                                       | Corps → Réponse                                                                                          |
| ------- | --------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| GET     | `/remote-sessions`                | auth                                        | → `{ sessions: RemoteSession[] }` (50 dernières, comme contrôleur ou comme propriétaire de l'hôte)       |
| GET     | `/remote-sessions/devices`        | auth                                        | → `{ devices: RemoteDevice[] }` appareils contrôlables (hors appareil courant)                           |
| POST    | `/remote-sessions/request`        | auth, appareil identifié                    | `{ deviceId }` → `{ session }` ; `404` non contrôlable, `409` hors ligne ou session déjà ouverte         |
| GET     | `/remote-sessions/{id}`           | contrôleur ou propriétaire                  | → `{ session }`                                                                                          |
| POST    | `/remote-sessions/{id}/accept`    | **appareil hôte uniquement**                | `{ allowMouse, allowKeyboard, durationMinutes (5–480, défaut 60) }` → `RemoteConnection` ; `409` expirée |
| POST    | `/remote-sessions/{id}/reject`    | appareil hôte uniquement                    | → `204`                                                                                                  |
| POST    | `/remote-sessions/{id}/join`      | **appareil qui a fait la demande**          | → `RemoteConnection` ; `409` si la session n'est pas active                                              |
| POST    | `/remote-sessions/{id}/terminate` | contrôleur, ou propriétaire (tout appareil) | → `204` ; sans effet sur une session déjà close                                                          |

- `RemoteSession = { id, status, host: { user, device }, controller: { user, device }, myRole, permissions, requestedAt, requestExpiresAt, startedAt, endedAt, endReason }`.
- `permissions = { allowView, allowMouse, allowKeyboard, expiresAt } | null`.
- `RemoteDevice = { device, owner, mine, online }`.
- `RemoteConnection = { session, peer, iceServers, remotePeerId }` (`remotePeerId` : pair de l'autre côté
  lorsqu'il est connu).
- Contrôlable : contrôle à distance activé, appareil non révoqué, propriétaire actif, et appareil à soi ou
  propriétaire avec qui l'on partage une conversation active.

## Tests

`apps/api/test/*.int.test.ts` — exécutés contre une vraie base PostgreSQL (`TEST_DATABASE_URL`),
migrée automatiquement et vidée avant chaque test.
