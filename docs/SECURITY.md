# SECURITY — Mesures implémentées

Ce document ne liste que des mesures **implémentées et testées**. Les mesures prévues sont dans
ARCHITECTURE.md (risques) et seront ajoutées ici au fil des phases.

## Authentification (phase 4.1)

| Mesure                                                                                                              | Implémentation                                                                                                                                                           | Test                                         |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| Hachage des mots de passe                                                                                           | Argon2id (64 Mio, t=3, p=1), rehash automatique si les paramètres évoluent                                                                                               | `auth.int.test.ts`                           |
| Mots de passe bornés                                                                                                | 12–128 caractères (borne haute contre le déni de service Argon2)                                                                                                         | idem                                         |
| Pas d'énumération de comptes                                                                                        | Message de connexion identique ; vérification Argon2 exécutée même pour un compte inconnu ; `forgot-password` répond toujours `202`                                      | idem                                         |
| Force brute                                                                                                         | Limitation par IP (`@nestjs/throttler`) + verrouillage par compte (5 échecs / 15 min)                                                                                    | `auth.int.test.ts`, `rate-limit.int.test.ts` |
| Access token                                                                                                        | JWT HS256 15 min, `iss`/`aud` vérifiés, algorithme imposé ; session revérifiée en base à chaque requête                                                                  | idem                                         |
| Jetons                                                                                                              | Aucun jeton n'atteint le renderer : le processus principal effectue tous les appels API et tient la connexion Socket.IO ; les événements relayés sont filtrés et validés | `realtime-client.test.ts`, E2E               |
|  Opaque 256 bits, stocké en HMAC-SHA256, usage unique, rotation atomique ; réutilisation ⇒ révocation de la session | idem                                                                                                                                                                     |
| Révocation                                                                                                          | Logout, logout-all, révocation ciblée ; effet immédiat sur HTTP **et** Socket.IO                                                                                         | `realtime.int.test.ts`                       |
| Jetons e-mail                                                                                                       | Vérification (24 h) et réinitialisation (30 min) à usage unique, stockés hachés ; reset ⇒ toutes les sessions révoquées                                                  | `auth.int.test.ts`                           |
| Journalisation                                                                                                      | `audit_logs` : inscription, connexions réussies/échouées, verrouillage, révocations, réinitialisations                                                                   | idem                                         |
| Secrets de configuration                                                                                            | Validés au démarrage (longueur ≥ 32, secrets distincts en production) ; aucun secret dans le dépôt                                                                       | `env.test.ts`                                |

## Utilisateurs et appareils (phase 4.2)

| Mesure                            | Implémentation                                                                                              | Test                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------- |
| Confidentialité des adresses      | Jamais renvoyées pour un autre utilisateur ; recherche impossible par e-mail                                | `users-devices.int.test.ts` |
| Confidentialité de la présence    | Visible et diffusée aux seuls membres d'une conversation active commune ; mode invisible                    | idem                        |
| Activation du contrôle à distance | Uniquement depuis l'appareil concerné, e-mail vérifié requis ; désactivation possible partout ; journalisée | idem, E2E `devices.e2e.ts`  |
| Dissociation d'appareil           | Sessions révoquées, sockets coupés immédiatement, contrôle à distance désactivé                             | idem                        |
| Isolement entre utilisateurs      | `404` identique pour un appareil d'autrui, inexistant ou révoqué                                            | idem                        |

## Chat (phase 4.3)

