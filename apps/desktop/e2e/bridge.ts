/**
 * Surface exacte de `window.bureau` attendue dans le renderer. Toute nouvelle entrée doit être un
 * choix délibéré : ce test échoue si l'API exposée change sans mise à jour de cette liste.
 */
export const EXPECTED_BRIDGE = [
  'app',
  'auth',
  'calls',
  'clipboard',
  'conversations',
  'devices',
  'events',
  'files',
  'messages',
  'mfa',
  'notifications',
  'realtime',
  'remote',
  'screen',
  'sessions',
  'settings',
  'theme',
  'typing',
  'users',
];
