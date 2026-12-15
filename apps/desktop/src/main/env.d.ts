/// <reference types="electron-vite/node" />

interface ImportMetaEnv {
  /** URL de base de l'API (ex. https://api.example.com/api/v1), figée à la compilation. */
  readonly MAIN_VITE_API_URL?: string;
  /** Serveur des mises à jour (HTTPS), ex. https://updates.example.com/ — figé à la compilation. */
  readonly MAIN_VITE_UPDATE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
