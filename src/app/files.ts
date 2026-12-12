// What the original did with Windows' file dialogs and Notepad, done with the browser's file picker
// and a window of its own.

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
        accept: { 'application/octet-stream': extensions.map((x) => `.${x}` as `.${string}`) },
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
  try {
    const [handle] = await window.showOpenFilePicker({
      id: 'jf-open',
      types: pickerTypes(filter),
      ...(startIn ? { startIn } : {}),
    });
    return handle ? { file: await handle.getFile(), handle } : null;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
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
