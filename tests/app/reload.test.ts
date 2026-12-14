// @vitest-environment happy-dom
// The dev server's reload button (docs/PLAN.md, decision 11): not in the original. Under npm run dev the page
// never reloads itself; when its code is out of date a reload button shows over the main window's top right
// corner, and it reloads the page unless a drive operation is running.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import {
  BUSY_TEXT,
  CODE_CHANGED,
  NEW_CODE_TIP,
  SERVER_LOST_TIP,
  watchForNewCode,
  type HotEvents,
} from '../../src/dev/reload';
import { MessageBox } from '../../src/forms/messagebox';
import { CODE_CHANGED as SERVER_CODE_CHANGED } from '../../tools/reloadNotice';
import { stubMessageBoxes } from './helpers';

/** import.meta.hot's listeners, called as Vite's client calls them: it awaits what they return. */
function fakeHot(): HotEvents & { emit(event: string): Promise<unknown>[] } {
  const listeners = new Map<string, ((payload: unknown) => unknown)[]>();
  return {
    on: ((event: string, cb: (payload: unknown) => unknown) => {
      listeners.set(event, [...(listeners.get(event) ?? []), cb]);
    }) as HotEvents['on'],
    emit: (event) => (listeners.get(event) ?? []).map((cb) => Promise.resolve(cb(undefined))),
  };
}

/** Whether a promise is still pending after the event loop has run. */
async function pending(promise: Promise<unknown>): Promise<boolean> {
  const later = Symbol('pending');
  return (await Promise.race([promise, new Promise((r) => setTimeout(() => r(later), 20))])) === later;
}

const button = (form: Form1) => form.element.querySelector<HTMLButtonElement>('.jf-reload-button');

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('the reload button (Form.showReloadButton)', () => {
  it('is a button over the client area, not a control, until it is shown', () => {
    const form = new Form1();
    expect(button(form)).toBeNull();
    const clicks: string[] = [];
    form.showReloadButton('tip one', () => clicks.push('one'));
    const b = button(form)!;
    expect(b.parentElement?.className).toBe('jf-client');
    expect(b.title).toBe('tip one');
    expect(b.tabIndex).toBe(-1);
    b.click();
    expect(clicks).toEqual(['one']);
  });

  it('shown again, keeps one button with the new tooltip and handler', () => {
    const form = new Form1();
    const clicks: string[] = [];
    form.showReloadButton('tip one', () => clicks.push('one'));
    form.showReloadButton('tip two', () => clicks.push('two'));
    expect(form.element.querySelectorAll('.jf-reload-button')).toHaveLength(1);
    expect(button(form)!.title).toBe('tip two');
    button(form)!.click();
    expect(clicks).toEqual(['two']);
  });

  it("doesn't take the focus, and its click isn't the form's", () => {
    const form = new Form1();
    const formClicks = vi.fn();
    form.Click.add(formClicks);
    form.showReloadButton('tip', () => {});
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    button(form)!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    button(form)!.click();
    expect(formClicks).not.toHaveBeenCalled();
  });
});

describe('watchForNewCode', () => {
  it('listens for the event the dev server sends', () => {
    expect(CODE_CHANGED).toBe(SERVER_CODE_CHANGED);
  });

  it('shows the button when the code changes, and a click reloads the page', () => {
    const form = new Form1();
    const hot = fakeHot();
    const reload = vi.fn();
    watchForNewCode(form, hot, reload);
    expect(button(form)).toBeNull();
    hot.emit(CODE_CHANGED);
    expect(button(form)!.title).toBe(NEW_CODE_TIP);
    expect(reload).not.toHaveBeenCalled();
    button(form)!.click();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("holds Vite's own reload before a full reload, and shows the button", async () => {
    const form = new Form1();
    const hot = fakeHot();
    watchForNewCode(form, hot, vi.fn());
    const [held] = hot.emit('vite:beforeFullReload');
    expect(await pending(held!)).toBe(true);
    expect(button(form)!.title).toBe(NEW_CODE_TIP);
  });

  it("holds Vite's own reload when its connection goes, and says the dev server stopped", async () => {
    const form = new Form1();
    const hot = fakeHot();
    watchForNewCode(form, hot, vi.fn());
    hot.emit(CODE_CHANGED);
    const [held] = hot.emit('vite:ws:disconnect');
    expect(await pending(held!)).toBe(true);
    expect(button(form)!.title).toBe(SERVER_LOST_TIP);
  });

  it("doesn't reload while a drive operation runs or waits to, and says why", async () => {
    const form = new Form1();
    const hot = fakeHot();
    const reload = vi.fn();
    const boxes = stubMessageBoxes();
    watchForNewCode(form, hot, reload);
    hot.emit(CODE_CHANGED);

    let finish!: () => void;
    const running = form.runOperation(() => new Promise<void>((r) => (finish = r)));
    const queued = form.runOperation(() => Promise.resolve());
    expect(form.operationRunning).toBe(true);
    button(form)!.click();
    await vi.waitFor(() => expect(MessageBox.Show).toHaveBeenCalled());
    expect(boxes).toEqual([{ text: BUSY_TEXT, caption: 'JungleFlasherWeb' }]);
    expect(reload).not.toHaveBeenCalled();

    finish();
    await running;
    expect(form.operationRunning).toBe(true); // the queued one
    await queued;
    expect(form.operationRunning).toBe(false);
    button(form)!.click();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('counts an operation that fails as finished', async () => {
    const form = new Form1();
    stubMessageBoxes();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await form.runOperation(() => Promise.reject(new Error('drive gone')));
    expect(form.operationRunning).toBe(false);
  });
});
