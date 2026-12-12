// Manual Spoof (FreeKey.h): the Target's drive key, the drive to spoof as and a Lite-On's barcode and H/W revision,
// typed or loaded from Key.bin and Inquiry.bin. Form1's manualSpoofingButton_Click (app/firmware.ts) fills the
// public fields, shows it, and on OK takes dvdKeyData, inquiryData, identifyData, driveFamily and driveModel.
//
// What a browser changes:
// - The OpenFileDialogs are the browser's file picker (app/files.ts): they start in the working folder when there
//   is one (useWorkingFolder, workingFolderHandle), and the text boxes show the picked file's name, the only part
//   of its path a page is given. Cancel is a null file.
// - fopen and fread on the picked file can't fail as they could on a path: a file that can't be read gives the
//   original's "Can't open file" box; the "should be N bytes" box after a short fread is the size check's.
// - Dropped: the CBT hook (SetWindowsHookExA/UnhookWindowsHookEx) that centres each message box, and the
//   malloc/free around the buffers (each is a Uint8Array of the original's size).
// - Not ported: HandleDriveKeyMouseEvent, which no event calls.
//
// freekey_arrays.inc is included by FreeKey_Load and by spoofDriveComboBox_SelectedIndexChanged as local arrays;
// here it is src/generated/data/freekey_arrays.ts, and only the second reads it.

import { FormOf } from '../forms/build';
import { MessageBoxButtons, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import {
  blk86,
  blk87,
  blk88,
  blk89,
  blk91,
  blk92,
  blk94,
  blk95,
  blk97,
  blk98,
  blk100,
  blk101,
  blk103,
  blk104,
  blk106,
  blk107,
  blk109,
  blk110,
  blk112,
  blk113,
  blk115,
  blk116,
  blk118,
  blk119,
  blk121,
  blk122,
  blk124,
  blk125,
  blk127,
  blk128,
  blk130,
  blk131,
} from '../generated/data/freekey_arrays';
import { FreeKey as design } from '../generated/ui';
import { openFileDialog } from '../app/files';

/** The spoof combo box's items, in FreeKey_Load's order (index 16 is " ", no spoof). */
const SPOOF_DRIVES = [
  'TSSTcorpDVD-ROM TS-H943Ams25',
  'TSSTcorpDVD-ROM TS-H943Ams28',
  'HL-DT-STDVD-ROM GDR3120L0032',
  'HL-DT-STDVD-ROM GDR3120L0036',
  'HL-DT-STDVD-ROM GDR3120L0040',
  'HL-DT-STDVD-ROM GDR3120L0046',
  'HL-DT-STDVD-ROM GDR3120L0047',
  'HL-DT-STDVD-ROM GDR3120L0058',
  'HL-DT-STDVD-ROM GDR3120L0059',
  'HL-DT-STDVD-ROM GDR3120L0078',
  'HL-DT-STDVD-ROM GDR3120L0079',
  'SATA    DVD-ROM         6243',
  'PBDS    VAD6038-64930C      ',
  'PLDS    DG-16D2S        7485',
  'PLDS    DG-16D2S        8385',
  'PLDS    DG-16D2S        9345',
  ' ',
] as const;

/**
 * spoofDriveComboBox_SelectedIndexChanged's branches for indexes 0 to 15: the INQUIRY (96 bytes) and IDENTIFY
 * (180 bytes) copied in, the label, the drive family and model, and whether it is a Lite-On (barcode group).
 */
const SPOOF_BRANCHES: readonly {
  inquiry: Uint8Array;
  identify: Uint8Array;
  family: number;
  model: number;
  liteon?: true;
}[] = [
  { inquiry: blk130, identify: blk131, family: 1, model: 1 },
  { inquiry: blk127, identify: blk128, family: 1, model: 2 },
  { inquiry: blk118, identify: blk119, family: 2, model: 1 },
  { inquiry: blk115, identify: blk116, family: 2, model: 2 },
  { inquiry: blk112, identify: blk113, family: 2, model: 3 },
  { inquiry: blk109, identify: blk110, family: 2, model: 4 },
  { inquiry: blk106, identify: blk107, family: 2, model: 5 },
  { inquiry: blk103, identify: blk104, family: 2, model: 6 },
  { inquiry: blk100, identify: blk101, family: 2, model: 7 },
  { inquiry: blk97, identify: blk98, family: 2, model: 8 },
  { inquiry: blk94, identify: blk95, family: 2, model: 12 },
  { inquiry: blk124, identify: blk125, family: 3, model: 1 },
  { inquiry: blk121, identify: blk122, family: 3, model: 2 },
  { inquiry: blk92, identify: blk91, family: 4, model: 1, liteon: true },
  { inquiry: blk89, identify: blk88, family: 4, model: 2, liteon: true },
  { inquiry: blk87, identify: blk86, family: 4, model: 4, liteon: true },
];

/**
 * FreeKey_Load's names for a family and model: currentDriveLabel's (keyFamily), which spoofedAsLabel's
 * (driveFamily) share except for the Hitachi, whose 0078 and 0079 the Load sets itself.
 */
function driveName(family: number, model: number): string | null {
  if (family === 1) {
    if (model === 1) return 'TSSTcorpDVD-ROM TS-H943Ams25';
    if (model === 2) return 'TSSTcorpDVD-ROM TS-H943Ams28';
  } else if (family === 2) {
    if (model >= 1 && model <= 7) return SPOOF_DRIVES[model + 1]!;
    if (model >= 8 && model <= 11) return 'HL-DT-STDVD-ROM GDR3120L0078';
    if (model >= 12 && model <= 15) return 'HL-DT-STDVD-ROM GDR3120L0079';
  } else if (family === 3) {
    if (model === 1) return 'SATA    DVD-ROM         6243';
    if (model === 2) return 'PBDS    VAD6038-64930C      ';
  } else if (family === 4) {
    if (model === 1) return 'PLDS    DG-16D2S        7485';
    if (model === 2 || model === 3) return 'PLDS    DG-16D2S        8385';
    if (model === 4) return 'PLDS    DG-16D2S        9345';
  }
  return null;
}

/** The bytes of a typed text, as Marshal::StringToHGlobalAnsi gives them (a character above 0xFF becomes '?'). */
function ansiBytes(text: string, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length && i < text.length; i++) {
    const c = text.charCodeAt(i);
    bytes[i] = c <= 0xff ? c : 0x3f;
  }
  return bytes;
}

