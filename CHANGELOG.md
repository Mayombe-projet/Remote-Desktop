# Changelog

Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versionnage SemVer.

## [Non publié]

### Ajouté — Livraison (2026-12-03)

- `npm run demo:seed` : trois comptes de démonstration vérifiés (conversation privée et groupe), relançable.
- Dossier complet du projet en PDF (`livrables/`, non versionné : contient les identifiants de développement).

### Corrigé — Livraison

- API : deux promesses sans gestion d'erreur (suivi des déconnexions pendant un appel, fin de session après
  révocation du contrôle à distance). Une erreur de la base à ce moment aurait arrêté le processus de l'API.
- Tests : le nettoyage de la base entre deux tests est relancé en cas d'interblocage avec les écritures de
  fond de l'API (échec intermittent observé).
- Paramètres : mise en page de la section « Mises à jour ».

### Ajouté — Phase 6 : production (2026-12-03)

- Images Docker de l'API (cibles `runtime` et `migrate`) et du PeerServer : multi-étapes, utilisateur non
  root, contrôles de santé, dépendances de production uniquement (image API ramenée de 842 à 514 Mo).
- `infra/docker/compose.prod.yml` (compatible Dokploy) : base et stockage sur réseau interne, migrations
  avant l'API, routes HTTPS (API + WebSocket, PeerServer, S3 présigné, mises à jour), en-têtes de sécurité,
  coturn sur le réseau de l'hôte (TLS si certificat), images épinglées par empreinte ; surcouche
  `compose.traefik.yml` (Traefik 3.8, Let's Encrypt) pour un serveur sans Dokploy ; `.env.prod.example`.
- Sauvegardes quotidiennes de la base (rotation) et des fichiers, script de restauration vérifié.
- API : purges de rétention (`RetentionService`, verrou consultatif), journaux JSON (`LOG_FORMAT`).
- Desktop : installateur NSIS (electron-builder), signature configurable, mise à jour automatique
  (electron-updater, HTTPS uniquement, section « Mises à jour » des Paramètres), icône originale,
  garde-fou de publication, test du paquet (`e2e/packaged.e2e.ts`), pipeline de publication GitHub
  Actions (modèle non exécuté).
- Documentation : DEPLOYMENT.md.

### Modifié — Phase 6

- coturn : options retirées en 4.19 supprimées de `turnserver.conf` (`no-cli`, `no-tlsv1*`).
- Desktop : React, React DOM et PeerJS passés en dépendances de développement (intégrés au bundle).
- Surcharges npm ciblées : `minimatch` ≥ 11.0.8 et `tar` ≥ 8.0.2 (vulnérabilités des outils de build).

### Ajouté — Phase 5 : intégration et résilience (2026-12-03)

- Rattrapage après reconnexion : la conversation ouverte fusionne sa page la plus récente (messages manqués,
  modifiés, supprimés) ; la liste des conversations est rechargée.
- Appels : revérification de l'appel à la reconnexion ; sortie locale s'il est terminé ou si le participant a
  été retiré pendant la coupure.
- Bureau à distance : arrêt local de sécurité de l'ordinateur contrôlé coupé du serveur pendant 15 s (le canal
  WebRTC peut survivre à la coupure) ; revérification de la session à la reconnexion, côté hôte et contrôleur ;
  canal IPC `remote:get`.
- `BUREAU_API_URL` : adresse de l'API remplaçable dans une application non empaquetée (tests de coupure).
- Tests : `resilience.int.test.ts` (5 tests à plusieurs clients), E2E `resilience.e2e.ts` (coupures réelles via
  un relais TCP : rattrapage, renvoi, réponse perdue, session fermée pendant la coupure, arrêt de sécurité du
  bureau distant), tests unitaires associés ; aides E2E partagées (`e2e/support.ts`).
- Documentation : RESILIENCE.md.

### Corrigé — Phase 5

- Ordinateur contrôlé : il continuait d'exécuter les commandes reçues en direct après avoir perdu le serveur,
  alors que celui-ci avait clos la session.
- Messages reçus pendant une coupure : ils n'apparaissaient qu'après changement de conversation.

### Ajouté — Phase 4.6 : bureau à distance (2026-12-03)

- API : `/remote-sessions` (appareils contrôlables, demande, acceptation et refus depuis l'appareil hôte
  uniquement, `join` depuis l'appareil demandeur uniquement, fin par l'une ou l'autre partie, historique) ;
  expiration des demandes (60 s) et des autorisations (5 à 480 min), coupure après déconnexion (15 s), fin
  immédiate si le contrôle est désactivé ou l'appareil dissocié, clôture au redémarrage ; journal
  `remote_session_events` et audit `remote.*`.
- Temps réel : salles par appareil ; `remote:request/accepted/rejected/controller-ready/terminated`.
- Desktop (ordinateur contrôlé) : consentement par boîte de dialogue native (refuser / vue seule / vue et
  contrôle), indicateur toujours au premier plan avec bouton Arrêter, bandeau dans l'application, raccourci
  global `Ctrl+Alt+Fin`, diffusion de l'écran principal, validation de chaque commande dans le processus
  principal (schéma, permissions, expiration, séquence, débit) et relâchement des touches en fin de session ;
  pilote d'entrées `libnut` (pilote d'enregistrement pour les tests).
