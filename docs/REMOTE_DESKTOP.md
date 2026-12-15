# Bureau à distance (phase 4.6)

Un utilisateur (le **contrôleur**) peut voir et, si on l'y autorise, piloter l'ordinateur d'un autre
utilisateur (l'**hôte**). Rien ne se passe sans l'accord explicite du propriétaire, donné **sur l'ordinateur
contrôlé**, pour **une** session et pour une durée limitée.

## Conditions préalables

- L'appareil hôte a activé « Autoriser les demandes de contrôle à distance » (écran Appareils). Cette
  activation n'est possible que depuis l'appareil lui-même et avec une adresse e-mail vérifiée (phase 4.2).
- Le contrôleur est le propriétaire de l'appareil, ou partage une conversation active avec lui.
- L'appareil hôte est en ligne, et aucune autre session n'y est ouverte.

## Déroulement

```mermaid
sequenceDiagram
  participant C as Contrôleur (Desktop)
  participant API
  participant H as Hôte (processus principal)
  participant HR as Hôte (interface)
  C->>API: POST /remote-sessions/request {deviceId}
  API-)H: remote:request {session} (salle de l'appareil hôte uniquement)
  H->>H: boîte de dialogue NATIVE : Refuser / Vue seulement / Vue et contrôle
  H->>API: POST /remote-sessions/{id}/accept {allowMouse, allowKeyboard, durationMinutes}
  API-)C: remote:accepted {session}
  H->>H: écran principal présélectionné, indicateur, raccourci Ctrl+Alt+Fin
  H-)HR: remote:host-start {connection}
  HR->>HR: getDisplayMedia (source présélectionnée), ouverture du pair PeerJS
  C->>API: POST /remote-sessions/{id}/join
  API-)H: remote:controller-ready {sessionId, peerId}
  C->>HR: DataChannel « control » (fiable, ordonné)
  HR->>C: appel média : écran de l'hôte (réception seule chez le contrôleur)
  C->>HR: mouse.* / key.* (JSON, seq croissant)
  HR->>H: IPC remote:host-input {sessionId, message}
  H->>H: ControlSession : validation, puis pilote d'entrées
  Note over C,H: Fin : bouton Arrêter, indicateur, Ctrl+Alt+Fin, Déconnecter, expiration, coupure, révocation
  H->>API: POST /remote-sessions/{id}/terminate
  API-)C: remote:terminated {sessionId, reason}
```

Statuts : `PENDING` → `ACTIVE` → `TERMINATED` ; ou `REJECTED` ; ou `EXPIRED` (aucune réponse sous
`REMOTE_REQUEST_TTL_SECONDS`, 60 s par défaut).

## Garde-fous

| Risque                               | Mesure                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consentement forcé ou simulé         | Boîte de dialogue **native** (`dialog.showMessageBox`) ouverte par le processus principal : ni l'interface web ni le contrôleur ne peuvent y répondre. Refus par défaut (Entrée/Échap). Fermée automatiquement si la demande expire ou est annulée pendant son affichage.                                                                                                             |
| Acceptation depuis un autre appareil | L'API n'accepte `accept` / `reject` que depuis l'appareil hôte lui-même (`403` sinon).                                                                                                                                                                                                                                                                                                |
| Usurpation du contrôleur             | `join` uniquement depuis l'appareil qui a fait la demande. L'hôte n'accepte la connexion de données que du pair annoncé par le serveur (`remote:controller-ready`) ; le contrôleur n'accepte le flux vidéo que du pair de l'hôte. Identifiants de pair signés (phase 4.5).                                                                                                            |
| Entrées malveillantes ou malformées  | Chaque message passe par `ControlSession` (processus principal) **avant** le pilote : taille ≤ 512, schéma zod, session en cours, autorisation non expirée, permission souris/clavier, `seq` strictement croissant, débit (240 déplacements/s, 60 autres événements/s).                                                                                                               |
| Touches ou boutons bloqués           | Touches et boutons enfoncés suivis ; tous relâchés à la fin de la session, quelle qu'en soit la cause. Le contrôleur relâche aussi ses touches quand sa fenêtre perd le focus.                                                                                                                                                                                                        |
| Session oubliée                      | Durée bornée (60 min par défaut, 5 à 480) ; indicateur permanent (fenêtre toujours au premier plan, non masquable sans arrêter) et bandeau dans l'application ; arrêt immédiat par le bouton, l'indicateur, `Ctrl+Alt+Fin` (raccourci global) ou en fermant l'indicateur.                                                                                                             |
| Coupure réseau                       | Appareil hôte ou contrôleur hors ligne plus de `REMOTE_DISCONNECT_GRACE_SECONDS` (15 s) : session terminée par le serveur. L'ordinateur contrôlé qui perd lui-même le serveur arrête seul au même terme (le canal WebRTC peut survivre) et revérifie la session à la reconnexion (phase 5, voir RESILIENCE.md). Au redémarrage de l'API, les sessions encore ouvertes sont clôturées. |
| Révocation                           | Désactiver le contrôle à distance ou dissocier l'appareil termine immédiatement la session (`revoked`).                                                                                                                                                                                                                                                                               |
| Pilote de test en production         | `BUREAU_INPUT_DRIVER=record:<fichier>` n'est accepté que dans une application **non empaquetée**.                                                                                                                                                                                                                                                                                     |
| Traçabilité                          | `remote_session_events` (demande, acceptation, refus, entrée du contrôleur, fin et motif) et `audit_logs` (`remote.*`).                                                                                                                                                                                                                                                               |

Aucune image ne transite par l'API ni par Socket.IO : la vidéo et les commandes passent en WebRTC
(DTLS-SRTP / DTLS-SCTP), en direct ou par le relais TURN.

## Protocole de contrôle

Messages JSON sur le DataChannel `control`, définis dans `packages/shared/src/remote/control-events.ts` :

| Type                      | Champs                                                              |
| ------------------------- | ------------------------------------------------------------------- |
| `mouse.move`              | `seq`, `x`, `y` normalisés dans [0, 1]                              |
| `mouse.down` / `mouse.up` | `seq`, `button` : `left` `right` `middle`                           |
| `mouse.scroll`            | `seq`, `dx`, `dy` entiers dans [-50, 50]                            |
| `key.down` / `key.up`     | `seq`, `key` : touche spéciale autorisée ou un caractère imprimable |
| `display.select`          | prévu, refusé (`unsupported`) pour l'instant                        |

Coordonnées : le contrôleur normalise par rapport à l'image **réellement affichée** (bandes noires de
`object-fit: contain` exclues). L'hôte les convertit en pixels **physiques** de l'écran partagé :
Electron raisonne en pixels indépendants de la densité (DIP), libnut en pixels physiques ; la conversion
utilise `screen.dipToScreenRect` (Windows, Linux). Exemple vérifié : écran 1920×1080 à 125 % = 1536×864 DIP.