export class FreeKey extends FormOf(design) {
  // The fields Form1 sets and reads (FreeKey.h's public members).
  dvdKeyData: Uint8Array = new Uint8Array(16);
  inquiryData: Uint8Array = new Uint8Array(96);
  identifyData: Uint8Array = new Uint8Array(0xb4);
  liteonBarcode: Uint8Array | null = null;
  hwRevision: Uint8Array | null = null;
  /** The Target's family and model (currentDriveLabel). */
  keyFamily = 0;
  keyModel = 0;
  /** The family and model to spoof as (spoofedAsLabel, spoofDriveComboBox). */
  driveFamily = 0;
  driveModel = 0;
  ok0 = false;
  ok1 = false;
  ok2 = false;
  ok3 = false;
  useWorkingFolder = false;
  workingFolder = '';
  /** The folder behind workingFolder, where the file pickers start. */
  workingFolderHandle: FileSystemDirectoryHandle | null = null;
  lastSourceName = '';

  // FreeKey_Load
  FreeKey_Load(): void {
    for (const name of SPOOF_DRIVES) this.spoofDriveComboBox.Items.Add(name);
    this.liteonBarcodeGroupBox.Enabled = false;

    if (this.driveFamily === 1) {
      this.spoofDriveComboBox.SelectedIndex = this.driveModel - 1;
      if (this.driveModel === 1 || this.driveModel === 2)
        this.spoofedAsLabel.Text = driveName(1, this.driveModel)!;
    } else if (this.driveFamily === 2) {
      this.spoofDriveComboBox.SelectedIndex = this.driveModel + 1;
      if (this.driveModel >= 1 && this.driveModel <= 7)
        this.spoofedAsLabel.Text = driveName(2, this.driveModel)!;
      else if (this.driveModel > 7 && this.driveModel < 12) {
        this.spoofedAsLabel.Text = 'HL-DT-STDVD-ROM GDR3120L0078';
        this.spoofDriveComboBox.SelectedIndex = 9;
      } else if (this.driveModel > 11) {
        this.spoofedAsLabel.Text = 'HL-DT-STDVD-ROM GDR3120L0079';
        this.spoofDriveComboBox.SelectedIndex = 10;
      }
    } else if (this.driveFamily === 3) {
      this.spoofDriveComboBox.SelectedIndex = this.driveModel + 10;
      if (this.driveModel === 1 || this.driveModel === 2)
        this.spoofedAsLabel.Text = driveName(3, this.driveModel)!;
    } else if (this.driveFamily === 4) {
      this.liteonBarcodeGroupBox.Enabled = true;
      if (this.driveModel < 3) this.spoofDriveComboBox.SelectedIndex = this.driveModel + 12;
      if (this.driveModel > 2) this.spoofDriveComboBox.SelectedIndex = this.driveModel + 11;
      const name = driveName(4, this.driveModel);
      if (name !== null) this.spoofedAsLabel.Text = name;
    }

    if (this.keyFamily === 4) this.liteonBarcodeGroupBox.Enabled = false;
    if (this.keyFamily >= 1 && this.keyFamily <= 4) {
      const name = driveName(this.keyFamily, this.keyModel);
      if (name !== null) this.currentDriveLabel.Text = name;
    }

    this.ok0 = true;
    this.ok3 = true;
    this.ok1 = true;
    this.ok2 = true;
    this.UpdateButton();
  }

