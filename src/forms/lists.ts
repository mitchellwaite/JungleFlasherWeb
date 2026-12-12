// ListBox and ComboBox, and their Items.

import { Control } from './control';
import { ComboBoxStyle, Event, EventArgs, Keys } from './core';
import { showPopup, type Popup } from './popup';

/** A list's items. Items show as their string (an object's toString()). */
export class ObjectCollection implements Iterable<unknown> {
  readonly #items: unknown[] = [];
  readonly #changed: (removedAt?: number) => void;

  constructor(changed: (removedAt?: number) => void) {
    this.#changed = changed;
  }

  get Count(): number {
    return this.#items.length;
  }

  get(index: number): unknown {
    if (index < 0 || index >= this.#items.length) throw new RangeError(`index ${index} is out of range`);
    return this.#items[index];
  }

  set(index: number, item: unknown): void {
    this.get(index);
    this.#items[index] = item;
    this.#changed();
  }

  Add(item: unknown): number {
    this.#items.push(item);
    this.#changed();
    return this.#items.length - 1;
  }

  AddRange(items: Iterable<unknown>): void {
    for (const item of items) this.#items.push(item);
    this.#changed();
  }

  Insert(index: number, item: unknown): void {
    this.#items.splice(index, 0, item);
    this.#changed();
  }

  Remove(item: unknown): void {
    const i = this.#items.indexOf(item);
    if (i >= 0) this.RemoveAt(i);
  }

  RemoveAt(index: number): void {
    this.get(index);
    this.#items.splice(index, 1);
    this.#changed(index);
  }

  Clear(): void {
    this.#items.length = 0;
    this.#changed(0);
  }

  Contains(item: unknown): boolean {
    return this.#items.includes(item);
  }

  IndexOf(item: unknown): number {
    return this.#items.indexOf(item);
  }

  [Symbol.iterator](): Iterator<unknown> {
    return this.#items[Symbol.iterator]();
  }
}

const itemText = (item: unknown): string => (item === null || item === undefined ? '' : String(item));

export class ListBox extends Control {
  readonly SelectedIndexChanged = new Event();
  readonly Items = new ObjectCollection((removedAt) => this.#itemsChanged(removedAt));
  readonly #list = document.createElement('div');
  #selectedIndex = -1;
  ItemHeight = 13;
  IntegralHeight = true;

  constructor() {
    super('jf-listbox', 120, 95);
    this.#list.className = 'jf-listbox-items';
    this.#list.setAttribute('role', 'listbox');
    this.element.append(this.#list);
    this.#list.addEventListener('mousedown', (e) => {
      const row = (e.target as Element).closest<HTMLElement>('.jf-list-item');
      if (!row || !this.Enabled) return;
      this.SelectedIndex = Number(row.dataset['index']);
    });
    this.#list.addEventListener('keydown', (e) => this.#key(e));
    this.renderTabStop();
  }

  protected override get focusElement(): HTMLElement {
    return this.#list;
  }

  get SelectedIndex(): number {
    return this.#selectedIndex;
  }
  set SelectedIndex(index: number) {
    if (index < -1 || index >= this.Items.Count) throw new RangeError(`no item ${index}`);
    if (index === this.#selectedIndex) return;
    this.#selectedIndex = index;
    this.#render();
    this.SelectedIndexChanged.invoke(this, EventArgs.Empty);
  }

  get SelectedItem(): unknown {
    return this.#selectedIndex >= 0 ? this.Items.get(this.#selectedIndex) : null;
  }

  override get Text(): string {
    return itemText(this.SelectedItem);
  }
  override set Text(_value: string | null) {}

  #itemsChanged(removedAt?: number): void {
    if (removedAt !== undefined && this.#selectedIndex >= removedAt) {
      this.#selectedIndex = -1;
      this.#render();
      this.SelectedIndexChanged.invoke(this, EventArgs.Empty);
      return;
    }
    this.#render();
  }

