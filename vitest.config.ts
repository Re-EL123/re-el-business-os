import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 180_000,
    env: {
      NODE_ENV: 'test',
      AUTH_SECRET: 'test-only-secret-not-used-anywhere-else',
      DEV_SEED: '1',
    },
  },
});
