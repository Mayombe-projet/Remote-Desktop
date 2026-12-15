import { fileURLToPath } from 'node:url';
import { defineProject } from 'vitest/config';

const shared = (p: string) => fileURLToPath(new URL(`../../packages/shared/src/${p}`, import.meta.url));

export default defineProject({
  resolve: {
    alias: [
      { find: /^@bureau\/shared\/node$/, replacement: shared('node/index.ts') },
      { find: /^@bureau\/shared$/, replacement: shared('index.ts') },
    ],
  },
  test: { name: 'peer-server', include: ['test/**/*.test.ts'], environment: 'node' },
});
