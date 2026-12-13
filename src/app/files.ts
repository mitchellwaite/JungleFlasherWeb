// What the original did with Windows' file dialogs and Notepad, done with the browser's file picker
// and a window of its own.
//
// Not in the original: a browser opens its file picker only within a few seconds of a click or a key press (the
// page's user activation), and refuses it after that ("Must be handling a user gesture to show a file picker").
// JungleFlasher's dialogs open whenever its code reaches them, often well after the click that started an
// operation (LO83info's Key.bin and Dummy.bin). So when the activation has run out, a box asks for a click first
// ("Click OK to choose where to save Dummy.bin."): OK opens the picker, Cancel is the dialog's Cancel. A picker
// that is refused anyway gets the box once more. Chromium has refused with SecurityError ("Must be handling a user
// gesture to show a file picker.") and, in later versions and Edge, NotAllowedError ("User activation required.").
//
// Also not in the original (the user's request, 2026-12-12; docs/PLAN.md, decision 6): a save that doesn't happen
// says so in the log, "Save cancelled: Key.bin not saved." when the user cancels, or "Save failed: ..." when the
// browser refuses the picker even after the box or has none; the operation then goes on as after the original's
// Cancel.

import { DialogResult, MessageBoxButtons, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';

/** A picker refused for want of a click: SecurityError in older Chromium, NotAllowedError in later and Edge. */
function isRefusal(error: unknown): error is DOMException {
  return (
    error instanceof DOMException && (error.name === 'SecurityError' || error.name === 'NotAllowedError')
  );
}

/** Whether the page may open a picker now: a recent click or key press (true where the browser can't tell). */
function hasUserActivation(): boolean {
  return navigator.userActivation?.isActive ?? true;
}

/**
 * Runs `pick` (a file picker), first asking for a click with `ask` (caption `caption`) when the page's user
 * activation has run out. Null where the user cancels the box or the picker.
 */
async function pickWithUserActivation<T>(
  ask: string,
  caption: string,
  pick: () => Promise<T>,
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0 || !hasUserActivation()) {
      const answer = await MessageBox.Show(
        ask,
        caption,
        MessageBoxButtons.OKCancel,
        MessageBoxIcon.Information,
      );
      if (answer !== DialogResult.OK) return null;
    }
    try {
      return await pick();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      // Refused for want of a user gesture: once more, from the box's click.
      if (attempt === 0 && isRefusal(error)) continue;
      throw error;
    }
  }
  return null;
}

/**
 * The MIME type each picker type is listed under. Chromium adds every extension the system registers for the MIME
 * type to the ones listed, so application/octet-stream made "Firmware File (*.bin)" match .exe and .com too. A type
 * nothing registers leaves only the filter's own extensions, as in the original's dialogs.
 */
const PICKER_MIME_TYPE = 'application/x-jungleflasherweb';

/** The picker's file types from a WinForms filter ("Firmware file (*.bin)|*.bin|All Files (*.*)|*.*"). */
function pickerTypes(filter: string): FilePickerAcceptType[] {
  const parts = filter.split('|');
  const types: FilePickerAcceptType[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const extensions = (parts[i + 1] ?? '')
      .split(';')
      .map((p) => /\.(\w+)$/.exec(p.trim())?.[1])
      .filter((x): x is string => x !== undefined);
    if (extensions.length) {
      types.push({
        description: parts[i] ?? '',
        accept: { [PICKER_MIME_TYPE]: extensions.map((x) => `.${x}` as `.${string}`) },
      });
    }
  }
  return types;
}

export interface OpenedFile {
  readonly file: File;
  readonly handle: FileSystemFileHandle;
}

/**
 * OpenFileDialog: the file the user picks, or null if they cancel. `startIn` is the dialog's
 * InitialDirectory (the working folder), when there is one.
 */
export async function openFileDialog(
  filter: string,
  startIn?: FileSystemDirectoryHandle | null,
): Promise<OpenedFile | null> {
  if (!('showOpenFilePicker' in window)) return null;
  const what = filter.split('|')[0] ?? '';
  const handles = await pickWithUserActivation(
    'Click OK to choose the file to open' + (what ? ': ' + what : '') + '.',
    'Open',
    () =>
      window.showOpenFilePicker({
        id: 'jf-open',
        types: pickerTypes(filter),
        ...(startIn ? { startIn } : {}),
      }),
  );
  const handle = handles?.[0];
  return handle ? { file: await handle.getFile(), handle } : null;
}

