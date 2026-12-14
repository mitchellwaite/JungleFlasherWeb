import { configDefaults, defineConfig } from 'vitest/config';
import { reloadNotice } from './tools/reloadNotice.ts';

export default defineConfig({
  // Relative asset paths, so the built site works from any folder (a static host's subpath, a file share).
  base: './',
  // npm run dev: no hot updates or reloads; the page shows a reload button when its code changes.
  plugins: [reloadNotice()],
  build: {
    target: 'es2022',
  },
  test: {
    include: ['tests/**/*.test.ts'],
    // The hardware tests run only with npm run test:hw (vitest.hardware.config.ts).
    exclude: [...configDefaults.exclude, 'tests/hardware/**'],
  },
});
