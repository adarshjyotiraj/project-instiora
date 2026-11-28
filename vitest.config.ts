import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/api/**/*.test.ts', 'packages/**/*.test.ts'],
    // Each integration suite starts its own MongoDB replica set.
    maxWorkers: 1,
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