| Mesure                          | Implémentation                                                                                                                | Test                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Cloisonnement des conversations | Contrôle d'accès unique (`ChatAccess`) pour HTTP et Socket.IO ; `404` identique pour une conversation inexistante ou d'autrui | `chat.int.test.ts`                  |
| Rôles de groupe                 | Hiérarchie propriétaire > admin > membre, vérifiée côté serveur ; actions journalisées                                        | idem                                |
| Diffusion                       | Uniquement aux membres actifs ; un membre retiré ne reçoit plus rien                                                          | idem                                |
| Événements entrants             | Validés (zod), appartenance revérifiée, 30 événements/s/socket au plus                                                        | idem, `socket-rate-limiter.test.ts` |
| Intégrité                       | Message persisté avant diffusion ; renvoi idempotent ; réactions en liste fermée                                              | idem                                |
| Affichage                       | Contenu rendu comme texte par React (pas d'injection HTML)                                                                    | —                                   |

Constat corrigé pendant la phase : les gardes HTTP globales (authentification, limitation de débit)
s'appliquaient aussi aux événements Socket.IO et les rejetaient. Elles ignorent désormais le contexte
WebSocket, où l'authentification est imposée au handshake, et une limite de débit propre aux sockets les remplace.

## Fichiers (phase 4.4)

| Mesure                   | Implémentation                                                                                                                                                                                                                                                                   | Test                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Identifiants de stockage | L'API utilise un **compte de service MinIO** limité aux objets de ses buckets (créé par `minio-setup`) ; identifiants root réservés au conteneur ; aucun identifiant dans le Desktop                                                                                             | `files.int.test.ts`           |
| Buckets privés           | Aucune politique d'accès anonyme ; tout accès passe par une URL présignée de 5 minutes émise après contrôle des droits                                                                                                                                                           | idem                          |
| Dépôt                    | `Content-Type` imposé par la signature ; taille réelle vérifiée ; extensions et types exécutables refusés                                                                                                                                                                        | idem                          |
| Contrôle du contenu      | Signatures (magic bytes) : exécutables PE/ELF/Mach-O, scripts et contenus incohérents → quarantaine, contenu supprimé, audit                                                                                                                                                     | idem, E2E `files.e2e.ts`      |
| Téléchargement           | `attachment` + `application/octet-stream` imposés (pas d'exécution de HTML ou de script par un navigateur) ; aperçu `inline` réservé aux images sûres                                                                                                                            | idem                          |
| Droits                   | Règle d'accès unique ; `404` uniforme ; retrait d'un membre, d'un partage ou suppression du message = perte d'accès immédiate                                                                                                                                                    | idem                          |
| Liens publics            | Jeton 256 bits haché, expiration ≤ 7 jours, quota atomique, révocation, `no-store`, `no-referrer`, limite de débit                                                                                                                                                               | idem                          |
| Desktop                  | Seule la boîte de dialogue native du processus principal désigne un fichier à envoyer (le renderer ne transmet jamais de chemin) ; « Enregistrer sous » pour les téléchargements ; nom de fichier assaini ; aperçus récupérés par le main et affichés en `blob:` (CSP inchangée) | `file-transfers.test.ts`, E2E |

Limites : pas d'analyse antivirus (le contrôle par signature arrête les exécutables, pas un document piégé) ;
empreinte SHA-256 non calculée. Une analyse asynchrone (ClamAV) est à prévoir avant une ouverture large.

## Appels (phase 4.5)

| Mesure                 | Implémentation                                                                                                                                                      | Test                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Chiffrement des médias | DTLS-SRTP (WebRTC, non désactivable) ; un relais TURN ne voit que des paquets chiffrés                                                                              | —                           |
| Participants           | Membres actifs de la conversation uniquement ; un appareil par participant ; capacité bornée                                                                        | `calls.int.test.ts`         |
| Usurpation de pair     | ID de pair signés par l'API et vérifiés par le PeerServer ; révélés aux seuls participants ; connexion entrante refusée si le pair n'est pas annoncé par le serveur | idem, `call-state.test.ts`  |
| TURN                   | Identifiants éphémères (1 h, HMAC-SHA1) ; relais vers les réseaux privés interdit ; exception de développement limitée à l'IP du conteneur coturn                   | idem, E2E `calls.e2e.ts`    |
| Caméra et micro        | Permission accordée uniquement à la fenêtre de l'application ; toutes les autres permissions refusées                                                               | `media-permissions.test.ts` |
| Partage d'écran        | Uniquement la source choisie par l'utilisateur dans le sélecteur, une fois, sous 15 s ; bandeau permanent « Vous partagez votre écran »                             | idem, E2E                   |
| Événements             | État des médias validé, participation revérifiée, 10 événements/s/socket                                                                                            | `calls.int.test.ts`         |
| Résilience             | Sonnerie limitée, départ automatique d'un appareil déconnecté, appels clôturés au redémarrage                                                                       | idem                        |

Aucune revendication de chiffrement de bout en bout au-delà de DTLS-SRTP pair-à-pair (voir WEBRTC.md).

## Bureau à distance (phase 4.6)

Détails : [REMOTE_DESKTOP.md](REMOTE_DESKTOP.md).

| Mesure                  | Implémentation                                                                                                                                | Test                                             |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Consentement explicite  | Boîte de dialogue native du processus principal, refus par défaut, sur l'appareil hôte ; `accept`/`reject` refusés depuis tout autre appareil | `remote.int.test.ts`, `remote-host.test.ts`, E2E |
| Portée et durée         | Vue seule ou vue et contrôle, pour une session, 5 à 480 min ; demande sans réponse expirée après 60 s                                         | idem                                             |
| Pairs                   | `join` uniquement depuis l'appareil demandeur ; l'hôte n'accepte que le pair annoncé par le serveur, le contrôleur que le flux de l'hôte      | `remote.int.test.ts`, E2E                        |
| Validation des entrées  | Dans le processus principal, avant le pilote : taille, schéma, session, expiration, permissions, séquence croissante, débit                   | `control-session.test.ts`                        |
| Arrêt immédiat          | Bouton dans l'application, indicateur toujours visible, `Ctrl+Alt+Fin`, fermeture de l'indicateur ; touches et boutons relâchés               | `remote-host.test.ts`, E2E                       |
| Fin automatique         | Expiration, appareil déconnecté (15 s), contrôle désactivé ou appareil dissocié, redémarrage de l'API                                         | `remote.int.test.ts`                             |
| Hôte coupé du serveur   | Arrêt local après 15 s sans serveur, même si le canal WebRTC tient ; session revérifiée à la reconnexion                                      | `remote-host.test.ts`, E2E `resilience.e2e.ts`   |
| Pilote d'enregistrement | Refusé dans une application empaquetée                                                                                                        | —                                                |
| Journalisation          | Cycle de vie dans `remote_session_events` et `audit_logs` ; ni frappes ni déplacements enregistrés                                            | `remote.int.test.ts`                             |

## Résilience (phase 5)

Détails : [RESILIENCE.md](RESILIENCE.md).

| Mesure                              | Implémentation                                                                                               | Test                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| Pas de session obsolète             | Session revérifiée en base à chaque handshake et requête ; reconnexion refusée après fermeture ou révocation | `resilience.int.test.ts`, E2E `resilience.e2e.ts` |
| Pas de doublon                      | Renvoi avec le même `clientMessageId` ; contrainte unique ; aucune rediffusion                               | idem                                              |
| Redirection de l'API pour les tests | `BUREAU_API_URL` ignoré dans une application empaquetée                                                      | —                                                 |

## Production (phase 6)

Détails : [DEPLOYMENT.md](DEPLOYMENT.md).

| Mesure                     | Implémentation                                                                                                                                     | Vérification            |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Transport                  | HTTPS partout (Traefik, Let's Encrypt), HTTP redirigé, HSTS 1 an                                                                                   | essai local             |
| En-têtes                   | `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`                                                                                 | essai local             |
| Cloisonnement              | Base et stockage sur un réseau interne sans accès sortant ; base jamais publiée ; console MinIO désactivée                                         | essai local             |
| Moindre privilège          | Conteneurs applicatifs sous utilisateur non root ; API avec un compte de service S3 limité à son bucket ; chaque service ne reçoit que ses secrets | revue du Compose        |
| Chaîne d'approvisionnement | Images épinglées par empreinte ; image d'exécution sans outils de développement ; audit npm à 0 vulnérabilité                                      | build                   |
| Mises à jour du Desktop    | HTTPS uniquement ; empreinte SHA-512 ; signature de l'éditeur exigée si `WIN_PUBLISHER_NAME`                                                       | tests unitaires         |
| Rétention                  | Purges périodiques des jetons, sessions et journaux                                                                                                | `retention.int.test.ts` |

## Desktop

| Mesure                 | Implémentation                                                                                                                                                                         | Test                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Isolation du renderer  | `contextIsolation`, `sandbox`, `nodeIntegration: false`, CSP, navigation bloquée                                                                                                       | E2E `auth.e2e.ts`           |
| IPC                    | Émetteur vérifié, canaux déclarés, requêtes **et** réponses validées par zod                                                                                                           | `ipc-dispatcher.test.ts`    |
| Refresh token          | Connu du seul processus principal ; chiffré par l'OS (`safeStorage` : DPAPI sous Windows) ; jamais écrit en clair (si le chiffrement est indisponible, la session n'est pas mémorisée) | `auth-manager.test.ts`, E2E |
| Renouvellement         | Un seul refresh en vol (évite les faux positifs de réutilisation)                                                                                                                      | `auth-manager.test.ts`      |
| Identifiant d'appareil | UUID aléatoire d'installation, jamais un identifiant matériel, jamais utilisé seul pour authentifier                                                                                   | —                           |

## HTTP

- CORS restreint à `CORS_ORIGINS` (API et Socket.IO), en-tête `X-Powered-By` supprimé.
- Erreurs internes : détail uniquement dans les logs serveur, réponse générique avec `requestId`.
- `TRUST_PROXY=true` derrière Traefik pour journaliser l'IP réelle.

## Limites connues

- Pas de MFA (évolution prévue).
- Application Windows non signée à ce jour (certificat à acquérir) : bloquée sur les postes protégés par
  le contrôle intelligent des applications, avertissement SmartScreen ailleurs.
- Le verrouillage par compte peut être déclenché volontairement par un tiers qui connaît l'identifiant
  (déni de service ciblé, limité à 15 minutes) — compromis classique, à réévaluer avec un CAPTCHA ou une
  vérification progressive.
- Bureau à distance : les fenêtres élevées (administrateur, UAC) ne sont pas pilotables depuis un processus
  non élevé, sans contournement ; macOS et Linux non testés.
- Le bus de révocation et le registre de présence Socket.IO sont en mémoire : à relayer par Redis en cas de
  déploiement multi-instance.
