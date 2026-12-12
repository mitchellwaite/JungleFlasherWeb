// Load DVDKey Extracts (DumpFile.h): the drive's key, INQUIRY, IDENTIFY and (optionally) serial block, loaded from
// the files an extraction saved (Key.bin, Inquiry.bin, Identify.bin, Serial.bin) and built into a Dummy.bin image.
// Form1's CreateDummyBin (app/dummy.ts) fills useWorkingFolder, workingFolder and workingFolderHandle, shows it,
// and on OK takes dummyImage.
//
// What a browser changes:
// - The OpenFileDialogs are the browser's file picker (app/files.ts): they start in the working folder when there
//   is one (useWorkingFolder, workingFolderHandle), the text boxes show the picked file's name, the only part of
//   its path a page is given, and the dialog's proposed FileName ("Key.bin" and the like), DefaultExt and
//   RestoreDirectory have no equivalent. Cancel is a null file.
// - fopen and fread on the picked file can't fail as they could on a path: a file that can't be read gives the
//   original's "Can't open file" box; the "should be N bytes" box after a short fread is the size check's.
// - Dropped: the CBT hook (SetWindowsHookExA/UnhookWindowsHookEx) that centres each message box, the malloc/free of
//   the loaded files (DumpFile_Closed frees them; each is a Uint8Array here) and the owner argument of three of
//   the "should be N bytes" boxes (`MessageBox::Show(this, ...)`: the box is centred on the window in front).
// - Not ported: the public field `unusedString`, which nothing sets or reads.

