// Form: a window (frame, caption, menu bar, client area) and the dispatcher for its controls' DOM events.
// A shown form is a window on the desktop (windows.ts; docs/PLAN.md, decision 12): it moves by its caption,
// minimizes to the taskbar and, with a sizable border, resizes and maximizes. ShowDialog opens a form as a
// modal window, which disables the other windows of its program (its task) until it closes, as WinForms'
// modal loop disables its thread's windows; other programs' windows and the taskbar stay usable.

import { Button, RadioButton, stripMnemonic } from './buttons';
import { Control, controlFromElement } from './control';
import {
  CancelEventArgs,
  DataObject,
  DialogResult,
  DragDropEffects,
  DragEventArgs,
  Event,
  EventArgs,
  FormBorderStyle,
  FormStartPosition,
  FormWindowState,
  KeyEventArgs,
  KeyPressEventArgs,
  Keys,
  Point,
  Size,
} from './core';
import { type MainMenu, type MenuItem, showDropDown } from './menus';
import { closeAllPopups } from './popup';
import { LinkLabel } from './text';
import {
  MAIN_TASK,
  type WindowTask,
  addWindow,
  bringToFront,
  desktopHost,
  foregroundWindow,
  isOwnedBy,
  notifyWindowsChanged,
  removeWindow,
  restackWindows,
  setForeground,
  topmostWindow,
  windows,
  workArea,
} from './windows';

/** The caption buttons' white glyphs, on Luna's 21 x 21 buttons (19 x 19 inside their border). */
const GLYPHS: Record<string, string> = {
  minimize: '<rect x="4" y="12" width="7" height="3" fill="#fff"/>',
  maximize: '<path d="M4 4h11v11H4zM5 7v7h9V7z" fill="#fff" fill-rule="evenodd"/>',
  restore: '<path d="M7 3h9v9h-2V6H7zM3 7h9v9H3zm1 3v5h7v-5z" fill="#fff" fill-rule="evenodd"/>',
  help: '<path d="M6.5 7.2a3 3 0 1 1 4.2 2.6c-.8.4-1.2.9-1.2 1.7v.8" fill="none" stroke="#fff" stroke-width="2"/><rect x="8.5" y="13.5" width="2" height="2" fill="#fff"/>',
  close: '<path d="M5 5l9 9M14 5l-9 9" stroke="#fff" stroke-width="2"/>',
};

/** Luna's frame: 3 px at the sides and bottom, and a 26 px caption under the top 3 px. */
const FRAME = 3;
const CAPTION = 26;
/** A menu bar's height (Form.Menu). */
const MENU_BAR = 19;
/** How much of a window stays on the desktop when it is moved to the side: enough to take it back by its caption. */
const KEEP_VISIBLE = 60;
/** The smallest a sizable window is resized to: its caption buttons still fit. */
const MIN_WIDTH = 112;
/** The resize handles of a sizable window: its edges and corners. */
const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;

/** A window opened at the Windows default location goes a step down and right of the last one. */
let cascade = 0;

export class Form extends Control {
  readonly Load = new Event();
  readonly Closing = new Event<CancelEventArgs>();
  readonly Closed = new Event();
  readonly Activated = new Event();
  /** Raised when the client size changes (a sizable window resized or maximized). */
  readonly Resize = new Event();

  readonly #caption = document.createElement('div');
  readonly #captionIcon = document.createElement('img');
  readonly #captionText = document.createElement('span');
  readonly #captionButtons = document.createElement('div');
  readonly #menuBar = document.createElement('div');
  readonly #client = document.createElement('div');
  /** Over a window a modal form disabled: takes the clicks, which bring up the modal form instead. */
  readonly #blocker = document.createElement('div');
  #resizeHandles: HTMLElement[] = [];
  #shown = false;
  #main = false;
  #modal = false;
  #closing = false;
  #dialogResult: DialogResult = DialogResult.None;
  #resolve: ((result: DialogResult) => void) | null = null;
  /** The windows this modal form disabled, and how many modal forms disable this one. */
  #disabledWindows: Form[] = [];
  #disabledBy = 0;
  #windowState: FormWindowState = FormWindowState.Normal;
  #stateBeforeMinimize: FormWindowState = FormWindowState.Normal;
  /** A maximized window's place and client size before it was maximized. */
  #restoreBounds: { left: number; top: number; width: number; height: number } | null = null;
  #flashTimer = 0;
  #clientWidth = 292;
  #clientHeight = 266;
  #borderStyle: FormBorderStyle = FormBorderStyle.Sizable;
  #controlBox = true;
  #minimizeBox = true;
  #maximizeBox = true;
  #helpButton = false;
  #icon: string | null = null;
  #menu: MainMenu | null = null;
  #openMenu: { item: MenuItem; close: () => void } | null = null;
  #reloadButton: HTMLButtonElement | null = null;
  #acceptButton: Button | null = null;
  #focused: Control | null = null;
  #dropTarget: Control | null = null;
  #dropEffect: DragDropEffects = DragDropEffects.None;

