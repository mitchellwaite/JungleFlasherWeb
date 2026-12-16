// ContextMenu and MenuItem (.NET 1.1's menus), drawn as XP's flat menus.

import { stripMnemonic } from './buttons';
import type { Control } from './control';
import { Event, EventArgs, Keys } from './core';
import { showPopup, type Popup } from './popup';

/** A menu's items; adding an item makes this menu its parent. */
export class MenuItemCollection implements Iterable<MenuItem> {
  readonly #owner: Menu;
  readonly #items: MenuItem[] = [];

  constructor(owner: Menu) {
    this.#owner = owner;
  }

  get Count(): number {
    return this.#items.length;
  }

  get(index: number): MenuItem {
    const item = this.#items[index];
    if (!item) throw new RangeError(`index ${index} is out of range`);
    return item;
  }

  Add(item: MenuItem | string): MenuItem {
    const menuItem = typeof item === 'string' ? new MenuItem(item) : item;
    menuItem._parent?.MenuItems.Remove(menuItem);
    this.#items.push(menuItem);
    menuItem._parent = this.#owner;
    return menuItem;
  }

  AddRange(items: readonly MenuItem[]): void {
    for (const item of items) this.Add(item);
  }

  Remove(item: MenuItem): void {
    const i = this.#items.indexOf(item);
    if (i < 0) return;
    this.#items.splice(i, 1);
    item._parent = null;
  }

  Clear(): void {
    for (const item of this.#items) item._parent = null;
    this.#items.length = 0;
  }

  IndexOf(item: MenuItem): number {
    return this.#items.indexOf(item);
  }

  /** @internal Moves an item (MenuItem.Index). */
  _move(item: MenuItem, index: number): void {
    const i = this.#items.indexOf(item);
    if (i < 0 || i === index) return;
    this.#items.splice(i, 1);
    this.#items.splice(index, 0, item);
  }

  [Symbol.iterator](): Iterator<MenuItem> {
    return this.#items[Symbol.iterator]();
  }
}

export abstract class Menu {
  readonly MenuItems: MenuItemCollection = new MenuItemCollection(this);
  Name = '';

  get IsParent(): boolean {
    return this.MenuItems.Count > 0;
  }
}

export class MenuItem extends Menu {
  readonly Click = new Event();
  readonly Popup = new Event();
  Text: string;
  Enabled = true;
  Visible = true;
  Checked = false;
  /**
   * Not WinForms: the text .NET draws right of an item for its Shortcut ("Ctrl+S"). Only drawn: the form's
   * KeyDown handles the keys.
   */
  ShortcutText = '';
  /** @internal */
  _parent: Menu | null = null;

  constructor(text = '') {
    super();
    this.Text = text;
  }

  get Parent(): Menu | null {
    return this._parent;
  }

  /** Its position in its menu; setting it moves it, as the designer's `Index = n` does. */
  get Index(): number {
    return this._parent ? this._parent.MenuItems.IndexOf(this) : -1;
  }
  set Index(index: number) {
    this._parent?.MenuItems._move(this, index);
  }

  get IsSeparator(): boolean {
    return this.Text === '-';
  }

  PerformClick(): void {
    this.Click.invoke(this, EventArgs.Empty);
  }
}

export class ContextMenu extends Menu {
  readonly Popup = new Event();
  /** The control it was last shown for. */
  SourceControl: Control | null = null;

  /** Shows the menu at a point in `control`'s client coordinates. */
  Show(control: Control, x: number, y: number): void {
    const r = control.element.getBoundingClientRect();
    this.showAt(control, r.left + x, r.top + y);
  }

  /** @internal Shows the menu at page coordinates (a right click). */
  showAt(control: Control, pageX: number, pageY: number): void {
    this.SourceControl = control;
    this.Popup.invoke(this, EventArgs.Empty);
    new MenuView(this, null).open(pageX, pageY);
  }
}

/** A form's menu bar (Form.Menu): its items are the bar's, each opening its own items as a drop-down. */
export class MainMenu extends Menu {}

/**
 * @internal Opens a menu bar item's drop-down at page coordinates, under the bar (`below` is the bar's height, for
 * flipping it above when it doesn't fit). Clicks in `keepOpenFor` (the bar) don't close it; `onClose` is called
 * once, however it closes. Returns its close.
 */
export function showDropDown(
  item: MenuItem,
  x: number,
  y: number,
  below: number,
  options: { onClose: () => void; keepOpenFor: readonly Element[] },
): () => void {
  item.Popup.invoke(item, EventArgs.Empty);
  const view = new MenuView(item, null);
  view.open(x, y, below, options);
  return () => view.close();
}

/** One open menu level: the pop-up and its keyboard and mouse handling. */
class MenuView {
  readonly #menu: Menu;
  readonly #parent: MenuView | null;
  #popup: Popup | null = null;
  #child: MenuView | null = null;
  #hot = -1;
  #rows: { item: MenuItem; row: HTMLElement }[] = [];
  #hoverTimer = 0;

