# Déploiement en production (phase 6)

Ce guide décrit la pile de production livrée dans `infra/docker/` et l'installateur Windows. La section
[Vérifications effectuées](#vérifications-effectuées) indique précisément ce qui a été essayé, et ce qui
ne l'a pas été.

## Vue d'ensemble

```mermaid
flowchart TB
  Internet((Internet))
  Internet -- "443/tcp (80 → redirection)" --> Traefik
  Internet -- "3478 udp/tcp, 5349 tcp (TLS facultatif),<br/>49160-49960 udp (relais)" --> coturn
  subgraph host["Hôte Docker (Dokploy ou serveur nu)"]
    Traefik -- "api.domaine (HTTP + WebSocket)" --> api
    Traefik -- "peer.domaine" --> peer
    Traefik -- "s3.domaine (URLs présignées)" --> minio
    Traefik -- "updates.domaine" --> updates
    subgraph data["réseau interne « data » (sans accès sortant)"]
      postgres[(postgres)]
      minio[(minio)]
      backup-db
      backup-files
    end
    migrate -. "avant chaque démarrage" .-> postgres
    api --> postgres
    api --> minio
    coturn["coturn (réseau de l'hôte)"]
  end
```

| Service        | Image                                        | Rôle                                                                |
| -------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| `api`          | `infra/docker/images/api.Dockerfile`         | API REST + Socket.IO, utilisateur `node`, journaux JSON             |
| `migrate`      | même Dockerfile, cible `migrate`             | `prisma migrate deploy`, exécuté puis arrêté avant chaque démarrage |
| `peer`         | `infra/docker/images/peer.Dockerfile`        | PeerServer (identifiants de pair signés)                            |
| `postgres`     | `postgres:18.7-alpine` (empreinte épinglée)  | Base de données, jamais publiée                                     |
| `minio`        | voir [Stockage S3](#stockage-s3)             | Fichiers ; console désactivée ; buckets privés                      |
| `minio-setup`  | idem                                         | Buckets et compte de service de l'API (jamais le compte root)       |
| `coturn`       | `coturn/coturn:4.19.2` (empreinte épinglée)  | STUN/TURN, réseau de l'hôte, relais vers réseaux privés interdit    |
| `updates`      | `nginx-unprivileged:1.29.8` (épinglée)       | Fichiers de mise à jour du Desktop, lecture seule                   |
| `backup-db`    | `postgres:18.7-alpine`                       | `pg_dump` quotidien, rotation                                       |
| `backup-files` | image MinIO (`mc`)                           | Miroir quotidien du bucket                                          |
| `traefik`      | `traefik:v3.8.0` — **surcouche facultative** | HTTPS Let's Encrypt (serveur sans Dokploy)                          |

## Prérequis

- Un serveur Linux avec Docker (Compose v2) et une IP publique.
- Un domaine et ces enregistrements DNS vers le serveur : `api.`, `peer.`, `s3.`, `updates.`, `turn.`.
- Pare-feu : 80 et 443 (TCP) ; 3478 (UDP et TCP) ; 5349 (TCP) si TURN sur TLS ; plage de relais UDP
  (`TURN_MIN_PORT`–`TURN_MAX_PORT`, par défaut 49160–49960).
- Un compte SMTP pour les e-mails (vérification, réinitialisation).

## Installation

1. Copier `infra/docker/.env.prod.example` en `infra/docker/.env.prod` (jamais versionné) et le remplir.
   Chaque secret doit être généré indépendamment, par exemple `openssl rand -base64 48`.
2. **Avec Dokploy** (qui fournit Traefik) : créer une application « Docker Compose » pointant sur
   `infra/docker/compose.prod.yml`, renseigner les variables, et `TRAEFIK_NETWORK=dokploy-network`
   (réseau de Dokploy ; vérifier aussi le nom de l'entrée HTTPS et du résolveur de certificats de
   l'instance, variables `TRAEFIK_ENTRYPOINT` et `TRAEFIK_CERTRESOLVER`).
3. **Sur un serveur sans Traefik** :

   ```sh
   docker network create traefik
   docker compose -f infra/docker/compose.prod.yml -f infra/docker/compose.traefik.yml \
     --env-file infra/docker/.env.prod up -d --build
   ```

4. Contrôler : `https://api.<domaine>/api/v1/health/ready` doit répondre
   `{"status":"ok","checks":{"database":"up","storage":"up"}}`.

Ordre de démarrage garanti par Compose : base saine → migrations terminées et buckets créés → API.

## Mise à jour du serveur

```sh
docker compose -f infra/docker/compose.prod.yml [-f infra/docker/compose.traefik.yml] \
  --env-file infra/docker/.env.prod up -d --build
```

Les migrations s'appliquent automatiquement avant le redémarrage de l'API. Une sauvegarde manuelle
préalable est recommandée (voir ci-dessous).

## HTTPS et en-têtes

Certificats Let's Encrypt (défi TLS-ALPN sur 443) ; HTTP redirigé vers HTTPS. Sur chaque route :
HSTS (1 an, sous-domaines inclus), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`. L'API fait confiance au premier proxy (`TRUST_PROXY=true`) pour l'IP
réelle des clients. `ACME_CA_SERVER` permet d'utiliser l'environnement de test de Let's Encrypt.

## TURN

- `TURN_EXTERNAL_IP` : IP publique ; derrière un NAT, `IP_publique/IP_privée`.
- TURN sur TLS (utile derrière les pare-feu d'entreprise) : déposer `turn.crt` et `turn.key` (certificat
  de `turn.<domaine>`) dans `infra/docker/coturn/certs/` (ou `TURN_CERTS_DIR`), puis ajouter
  `turns:turn.<domaine>:5349?transport=tcp` à `TURN_SERVER_URL`. Sans certificat, TLS est désactivé
  (message explicite au démarrage). Le renouvellement de ce certificat n'est **pas automatisé**.
- Identifiants éphémères (HMAC, 1 h) ; relais vers les réseaux privés et la boucle locale interdit.

## Stockage S3

Aucune image Docker officielle de MinIO n'est plus publiée. L'image par défaut est le fork communautaire
`pgsty/minio` utilisé en développement, **épinglé par empreinte**. C'est une **décision d'exploitation à
confirmer** : `MINIO_IMAGE` permet d'utiliser une image construite depuis les sources (AGPL) ou un autre
service compatible S3. L'API n'utilise que le protocole S3 ; les buckets sont privés et seules les URLs
présignées émises par l'API (5 min) donnent accès aux fichiers.

## Sauvegardes et restauration

- `backup-db` : une sauvegarde au démarrage (après les migrations), puis chaque jour à `BACKUP_HOUR`
  (UTC) ; format `pg_dump` personnalisé ; conservation `BACKUP_RETENTION_DAYS` jours (14 par défaut).
- `backup-files` : miroir quotidien du bucket (reflète l'état courant).
- Emplacement : volume `backups`, ou un dossier de l'hôte via `BACKUP_DIR`.
- **Copie hors site non fournie** : à mettre en place (rsync, restic, rclone… vers un autre site), sans
  quoi la perte du serveur emporte aussi les sauvegardes.

Restauration de la base (API arrêtée) :

```sh
docker compose -f infra/docker/compose.prod.yml --env-file infra/docker/.env.prod stop api
docker compose -f infra/docker/compose.prod.yml --env-file infra/docker/.env.prod exec backup-db \
  sh /scripts/restore-db.sh /backups/db/bureau-AAAAMMJJ-HHMMSS.dump
docker compose -f infra/docker/compose.prod.yml --env-file infra/docker/.env.prod start api
```

L'archive est vérifiée (`pg_restore --list`) avant toute modification ; la restauration s'exécute en
une seule transaction.

## Rétention des données

L'API purge toutes les 6 h (`RETENTION_INTERVAL_HOURS`) les données dont la durée de conservation est
écoulée (détail : DATABASE.md). Un verrou PostgreSQL garantit qu'une seule instance purge à la fois.

## Supervision

- Contrôles de santé Docker sur tous les services permanents (API, PeerServer, base, stockage, Traefik,
  serveur de mises à jour).
- Sondes HTTP : `/api/v1/health` (vivacité) et `/api/v1/health/ready` (base et stockage joignables), à
  brancher sur un outil de surveillance externe (alerte si non-200).
- Journaux : JSON, une ligne par entrée (`LOG_FORMAT=json`), rotation Docker (5 × 20 Mo par service).
- Non fourni : métriques (Prometheus), alerting et centralisation des journaux.

## Desktop

### Construction

| Commande                                 | Résultat                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `npm run pack:win -w @bureau/desktop`    | Application non installée (`release/<version>/win-unpacked`)           |
| `npm run release:win -w @bureau/desktop` | Installateur NSIS, `latest.yml` et `.blockmap` (pour les mises à jour) |

`release:win` refuse de construire si `MAIN_VITE_API_URL` ou `MAIN_VITE_UPDATE_URL` ne sont pas en HTTPS
(ces adresses sont figées dans l'application à la compilation).

### Signature (indispensable)

Sans signature, Windows avertit l'utilisateur (SmartScreen) et **bloque purement et simplement**
l'application sur les postes protégés par le contrôle intelligent des applications / Device Guard. C'est
le cas du poste de développement utilisé : l'application empaquetée non signée n'a pas pu y être lancée,
et la construction de l'installateur y échoue, car electron-builder doit exécuter un programme
intermédiaire non signé pour générer le désinstalleur.

- Certificat de signature de code (idéalement EV ou service de signature reconnu) : variables `CSC_LINK`
  et `CSC_KEY_PASSWORD`.
- `WIN_PUBLISHER_NAME` : titulaire exact du certificat. Les mises à jour non signées par ce titulaire
  sont alors refusées par l'application.
- `REQUIRE_SIGNING=1` : la construction échoue si la signature n'a pas lieu.
- `.github/workflows/release-desktop.yml` : pipeline de publication signée sur un runner Windows
  (**modèle non exécuté** : le dépôt n'est pas encore sur GitHub).

### Mises à jour automatiques

L'application installée vérifie `MAIN_VITE_UPDATE_URL` 30 s après le démarrage puis toutes les 6 h,
télécharge en arrière-plan, vérifie l'empreinte SHA-512 (et la signature si `WIN_PUBLISHER_NAME` est
défini), puis installe au prochain redémarrage ou sur demande (Paramètres → « Redémarrer et installer »).
Seules les adresses HTTPS sont acceptées (boucle locale tolérée pour les essais).

Publier une version : déposer l'installateur, `latest.yml` et le `.blockmap` dans le dossier servi par
`updates` (`UPDATES_DIR`, par défaut `infra/docker/updates/files`). Déposer `latest.yml` **en dernier**.

## Vérifications effectuées

Le 2026-12-03, sur Windows 11 avec Docker Desktop, avec un domaine local `bureau.localhost` et le
certificat par défaut de Traefik (Let's Encrypt ne peut pas certifier un domaine local) :

| Vérifié                                                                                                                                                                                                     | Résultat                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Construction des images API, migrations et PeerServer                                                                                                                                                       | OK                                                   |
| Pile complète avec la surcouche Traefik : tous les services sains, migrations appliquées, buckets créés                                                                                                     | OK                                                   |
| HTTPS, redirection HTTP → HTTPS, en-têtes de sécurité, base non publiée, bucket privé (403 anonyme), aucune liste de fichiers                                                                               | OK                                                   |
| Parcours réel via Traefik : inscription, e-mail envoyé par SMTP, connexion, Socket.IO en WSS, dépôt et téléchargement par URLs présignées publiques, URL altérée refusée, serveurs ICE et identifiants TURN | OK                                                   |
| coturn démarré (TLS désactivé faute de certificat, message explicite)                                                                                                                                       | OK                                                   |
| Sauvegarde de la base, restauration probante (données postérieures effacées), archive corrompue refusée sans toucher à la base                                                                              | OK                                                   |
| Miroir des fichiers                                                                                                                                                                                         | OK                                                   |
| Purges de rétention                                                                                                                                                                                         | tests d'intégration                                  |
| Application empaquetée : contenu du paquet (module natif hors asar, pages annexes, binaires d'autres OS exclus), connexion réelle                                                                           | OK (archive lancée par le binaire Electron officiel) |

**Non vérifié** : déploiement sur un serveur réel et Dokploy ; certificats Let's Encrypt ; relais TURN
depuis Internet ; TURN sur TLS ; lancement de l'exécutable et de l'installateur (bloqués sans signature
sur ce poste) ; cycle complet de mise à jour automatique (nécessite une application installée et signée) ;
pipeline GitHub Actions.
