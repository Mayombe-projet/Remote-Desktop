# DATABASE — Schéma PostgreSQL

Source de vérité : [`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma) (Prisma 7.10.1).
Migrations : `…_init` (schéma initial et contraintes `CHECK`), `…_chat_read_pointers` (phase 4.3 :
pointeurs d'accusés, suppression de `message_receipts`), `…_files_upload_id` (phase 4.4 : identifiant
d'upload multipart en cours, index `(status, created_at)` pour le nettoyage des dépôts abandonnés). Phase 4.5 :
`…_calls_peer_id` (identifiant de pair du participant), `…_call_participant_unique` (une ligne par
utilisateur et par appel).

## Conventions

- Clés primaires **UUID v7** (`uuid(7)`) : ordonnées dans le temps → index B-tree compacts, pagination stable.
  Exception : journaux à fort volume (`call_events`, `remote_session_events`, `audit_logs`) en `BIGSERIAL`.
- Toutes les dates en `timestamptz(3)`, stockées en UTC.
- Noms de tables et colonnes en `snake_case` (`@@map` / `@map`).
- Secrets (refresh tokens, jetons de vérification, liens de partage) : **seul le hash SHA-256 est stocké**.
- Suppression logique (`deleted_at`) pour `users`, `conversations`, `messages`, `files` : préserve l'intégrité
  des historiques. Les autres entités sont supprimées physiquement en cascade.

## ERD

```mermaid
erDiagram
  users ||--o| user_profiles : "a"
  users ||--o{ devices : "possède"
  users ||--o{ user_sessions : "ouvre"
  users ||--o{ verification_tokens : "reçoit"
  devices |o--o{ user_sessions : "porte"
  user_sessions ||--o{ refresh_tokens : "rotation"

  users ||--o{ conversation_members : "membre"
  conversations ||--o{ conversation_members : "contient"
  conversations ||--o{ messages : "contient"
  users ||--o{ messages : "envoie"
  messages |o--o{ messages : "répond à"
  messages ||--o{ message_attachments : "joint"
  files ||--o{ message_attachments : "référencé"
  messages ||--o{ message_reactions : ""

  conversations |o--o{ calls : "héberge"
  calls ||--o{ call_participants : ""
  calls ||--o{ call_events : ""

  users ||--o{ files : "possède"
  files ||--o{ file_permissions : ""
  files ||--o{ file_shares : ""
  conversations |o--o{ file_permissions : "bénéficiaire"

  devices ||--o{ remote_sessions : "hôte"
  users ||--o{ remote_sessions : "demande"
  remote_sessions ||--o{ remote_session_participants : ""
  remote_sessions ||--o| remote_session_permissions : "portée"
  remote_sessions ||--o{ remote_session_events : ""

  users |o--o{ audit_logs : "acteur"
```

## Justification des choix

| Table / contrainte                                                             | Raison                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verification_tokens` (hors liste minimale)                                    | Vérification e-mail et réinitialisation de mot de passe exigent des jetons à usage unique, expirables.                                                                                                                                                                           |
| `devices (user_id, installation_id)` unique                                    | Un appareil = une installation par utilisateur ; `installation_id` est un UUID aléatoire, **jamais** un identifiant matériel ni un moyen d'authentification.                                                                                                                     |
| `devices.remote_control_enabled` = `false` par défaut                          | Un appareil n'est contrôlable qu'après opt-in explicite du propriétaire.                                                                                                                                                                                                         |
| `refresh_tokens.replaced_by_id` unique                                         | Chaîne de rotation : réutiliser un jeton déjà consommé ⇒ révocation de toute la session (détection de vol).                                                                                                                                                                      |
| `conversations.direct_key` unique                                              | Garantit **une seule** conversation privée par paire d'utilisateurs, même en cas de requêtes concurrentes.                                                                                                                                                                       |
| `conversation_members.left_at`                                                 | L'historique reste lisible, mais l'autorisation exige `left_at IS NULL`.                                                                                                                                                                                                         |
| `messages (sender_id, client_message_id)` unique                               | Idempotence : un renvoi après reconnexion ne crée pas de doublon (scénario 8).                                                                                                                                                                                                   |
| `conversation_members.last_read_at` / `last_delivered_at` (phase 4.3)          | Accusés de lecture et de réception par **pointeur** : « tout ce qui a été créé jusqu'à cet instant est lu / reçu ». Une écriture par accusé au lieu d'une ligne par message et par destinataire. Le pointeur n'avance jamais en arrière (mise à jour conditionnelle).            |
| Suppression de `message_receipts` (phase 4.3)                                  | Prévue au cahier des charges, elle aurait grossi en messages × membres (un groupe de 50 personnes : 50 lignes par message) pour une information que les pointeurs donnent exactement. Supprimée vide, par migration. Un « lu par » détaillé se recalcule à partir des pointeurs. |
| Index `messages (conversation_id, created_at DESC, id DESC)`                   | Pagination par curseur de l'historique.                                                                                                                                                                                                                                          |
| `files.object_key` unique, `display_name` séparé                               | Renommage logique sans toucher l'objet S3.                                                                                                                                                                                                                                       |
| `files.status` (`PENDING → READY / QUARANTINED`)                               | Un fichier n'est téléchargeable qu'après vérification serveur (taille, magic bytes).                                                                                                                                                                                             |
| `files.upload_id` + index `(status, created_at)` (phase 4.4)                   | Un dépôt multipart en cours doit pouvoir être finalisé ou annulé (parties S3 libérées) ; l'index sert au nettoyage périodique des dépôts `PENDING` abandonnés.                                                                                                                   |
| `files.sha256` non renseigné (phase 4.4)                                       | Calculer l'empreinte exigerait de relire tout l'objet côté serveur (jusqu'à 2 Gio). Colonne conservée pour une vérification asynchrone ultérieure (antivirus, déduplication).                                                                                                    |
| `file_permissions` : utilisateur **ou** conversation                           | Partage privé ou de groupe. CHECK « exactement un bénéficiaire » ajouté en SQL dans la migration initiale (non exprimable en Prisma).                                                                                                                                            |
| `call_participants (call_id, user_id)` unique (phase 4.5)                      | Une ligne par utilisateur et par appel, réutilisée s'il quitte puis rejoint ; chaque passage est tracé dans `call_events`. `peer_id` : identifiant PeerJS signé, seul pair accepté pour ce participant.                                                                          |
| `remote_sessions.request_expires_at`                                           | Une demande non traitée expire (pas d'autorisation latente).                                                                                                                                                                                                                     |
| `remote_session_permissions` 1-1                                               | Portée explicite accordée par le propriétaire pour **cette** session (vue, souris, clavier…), avec durée maximale.                                                                                                                                                               |
| `remote_session_participants`                                                  | Prépare les observateurs en lecture seule sans changer le modèle.                                                                                                                                                                                                                |
| `remote_session_participants (session_id, role)` unique, `peer_id` (phase 4.6) | Un hôte et un contrôleur par session ; `peer_id` : identifiant PeerJS signé de chacun, seul pair accepté par l'autre côté. Remplace l'unicité `(session_id, user_id, device_id)`, qui ne garantissait pas un seul hôte et un seul contrôleur.                                    |
| `*_events` sans mouvements de souris                                           | On journalise le cycle de vie, pas les frappes ni les déplacements (vie privée, volume).                                                                                                                                                                                         |

## Rétention (par défaut, à valider avec le propriétaire du produit)

| Données                               | Durée                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `refresh_tokens` expirés / consommés  | purge à J+7                                                                                                  |
| `verification_tokens`                 | purge à J+7 après expiration ou usage                                                                        |
| `user_sessions` révoquées ou expirées | 90 jours (jetons supprimés avec elles)                                                                       |
| `audit_logs`, `remote_session_events` | 1 an                                                                                                         |
| `call_events`                         | 180 jours                                                                                                    |
| Fichiers supprimés                    | objet S3 effacé **dès la suppression** ; métadonnées purgées à J+30, sauf pièce jointe d'un message existant |

Implémenté en phase 6 (`apps/api/src/modules/maintenance/retention.service.ts`) : passage toutes les
`RETENTION_INTERVAL_HOURS` heures (6 par défaut), dans une transaction protégée par un verrou consultatif
PostgreSQL (une seule instance de l'API purge à la fois). Les comptes utilisateurs ne sont jamais
supprimés par la rétention. Testé par `retention.int.test.ts`.
