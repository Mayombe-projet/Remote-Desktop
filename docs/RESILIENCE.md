# Résilience et intégration (phase 5)

Critère d'acceptation (scénario 8) : _les connexions interrompues peuvent être rétablies proprement, sans
dupliquer les messages ni autoriser des sessions obsolètes._

## Comportement en cas de coupure

| Situation                                                          | Comportement                                                                                                                                                                                                                 |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Perte du serveur (réseau, redémarrage de l'API)                    | Socket.IO se reconnecte seul (1 s, puis délai croissant jusqu'à 15 s), avec un jeton frais à chaque tentative. L'état « Hors connexion » est affiché.                                                                        |
| Message écrit hors connexion                                       | Affiché « en attente », marqué en échec ; **renvoyé automatiquement** à la reconnexion avec le même `clientMessageId`.                                                                                                       |
| Réponse perdue (le serveur a enregistré, le client ne le sait pas) | Le client échoue au bout de 15 s au plus, puis renvoie avec le même `clientMessageId` : le serveur renvoie le message existant, sans le recréer ni le rediffuser (contrainte unique `(sender_id, client_message_id)`).       |
| Messages reçus pendant la coupure                                  | À la reconnexion : la conversation ouverte relit sa page la plus récente et la **fusionne** (messages manqués, modifiés ou supprimés, sans doublon) ; la liste des conversations (non-lus, derniers messages) est rechargée. |
| Session fermée ou révoquée pendant la coupure                      | Reconnexion refusée (la session est revérifiée en base à chaque handshake et chaque requête) ; refresh token refusé ; l'application revient à l'écran de connexion avec un message.                                          |
| Appel en cours                                                     | Médias WebRTC maintenus pendant une courte coupure. Au-delà de 20 s, le serveur retire le participant ; à la reconnexion, l'application revérifie l'appel et le quitte s'il est terminé ou si elle en a été retirée.         |
| Bureau à distance — ordinateur contrôlé coupé du serveur           | Le canal WebRTC direct peut survivre : sans nouvelles du serveur pendant 15 s, l'ordinateur contrôlé **arrête seul** la session (touches relâchées, indicateur fermé) ; le serveur la clôt de son côté au même terme.        |
| Bureau à distance — reconnexion                                    | L'ordinateur contrôlé et le contrôleur revérifient la session ; une session close entre-temps n'est jamais reprise (`join` et `accept` répondent `409`).                                                                     |
| PeerServer indisponible                                            | Médias établis maintenus ; reconnexion automatique de la signalisation PeerJS.                                                                                                                                               |

Les délais (15 s pour le bureau distant, 20 s pour les appels) sont configurables côté API
(`REMOTE_DISCONNECT_GRACE_SECONDS`, `CALL_DISCONNECT_GRACE_SECONDS`) ; la valeur par défaut du bureau distant
est partagée avec l'application (`REMOTE_DISCONNECT_GRACE_SECONDS` dans `@bureau/shared`).

## Vérifications d'intégration

| Chaîne                 | Vérifiée par                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Desktop ↔ API (HTTP)   | E2E de tous les scénarios (le processus principal fait tous les appels)                                                     |
| Socket.IO              | tests d'intégration `realtime`, `chat`, `calls`, `remote`, `resilience` ; E2E                                               |
| PeerJS / WebRTC / TURN | E2E appels (direct et relais TURN forcé), bureau distant                                                                    |
| PostgreSQL             | tests d'intégration sur une vraie base (`bureau_test`)                                                                      |
| MinIO                  | tests d'intégration fichiers contre MinIO réel ; E2E scénario 4                                                             |
| Déconnexions           | `resilience.int.test.ts`, `resilience.e2e.ts`, tests unitaires `remote-host`, `chat-state`, `call-state`, `realtime-client` |
| Erreurs et permissions | tests d'intégration de chaque module (`401`, `403`, `404`, `409`, `429`)                                                    |

### `apps/api/test/resilience.int.test.ts` (5 tests, plusieurs clients réels)

- Un appareil reconnecté retrouve sa diffusion et rattrape exactement les messages manqués ; l'autre appareil
  du même utilisateur n'est pas affecté.
- Réponse perdue puis renvois, dont simultanés : un seul message, diffusé une seule fois.
- Session fermée pendant la coupure : socket, API et refresh token refusés ; l'autre appareil continue.
- Bureau distant : reconnexion de l'hôte pendant le délai de grâce → la session continue ; au-delà → close,
  motif `device_offline`, impossible à ranimer.

### `apps/desktop/e2e/resilience.e2e.ts` (3 scénarios, coupures réelles)

L'application testée passe par un relais TCP (`e2e/net-relay.ts`) que le test coupe, rend sourd (réponses
perdues) ou rétablit ; elle suit son propre chemin de reconnexion. L'adresse de l'API est remplacée par
`BUREAU_API_URL`, accepté **uniquement** par une application non empaquetée.

1. Coupure pendant une conversation : messages manqués rattrapés, message écrit hors connexion renvoyé, puis
   réponse perdue suivie d'un renvoi ; la base contient chaque message exactement une fois.
2. Session fermée depuis un autre appareil pendant la coupure : retour à l'écran de connexion.
3. Bureau distant : l'ordinateur contrôlé perd le serveur ; les commandes passent encore pendant le délai de
   grâce (le risque est réel), puis il arrête seul, sans avoir pu recevoir l'ordre du serveur. Contre-épreuve
   faite : sans cet arrêt local, le test échoue.

## Limites connues

- Les messages en attente sont gardés en mémoire : fermer l'application pendant une coupure les perd (ils
  restent visibles comme « en échec » jusque-là). Une file persistante est une évolution possible.
- Le rattrapage relit la page la plus récente (30 messages) : au-delà, les plus anciens se chargent en
  remontant l'historique, comme d'habitude.
- Registre de présence et bus de révocation en mémoire : une seule instance d'API (Redis nécessaire pour
  plusieurs instances).