  // loadKeyButton_Click
  async loadKeyButton_Click(): Promise<void> {
    this.ok0 = false;
    const opened = await openFileDialog(
      'Key file (*.bin)|*.bin|All Files (*.*)|*.*',
      this.useWorkingFolder ? this.workingFolderHandle : null,
    );
    if (!opened) return;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await opened.file.arrayBuffer());
    } catch {
      await MessageBox.Show(opened.file.name, "Can't open file", MessageBoxButtons.OK);
      this.keyFileTextBox.Text = '';
      this.ok0 = false;
      return;
    }
    if (bytes.length !== 16) {
      await MessageBox.Show('Key file should be 16 bytes', 'Loading File', MessageBoxButtons.OK);
      this.keyFileTextBox.Text = '';
      this.ok0 = false;
      return;
    }
    this.okButton.Enabled = true;
    this.keyFileTextBox.Text = opened.file.name;
    this.dvdKeyData = bytes.slice(0, 16);
    this.driveKeyTextBox.Clear();
    this.driveKeyTextBox.Text = this.FormatHexText(this.dvdKeyData, 16, 0);
    this.lastSourceName = opened.file.name;
    this.ok0 = true;
    this.UpdateButton();
  }

  // UpdateButton (method_0)
  UpdateButton(): void {
    this.okButton.Enabled = this.ok0 && this.ok3 && this.ok1 && this.ok2;
  }

  // ParseHexString: the hex digits of `hex`, from its end, into `dest`; 1 if a character is not a hex digit.
  ParseHexString(dest: Uint8Array, hex: string, length: number): number {
    dest.fill(0, 0, length);
    const last = hex.length - 1;
    for (let i = last; i >= 0; i--) {
      const c = hex.charCodeAt(i);
      let val: number;
      if (c >= 48 && c <= 57) val = c - 48;
      else if (c >= 97 && c <= 102) val = c - 96 + 9;
      else if (c >= 65 && c <= 70) val = c - 64 + 9;
      else return 1;
      let n = last - i;
      if (n & 1) val = (val << 4) & 0xff;
      n = n >> 1;
      if (n >= length || n < 0) break;
      dest[n] = dest[n]! | val;
    }
    return 0;
  }

  // FormatAsciiText: FreeKey's own, which upper-cases the data's letters in place (Form1's doesn't).
  FormatAsciiText(data: Uint8Array, length: number): string {
    let text = '';
    for (let i = 0; i < length; i++) {
      if (data[i]! >= 32 && data[i]! <= 126) {
        if (data[i]! >= 97 && data[i]! <= 122) data[i] = data[i]! - 32;
        text += String.fromCharCode(data[i]!);
      } else text += ' ';
    }
    return text;
  }

  // FormatHexText
  FormatHexText(data: Uint8Array, length: number, _offset: number): string {
    let text = '';
    for (let i = 0; i < length; i++) text += (data[i] ?? 0).toString(16).toUpperCase().padStart(2, '0');
    return text;
  }

  // driveKeyTextBox_KeyPress
  driveKeyTextBox_KeyPress(): void {
    this.okButton.Enabled = false;
    this.checkKeyButton.Enabled = true;
  }

  // checkKeyButton_Click
  async checkKeyButton_Click(): Promise<void> {
    await this.ApplyTypedDriveKey();
  }

  // ApplyTypedDriveKey
  async ApplyTypedDriveKey(): Promise<void> {
    const key = new Uint8Array(16);
    const val = new Uint8Array(1);
    this.ok0 = false;
    const text = this.driveKeyTextBox.Text;
    if (this.driveKeyTextBox.TextLength !== 32) {
      await MessageBox.Show(
        'Key must be 16 Bytes (32 chars)',
        'Edit DVD key',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    for (let i = 0; i < 32; i += 2) {
      // Marshal::StringToHGlobalAnsi: a character outside ANSI becomes '?', which is not a hex digit.
      const hexByte = String.fromCharCode(...ansiBytes(text.substring(i, i + 2), 2));
      if (this.ParseHexString(val, hexByte, 2)) {
        await MessageBox.Show(
          'Key must be Hexdecimal, [0 - 9, A - F]',
          'Edit DVD key',
          MessageBoxButtons.OK,
          MessageBoxIcon.Hand,
        );
        return;
      }
      key[i / 2] = val[0]!;
    }
    // The original's empty-text branch ("Typed Key") follows the 32-character check, so it can't run; it is left out.
    this.dvdKeyData = key;
    this.okButton.Enabled = true;
    this.checkKeyButton.Enabled = false;
    this.driveKeyTextBox.Clear();
    this.driveKeyTextBox.Text = this.FormatHexText(this.dvdKeyData, 16, 0);
    this.ok0 = true;
    this.UpdateButton();
  }

  // HasInvalidChars: 1 if a byte is not a space, a digit or a letter.
  HasInvalidChars(data: Uint8Array, length: number): number {
    for (let i = 0; i < length; i++) {
      const c = data[i]!;
      if (c === 32) continue;
      if (c >= 48 && c <= 57) continue;
      if (c >= 97 && c <= 122) continue;
      if (c >= 65 && c <= 90) continue;
      return 1;
    }
    return 0;
  }

  // spoofDriveComboBox_SelectedIndexChanged
  async spoofDriveComboBox_SelectedIndexChanged(): Promise<void> {
    if (!this.osigGroupBox.Enabled) this.Text = 'Set Hitachi Drive Key';
    if (!this.driveKeyGroupBox.Enabled) this.Text = 'Set Hitachi ID-Strings';
    this.ok3 = true;
    this.ok1 = true;
    this.ok2 = true;
    this.UpdateButton();
    this.liteonBarcodeGroupBox.Enabled = false;
    const index = this.spoofDriveComboBox.SelectedIndex;
    const branch = SPOOF_BRANCHES[index];
    if (branch) {
      this.inquiryData.set(branch.inquiry.subarray(0, 96));
      this.identifyData.set(branch.identify.subarray(0, 180));
      this.spoofedAsLabel.Text = SPOOF_DRIVES[index]!;
      if (branch.liteon) {
        this.liteonBarcodeGroupBox.Enabled = true;
        this.ok1 = false;
        this.ok2 = false;
        await this.ApplyLiteonBarcode();
        await this.ApplyHardwareRevision();
      }
      this.driveFamily = branch.family;
      this.driveModel = branch.model;
    } else if (index === 16) {
      this.spoofedAsLabel.Text = '';
      this.driveFamily = this.keyFamily;
      this.driveModel = this.keyModel;
    } else {
      this.ok3 = false;
      this.ok2 = false;
    }
    this.UpdateButton();
    if (this.keyFamily === 4) this.liteonBarcodeGroupBox.Enabled = false;
    if (this.keyFamily === 4 && this.driveFamily === 4 && this.keyModel !== this.driveModel) {
      this.spoofDriveComboBox.SelectedIndex = 16;
      this.spoofedAsLabel.Text = '';
      await MessageBox.Show(
        'Cross spoofing between versions of Lite-On encrypted' +
          '\n' +
          'iXtreme is not supported.' +
          '\n\n' +
          'Please load correct version.',
        'Spoofing iXtreme',
        MessageBoxButtons.OK,
        MessageBoxIcon.Error,
      );
    }
    if (this.keyFamily === this.driveFamily && this.keyModel === this.driveModel) {
      this.spoofDriveComboBox.SelectedIndex = 16;
      this.spoofedAsLabel.Text = '';
    }
  }

  // driveKeyTextBox_TextChanged
  driveKeyTextBox_TextChanged(): void {
    this.ok0 = false;
    this.UpdateButton();
  }

  // loadInquiryButton_Click
  async loadInquiryButton_Click(): Promise<void> {
    this.ok1 = false;
    const opened = await openFileDialog(
      'Inquiry file (*.bin)|*.bin|All Files (*.*)|*.*',
      this.useWorkingFolder ? this.workingFolderHandle : null,
    );
    if (!opened) return;
    let inquiry: Uint8Array;
    try {
      inquiry = new Uint8Array(await opened.file.arrayBuffer());
    } catch {
      await MessageBox.Show(opened.file.name, "Can't open file", MessageBoxButtons.OK);
      // The original clears the key file's box and ok0 here, not the Inquiry's.
      this.keyFileTextBox.Text = '';
      this.ok0 = false;
      return;
    }
    if (inquiry.length !== 96) {
      await MessageBox.Show('Inquiry file should be 96 bytes', 'Loading File', MessageBoxButtons.OK);
      this.inquiryFileTextBox.Text = '';
      this.ok1 = false;
      return;
    }
    this.inquiryFileTextBox.Text = opened.file.name;
    this.liteonBarcode = new Uint8Array(20).fill(32);
    this.liteonBarcode.set(inquiry.subarray(42, 62));
    this.inquiryData.set(this.liteonBarcode, 42);
    this.identifyData.set(this.liteonBarcode, 20);
    this.hwRevision = new Uint8Array(4).fill(32);
    this.hwRevision.set(inquiry.subarray(38, 42));
    this.inquiryData.set(this.hwRevision, 38);
    this.liteonBarcodeTextBox.Clear();
    this.liteonBarcodeTextBox.Text = this.FormatAsciiText(this.liteonBarcode, 20);
    this.hwRevisionTextBox.Clear();
    this.hwRevisionTextBox.Text = this.FormatAsciiText(this.hwRevision, 4);
    this.lastSourceName = opened.file.name;
    this.ok1 = true;
    this.ok2 = true;
    this.UpdateButton();
  }

  // checkBarcodeButton_Click
  async checkBarcodeButton_Click(): Promise<void> {
    await this.ApplyLiteonBarcode();
    await this.ApplyHardwareRevision();
  }

  // ApplyLiteonBarcode
  async ApplyLiteonBarcode(): Promise<void> {
    this.ok1 = false;
    const text = this.liteonBarcodeTextBox.Text;
    if (this.liteonBarcodeTextBox.TextLength !== 20) {
      await MessageBox.Show(
        'Cover Barcode must be 20 chars ( 17 alpha-numeric and 3 spaces)' +
          '\n' +
          'e.g. [D608CG833907010F0___]',
        'Edit Drive Barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    const barcode = ansiBytes(text, 20);
    if (this.HasInvalidChars(barcode, 20)) {
      await MessageBox.Show(
        'Cover Barcode must be 20 chars.. ( 17 alpha-numeric and 3 spaces)' +
          '\n' +
          'e.g. [D608CG833907010F0___]',
        'Edit Drive Barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    // The original's empty-text branch ("Typed Key") follows the 20-character check, so it can't run; it is left out.
    this.liteonBarcode = barcode.slice();
    this.inquiryData.set(this.liteonBarcode, 42);
    this.identifyData.set(this.liteonBarcode, 20);
    this.checkBarcodeButton.Enabled = false;
    this.liteonBarcodeTextBox.Clear();
    this.liteonBarcodeTextBox.Text = this.FormatAsciiText(this.liteonBarcode, 20);
    this.ok1 = true;
    this.UpdateButton();
  }

  // ApplyHardwareRevision
  async ApplyHardwareRevision(): Promise<void> {
    this.ok2 = false;
    const text = this.hwRevisionTextBox.Text;
    if (this.hwRevisionTextBox.TextLength !== 4) {
      await MessageBox.Show(
        'H/W rev is 4 charachers' + '\n' + 'e.g. [A0A1]',
        'Edit Drive Barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    const rev = ansiBytes(text, 4);
    if (this.HasInvalidChars(rev, 4)) {
      await MessageBox.Show(
        'H/W rev is 4 charachers' + '\n' + 'e.g. [A0A1]',
        'Edit H/W Rev',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    // The original's empty-text branch ("Typed Key") follows the 4-character check, so it can't run; it is left out.
    this.hwRevision = rev.slice();
    this.inquiryData.set(rev, 38);
    this.checkBarcodeButton.Enabled = false;
    this.hwRevisionTextBox.Clear();
    this.hwRevisionTextBox.Text = this.FormatAsciiText(rev, 4);
    this.ok2 = true;
    this.UpdateButton();
  }

  // liteonBarcodeTextBox_KeyPress
  liteonBarcodeTextBox_KeyPress(): void {
    this.okButton.Enabled = false;
    this.checkBarcodeButton.Enabled = true;
  }

  // hwRevisionTextBox_KeyPress
  hwRevisionTextBox_KeyPress(): void {
    this.okButton.Enabled = false;
    this.checkBarcodeButton.Enabled = true;
  }

  // driveKeyTextBox_Leave
  async driveKeyTextBox_Leave(): Promise<void> {
    await this.ApplyTypedDriveKey();
  }

  // liteonBarcodeTextBox_Leave
  async liteonBarcodeTextBox_Leave(): Promise<void> {
    await this.ApplyLiteonBarcode();
  }

  // hwRevisionTextBox_Leave
  async hwRevisionTextBox_Leave(): Promise<void> {
    await this.ApplyHardwareRevision();
  }

  // okButton_Click: empty in the original (the button's DialogResult closes the dialog).
  okButton_Click(): void {}
}
