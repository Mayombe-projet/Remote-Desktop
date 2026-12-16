# Déploiement sur Dokploy

Pas à pas pour déployer la pile de production (`infra/docker/compose.prod.yml`) sur un serveur Dokploy.
Détails techniques (sauvegardes, TURN, signature du Desktop) : [DEPLOYMENT.md](DEPLOYMENT.md).

## 1. Prérequis

- Un VPS Linux avec Dokploy installé et une **IP publique**.
- Le projet dans un **dépôt Git** accessible par Dokploy (GitHub, GitLab, Gitea…). Le dossier actuel
  n'est pas encore un dépôt Git : `git init`, commit, puis push vers le fournisseur choisi.
- Un domaine, par exemple `bureau.example.com`, avec ces enregistrements DNS **A** vers l'IP du serveur :

  | Nom                          | Rôle                                     |
  | ---------------------------- | ---------------------------------------- |
  | `api.bureau.example.com`     | API REST + Socket.IO                     |
  | `peer.bureau.example.com`    | PeerServer (appels)                      |
  | `s3.bureau.example.com`      | Téléchargement des fichiers (URLs signées) |
  | `updates.bureau.example.com` | Mises à jour du Desktop                  |
  | `turn.bureau.example.com`    | STUN/TURN (pas de HTTPS, ports directs)  |

- Pare-feu du serveur (et du fournisseur cloud) ouvert sur :
  - 80/tcp et 443/tcp (Traefik de Dokploy) ;
  - 3478/udp et 3478/tcp (STUN/TURN) ;
  - 49160–49960/udp (relais TURN) ;
  - 5349/tcp seulement si TURN sur TLS.
- Un compte SMTP (vérification des e-mails, mot de passe oublié).

## 2. Générer les variables

Sur votre poste, à la racine du projet :

```powershell
node scripts/gen-dokploy-env.mjs bureau.example.com 203.0.113.10 bureau-compose-abc123
```

- 2e argument : IP publique du serveur (derrière un NAT : `IP_publique/IP_privée`).
- 3e argument : nom interne de l'application Dokploy (étape 3). Il peut être ajouté plus tard en
  remplaçant `<APP_NAME>` dans le fichier.

Le fichier `infra/docker/.env.dokploy` est créé avec tous les secrets. Compléter `SMTP_HOST`,
`SMTP_USER` et `SMTP_PASSWORD`. **Ne pas le versionner** (déjà exclu par `.gitignore`) et le conserver en
lieu sûr : perdre `POSTGRES_PASSWORD` ou `S3_SECRET_KEY` rend les données existantes inaccessibles.

## 3. Créer l'application dans Dokploy

1. **Projects → Create Project**, puis **Create Service → Compose**.
2. **Compose Type** : `Docker Compose` (pas Stack).
3. **Provider** : votre dépôt Git et la branche.
4. **Compose Path** : `./infra/docker/compose.prod.yml`
5. Noter le **App Name** affiché (par ex. `bureau-compose-abc123`) et le reporter dans les trois chemins
   `UPDATES_DIR`, `TURN_CERTS_DIR` et `BACKUP_DIR`.
6. Onglet **Environment** : coller tout le contenu de `infra/docker/.env.dokploy`, puis **Save**.
7. Onglet **Domains** : **ne rien ajouter**. Les routes Traefik sont déjà déclarées par les labels du
   compose (`api.`, `peer.`, `s3.`, `updates.`) ; un domaine ajouté ici créerait une route en double.
8. Onglet **Advanced** : laisser **Isolated Deployment** désactivé (les services doivent rejoindre le
   réseau `dokploy-network`).
9. **Deploy**.

Ordre de démarrage automatique : PostgreSQL et MinIO sains → migrations et création des buckets → API.
Le premier déploiement construit les images (quelques minutes).

## 4. Vérifier

```powershell
curl https://api.bureau.example.com/api/v1/health/ready
```

Réponse attendue : `{"status":"ok","checks":{"database":"up","storage":"up"}}`.

Dans Dokploy (onglet **Logs** / **Monitoring**) :

- `migrate` et `minio-setup` : terminés avec le code 0 (c'est normal qu'ils soient arrêtés).
- `api`, `peer`, `postgres`, `minio`, `updates` : `healthy`.
- `coturn` : démarré ; le message « TLS désactivé » est normal sans certificat.

Le premier certificat Let's Encrypt peut prendre une minute ; une erreur de certificat au-delà indique
en général un DNS qui ne pointe pas encore vers le serveur.

## 5. Construire le Desktop pour ce serveur

Les adresses sont figées dans l'application à la compilation. Sur le poste Windows de build, depuis la
racine du projet.

Invite de commandes (cmd) :

```bat
set MAIN_VITE_API_URL=https://api-bureau.kotapona.app/api/v1
set MAIN_VITE_UPDATE_URL=https://updates-bureau.kotapona.app/
npm run release:win -w @bureau/desktop
```

PowerShell :

```powershell
$env:MAIN_VITE_API_URL = "https://api-bureau.kotapona.app/api/v1"
$env:MAIN_VITE_UPDATE_URL = "https://updates-bureau.kotapona.app/"
npm run release:win -w @bureau/desktop
```


Utiliser cette commande pour la création d'une nouvelle version:
```bash
npm version 0.6.1 -w @bureau/desktop --no-git-tag-version
```


Les variables ne valent que pour la fenêtre ouverte : les redéfinir avant chaque compilation.

Publier une version : copier l'installateur, le `.blockmap` puis **en dernier** `latest.yml` dans
`/etc/dokploy/compose/<APP_NAME>/files/updates/` sur le serveur. La signature de code est fortement
recommandée (voir DEPLOYMENT.md, « Signature »).

## 6. Mettre à jour

Pousser sur la branche, puis **Deploy** dans Dokploy (ou activer **Autodeploy** / le webhook). Les
migrations s'appliquent avant le redémarrage de l'API, et une sauvegarde de la base est faite au démarrage
de `backup-db`.

## Points d'attention

| Sujet               | À savoir                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| Dossiers persistants | Dokploy re-clone le dépôt à chaque déploiement : les fichiers déposés dans le dépôt seraient perdus. D'où `UPDATES_DIR`, `TURN_CERTS_DIR`, `BACKUP_DIR` dans `files/`. |
| Sauvegardes         | Restent sur le même serveur. Prévoir une copie hors site (rsync, restic, rclone) de `files/backups`.        |
| Résolveur Traefik   | Dokploy utilise `websecure` et `letsencrypt` par défaut. Si votre instance diffère, adapter `TRAEFIK_ENTRYPOINT` / `TRAEFIK_CERTRESOLVER`. |
| Port 3000           | Utilisé par l'interface Dokploy sur l'hôte ; sans conflit, l'API n'expose aucun port sur l'hôte.            |
| MinIO               | Image communautaire `pgsty/minio` épinglée (voir DEPLOYMENT.md, « Stockage S3 »).                           |
| Non testé           | Ce guide n'a pas encore été déroulé sur un vrai serveur Dokploy.                                            |