  constructor(menu: Menu, parent: MenuView | null) {
    this.#menu = menu;
    this.#parent = parent;
  }

  open(
    x: number,
    y: number,
    below?: number,
    options: { onClose?: () => void; keepOpenFor?: readonly Element[] } = {},
  ): void {
    const element = document.createElement('div');
    element.className = 'jf-menu';
    element.setAttribute('role', 'menu');
    element.tabIndex = -1;
    for (const item of this.#menu.MenuItems) {
      if (!item.Visible) continue;
      const row = document.createElement('div');
      if (item.IsSeparator) {
        row.className = 'jf-menu-separator';
        element.append(row);
        continue;
      }
      row.className = 'jf-menu-item';
      row.setAttribute('role', 'menuitem');
      if (!item.Enabled) row.classList.add('jf-disabled');
      if (item.Checked) row.classList.add('jf-checked');
      if (item.IsParent) row.classList.add('jf-submenu');
      const text = document.createElement('span');
      text.className = 'jf-menu-text';
      text.textContent = stripMnemonic(item.Text);
      row.append(text);
      if (item.ShortcutText) {
        const shortcut = document.createElement('span');
        shortcut.className = 'jf-menu-shortcut';
        shortcut.textContent = item.ShortcutText;
        row.append(shortcut);
      }
      const index = this.#rows.length;
      row.addEventListener('mouseenter', () => this.#hover(index));
      row.addEventListener('mousedown', (e) => e.preventDefault());
      row.addEventListener('click', () => this.#activate(index));
      this.#rows.push({ item, row });
      element.append(row);
    }
    element.addEventListener('keydown', (e) => this.#key(e));
    this.#popup = showPopup(
      element,
      x,
      y,
      {
        group: this.#parent ? undefined : 'menu',
        keepOpenFor: options.keepOpenFor,
        onClose: () => {
          this.#closed();
          options.onClose?.();
        },
      },
      below,
    );
    element.focus();
  }

  #closed(): void {
    clearTimeout(this.#hoverTimer);
    this.#child?.close();
    const parent = this.#parent;
    if (parent && parent.#child === this) parent.#child = null;
  }

  close(): void {
    this.#popup?.close();
  }

  /** Closes the whole menu, from the top. */
  #closeAll(): void {
    if (this.#parent) this.#parent.#closeAll();
    else this.close();
  }

  #setHot(index: number): void {
    this.#rows[this.#hot]?.row.classList.remove('jf-hot');
    this.#hot = index;
    this.#rows[index]?.row.classList.add('jf-hot');
  }

  #hover(index: number): void {
    this.#setHot(index);
    clearTimeout(this.#hoverTimer);
    const entry = this.#rows[index];
    if (this.#child && this.#child.#menu !== entry?.item) {
      this.#child.close();
      this.#child = null;
    }
    if (entry?.item.IsParent && entry.item.Enabled && !this.#child) {
      this.#hoverTimer = window.setTimeout(() => this.#openChild(index), 400);
    }
  }

  #openChild(index: number): void {
    const entry = this.#rows[index];
    if (!entry || this.#child) return;
    entry.item.Popup.invoke(entry.item, EventArgs.Empty);
    const r = entry.row.getBoundingClientRect();
    this.#child = new MenuView(entry.item, this);
    this.#child.open(r.right - 3, r.top - 3);
  }

  #activate(index: number): void {
    const entry = this.#rows[index];
    if (!entry || !entry.item.Enabled) return;
    if (entry.item.IsParent) {
      this.#openChild(index);
      return;
    }
    // The menu closes before the command runs, as WM_COMMAND comes after the menu loop ends.
    this.#closeAll();
    entry.item.PerformClick();
  }

  #key(e: KeyboardEvent): void {
    e.stopPropagation();
    const n = this.#rows.length;
    const step = (d: number): void => {
      for (let k = 1; k <= n; k++) {
        const i = (this.#hot + d * k + n * 2) % n;
        if (this.#rows[i]) return this.#setHot(i);
      }
    };
    switch (e.keyCode) {
      case Keys.Down:
        step(1);
        break;
      case Keys.Up:
        step(this.#hot < 0 ? 0 : -1);
        break;
      case Keys.Right:
        if (this.#rows[this.#hot]?.item.IsParent) this.#openChild(this.#hot);
        break;
      case Keys.Left:
      case Keys.Escape:
        this.close();
        if (this.#parent) this.#parent.#popup?.element.focus();
        break;
      case Keys.Enter:
      case Keys.Space:
        this.#activate(this.#hot);
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}