## Pilote d'entrées : libnut plutôt que Nut.js

Le cahier des charges prévoyait Nut.js. `@nut-tree-fork/nut-js` (seul fork publié sur npm) embarque `jimp`
pour la capture et la recherche d'images, fonctions inutiles ici, et apportait **7 vulnérabilités** à l'audit
npm ; son paquet intermédiaire `libnut` dépend lui aussi de `jimp`. L'application utilise donc directement
les bindings natifs de la même bibliothèque, `@nut-tree-fork/libnut-win32` / `-darwin` / `-linux` (2.7.5),
chargés à la première entrée d'une session acceptée : mêmes primitives (`moveMouse`, `mouseToggle`,
`scrollMouse`, `keyToggle`, `typeString`), **0 vulnérabilité**. L'interface `InputController`
(`apps/desktop/src/main/remote/input-controller.ts`) permet de changer de pilote sans toucher au reste.

Touches : touches spéciales → noms libnut ; caractère ASCII imprimable → touche correspondante ; autre
caractère (é, €…) → saisie de texte à l'appui. `CapsLock` est ignorée (non prise en charge par libnut).

## Tests

| Niveau       | Fichier                                     | Couverture                                                                                                                                                     |
| ------------ | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Intégration  | `apps/api/test/remote.int.test.ts` (12)     | demande, acceptation depuis l'hôte seulement, refus, join, fin par chaque partie, demande expirée, durée bornée, révocation, coupure après déconnexion, droits |
| Unitaire     | `apps/desktop/test/control-session.test.ts` | validation, permissions, rejeu, débit, conversion DPI, relâchement                                                                                             |
| Unitaire     | `apps/desktop/test/remote-host.test.ts`     | consentement, vue seule, autre session, arrêt local, fin serveur, expiration pendant le consentement                                                           |
| Unitaire     | `apps/desktop/test/remote-input.test.ts`    | normalisation (bandes noires), touches, molette, séquence                                                                                                      |
| Bout en bout | `apps/desktop/e2e/remote.e2e.ts`            | scénario 7 avec deux applications : consentement, écran reçu, souris et clavier exécutés, indicateur et arrêt, vue seule, refus, historique                    |
| Bout en bout | idem, `BUREAU_E2E_NATIVE_INPUT=1`           | pilote **natif réel** : curseur déplacé au centre de l'écran puis remis en place (aucun clic, aucune touche)                                                   |

Dans l'E2E, seules deux choses sont simulées : la réponse à la boîte de dialogue native (programmée) et le
pilote d'entrées (enregistrement dans un fichier). Le reste est réel : API, base, Socket.IO, PeerServer,
WebRTC, capture d'écran de Chromium, validation dans le processus principal.

## Limites connues

- Écran principal uniquement (`display.select` non pris en charge).
- Windows : les fenêtres exécutées en administrateur, l'invite UAC et l'écran de verrouillage ne reçoivent pas
  les entrées d'un processus non élevé ; aucun contournement n'est tenté.
- macOS : nécessite les autorisations Accessibilité et Enregistrement de l'écran ; Linux : X11 uniquement
  (libnut ne gère pas Wayland). Ces deux plateformes **n'ont pas été testées** ; seul Windows 11 l'a été.
- Pas de presse-papiers partagé ni de transfert de fichiers pendant la session.
- Un seul contrôleur par session (le modèle `remote_session_participants` prévoit des observateurs).
