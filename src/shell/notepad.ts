// Not in the original: the desktop's Notepad (docs/PLAN.md, decision 12). JungleFlasher started notepad.exe for its
// log (logTextBox_DoubleClick) and the key database (ShowKeyDatabaseInNotepad, Ctrl+F12), then set the window's
// caption and the edit control's text with WM_SETTEXT; here they open this window, with that caption and text.
// It is a program of its own (its own WindowTask), as notepad.exe was: JungleFlasher's message boxes don't
// disable it, and its own boxes don't disable JungleFlasher.
//
// What XP's Notepad does that a page can: File (New, Open..., Save, Save As..., Exit, through the browser's file
// pickers), Edit (Undo, Cut, Copy, Paste, Delete, Select All, Time/Date) and Format's Word Wrap. Not here: Page
// Setup and Print, Find and Replace, Go To, Font, the status bar and Help. Ctrl+N is the browser's (a new window),
// so New has no shortcut. A file is read as Notepad reads one (a byte order mark says Unicode; otherwise UTF-8 if
// it is valid, else ANSI, Windows-1252) and saved as ANSI, or as UTF-8 with a byte order mark when the text has
// characters ANSI hasn't (where Notepad would ask).

import {
  DialogResult,
  FormBorderStyle,
  Font,
  KeyEventArgs,
  Keys,
  MessageBoxButtons,
  MessageBoxIcon,
  Point,
  ScrollBars,
  Size,
} from '../forms/core';
import { Form } from '../forms/form';
import { MainMenu, MenuItem } from '../forms/menus';
import { MessageBox } from '../forms/messagebox';
import { TextBox } from '../forms/text';
import { WindowTask } from '../forms/windows';
import { toAnsi } from '../storage/folders';
import { NOTEPAD_ICON } from './icons';

const UNTITLED = 'Untitled';
const TEXT_FILES: FilePickerAcceptType[] = [
  { description: 'Text Documents (*.txt)', accept: { 'text/plain': ['.txt'] } },
];

/** A file's text, read as Notepad reads it. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** The bytes Notepad saves: ANSI, or UTF-8 with a byte order mark when ANSI can't hold the text. */
export function encodeText(text: string): Uint8Array<ArrayBuffer> {
  const ansi = toAnsi(text);
  if (new TextDecoder('windows-1252').decode(ansi) === text) return ansi;
  const utf8 = new TextEncoder().encode(text);
  const bytes = new Uint8Array(utf8.length + 3);
  bytes.set([0xef, 0xbb, 0xbf]);
  bytes.set(utf8, 3);
  return bytes;
}

export class Notepad extends Form {
  readonly textBox = new TextBox();
  readonly fileMenu = new MenuItem('&File');
  readonly editMenu = new MenuItem('&Edit');
  readonly formatMenu = new MenuItem('F&ormat');
  readonly cutItem = new MenuItem('Cu&t');
  readonly copyItem = new MenuItem('&Copy');
  readonly deleteItem = new MenuItem('De&lete');
  readonly wordWrapItem = new MenuItem('&Word Wrap');
  /** The file's name, as the caption and the save prompt give it. */
  #fileName = UNTITLED;
  #handle: FileSystemFileHandle | null = null;

