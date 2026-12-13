// Load RGH Exports (KeyCR.h): the dialog behind the Target menu's Key C/R. It takes the two files an RGH exploit
// dump leaves, Key.bin (16 bytes, the drive key) and C-R.bin (9538 bytes), and puts them into a 256 KB image
// buffer (rghImage) at 0x1EFF0 and 0x2D900, where Form1's targetKeyCrMenuItem_Click (app/keycr.ts) reads them
// when the dialog answers OK. OK stays disabled until both files are loaded.
//
// What a browser changes:
// - The OpenFileDialogs are the browser's file picker (app/files.ts): they start in the working folder when there
//   is one (useWorkingFolder, workingFolderHandle), and Cancel is a null file. A file dropped on a text box is the
//   browser's File.
// - The text boxes show the file's name where the original shows its full path (dlg->FileName, files[0]): a page is
//   given a file's name and nothing more of its path. The "Can't open file" box shows the same name.
// - fopen, fseek, ftell and fread on a path are the File's bytes and length: a file that can't be read gives the
//   original's "Can't open file" box, and the size is checked on the bytes read. The "should be N bytes" box the
//   original shows when fread comes up short after the size check passed can't happen here.
// - Dropped: the CBT hook (SetWindowsHookExA/UnhookWindowsHookEx, hKeyCRHook_e) that centres each message box, and
//   Marshal::StringToHGlobalAnsi and the path's GetFullPath.
// - rghImage is a zero-filled Uint8Array, where the original's malloc leaves the rest of it uninitialised. Form1
//   copies the whole of it and reads only the two blocks the files fill.
// - Not ported: unusedBuffer, unusedFlag1 and unusedFlag2, which nothing reads or writes.
// - workingFolder (the path's text) is kept as the original has it, though nothing here reads it; the picker starts
//   in the folder behind workingFolderHandle, as FreeKey's does.
//
// The original's quirks stay: browsing sets isKeyLoaded (isCrLoaded) false before the picker opens, and a cancelled
// picker leaves the old name in the text box and OK as it was (so OK can be enabled with the flag false); a file
// picked again with the same name raises no TextChanged, so OK isn't re-evaluated.

import { openFileDialog } from '../app/files';
import { FormOf } from '../forms/build';
import { DataFormats, DragDropEffects, MessageBoxButtons, type DragEventArgs } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { KeyCR as design } from '../generated/ui';

/** The sizes of the two files, and where each goes in rghImage. */
const KEY_SIZE = 16;
const KEY_AT = 0x1eff0;
const CR_SIZE = 9538;
const CR_AT = 0x2d900;

/** The two DragEnter handlers' body (the same as Form1's sourceSerialTabPage_DragEnter). */
function dragEnter(e: DragEventArgs): void {
  if (e.Data.GetDataPresent(DataFormats.FileDrop)) e.Effect = DragDropEffects.All;
  else e.Effect = DragDropEffects.None;
  const files = e.Data.GetData(DataFormats.FileDrop);
  // While dragging, the browser lists no files (it shows them on the drop): only a count above one is known.
  if (Array.isArray(files) && files.length > 1) e.Effect = DragDropEffects.None;
}

export class KeyCR extends FormOf(design) {
  // The fields Form1 sets and reads (KeyCR.h's public members).
  rghImage: Uint8Array | null = null;
  isKeyLoaded = false;
  isCrLoaded = false;
  useWorkingFolder = false;
  workingFolder = '';
  /** The folder behind workingFolder, where the file pickers start. */
  workingFolderHandle: FileSystemDirectoryHandle | null = null;

  // crFileCaptionLabel_Click
  crFileCaptionLabel_Click(): void {
    // The original's body is empty.
  }

