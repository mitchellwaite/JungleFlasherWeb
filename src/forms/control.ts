// Control: what every WinForms control here shares. A control is a positioned element in its parent's
// client area (Location and Size as WinForms has them, the size including the border), with the
// properties JungleFlasher reads and writes and the events it handles.
//
// As in WinForms:
// - Enabled and Visible read false when a parent is disabled or hidden; a parent's change raises
//   EnabledChanged on children that are enabled themselves.
// - Font, BackColor and ForeColor are ambient: unset, they are the parent's.
// - Controls.Add order is z-order (the first added is on top). The DOM order is the tab order (TabIndex
//   within each container), so the browser's Tab key moves as WinForms' does.
// - Setting a property raises its Changed event when the value changes, whoever sets it.
// The Form a control is on dispatches its DOM events (form.ts); a control turns them into its events.

import type { ContextMenu } from './menus';
import {
  type Cursor,
  DragEventArgs,
  Event,
  EventArgs,
  Font,
  KeyEventArgs,
  KeyPressEventArgs,
  MouseEventArgs,
  Point,
  type RightToLeft,
  Size,
  SystemColors,
} from './core';

/** WinForms' default font: Microsoft Sans Serif 8.25 pt. */
export const DEFAULT_FONT = new Font('Microsoft Sans Serif', 8.25);

const controls = new WeakMap<Element, Control>();

/** The control an element belongs to: the nearest control element at or above it. */
export function controlFromElement(element: EventTarget | null): Control | null {
  for (let e = element instanceof Element ? element : null; e; e = e.parentElement) {
    const control = controls.get(e);
    if (control) return control;
  }
  return null;
}

/** A control's children, in z-order: index 0 is on top. */
export class ControlCollection implements Iterable<Control> {
  readonly #owner: Control;
  readonly #items: Control[] = [];

  constructor(owner: Control) {
    this.#owner = owner;
  }

  get Count(): number {
    return this.#items.length;
  }

  get(index: number): Control {
    const c = this.#items[index];
    if (!c) throw new RangeError(`index ${index} is out of range`);
    return c;
  }