import { openFileDialog } from '../app/files';
import { FormOf } from '../forms/build';
import { DialogResult, MessageBoxButtons, MessageBoxDefaultButton, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { DumpFile as design } from '../generated/ui';

/** The first 48 bytes of the key sector (OK builds them at 0xA000 of the image). */
// prettier-ignore
const HEADER = Uint8Array.of(
  0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xfa,
);

/** "DVDKey32 extract". */
const TAG = Uint8Array.from('DVDKey32 extract', (c) => c.charCodeAt(0));

export class DumpFile extends FormOf(design) {
  // The fields Form1 sets and reads (DumpFile.h's public members).
  /** The 0x40000-byte image OK builds (null until it has). */
  dummyImage: Uint8Array | null = null;
  isKeyLoaded = false;
  isInquiryLoaded = false;
  isIdentifyLoaded = false;
  isSerialLoaded = false;
  useWorkingFolder = false;
  workingFolder = '';
  /** The folder behind workingFolder, where the file pickers start. */
  workingFolderHandle: FileSystemDirectoryHandle | null = null;

  // The loaded files (the original's private pointers, null until a file is loaded).
  private identifyData: Uint8Array | null = null;
  private inquiryData: Uint8Array | null = null;
  private dvdKeyData: Uint8Array | null = null;
  private serialData: Uint8Array | null = null;

  // DumpFile_Load
  async DumpFile_Load(): Promise<void> {
    let msg = 'You are about to generate a Dummy.bin from previously     ' + '\n';
    msg += 'dumped files. This is intended for Legacy support only ' + '\n';
    msg += 'and creating a Dummy.bin in this way will mean ' + '\n';
    msg += 'certain drive specific info will be missing!' + '\n';
    msg += 'Only use this method if the drive is no longer available.' + '\n\n';
    msg += 'If possible you should re-extract your drive info with the' + '\n';
    msg += 'latest tools..' + '\n';
    msg += '        1. JungleFlasher, this tool - DVDKey32 Tab' + '\n';
    msg += '        2. Dosflash 1.7+' + '\n';
    msg += '        3. DVDKey32 0.7+' + '\n';
    msg += 'Do you wish to proceed anyway ?' + '\n';
    const answer = await MessageBox.Show(
      msg,
      'Load from dump files',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) this.Close();
    this.isKeyLoaded = false;
    this.isInquiryLoaded = false;
    this.isIdentifyLoaded = false;
    this.isSerialLoaded = false;
  }

  /**
   * The part the four Browse handlers share: the OpenFileDialog (in the working folder when there is one), then
   * fopen, the size check and fread. Returns the file's name and bytes, or null where the original returns
   * (the dialog cancelled, or a box shown: `clear` empties the text box, as each handler does before it returns).
   */
  private async loadFile(
    filter: string,
    size: number,
    sizeText: string,
    clear: () => void,
  ): Promise<{ name: string; bytes: Uint8Array } | null> {
    const opened = await openFileDialog(filter, this.useWorkingFolder ? this.workingFolderHandle : null);
    if (!opened) return null;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await opened.file.arrayBuffer());
    } catch {
      await MessageBox.Show(opened.file.name, "Can't open file", MessageBoxButtons.OK);
      clear();
      return null;
    }
    if (bytes.length !== size) {
      await MessageBox.Show(sizeText, 'Loading File', MessageBoxButtons.OK);
      clear();
      return null;
    }
    return { name: opened.file.name, bytes };
  }

  // browseKeyButton_Click
  async browseKeyButton_Click(): Promise<void> {
    this.isKeyLoaded = false;
    const file = await this.loadFile(
      'Key file (*.bin)|*.bin|All Files (*.*)|*.*',
      16,
      'Key file should be 16 bytes',
      () => {
        this.keyFileTextBox.Text = '';
        this.isKeyLoaded = false;
      },
    );
    if (!file) return;
    this.isKeyLoaded = true;
    this.keyFileTextBox.Text = file.name;
    this.dvdKeyData ??= new Uint8Array(16);
    this.dvdKeyData.set(file.bytes);
  }

  // browseInquiryButton_Click
  async browseInquiryButton_Click(): Promise<void> {
    this.isInquiryLoaded = false;
    const file = await this.loadFile(
      'Inquiry file (*.bin)|*.bin|All Files (*.*)|*.*',
      96,
      'Inquiry file should be 96 bytes',
      () => {
        this.inquiryFileTextBox.Text = '';
        this.isInquiryLoaded = false;
      },
    );
    if (!file) return;
    const inquiry = file.bytes;
    if (
      inquiry[0] === 5 &&
      inquiry[1] === 0x80 &&
      inquiry[2] === 0 &&
      inquiry[3] === 0x32 &&
      inquiry[5] === 0 &&
      inquiry[6] === 0
    ) {
      this.isInquiryLoaded = true;
      this.inquiryFileTextBox.Text = file.name;
      this.inquiryData ??= new Uint8Array(96);
      this.inquiryData.set(inquiry);
    } else {
      await MessageBox.Show('Inquiry file is invalid!', 'Loading File', MessageBoxButtons.OK);
      this.inquiryFileTextBox.Text = '';
      this.isInquiryLoaded = false;
    }
  }

  // browseIdentifyButton_Click
  async browseIdentifyButton_Click(): Promise<void> {
    this.isIdentifyLoaded = false;
    const file = await this.loadFile(
      'Identify file (*.bin)|*.bin|All Files (*.*)|*.*',
      512,
      'Identify file should be 512 bytes',
      () => {
        this.identifyFileTextBox.Text = '';
        this.isIdentifyLoaded = false;
      },
    );
    if (!file) return;
    const identify = file.bytes;
    if (
      identify[0] === 0xc0 &&
      identify[1] === 0x85 &&
      identify[2] === 0 &&
      identify[3] === 0 &&
      identify[4] === 0 &&
      identify[5] === 0
    ) {
      this.isIdentifyLoaded = true;
      this.identifyFileTextBox.Text = file.name;
      this.identifyData ??= new Uint8Array(512);
      this.identifyData.set(identify);
    } else {
      await MessageBox.Show('Identify file is invalid!', 'Loading File', MessageBoxButtons.OK);
      this.identifyFileTextBox.Text = '';
      this.isIdentifyLoaded = false;
    }
  }

  // browseSerialButton_Click
  async browseSerialButton_Click(): Promise<void> {
    this.isSerialLoaded = false;
    const file = await this.loadFile(
      'Serial file (*.bin)|*.bin|All Files (*.*)|*.*',
      80,
      'Serial file should be 80 bytes',
      () => {
        this.serialFileTextBox.Text = '';
        this.isSerialLoaded = false;
      },
    );
    if (!file) return;
    this.isSerialLoaded = true;
    this.serialFileTextBox.Text = file.name;
    this.serialData ??= new Uint8Array(80);
    this.serialData.set(file.bytes);
  }

  // The three TextChanged handlers are the same code (the serial box has none: OK doesn't depend on it).
  private updateOkButton(): void {
    this.okButton.Enabled = this.isKeyLoaded && this.isInquiryLoaded && this.isIdentifyLoaded;
  }

  // keyFileTextBox_TextChanged
  keyFileTextBox_TextChanged(): void {
    this.updateOkButton();
  }

  // inquiryFileTextBox_TextChanged
  inquiryFileTextBox_TextChanged(): void {
    this.updateOkButton();
  }

  // identifyFileTextBox_TextChanged
  identifyFileTextBox_TextChanged(): void {
    this.updateOkButton();
  }

  // okButton_Click: the 256 KB dummy image from the loaded files.
  okButton_Click(): void {
    if (!(this.isKeyLoaded && this.isInquiryLoaded && this.isIdentifyLoaded)) return;
    const identifyData = this.identifyData!;
    const inquiryData = this.inquiryData!;
    const dvdKeyData = this.dvdKeyData!;
    const identify = identifyData.slice(0, 512);
    for (let i = 46; i < 93; i += 2) {
      identify[i] = identifyData[i + 1]!;
      identify[i + 1] = identifyData[i]!;
    }
    const image = new Uint8Array(0x40000);
    image.set(identify, 0x2c00);
    image.set(inquiryData.subarray(0, 96), 0x2e00);
    image.set(TAG, 0x5fc0);
    image.fill(0xff, 0xa000, 0xa000 + 0x1000);
    image.set(HEADER, 0xa000);
    image.set(dvdKeyData.subarray(0, 16), 0xa030);
    image.fill(0xff, 0x1ff00, 0x1ff00 + 80);
    image.set(inquiryData.subarray(42, 62), 0x1ff00);
    image.set(inquiryData.subarray(38, 40), 0x1ff28);
    image.set(inquiryData.subarray(40, 42), 0x1ff4c);
    if (this.isSerialLoaded) {
      const serialData = this.serialData!;
      image.set(serialData.subarray(0, 80), 0x1ff00);
      image.set(serialData.subarray(0, 20), 0x2c14);
      image.set(serialData.subarray(0, 20), 0x2e2a);
      image.set(serialData.subarray(40, 42), 0x2e26);
      image.set(serialData.subarray(76, 78), 0x2e28);
    }
    this.dummyImage = image;
  }

  // DumpFile_Closed: frees the loaded files in the original; a Uint8Array needs nothing.
  DumpFile_Closed(): void {}
}
