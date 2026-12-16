// The taskbar (docs/PLAN.md, decision 12): the Start button and its menu, a button for each window that shows in
// the taskbar (Form.ShowInTaskbar), in the order they opened, and the notification area's clock.

import { type Form } from '../forms/form';
import { FormWindowState } from '../forms/core';
import { showPopup, type Popup } from '../forms/popup';
import { foregroundWindow, isOwnedBy, onWindowsChanged, windows } from '../forms/windows';
import { WINDOW_ICON } from './icons';
import type { ShellEntry, ShellItem, ShellOptions } from './index';

/** Runs a shell item's command: what it throws is reported, as an event handler's is. */
export function runItem(item: ShellItem, report: (error: unknown) => void): void {
  try {
    item.open();
  } catch (error) {
    report(error);
  }
}

export function createTaskbar(options: ShellOptions, report: (error: unknown) => void): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'jf-taskbar';

  const start = document.createElement('button');
  start.type = 'button';
  start.className = 'jf-start';
  start.tabIndex = -1;
  start.title = 'Click here to begin';
  const startIcon = document.createElement('img');
  startIcon.alt = '';
  startIcon.width = 20;
  startIcon.height = 20;
  if (options.user.picture) startIcon.src = options.user.picture;
  else startIcon.hidden = true;
  const startText = document.createElement('span');
  startText.textContent = 'start';
  start.append(startIcon, startText);

  const tasks = document.createElement('div');
  tasks.className = 'jf-tasks';

  const tray = document.createElement('div');
  tray.className = 'jf-tray';
  const clock = document.createElement('span');
  clock.className = 'jf-clock';
  tray.append(clock);

  bar.append(start, tasks, tray);
  // The taskbar never takes the focus from a window.
  bar.addEventListener('mousedown', (e) => e.preventDefault());

  let menu: Popup | null = null;
  start.addEventListener('click', () => {
    if (menu && !menu.closed) {
      menu.close();
      return;
    }
    start.classList.add('jf-pressed');
    menu = openStartMenu(bar, start, options, report, () => start.classList.remove('jf-pressed'));
  });

  // The window buttons, in the order the windows opened.
  const order = new WeakMap<Form, number>();
  let next = 0;
  const render = (): void => {
    const shown = windows().filter((w) => w.ShowInTaskbar && !w.element.hidden);
    for (const w of shown) if (!order.has(w)) order.set(w, next++);
    shown.sort((a, b) => order.get(a)! - order.get(b)!);
    const fg = foregroundWindow();
    tasks.replaceChildren(
      ...shown.map((w) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'jf-task';
        button.tabIndex = -1;
        // Pressed for the active window, or for the window a box without a button of its own belongs to.
        const pressed = fg === w || (fg !== null && !fg.ShowInTaskbar && isOwnedBy(fg, w));
        button.classList.toggle('jf-pressed', pressed);
        button.title = w.Text;
        const icon = document.createElement('img');
        icon.alt = '';
        icon.width = 16;
        icon.height = 16;
        icon.src = w.Icon ?? WINDOW_ICON;
        const text = document.createElement('span');
        text.textContent = w.Text;
        button.append(icon, text);
        // As Windows' taskbar: the active window minimizes, another comes to the front.
        button.addEventListener('click', () => {
          if (pressed && w.MinimizeBox) w.WindowState = FormWindowState.Minimized;
          else w.Activate();
        });
        return button;
      }),
    );
  };
  onWindowsChanged(render);
  render();

  const tick = (): void => {
    const now = new Date();
    clock.textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    clock.title = now.toLocaleDateString([], {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    setTimeout(tick, 60_000 - (now.getTime() % 60_000) + 50);
  };
  tick();
  return bar;
}

/** The Start menu, over the Start button: the programs on the left, the places on the right. */
function openStartMenu(
  bar: HTMLElement,
  start: HTMLElement,
  options: ShellOptions,
  report: (error: unknown) => void,
  onClose: () => void,
): Popup {
  const element = document.createElement('div');
  element.className = 'jf-startmenu';
  element.tabIndex = -1;

  const header = document.createElement('div');
  header.className = 'jf-startmenu-header';
  if (options.user.picture) {
    const picture = document.createElement('img');
    picture.className = 'jf-startmenu-picture';
    picture.alt = '';
    picture.src = options.user.picture;
    header.append(picture);
  }
  const name = document.createElement('span');
  name.textContent = options.user.name;
  header.append(name);

  let popup: Popup | null = null;
  const column = (className: string, items: readonly ShellEntry[]): HTMLElement => {
    const list = document.createElement('div');
    list.className = className;
    for (const item of items) {
      if (item === 'separator') {
        const line = document.createElement('div');
        line.className = 'jf-startmenu-separator';
        list.append(line);
        continue;
      }
      const row = document.createElement('div');
      row.className = 'jf-startmenu-item';
      row.setAttribute('role', 'menuitem');
      const icon = document.createElement('img');
      icon.alt = '';
      icon.src = item.icon;
      const text = document.createElement('span');
      text.textContent = item.name;
      row.append(icon, text);
      row.addEventListener('mousedown', (e) => e.preventDefault());
      row.addEventListener('click', () => {
        popup?.close();
        runItem(item, report);
      });
      list.append(row);
    }
    return list;
  };
  const body = document.createElement('div');
  body.className = 'jf-startmenu-body';
  body.append(
    column('jf-startmenu-programs', options.programs),
    column('jf-startmenu-places', options.places),
  );
  const footer = document.createElement('div');
  footer.className = 'jf-startmenu-footer';
  element.append(header, body, footer);
  element.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') popup?.close();
  });

  const r = bar.getBoundingClientRect();
  popup = showPopup(element, r.left, r.top, { group: 'startmenu', keepOpenFor: [start], onClose }, 0);
  element.focus({ preventScroll: true });
  return popup;
}
