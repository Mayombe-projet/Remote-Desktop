export type SectionId = 'conversations' | 'calls' | 'files' | 'devices' | 'remote' | 'profile' | 'settings';

export interface Section {
  id: SectionId;
  label: string;
  /** Raccourci clavier : Ctrl/Cmd + chiffre. */
  shortcut: string;
  /** Phase du plan de développement qui livrera ce module. */
  phase: string;
  description: string;
}

export const sections: readonly Section[] = [
  {
    id: 'conversations',
    label: 'Conversations',
    shortcut: '1',
    phase: '4.3',
    description: 'Messages privés et groupes.',
  },
  {
    id: 'calls',
    label: 'Appels',
    shortcut: '2',
    phase: '4.5',
    description: 'Historique de vos appels audio et vidéo.',
  },
  {
    id: 'files',
    label: 'Fichiers',
    shortcut: '3',
    phase: '4.4',
    description: 'Documents personnels et partagés.',
  },
  {
    id: 'devices',
    label: 'Appareils',
    shortcut: '4',
    phase: '4.2',
    description: 'Vos appareils, leur état et vos sessions ouvertes.',
  },
  {
    id: 'remote',
    label: 'Bureau distant',
    shortcut: '5',
    phase: '4.6',
    description: 'Contrôle d’un ordinateur avec l’accord explicite de son propriétaire.',
  },
  {
    id: 'profile',
    label: 'Profil',
    shortcut: '6',
    phase: '4.2',
    description: 'Votre identité et votre statut de présence.',
  },
  {
    id: 'settings',
    label: 'Paramètres',
    shortcut: '7',
    phase: '—',
    description: 'Apparence et préférences.',
  },
];