- Desktop (contrôleur) : écran Bureau distant (ordinateurs disponibles, demande, historique), visionneuse plein
  écran avec souris, molette et clavier, coordonnées normalisées sur l'image réellement affichée.
- Tests : 12 tests d'intégration API, tests de validation des commandes, de l'hôte et de la conversion des
  entrées, E2E du scénario 7 à deux applications, essai optionnel du pilote natif réel.
- Documentation : REMOTE_DESKTOP.md.

### Modifié — Phase 4.6

- `remote_session_participants` : `peer_id`, unicité `(session_id, role)`.
- Nut.js remplacé par ses bindings natifs `@nut-tree-fork/libnut-*` (Nut.js apportait 7 vulnérabilités via
  `jimp`, inutile ici).

### Ajouté — Phase 4.5 : appels audio, vidéo et partage d'écran (2026-12-03)

- API : `POST /calls`, `join`, `reject`, `leave`, `end`, historique, configuration ICE ; identifiants de pair
  signés (vérifiés par le PeerServer) et identifiants TURN éphémères ; sonnerie limitée (appel manqué),
  départ automatique d'un appareil déconnecté, un seul appel en cours par conversation, capacité mesh,
  journal `call_events`.
- Temps réel : `call:incoming/accepted/rejected/ended/participant-joined/participant-left/media-state`.
- Desktop : appels depuis une conversation, appel entrant (accepter / refuser, arrêt de la sonnerie sur les
  autres appareils), vue d'appel (vignettes, micro, caméra, périphériques, chemin réseau), partage d'écran
  via un sélecteur, historique des appels ; transport `CallTransport` (mesh PeerJS) prêt pour un SFU.
- Sécurité : caméra et micro accordés à la seule fenêtre de l'application ; capture d'écran limitée à la
  source choisie par l'utilisateur.
