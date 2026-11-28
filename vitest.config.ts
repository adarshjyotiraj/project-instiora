import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/api/**/*.test.ts', 'packages/**/*.test.ts'],
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
