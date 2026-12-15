# Bureau à Distance

Application Desktop de collaboration : messagerie, appels audio/vidéo, partage de fichiers,
partage d'écran et contrôle de bureau à distance **avec consentement explicite**.

> **Statut : développement terminé (phases 1 à 6).** Les huit scénarios des critères d'acceptation sont validés
> de bout en bout ; la pile de production a été essayée en local. Reste le déploiement sur un serveur réel et la
> signature de l'application Windows (voir [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).


## Ce qui fonctionne aujourd'hui

- **Authentification complète** : inscription, connexion (e-mail ou nom d'utilisateur), vérification de
  l'e-mail, mot de passe oublié, refresh token à rotation avec détection de réutilisation, déconnexion,
  déconnexion de tous les appareils, liste et révocation des sessions, verrouillage anti-force brute,
  limitation de débit, journal d'audit.
- **Chat** : conversations privées et de groupe (rôles, gestion des membres), messages en temps réel,
  réponses, modification, suppression, réactions, accusés « reçu » et « lu », indicateur de saisie, historique
  paginé, envoi sans doublon après coupure (renvoi automatique à la reconnexion).
- **Fichiers** : dépôt direct sur le stockage (URLs présignées, multipart pour les gros fichiers), contrôle du
  contenu (exécutables refusés), pièces jointes dans le chat avec aperçu des images, partage avec une personne
  ou une conversation, liens temporaires, renommage, suppression.
- **Appels** : audio et vidéo, individuels et de groupe (mesh, 6 participants), sonnerie, refus, micro et
  caméra, choix des périphériques, partage d'écran via un sélecteur, relais TURN avec identifiants
  éphémères, historique.
- **Bureau à distance** : demande, consentement du propriétaire dans une boîte de dialogue native (refuser, vue
  seule, vue et contrôle), écran partagé, souris et clavier validés sur l'ordinateur contrôlé, indicateur
  permanent, arrêt immédiat (bouton, Ctrl+Alt+Fin), fin automatique (durée, coupure, révocation), historique.
- **Résilience** : reconnexion automatique, rattrapage des messages manqués, renvoi sans doublon, sessions
  obsolètes refusées, arrêt de sécurité de l'ordinateur contrôlé coupé du serveur.
- **Production** : images Docker, Compose (Dokploy ou Traefik + HTTPS), TURN, sauvegardes et restauration,
  purges de rétention, journaux JSON, installateur Windows, signature et mises à jour automatiques.
- **Utilisateurs et appareils** : profil (nom, message et statut de présence, mode invisible), recherche
  d'utilisateurs, liste des appareils en direct, renommage, dissociation à distance, autorisation du contrôle
  à distance (activable seulement depuis l'appareil concerné).
- **Desktop** : écrans de connexion, d'inscription et de réinitialisation ; session restaurée au démarrage ;
  aucun jeton dans l'interface : appels API et Socket.IO tenus par le processus principal ;
  refresh token chiffré par Windows (DPAPI).
- **Temps réel** : connexion Socket.IO authentifiée, coupée immédiatement à la révocation ; présence des
  utilisateurs (limitée aux conversations communes) et des appareils.
- **Base de données** : schéma complet migré (PostgreSQL 18), contraintes `CHECK` incluses.
- **Infrastructure** : développement (PostgreSQL, MinIO, coturn, Mailpit) et production (voir DEPLOYMENT.md).
- **Qualité** : TypeScript strict, ESLint, Prettier ; tests unitaires et d'intégration sur vraie base,
  et tests E2E Playwright de l'application Electron (dont un scénario à deux utilisateurs simultanés).

## Démarrage rapide

Voir [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documentation

| Document                                    | Contenu                                                                                       |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md)     | Audit, décisions, diagrammes, risques, plan                                                   |
| [DATABASE.md](docs/DATABASE.md)             | Schéma, ERD, contraintes, rétention                                                           |
| [API.md](docs/API.md)                       | Routes REST implémentées                                                                      |
| [SOCKET_EVENTS.md](docs/SOCKET_EVENTS.md)   | Connexion temps réel et événements                                                            |
| [WEBRTC.md](docs/WEBRTC.md)                 | Appels, partage d'écran, TURN, mesh et SFU                                                    |
| [SECURITY.md](docs/SECURITY.md)             | Mesures de sécurité implémentées et testées                                                   |
| [RESILIENCE.md](docs/RESILIENCE.md)         | Coupures, reconnexions, rattrapage, intégration (scénario 8)                                  |
| [REMOTE_DESKTOP.md](docs/REMOTE_DESKTOP.md) | Bureau à distance : consentement, protocole, garde-fous, limites                              |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md)         | Production : Compose, Traefik/HTTPS, TURN, sauvegardes, installateur, signature, mises à jour |
| [DEVELOPMENT.md](docs/DEVELOPMENT.md)       | Installation, commandes, conventions                                                          |
| [CHANGELOG.md](CHANGELOG.md)                | Historique des versions                                                                       |
