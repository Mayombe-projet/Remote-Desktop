import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// Variables MAIN_VITE_* / VITE_* lues depuis le .env racine du monorepo.
const envDir = fileURLToPath(new URL('../..', import.meta.url));

// Le paquet partagé est compilé dans chaque bundle depuis ses sources TypeScript.
const alias = {
  '@bureau/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
};

export default defineConfig({
  main: {
    envDir,
    resolve: { alias },
    build: { externalizeDeps: { exclude: ['@bureau/shared', 'zod'] } },
  },
  preload: {
    resolve: { alias },
    // sandbox: true → le preload ne peut charger aucun module node_modules : tout est embarqué.
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/preload/index.ts'),
          indicator: resolve(import.meta.dirname, 'src/preload/indicator.ts'),
        },
      },
    },
  },
  renderer: {
    envDir,
    resolve: { alias },
    plugins: [react()],
    // Deux pages : l'application et l'indicateur de bureau à distance.
    build: {
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/renderer/index.html'),
          indicator: resolve(import.meta.dirname, 'src/renderer/indicator.html'),
        },
      },
    },
  },
});
