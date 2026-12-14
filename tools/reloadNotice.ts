// The dev server's side of the reload button (docs/PLAN.md, decision 11; the page's side is src/dev/reload.ts).
// Vite's hot updates are off, so a changed file never reloads the page or swaps its code; the page is told
// instead, when a file it has loaded changes or goes, and shows its reload button. The build and Vitest's own
// server are left as they are.

import path from 'node:path';
import { normalizePath, type Plugin, type ViteDevServer } from 'vite';

/** The event the page listens for (src/dev/reload.ts, CODE_CHANGED). */
export const CODE_CHANGED = 'jf:code-changed';

export function reloadNotice(): Plugin {
  return {
    name: 'jf-reload-notice',
    apply: (_config, env) => env.command === 'serve' && !process.env.VITEST,
    config: () => ({ server: { hmr: false } }),
    configureServer(server) {
      watchLoadedFiles(server);
    },
  };
}

/** Sends CODE_CHANGED when a module in the client's module graph, or index.html, changes or is deleted. */
export function watchLoadedFiles(server: Pick<ViteDevServer, 'config' | 'watcher' | 'environments'>): void {
  const root = server.config.root;
  const page = normalizePath(path.resolve(root, 'index.html'));
  const changed = (file: string): void => {
    const client = server.environments.client;
    const name = normalizePath(file);
    if (name !== page && !client.moduleGraph.getModulesByFile(name)?.size) return;
    client.hot.send({
      type: 'custom',
      event: CODE_CHANGED,
      data: { file: normalizePath(path.relative(root, file)) },
    });
  };
  server.watcher.on('change', changed);
  server.watcher.on('unlink', changed);
}
