// MessageBox.Show, drawn as Windows XP's message box and centred on the window in front (the original
// centred its boxes on its own window with a CBT hook). Show returns a promise of the button clicked.

import { Button } from './buttons';
import { PictureBox } from './containers';
import {
  DialogResult,
  Font,
  FormBorderStyle,
  FormStartPosition,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
  Point,
  Size,
} from './core';
import { Form } from './form';
import { Label } from './text';

/** XP's message box font. */
const FONT = new Font('Tahoma', 8);
const MARGIN = 11;
const ICON = 32;
const BUTTON_WIDTH = 75;
const BUTTON_HEIGHT = 23;
const BUTTON_GAP = 6;
const MAX_TEXT_WIDTH = 520;

const svg = (body: string): string =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${body}</svg>`)}`;

/** The four icons, drawn for this app in the spirit of XP's. */
const ICONS = {
  error: svg(
    '<defs><radialGradient id="g" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#ff8a74"/><stop offset=".5" stop-color="#e4261c"/><stop offset="1" stop-color="#a50e04"/></radialGradient></defs>' +
      '<circle cx="16" cy="16" r="14.5" fill="url(#g)" stroke="#8a0d05"/>' +
      '<path d="M10.5 10.5l11 11M21.5 10.5l-11 11" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/>',
  ),
  warning: svg(
    '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff59a"/><stop offset="1" stop-color="#f3c20c"/></linearGradient></defs>' +
      '<path d="M16 2.5L30 28.5H2z" fill="url(#g)" stroke="#9a7300" stroke-linejoin="round"/>' +
      '<path d="M16 10v10" stroke="#000" stroke-width="3.4" stroke-linecap="round"/><circle cx="16" cy="24.4" r="1.9"/>',
  ),
  information: svg(
    '<defs><radialGradient id="g" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#d9e4f7"/></radialGradient></defs>' +
      '<path d="M16 2C8 2 2.5 7.4 2.5 14.2c0 5 3 8.9 7.3 10.8L8.5 30l6.3-3.7c.4 0 .8.1 1.2.1 8 0 13.5-5.4 13.5-12.2S24 2 16 2z" fill="url(#g)" stroke="#5578b9"/>' +
      '<circle cx="16" cy="7.8" r="2.1" fill="#1f57c3"/><path d="M13 11.5h4.4v9.5h2v2H12.6v-2h2v-7.5H13z" fill="#1f57c3"/>',
  ),
  question: svg(
    '<defs><radialGradient id="g" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#d9e4f7"/></radialGradient></defs>' +
      '<path d="M16 2C8 2 2.5 7.4 2.5 14.2c0 5 3 8.9 7.3 10.8L8.5 30l6.3-3.7c.4 0 .8.1 1.2.1 8 0 13.5-5.4 13.5-12.2S24 2 16 2z" fill="url(#g)" stroke="#5578b9"/>' +
      '<path d="M12 9.6c.6-2 2.2-3.1 4.3-3.1 2.5 0 4.2 1.5 4.2 3.6 0 2.9-3.3 3.1-3.3 5.9v.6h-2.6v-.9c0-3.3 3.1-3.6 3.1-5.5 0-.9-.6-1.5-1.5-1.5-.9 0-1.5.6-1.8 1.6z" fill="#1f57c3"/><circle cx="16" cy="20.6" r="1.8" fill="#1f57c3"/>',
  ),
};

function iconFor(icon: MessageBoxIcon): string | null {
  switch (icon) {
    case MessageBoxIcon.Hand:
    case MessageBoxIcon.Stop:
    case MessageBoxIcon.Error:
      return ICONS.error;
    case MessageBoxIcon.Exclamation:
    case MessageBoxIcon.Warning:
      return ICONS.warning;
    case MessageBoxIcon.Asterisk:
    case MessageBoxIcon.Information:
      return ICONS.information;
    case MessageBoxIcon.Question:
      return ICONS.question;
    default:
      return null;
  }
}

const BUTTONS: Record<MessageBoxButtons, [DialogResult, string][]> = {
  OK: [[DialogResult.OK, 'OK']],
  OKCancel: [
    [DialogResult.OK, 'OK'],
    [DialogResult.Cancel, 'Cancel'],
  ],
  AbortRetryIgnore: [
    [DialogResult.Abort, '&Abort'],
    [DialogResult.Retry, '&Retry'],
    [DialogResult.Ignore, '&Ignore'],
  ],
  YesNoCancel: [
    [DialogResult.Yes, '&Yes'],
    [DialogResult.No, '&No'],
    [DialogResult.Cancel, 'Cancel'],
  ],
  YesNo: [
    [DialogResult.Yes, '&Yes'],
    [DialogResult.No, '&No'],
  ],
  RetryCancel: [
    [DialogResult.Retry, '&Retry'],
    [DialogResult.Cancel, 'Cancel'],
  ],
};