  /**
   * The file's bytes when it is `size` long, else null after the original's box: "Can't open file" (the file's
   * name) for a file that can't be read, and `wrongSize` ("Loading File") for any other length.
   */
  async #readFile(file: File, size: number, wrongSize: string): Promise<Uint8Array | null> {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      await MessageBox.Show(file.name, "Can't open file", MessageBoxButtons.OK);
      return null;
    }
    if (bytes.length !== size) {
      await MessageBox.Show(wrongSize, 'Loading File', MessageBoxButtons.OK);
      return null;
    }
    return bytes;
  }

  /** What browseKeyButton_Click and keyFileTextBox_DragDrop do with the chosen file. */
  async #loadKeyFile(file: File): Promise<void> {
    const key = await this.#readFile(file, KEY_SIZE, 'Key file should be 16 bytes');
    if (!key) {
      this.keyFileTextBox.Text = '';
      this.isKeyLoaded = false;
      return;
    }
    this.isKeyLoaded = true;
    this.keyFileTextBox.Text = file.name;
    this.rghImage!.set(key, KEY_AT);
  }

  /** What browseCrButton_Click and crFileTextBox_DragDrop do with the chosen file. */
  async #loadCrFile(file: File): Promise<void> {
    const cr = await this.#readFile(file, CR_SIZE, 'CR file should be 9538 bytes');
    if (!cr) {
      this.crFileTextBox.Text = '';
      this.isCrLoaded = false;
      return;
    }
    this.isCrLoaded = true;
    this.crFileTextBox.Text = file.name;
    this.rghImage!.set(cr, CR_AT);
  }

  // browseKeyButton_Click
  async browseKeyButton_Click(): Promise<void> {
    this.isKeyLoaded = false;
    // The original's dialog suggests the name Key.bin and the extension .bin; the browser's picker has neither.
    const opened = await openFileDialog(
      'Key file (*.bin)|*.bin|All Files (*.*)|*.*',
      this.useWorkingFolder ? this.workingFolderHandle : null,
    );
    if (opened) await this.#loadKeyFile(opened.file);
  }

  // browseCrButton_Click
  async browseCrButton_Click(): Promise<void> {
    this.isCrLoaded = false;
    // The original's dialog suggests the name C-R.bin and the extension .bin; the browser's picker has neither.
    const opened = await openFileDialog(
      'CR File (*.bin)|*.bin|All Files (*.*)|*.*',
      this.useWorkingFolder ? this.workingFolderHandle : null,
    );
    if (opened) await this.#loadCrFile(opened.file);
  }

  // keyFileTextBox_TextChanged
  keyFileTextBox_TextChanged(): void {
    this.okButton.Enabled = this.isKeyLoaded && this.isCrLoaded;
  }

  // crFileTextBox_TextChanged
  crFileTextBox_TextChanged(): void {
    this.okButton.Enabled = this.isKeyLoaded && this.isCrLoaded;
  }

  // KeyCR_Load
  KeyCR_Load(): void {
    // The original frees the old buffer and mallocs 0x40000 bytes.
    this.rghImage = new Uint8Array(0x40000);
  }

  // keyFileTextBox_DragEnter
  keyFileTextBox_DragEnter(_sender: unknown, e: DragEventArgs): void {
    dragEnter(e);
  }

  // crFileTextBox_DragEnter
  crFileTextBox_DragEnter(_sender: unknown, e: DragEventArgs): void {
    dragEnter(e);
  }

  // keyFileTextBox_DragDrop
  async keyFileTextBox_DragDrop(_sender: unknown, e: DragEventArgs): Promise<void> {
    this.isKeyLoaded = false;
    this.keyFileTextBox.Clear();
    const files = e.Data.GetData(DataFormats.FileDrop);
    const file = Array.isArray(files) ? files[0] : undefined;
    if (file) await this.#loadKeyFile(file);
  }

  // crFileTextBox_DragDrop
  async crFileTextBox_DragDrop(_sender: unknown, e: DragEventArgs): Promise<void> {
    this.isCrLoaded = false;
    this.crFileTextBox.Clear();
    const files = e.Data.GetData(DataFormats.FileDrop);
    const file = Array.isArray(files) ? files[0] : undefined;
    if (file) await this.#loadCrFile(file);
  }
}
