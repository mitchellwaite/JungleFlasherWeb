// The WinForms basics the controls share: events and their arguments, the enums JungleFlasher's code
// uses, points, sizes, fonts and colours. Names follow .NET's (`DialogResult.OK`, `Keys.F5`,
// `e.KeyCode`), so ported code reads like its source.

/** Turns an enum-like object into the union of its values. */
type ValueOf<T> = T[keyof T];

// ---------------------------------------------------------------------------------------------------
// Errors

let errorReporter: (error: unknown) => void = (error) => console.error(error);

/** Where an exception that escapes an event handler goes (WinForms' unhandled exception dialog). */
export function setErrorReporter(reporter: (error: unknown) => void): void {
  errorReporter = reporter;
}

export function reportError(error: unknown): void {
  try {
    errorReporter(error);
  } catch (inner) {
    console.error(error, inner);
  }
}

// ---------------------------------------------------------------------------------------------------
// Application

let doEventsChannel: MessageChannel | null = null;
const doEventsWaiting: (() => void)[] = [];

export const Application = {
  /**
   * `await Application.DoEvents()` where the original calls Application::DoEvents(): ends the task, so the
   * page paints and handles input, and goes on in the next one. A MessageChannel message, not a timer: a
   * hidden tab throttles timers, not messages.
   */
  DoEvents(): Promise<void> {
    if (!doEventsChannel) {
      doEventsChannel = new MessageChannel();
      doEventsChannel.port1.onmessage = () => doEventsWaiting.shift()?.();
    }
    const channel = doEventsChannel;
    return new Promise((resolve) => {
      doEventsWaiting.push(resolve);
      channel.port2.postMessage(null);
    });
  },
};

// ---------------------------------------------------------------------------------------------------
// Events

export class EventArgs {
  static readonly Empty = new EventArgs();
}

export class CancelEventArgs extends EventArgs {
  Cancel = false;
}

/** A handler may be async: the port's handlers await USB transfers where the original blocked. */
export type Handler<A extends EventArgs = EventArgs> = (sender: unknown, e: A) => void | Promise<void>;

/** A .NET event: handlers run in the order they were added. */
export class Event<A extends EventArgs = EventArgs> {
  readonly #handlers: Handler<A>[] = [];

  add(handler: Handler<A>): void {
    this.#handlers.push(handler);
  }

  remove(handler: Handler<A>): void {
    const i = this.#handlers.lastIndexOf(handler);
    if (i >= 0) this.#handlers.splice(i, 1);
  }

  get count(): number {
    return this.#handlers.length;
  }

  /** Raises the event without waiting for async handlers; their failures are reported. */
  invoke(sender: unknown, e: A): void {
    void this.invokeTracked(sender, e);
  }