- coturn de développement sur un réseau dédié (relais autorisé vers sa seule IP).
- Tests : 11 tests d'intégration des appels, tests de la logique d'appel et de la politique média, E2E avec
  deux applications (vidéo, micro coupé, partage d'écran, raccrochage, historique) et appel forcé en relais TURN.
- Documentation : WEBRTC.md.

### Modifié

- `call_participants` : une ligne par utilisateur et par appel (contrainte d'unicité), `peer_id`.

### Ajouté — Phase 4.4 : fichiers (2026-12-02)

- Stockage S3 (MinIO) derrière une abstraction `ObjectStorage` ; service `minio-setup` : buckets privés et
  compte de service dédié à l'API.
- API : dépôt par URLs présignées (simple ou multipart), finalisation avec contrôle de taille et de contenu
  (signatures), quarantaine, téléchargement présigné, aperçu d'images, renommage, suppression, partage avec
  un utilisateur ou une conversation, liens temporaires publics (expiration, quota, révocation), nettoyage des
  dépôts abandonnés ; sonde `/health/ready` étendue au stockage.
- Chat : pièces jointes (fichiers prêts de l'expéditeur), message sans texte possible avec une pièce jointe.
- Desktop : écran Fichiers (mes fichiers, partagés avec moi, transferts avec progression et annulation,
  partage, liens temporaires, copie dans le presse-papiers), bouton « Joindre » dans le chat, aperçu des
  images ; transferts exécutés par le processus principal via les boîtes de dialogue natives.
- Tests : 21 tests d'intégration contre MinIO réel (scénario 4, contrôle du contenu, multipart, droits, liens),
  tests du service de transferts, E2E du scénario 4 avec deux applications.

### Modifié

- Membres d'une conversation triés par rôle puis ancienneté (ordre stable).
- Extension `.bin` retirée de la liste des extensions bloquées (trop large).

### Ajouté — Phase 4.3 : chat (2026-12-02)

- API : conversations privées (uniques par paire, création idempotente) et de groupe (rôles propriétaire /
  administrateur / membre, ajout, retrait, départ avec transfert de propriété, suppression) ; messages avec
  pagination par curseur, réponses, modification, suppression (auteur ou modération), réactions, accusés de
  lecture ; journalisation de la gestion des groupes.
- Envoi idempotent par `clientMessageId` (renvoi après coupure sans doublon, y compris en concurrence).
- Temps réel : `message:new/update/delete/read/delivered`, `typing:start/stop`, `conversation:join/leave/updated` ;
  événements entrants validés, appartenance revérifiée, limite de 30 événements/s/socket.
- Desktop : écran Conversations (liste avec non-lus et présence, fil avec historique, envoi optimiste et renvoi
  automatique à la reconnexion, réponses, modification, suppression, réactions, statut ✓ / ✓✓ / Lu, indicateur
  de saisie), création de conversations, gestion de groupe ; accusé de réception automatique par le processus
  principal.
- Tests : 26 tests d'intégration du chat (scénarios 2, 3, 8), tests de la logique d'état du chat, E2E avec deux
  applications Electron simultanées.

### Modifié

- Base de données : pointeurs `last_read_at` / `last_delivered_at` sur `conversation_members` ; table
  `message_receipts` supprimée (voir DATABASE.md).
- Les gardes HTTP globales ignorent le contexte WebSocket (elles bloquaient les événements Socket.IO).
- `npm run db:migrate` régénère aussi le client Prisma (Prisma 7 ne le fait plus automatiquement).

### Ajouté — Phase 4.2 : utilisateurs, appareils, présence (2026-12-02)

- API : `PATCH /users/me` (nom, message de statut, statut de présence, langue), `GET /users?q=`,
  `GET /users/{id}`, `GET/PATCH/DELETE /devices`.
- Présence temps réel : `user:online` / `user:offline` diffusés aux seuls membres d'une conversation commune,
  mode invisible ; `device:online` / `device:offline` / `device:changed` vers le propriétaire ;
  `session:ready` à la fin de l'établissement de la connexion ; `last_seen_at` des appareils tenu à jour.
- Contrôle à distance : activation uniquement depuis l'appareil concerné et avec e-mail vérifié.
- Dissociation d'un appareil : sessions révoquées et connexions coupées immédiatement.
- Desktop : écrans Profil et Appareils (état en direct, renommage, dissociation, sessions ouvertes,
  déconnexion de tous les appareils), indicateur de connexion temps réel, retour automatique à l'écran de
  connexion quand la session est révoquée ailleurs.
- Tests : 19 tests d'intégration supplémentaires (profils, appareils, présence avec vrais sockets), tests
  unitaires de la passerelle API et du client temps réel, E2E Playwright de la phase.

### Modifié

- **Le renderer ne détient plus aucun jeton** : le processus principal effectue tous les appels API
  (`ApiGateway`, renouvellement automatique sur 401) et tient la connexion Socket.IO (`RealtimeClient`) ;
  les événements sont relayés à l'interface après validation. Canal IPC `auth:get-session` supprimé.

### Ajouté — Phase 4.1 : authentification (2026-12-02)

- API : inscription, connexion (e-mail ou nom d'utilisateur), refresh token opaque à rotation avec détection
  de réutilisation, déconnexion, déconnexion de tous les appareils, liste et révocation des sessions,
  mot de passe oublié / réinitialisation, vérification de l'e-mail (lien), `GET /users/me`.
- Sécurité : Argon2id, verrouillage par compte (5 échecs / 15 min), limitation de débit (`@nestjs/throttler`),
  guard global (routes protégées par défaut), journal d'audit.
- Socket.IO : handshake authentifié, déconnexion à l'expiration du jeton et à la révocation de session.
- Envoi d'e-mails SMTP (nodemailer) ; Mailpit ajouté au Compose de dev.
- Migration initiale appliquée, avec contraintes `CHECK` (bénéficiaire de permission, clé de conversation
  privée, e-mail en minuscules, valeurs positives).
- Desktop : écrans de connexion, inscription, mot de passe oublié ; session restaurée au démarrage ;
  refresh token chiffré via `safeStorage` dans le processus principal uniquement.
- Tests : 40 tests d'intégration API sur PostgreSQL réel, tests unitaires du gestionnaire de session,
  test E2E Playwright du scénario 1 dans l'application Electron.
- Documentation : API.md, SOCKET_EVENTS.md, SECURITY.md ; configuration VS Code.

### Modifié

- PostgreSQL de dev exposé sur le port 5433 (5432 occupé par une installation locale).
- Variable `VITE_API_URL` renommée `MAIN_VITE_API_URL` (lue par le processus principal).

### Ajouté — Phase 3 : fondation technique (2026-12-02)

- Monorepo npm workspaces : `apps/api`, `apps/peer-server`, `apps/desktop`, `packages/shared`.
- TypeScript 6.0.3 strict, ESLint 10 + typescript-eslint strict, Prettier, Vitest 5.
- `@bureau/shared` : contrats zod (Socket.IO, IPC Electron, DataChannel de contrôle), codes d'erreur,
  identifiants PeerJS signés (HMAC-SHA256, expirables).
- API NestJS 12 : configuration validée, filtre d'erreurs centralisé, CORS restrictif, sondes de santé.
- Schéma Prisma 7 complet (identité, conversations, appels, fichiers, bureau distant, audit).
- PeerServer : refus des ID non signés/expirés, découverte des pairs désactivée, limite de connexions.
- Desktop Electron 45 : fenêtre durcie, preload minimal, IPC validé (émetteur, canal, charge, réponse),
  permissions refusées par défaut, instance unique, coquille React 19.
- Docker Compose de développement : PostgreSQL 18.7, MinIO, coturn 4.19.2 (TURN REST API, relais vers
  réseaux privés interdit).
