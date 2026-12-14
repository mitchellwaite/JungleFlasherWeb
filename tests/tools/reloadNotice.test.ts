// tools/reloadNotice.ts: the dev server's side of the reload button (docs/PLAN.md, decision 11). Vite's hot
// updates are off under npm run dev, and the page is told when a file it has loaded changes or goes.

import { EventEmitter } from 'node:events';
import path from 'node:path';
import { normalizePath, type ConfigEnv, type UserConfig, type ViteDevServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { CODE_CHANGED, reloadNotice, watchLoadedFiles } from '../../tools/reloadNotice';

const ROOT = path.resolve('/project');
const at = (file: string) => path.join(ROOT, file);

/** A dev server whose client module graph holds `loaded`. */
function fakeServer(loaded: string[]) {
  const watcher = new EventEmitter();
  const send = vi.fn();
  const graph = new Set(loaded.map((f) => normalizePath(at(f))));
  const server = {
    config: { root: ROOT },
    watcher,
    environments: {
      client: {
        moduleGraph: {
          getModulesByFile: (file: string) => (graph.has(file) ? new Set([{ file }]) : undefined),
        },
        hot: { send },
      },
    },
  } as unknown as Pick<ViteDevServer, 'config' | 'watcher' | 'environments'>;
  return { server, watcher, send };
}

describe('reloadNotice', () => {
  it('turns hot updates off, for the dev server only', () => {
    const plugin = reloadNotice();
    expect((plugin.config as () => UserConfig)()).toEqual({ server: { hmr: false } });
    const apply = plugin.apply as (config: UserConfig, env: ConfigEnv) => boolean;
    const env = (command: 'serve' | 'build'): ConfigEnv => ({ command, mode: 'development' });
    // Vitest's own server keeps its settings: VITEST is set while these tests run.
    expect(process.env.VITEST).toBeTruthy();
    expect(apply({}, env('serve'))).toBe(false);
    vi.stubEnv('VITEST', '');
    try {
      expect(apply({}, env('serve'))).toBe(true);
      expect(apply({}, env('build'))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('tells the page when a module it has loaded changes or goes', () => {
    const { server, watcher, send } = fakeServer(['src/app/title.ts', 'src/forms/theme.css']);
    watchLoadedFiles(server);
    watcher.emit('change', at('src/app/title.ts'));
    watcher.emit('unlink', at('src/forms/theme.css'));
    expect(send.mock.calls).toEqual([
      [{ type: 'custom', event: CODE_CHANGED, data: { file: 'src/app/title.ts' } }],
      [{ type: 'custom', event: CODE_CHANGED, data: { file: 'src/forms/theme.css' } }],
    ]);
  });

  it('tells it when index.html changes', () => {
    const { server, watcher, send } = fakeServer([]);
    watchLoadedFiles(server);
    watcher.emit('change', at('index.html'));
    expect(send).toHaveBeenCalledWith({ type: 'custom', event: CODE_CHANGED, data: { file: 'index.html' } });
  });

  it("says nothing about files the page hasn't loaded", () => {
    const { server, watcher, send } = fakeServer(['src/app/title.ts']);
    watchLoadedFiles(server);
    watcher.emit('change', at('docs/PLAN.md'));
    watcher.emit('change', at('tests/app/reload.test.ts'));
    watcher.emit('add', at('src/app/new.ts'));
    expect(send).not.toHaveBeenCalled();
  });
});
