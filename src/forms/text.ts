// Label, LinkLabel and TextBox.

import { displayText, setAlignment, stripMnemonic } from './buttons';
import { Control } from './control';
import {
  ContentAlignment,
  Event,
  Keys,
  LinkLabelLinkClickedEventArgs,
  ScrollBars,
  SystemColors,
} from './core';

export class Label extends Control {
  protected readonly textElement = document.createElement('span');
  #textAlign: ContentAlignment = ContentAlignment.TopLeft;
  UseMnemonic = true;

  constructor(className = 'jf-label') {
    super(className, 100, 23);
    this.textElement.className = 'jf-text';
    this.element.append(this.textElement);
    setAlignment(this.element, this.#textAlign);
  }

  get TextAlign(): ContentAlignment {
    return this.#textAlign;
  }
  set TextAlign(align: ContentAlignment) {
    this.#textAlign = align;
    setAlignment(this.element, align);
  }

  protected override renderText(text: string): void {
    this.textElement.textContent = this.UseMnemonic ? stripMnemonic(text) : displayText(text);
  }
}

/** A label whose whole text is one link, as JungleFlasher's are. */
export class LinkLabel extends Label {
  readonly LinkClicked = new Event<LinkLabelLinkClickedEventArgs>();
  #visited = false;

  constructor() {
    super('jf-label jf-linklabel');
    this.textElement.classList.add('jf-link');
    this.textElement.tabIndex = 0;
    this.textElement.setAttribute('role', 'link');
    this.textElement.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && this.Enabled) {
        e.preventDefault();
        this.OnLinkClicked(new LinkLabelLinkClickedEventArgs('Left'));
      }
    });
  }

  protected override get focusElement(): HTMLElement {
    return this.textElement;
  }

  get LinkVisited(): boolean {
    return this.#visited;
  }
  set LinkVisited(value: boolean) {
    this.#visited = value;
    this.textElement.classList.toggle('jf-visited', value);
  }

  protected override renderEnabled(enabled: boolean): void {
    this.textElement.tabIndex = enabled && this.TabStop ? 0 : -1;
  }

  /** @internal A click on the link text (not the label's empty space) is a link click. */
  _domLinkClick(e: MouseEvent): void {
    if (this.Enabled && e.target === this.textElement)
      this.OnLinkClicked(new LinkLabelLinkClickedEventArgs('Left'));
  }

  protected OnLinkClicked(e: LinkLabelLinkClickedEventArgs): void {
    this.LinkClicked.invoke(this, e);
  }
}

export class TextBox extends Control {
  #input: HTMLInputElement | HTMLTextAreaElement;
  #multiline = false;
  #readOnly = false;
  #scrollBars: ScrollBars = ScrollBars.None;
  #wordWrap = true;
  #maxLength = 32767;
  #modified = false;
  #acceptsTab = false;

