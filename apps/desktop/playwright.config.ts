import { defineConfig } from '@playwright/test';

/**
 * Tests de bout en bout de l'application Electron compilée (`npm run build -w @bureau/desktop`).
 * Prérequis : infrastructure (`npm run infra:up`) et API démarrées (`npm run dev:api`).
 */
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
