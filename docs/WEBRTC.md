# WEBRTC — Appels audio, vidéo et partage d'écran

Statut : **phase 4.5** — appels individuels et de groupe (mesh), partage d'écran, relais TURN, historique.

## Architecture

```mermaid
flowchart LR
  subgraph A["Desktop A"]
    RA[Renderer<br/>getUserMedia, RTCPeerConnection<br/>MeshTransport / PeerJS]
    MA[Main<br/>API, Socket.IO, permissions]
  end
  subgraph B["Desktop B"]
    RB[Renderer]
    MB[Main]
  end
  API[API + Socket.IO<br/>qui participe ?]
  PS[PeerServer<br/>ID de pair signés]
  T[coturn<br/>STUN + TURN]
  MA -- REST / Socket.IO --> API
  MB -- REST / Socket.IO --> API
  RA -- WSS signalisation SDP/ICE --> PS
  RB -- WSS --> PS
  RA <-. "Médias DTLS-SRTP (direct)" .-> RB
  RA <-. "ou via relais" .-> T
  T <-. .-> RB
```

| Responsabilité                                          | Composant                                                      |
| ------------------------------------------------------- | -------------------------------------------------------------- |
| Qui appelle qui, qui a rejoint, fin d'appel, historique | API (`/calls`) + événements Socket.IO `call:*`                 |
| Échange SDP et candidats ICE                            | PeerServer (PeerJS), identifiants de pair **signés par l'API** |
| Transport des médias                                    | WebRTC, chiffré **DTLS-SRTP** (imposé par le navigateur)       |
| Traversée des NAT et pare-feu                           | STUN, puis TURN (UDP et TCP) avec identifiants éphémères       |

## Déroulement d'un appel

```mermaid
sequenceDiagram
  participant A as Appelant
  participant API as API + Socket.IO
  participant PS as PeerServer
  participant B as Appelé
  A->>API: POST /calls {conversationId, type}
  API-->>A: call (RINGING), peer (ID signé), iceServers (TURN éphémère)
  A->>PS: ouverture (ID vérifié)
  API-)B: call:incoming
  B->>API: POST /calls/{id}/join
  API-->>B: call (ACTIVE) avec le pair de A, peer de B, iceServers
  API-)A: call:participant-joined {peerId de B} + call:accepted
  B->>PS: ouverture
  B->>A: appel PeerJS (le nouvel arrivant appelle les présents)
  A->>A: pair de B annoncé par le serveur ? sinon refus
  A-->>B: Médias DTLS-SRTP (direct ou relayés)
  A->>API: POST /calls/{id}/end
  API-)B: call:ended {reason}
```

Règles du mesh :

- **Le nouvel arrivant appelle les présents**, qui se contentent de répondre : pas de collision d'offres.
- Une connexion entrante n'est acceptée que si son identifiant de pair est celui d'un participant
  **annoncé par le serveur** ; sinon le client relit l'appel auprès de l'API, puis refuse.
- Un participant = un appareil ; rejoindre à nouveau depuis le même appareil renouvelle l'identifiant de pair
  (reconnexion après une coupure de la signalisation).
- Capacité : `CALL_MAX_PARTICIPANTS` (6 par défaut). En mesh, chaque participant envoie son flux à tous les
  autres : la bande montante croît linéairement (≈ 1,5 Mbit/s par flux vidéo 720p). Au-delà de 4 à 6
  personnes, il faut un **SFU**.

## Partage d'écran

Second flux PeerJS (`metadata.kind = 'screen'`) vers chaque participant ; les connexions caméra ne sont pas
renégociées. Côté Desktop :

1. l'utilisateur choisit un écran ou une fenêtre dans le sélecteur de l'application (`screen:list-sources`) ;
2. le choix est mémorisé par le processus principal pour **un seul usage, pendant 15 s** ;
3. `getDisplayMedia` est alors servi par `setDisplayMediaRequestHandler` avec cette source uniquement.

Aucune capture sans ce choix explicite ; un bandeau « Vous partagez votre écran » reste visible.

## Relais TURN

- coturn en `use-auth-secret` : l'API délivre `username = <expiration>:<userId>` et
  `credential = base64(HMAC-SHA1(TURN_STATIC_AUTH_SECRET, username))`, valables `TURN_CREDENTIAL_TTL` (1 h).
- Le relais refuse les adresses privées (`denied-peer-ip`) : il ne peut pas servir à atteindre le réseau
  interne (SSRF).
- **Développement (Docker Desktop)** : les adresses de relais correspondent à l'IP interne du conteneur ;
  coturn est placé sur un réseau dédié avec l'IP fixe `172.29.0.10`, seule adresse autorisée
  (`--allowed-peer-ip`). WebRTC ignorant l'interface de bouclage, `STUN_SERVER_URL` et `TURN_SERVER_URL`
  doivent viser l'**adresse réseau** de la machine, pas `localhost`.
- **Production** : coturn en `network_mode: host` sur une IP publique, `external-ip` renseignée, ports
  3478 UDP/TCP, 5349 TLS et plage de relais 49160-49200 UDP ouverts ; aucune exception `allowed-peer-ip`.
- `BUREAU_FORCE_RELAY=1` (Desktop) impose `iceTransportPolicy: 'relay'` : diagnostic et tests.
- L'interface affiche le chemin effectif (« Connexion directe » ou « Relais TURN ») d'après les statistiques
  WebRTC (type du candidat local de la paire retenue).

## Résilience

| Situation                         | Comportement                                                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sonnerie sans réponse             | appel `MISSED` après `CALL_RING_TIMEOUT_SECONDS` (45 s)                                                                                                                                     |
| Refus de tous les invités         | appel `REJECTED`                                                                                                                                                                            |
| Appareil déconnecté du temps réel | quitte l'appel après `CALL_DISCONNECT_GRACE_SECONDS` (20 s), sauf reconnexion ; à la reconnexion, l'application revérifie l'appel et le quitte s'il est terminé ou si elle en a été retirée |
| Moins de deux participants        | appel `ENDED` (`reason: empty`)                                                                                                                                                             |
| Coupure du PeerServer             | médias établis maintenus ; reconnexion automatique de la signalisation                                                                                                                      |
| Redémarrage de l'API              | appels restés ouverts clôturés au démarrage                                                                                                                                                 |

## Évolution vers un SFU

Le renderer ne dépend que de l'interface `CallTransport` (`open`, `connect`, `disconnect`, `setScreen`,
`replaceTrack`, `close`). Un `SfuTransport` (LiveKit ou mediasoup) la remplacera ; l'API renverra alors
`topology: 'SFU'` et les informations de connexion au SFU au lieu des identifiants de pair.

## Limites connues

- Mesh : 6 participants au plus, qualité dépendante de la bande montante de chacun.
- Pas de chiffrement de bout en bout au-delà de DTLS-SRTP : avec un relais TURN, le relais ne voit que des
  paquets chiffrés ; avec un futur SFU, le serveur média aurait accès aux flux (insertable streams à étudier).
- Pas d'enregistrement des appels (évolution soumise à consentement).
- Sonnerie visuelle uniquement (pas de son).
