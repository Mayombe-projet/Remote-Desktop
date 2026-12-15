# ARCHITECTURE — Bureau à Distance

> Statut : **développement terminé (phases 3 à 6)**. Ce document décrit l'architecture et signale explicitement
> ce qui reste à faire (§ 9 ; déploiement réel et signature : DEPLOYMENT.md).

## 1. Audit initial (2026-12-02)

| Élément       | Constat                                                              |
| ------------- | -------------------------------------------------------------------- |
| Dépôt         | Vide — aucun code existant, initialisation propre                    |
| Node.js local | v26.13.1 (npm 11.20.0)                                               |
| pnpm / yarn   | Absents → **npm workspaces** retenu                                  |
| Git           | 2.51.0                                                               |
| Docker        | 29.9.3, Compose v5.7.0 — **daemon non démarré** au moment de l'audit |
| OS de dev     | Windows 11                                                           |

### Versions vérifiées sur le registre npm et figées

| Domaine    | Paquet                           | Version       | Remarque                                             |
| ---------- | -------------------------------- | ------------- | ---------------------------------------------------- |
| Langage    | typescript                       | **6.0.3**     | 7.0.2 existe mais `typescript-eslint` exige `<6.1.0` |
| Desktop    | electron                         | 45.6.0        | Node intégré ≥ 22                                    |
| Desktop    | electron-vite / vite             | 6.0.0 / 8.4.x |                                                      |
| UI         | react / react-dom                | 19.3.x        |                                                      |
| Backend    | @nestjs/*                        | 12.6.x        | plateforme Express                                   |
| Temps réel | socket.io                        | 4.8.4         |                                                      |
| P2P        | peer (serveur) / peerjs (client) | 1.0.2 / 1.5.5 |                                                      |
| ORM        | prisma / @prisma/client          | **7.10.1**    | `latest` = RC 8 → écartée                            |
| Validation | zod                              | 4.x           | partagée front/back                                  |
| Tests      | vitest / @playwright/test        | 5.x / 1.65.x  |                                                      |
| Contrôle   | @nut-tree-fork/libnut-*          | 2.7.5         | bindings natifs utilisés directement (phase 4.6)     |
| Hashage    | argon2                           | 0.45.x        | Argon2id                                             |
| Stockage   | @aws-sdk/client-s3               | 3.x           | compatible MinIO, portable S3                        |

Runtime serveur cible : **Node 24 LTS** dans les images Docker (Node 26 local accepté pour le dev).

## 2. Décisions techniques

| #   | Décision                                                                                                                      | Justification                                                                                                                                                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **Monolithe modulaire** NestJS (`apps/api`) contenant REST **et** passerelle Socket.IO                                        | Auth, autorisations, Prisma partagés sans duplication ; un seul déploiement à sécuriser. Montée en charge horizontale ultérieure via `@socket.io/redis-adapter`. `realtime.example.com` peut viser une réplique de la même image (`APP_ROLE=realtime`). |
| D2  | **PeerServer séparé** (`apps/peer-server`)                                                                                    | Cycle de vie et charge différents ; isolé pour limiter la surface d'attaque. N'accepte que des **identifiants de pair signés par l'API** (HMAC + expiration).                                                                                           |
| D3  | **NestJS** retenu                                                                                                             | Modules, DI, guards et pipes structurent proprement l'auth/autorisation. Un seul framework backend.                                                                                                                                                     |
| D4  | **Prisma 7** plutôt que Drizzle                                                                                               | Migrations versionnées matures (`prisma migrate`), client typé, schéma lisible servant aussi de documentation ; drizzle-kit est encore en 0.x. Coût : moins de contrôle SQL fin → `$queryRaw` typé si besoin.                                           |
| D5  | **npm workspaces**                                                                                                            | pnpm absent ; electron-builder gère mieux un `node_modules` hoisté que les liens symboliques pnpm.                                                                                                                                                      |
| D6  | **Contrats partagés** (`packages/shared`) en zod                                                                              | Les mêmes schémas valident REST, Socket.IO, IPC Electron et DataChannel.                                                                                                                                                                                |
| D7  | **@aws-sdk/client-s3** plutôt que le SDK MinIO                                                                                | API S3 standard : MinIO aujourd'hui, tout S3 demain, sans réécriture.                                                                                                                                                                                   |
| D8  | Auth desktop : **Bearer access token (15 min) + refresh token rotatif** stocké chiffré via `safeStorage` dans le main process | Pas de cookies → pas de CSRF ; le renderer ne voit jamais le refresh token.                                                                                                                                                                             |
| D9  | **Appels de groupe en mesh** derrière une interface `MediaTransport`                                                          | Mesh viable jusqu'à ~4 participants ; l'interface permet de brancher LiveKit/mediasoup (SFU) sans toucher l'UI. PeerJS n'est **pas** un SFU.                                                                                                            |
| D10 | Contrôle distant : **vidéo via WebRTC MediaStream, commandes via DataChannel**, invitations via Socket.IO                     | Conforme au cahier des charges ; aucune image transite par Socket.IO.                                                                                                                                                                                   |

## 3. Vue d'ensemble

```mermaid
flowchart LR
  subgraph Desktop["Application Desktop (Electron)"]
    R[Renderer React<br/>sandbox, sans Node]
    P[Preload<br/>contextBridge typé]
    M[Main process<br/>IPC validé, safeStorage,<br/>desktopCapturer, Nut.js]
    R <-- "window.bureau.*" --> P
    P <-- "IPC (zod)" --> M
  end

  subgraph Server["Serveur (Docker Compose)"]
    T[Traefik<br/>HTTPS]
    A[apps/api<br/>NestJS REST + Socket.IO]
    PS[apps/peer-server<br/>PeerServer]
    DB[(PostgreSQL)]
    S3[(MinIO)]
    TURN[coturn<br/>UDP/TCP 3478, 5349,<br/>relais 49160-49200]
  end

  R -- "HTTPS /api/v1" --> T --> A
  R -- "WSS Socket.IO" --> T
  R -- "WSS PeerJS" --> T --> PS
  A --> DB
  A -- "URLs présignées" --> S3
  R -- "PUT/GET présignés" --> T
  T --> S3
  R <-. "WebRTC DTLS-SRTP (P2P ou relais)" .-> TURN
```

## 4. Modules backend (`apps/api/src/modules`)

| Module                       | Responsabilités                                                                  | Phase           |
| ---------------------------- | -------------------------------------------------------------------------------- | --------------- |
| `health`                     | Liveness / readiness                                                             | **Fait**        |
| `prisma`                     | Client DB, cycle de vie                                                          | **Fait**        |
| `auth`                       | Inscription, login, refresh rotatif, reset mdp, vérif e-mail, rate limit         | **Fait**        |
| `users` / `devices`          | Profils, appareils, présence                                                     | **Fait**        |
| `conversations` / `messages` | Chat privé/groupe, accusés, réactions                                            | **Fait**        |
| `files`                      | Métadonnées, présignés, permissions, partage                                     | **Fait**        |
| `calls`                      | Appels, participants, journal, émission d'ID PeerJS + credentials TURN éphémères | **Fait**        |
| `remote-sessions`            | Demande, consentement, expiration, audit                                         | **Fait**        |
| `realtime`                   | Passerelle Socket.IO (auth handshake, rooms, autorisations par événement)        | **Fait**        |
| `audit`                      | Journal des événements sensibles                                                 | **Fait** (auth) |
| `mail`                       | Envoi d'e-mails (SMTP, abstraction `Mailer`)                                     | **Fait**        |

Chaque module : `controller` (HTTP) → `service` (métier) → Prisma. Les gateways Socket.IO
appellent les **mêmes services** — aucune logique métier dupliquée.

## 5. Desktop (`apps/desktop`)

```
src/
  main/        process principal : fenêtres, IPC, sécurité, remote/ (consentement, validation, pilote)
  preload/     contextBridge — expose une API minimale et typée
  renderer/    React, architecture par fonctionnalité (features/auth, chat, calls…)
```

Règles appliquées : `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`,
`webSecurity: true`, CSP stricte, navigation et `window.open` bloqués, permissions média
accordées au cas par cas, chaque canal IPC validé par zod côté main.

Couche contrôle distant (phase 4.6, processus principal uniquement) : `RemoteHost` (consentement natif,
indicateur, raccourci d'arrêt) → `ControlSession` (validation de chaque message) → `InputController`
(implémentation `libnut` remplaçable ; pilote d'enregistrement pour les tests). Détails : REMOTE_DESKTOP.md.

## 6. Séquences

### 6.1 Appel WebRTC (PeerJS)

```mermaid
sequenceDiagram
  participant A as Appelant (Desktop)
  participant API as API + Socket.IO
  participant PS as PeerServer
  participant B as Appelé (Desktop)
  A->>API: POST /calls {participants}
  API-->>A: callId, peerId signé, ICE (STUN + TURN éphémère)
  API-)B: call:incoming {callId, from}
  B->>API: POST /calls/{id}/join
  API-->>B: peerId signé, ICE
  API-)A: call:accepted {peerId de B}
  A->>PS: ouverture WS (peerId signé vérifié)
  B->>PS: ouverture WS (peerId signé vérifié)
  A->>B: peer.call(peerIdB, stream) — offer/answer/ICE via PS
  A-->>B: Média DTLS-SRTP (direct ou via TURN)
  A->>API: POST /calls/{id}/end
  API-)B: call:ended
```

### 6.2 Session de bureau distant

```mermaid
sequenceDiagram
  participant C as Contrôleur
  participant API as API + Socket.IO
  participant H as Hôte (propriétaire)
  C->>API: POST /remote-sessions/request {deviceId}
  API->>API: vérifie les droits, crée la session PENDING (exp. 60 s)
  API-)H: remote:request {session} (salle de l'appareil hôte)
  H->>H: dialogue de consentement natif (processus principal)
  H->>API: POST /remote-sessions/{id}/accept (depuis l'appareil hôte uniquement)
  API-->>H: permissions, peerId signé, ICE
  API-)C: remote:accepted {session}
  H->>H: capture de l'écran principal ; indicateur permanent + bouton Arrêter + Ctrl+Alt+Fin
  C->>API: POST /remote-sessions/{id}/join (depuis l'appareil demandeur uniquement)
  API-)H: remote:controller-ready {peerId du contrôleur}
  C->>H: WebRTC : DataChannel "control" (C→H) puis vidéo (H→C)
  C->>H: {type: mouse.move, x, y, seq} …
  H->>H: valide (session, schéma, permissions, expiration, séquence, débit) → libnut
  H->>API: POST /remote-sessions/{id}/terminate
  API-)C: remote:terminated {reason}
  H->>H: relâche touches et boutons, ferme indicateur, capture et connexions
```

### 6.3 Reconnexion

Voir [RESILIENCE.md](RESILIENCE.md) : renvoi idempotent des messages (`clientMessageId`), rattrapage par
relecture de la page récente, revérification des appels et des sessions de bureau distant, arrêt local de
sécurité de l'ordinateur contrôlé coupé du serveur.

## 7. Déploiement

```mermaid
flowchart TB
  Internet((Internet))
  Internet -- "443/tcp" --> Traefik
  Internet -- "3478 udp/tcp, 5349 tcp,<br/>49160-49200 udp" --> coturn
  subgraph host["Hôte Docker (Dokploy)"]
    Traefik -- "api / realtime.example.com" --> api
    Traefik -- "peer.example.com" --> peer
    Traefik -- "s3.example.com" --> minio
    api --> postgres[(postgres)]
    api --> minio[(minio)]
    coturn
  end
```

coturn **n'est pas** derrière Traefik : le trafic média UDP ne passe pas par un proxy HTTP.
Il utilise `network_mode: host` (ou une plage UDP publiée) et l'authentification
`use-auth-secret` (credentials TURN éphémères émis par l'API — RFC « TURN REST API »).

## 8. Risques techniques

| Risque                                                                                                                                          | Impact                                                                                                                                                                                                                    | Mitigation                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nut.js : seul un fork communautaire est publié sur npm ; module natif à reconstruire pour l'ABI Electron                                        | Bloquant pour le contrôle distant                                                                                                                                                                                         | Résolu en phase 4.6 : bindings `@nut-tree-fork/libnut-<plateforme>` utilisés directement (binaire précompilé chargé tel quel par Electron 45, vérifié ; 0 vulnérabilité), derrière l'interface `InputController` ; voir REMOTE_DESKTOP.md                                     |
| MinIO ne publie plus d'images Docker officielles (Docker Hub : dépôt supprimé ; quay.io : aucun tag actif, vérifié le 2026-12-02)               | Pas d'image de confiance pour la production                                                                                                                                                                               | Image surchargeable (`MINIO_IMAGE`) ; dev : fork communautaire `pgsty/minio` épinglé. Production : **décision requise** — construire MinIO depuis les sources (AGPL), retenir un fork, ou un autre stockage S3 (Garage, SeaweedFS). L'API n'utilise que le protocole S3 (D7). |
| PeerServer : un client invalide est déconnecté juste après l'ouverture WebSocket (la bibliothèque `peer` n'offre pas de hook avant acceptation) | Fenêtre très courte avant fermeture                                                                                                                                                                                       | Aucun ID n'est devinable (signé) ; Socket.IO reste l'autorité ; réévaluer un fork/middleware d'upgrade si nécessaire                                                                                                                                                          |
| Contrôle distant sur Windows : UAC / bureau sécurisé, écrans à DPI mixte                                                                        | Contrôle impossible sur certaines fenêtres, décalage du curseur                                                                                                                                                           | Coordonnées normalisées [0..1] par écran + facteur d'échelle ; documenter la limite UAC (pas de contournement)                                                                                                                                                                |
| Registre de présence et bus de révocation en mémoire                                                                                            | Incohérences en multi-instance                                                                                                                                                                                            | Une instance suffit en V1 ; Redis (adapter Socket.IO + pub/sub) avant toute montée en charge horizontale                                                                                                                                                                      |
|                                                                                                                                                 | Qualité / CPU                                                                                                                                                                                                             | Plafond configurable, abstraction `MediaTransport`, SFU en évolution                                                                                                                                                                                                          |
| NAT symétriques / réseaux d'entreprise                                                                                                          | Appels impossibles                                                                                                                                                                                                        | TURN UDP + TCP + TLS 5349 ; test explicite du relais forcé (`iceTransportPolicy: relay`)                                                                                                                                                                                      |
| PeerServer public : ID de pair usurpables                                                                                                       | Interception de signalisation                                                                                                                                                                                             | ID signés + expirés vérifiés par PeerServer ; Socket.IO reste la source d'autorité                                                                                                                                                                                            |
| Signature de code Windows                                                                                                                       | Application **bloquée** (pas seulement un avertissement SmartScreen) sur les postes protégés par le contrôle intelligent des applications / Device Guard — constaté en phase 6 ; mises à jour non vérifiables par éditeur | Signature prise en charge (`CSC_LINK`, `WIN_PUBLISHER_NAME`, `REQUIRE_SIGNING`) ; certificat à acquérir — **décision du propriétaire** (DEPLOYMENT.md)                                                                                                                        |
| E2EE des messages                                                                                                                               | Complexité élevée (multi-appareils)                                                                                                                                                                                       | Hors V1 ; chiffrement transport + au repos ; aucune revendication E2EE sans implémentation testée                                                                                                                                                                             |
| Versions très récentes (Electron 45, Vite 8, TS 6)                                                                                              | Incompatibilités de plugins                                                                                                                                                                                               | Versions figées, vérification `typecheck`/`build` à chaque étape                                                                                                                                                                                                              |

## 9. Plan de développement

| Phase                        | Contenu                                                                                                                                                 | Critère de sortie                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 3 Fondation                  | Monorepo, TS strict, lint, tests, squelettes API/PeerServer/Desktop, schéma Prisma, Compose dev                                                         | `npm run typecheck`, `lint`, `test`, `build` verts |
| 4.1 Auth                     | Register/login/refresh/logout/reset, Argon2id, rate limit, handshake Socket.IO                                                                          | Scénario 1                                         |
| 4.2 Utilisateurs & appareils | Profil, enregistrement appareil, présence                                                                                                               | —                                                  |
| 4.3 Chat                     | Conversations, messages idempotents (`clientMessageId`), accusés, saisie                                                                                | Scénarios 2, 3, 8 (partiel)                        |
| 4.4 Fichiers                 | Upload multipart présigné, magic bytes, partage                                                                                                         | Scénario 4                                         |
| 4.5 Audio/vidéo              | PeerJS, TURN éphémère, partage d'écran                                                                                                                  | Scénarios 5, 6                                     |
| 4.6 Bureau distant           | libnut, consentement, DataChannel, Stop                                                                                                                 | Scénario 7                                         |
| 5 Intégration                | Playwright Electron, tests multi-clients, reconnexions — fait (RESILIENCE.md)                                                                           | Scénario 8                                         |
| 6 Production                 | Compose prod + Traefik, coturn, electron-builder, signature, auto-update, sauvegardes — fait, essai local (DEPLOYMENT.md) ; déploiement réel en attente | Déploiement Dokploy                                |
