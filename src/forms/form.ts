// Form: a window (frame, caption, client area) and the dispatcher for its controls' DOM events. The
// main form sits in the page; ShowDialog opens a form as a modal <dialog> over it, the way WinForms'
// modal loop disables its owner.

import { Button, RadioButton } from './buttons';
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
  KeyEventArgs,
  KeyPressEventArgs,
  Keys,
  Size,
} from './core';
import { closeAllPopups } from './popup';
import { LinkLabel } from './text';

/** The caption buttons' white glyphs, on Luna's 21 x 21 buttons (19 x 19 inside their border). */
const GLYPHS: Record<string, string> = {
  minimize: '<rect x="4" y="12" width="7" height="3" fill="#fff"/>',
  maximize: '<path d="M4 4h11v11H4zM5 7v7h9V7z" fill="#fff" fill-rule="evenodd"/>',
  help: '<path d="M6.5 7.2a3 3 0 1 1 4.2 2.6c-.8.4-1.2.9-1.2 1.7v.8" fill="none" stroke="#fff" stroke-width="2"/><rect x="8.5" y="13.5" width="2" height="2" fill="#fff"/>',
  close: '<path d="M5 5l9 9M14 5l-9 9" stroke="#fff" stroke-width="2"/>',
};

/** Luna's frame: 3 px at the sides and bottom, and a 26 px caption under the top 3 px. */
const FRAME = 3;
const CAPTION = 26;

/** The forms on screen, the active (topmost) last. */
const openForms: Form[] = [];

export class Form extends Control {
  readonly Load = new Event();
  readonly Closing = new Event<CancelEventArgs>();
  readonly Closed = new Event();
  readonly Activated = new Event();

