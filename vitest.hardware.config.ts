// `npm run test:hw`: the hardware tests (tests/hardware/), run against the real devices on this PC from Node.
// Not part of `npm test` (vite.config.ts excludes them). See tests/hardware/README.md.

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/hardware/**/*.hw.test.ts'],
    // One file at a time, in one process each: the devices can be held by one test at once.
    fileParallelism: false,
    pool: 'forks',
    testTimeout: 120_000,
    hookTimeout: 120_000,
    teardownTimeout: 10_000,
    globalSetup: ['tests/hardware/global-setup.ts'],
  },
});