/** Opens `text` in a window of its own, as the original put it into Notepad. */
export function openTextWindow(title: string, text: string): void {
  const w = window.open('', '_blank', 'popup,width=760,height=560');
  if (!w) return;
  const doc = w.document;
  doc.title = title;
  const style = doc.createElement('style');
  style.textContent =
    'html,body{margin:0;height:100%}textarea{box-sizing:border-box;width:100%;height:100%;margin:0;border:0;padding:2px 4px;font:13px "Lucida Console",Consolas,monospace;resize:none;outline:none;white-space:pre;}';
  const area = doc.createElement('textarea');
  area.value = text.replace(/\r\n/g, '\n');
  area.spellcheck = false;
  doc.head.append(style);
  doc.body.append(area);
}

/** File::Exists for a file in a folder (the working folder): false when there is no folder. */
export async function fileExists(folder: FileSystemDirectoryHandle | null, name: string): Promise<boolean> {
  if (!folder) return false;
  try {
    await folder.getFileHandle(name);
    return true;
  } catch {
    return false;
  }
}

/** fopen(path, "wb") and fwrite: writes `bytes` as `name` in the folder. False where fopen would fail. */
export async function writeFileInFolder(
  folder: FileSystemDirectoryHandle | null,
  name: string,
  bytes: Uint8Array,
): Promise<boolean> {
  if (!folder) return false;
  try {
    const handle = await folder.getFileHandle(name, { create: true });
    return await writeFileHandle(handle, bytes);
  } catch {
    return false;
  }
}

/** fwrite to a file the save dialog gave. False where fopen would fail. */
export async function writeFileHandle(handle: FileSystemFileHandle, bytes: Uint8Array): Promise<boolean> {
  try {
    const writable = await handle.createWritable();
    await writable.write(new Uint8Array(bytes));
    await writable.close();
    return true;
  } catch {
    return false;
  }
}

/** A SaveFileDialog's settings, as the original sets them. */
export interface SaveFileDialogOptions {
  /** The WinForms filter ("Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*"). */
  readonly filter: string;
  /** FileName: the name the dialog proposes. */
  readonly fileName: string;
  /** InitialDirectory: the working folder, when the original sets it. */
  readonly startIn?: FileSystemDirectoryHandle | null;
  /** Not in the original: the log, where a save that doesn't happen is reported (see the header). */
  readonly log?: { AppendText(text: string): void } | null;
}

/**
 * SaveFileDialog::ShowDialog: the file the user picks (its `name` is the original's Path::GetFileName), or null
 * where the original's dialog returns Cancel, which includes a browser without showSaveFilePicker and a picker
 * the browser refuses twice. A null is logged to `options.log` (see the header).
 */
export async function saveFileDialog(options: SaveFileDialogOptions): Promise<FileSystemFileHandle | null> {
  const notSaved = (line: string): null => {
    options.log?.AppendText('\r\n' + line + '\r\n');
    return null;
  };
  if (typeof window === 'undefined' || !('showSaveFilePicker' in window))
    return notSaved('Save failed: ' + options.fileName + ' not saved, this browser has no file picker.');
  let handle: FileSystemFileHandle | null;
  try {
    handle = await pickWithUserActivation(
      'Click OK to choose where to save ' + options.fileName + '.',
      'Save As',
      () =>
        window.showSaveFilePicker({
          id: 'jf-save',
          suggestedName: options.fileName,
          types: pickerTypes(options.filter),
          ...(options.startIn ? { startIn: options.startIn } : {}),
        }),
    );
  } catch (error) {
    if (!isRefusal(error)) throw error;
    console.warn(error);
    return notSaved(
      'Save failed: ' +
        options.fileName +
        ' not saved, the browser refused the file picker (' +
        error.name +
        ').',
    );
  }
  return handle ?? notSaved('Save cancelled: ' + options.fileName + ' not saved.');
}