  constructor() {
    super();
    this._task = new WindowTask('notepad');
    this.FormBorderStyle = FormBorderStyle.Sizable;
    this.Icon = NOTEPAD_ICON;
    this.KeyPreview = true;
    this.#setCaption();

    const item = (text: string, onClick: () => void, shortcut = ''): MenuItem => {
      const m = new MenuItem(text);
      m.ShortcutText = shortcut;
      m.Click.add(onClick);
      return m;
    };
    this.fileMenu.MenuItems.AddRange([
      item('&New', () => void this.#new()),
      item('&Open...', () => void this.#open(), 'Ctrl+O'),
      item('&Save', () => void this.#save(), 'Ctrl+S'),
      item('Save &As...', () => void this.#saveAs()),
      new MenuItem('-'),
      item('E&xit', () => this.Close()),
    ]);
    this.cutItem.ShortcutText = 'Ctrl+X';
    this.cutItem.Click.add(() => this.textBox.Cut());
    this.copyItem.ShortcutText = 'Ctrl+C';
    this.copyItem.Click.add(() => this.textBox.Copy());
    this.deleteItem.ShortcutText = 'Del';
    this.deleteItem.Click.add(() => {
      this.textBox.SelectedText = '';
    });
    this.editMenu.MenuItems.AddRange([
      item('&Undo', () => this.textBox.Undo(), 'Ctrl+Z'),
      new MenuItem('-'),
      this.cutItem,
      this.copyItem,
      item('&Paste', () => void this.textBox.Paste(), 'Ctrl+V'),
      this.deleteItem,
      new MenuItem('-'),
      item('Select &All', () => this.textBox.SelectAll(), 'Ctrl+A'),
      item('Time/&Date', () => this.#insertTimeDate(), 'F5'),
    ]);
    // Cut, Copy and Delete need a selection, as in Notepad.
    this.editMenu.Popup.add(() => {
      const selected = this.textBox.SelectionLength > 0;
      this.cutItem.Enabled = this.copyItem.Enabled = this.deleteItem.Enabled = selected;
    });
    this.wordWrapItem.Click.add(() => this.#setWordWrap(!this.wordWrapItem.Checked));
    this.formatMenu.MenuItems.Add(this.wordWrapItem);
    const menu = new MainMenu();
    menu.MenuItems.AddRange([this.fileMenu, this.editMenu, this.formatMenu]);
    this.Menu = menu;

    this.textBox.Multiline = true;
    this.textBox.AcceptsTab = true;
    this.textBox.Font = new Font('Lucida Console', 10);
    this.textBox.Location = new Point(0, 0);
    this.#setWordWrap(false);
    this.Controls.Add(this.textBox);
    this.ClientSize = new Size(660, 420);
    this.textBox.Size = this.ClientSize;
    this.Resize.add(() => {
      this.textBox.Size = this.ClientSize;
    });
    this.KeyDown.add((_sender, e) => this.#keyDown(e));
    this.Closing.add(async (_sender, e) => {
      if (!(await this.#canDiscard())) e.Cancel = true;
    });
  }

  #setCaption(): void {
    this.Text = `${this.#fileName} - Notepad`;
  }

  #setWordWrap(on: boolean): void {
    this.wordWrapItem.Checked = on;
    this.textBox.WordWrap = on;
    this.textBox.ScrollBars = on ? ScrollBars.Vertical : ScrollBars.Both;
  }

  #keyDown(e: KeyEventArgs): void {
    if (e.Control && e.KeyCode === Keys.O) {
      e.Handled = true;
      void this.#open();
    } else if (e.Control && e.KeyCode === Keys.S) {
      e.Handled = true;
      void this.#save();
    } else if (e.Modifiers === Keys.None && e.KeyCode === Keys.F5) {
      e.Handled = true;
      this.#insertTimeDate();
    }
  }

  #insertTimeDate(): void {
    const now = new Date();
    const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    this.textBox.SelectedText = `${time} ${now.toLocaleDateString()}`;
  }

  /** Whether the text may go: it is unchanged, or the user saved it or said not to. */
  async #canDiscard(): Promise<boolean> {
    if (!this.textBox.Modified) return true;
    const answer = await MessageBox.Show(
      this,
      `The text in the ${this.#fileName} file has changed.\r\n\r\nDo you want to save the changes?`,
      'Notepad',
      MessageBoxButtons.YesNoCancel,
      MessageBoxIcon.Exclamation,
    );
    if (answer === DialogResult.Yes) return this.#save();
    return answer === DialogResult.No;
  }

  /** Sets the window's caption and text, as JungleFlasher's WM_SETTEXTs did: the file is still Untitled. */
  showText(caption: string, text: string): void {
    this.Text = caption;
    this.textBox.Text = text;
    this.textBox.Select(0, 0);
  }

  async #new(): Promise<void> {
    if (!(await this.#canDiscard())) return;
    this.textBox.Text = '';
    this.#fileName = UNTITLED;
    this.#handle = null;
    this.#setCaption();
  }

  async #open(): Promise<void> {
    if (!(await this.#canDiscard())) return;
    if (!('showOpenFilePicker' in window)) {
      await this.#noPicker();
      return;
    }
    let handle: FileSystemFileHandle | undefined;
    try {
      [handle] = await window.showOpenFilePicker({ id: 'jf-notepad', types: TEXT_FILES });
    } catch {
      return;
    }
    if (!handle) return;
    const file = await handle.getFile();
    this.textBox.Text = decodeText(new Uint8Array(await file.arrayBuffer()));
    this.textBox.Select(0, 0);
    this.#fileName = file.name;
    this.#handle = handle;
    this.#setCaption();
  }

  /** Save: to the file the text came from or was saved as, else Save As. False when it isn't saved. */
  async #save(): Promise<boolean> {
    const handle = this.#handle;
    if (!handle) return this.#saveAs();
    // A file that was opened, not saved here, needs the browser's leave to write it.
    try {
      if ((await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') {
        if ((await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') return this.#saveAs();
      }
    } catch {
      return this.#saveAs();
    }
    return this.#write(handle);
  }

  async #saveAs(): Promise<boolean> {
    if (!('showSaveFilePicker' in window)) {
      await this.#noPicker();
      return false;
    }
    let handle: FileSystemFileHandle;
    try {
      handle = await window.showSaveFilePicker({
        id: 'jf-notepad',
        suggestedName: this.#fileName === UNTITLED ? `${UNTITLED}.txt` : this.#fileName,
        types: TEXT_FILES,
      });
    } catch {
      return false;
    }
    if (!(await this.#write(handle))) return false;
    this.#handle = handle;
    this.#fileName = handle.name;
    this.#setCaption();
    return true;
  }

  async #write(handle: FileSystemFileHandle): Promise<boolean> {
    try {
      const writable = await handle.createWritable();
      await writable.write(encodeText(this.textBox.Text));
      await writable.close();
    } catch {
      await MessageBox.Show(
        this,
        `${handle.name} could not be saved.`,
        'Notepad',
        MessageBoxButtons.OK,
        MessageBoxIcon.Exclamation,
      );
      return false;
    }
    this.textBox.Modified = false;
    return true;
  }

  async #noPicker(): Promise<void> {
    await MessageBox.Show(
      this,
      "This browser can't open or save files: it has no file picker.",
      'Notepad',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
  }
}

/** Opens a Notepad window; with a caption and text, as JungleFlasher filled the Notepad it started. */
export function openNotepad(caption?: string, text?: string): Notepad {
  const notepad = new Notepad();
  if (caption !== undefined) notepad.showText(caption, text ?? '');
  notepad.Show();
  return notepad;
}
