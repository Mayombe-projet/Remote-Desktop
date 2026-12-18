import type { IconName } from '../components/Icon';

import type { AppSection } from '@bureau/shared';

export type SectionId = AppSection;

export interface Section {
  id: SectionId;
  label: string;
  /** Raccourci clavier : Ctrl/Cmd + chiffre. */
  shortcut: string;
  /** Phase du plan de développement qui livrera ce module. */
  phase: string;
  description: string;
  icon: IconName;
}

export const sections: readonly Section[] = [
  {
    id: 'dashboard',
    icon: 'home',
    label: 'Accueil',
    shortcut: '0',
    phase: '—',
    description: 'Ce qui vous attend : messages non lus, appels manqués, appareils.',
  },
  {
    id: 'conversations',
    icon: 'chat',
    label: 'Conversations',
    shortcut: '1',
    phase: '4.3',
    description: 'Messages privés et groupes.',
  },
  {
    id: 'calls',
    icon: 'phone',
    label: 'Appels',
    shortcut: '2',
    phase: '4.5',
    description: 'Historique de vos appels audio et vidéo.',
  },
  {
    id: 'recordings',
    icon: 'record',
    label: 'Enregistrements',
    shortcut: '3',
    phase: '—',
    description: 'Les appels que vous avez enregistrés sur cet ordinateur.',
  },
  {
    id: 'files',
    icon: 'folder',
    label: 'Fichiers',
    shortcut: '4',
    phase: '4.4',
    description: 'Documents personnels et partagés.',
  },
  {
    id: 'devices',
    icon: 'devices',
    label: 'Appareils',
    shortcut: '5',
    phase: '4.2',
    description: 'Vos appareils, leur état et vos sessions ouvertes.',
  },
  {
    id: 'remote',
    icon: 'remote',
    label: 'Bureau distant',
    shortcut: '6',
    phase: '4.6',
    description: 'Contrôle d’un ordinateur avec l’accord explicite de son propriétaire.',
  },
  {
    id: 'profile',
    icon: 'user',
    label: 'Profil',
    shortcut: '7',
    phase: '4.2',
    description: 'Votre identité et votre statut de présence.',
  },
  {
    id: 'settings',
    icon: 'settings',
    label: 'Paramètres',
    shortcut: '8',
    phase: '—',
    description: 'Apparence, notifications, conversations, appels et démarrage.',
  },
];