  #render(): void {
    const rows = [...this.Items].map((item, i) => {
      const row = document.createElement('div');
      row.className = 'jf-list-item';
      row.dataset['index'] = String(i);
      row.setAttribute('role', 'option');
      row.textContent = itemText(item);
      if (i === this.#selectedIndex) row.classList.add('jf-selected');
      return row;
    });
    this.#list.replaceChildren(...rows);
    rows[this.#selectedIndex]?.scrollIntoView({ block: 'nearest' });
  }

  #key(e: KeyboardEvent): void {
    const n = this.Items.Count;
    if (!n || !this.Enabled) return;
    let i = this.#selectedIndex;
    if (e.keyCode === Keys.Up) i = Math.max(0, i - 1);
    else if (e.keyCode === Keys.Down) i = Math.min(n - 1, i + 1);
    else if (e.keyCode === Keys.Home) i = 0;
    else if (e.keyCode === Keys.End) i = n - 1;
    else return;
    e.preventDefault();
    this.SelectedIndex = i;
  }
}

export class ComboBox extends Control {
  readonly SelectedIndexChanged = new Event();
  readonly DropDown = new Event();
  readonly Items = new ObjectCollection((removedAt) => this.#itemsChanged(removedAt));
  readonly #edit = document.createElement('input');
  readonly #button = document.createElement('div');
  #style: ComboBoxStyle = ComboBoxStyle.DropDown;
  #selectedIndex = -1;
  #popup: Popup | null = null;
  ItemHeight = 13;
  MaxDropDownItems = 8;

  constructor() {
    super('jf-combobox', 121, 21);
    this.#edit.type = 'text';
    this.#edit.className = 'jf-combo-edit';
    this.#edit.spellcheck = false;
    this.#edit.autocomplete = 'off';
    this.#button.className = 'jf-combo-button';
    this.element.append(this.#edit, this.#button);
    this.#edit.addEventListener('input', () => this.textEdited(this.#edit.value));
    this.#edit.addEventListener('keydown', (e) => this.#key(e));
    this.#button.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (!this.Enabled) return;
      this.#edit.focus();
      this.DroppedDown = !this.DroppedDown;
    });
    this.#edit.addEventListener('mousedown', (e) => {
      if (this.#style === ComboBoxStyle.DropDownList && this.Enabled && e.button === 0) {
        e.preventDefault();
        this.#edit.focus();
        this.DroppedDown = !this.DroppedDown;
      }
    });
    this.renderTabStop();
  }

  protected override get focusElement(): HTMLElement {
    return this.#edit;
  }

  protected override renderEnabled(enabled: boolean): void {
    this.#edit.disabled = !enabled;
    if (!enabled) this.DroppedDown = false;
  }

  protected override renderText(text: string): void {
    this.#edit.value = text;
  }

  get DropDownStyle(): ComboBoxStyle {
    return this.#style;
  }
  set DropDownStyle(style: ComboBoxStyle) {
    this.#style = style;
    this.#edit.readOnly = style === ComboBoxStyle.DropDownList;
    this.element.classList.toggle('jf-dropdownlist', style === ComboBoxStyle.DropDownList);
  }

  get SelectedIndex(): number {
    return this.#selectedIndex;
  }
  set SelectedIndex(index: number) {
    if (index < -1 || index >= this.Items.Count) throw new RangeError(`no item ${index}`);
    if (index === this.#selectedIndex) return;
    this.#selectedIndex = index;
    // The edit's text, not the Text property: that one selects the first item with this text, and two items
    // can have the same text (the I/O port list has one '0x0000' per adapter).
    super.Text = index >= 0 ? itemText(this.Items.get(index)) : '';
    this.SelectedIndexChanged.invoke(this, EventArgs.Empty);
  }

  get SelectedItem(): unknown {
    return this.#selectedIndex >= 0 ? this.Items.get(this.#selectedIndex) : null;
  }
  set SelectedItem(item: unknown) {
    this.SelectedIndex = this.Items.IndexOf(item);
  }

  override get Text(): string {
    return super.Text;
  }
  override set Text(value: string | null) {
    super.Text = value;
    const i = [...this.Items].findIndex((item) => itemText(item) === (value ?? ''));
    if (i >= 0 && i !== this.#selectedIndex) this.SelectedIndex = i;
  }

  FindStringExact(text: string): number {
    return [...this.Items].findIndex((item) => itemText(item) === text);
  }

  // As WinForms' ObjectCollection.ClearInternal and RemoveAt (CB_RESETCONTENT, CB_DELETESTRING): the
  // selection follows its item or goes, without SelectedIndexChanged. A DropDown box keeps its text
  // (NativeClear puts it back); a DropDownList shows nothing once nothing is selected.
  #itemsChanged(removedAt?: number): void {
    if (removedAt !== undefined && this.#selectedIndex >= 0) {
      if (this.Items.Count === 0 || removedAt === this.#selectedIndex) this.#selectedIndex = -1;
      else if (removedAt < this.#selectedIndex) this.#selectedIndex--;
      if (this.#selectedIndex < 0 && this.#style === ComboBoxStyle.DropDownList) this.Text = '';
    }
    if (this.#popup) this.#renderList(this.#popup.element);
  }

  get DroppedDown(): boolean {
    return this.#popup !== null && !this.#popup.closed;
  }
  set DroppedDown(value: boolean) {
    if (value === this.DroppedDown) return;
    if (!value) {
      this.#popup?.close();
      return;
    }
    this.DropDown.invoke(this, EventArgs.Empty);
    const list = document.createElement('div');
    list.className = 'jf-combo-list';
    list.style.width = `${this.Width}px`;
    list.style.font = getComputedStyle(this.element).font;
    const rows = Math.max(1, Math.min(this.Items.Count, this.MaxDropDownItems));
    list.style.height = `${rows * this.ItemHeight + 2}px`;
    this.#renderList(list);
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('mouseover', (e) => {
      const row = (e.target as Element).closest<HTMLElement>('.jf-list-item');
      if (!row) return;
      for (const r of list.querySelectorAll('.jf-selected')) r.classList.remove('jf-selected');
      row.classList.add('jf-selected');
    });
    list.addEventListener('click', (e) => {
      const row = (e.target as Element).closest<HTMLElement>('.jf-list-item');
      if (!row) return;
      this.#popup?.close();
      this.SelectedIndex = Number(row.dataset['index']);
    });
    const r = this.element.getBoundingClientRect();
    this.#popup = showPopup(
      list,
      r.left,
      r.bottom,
      {
        keepOpenFor: [this.element],
        onClose: () => (this.#popup = null),
      },
      r.height,
    );
    list.querySelector('.jf-selected')?.scrollIntoView({ block: 'nearest' });
  }

  #renderList(list: HTMLElement): void {
    list.replaceChildren(
      ...[...this.Items].map((item, i) => {
        const row = document.createElement('div');
        row.className = 'jf-list-item';
        row.dataset['index'] = String(i);
        row.style.height = `${this.ItemHeight}px`;
        row.textContent = itemText(item);
        if (i === this.#selectedIndex) row.classList.add('jf-selected');
        return row;
      }),
    );
  }

  #key(e: KeyboardEvent): void {
    if (!this.Enabled) return;
    const n = this.Items.Count;
    if ((e.altKey && (e.keyCode === Keys.Down || e.keyCode === Keys.Up)) || e.keyCode === Keys.F4) {
      e.preventDefault();
      this.DroppedDown = !this.DroppedDown;
      return;
    }
    if (this.DroppedDown && (e.keyCode === Keys.Enter || e.keyCode === Keys.Escape)) {
      e.preventDefault();
      const hot = this.#popup?.element.querySelector<HTMLElement>('.jf-selected');
      this.DroppedDown = false;
      if (e.keyCode === Keys.Enter && hot) this.SelectedIndex = Number(hot.dataset['index']);
      return;
    }
    if (!n) return;
    let i = this.#selectedIndex;
    if (e.keyCode === Keys.Up) i = Math.max(0, i - 1);
    else if (e.keyCode === Keys.Down) i = Math.min(n - 1, i + 1);
    else return;
    e.preventDefault();
    this.SelectedIndex = i;
    if (this.#popup) this.#renderList(this.#popup.element);
  }

  override get hasNativeContextMenu(): boolean {
    return this.ContextMenu === null && this.#style !== ComboBoxStyle.DropDownList;
  }
}