  CancelButton: Button | null = null;
  KeyPreview = false;
  StartPosition: FormStartPosition = FormStartPosition.WindowsDefaultLocation;
  ShowInTaskbar = true;
  MinimumSize = new Size(0, 0);
  MaximumSize = new Size(0, 0);
  AutoScaleBaseSize = new Size(5, 13);
  Owner: Form | null = null;
  /** Not WinForms: the program the window belongs to (windows.ts). A modal form takes its owner's. */
  _task: WindowTask = MAIN_TASK;

  constructor() {
    super('jf-window', 300, 300);
    this.element.setAttribute('role', 'dialog');
    this.#caption.className = 'jf-caption';
    this.#captionIcon.className = 'jf-caption-icon';
    this.#captionIcon.alt = '';
    this.#captionIcon.width = 16;
    this.#captionIcon.height = 16;
    this.#captionText.className = 'jf-caption-text';
    this.#captionButtons.className = 'jf-caption-buttons';
    this.#caption.append(this.#captionIcon, this.#captionText, this.#captionButtons);
    this.#menuBar.className = 'jf-menubar';
    this.#menuBar.hidden = true;
    this.#client.className = 'jf-client';
    this.#blocker.className = 'jf-window-blocker';
    this.#blocker.hidden = true;
    this.element.append(this.#caption, this.#menuBar, this.#client, this.#blocker);
    this.#renderChrome();
    this.#applyClientSize();
    this.#listen();
    this.#enableCaptionDrag();
  }

  override get isForm(): boolean {
    return true;
  }

  protected override get clientElement(): HTMLElement {
    return this.#client;
  }

  protected override get isShown(): boolean {
    return this.#shown;
  }

  // The window's size is its client size plus the frame, caption and menu bar; its place is Location, applied
  // while it is shown, so Size doesn't style the window element.
  protected override boundsChanged(): void {
    const s = this.element.style;
    s.width = s.height = '';
    if (this.#shown) {
      s.left = `${this.Left}px`;
      s.top = `${this.Top}px`;
    } else s.left = s.top = '';
  }

  protected override renderText(text: string): void {
    this.#captionText.textContent = text;
    this.element.setAttribute('aria-label', text);
    if (this.#shown) notifyWindowsChanged();
  }

  protected override renderBackColor(color: string | null): void {
    if (color && color !== 'transparent') this.#client.style.setProperty('--jf-back', color);
    else this.#client.style.removeProperty('--jf-back');
  }

  protected override OnVisibleChanged(e: EventArgs): void {
    super.OnVisibleChanged(e);
    if (this.#shown) restackWindows();
  }

  // -------------------------------------------------------------------------------------------------
  // Window properties

  get ClientSize(): Size {
    return new Size(this.#clientWidth, this.#clientHeight);
  }
  set ClientSize(size: Size) {
    const changed = size.Width !== this.#clientWidth || size.Height !== this.#clientHeight;
    this.#clientWidth = size.Width;
    this.#clientHeight = size.Height;
    this.#applyClientSize();
    if (changed) this.Resize.invoke(this, EventArgs.Empty);
  }

  get #framed(): boolean {
    return this.#borderStyle !== FormBorderStyle.None;
  }

  get #sizable(): boolean {
    return (
      this.#borderStyle === FormBorderStyle.Sizable || this.#borderStyle === FormBorderStyle.SizableToolWindow
    );
  }

  get #menuHeight(): number {
    return this.#menu ? MENU_BAR : 0;
  }

  /** The frame, caption and menu bar around the client area. */
  get #chrome(): Size {
    const frame = this.#framed ? FRAME : 0;
    const caption = this.#framed ? CAPTION : 0;
    return new Size(2 * frame, caption + this.#menuHeight + 2 * frame);
  }

  #applyClientSize(): void {
    this.#client.style.width = `${this.#clientWidth}px`;
    this.#client.style.height = `${this.#clientHeight}px`;
    const chrome = this.#chrome;
    super.Size = new Size(this.#clientWidth + chrome.Width, this.#clientHeight + chrome.Height);
  }

  get FormBorderStyle(): FormBorderStyle {
    return this.#borderStyle;
  }
  set FormBorderStyle(style: FormBorderStyle) {
    this.#borderStyle = style;
    this.#renderChrome();
    this.#applyClientSize();
  }

  get ControlBox(): boolean {
    return this.#controlBox;
  }
  set ControlBox(value: boolean) {
    this.#controlBox = value;
    this.#renderChrome();
  }

  get MinimizeBox(): boolean {
    return this.#minimizeBox;
  }
  set MinimizeBox(value: boolean) {
    this.#minimizeBox = value;
    this.#renderChrome();
  }

  get MaximizeBox(): boolean {
    return this.#maximizeBox;
  }
  set MaximizeBox(value: boolean) {
    this.#maximizeBox = value;
    this.#renderChrome();
  }

  /** The help button shows only when neither minimize nor maximize does, as in Windows. */
  get HelpButton(): boolean {
    return this.#helpButton;
  }
  set HelpButton(value: boolean) {
    this.#helpButton = value;
    this.#renderChrome();
  }

  /** The icon's URL (a form's `$this.Icon`). */
  get Icon(): string | null {
    return this.#icon;
  }
  set Icon(url: string | null) {
    this.#icon = url;
    this.#renderChrome();
    if (this.#shown) notifyWindowsChanged();
  }

  /** The menu bar, under the caption: the window grows by its height, the client area stays as it is. */
  get Menu(): MainMenu | null {
    return this.#menu;
  }
  set Menu(menu: MainMenu | null) {
    this.#openMenu?.close();
    this.#menu = menu;
    this.#renderMenuBar();
    this.#applyClientSize();
  }

  get AcceptButton(): Button | null {
    return this.#acceptButton;
  }
  set AcceptButton(button: Button | null) {
    if (this.#acceptButton) this.#acceptButton.isDefault = false;
    this.#acceptButton = button;
    if (button) button.isDefault = true;
  }

  get WindowState(): FormWindowState {
    return this.#windowState;
  }
  set WindowState(state: FormWindowState) {
    this.#setWindowState(state);
  }

  /**
   * Not WinForms: JungleFlasherWeb's reload button, over the client area's top right corner (right of the main
   * window's tabs), its place and look the theme's (`.jf-reload-button`). It isn't a control: the form's event
   * handling, tab order and layout don't see it. dev/reload.ts shows it on the main window when the dev server
   * has newer code; shown again, it takes the new tooltip and click handler. Only a reload removes it.
   */
  showReloadButton(title: string, onClick: () => void): void {
    let button = this.#reloadButton;
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'jf-reload-button';
      button.tabIndex = -1;
      // Like a caption button: clicking it leaves the focus where it was, and the click isn't the form's.
      button.addEventListener('mousedown', (e) => e.preventDefault());
      this.#client.append(button);
      this.#reloadButton = button;
    }
    button.title = title;
    button.setAttribute('aria-label', title);
    button.onclick = (e) => {
      e.stopPropagation();
      onClick();
    };
  }

  #renderChrome(): void {
    this.element.classList.toggle('jf-borderless', !this.#framed);
    this.#caption.hidden = !this.#framed;
    this.#captionIcon.hidden = !this.#controlBox || !this.#icon;
    if (this.#icon) this.#captionIcon.src = this.#icon;
    const buttons: HTMLElement[] = [];
    if (this.#controlBox) {
      const box = (kind: string, enabled: boolean, title: string, onClick: () => void): HTMLElement => {
        const b = document.createElement('span');
        b.className = `jf-caption-button jf-caption-${kind}`;
        if (!enabled) b.classList.add('jf-disabled');
        b.title = title;
        b.innerHTML = `<svg width="19" height="19" viewBox="0 0 19 19" aria-hidden="true">${GLYPHS[kind] ?? ''}</svg>`;
        if (enabled) b.addEventListener('click', onClick);
        return b;
      };
      if (this.#minimizeBox || this.#maximizeBox) {
        const maximized = this.#restoreBounds !== null;
        buttons.push(
          box('minimize', this.#minimizeBox, 'Minimize', () =>
            this.#setWindowState(FormWindowState.Minimized),
          ),
          box(
            maximized ? 'restore' : 'maximize',
            this.#maximizeBox,
            maximized ? 'Restore Down' : 'Maximize',
            () => this.#toggleMaximize(),
          ),
        );
      } else if (this.#helpButton) {
        buttons.push(box('help', true, 'Help', () => {}));
      }
      // The main window (JungleFlasher's) closes with the page; its close box does nothing (Close).
      buttons.push(box('close', true, 'Close', () => this.Close()));
    }
    this.#captionButtons.replaceChildren(...buttons);
    this.#renderResizeHandles();
  }

  // -------------------------------------------------------------------------------------------------
  // The menu bar

  #renderMenuBar(): void {
    const bar = this.#menuBar;
    bar.hidden = !this.#menu;
    bar.replaceChildren();
    if (!this.#menu) return;
    for (const item of this.#menu.MenuItems) {
      if (!item.Visible) continue;
      const el = document.createElement('span');
      el.className = 'jf-menubar-item';
      if (!item.Enabled) el.classList.add('jf-disabled');
      el.textContent = stripMnemonic(item.Text);
      el.addEventListener('mousedown', (e) => e.preventDefault());
      el.addEventListener('click', () => {
        if (this.#openMenu?.item === item) this.#openMenu.close();
        else this.#openDropDown(item, el);
      });
      // With a menu open, pointing at another of the bar's items opens that one.
      el.addEventListener('mouseenter', () => {
        if (this.#openMenu && this.#openMenu.item !== item) this.#openDropDown(item, el);
      });
      bar.append(el);
    }
  }

  #openDropDown(item: MenuItem, el: HTMLElement): void {
    if (!item.Enabled) return;
    if (!item.IsParent) {
      this.#openMenu?.close();
      item.PerformClick();
      return;
    }
    this.#openMenu?.close();
    const r = el.getBoundingClientRect();
    el.classList.add('jf-open');
    const entry = { item, close: (): void => {} };
    this.#openMenu = entry;
    entry.close = showDropDown(item, r.left, r.bottom, r.height, {
      keepOpenFor: [this.#menuBar],
      onClose: () => {
        el.classList.remove('jf-open');
        if (this.#openMenu === entry) this.#openMenu = null;
      },
    });
  }

  // -------------------------------------------------------------------------------------------------
  // Showing and closing

  get Modal(): boolean {
    return this.#modal && this.#shown;
  }

  get DialogResult(): DialogResult {
    return this.#dialogResult;
  }
  /** On a modal form, a result other than None closes it once the current event is handled. */
  set DialogResult(result: DialogResult) {
    this.#dialogResult = result;
    if (this.Modal && result !== DialogResult.None) setTimeout(() => this.#closeModal());
  }

  /**
   * The application's active form: its topmost window (JungleFlasher's; windows.ts). A modal form shown without
   * an owner is owned by it, as WinForms' ShowDialog takes the thread's active window.
   */
  static get ActiveForm(): Form | null {
    const stack = windows();
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]!._task === MAIN_TASK) return stack[i]!;
    return null;
  }

  /** Shows the main form (JungleFlasher's, which closes with the page) and raises Load. */
  async showMain(): Promise<void> {
    this.#main = true;
    this.#open();
    this.#place();
    this.Activate();
    await this.Load.invokeAsync(this, EventArgs.Empty);
  }

  /** Form.Show: shows the form as a window of its own, not modal, after Load; shown already, it's made visible. */
  override Show(): void {
    if (this.#shown) {
      super.Show();
      return;
    }
    this.#open();
    this.element.style.visibility = 'hidden';
    void this.Load.invokeAsync(this, EventArgs.Empty).then(() => {
      if (!this.#shown) return;
      this.#place();
      this.element.style.visibility = '';
      this.Activate();
    });
  }

  /** Shows the form as a modal window and resolves with its DialogResult when it closes. */
  ShowDialog(owner: Form | null = Form.ActiveForm): Promise<DialogResult> {
    if (this.#shown) throw new Error('The form is already shown.');
    closeAllPopups();
    this.Owner = owner;
    if (owner) this._task = owner._task;
    this.#modal = true;
    this.#dialogResult = DialogResult.None;
    // A minimized owner comes back, so the dialog is seen.
    if (owner) owner.#restoreWithOwners();
    this.#open();
    this.element.style.visibility = 'hidden';
    this.#disabledWindows = windows().filter((w) => w !== this && w._task === this._task);
    for (const w of this.#disabledWindows) w.#setDisabledByModal(true);
    // Active at once, so the keyboard isn't left in a disabled window while Load runs. The window keeps its
    // focused control, which has the focus again when the dialog closes.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && this.#disabledWindows.some((w) => w.element.contains(focused)))
      focused.blur();
    setForeground(this);
    const result = new Promise<DialogResult>((resolve) => (this.#resolve = resolve));
    void this.Load.invokeAsync(this, EventArgs.Empty).then(() => {
      if (!this.#shown) return;
      this.#place();
      this.element.style.visibility = '';
      this.#focusFirst();
      this.Activated.invoke(this, EventArgs.Empty);
    });
    return result;
  }

  /** Closes the form: Closing (which can cancel), then Closed. The main window closes only with the page. */
  Close(): void {
    if (!this.#shown) return;
    if (this.#modal) {
      if (this.#dialogResult === DialogResult.None) this.#dialogResult = DialogResult.Cancel;
      void this.#closeModal();
    } else if (!this.#main) void this.#closeModeless();
  }

  /** Click handlers on the form still running: a modal form closes after them (Control.OnClick). */
  readonly #running = new Set<Promise<void>>();

  /** @internal A click's handlers, which a modal form's closing waits for. */
  _holdOpenFor(running: Promise<void>): void {
    if (!this.Modal) return;
    this.#running.add(running);
    void running.finally(() => this.#running.delete(running));
  }

  async #closeModal(): Promise<void> {
    if (!this.Modal || this.#closing) return;
    this.#closing = true;
    while (this.#running.size > 0) await Promise.all(this.#running);
    const e = new CancelEventArgs();
    await this.Closing.invokeAsync(this, e);
    this.#closing = false;
    if (e.Cancel) {
      this.#dialogResult = DialogResult.None;
      return;
    }
    closeAllPopups();
    this.#removeWindow();
    this.#modal = false;
    for (const w of this.#disabledWindows) w.#setDisabledByModal(false);
    this.#disabledWindows = [];
    // Its owner is active again, as Windows activates a modal window's owner when it closes.
    const owner = this.Owner;
    const next = owner && owner.#shown ? owner : topmostWindow((w) => w._task === this._task);
    next?.Activate();
    this.Closed.invoke(this, EventArgs.Empty);
    const resolve = this.#resolve;
    this.#resolve = null;
    resolve?.(this.#dialogResult);
  }

  async #closeModeless(): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    const e = new CancelEventArgs();
    await this.Closing.invokeAsync(this, e);
    this.#closing = false;
    if (e.Cancel || !this.#shown) return;
    this.#openMenu?.close();
    const wasForeground = foregroundWindow() === this;
    this.#removeWindow();
    // The next window down is activated, as Windows does.
    if (wasForeground) topmostWindow()?.Activate();
    this.Closed.invoke(this, EventArgs.Empty);
  }

  #open(): void {
    this.element.classList.add('jf-toplevel');
    desktopHost().append(this.element);
    this.#shown = true;
    this.boundsChanged();
    addWindow(this);
  }

  #removeWindow(): void {
    this.element.remove();
    this.element.classList.remove('jf-toplevel');
    this.#shown = false;
    this.boundsChanged();
    removeWindow(this);
  }

  /** CenterParent over the owner, CenterScreen on the desktop, Manual at Location, else the next default place. */
  #place(): void {
    const area = workArea();
    const w = this.Width;
    const h = this.Height;
    let x = (area.width - w) / 2;
    let y = (area.height - h) / 2;
    const owner = this.Owner;
    if (this.StartPosition === FormStartPosition.CenterParent && owner && owner.#shown) {
      x = owner.Left + (owner.Width - w) / 2;
      y = owner.Top + (owner.Height - h) / 2;
    } else if (this.StartPosition === FormStartPosition.Manual) {
      x = this.Left;
      y = this.Top;
    } else if (
      this.StartPosition === FormStartPosition.WindowsDefaultLocation ||
      this.StartPosition === FormStartPosition.WindowsDefaultBounds
    ) {
      x = y = 22 + 26 * (cascade++ % 10);
    }
    x = Math.max(0, Math.min(x, area.width - w));
    y = Math.max(0, Math.min(y, area.height - h));
    this.Location = new Point(Math.round(x), Math.round(y));
  }

  // -------------------------------------------------------------------------------------------------
  // Activation

  /**
   * Form.Activate: brings the window to the front (back from the taskbar if it is minimized) and gives it the
   * keyboard. A window a modal form disabled brings up the modal form instead, flashing its caption.
   */
  Activate(): void {
    if (!this.#shown) return;
    this.#restoreWithOwners();
    if (this.#disabledBy > 0) {
      // The window comes up with its modal form above it.
      bringToFront(this);
      const stack = windows();
      for (let i = stack.length - 1; i >= 0; i--) {
        const w = stack[i]!;
        if (w !== this && w._task === this._task && w.#disabledBy === 0) {
          w.Activate();
          w.#flash();
          return;
        }
      }
      return;
    }
    const stack = windows();
    const top = stack[stack.length - 1];
    const onTop = top === this || (top !== undefined && isOwnedBy(top, this));
    const changed = foregroundWindow() !== this;
    if (!onTop) bringToFront(this);
    if (changed) setForeground(this);
    if (!this.element.contains(document.activeElement)) this.#restoreFocus();
    if (changed) this.Activated.invoke(this, EventArgs.Empty);
  }

  /** Whether the window is drawn: shown and visible, and neither it nor an owner minimized. */
  get _onScreen(): boolean {
    return this.#shown && !this.element.hidden && !this.#minimizedWithOwners;
  }

  /** Whether the window or an owner is minimized: owned windows are hidden with their owner. */
  get #minimizedWithOwners(): boolean {
    if (this.#windowState === FormWindowState.Minimized) return true;
    const owner = this.Owner;
    return owner !== null && owner.#minimizedWithOwners;
  }

  /** Brings the window and its owners back from the taskbar. */
  #restoreWithOwners(): void {
    const owner = this.Owner;
    if (owner) owner.#restoreWithOwners();
    if (this.#windowState === FormWindowState.Minimized) this.#restore();
  }

  /** Whether a modal form disabled the window. */
  get _disabled(): boolean {
    return this.#disabledBy > 0;
  }

  /** @internal The window's place in the z-order and its caption, active or not (windows.ts). */
  _applyWindowLayer(z: number, active: boolean): void {
    this.element.style.zIndex = String(z);
    this.element.classList.toggle('jf-inactive', !active);
    this.element.classList.toggle('jf-minimized', this.#minimizedWithOwners);
  }

  /** @internal Keeps the window on a resized desktop: a maximized one fills it, another keeps its caption on it. */
  _fitToWorkArea(): void {
    if (!this.#shown) return;
    if (this.#windowState === FormWindowState.Maximized) {
      this.#fitMaximized();
      return;
    }
    if (this.#restoreBounds) return;
    const p = this.#clampPosition(this.Left, this.Top);
    if (p.X !== this.Left || p.Y !== this.Top) this.Location = p;
  }

  /** The control that had the focus when the window was last active, or the first one. */
  #restoreFocus(): void {
    const f = this.#focused;
    if (f && f.FindForm() === this && f.Focus()) return;
    this.#focusFirst();
  }

  #setDisabledByModal(on: boolean): void {
    this.#disabledBy = Math.max(0, this.#disabledBy + (on ? 1 : -1));
    const disabled = this.#disabledBy > 0;
    for (const part of [this.#caption, this.#menuBar, this.#client, ...this.#resizeHandles])
      part.inert = disabled;
    this.#blocker.hidden = !disabled;
    if (disabled) this.#openMenu?.close();
  }

  #flash(): void {
    window.clearInterval(this.#flashTimer);
    let n = 0;
    this.#flashTimer = window.setInterval(() => {
      this.element.classList.toggle('jf-flash', n % 2 === 0);
      if (++n >= 8) {
        window.clearInterval(this.#flashTimer);
        this.element.classList.remove('jf-flash');
      }
    }, 70);
  }

  // -------------------------------------------------------------------------------------------------
  // Minimized, maximized, moved and resized

  #setWindowState(state: FormWindowState): void {
    const old = this.#windowState;
    if (state === old || !this.#framed) return;
    this.#windowState = state;
    if (state === FormWindowState.Minimized) {
      this.#stateBeforeMinimize = old;
    } else if (state === FormWindowState.Maximized) {
      if (!this.#restoreBounds)
        this.#restoreBounds = {
          left: this.Left,
          top: this.Top,
          width: this.#clientWidth,
          height: this.#clientHeight,
        };
      this.#fitMaximized();
    } else if (this.#restoreBounds) {
      const r = this.#restoreBounds;
      this.#restoreBounds = null;
      this.Location = new Point(r.left, r.top);
      this.ClientSize = new Size(r.width, r.height);
    }
    this.element.classList.toggle('jf-maximized', this.#restoreBounds !== null);
    this.#renderChrome();
    restackWindows();
    if (state === FormWindowState.Minimized && this.#shown) {
      const fg = foregroundWindow();
      if (fg === this || (fg && isOwnedBy(fg, this))) {
        if (this.element.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
        setForeground(null);
        // The next window down is activated, as Windows does.
        topmostWindow()?.Activate();
      }
    }
  }

  /** Back from the taskbar, as it was before it was minimized. */
  #restore(): void {
    this.#setWindowState(this.#stateBeforeMinimize);
  }

  get #canMaximize(): boolean {
    return this.#framed && this.#controlBox && this.#maximizeBox;
  }

  #toggleMaximize(): void {
    if (!this.#canMaximize) return;
    this.#setWindowState(
      this.#windowState === FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized,
    );
  }

  #fitMaximized(): void {
    const area = workArea();
    const chrome = this.#chrome;
    this.Location = new Point(0, 0);
    this.ClientSize = new Size(
      Math.max(0, area.width - chrome.Width),
      Math.max(0, area.height - chrome.Height),
    );
  }

  /** A place for the window that keeps its caption on the desktop. */
  #clampPosition(x: number, y: number): Point {
    const area = workArea();
    const left = Math.min(Math.max(x, KEEP_VISIBLE - this.Width), area.width - KEEP_VISIBLE);
    const top = Math.min(Math.max(y, 0), Math.max(0, area.height - CAPTION - FRAME));
    return new Point(Math.round(left), Math.round(top));
  }

  /** A framed window moves by its caption; double-clicking the caption maximizes or restores it. */
  #enableCaptionDrag(): void {
    const caption = this.#caption;
    caption.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.#shown || this.#restoreBounds) return;
      if ((e.target as Element).closest('.jf-caption-button')) return;
      const x0 = this.Left;
      const y0 = this.Top;
      const sx = e.clientX;
      const sy = e.clientY;
      caption.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent): void => {
        this.Location = this.#clampPosition(x0 + m.clientX - sx, y0 + m.clientY - sy);
      };
      const end = (): void => {
        caption.removeEventListener('pointermove', move);
        caption.removeEventListener('pointerup', end);
        caption.removeEventListener('pointercancel', end);
      };
      caption.addEventListener('pointermove', move);
      caption.addEventListener('pointerup', end);
      caption.addEventListener('pointercancel', end);
    });
    caption.addEventListener('dblclick', (e) => {
      if (!(e.target as Element).closest('.jf-caption-button')) this.#toggleMaximize();
    });
  }

  /** A sizable window's edges and corners, which resize it. */
  #renderResizeHandles(): void {
    for (const h of this.#resizeHandles) h.remove();
    this.#resizeHandles = [];
    if (!this.#framed || !this.#sizable || this.#restoreBounds) return;
    for (const edge of EDGES) {
      const handle = document.createElement('div');
      handle.className = `jf-resize jf-resize-${edge}`;
      handle.inert = this.#disabledBy > 0;
      handle.addEventListener('pointerdown', (e) => this.#startResize(e, handle, edge));
      this.#resizeHandles.push(handle);
    }
    this.element.append(...this.#resizeHandles);
  }

  #startResize(e: PointerEvent, handle: HTMLElement, edge: (typeof EDGES)[number]): void {
    if (e.button !== 0 || !this.#shown) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const x0 = this.Left;
    const y0 = this.Top;
    const w0 = this.Width;
    const h0 = this.Height;
    const sx = e.clientX;
    const sy = e.clientY;
    const chrome = this.#chrome;
    const minW = Math.max(this.MinimumSize.Width, MIN_WIDTH);
    const minH = Math.max(this.MinimumSize.Height, chrome.Height);
    const maxW = this.MaximumSize.Width || Infinity;
    const maxH = this.MaximumSize.Height || Infinity;
    const move = (m: PointerEvent): void => {
      const dx = m.clientX - sx;
      const dy = m.clientY - sy;
      let w = edge.includes('e') ? w0 + dx : edge.includes('w') ? w0 - dx : w0;
      let h = edge.includes('s') ? h0 + dy : edge.includes('n') ? h0 - dy : h0;
      w = Math.round(Math.min(Math.max(w, minW), maxW));
      h = Math.round(Math.min(Math.max(h, minH), maxH));
      // The top edge stops at the desktop's top.
      if (edge.includes('n') && y0 + h0 - h < 0) h = y0 + h0;
      const x = edge.includes('w') ? x0 + w0 - w : x0;
      const y = edge.includes('n') ? y0 + h0 - h : y0;
      this.Location = new Point(x, y);
      this.ClientSize = new Size(w - chrome.Width, h - chrome.Height);
    };
    const end = (): void => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }

  // -------------------------------------------------------------------------------------------------
  // The keyboard's place in the window

  /** The window's controls that take the focus, in tab order. */
  #focusables(): HTMLElement[] {
    const all = this.#client.querySelectorAll<HTMLElement>(
      'input:not([disabled]):not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex="0"]',
    );
    return [...all].filter(
      (el) =>
        el.offsetParent !== null && !(el instanceof HTMLInputElement && el.type === 'radio' && !el.checked),
    );
  }

  /** As WinForms selects the first control in tab order when a form is shown. */
  #focusFirst(): void {
    const first = this.#focusables()[0];
    if (first) first.focus({ focusVisible: false } as FocusOptions);
    else this.element.focus({ focusVisible: false } as FocusOptions);
  }

  /** Tab goes round the window's controls, as in Windows: it doesn't leave for the taskbar or the desktop. */
  #wrapTab(e: KeyboardEvent): void {
    const list = this.#focusables();
    const first = list[0];
    const last = list[list.length - 1];
    if (!first || !last) return;
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && list.includes(active);
    if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && (active === first || !inside)) {
      e.preventDefault();
      last.focus();
    }
  }

  get ActiveControl(): Control | null {
    return this.element.contains(document.activeElement) ? controlFromElement(document.activeElement) : null;
  }

  // -------------------------------------------------------------------------------------------------
  // DOM events of the form's controls

  #listen(): void {
    const el = this.element;
    el.tabIndex = -1;
    // A click anywhere in the window activates it first (on a disabled one, brings up its modal form).
    el.addEventListener(
      'pointerdown',
      () => {
        if (this.#shown) this.Activate();
      },
      true,
    );
    el.addEventListener('keydown', (e) => this.#keyDown(e));
    el.addEventListener('mousedown', (e) => {
      const target = e.target as Element;
      // Clicking something that can't take focus (a label, a page) leaves the focus where it was.
      if (!target.closest('input, textarea, button, select, [tabindex]:not(.jf-window)')) e.preventDefault();
      controlFromElement(target)?._domMouse('down', e);
    });
    el.addEventListener('mouseup', (e) => controlFromElement(e.target)?._domMouse('up', e));
    el.addEventListener('click', (e) => this.#click(e));
    el.addEventListener('dblclick', (e) => controlFromElement(e.target)?._domDoubleClick());
    el.addEventListener('change', (e) => {
      const c = controlFromElement(e.target);
      if (c instanceof RadioButton) c._domChange();
    });
    el.addEventListener('contextmenu', (e) => this.#contextMenu(e));
    el.addEventListener('focusin', (e) => this.#focusIn(e));
    el.addEventListener('dragenter', (e) => this.#drag(e));
    el.addEventListener('dragover', (e) => this.#drag(e));
    el.addEventListener('dragleave', (e) => {
      if (!el.contains(e.relatedTarget as Node | null)) this.#setDropTarget(null, e);
    });
    el.addEventListener('drop', (e) => this.#drop(e));
  }

  #click(e: MouseEvent): void {
    const control = controlFromElement(e.target);
    if (!control) return;
    if (control instanceof LinkLabel) {
      control._domLinkClick(e);
      return;
    }
    // A check box's or radio button's label passes the click on to its input: count that one only.
    if ('_domInputClick' in control) {
      if (e.target instanceof HTMLInputElement)
        (control as unknown as { _domInputClick(e: MouseEvent): void })._domInputClick(e);
      return;
    }
    control._domClick();
  }

  #keyDown(e: KeyboardEvent): void {
    if (e.defaultPrevented) return;
    const args = KeyEventArgs.fromDom(e);
    const control = controlFromElement(e.target);
    if (this.KeyPreview) {
      this.KeyDown.invoke(this, args);
      // The original's shortcuts are Ctrl+F1 to Ctrl+F12: keep them from the browser (reload, find).
      if (args.Control && args.KeyCode >= Keys.F1 && args.KeyCode <= Keys.F12) e.preventDefault();
    }
    if (!args.Handled && control && control !== this) control.KeyDown.invoke(control, args);
    if (args.Handled) {
      e.preventDefault();
      return;
    }
    const press = KeyPressEventArgs.fromDom(e);
    if (press) {
      if (this.KeyPreview) this.KeyPress.invoke(this, press);
      if (!press.Handled && control && control !== this) control.KeyPress.invoke(control, press);
      if (press.Handled) {
        e.preventDefault();
        return;
      }
    }
    // Escape clicks the CancelButton (Form.ProcessDialogKey).
    if (e.keyCode === Keys.Escape && this.CancelButton) {
      e.preventDefault();
      this.CancelButton.PerformClick();
      return;
    }
    if (e.keyCode === Keys.Tab && !e.ctrlKey && !e.altKey && !control?.isInputKey(Keys.Tab)) {
      this.#wrapTab(e);
      return;
    }
    // Enter clicks the AcceptButton, unless a button or a multiline box takes it.
    if (e.keyCode === Keys.Enter && !e.altKey && this.#acceptButton) {
      if (control instanceof Button || control?.isInputKey(Keys.Enter) || e.defaultPrevented) return;
      e.preventDefault();
      this.#acceptButton.PerformClick();
    }
  }

  #contextMenu(e: MouseEvent): void {
    for (let c = controlFromElement(e.target); c; c = c.Parent) {
      if (c.hasNativeContextMenu) return;
      if (c.ContextMenu) {
        e.preventDefault();
        if (c.Enabled) c.ContextMenu.showAt(c, e.clientX, e.clientY);
        return;
      }
    }
    e.preventDefault();
  }

  /** Enter and Leave, for focus moving between this form's controls. */
  #focusIn(e: FocusEvent): void {
    // The keyboard moving into a window that isn't the active one activates it.
    if (this.#shown && this.#disabledBy === 0 && foregroundWindow() !== this) this.Activate();
    const control = controlFromElement(e.target);
    if (!control || control === this || control === this.#focused) return;
    const previous = this.#focused;
    this.#focused = control;
    previous?.Leave.invoke(previous, EventArgs.Empty);
    control.Enter.invoke(control, EventArgs.Empty);
  }

  /** The control that takes a drop: the one under the pointer, or the nearest parent that allows drops. */
  #dropTargetAt(target: EventTarget | null): Control | null {
    for (let c = controlFromElement(target); c; c = c.Parent) {
      if (c.AllowDrop && c.Enabled) return c;
    }
    return null;
  }

  #setDropTarget(control: Control | null, e: DragEvent): void {
    if (control === this.#dropTarget) return;
    const previous = this.#dropTarget;
    this.#dropTarget = control;
    this.#dropEffect = DragDropEffects.None;
    previous?.DragLeave.invoke(previous, EventArgs.Empty);
    if (control) {
      const args = this.#dragArgs(e);
      control.DragEnter.invoke(control, args);
      this.#dropEffect = args.Effect;
    }
  }

  #dragArgs(e: DragEvent): DragEventArgs {
    return new DragEventArgs(new DataObject(e.dataTransfer), Math.round(e.clientX), Math.round(e.clientY));
  }

  #drag(e: DragEvent): void {
    // Always handled here, so the browser never opens a dropped file in place of the app.
    e.preventDefault();
    this.#setDropTarget(this.#dropTargetAt(e.target), e);
    if (e.dataTransfer) {
      const effect = this.#dropEffect;
      e.dataTransfer.dropEffect =
        effect === DragDropEffects.None
          ? 'none'
          : effect === DragDropEffects.Move
            ? 'move'
            : effect === DragDropEffects.Link
              ? 'link'
              : 'copy';
    }
  }

  #drop(e: DragEvent): void {
    e.preventDefault();
    const control = this.#dropTarget;
    const effect = this.#dropEffect;
    this.#dropTarget = null;
    this.#dropEffect = DragDropEffects.None;
    if (!control || effect === DragDropEffects.None) return;
    const args = this.#dragArgs(e);
    args.Effect = effect;
    control.DragDrop.invoke(control, args);
  }
}

/** Keeps a file dropped outside the forms from being opened by the browser in place of the app. */
export function blockStrayDrops(): void {
  for (const type of ['dragover', 'drop'] as const) {
    window.addEventListener(type, (e) => {
      if (!e.defaultPrevented) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
      }
    });
  }
}
