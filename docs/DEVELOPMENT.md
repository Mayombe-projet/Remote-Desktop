# DEVELOPMENT — Guide du développeur

## Prérequis

- Node.js ≥ 22.12 (24 LTS recommandé ; testé avec 26.13)
- npm ≥ 11
- Docker Desktop **démarré**
- VS Code (extensions recommandées dans `.vscode/extensions.json`)

## Installation

```powershell
npm install
Copy-Item .env.example .env   # puis remplacer chaque "change-me" (voir la commande de génération en tête du fichier)
npm run build -w @bureau/shared
```

npm 11 bloque les scripts d'installation non approuvés ; ceux du projet sont listés dans `allowScripts`
(racine `package.json`) : `prisma`, `@prisma/engines`, `esbuild`, `argon2`.
Electron 45 télécharge son binaire au premier lancement (`node node_modules/electron/install.js` pour le forcer).

## Lancer en local

```powershell
npm run infra:up        # PostgreSQL (5433), MinIO (9000/9001) + initialisation, coturn (3478), Mailpit (1025/8025)
npm run db:migrate      # applique les migrations Prisma
npm run dev:api         # http://localhost:3000/api/v1/health
npm run dev:peer        # PeerServer sur :9100 (indispensable aux appels)
npm run dev:desktop     # Electron + Vite (HMR)
```

| Service                  | Adresse                                                                |
| ------------------------ | ---------------------------------------------------------------------- |
| API / Socket.IO          | http://localhost:3000                                                  |
| PostgreSQL               | localhost:**5433** (5432 est souvent pris par une installation locale) |
| MinIO (console)          | http://localhost:9001                                                  |
| Mailpit (e-mails de dev) | http://localhost:8025                                                  |
| PeerServer               | http://localhost:9100                                                  |

`npm run infra:ps` affiche l'état des conteneurs, `npm run infra:logs` leurs journaux.

MinIO est initialisé par le service `minio-setup` (une fois, de façon idempotente) : buckets privés
`bureau-files` et `bureau-files-test`, politique `bureau-api` et compte de service `S3_ACCESS_KEY` /
`S3_SECRET_KEY`. L'API n'utilise jamais les identifiants root.

### Nouvelle migration Prisma

```powershell
npm exec -w @bureau/api -- prisma migrate dev --name <nom_de_la_migration>
```

```powershell
npm run db:generate
```

(`npm run db:migrate -- --name x` ne convient pas : l'option serait transmise à `prisma generate`.)

### Appels et TURN en développement

- `STUN_SERVER_URL` et `TURN_SERVER_URL` doivent viser l'**adresse réseau** de la machine (ex. Wi-Fi
  `192.168.x.y`), pas `localhost` : WebRTC ignore l'interface de bouclage. À mettre à jour si l'IP change.
- `BUREAU_FORCE_RELAY=1` (variable d'environnement du Desktop) force le passage par TURN.
- Caméra et micro simulés (tests) : lancer Electron avec `--use-fake-device-for-media-stream
--use-fake-ui-for-media-stream`.

### Bureau à distance en développement

- `REMOTE_REQUEST_TTL_SECONDS` (60) et `REMOTE_DISCONNECT_GRACE_SECONDS` (15) : délai de réponse à une
  demande et délai de grâce avant de couper une session dont un appareil s'est déconnecté (API).
- `BUREAU_INPUT_DRIVER=record:<fichier>` (Desktop non empaqueté uniquement) : les entrées validées sont
  écrites en JSON Lines au lieu de piloter la machine. Indispensable pour essayer à deux instances sur un
  même poste : sinon le curseur déplacé passe au-dessus de la visionneuse et produit de nouveaux mouvements.
- Pour tester à deux instances : chacune avec son `--user-data-dir`, et un compte dont l'e-mail est vérifié
  (Mailpit) pour activer « Autoriser les demandes de contrôle à distance ».

## Qualité

| Commande                                 | Rôle                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------ |
| `npm run typecheck`                      | TypeScript strict sur tous les paquets                                               |
| `npm run lint`                           | ESLint (typescript-eslint strict, `any` interdit)                                    |
| `npm run format` / `format:check`        | Prettier                                                                             |
| `npm test`                               | Vitest : unitaires + intégration API sur la base `bureau_test` (Docker requis)       |
| `npm run test:e2e`                       | Playwright : application Electron réelle (voir ci-dessous)                           |
| `npm run build`                          | Compile shared, puis API, PeerServer, Desktop                                        |
| `npm run pack:win -w @bureau/desktop`    | Application Windows empaquetée, non installée (`apps/desktop/release/`)              |
| `npm run release:win -w @bureau/desktop` | Installateur et fichiers de mise à jour (adresses HTTPS exigées, voir DEPLOYMENT.md) |

L'icône (`apps/desktop/build/icon.png`) est générée par `python apps/desktop/scripts/make-icon.py`.
`BUREAU_E2E_PACKAGED=asar` (ou `exe` sur un poste où l'exécutable peut être lancé) active le test du
paquet (`e2e/packaged.e2e.ts`), après `npm run pack:win`.

### Tests de bout en bout

```powershell
npm run build -w @bureau/api
npm run start:e2e -w @bureau/api   # API avec limitation de débit désactivée (tests uniquement)
npm run start -w @bureau/peer-server   # PeerServer (scénarios d'appels)
npm run test:e2e                   # dans un second terminal
```

`resilience.e2e.ts` (scénario 8) fait passer une application par un relais TCP local et indique son adresse
par `BUREAU_API_URL` (variable ignorée par une application empaquetée).

`BUREAU_E2E_NATIVE_INPUT=1` active en plus l'essai du pilote natif réel (le curseur de la machine bouge
quelques secondes puis revient à sa place ; aucun clic ni touche).

Les scénarios créent plusieurs comptes par minute : avec l'API normale, la limitation de débit (5 inscriptions
par minute et par IP) les bloquerait (`429`). `RATE_LIMIT_ENABLED=false` est refusé au démarrage en production.

Les tests d'intégration migrent automatiquement `TEST_DATABASE_URL` (nom obligatoirement suffixé `_test`)
et vident ses tables avant chaque test.

## Structure

```
apps/
  api/            NestJS — REST /api/v1 + Socket.IO ; Prisma (prisma/), tests d'intégration (test/)
    src/modules/  auth, users, realtime, audit, mail, prisma, health
  peer-server/    PeerServer (identifiants de pair signés)
  desktop/        Electron
    src/main/     processus principal (auth/ : client API, session, stockage chiffré)
    src/preload/  pont contextBridge typé
    src/renderer/ React, par fonctionnalité (features/auth, features/settings…)
    e2e/          tests Playwright
packages/
  shared/         contrats zod : auth, Socket.IO, IPC, DataChannel ; sous-chemin ./node
infra/docker/     compose.dev.yml, coturn/
docs/             documentation
```

## Conventions

- **Injection NestJS explicite** : `@Inject(Token)` sur chaque paramètre de constructeur (pas de dépendance
  à `emitDecoratorMetadata`, qu'esbuild et oxc n'émettent pas).
- Routes **protégées par défaut** ; `@Public()` pour les exceptions.
- Validation des entrées avec les schémas zod de `@bureau/shared` (`ZodValidationPipe`).
- Tout canal IPC est déclaré dans `packages/shared/src/ipc/channels.ts` ; le main valide requête et réponse,
  et renvoie `{ ok, data } | { ok: false, error }` (jamais d'exception brute vers le renderer).
- Aucune fonctionnalité simulée : un module non livré affiche un état vide explicite.
