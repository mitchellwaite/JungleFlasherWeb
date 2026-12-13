// Button, CheckBox and RadioButton. FlatStyle System draws them themed (Luna), as the OS drew them for
// the original; FlatStyle Standard draws them as .NET 1.1 drew them itself, in the classic look.

import { Control } from './control';
import { CheckState, ContentAlignment, DialogResult, Event, EventArgs, FlatStyle, Keys } from './core';

/** Text with mnemonics (`&File`) as it is shown: `&&` is an ampersand, a single `&` is dropped. */
export function stripMnemonic(text: string): string {
  return displayText(text).replace(/&(&?)/g, '$1');
}

/** Text as a control shows it: "\r\n" is one line break. */
export function displayText(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** Sets the CSS classes for a ContentAlignment: `jf-align-top`/`middle`/`bottom` and `-left`/`center`/`right`. */
export function setAlignment(element: HTMLElement, align: ContentAlignment): void {
  const [, v = 'Top', h = 'Left'] = /^(Top|Middle|Bottom)(Left|Center|Right)$/.exec(align) ?? [];
  for (const c of [...element.classList]) if (c.startsWith('jf-align-')) element.classList.remove(c);
  element.classList.add(`jf-align-${v.toLowerCase()}`, `jf-align-${h.toLowerCase()}`);
}

abstract class ButtonBase extends Control {
  #flatStyle: FlatStyle = FlatStyle.Standard;
  #textAlign: ContentAlignment;
  protected readonly textElement = document.createElement('span');

  constructor(
    className: string,
    width: number,
    height: number,
    textAlign: ContentAlignment,
    tag: 'div' | 'label',
  ) {
    super(`${className} jf-standard`, width, height, tag);
    this.#textAlign = textAlign;
    this.textElement.className = 'jf-text';
    setAlignment(this.element, textAlign);
  }

  get FlatStyle(): FlatStyle {
    return this.#flatStyle;
  }
  set FlatStyle(style: FlatStyle) {
    this.#flatStyle = style;
    this.element.classList.toggle('jf-system', style === FlatStyle.System);
    this.element.classList.toggle('jf-standard', style !== FlatStyle.System);
  }

  get TextAlign(): ContentAlignment {
    return this.#textAlign;
  }
  set TextAlign(align: ContentAlignment) {
    this.#textAlign = align;
    setAlignment(this.element, align);
  }

  protected override renderText(text: string): void {
    this.textElement.textContent = stripMnemonic(text);
  }
}

export class Button extends ButtonBase {
  readonly #face = document.createElement('button');
  /** What clicking it sets as its form's DialogResult (closing a modal form). */
  DialogResult: DialogResult = DialogResult.None;

  constructor() {
    super('jf-button', 75, 23, ContentAlignment.MiddleCenter, 'div');
    this.#face.type = 'button';
    this.#face.className = 'jf-button-face';
    this.#face.append(this.textElement);
    this.element.append(this.#face);
    this.renderTabStop();
  }

  protected override get focusElement(): HTMLElement {
    return this.#face;
  }

  protected override renderEnabled(enabled: boolean): void {
    this.#face.disabled = !enabled;
  }

  /** Marks it as the form's AcceptButton: drawn with the default button's border. */
  set isDefault(value: boolean) {
    this.element.classList.toggle('jf-default', value);
  }

  /** Clicks it from code, as Enter on a form does for its AcceptButton. */
  PerformClick(): void {
    if (this.Enabled && this.Visible) this.OnClick(EventArgs.Empty);
  }

  protected override OnClick(e: EventArgs): void {
    // As .NET's Button.OnClick: the form's DialogResult first (a modal form closes once the click's
    // handlers have run, async ones included: Control.OnClick), then the Click event.
    const form = this.FindForm() as { DialogResult: DialogResult } | null;
    if (form && this.DialogResult !== DialogResult.None) form.DialogResult = this.DialogResult;
    super.OnClick(e);
  }
}

/** CheckBox and RadioButton: a native input drawn by CSS, in a label so its text clicks it too. */
abstract class CheckControl extends ButtonBase {
  protected readonly input = document.createElement('input');
  readonly CheckedChanged = new Event();
  AutoCheck = true;

  constructor(className: string, type: 'checkbox' | 'radio') {
    super(className, 104, 24, ContentAlignment.MiddleLeft, 'label');
    this.input.type = type;
    this.input.className = 'jf-check-box';
    this.element.append(this.input, this.textElement);
    this.renderTabStop();
  }

  protected override get focusElement(): HTMLElement {
    return this.input;
  }

  protected override renderEnabled(enabled: boolean): void {
    this.input.disabled = !enabled;
  }

  /** Clicking the label clicks the input; only the input's click counts, once. */
  _domInputClick(e: MouseEvent): void {
    if (!this.Enabled) return;
    if (!this.AutoCheck) {
      e.preventDefault();
    } else {
      this.userToggled();
    }
    this.OnClick(EventArgs.Empty);
  }

  /** The input's state after a click or an arrow key: take it into the model. */
  protected abstract userToggled(): void;

  protected OnCheckedChanged(e: EventArgs): void {
    this.CheckedChanged.invoke(this, e);
  }

  override isInputKey(keyCode: number): boolean {
    return keyCode === Keys.Space;
  }
}

export class CheckBox extends CheckControl {
  #checkState: CheckState = CheckState.Unchecked;
  readonly CheckStateChanged = new Event();
  ThreeState = false;

  constructor() {
    super('jf-checkbox', 'checkbox');
  }

  get Checked(): boolean {
    return this.#checkState !== CheckState.Unchecked;
  }
  set Checked(value: boolean) {
    if (value !== this.Checked) this.CheckState = value ? CheckState.Checked : CheckState.Unchecked;
  }

  get CheckState(): CheckState {
    return this.#checkState;
  }
  set CheckState(state: CheckState) {
    if (state === this.#checkState) return;
    const wasChecked = this.Checked;
    this.#checkState = state;
    this.input.checked = state !== CheckState.Unchecked;
    this.input.indeterminate = state === CheckState.Indeterminate;
    if (wasChecked !== this.Checked) this.OnCheckedChanged(EventArgs.Empty);
    this.CheckStateChanged.invoke(this, EventArgs.Empty);
  }

  protected override userToggled(): void {
    // Unchecked -> Checked -> (Indeterminate if ThreeState) -> Unchecked, as .NET's CheckBox.OnClick.
    const next =
      this.#checkState === CheckState.Unchecked
        ? CheckState.Checked
        : this.#checkState === CheckState.Checked && this.ThreeState
          ? CheckState.Indeterminate
          : CheckState.Unchecked;
    this.CheckState = next;
  }
}

let radioGroups = 0;
const radioGroupNames = new WeakMap<Control, string>();

export class RadioButton extends CheckControl {
  #checked = false;

  constructor() {
    super('jf-radiobutton', 'radio');
  }

  /** Radio buttons are grouped by their container, so their inputs share a name per parent. */
  override _setParent(parent: Control | null): void {
    super._setParent(parent);
    if (!parent) {
      this.input.name = '';
      return;
    }
    let name = radioGroupNames.get(parent);
    if (!name) radioGroupNames.set(parent, (name = `jf-radio-${++radioGroups}`));
    this.input.name = name;
  }

  get Checked(): boolean {
    return this.#checked;
  }
  set Checked(value: boolean) {
    if (value === this.#checked) {
      this.input.checked = value;
      return;
    }
    // As .NET's RadioButton: unchecking the others in the container comes before this one's event.
    this.#checked = value;
    this.input.checked = value;
    if (value && this.AutoCheck && this.Parent) {
      for (const sibling of this.Parent.Controls) {
        if (sibling !== this && sibling instanceof RadioButton && sibling.AutoCheck) sibling.Checked = false;
      }
    }
    this.OnCheckedChanged(EventArgs.Empty);
  }

  protected override userToggled(): void {
    this.Checked = true;
  }

  /** @internal An arrow key moved the browser's radio selection. */
  _domChange(): void {
    if (this.input.checked && !this.#checked && this.AutoCheck) {
      this.Checked = true;
      this.OnClick(EventArgs.Empty);
    } else {
      this.input.checked = this.#checked;
    }
  }
}
