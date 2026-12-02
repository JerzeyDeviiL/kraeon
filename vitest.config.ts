import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // node:sqlite requires Node >= 22.13 (no flag). vite-node's builtin list may
    // not know it yet, so force it external rather than trying to resolve it.
    server: { deps: { external: ['node:sqlite', 'sqlite', /^node:/] } },
  },
});
