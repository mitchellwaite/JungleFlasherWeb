// Update Serial Info (FixSerial.h): a Lite-On drive's cover and laser barcodes, PCB label and H/W revision, typed from
// the drive's labels and written into the 80-byte serial data and the image's copies of it. Form1's
// RepairSourceSerial (app/serial.ts) fills the public fields, shows it, and on OK loads the fixed image it saved.
//
// What a browser changes:
// - The SaveFileDialog is the browser's save picker (app/files.ts): `savedImagePath` is the picked file's name, the
//   only part of its path a page is given. A dialog the browser can't show, or the user cancels, is Cancel, as in
//   the original.
// - Dropped: the CBT hook (SetWindowsHookExA/UnhookWindowsHookEx) that centres each message box, and the
//   malloc/free of the strings Marshal::StringToHGlobalAnsi makes (each is a Uint8Array).
// - Not ported: HandleCoverBarcodeLeave, which no event hooks (the cover text box has no Leave handler, so its text
//   is applied only by OK).

import { saveFileDialog, writeFileHandle } from '../app/files';
import { FormOf } from '../forms/build';
import { DialogResult, MessageBoxButtons, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { FixSerial as design } from '../generated/ui';
import { toAnsi } from '../storage/folders';

/** memcmp(a, b, n) != 0 over two byte ranges. */
function differs(a: Uint8Array, b: Uint8Array, n: number): boolean {
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return true;
  return false;
}

const FF = new Uint8Array(18).fill(0xff);

export class FixSerial extends FormOf(design) {
  /** The 80-byte serial data (RepairSourceSerial's copy). */
  serialData: Uint8Array = new Uint8Array(80);
  /** The 256 KB image (RepairSourceSerial's copy), which OK writes the barcodes into and saves. */
  firmwareImage: Uint8Array = new Uint8Array(0x40000);
  driveKeyOffset = 0;
  firmwareType = 0;
  firmwareSubtype = 0;
  isCoverBarcodeValid = false;
  isLaserBarcodeValid = false;
  isPcbLine1Valid = false;
  isPcbLine2Valid = false;
  isHwRevisionValid = false;
  /** The file OK saved the image to. */
  savedImagePath = '';

  // ConvertBytesToText: printable ASCII as text, the rest '?'; the data's lower-case letters are made upper-case in
  // place.
  ConvertBytesToText(data: Uint8Array, length: number): string {
    let text = '';
    for (let i = 0; i < length; i++) {
      if (data[i]! >= 32 && data[i]! <= 126) {
        if (data[i]! >= 97 && data[i]! <= 122) data[i] = data[i]! - 32;
        text += String.fromCharCode(data[i]!);
      } else text += '?';
    }
    return text;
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

  // FixSerial_Load
  FixSerial_Load(): void {
    const serialData = this.serialData;
    const firmwareImage = this.firmwareImage;
    if (this.firmwareType === 5 && this.firmwareSubtype === 1) {
      serialData.fill(32, 17, 20);
      firmwareImage.fill(32, 0x1ff11, 0x1ff14);
    }
    this.coverBarcodeTextBox.Text = this.ConvertBytesToText(serialData, 20);
    this.isCoverBarcodeValid = true;
    this.laserBarcodeTextBox.Text = this.ConvertBytesToText(serialData.subarray(24), 16);
    // The original compares 18 bytes for the 16-character barcode, and the laser's bytes again for PCB line 1.
    this.isLaserBarcodeValid = differs(serialData.subarray(24), FF, 18);
    this.pcbLine1TextBox.Text = this.ConvertBytesToText(serialData.subarray(44), 10);
    this.isPcbLine1Valid = differs(serialData.subarray(24), FF, 10);
    this.pcbLine2TextBox.Text = this.ConvertBytesToText(serialData.subarray(54), 8);
    this.isPcbLine2Valid = differs(serialData.subarray(54), FF, 8);
    this.hwRevisionTextBox.Text =
      this.ConvertBytesToText(serialData.subarray(40), 2) +
      this.ConvertBytesToText(serialData.subarray(76), 2);
    this.isHwRevisionValid = true;
    this.UpdateOkButtonState();
  }

  // ApplyCoverBarcode
  async ApplyCoverBarcode(): Promise<void> {
    this.isCoverBarcodeValid = false;
    const input = this.coverBarcodeTextBox.Text;
    if (this.coverBarcodeTextBox.TextLength !== 20) {
      await MessageBox.Show(
        'Cover Barcode must be 20 chars ( 17 alpha-numeric and 3 spaces)' +
          '\n' +
          'e.g. [D608CG833907010F0___]',
        'Case Barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    const p = toAnsi(input);
    if (this.HasInvalidChars(p, 20)) {
      await MessageBox.Show(
        'Cover Barcode must be 20 chars.. ( 17 alpha-numeric and 3 spaces)' +
          '\n' +
          'e.g. [D608CG833907010F0___]',
        'Case Barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    this.serialData.set(p.subarray(0, 20), 0);
    this.firmwareImage.set(p.subarray(0, 20), 0x1ff00);
    if (this.driveKeyOffset === 0xa030) {
      this.firmwareImage.set(p.subarray(0, 20), 0x2e2a);
      this.firmwareImage.set(p.subarray(0, 20), 0x2c14);
    }
    this.okButton.Enabled = false;
    this.coverBarcodeTextBox.Clear();
    this.coverBarcodeTextBox.Text = this.ConvertBytesToText(this.serialData, 20);
    this.isCoverBarcodeValid = true;
    this.UpdateOkButtonState();
  }

  // ApplyHardwareRevision
  async ApplyHardwareRevision(): Promise<void> {
    this.isHwRevisionValid = false;
    const input = this.hwRevisionTextBox.Text;
    if (this.hwRevisionTextBox.TextLength !== 4) {
      await MessageBox.Show(
        'Rev must be 4 chars' + '\n' + 'e.g. [A0A1]',
        'H/W Rev',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    const p = toAnsi(input);
    if (this.HasInvalidChars(p, 4)) {
      await MessageBox.Show(
        'Rev must be 4 chars' + '\n' + 'e.g. [A0A1]',
        'H/W Rev',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    this.serialData.set(p.subarray(0, 2), 40);
    this.serialData.set(p.subarray(2, 4), 76);
    this.firmwareImage.set(p.subarray(0, 2), 0x1ff28);
    this.firmwareImage.set(p.subarray(2, 4), 0x1ff4c);
    if (this.driveKeyOffset === 0xa030) {
      this.firmwareImage.set(p.subarray(0, 2), 0x2e26);
      this.firmwareImage.set(p.subarray(2, 4), 0x2e28);
    }
    this.okButton.Enabled = false;
    this.hwRevisionTextBox.Clear();
    this.hwRevisionTextBox.Text =
      this.ConvertBytesToText(this.serialData.subarray(40), 2) +
      this.ConvertBytesToText(this.serialData.subarray(76), 2);
    this.isHwRevisionValid = true;
    this.UpdateOkButtonState();
  }

  // ApplyLaserBarcode
  async ApplyLaserBarcode(): Promise<void> {
    this.isLaserBarcodeValid = false;
    const input = this.laserBarcodeTextBox.Text;
    if (this.laserBarcodeTextBox.TextLength !== 16) {
      await MessageBox.Show(
        'Laser Barcode must be 16 chars 4 lines of' + '\n' + 'e.g. [8G241076170514XX]',
        'Laser Barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    const p = toAnsi(input);
    if (this.HasInvalidChars(p, 16)) {
      await MessageBox.Show(
        'Laser Barcode must be 16 chars 4 lines of' + '\n' + 'e.g. [8G241076170514XX]',
        'Laser Barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    // The image gets the typed text as it is, the serial data its upper-case form (ConvertBytesToText below).
    this.serialData.set(p.subarray(0, 16), 24);
    this.firmwareImage.set(p.subarray(0, 16), 0x1ff18);
    this.okButton.Enabled = false;
    this.laserBarcodeTextBox.Clear();
    this.laserBarcodeTextBox.Text = this.ConvertBytesToText(this.serialData.subarray(24), 16);
    this.isLaserBarcodeValid = true;
    this.UpdateOkButtonState();
  }

  // ApplyPcbBarcodeLine1
  async ApplyPcbBarcodeLine1(): Promise<void> {
    this.isPcbLine1Valid = false;
    const input = this.pcbLine1TextBox.Text;
    if (this.pcbLine1TextBox.TextLength !== 10) {
      await MessageBox.Show(
        'PCB barcode first line must be 10 chars' + '\n' + 'e.g. [S4P8731000]',
        'PCB barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    const p = toAnsi(input);
    if (this.HasInvalidChars(p, 10)) {
      await MessageBox.Show(
        'PCB barcode first line must be 10 chars' + '\n' + 'e.g. [S4P8731000]',
        'PCB barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    this.serialData.set(p.subarray(0, 10), 44);
    this.firmwareImage.set(p.subarray(0, 10), 0x1ff2c);
    this.okButton.Enabled = false;
    this.pcbLine1TextBox.Clear();
    this.pcbLine1TextBox.Text = this.ConvertBytesToText(this.serialData.subarray(44), 10);
    this.isPcbLine1Valid = true;
    this.UpdateOkButtonState();
  }

  // ApplyPcbBarcodeLine2
  async ApplyPcbBarcodeLine2(): Promise<void> {
    this.isPcbLine2Valid = false;
    const input = this.pcbLine2TextBox.Text;
    if (this.pcbLine2TextBox.TextLength !== 8) {
      await MessageBox.Show(
        'PCB barcode second line must be 8 chars' + '\n' + 'e.g. [00240924]',
        'PCB barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    const p = toAnsi(input);
    if (this.HasInvalidChars(p, 8)) {
      await MessageBox.Show(
        'PCB barcode second line must be 8 chars' + '\n' + 'e.g. [00240924]',
        'PCB barcode',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    this.serialData.set(p.subarray(0, 8), 54);
    this.serialData[62] = 0;
    this.serialData[63] = 0;
    this.firmwareImage.set(p.subarray(0, 8), 0x1ff36);
    this.firmwareImage[0x1ff3e] = 0;
    this.firmwareImage[0x1ff3f] = 0;
    this.okButton.Enabled = false;
    this.pcbLine2TextBox.Clear();
    this.pcbLine2TextBox.Text = this.ConvertBytesToText(this.serialData.subarray(54), 8);
    this.isPcbLine2Valid = true;
    this.UpdateOkButtonState();
  }

  // UpdateOkButtonState
  UpdateOkButtonState(): void {
    this.okButton.Enabled =
      this.isCoverBarcodeValid &&
      this.isLaserBarcodeValid &&
      this.isPcbLine1Valid &&
      this.isPcbLine2Valid &&
      this.isHwRevisionValid;
  }

  // laserBarcodeTextBox_Leave
  async laserBarcodeTextBox_Leave(): Promise<void> {
    await this.ApplyLaserBarcode();
  }

  // pcbLine1TextBox_Leave
  async pcbLine1TextBox_Leave(): Promise<void> {
    await this.ApplyPcbBarcodeLine1();
  }

  // pcbLine2TextBox_Leave
  async pcbLine2TextBox_Leave(): Promise<void> {
    await this.ApplyPcbBarcodeLine2();
  }

  // hwRevisionTextBox_Leave
  async hwRevisionTextBox_Leave(): Promise<void> {
    await this.ApplyHardwareRevision();
  }

  // okButton_Click: the five fields applied, then the 256 KB image saved. The button's DialogResult (OK) was set
  // before this runs, and the dialog closes when it has finished; a cancelled save dialog makes it Cancel.
  async okButton_Click(): Promise<void> {
    await this.ApplyCoverBarcode();
    await this.ApplyHardwareRevision();
    await this.ApplyLaserBarcode();
    await this.ApplyPcbBarcodeLine1();
    await this.ApplyPcbBarcodeLine2();
    if (this.firmwareType === 5 && this.firmwareSubtype === 1) {
      this.serialData.fill(0, 17, 20);
      this.firmwareImage.fill(0, 0x1ff11, 0x1ff14);
    }
    const handle = await saveFileDialog({
      filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
      fileName: 'dummy_fixed.bin',
    });
    if (handle) {
      this.savedImagePath = handle.name;
      if (!(await writeFileHandle(handle, this.firmwareImage.subarray(0, 0x40000)))) {
        await MessageBox.Show(handle.name, "Can't open file", MessageBoxButtons.OK);
        return;
      }
    } else this.DialogResult = DialogResult.Cancel;
  }

  // coverBarcodeTextBox_TextChanged
  coverBarcodeTextBox_TextChanged(): void {
    this.okButton.Enabled = false;
  }

  // pcbLine1TextBox_TextChanged
  pcbLine1TextBox_TextChanged(): void {
    this.okButton.Enabled = false;
  }

  // pcbLine2TextBox_TextChanged
  pcbLine2TextBox_TextChanged(): void {
    this.okButton.Enabled = false;
  }

  // hwRevisionTextBox_TextChanged
  hwRevisionTextBox_TextChanged(): void {
    this.okButton.Enabled = false;
  }

  // laserBarcodeTextBox_TextChanged
  laserBarcodeTextBox_TextChanged(): void {
    this.okButton.Enabled = false;
  }
}
