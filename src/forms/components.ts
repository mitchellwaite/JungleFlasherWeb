// Components that aren't controls: ToolTip.

import { controlFromElement, type Control } from './control';
import { showPopup, type Popup } from './popup';

const tips = new Map<Control, { tip: ToolTip; text: string }>();
let hovered: Control | null = null;
let showTimer = 0;
let hideTimer = 0;
let shown: Popup | null = null;
let listening = false;

function hideTip(): void {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  shown?.close();
  shown = null;
}

/** One listener for all tool tips: the control under the pointer is the one whose tip shows. */
function listen(): void {
  if (listening) return;
  listening = true;
  document.addEventListener('pointerover', (e) => {
    const control = controlFromElement(e.target);
    if (control === hovered) return;
    hovered = control;
    hideTip();
    const entry = control ? tips.get(control) : undefined;
    if (!entry || !entry.tip.Active || !entry.text) return;
    const { clientX, clientY } = e;
    showTimer = window.setTimeout(() => {
      const element = document.createElement('div');
      element.className = 'jf-tooltip';
      element.textContent = entry.text;
      // Below the pointer, as Windows puts it (the arrow cursor is about 20 px tall).
      shown = showPopup(element, clientX, clientY + 20, { group: 'tooltip' });
      hideTimer = window.setTimeout(hideTip, entry.tip.AutoPopDelay);
    }, entry.tip.InitialDelay);
  });
  document.addEventListener('pointerdown', () => {
    hideTip();
  });
  document.addEventListener('keydown', () => hideTip());
}

export class ToolTip {
  Active = true;
  InitialDelay = 500;
  AutoPopDelay = 5000;
  ReshowDelay = 100;
  ShowAlways = false;

  SetToolTip(control: Control, text: string | null): void {
    listen();
    if (text) tips.set(control, { tip: this, text });
    else tips.delete(control);
  }

  GetToolTip(control: Control): string {
    const entry = tips.get(control);
    return entry?.tip === this ? entry.text : '';
  }

  RemoveAll(): void {
    for (const [control, entry] of tips) if (entry.tip === this) tips.delete(control);
  }
}

/** System.ComponentModel.Container: the designer's list of components; nothing to do here. */
export class Container {}