  constructor() {
    super('jf-textbox', 100, 20);
    this.#input = this.#createInput();
    this.element.append(this.#input);
    this.renderTabStop();
  }

  #createInput(): HTMLInputElement | HTMLTextAreaElement {
    const input = this.#multiline ? document.createElement('textarea') : document.createElement('input');
    if (input instanceof HTMLInputElement) input.type = 'text';
    input.className = 'jf-textbox-input';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.addEventListener('input', () => {
      this.#modified = true;
      this.textEdited(this.#valueText());
    });
    // AcceptsTab: Tab types a tab, as in Notepad, rather than moving the focus.
    input.addEventListener('keydown', (event) => {
      const e = event as KeyboardEvent;
      if (e.keyCode !== Keys.Tab || !this.#acceptsTab || !this.#multiline || e.ctrlKey || e.altKey) return;
      if (this.#readOnly) return;
      e.preventDefault();
      this.#insert('\t');
    });
    return input;
  }

  /** The text as WinForms has it: a multiline box's lines end in "\r\n" (a textarea keeps "\n"). */
  #valueText(): string {
    return this.#multiline ? this.#input.value.replace(/\n/g, '\r\n') : this.#input.value;
  }

  protected override get focusElement(): HTMLElement {
    return this.#input;
  }

  protected override get defaultBackColor(): string {
    // A read-only or disabled text box is grey unless its BackColor was set.
    return this.#readOnly || !this.Enabled ? SystemColors.Control : SystemColors.Window;
  }

  protected override renderBackColor(color: string | null): void {
    this.#input.style.backgroundColor = color ?? '';
  }

  protected override renderText(text: string): void {
    this.#input.value = this.#forInput(text);
    // As WM_SETTEXT clears an edit control's modify flag.
    this.#modified = false;
  }

  /** A textarea holds "\n" line breaks (browsers normalize to them; this doesn't rely on it). */
  #forInput(text: string): string {
    return this.#multiline ? text.replace(/\r\n?/g, '\n') : text;
  }

  protected override renderEnabled(enabled: boolean): void {
    this.#input.disabled = !enabled;
    this.#updateGrey();
  }

  #updateGrey(): void {
    this.element.classList.toggle('jf-grey', (this.#readOnly || !this.Enabled) && !this.hasBackColor);
  }

  get Multiline(): boolean {
    return this.#multiline;
  }
  set Multiline(value: boolean) {
    if (value === this.#multiline) return;
    this.#multiline = value;
    const old = this.#input;
    this.#input = this.#createInput();
    this.#input.value = this.#forInput(this.Text);
    this.#input.readOnly = this.#readOnly;
    this.#input.disabled = !this.Enabled;
    if (this.#maxLength !== 32767) this.#input.maxLength = this.#maxLength;
    this.#input.style.backgroundColor = old.style.backgroundColor;
    old.replaceWith(this.#input);
    this.element.classList.toggle('jf-multiline', value);
    this.#applyScrollBars();
    this.renderTabStop();
  }

  get ReadOnly(): boolean {
    return this.#readOnly;
  }
  set ReadOnly(value: boolean) {
    this.#readOnly = value;
    this.#input.readOnly = value;
    this.#updateGrey();
  }

  override set BackColor(color: string | null) {
    super.BackColor = color;
    this.#updateGrey();
  }
  override get BackColor(): string {
    return super.BackColor;
  }

  get MaxLength(): number {
    return this.#maxLength;
  }
  set MaxLength(value: number) {
    this.#maxLength = value;
    this.#input.maxLength = value;
  }

  /** TextBoxBase.Modified: the user changed the text since it was last set (Text clears it). */
  get Modified(): boolean {
    return this.#modified;
  }
  set Modified(value: boolean) {
    this.#modified = value;
  }

  /** TextBoxBase.AcceptsTab: in a multiline box, Tab types a tab. */
  get AcceptsTab(): boolean {
    return this.#acceptsTab;
  }
  set AcceptsTab(value: boolean) {
    this.#acceptsTab = value;
  }

  get ScrollBars(): ScrollBars {
    return this.#scrollBars;
  }
  set ScrollBars(value: ScrollBars) {
    this.#scrollBars = value;
    this.#applyScrollBars();
  }

  get WordWrap(): boolean {
    return this.#wordWrap;
  }
  set WordWrap(value: boolean) {
    this.#wordWrap = value;
    this.#applyScrollBars();
  }

  #applyScrollBars(): void {
    const s = this.#input.style;
    const v = this.#scrollBars === ScrollBars.Vertical || this.#scrollBars === ScrollBars.Both;
    const h = this.#scrollBars === ScrollBars.Horizontal || this.#scrollBars === ScrollBars.Both;
    s.overflowY = v ? 'scroll' : 'hidden';
    s.overflowX = h && !this.#wordWrap ? 'scroll' : 'hidden';
    if (this.#input instanceof HTMLTextAreaElement) this.#input.wrap = this.#wordWrap && !h ? 'soft' : 'off';
  }

  get Lines(): string[] {
    return this.Text.split(/\r\n|\n/);
  }

  get TextLength(): number {
    return this.Text.length;
  }

  /** Appends text and scrolls to it, as TextBoxBase.AppendText. */
  AppendText(text: string): void {
    if (!text) return;
    const input = this.#input;
    input.setRangeText(this.#forInput(text), input.value.length, input.value.length, 'end');
    input.scrollTop = input.scrollHeight;
    this.textEdited(this.#valueText());
  }

  Clear(): void {
    this.Text = '';
  }

  get SelectionStart(): number {
    return this.#input.selectionStart ?? 0;
  }
  set SelectionStart(value: number) {
    this.#input.setSelectionRange(value, Math.max(value, this.#input.selectionEnd ?? value));
  }

  get SelectionLength(): number {
    return (this.#input.selectionEnd ?? 0) - (this.#input.selectionStart ?? 0);
  }
  set SelectionLength(value: number) {
    const start = this.#input.selectionStart ?? 0;
    this.#input.setSelectionRange(start, start + value);
  }

  get SelectedText(): string {
    return this.#input.value.substring(this.#input.selectionStart ?? 0, this.#input.selectionEnd ?? 0);
  }
  /** Replaces the selection, as typing would: it can be undone, and the box is Modified. */
  set SelectedText(text: string) {
    this.#insert(this.#forInput(text));
  }

  /** Types `text` over the selection: through the browser's editing, so Undo takes it back. */
  #insert(text: string): void {
    const input = this.#input;
    input.focus({ focusVisible: false } as FocusOptions);
    const typed =
      typeof document.execCommand === 'function' &&
      document.execCommand(text === '' ? 'delete' : 'insertText', false, text);
    if (typed) return;
    // A page without execCommand (the tests): set the text directly.
    input.setRangeText(text, input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end');
    this.#modified = true;
    this.textEdited(this.#valueText());
  }

  /** TextBoxBase.Undo: the browser's undo of the last edit. */
  Undo(): void {
    this.#input.focus({ focusVisible: false } as FocusOptions);
    document.execCommand('undo');
  }

  /** TextBoxBase.Cut: the selection to the clipboard, removed. */
  Cut(): void {
    this.#input.focus({ focusVisible: false } as FocusOptions);
    document.execCommand('cut');
  }

  /** TextBoxBase.Copy: the selection to the clipboard. */
  Copy(): void {
    this.#input.focus({ focusVisible: false } as FocusOptions);
    document.execCommand('copy');
  }

  /**
   * TextBoxBase.Paste: the clipboard's text over the selection. A page reads the clipboard only when the user lets
   * it (the browser asks), so this is async; nothing is pasted when the browser refuses.
   */
  async Paste(): Promise<void> {
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      return;
    }
    this.SelectedText = text;
  }

  /** Select(start, length) selects text; Select() focuses, as Control.Select. */
  override Select(start?: number, length?: number): void {
    if (start === undefined) {
      super.Select();
      return;
    }
    this.#input.setSelectionRange(start, start + (length ?? 0));
  }

  SelectAll(): void {
    this.#input.select();
  }

  ScrollToCaret(): void {
    const input = this.#input;
    if (input.selectionEnd === input.value.length) input.scrollTop = input.scrollHeight;
  }

  override get hasNativeContextMenu(): boolean {
    return this.ContextMenu === null;
  }

  override isInputKey(keyCode: number): boolean {
    return this.#multiline && keyCode === Keys.Enter;
  }
}
