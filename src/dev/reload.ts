// Not in the original: the dev server's reload button (docs/PLAN.md, decision 11). Under `npm run dev` the page
// never reloads itself, because a reload in the middle of a drive operation stops it. When the code changes, a
// reload button shows over the main window's top right corner instead, right of its tabs (Form.showReloadButton),
// and clicking it reloads the page unless an operation is running.
//
// The dev server sends `jf:code-changed` when a file the page has loaded changes (tools/reloadNotice.ts, which
// also turns Vite's own reloads off). Vite's client still reloads the page by itself in two cases: a
// `full-reload` message (Vite sends one when tsconfig.json changes) and its connection coming back after the
// dev server restarts. It awaits its listeners first, one message at a time, so a listener that never returns
// holds the reload, and everything queued behind it.

import type { Form1 } from '../app/form1';
import { APP_NAME } from '../app/title';
import { MessageBoxButtons, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';

/** The `code changed` event of tools/reloadNotice.ts. */
export const CODE_CHANGED = 'jf:code-changed';

export const NEW_CODE_TIP = 'New update available, click to reload the page';
export const SERVER_LOST_TIP = "The dev server stopped: click to reload the page once it's running again.";
export const BUSY_TEXT = 'A drive operation is running. Reload the page when it has finished.';

/** What this needs of `import.meta.hot`. */
export type HotEvents = Pick<NonNullable<ImportMeta['hot']>, 'on'>;

/** Shows the reload button when the page's code is out of date; `reload` is the page's reload (tests replace it). */
export function watchForNewCode(
  form: Form1,
  hot: HotEvents,
  reload: () => void = () => location.reload(),
): void {
  const click = async (): Promise<void> => {
    if (form.operationRunning) {
      await MessageBox.Show(BUSY_TEXT, APP_NAME, MessageBoxButtons.OK, MessageBoxIcon.Exclamation);
      return;
    }
    reload();
  };
  const show = (title: string): void => {
    form.showReloadButton(title, () => {
      void click();
    });
  };
  const hold = (): Promise<never> => new Promise<never>(() => {});

  hot.on(CODE_CHANGED, () => show(NEW_CODE_TIP));
  hot.on('vite:beforeFullReload', () => {
    show(NEW_CODE_TIP);
    return hold();
  });
  hot.on('vite:ws:disconnect', () => {
    show(SERVER_LOST_TIP);
    return hold();
  });
}