  readonly #caption = document.createElement('div');
  readonly #captionIcon = document.createElement('img');
  readonly #captionText = document.createElement('span');
  readonly #captionButtons = document.createElement('div');
  readonly #client = document.createElement('div');
  #dialog: HTMLDialogElement | null = null;
  #shown = false;
  #closing = false;
  #dialogResult: DialogResult = DialogResult.None;
  #resolve: ((result: DialogResult) => void) | null = null;
  #clientWidth = 292;
  #clientHeight = 266;
  #borderStyle: FormBorderStyle = FormBorderStyle.Sizable;
  #controlBox = true;
  #minimizeBox = true;
  #maximizeBox = true;
  #helpButton = false;
  #icon: string | null = null;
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
    this.#client.className = 'jf-client';
    this.element.append(this.#caption, this.#client);
    this.#renderChrome();
    this.#applyClientSize();
    this.#listen();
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

  // The window's size is its client size plus the frame, and its place is set when it is shown (a
  // dialog's <dialog> is placed), so Location and Size don't style the window element.
  protected override boundsChanged(): void {
    const s = this.element.style;
    s.width = s.height = s.left = s.top = '';
  }

  protected override renderText(text: string): void {
    this.#captionText.textContent = text;
    this.element.setAttribute('aria-label', text);
  }

  protected override renderBackColor(color: string | null): void {
    if (color && color !== 'transparent') this.#client.style.setProperty('--jf-back', color);
    else this.#client.style.removeProperty('--jf-back');
  }

  // -------------------------------------------------------------------------------------------------
  // Window properties

  get ClientSize(): Size {
    return new Size(this.#clientWidth, this.#clientHeight);
  }
  set ClientSize(size: Size) {
    this.#clientWidth = size.Width;
    this.#clientHeight = size.Height;
    this.#applyClientSize();
  }

  get #framed(): boolean {
    return this.#borderStyle !== FormBorderStyle.None;
  }

  #applyClientSize(): void {
    this.#client.style.width = `${this.#clientWidth}px`;
    this.#client.style.height = `${this.#clientHeight}px`;
    const frame = this.#framed ? FRAME : 0;
    const caption = this.#framed ? CAPTION : 0;
    super.Size = new Size(this.#clientWidth + 2 * frame, this.#clientHeight + caption + 2 * frame);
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
  }

  get AcceptButton(): Button | null {
    return this.#acceptButton;
  }
  set AcceptButton(button: Button | null) {
    if (this.#acceptButton) this.#acceptButton.isDefault = false;
    this.#acceptButton = button;
    if (button) button.isDefault = true;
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
      const box = (kind: string, enabled: boolean): HTMLElement => {
        const b = document.createElement('span');
        b.className = `jf-caption-button jf-caption-${kind}`;
        if (!enabled) b.classList.add('jf-disabled');
        b.innerHTML = `<svg width="19" height="19" viewBox="0 0 19 19" aria-hidden="true">${GLYPHS[kind] ?? ''}</svg>`;
        return b;
      };
      if (this.#minimizeBox || this.#maximizeBox) {
        buttons.push(box('minimize', this.#minimizeBox), box('maximize', this.#maximizeBox));
      } else if (this.#helpButton) {
        buttons.push(box('help', true));
      }
      const close = box('close', true);
      close.title = 'Close';
      close.addEventListener('click', () => {
        // A browser page can't close itself; a dialog's close button cancels it.
        if (this.#dialog) this.Close();
      });
      buttons.push(close);
    }
    this.#captionButtons.replaceChildren(...buttons);
  }

  // -------------------------------------------------------------------------------------------------
  // Showing and closing

  get Modal(): boolean {
    return this.#dialog !== null;
  }

  get DialogResult(): DialogResult {
    return this.#dialogResult;
  }
  /** On a modal form, a result other than None closes it once the current event is handled. */
  set DialogResult(result: DialogResult) {
    this.#dialogResult = result;
    if (this.#dialog && result !== DialogResult.None) setTimeout(() => this.#closeModal());
  }

  /** The form in front: the one keyboard input goes to. */
  static get ActiveForm(): Form | null {
    return openForms[openForms.length - 1] ?? null;
  }

  /** Shows the main form in the page and raises Load. */
  async showMain(): Promise<void> {
    document.body.append(this.element);
    this.#shown = true;
    openForms.push(this);
    await this.Load.invokeAsync(this, EventArgs.Empty);
  }

  /** Shows the form as a modal dialog and resolves with its DialogResult when it closes. */
  ShowDialog(owner: Form | null = Form.ActiveForm): Promise<DialogResult> {
    if (this.#dialog) throw new Error('The form is already shown.');
    closeAllPopups();
    this.Owner = owner;
    this.#dialogResult = DialogResult.None;
    const dialog = document.createElement('dialog');
    dialog.className = 'jf-dialog';
    dialog.append(this.element);
    dialog.addEventListener('cancel', (e) => {
      // Escape: the CancelButton, if there is one.
      e.preventDefault();
      this.CancelButton?.PerformClick();
    });
    document.body.append(dialog);
    this.#dialog = dialog;
    this.#shown = true;
    openForms.push(this);
    dialog.style.visibility = 'hidden';
    dialog.showModal();
    this.#enableCaptionDrag();
    const result = new Promise<DialogResult>((resolve) => (this.#resolve = resolve));
    void this.Load.invokeAsync(this, EventArgs.Empty).then(() => {
      if (!this.#dialog) return;
      this.#place();
      dialog.style.visibility = '';
      this.#focusFirst();
      this.Activated.invoke(this, EventArgs.Empty);
    });
    return result;
  }

  /** Closes the form: Closing (which can cancel), then Closed. */
  Close(): void {
    if (this.#dialog) {
      if (this.#dialogResult === DialogResult.None) this.#dialogResult = DialogResult.Cancel;
      void this.#closeModal();
    }
  }

  /** Click handlers on the form still running: a modal form closes after them (Control.OnClick). */
  readonly #running = new Set<Promise<void>>();

  /** @internal A click's handlers, which a modal form's closing waits for. */
  _holdOpenFor(running: Promise<void>): void {
    if (!this.#dialog) return;
    this.#running.add(running);
    void running.finally(() => this.#running.delete(running));
  }

  async #closeModal(): Promise<void> {
    const dialog = this.#dialog;
    if (!dialog || this.#closing) return;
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
    dialog.close();
    dialog.remove();
    this.#dialog = null;
    this.#shown = false;
    openForms.splice(openForms.indexOf(this), 1);
    this.Closed.invoke(this, EventArgs.Empty);
    const resolve = this.#resolve;
    this.#resolve = null;
    resolve?.(this.#dialogResult);
  }

  /** CenterParent over the owner, CenterScreen in the page, Manual at Location. */
  #place(): void {
    const dialog = this.#dialog;
    if (!dialog) return;
    const w = this.element.offsetWidth;
    const h = this.element.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    let x = (vw - w) / 2;
    let y = (vh - h) / 2;
    if (this.StartPosition === FormStartPosition.CenterParent && this.Owner?.isShown) {
      const r = this.Owner.element.getBoundingClientRect();
      x = r.left + (r.width - w) / 2;
      y = r.top + (r.height - h) / 2;
    } else if (this.StartPosition === FormStartPosition.Manual) {
      x = this.Left;
      y = this.Top;
    }
    dialog.style.left = `${Math.round(Math.max(0, Math.min(x, vw - w)))}px`;
    dialog.style.top = `${Math.round(Math.max(0, Math.min(y, vh - h)))}px`;
  }

  /** Dialogs can be moved by their caption. */
  #enableCaptionDrag(): void {
    const dialog = this.#dialog;
    if (!dialog) return;
    this.#caption.onpointerdown = (e) => {
      if (e.button !== 0 || (e.target as Element).closest('.jf-caption-button')) return;
      const r = dialog.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      this.#caption.setPointerCapture(e.pointerId);
      this.#caption.onpointermove = (m) => {
        dialog.style.left = `${Math.round(m.clientX - dx)}px`;
        dialog.style.top = `${Math.round(Math.max(0, m.clientY - dy))}px`;
      };
      this.#caption.onpointerup = () => {
        this.#caption.onpointermove = null;
        this.#caption.onpointerup = null;
      };
    };
  }

  /** As WinForms selects the first control in tab order when a form is shown. */
  #focusFirst(): void {
    const focusable = this.#client.querySelectorAll<HTMLElement>(
      'input:not([disabled]):not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex="0"]',
    );
    for (const el of focusable) {
      if (el.offsetParent === null) continue;
      if (el instanceof HTMLInputElement && el.type === 'radio' && !el.checked) continue;
      el.focus({ focusVisible: false } as FocusOptions);
      return;
    }
    this.element.focus({ focusVisible: false } as FocusOptions);
  }

  get ActiveControl(): Control | null {
    return this.element.contains(document.activeElement) ? controlFromElement(document.activeElement) : null;
  }

  // -------------------------------------------------------------------------------------------------
  // DOM events of the form's controls

  #listen(): void {
    const el = this.element;
    el.tabIndex = -1;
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
