// Not in the original: the desktop JungleFlasherWeb's windows sit on (docs/PLAN.md, decision 12). Windows XP's,
// as JungleFlasher was used on it: icons on the desktop, the taskbar with its Start button and menu, a button for
// each window and the clock, and Notepad (notepad.ts), which JungleFlasher's log and key database open in. The
// windows themselves move, minimize and stack through the forms runtime (forms/windows.ts).
//
// Drawn in CSS and SVG of JungleFlasherWeb's own (shell.css, icons.ts): no artwork of Windows' (its wallpaper, its
// flag on the Start button, its icons or sounds).

import './shell.css';
import { setDesktopHost, setForeground } from '../forms/windows';
import { createDesktopIcons } from './desktop';
import { createTaskbar } from './taskbar';

/** Something the Start menu or a desktop icon opens. */
export interface ShellItem {
  readonly name: string;
  /** The icon's URL, drawn at 32 x 32 (24 x 24 in the Start menu's right column). */
  readonly icon: string;
  open(): void;
}

/** A Start menu line, or a line between groups. */
export type ShellEntry = ShellItem | 'separator';

export interface ShellOptions {
  /** The Start menu's top: a name and its picture. */
  readonly user: { readonly name: string; readonly picture: string | null };
  /** The Start menu's left column. */
  readonly programs: readonly ShellEntry[];
  /** The Start menu's right column. */
  readonly places: readonly ShellEntry[];
  /** The desktop's icons. */
  readonly desktop: readonly ShellItem[];
}

/** Puts the desktop and the taskbar in the page; the forms shown after this are its windows. */
export function startShell(options: ShellOptions, report: (error: unknown) => void): void {
  const desktop = document.createElement('div');
  desktop.className = 'jf-desktop';
  const icons = createDesktopIcons(options.desktop, report);
  desktop.append(icons);
  const taskbar = createTaskbar(options, report);
  document.body.append(desktop, taskbar);
  setDesktopHost(desktop);
  // A click on the desktop (its icons included) leaves no window active, as in Windows.
  desktop.addEventListener('pointerdown', (e) => {
    const target = e.target as Node;
    if (target !== desktop && !icons.contains(target)) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.closest('.jf-toplevel')) focused.blur();
    setForeground(null);
  });
}
