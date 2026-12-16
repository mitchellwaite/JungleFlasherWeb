// Not WinForms: what Windows itself does for the forms (docs/PLAN.md, decision 12). The desktop host the shown forms
// are placed in, their z-order, the foreground window, and the listeners (the taskbar) told when any of that
// changes. A form's own part (its caption, its states, a modal form disabling its program's windows) is in
// form.ts; this module keeps the list.

import type { Form } from './form';

/** A program: the windows a modal form disables, as a modal loop disables its thread's windows. */
export class WindowTask {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }
}

/** JungleFlasher's windows, and any form not given another task. */
export const MAIN_TASK = new WindowTask('main');

let host: HTMLElement | null = null;
/** The shown windows, the bottom one first. */
const stack: Form[] = [];
let foreground: Form | null = null;
const listeners = new Set<() => void>();
let notifyQueued = false;

/** Where the shown forms go: the shell's desktop, or the page when there is no shell (the tests). */
export function desktopHost(): HTMLElement {
  return host ?? document.body;
}

/** The shell's desktop: windows are placed in it, and kept on it when the page is resized. */
export function setDesktopHost(element: HTMLElement | null): void {
  host = element;
  window.addEventListener('resize', () => {
    for (const w of stack) w._fitToWorkArea();
  });
}

/** The work area, the desktop's size: the page above the taskbar. */
export function workArea(): { width: number; height: number } {
  if (host) return { width: host.clientWidth, height: host.clientHeight };
  return { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
}

/** The shown windows in z-order, the bottom one first. */
export function windows(): readonly Form[] {
  return stack;
}

/** The window the user works in: the active one, its caption drawn active. Null when the desktop has the focus. */
export function foregroundWindow(): Form | null {
  return foreground;
}

/** Calls `listener` after the windows change (opened, closed, activated, minimized, renamed). */
export function onWindowsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells the listeners, once for everything that changes in the same task. */
export function notifyWindowsChanged(): void {
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    for (const listener of [...listeners]) listener();
  });
}

/** @internal A form being shown: on top. */
export function addWindow(form: Form): void {
  stack.push(form);
  restackWindows();
}

/** @internal A form closed. */
export function removeWindow(form: Form): void {
  const i = stack.indexOf(form);
  if (i >= 0) stack.splice(i, 1);
  if (foreground === form) foreground = null;
  restackWindows();
}

/** Whether `form` is owned by `owner`, directly or through other owned windows. */
export function isOwnedBy(form: Form, owner: Form): boolean {
  for (let o = form.Owner; o; o = o.Owner) if (o === owner) return true;
  return false;
}

/** @internal Puts a window and the windows it owns on top, in their order: owned windows stay above their owner. */
export function bringToFront(form: Form): void {
  const group = stack.filter((w) => w === form || isOwnedBy(w, form));
  for (const w of group) stack.splice(stack.indexOf(w), 1);
  stack.push(...group);
  restackWindows();
}

/** @internal Makes a window the foreground window (null: the desktop). */
export function setForeground(form: Form | null): void {
  if (foreground === form) return;
  foreground = form;
  restackWindows();
}

/** The topmost window that can be activated: shown, not minimized and not disabled by a modal form. */
export function topmostWindow(filter: (w: Form) => boolean = () => true): Form | null {
  for (let i = stack.length - 1; i >= 0; i--) {
    const w = stack[i]!;
    if (w._onScreen && !w._disabled && filter(w)) return w;
  }
  return null;
}

/** @internal Each window's z-index, caption and minimized state, from the stack (a window's state changed). */
export function restackWindows(): void {
  stack.forEach((w, i) => w._applyWindowLayer(1 + i, w === foreground));
  notifyWindowsChanged();
}