  /**
   * Raises the event as invoke does (each handler starts without waiting for the one before), and resolves once
   * the async handlers have finished: what a modal form waits for before it closes (Control.OnClick).
   */
  invokeTracked(sender: unknown, e: A): Promise<void> {
    const running: Promise<void>[] = [];
    for (const handler of [...this.#handlers]) {
      try {
        const result = handler(sender, e);
        if (result instanceof Promise) running.push(result.catch(reportError));
      } catch (error) {
        reportError(error);
      }
    }
    return running.length === 0 ? Promise.resolve() : Promise.all(running).then(() => undefined);
  }

  /** Raises the event and waits for each handler in turn (Load and Closing, whose outcome matters). */
  async invokeAsync(sender: unknown, e: A): Promise<void> {
    for (const handler of [...this.#handlers]) {
      try {
        await handler(sender, e);
      } catch (error) {
        reportError(error);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------------
// Keyboard

/** .NET's Keys: Windows virtual-key codes (which are also the browser's `keyCode`), plus modifier bits. */
export const Keys = {
  None: 0,
  Back: 8,
  Tab: 9,
  Enter: 13,
  Return: 13,
  ShiftKey: 16,
  ControlKey: 17,
  Menu: 18,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  Left: 37,
  Up: 38,
  Right: 39,
  Down: 40,
  Insert: 45,
  Delete: 46,
  D0: 48,
  D9: 57,
  A: 65,
  C: 67,
  O: 79,
  S: 83,
  V: 86,
  X: 88,
  Z: 90,
  F1: 112,
  F2: 113,
  F3: 114,
  F4: 115,
  F5: 116,
  F6: 117,
  F7: 118,
  F8: 119,
  F9: 120,
  F10: 121,
  F11: 122,
  F12: 123,
  KeyCode: 0xffff,
  Shift: 0x10000,
  Control: 0x20000,
  Alt: 0x40000,
  Modifiers: 0xffff0000,
} as const;
export type Keys = number;

export class KeyEventArgs extends EventArgs {
  readonly KeyData: number;
  Handled = false;

  constructor(keyData: number) {
    super();
    this.KeyData = keyData;
  }

  /** The key without modifiers. */
  get KeyCode(): number {
    return this.KeyData & Keys.KeyCode;
  }
  get KeyValue(): number {
    return this.KeyCode;
  }
  get Modifiers(): number {
    return this.KeyData & 0x70000;
  }
  get Shift(): boolean {
    return (this.KeyData & Keys.Shift) !== 0;
  }
  get Control(): boolean {
    return (this.KeyData & Keys.Control) !== 0;
  }
  get Alt(): boolean {
    return (this.KeyData & Keys.Alt) !== 0;
  }

  static fromDom(e: KeyboardEvent): KeyEventArgs {
    let data = e.keyCode;
    if (e.shiftKey) data |= Keys.Shift;
    if (e.ctrlKey) data |= Keys.Control;
    if (e.altKey) data |= Keys.Alt;
    return new KeyEventArgs(data);
  }
}

export class KeyPressEventArgs extends EventArgs {
  /** The character, as WM_CHAR gives it: Enter is "\r", Backspace "\b", Ctrl+A "\x01". */
  KeyChar: string;
  Handled = false;

  constructor(keyChar: string) {
    super();
    this.KeyChar = keyChar;
  }

  /** The character a keydown produces, or null when it produces none. */
  static fromDom(e: KeyboardEvent): KeyPressEventArgs | null {
    if (e.altKey || e.metaKey) return null;
    if (e.key === 'Enter') return new KeyPressEventArgs('\r');
    if (e.key === 'Backspace') return new KeyPressEventArgs('\b');
    if (e.key === 'Escape') return new KeyPressEventArgs('\x1b');
    if (e.key.length !== 1) return null;
    if (e.ctrlKey) {
      const code = e.key.toUpperCase().charCodeAt(0);
      return code >= 64 && code <= 95 ? new KeyPressEventArgs(String.fromCharCode(code - 64)) : null;
    }
    return new KeyPressEventArgs(e.key);
  }
}

// ---------------------------------------------------------------------------------------------------
// Mouse, drag and drop, links

export const MouseButtons = {
  None: 'None',
  Left: 'Left',
  Right: 'Right',
  Middle: 'Middle',
} as const;
export type MouseButtons = ValueOf<typeof MouseButtons>;

export class MouseEventArgs extends EventArgs {
  readonly Button: MouseButtons;
  readonly Clicks: number;
  /** Client coordinates of the control the event is for. */
  readonly X: number;
  readonly Y: number;

  constructor(button: MouseButtons, clicks: number, x: number, y: number) {
    super();
    this.Button = button;
    this.Clicks = clicks;
    this.X = x;
    this.Y = y;
  }
}

export const DragDropEffects = {
  None: 'None',
  Copy: 'Copy',
  Move: 'Move',
  Link: 'Link',
  All: 'All',
} as const;
export type DragDropEffects = ValueOf<typeof DragDropEffects>;

export const DataFormats = { FileDrop: 'FileDrop', Text: 'Text' } as const;

/** What is being dragged. The browser has files, not paths: `GetData(DataFormats.FileDrop)` gives `File`s. */
export class DataObject {
  readonly #transfer: DataTransfer | null;

  constructor(transfer: DataTransfer | null) {
    this.#transfer = transfer;
  }

  GetDataPresent(format: string): boolean {
    const types = this.#transfer ? [...this.#transfer.types] : [];
    if (format === DataFormats.FileDrop) return types.includes('Files');
    if (format === DataFormats.Text) return types.includes('text/plain');
    return false;
  }

  GetData(format: string): File[] | string | null {
    if (!this.#transfer) return null;
    if (format === DataFormats.FileDrop) return [...this.#transfer.files];
    if (format === DataFormats.Text) return this.#transfer.getData('text/plain');
    return null;
  }

  /** The dropped files and folders as File System Access handles, where the browser offers them. */
  async getFileHandles(): Promise<FileSystemHandle[]> {
    const items = this.#transfer ? [...this.#transfer.items] : [];
    const handles: FileSystemHandle[] = [];
    for (const item of items) {
      if (item.kind !== 'file' || !('getAsFileSystemHandle' in item)) continue;
      const handle = await item.getAsFileSystemHandle();
      if (handle) handles.push(handle);
    }
    return handles;
  }
}

export class DragEventArgs extends EventArgs {
  readonly Data: DataObject;
  readonly X: number;
  readonly Y: number;
  readonly AllowedEffect: DragDropEffects = DragDropEffects.All;
  Effect: DragDropEffects = DragDropEffects.None;

  constructor(data: DataObject, x: number, y: number) {
    super();
    this.Data = data;
    this.X = x;
    this.Y = y;
  }
}

export class LinkLabelLinkClickedEventArgs extends EventArgs {
  readonly Button: MouseButtons;

  constructor(button: MouseButtons) {
    super();
    this.Button = button;
  }
}

// ---------------------------------------------------------------------------------------------------
// Enums

export const DialogResult = {
  None: 'None',
  OK: 'OK',
  Cancel: 'Cancel',
  Abort: 'Abort',
  Retry: 'Retry',
  Ignore: 'Ignore',
  Yes: 'Yes',
  No: 'No',
} as const;
export type DialogResult = ValueOf<typeof DialogResult>;

export const CheckState = {
  Unchecked: 'Unchecked',
  Checked: 'Checked',
  Indeterminate: 'Indeterminate',
} as const;
export type CheckState = ValueOf<typeof CheckState>;

export const FlatStyle = { Flat: 'Flat', Popup: 'Popup', Standard: 'Standard', System: 'System' } as const;
export type FlatStyle = ValueOf<typeof FlatStyle>;

export const RightToLeft = { No: 'No', Yes: 'Yes', Inherit: 'Inherit' } as const;
export type RightToLeft = ValueOf<typeof RightToLeft>;

export const ScrollBars = {
  None: 'None',
  Horizontal: 'Horizontal',
  Vertical: 'Vertical',
  Both: 'Both',
} as const;
export type ScrollBars = ValueOf<typeof ScrollBars>;

export const ContentAlignment = {
  TopLeft: 'TopLeft',
  TopCenter: 'TopCenter',
  TopRight: 'TopRight',
  MiddleLeft: 'MiddleLeft',
  MiddleCenter: 'MiddleCenter',
  MiddleRight: 'MiddleRight',
  BottomLeft: 'BottomLeft',
  BottomCenter: 'BottomCenter',
  BottomRight: 'BottomRight',
} as const;
export type ContentAlignment = ValueOf<typeof ContentAlignment>;

export const ComboBoxStyle = {
  Simple: 'Simple',
  DropDown: 'DropDown',
  DropDownList: 'DropDownList',
} as const;
export type ComboBoxStyle = ValueOf<typeof ComboBoxStyle>;

export const FormBorderStyle = {
  None: 'None',
  FixedSingle: 'FixedSingle',
  Fixed3D: 'Fixed3D',
  FixedDialog: 'FixedDialog',
  Sizable: 'Sizable',
  FixedToolWindow: 'FixedToolWindow',
  SizableToolWindow: 'SizableToolWindow',
} as const;
export type FormBorderStyle = ValueOf<typeof FormBorderStyle>;

export const FormStartPosition = {
  Manual: 'Manual',
  CenterScreen: 'CenterScreen',
  WindowsDefaultLocation: 'WindowsDefaultLocation',
  WindowsDefaultBounds: 'WindowsDefaultBounds',
  CenterParent: 'CenterParent',
} as const;
export type FormStartPosition = ValueOf<typeof FormStartPosition>;

export const FormWindowState = {
  Normal: 'Normal',
  Minimized: 'Minimized',
  Maximized: 'Maximized',
} as const;
export type FormWindowState = ValueOf<typeof FormWindowState>;

export const MessageBoxButtons = {
  OK: 'OK',
  OKCancel: 'OKCancel',
  AbortRetryIgnore: 'AbortRetryIgnore',
  YesNoCancel: 'YesNoCancel',
  YesNo: 'YesNo',
  RetryCancel: 'RetryCancel',
} as const;
export type MessageBoxButtons = ValueOf<typeof MessageBoxButtons>;

/** The icon kinds; Hand, Stop and Error are one icon, as are Exclamation and Warning, Asterisk and Information. */
export const MessageBoxIcon = {
  None: 'None',
  Hand: 'Hand',
  Stop: 'Stop',
  Error: 'Error',
  Question: 'Question',
  Exclamation: 'Exclamation',
  Warning: 'Warning',
  Asterisk: 'Asterisk',
  Information: 'Information',
} as const;
export type MessageBoxIcon = ValueOf<typeof MessageBoxIcon>;

export const MessageBoxDefaultButton = {
  Button1: 'Button1',
  Button2: 'Button2',
  Button3: 'Button3',
} as const;
export type MessageBoxDefaultButton = ValueOf<typeof MessageBoxDefaultButton>;

/** Cursors by .NET name; the value is the CSS cursor. */
export const Cursors = {
  Default: 'default',
  Arrow: 'default',
  AppStarting: 'progress',
  WaitCursor: 'wait',
  Hand: 'pointer',
  IBeam: 'text',
  No: 'not-allowed',
  Cross: 'crosshair',
} as const;
export type Cursor = ValueOf<typeof Cursors>;

// ---------------------------------------------------------------------------------------------------
// Geometry, fonts and colours

export class Point {
  readonly X: number;
  readonly Y: number;
  constructor(x: number, y: number) {
    this.X = x;
    this.Y = y;
  }
}

export class Size {
  readonly Width: number;
  readonly Height: number;
  constructor(width: number, height: number) {
    this.Width = width;
    this.Height = height;
  }
}

export const FontStyle = {
  Regular: 'Regular',
  Bold: 'Bold',
  Italic: 'Italic',
  Underline: 'Underline',
  Strikeout: 'Strikeout',
} as const;
export type FontStyle = ValueOf<typeof FontStyle>;

/** Fallbacks for the fonts the forms name, for systems without them. */
const FONT_FALLBACKS: Record<string, string> = {
  'Microsoft Sans Serif': "'Microsoft Sans Serif', Tahoma, Arial, sans-serif",
  'Courier New': "'Courier New', Courier, monospace",
  Tahoma: "Tahoma, 'Microsoft Sans Serif', Arial, sans-serif",
  'Lucida Console': "'Lucida Console', Consolas, 'Courier New', monospace",
};

export class Font {
  readonly Name: string;
  /** In points; WinForms draws at 96 DPI, so a point is 4/3 px. */
  readonly Size: number;
  readonly Style: FontStyle;

  constructor(name: string, size: number, style: FontStyle = FontStyle.Regular) {
    this.Name = name;
    this.Size = size;
    this.Style = style;
  }

  get Bold(): boolean {
    return this.Style === FontStyle.Bold;
  }

  /** The CSS `font` shorthand. GDI rounds a font's height to whole pixels. */
  get css(): string {
    const px = Math.round((this.Size * 96) / 72);
    const weight = this.Style === FontStyle.Bold ? 'bold ' : '';
    const italic = this.Style === FontStyle.Italic ? 'italic ' : '';
    return `${italic}${weight}${px}px ${FONT_FALLBACKS[this.Name] ?? `'${this.Name}', sans-serif`}`;
  }
}

/** Colours are CSS colours. Known colours by .NET name. */
export const Color = {
  Transparent: 'transparent',
  Black: '#000000',
  White: '#ffffff',
  Red: '#ff0000',
  Green: '#008000',
  Lime: '#00ff00',
  Blue: '#0000ff',
  Yellow: '#ffff00',
  Orange: '#ffa500',
  DarkGreen: '#006400',
  DarkRed: '#8b0000',
  DarkBlue: '#00008b',
  Navy: '#000080',
  Purple: '#800080',
  Gray: '#808080',
  LightGray: '#d3d3d3',
} as const;
export type Color = string;

/** The system colours of Windows XP's Luna (blue) theme. */
export const SystemColors = {
  ActiveCaption: '#0054e3',
  ActiveCaptionText: '#ffffff',
  AppWorkspace: '#808080',
  Control: '#ece9d8',
  ControlDark: '#aca899',
  ControlDarkDark: '#716f64',
  ControlLight: '#f1efe2',
  ControlLightLight: '#ffffff',
  ControlText: '#000000',
  Desktop: '#004e98',
  GrayText: '#aca899',
  Highlight: '#316ac5',
  HighlightText: '#ffffff',
  HotTrack: '#000080',
  Info: '#ffffe1',
  InfoText: '#000000',
  Menu: '#ffffff',
  MenuText: '#000000',
  Window: '#ffffff',
  WindowFrame: '#000000',
  WindowText: '#000000',
} as const;
