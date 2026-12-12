// GroupBox, PictureBox, TabControl and TabPage.

import { stripMnemonic } from './buttons';
import { Control } from './control';
import { Event, EventArgs, FlatStyle, Keys } from './core';

export class GroupBox extends Control {
  readonly #frame = document.createElement('div');
  readonly #caption = document.createElement('span');
  #flatStyle: FlatStyle = FlatStyle.Standard;

  constructor() {
    super('jf-groupbox jf-standard', 200, 100);
    this.#frame.className = 'jf-group-frame';
    this.#caption.className = 'jf-group-text';
    this.element.append(this.#frame, this.#caption);
  }

  get FlatStyle(): FlatStyle {
    return this.#flatStyle;
  }
  set FlatStyle(style: FlatStyle) {
    this.#flatStyle = style;
    this.element.classList.toggle('jf-system', style === FlatStyle.System);
    this.element.classList.toggle('jf-standard', style !== FlatStyle.System);
  }

  protected override renderText(text: string): void {
    this.#caption.textContent = stripMnemonic(text);
    this.#caption.hidden = text === '';
  }
}

/** Shows its Image at its top left, unscaled (SizeMode Normal). */
export class PictureBox extends Control {
  readonly #image = document.createElement('img');
  #url: string | null = null;

  constructor() {
    super('jf-picturebox', 100, 50);
    this.#image.alt = '';
    this.#image.draggable = false;
    this.#image.hidden = true;
    this.element.append(this.#image);
  }

  /** The image's URL (the forms' images are bundled files). */
  get Image(): string | null {
    return this.#url;
  }
  set Image(url: string | null) {
    this.#url = url;
    this.#image.hidden = url === null;
    if (url) this.#image.src = url;
    else this.#image.removeAttribute('src');
  }
}

export class TabPage extends Control {
  /** @internal The page's tab in its TabControl's strip. */
  readonly tab = document.createElement('div');

  constructor() {
    super('jf-tabpage', 200, 100);
    this.tab.className = 'jf-tab';
    this.tab.setAttribute('role', 'tab');
  }

  protected override renderText(text: string): void {
    this.tab.textContent = text;
  }
}

/** The pages are its Controls; TabPages is the same collection. */
export class TabControl extends Control {
  readonly SelectedIndexChanged = new Event();
  readonly #strip = document.createElement('div');
  readonly #pane = document.createElement('div');
  #selectedIndex = -1;
  /** SelectedIndex set before its page was added (the designer sets it before adding the pages). */
  #pendingIndex: number | null = null;
  #multiline = false;

  constructor() {
    super('jf-tabcontrol', 200, 100);
    this.#strip.className = 'jf-tab-strip';
    this.#strip.setAttribute('role', 'tablist');
    this.#strip.tabIndex = 0;
    this.#pane.className = 'jf-tab-pane';
    this.element.append(this.#pane, this.#strip);
    this.#strip.addEventListener('keydown', (e) => this.#stripKey(e));
    this.renderTabStop();
  }

  get TabPages(): TabControl['Controls'] {
    return this.Controls;
  }

  protected override get focusElement(): HTMLElement {
    return this.#strip;
  }

  get Multiline(): boolean {
    return this.#multiline;
  }
  set Multiline(value: boolean) {
    this.#multiline = value;
    this.element.classList.toggle('jf-multiline', value);
  }

  get TabCount(): number {
    return this.Controls.Count;
  }

  get SelectedIndex(): number {
    return this.#selectedIndex;
  }
  set SelectedIndex(index: number) {
    if (index >= this.Controls.Count && index >= 0) {
      // Before its page is added (the designer's order): applied when it is.
      this.#pendingIndex = index;
      return;
    }
    if (index < -1 || index >= this.Controls.Count) throw new RangeError(`no tab ${index}`);
    if (index === this.#selectedIndex) return;
    this.#selectedIndex = index;
    this.#updateSelection();
    this.OnSelectedIndexChanged(EventArgs.Empty);
  }

  get SelectedTab(): TabPage | null {
    return this.#selectedIndex >= 0 ? (this.Controls.get(this.#selectedIndex) as TabPage) : null;
  }
  set SelectedTab(page: TabPage | null) {
    this.SelectedIndex = page ? this.Controls.IndexOf(page) : -1;
  }

  protected OnSelectedIndexChanged(e: EventArgs): void {
    this.SelectedIndexChanged.invoke(this, e);
  }

  // The pages' tabs follow the page order (not TabIndex), like the pages' DOM order.
  override _arrangeChildren(): void {
    const pages = [...this.Controls] as TabPage[];
    for (const page of pages) this.element.append(page.element);
    this.#strip.replaceChildren(...pages.map((p) => p.tab));
  }

  override _childAdded(child: Control): void {
    const page = child as TabPage;
    // The click focuses the strip itself (it has a tab index), without the keyboard's focus ring.
    page.tab.onmousedown = (e) => {
      if (e.button === 0 && this.Enabled) this.SelectedTab = page;
    };
    if (this.#pendingIndex !== null && this.#pendingIndex < this.Controls.Count) {
      this.#selectedIndex = this.#pendingIndex;
      this.#pendingIndex = null;
    } else if (this.#selectedIndex < 0) {
      this.#selectedIndex = 0;
    }
    this.#updateSelection();
  }

  override _childRemoved(_child: Control, index: number): void {
    if (this.Controls.Count === 0) {
      this.#selectedIndex = -1;
    } else if (index <= this.#selectedIndex) {
      this.#selectedIndex = Math.max(0, this.#selectedIndex - 1);
    }
    this.#updateSelection();
  }

  /** As TabControl.UpdateTabSelection: the selected page is shown, the others hidden. */
  #updateSelection(): void {
    [...this.Controls].forEach((page, i) => {
      const selected = i === this.#selectedIndex;
      page.Visible = selected;
      (page as TabPage).tab.classList.toggle('jf-selected', selected);
      (page as TabPage).tab.setAttribute('aria-selected', String(selected));
    });
  }

  #stripKey(e: KeyboardEvent): void {
    const n = this.Controls.Count;
    if (n === 0 || !this.Enabled) return;
    let next = this.#selectedIndex;
    if (e.keyCode === Keys.Left || e.keyCode === Keys.Up) next = Math.max(0, next - 1);
    else if (e.keyCode === Keys.Right || e.keyCode === Keys.Down) next = Math.min(n - 1, next + 1);
    else if (e.keyCode === Keys.Home) next = 0;
    else if (e.keyCode === Keys.End) next = n - 1;
    else return;
    e.preventDefault();
    this.SelectedIndex = next;
  }
}