  Add(control: Control): void {
    if (control.Parent) control.Parent.Controls.Remove(control);
    this.#items.push(control);
    control._setParent(this.#owner);
    this.#owner._arrangeChildren();
    this.#owner._childAdded(control);
  }

  AddRange(controls: readonly Control[]): void {
    for (const c of controls) this.Add(c);
  }

  Remove(control: Control): void {
    const i = this.#items.indexOf(control);
    if (i < 0) return;
    this.#items.splice(i, 1);
    control.element.remove();
    control._setParent(null);
    this.#owner._arrangeChildren();
    this.#owner._childRemoved(control, i);
  }

  RemoveAt(index: number): void {
    this.Remove(this.get(index));
  }

  Clear(): void {
    for (const c of [...this.#items]) this.Remove(c);
  }

  Contains(control: Control): boolean {
    return this.#items.includes(control);
  }

  IndexOf(control: Control): number {
    return this.#items.indexOf(control);
  }

  /** Moves a child in the z-order (0 is the top). */
  SetChildIndex(control: Control, index: number): void {
    const i = this.#items.indexOf(control);
    if (i < 0) return;
    this.#items.splice(i, 1);
    this.#items.splice(Math.max(0, Math.min(index, this.#items.length)), 0, control);
    this.#owner._arrangeChildren();
  }

  [Symbol.iterator](): Iterator<Control> {
    return this.#items[Symbol.iterator]();
  }
}

export class Control {
  /** The positioned element: the control's bounds. */
  readonly element: HTMLElement;
  readonly Controls: ControlCollection = new ControlCollection(this);
  Name = '';
  Tag: unknown = null;

  readonly Click = new Event();
  readonly DoubleClick = new Event();
  readonly MouseDown = new Event<MouseEventArgs>();
  readonly MouseUp = new Event<MouseEventArgs>();
  readonly KeyDown = new Event<KeyEventArgs>();
  readonly KeyPress = new Event<KeyPressEventArgs>();
  readonly KeyUp = new Event<KeyEventArgs>();
  readonly TextChanged = new Event();
  readonly Enter = new Event();
  readonly Leave = new Event();
  readonly EnabledChanged = new Event();
  readonly VisibleChanged = new Event();
  readonly DragEnter = new Event<DragEventArgs>();
  readonly DragOver = new Event<DragEventArgs>();
  readonly DragLeave = new Event();
  readonly DragDrop = new Event<DragEventArgs>();
  /** Raised when TabIndex changes (Form1 hooks mainTabControl's to a selection handler). */
  readonly TabIndexChanged = new Event();

  #parent: Control | null = null;
  #text = '';
  #enabled = true;
  #visible = true;
  #left = 0;
  #top = 0;
  #width: number;
  #height: number;
  #font: Font | null = null;
  #backColor: string | null = null;
  #foreColor: string | null = null;
  #tabIndex = 0;
  #tabStop = true;
  #contextMenu: ContextMenu | null = null;
  #cursor: Cursor | null = null;
  #allowDrop = false;
  #rightToLeft: RightToLeft = 'Inherit';

  constructor(className: string, width: number, height: number, tag: keyof HTMLElementTagNameMap = 'div') {
    this.element = document.createElement(tag);
    this.element.className = `jf-control ${className}`;
    controls.set(this.element, this);
    this.#width = width;
    this.#height = height;
    this.#applyBounds(false);
  }

  // -------------------------------------------------------------------------------------------------
  // Structure

  get Parent(): Control | null {
    return this.#parent;
  }

  /** The form the control is on. */
  FindForm(): Control | null {
    if (this.#parent) return this.#parent.FindForm();
    return this.isForm ? this : null;
  }

  /** True for Form; the top of a control tree. */
  get isForm(): boolean {
    return false;
  }

  /** Where children's elements go: their coordinates are relative to it. */
  protected get clientElement(): HTMLElement {
    return this.element;
  }

  /** The element that takes focus, if the control can. */
  protected get focusElement(): HTMLElement | null {
    return null;
  }

  /** @internal ControlCollection keeps the parent link. */
  _setParent(parent: Control | null): void {
    const was = this.Enabled;
    this.#parent = parent;
    this.updateRightToLeft();
    if (was !== this.Enabled) this._effectiveEnabledChanged();
  }

  /** @internal Puts children's elements in tab order and sets their z-order. */
  _arrangeChildren(): void {
    const items = [...this.Controls];
    const order = items.map((c, z) => ({ c, z })).sort((a, b) => a.c.#tabIndex - b.c.#tabIndex || a.z - b.z);
    const host = this.clientElement;
    for (const { c } of order) host.append(c.element);
    items.forEach((c, z) => (c.element.style.zIndex = String(items.length - z)));
  }

  /** @internal Hooks for containers (TabControl selects its first page). */
  _childAdded(_child: Control): void {}
  _childRemoved(_child: Control, _index: number): void {}

  BringToFront(): void {
    this.#parent?.Controls.SetChildIndex(this, 0);
  }

  SendToBack(): void {
    this.#parent?.Controls.SetChildIndex(this, Number.MAX_SAFE_INTEGER);
  }

  // -------------------------------------------------------------------------------------------------
  // Text

  get Text(): string {
    return this.#text;
  }

  set Text(value: string | null) {
    const text = value ?? '';
    if (text === this.#text) return;
    this.#text = text;
    this.renderText(text);
    this.OnTextChanged(EventArgs.Empty);
  }

  /** Shows the text; each control draws its own. */
  protected renderText(_text: string): void {}

  /** For controls whose text is edited in place: takes the user's edit without redrawing it. */
  protected textEdited(text: string): void {
    if (text === this.#text) return;
    this.#text = text;
    this.OnTextChanged(EventArgs.Empty);
  }

  protected OnTextChanged(e: EventArgs): void {
    this.TextChanged.invoke(this, e);
  }

  // -------------------------------------------------------------------------------------------------
  // Enabled and Visible

  get Enabled(): boolean {
    return this.#enabled && (this.#parent?.Enabled ?? true);
  }

  set Enabled(value: boolean) {
    if (value === this.#enabled) return;
    const was = this.Enabled;
    this.#enabled = value;
    if (was !== this.Enabled) this._effectiveEnabledChanged();
  }

  /** @internal The effective Enabled changed: redraw, tell the children that follow it, raise the event. */
  _effectiveEnabledChanged(): void {
    const enabled = this.Enabled;
    this.element.classList.toggle('jf-disabled', !enabled);
    this.renderEnabled(enabled);
    this.OnEnabledChanged(EventArgs.Empty);
    for (const child of this.Controls) if (child.#enabled) child._effectiveEnabledChanged();
  }

  protected renderEnabled(_enabled: boolean): void {}

  protected OnEnabledChanged(e: EventArgs): void {
    this.EnabledChanged.invoke(this, e);
  }

  get Visible(): boolean {
    return this.#visible && (this.#parent ? this.#parent.Visible : this.isShown);
  }

  set Visible(value: boolean) {
    if (value === this.#visible) return;
    this.#visible = value;
    this.element.hidden = !value;
    this.OnVisibleChanged(EventArgs.Empty);
  }

  /** For a control without a parent: whether it is on screen (a shown form). */
  protected get isShown(): boolean {
    return false;
  }

  protected OnVisibleChanged(e: EventArgs): void {
    this.VisibleChanged.invoke(this, e);
  }

  Show(): void {
    this.Visible = true;
  }

  Hide(): void {
    this.Visible = false;
  }

  // -------------------------------------------------------------------------------------------------
  // Bounds

  get Location(): Point {
    return new Point(this.#left, this.#top);
  }
  set Location(p: Point) {
    this.#left = p.X;
    this.#top = p.Y;
    this.#applyBounds();
  }

  get Size(): Size {
    return new Size(this.#width, this.#height);
  }
  set Size(s: Size) {
    this.#width = s.Width;
    this.#height = s.Height;
    this.#applyBounds();
  }

  get Left(): number {
    return this.#left;
  }
  set Left(v: number) {
    this.#left = v;
    this.#applyBounds();
  }
  get Top(): number {
    return this.#top;
  }
  set Top(v: number) {
    this.#top = v;
    this.#applyBounds();
  }
  get Width(): number {
    return this.#width;
  }
  set Width(v: number) {
    this.#width = v;
    this.#applyBounds();
  }
  get Height(): number {
    return this.#height;
  }
  set Height(v: number) {
    this.#height = v;
    this.#applyBounds();
  }
  get Right(): number {
    return this.#left + this.#width;
  }
  get Bottom(): number {
    return this.#top + this.#height;
  }

  #applyBounds(notify = true): void {
    const s = this.element.style;
    s.left = `${this.#left}px`;
    s.top = `${this.#top}px`;
    s.width = `${this.#width}px`;
    s.height = `${this.#height}px`;
    // Not from the constructor: a subclass's fields don't exist yet.
    if (notify) this.boundsChanged();
  }

  protected boundsChanged(): void {}

  // -------------------------------------------------------------------------------------------------
  // Appearance

  get Font(): Font {
    return this.#font ?? this.#parent?.Font ?? DEFAULT_FONT;
  }
  set Font(font: Font | null) {
    this.#font = font;
    this.element.style.font = font ? font.css : '';
  }

  /** The colour a control has when its BackColor isn't set and its parent's doesn't apply. */
  protected get defaultBackColor(): string | null {
    return null;
  }

  get BackColor(): string {
    return this.#backColor ?? this.defaultBackColor ?? this.#parent?.BackColor ?? SystemColors.Control;
  }
  set BackColor(color: string | null) {
    this.#backColor = color;
    this.renderBackColor(color);
  }

  /** Whether BackColor was set on this control (TextBox keeps a read-only box white only then). */
  protected get hasBackColor(): boolean {
    return this.#backColor !== null;
  }

  protected renderBackColor(color: string | null): void {
    // A transparent control paints its parent's background, which --jf-back already is.
    const back = color === 'transparent' ? null : color;
    if (back) this.element.style.setProperty('--jf-back', back);
    else this.element.style.removeProperty('--jf-back');
  }

  get ForeColor(): string {
    return this.#foreColor ?? this.#parent?.ForeColor ?? SystemColors.ControlText;
  }
  set ForeColor(color: string | null) {
    this.#foreColor = color;
    this.element.style.color = color ?? '';
  }

  get Cursor(): Cursor {
    return this.#cursor ?? this.#parent?.Cursor ?? 'default';
  }
  set Cursor(cursor: Cursor | null) {
    this.#cursor = cursor;
    this.element.style.cursor = cursor && cursor !== 'default' ? cursor : '';
    this.element.classList.toggle('jf-cursor-wait', cursor === 'wait');
    this.element.classList.toggle('jf-cursor-progress', cursor === 'progress');
  }

  get RightToLeft(): RightToLeft {
    if (this.#rightToLeft !== 'Inherit') return this.#rightToLeft;
    return this.#parent?.RightToLeft ?? 'No';
  }
  set RightToLeft(value: RightToLeft) {
    this.#rightToLeft = value;
    this.updateRightToLeft();
  }

  /** Redraws for RightToLeft, here and in the children that inherit it. */
  protected updateRightToLeft(): void {
    this.element.dir = this.RightToLeft === 'Yes' ? 'rtl' : '';
    for (const child of this.Controls) if (child.#rightToLeft === 'Inherit') child.updateRightToLeft();
  }

  get ContextMenu(): ContextMenu | null {
    return this.#contextMenu;
  }
  set ContextMenu(menu: ContextMenu | null) {
    this.#contextMenu = menu;
  }

  get AllowDrop(): boolean {
    return this.#allowDrop;
  }
  set AllowDrop(value: boolean) {
    this.#allowDrop = value;
  }

  // -------------------------------------------------------------------------------------------------
  // Focus and tab order

  get TabIndex(): number {
    return this.#tabIndex;
  }
  set TabIndex(value: number) {
    if (value === this.#tabIndex) return;
    this.#tabIndex = value;
    this.#parent?._arrangeChildren();
    this.TabIndexChanged.invoke(this, EventArgs.Empty);
  }

  get TabStop(): boolean {
    return this.#tabStop;
  }
  set TabStop(value: boolean) {
    this.#tabStop = value;
    this.renderTabStop();
  }

  protected renderTabStop(): void {
    const f = this.focusElement;
    if (f) f.tabIndex = this.#tabStop ? 0 : -1;
  }

  get CanFocus(): boolean {
    return this.focusElement !== null && this.Enabled && this.Visible;
  }

  get Focused(): boolean {
    const f = this.focusElement;
    return f !== null && document.activeElement === f;
  }

  Focus(): boolean {
    if (!this.CanFocus) return false;
    // XP hides focus rectangles until the keyboard is used: focus from code draws none.
    this.focusElement?.focus({ focusVisible: false } as FocusOptions);
    return this.Focused;
  }

  Select(): void {
    this.Focus();
  }

  // -------------------------------------------------------------------------------------------------
  // Events from the DOM (called by the form's dispatcher)

  /** @internal */
  _domClick(): void {
    if (this.Enabled) this.OnClick(EventArgs.Empty);
  }

  /** @internal */
  _domDoubleClick(): void {
    if (this.Enabled) this.OnDoubleClick(EventArgs.Empty);
  }

  /** @internal */
  _domMouse(kind: 'down' | 'up', e: MouseEvent): void {
    if (!this.Enabled) return;
    const r = this.element.getBoundingClientRect();
    const button = e.button === 0 ? 'Left' : e.button === 2 ? 'Right' : e.button === 1 ? 'Middle' : 'None';
    const args = new MouseEventArgs(
      button,
      e.detail,
      Math.round(e.clientX - r.left),
      Math.round(e.clientY - r.top),
    );
    (kind === 'down' ? this.MouseDown : this.MouseUp).invoke(this, args);
  }

  protected OnClick(e: EventArgs): void {
    // A click's handlers run to their end before a modal form closes, as in .NET, where a handler doesn't yield
    // and the modal loop looks at DialogResult only after it returns: the form waits for the async ones.
    const running = this.Click.invokeTracked(this, e);
    (this.FindForm() as { _holdOpenFor?(running: Promise<void>): void } | null)?._holdOpenFor?.(running);
  }

  protected OnDoubleClick(e: EventArgs): void {
    this.DoubleClick.invoke(this, e);
  }

  /** Whether right-clicking here shows the browser's edit menu (a text box's own menu), not a parent's. */
  get hasNativeContextMenu(): boolean {
    return false;
  }

  /** Whether the control's own element handles this key (a multiline text box takes Enter). */
  isInputKey(_keyCode: number): boolean {
    return false;
  }
}