/** The size text takes in the message box font, wrapped at MAX_TEXT_WIDTH. */
function measure(text: string): { width: number; height: number } {
  const probe = document.createElement('div');
  probe.className = 'jf-measure';
  probe.style.font = FONT.css;
  probe.style.maxWidth = `${MAX_TEXT_WIDTH}px`;
  probe.textContent = text.replace(/\r\n/g, '\n');
  document.body.append(probe);
  const r = probe.getBoundingClientRect();
  probe.remove();
  return { width: Math.ceil(r.width), height: Math.ceil(r.height) };
}

class MessageBoxForm extends Form {
  constructor(
    text: string,
    caption: string,
    buttons: MessageBoxButtons,
    icon: MessageBoxIcon,
    defaultButton: number,
  ) {
    super();
    this.FormBorderStyle = FormBorderStyle.FixedDialog;
    this.StartPosition = FormStartPosition.CenterParent;
    this.MinimizeBox = false;
    this.MaximizeBox = false;
    // A message box has no taskbar button of its own; its owner's stands for it.
    this.ShowInTaskbar = false;
    this.Text = caption;
    this.element.classList.add('jf-messagebox');

    const iconUrl = iconFor(icon);
    const textSize = measure(text);
    const textLeft = iconUrl ? MARGIN * 2 + ICON + 10 : MARGIN + 7;
    const contentHeight = Math.max(iconUrl ? ICON : 0, textSize.height);
    const textTop =
      MARGIN + (iconUrl && textSize.height < ICON ? Math.floor((ICON - textSize.height) / 2) : 4);

    const specs = BUTTONS[buttons];
    const rowWidth = specs.length * BUTTON_WIDTH + (specs.length - 1) * BUTTON_GAP;
    const width = Math.max(textLeft + textSize.width + MARGIN + 6, rowWidth + 2 * MARGIN, 120);
    const buttonTop = MARGIN + contentHeight + 15;
    this.ClientSize = new Size(width, buttonTop + BUTTON_HEIGHT + MARGIN);

    if (iconUrl) {
      const picture = new PictureBox();
      picture.Location = new Point(MARGIN + 6, MARGIN);
      picture.Size = new Size(ICON, ICON);
      picture.Image = iconUrl;
      this.Controls.Add(picture);
    }
    const label = new Label();
    label.UseMnemonic = false;
    label.Font = FONT;
    label.Location = new Point(textLeft, textTop);
    label.Size = new Size(textSize.width + 6, textSize.height);
    label.Text = text;
    this.Controls.Add(label);

    let left = Math.floor((width - rowWidth) / 2);
    specs.forEach(([result, buttonText], i) => {
      const button = new Button();
      button.FlatStyle = 'System';
      button.Font = FONT;
      button.Text = buttonText;
      button.DialogResult = result;
      button.Location = new Point(left, buttonTop);
      button.Size = new Size(BUTTON_WIDTH, BUTTON_HEIGHT);
      button.TabIndex = i;
      left += BUTTON_WIDTH + BUTTON_GAP;
      this.Controls.Add(button);
      if (i === defaultButton) this.AcceptButton = button;
      // Escape (and the close box) answer Cancel, or OK when it's the only button.
      if (result === DialogResult.Cancel || buttons === MessageBoxButtons.OK) this.CancelButton = button;
    });
    this.ControlBox = true;
    if (!this.CancelButton) this.element.classList.add('jf-no-close');
  }

  override Close(): void {
    if (this.CancelButton) this.CancelButton.PerformClick();
  }
}

type ShowArgs = [
  text: string,
  caption?: string,
  buttons?: MessageBoxButtons,
  icon?: MessageBoxIcon,
  defaultButton?: MessageBoxDefaultButton,
];

/**
 * MessageBox::Show(owner, text, caption, buttons, icon, defaultButton), and the same without the owner: then it is
 * the application's active form (JungleFlasher's), as in WinForms. Await it where the original's code waits for
 * the answer.
 */
function Show(owner: Form | null, ...args: ShowArgs): Promise<DialogResult>;
function Show(...args: ShowArgs): Promise<DialogResult>;
function Show(...args: [Form | null, ...ShowArgs] | ShowArgs): Promise<DialogResult> {
  const [owner, rest] =
    typeof args[0] === 'string' ? [Form.ActiveForm, args as ShowArgs] : [args[0], args.slice(1) as ShowArgs];
  const [
    text,
    caption = '',
    buttons = MessageBoxButtons.OK,
    icon = MessageBoxIcon.None,
    defaultButton = MessageBoxDefaultButton.Button1,
  ] = rest;
  const index = defaultButton === 'Button3' ? 2 : defaultButton === 'Button2' ? 1 : 0;
  const box = new MessageBoxForm(text, caption, buttons, icon, Math.min(index, BUTTONS[buttons].length - 1));
  const shown = box.ShowDialog(owner);
  // The default button has the focus, as in a Win32 message box.
  setTimeout(() => box.AcceptButton?.Focus());
  return shown;
}

export const MessageBox = { Show };
