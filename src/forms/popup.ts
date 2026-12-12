// Pop-ups drawn above everything: menus, a combo box's list, tool tips. They use the browser's top
// layer (popover), inside the topmost modal dialog when there is one so they aren't inert under it.

/** Where pop-ups go: the open modal dialog on top, or the page. */
export function popupHost(): HTMLElement {
  const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog.jf-dialog[open]');
  return dialogs[dialogs.length - 1] ?? document.body;
}

export interface Popup {
  readonly element: HTMLElement;
  close(): void;
  readonly closed: boolean;
}

export interface PopupOptions {
  /** Called once when it closes, however it closes. */
  onClose?: () => void;
  /** Clicks inside these elements don't close it (the combo box that opened its list). */
  keepOpenFor?: readonly Element[];
  /** Close when another pop-up of the same group opens (menus close menus). */
  group?: string;
}

const open = new Map<string, Popup>();

/**
 * Shows `element` at page coordinates (x, y), moved to stay on screen. When `below` is given, (x, y)
 * is the anchor's bottom left and the pop-up flips above `below` px higher if it doesn't fit under.
 */
export function showPopup(
  element: HTMLElement,
  x: number,
  y: number,
  options: PopupOptions = {},
  below?: number,
): Popup {
  if (options.group) open.get(options.group)?.close();

  element.popover = 'manual';
  element.classList.add('jf-popup');
  popupHost().append(element);
  element.showPopover();

  const w = element.offsetWidth;
  const h = element.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  let left = Math.min(x, vw - w);
  let top = y;
  if (top + h > vh) top = below !== undefined ? y - below - h : vh - h;
  left = Math.max(0, left);
  top = Math.max(0, top);
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;

  let closed = false;
  const onDown = (e: Event): void => {
    const t = e.target as Node;
    if (element.contains(t)) return;
    if (options.keepOpenFor?.some((k) => k.contains(t))) return;
    // A click in another pop-up (a submenu) is for that one.
    if (t instanceof Element && t.closest('.jf-popup')) return;
    popup.close();
  };
  const onBlur = (): void => popup.close();
  const popup: Popup = {
    element,
    get closed() {
      return closed;
    },
    close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
      if (options.group && open.get(options.group) === popup) open.delete(options.group);
      if (element.isConnected) {
        element.hidePopover();
        element.remove();
      }
      options.onClose?.();
    },
  };
  // Listen from the next task, so the click that opened it doesn't close it.
  setTimeout(() => {
    if (closed) return;
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
  });
  if (options.group) open.set(options.group, popup);
  return popup;
}

/** Closes every open pop-up (a modal form opening). */
export function closeAllPopups(): void {
  for (const p of [...open.values()]) p.close();
}
