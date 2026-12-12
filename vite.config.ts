import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative asset paths, so the built site works from any folder (a static host's subpath, a file share).
  base: './',
  build: {
    target: 'es2022',
  },
  test: {
    include: ['tests/**/*.test.ts'],
    // The hardware tests run only with npm run test:hw (vitest.hardware.config.ts).
    exclude: [...configDefaults.exclude, 'tests/hardware/**'],
  },
});
