// @vitest-environment happy-dom
// Update Serial Info: the FixSerial dialog (dialogs/fixSerial.ts) and Form1's RepairSourceSerial (app/serial.ts),
// which CheckSourceSerialInfo and the Source serial box's double-click open. The images are synthetic.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { FixSerial } from '../../src/dialogs/fixSerial';
import { cString } from '../../src/firmware/slot';
import { fwSig7485_fb } from '../../src/generated/data/form1_data';
import { DialogResult, MessageBoxDefaultButton } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { stubMessageBoxes } from './helpers';
import { signatureImage } from './firmwareImages';

const picker = vi.hoisted(() => ({
  handle: null as unknown,
  options: [] as unknown[],
  written: null as Uint8Array | null,
}));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  saveFileDialog: (options: unknown) => {
    picker.options.push(options);
    return Promise.resolve(picker.handle);
  },
}));

/** A save picker's handle that keeps what is written. */
function fakeHandle(name: string, fail = false): unknown {
  return {
    name,
    createWritable: () => {
      if (fail) return Promise.reject(new Error('refused'));
      return Promise.resolve({
        write: (bytes: Uint8Array) => {
          picker.written = new Uint8Array(bytes);
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      });
    },
  };
}

let boxes: { text: string; caption: string }[];

beforeEach(() => {
  localStorage.clear();
  picker.handle = null;
  picker.options = [];
  picker.written = null;
  // No to the LT-Plus auto-load question a loaded stock Source brings.
  boxes = stubMessageBoxes((text) => (text.includes('auto-load') ? DialogResult.No : DialogResult.OK));
});

afterEach(async () => {
  // A dialog a failed test left open (Close finishes asynchronously).
  const open = Form.ActiveForm;
  if (open instanceof FixSerial) {
    open.Close();
    await vi.waitFor(() => expect(Form.ActiveForm).not.toBe(open));
  }
  vi.restoreAllMocks();
});

function text(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

function put(bytes: Uint8Array, at: number, value: string): void {
  for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i);
}

/** A serial block: cover at 0, H/W revision at 40 and 76, laser at 24, PCB lines at 44 and 54. */
function serialBlock(): Uint8Array {
  const serial = new Uint8Array(80).fill(0x20);
  put(serial, 0, 'D608CG83290200BCZ   ');
  put(serial, 24, '8G241076170514XX');
  put(serial, 40, 'A0');
  put(serial, 44, 'S4P8731000');
  put(serial, 54, '00240924');
  serial[62] = 0;
  serial[63] = 0;
  put(serial, 76, 'A1');
  return serial;
}

/** A dialog with its fields set and its Load run, as RepairSourceSerial leaves it. */
function loadedDialog(
  options: { type?: number; subtype?: number; keyOffset?: number; serial?: Uint8Array } = {},
) {
  const fix = new FixSerial();
  fix.serialData = (options.serial ?? serialBlock()).slice();
  fix.firmwareImage = new Uint8Array(0x40000).fill(0x11);
  fix.firmwareType = options.type ?? 4;
  fix.firmwareSubtype = options.subtype ?? 1;
  fix.driveKeyOffset = options.keyOffset ?? 0x1c000;
  fix.FixSerial_Load();
  return fix;
}

describe('FixSerial_Load', () => {
  it('shows the serial data in its boxes and enables OK', () => {
    const fix = loadedDialog();
    expect(fix.coverBarcodeTextBox.Text).toBe('D608CG83290200BCZ   ');
    expect(fix.laserBarcodeTextBox.Text).toBe('8G241076170514XX');
    expect(fix.pcbLine1TextBox.Text).toBe('S4P8731000');
    expect(fix.pcbLine2TextBox.Text).toBe('00240924');
    expect(fix.hwRevisionTextBox.Text).toBe('A0A1');
    expect(fix.okButton.Enabled).toBe(true);
    expect([
      fix.isCoverBarcodeValid,
      fix.isLaserBarcodeValid,
      fix.isPcbLine1Valid,
      fix.isPcbLine2Valid,
    ]).toEqual([true, true, true, true]);
  });

  it('shows ? for bytes that are not printable, upper-cases letters in the data, and leaves OK off for an erased serial', () => {
    const serial = new Uint8Array(80).fill(0xff);
    put(serial, 0, 'ab');
    const fix = loadedDialog({ serial });
    expect(fix.coverBarcodeTextBox.Text).toBe('AB' + '?'.repeat(18));
    expect(fix.serialData.subarray(0, 2)).toEqual(Uint8Array.of(0x41, 0x42));
    expect(fix.laserBarcodeTextBox.Text).toBe('?'.repeat(16));
    expect(fix.isLaserBarcodeValid).toBe(false);
    expect(fix.isPcbLine1Valid).toBe(false);
    expect(fix.isPcbLine2Valid).toBe(false);
    expect(fix.okButton.Enabled).toBe(false);
  });

  it("tests the laser's bytes for PCB line 1's validity, as the original does", () => {
    const serial = serialBlock();
    serial.fill(0xff, 44, 54);
    const fix = loadedDialog({ serial });
    expect(fix.pcbLine1TextBox.Text).toBe('?'.repeat(10));
    expect(fix.isPcbLine1Valid).toBe(true);
    expect(fix.okButton.Enabled).toBe(true);
  });

  it('pads the three bytes at 17 with spaces for a slim 9504 (type 5, subtype 1)', () => {
    const fix = loadedDialog({ type: 5, subtype: 1, serial: new Uint8Array(80).fill(0x30) });
    expect(fix.serialData.subarray(17, 20)).toEqual(Uint8Array.of(32, 32, 32));
    expect(fix.firmwareImage.subarray(0x1ff11, 0x1ff14)).toEqual(Uint8Array.of(32, 32, 32));
    expect(fix.firmwareImage[0x1ff10]).toBe(0x11);
    expect(fix.coverBarcodeTextBox.Text).toBe('0'.repeat(17) + '   ');
  });
});

describe('the Apply methods', () => {
  it('refuse a text of the wrong length, name it, and leave OK off', async () => {
    const fix = loadedDialog();
    fix.laserBarcodeTextBox.Text = '8G24';
    expect(fix.okButton.Enabled).toBe(false);
    await fix.ApplyLaserBarcode();
    fix.pcbLine1TextBox.Text = 'S4P';
    await fix.ApplyPcbBarcodeLine1();
    fix.pcbLine2TextBox.Text = '0024';
    await fix.ApplyPcbBarcodeLine2();
    fix.hwRevisionTextBox.Text = 'A0';
    await fix.ApplyHardwareRevision();
    fix.coverBarcodeTextBox.Text = 'D608';
    await fix.ApplyCoverBarcode();
    expect(boxes).toEqual([
      {
        text: 'Laser Barcode must be 16 chars 4 lines of\ne.g. [8G241076170514XX]',
        caption: 'Laser Barcode',
      },
      { text: 'PCB barcode first line must be 10 chars\ne.g. [S4P8731000]', caption: 'PCB barcode' },
      { text: 'PCB barcode second line must be 8 chars\ne.g. [00240924]', caption: 'PCB barcode' },
      { text: 'Rev must be 4 chars\ne.g. [A0A1]', caption: 'H/W Rev' },
      {
        text: 'Cover Barcode must be 20 chars ( 17 alpha-numeric and 3 spaces)\ne.g. [D608CG833907010F0___]',
        caption: 'Case Barcode',
      },
    ]);
    expect([
      fix.isLaserBarcodeValid,
      fix.isPcbLine1Valid,
      fix.isPcbLine2Valid,
      fix.isHwRevisionValid,
    ]).toEqual([false, false, false, false]);
    expect(fix.isCoverBarcodeValid).toBe(false);
    expect(fix.okButton.Enabled).toBe(false);
    // Nothing was written.
    expect(text(fix.serialData, 24, 16)).toBe('8G241076170514XX');
  });

  it('refuse characters other than letters, digits and spaces', async () => {
    const fix = loadedDialog();
    fix.laserBarcodeTextBox.Text = '8G24107617051-XX';
    await fix.ApplyLaserBarcode();
    fix.hwRevisionTextBox.Text = 'A0?1';
    await fix.ApplyHardwareRevision();
    fix.coverBarcodeTextBox.Text = 'D608CG83290200BC-   ';
    await fix.ApplyCoverBarcode();
    expect(boxes.map((b) => b.caption)).toEqual(['Laser Barcode', 'H/W Rev', 'Case Barcode']);
    // The cover's message has the second "..".
    expect(boxes[2]!.text).toBe(
      'Cover Barcode must be 20 chars.. ( 17 alpha-numeric and 3 spaces)\ne.g. [D608CG833907010F0___]',
    );
    expect(fix.okButton.Enabled).toBe(false);
  });

  it('write the typed texts into the serial data and the image, and show them upper-case', async () => {
    const fix = loadedDialog();
    fix.coverBarcodeTextBox.Text = 'x608cg83290200bcz   ';
    await fix.ApplyCoverBarcode();
    fix.hwRevisionTextBox.Text = 'b1c2';
    await fix.ApplyHardwareRevision();
    fix.pcbLine1TextBox.Text = 's4p8731999';
    await fix.ApplyPcbBarcodeLine1();
    fix.pcbLine2TextBox.Text = '00240999';
    await fix.ApplyPcbBarcodeLine2();
    expect(boxes).toEqual([]);
    expect(text(fix.serialData, 0, 20)).toBe('x608cg83290200bcz   '.toUpperCase());
    expect(text(fix.firmwareImage, 0x1ff00, 20)).toBe('x608cg83290200bcz   ');
    expect(text(fix.serialData, 40, 2) + text(fix.serialData, 76, 2)).toBe('b1c2'.toUpperCase());
    expect(text(fix.firmwareImage, 0x1ff28, 2)).toBe('b1');
    expect(text(fix.firmwareImage, 0x1ff4c, 2)).toBe('c2');
    expect(text(fix.serialData, 44, 10)).toBe('S4P8731999');
    expect(text(fix.firmwareImage, 0x1ff2c, 10)).toBe('s4p8731999');
    expect(text(fix.serialData, 54, 8)).toBe('00240999');
    expect(fix.firmwareImage.subarray(0x1ff36, 0x1ff40)).toEqual(
      Uint8Array.of(0x30, 0x30, 0x32, 0x34, 0x30, 0x39, 0x39, 0x39, 0, 0),
    );
    expect(fix.serialData.subarray(62, 64)).toEqual(Uint8Array.of(0, 0));
    expect(fix.coverBarcodeTextBox.Text).toBe('X608CG83290200BCZ   ');
    expect(fix.hwRevisionTextBox.Text).toBe('B1C2');
    expect(fix.pcbLine1TextBox.Text).toBe('S4P8731999');
    // The image's laser barcode is the typed text; the serial data's and the box's are upper-case.
    fix.laserBarcodeTextBox.Text = 'ab12cd34ef56gh78';
    await fix.ApplyLaserBarcode();
    expect(text(fix.firmwareImage, 0x1ff18, 16)).toBe('ab12cd34ef56gh78');
    expect(text(fix.serialData, 24, 16)).toBe('AB12CD34EF56GH78');
    expect(fix.laserBarcodeTextBox.Text).toBe('AB12CD34EF56GH78');
    // Each Apply leaves OK to the flags: all are valid again.
    expect(fix.okButton.Enabled).toBe(true);
  });

  it('copy the cover barcode and the H/W revision to the key sector copies of a drive key at 0xA030', async () => {
    const fix = loadedDialog({ keyOffset: 0xa030 });
    fix.coverBarcodeTextBox.Text = 'D608CG83290200BCZ   ';
    await fix.ApplyCoverBarcode();
    fix.hwRevisionTextBox.Text = 'A0A1';
    await fix.ApplyHardwareRevision();
    expect(text(fix.firmwareImage, 0x2e2a, 20)).toBe('D608CG83290200BCZ   ');
    expect(text(fix.firmwareImage, 0x2c14, 20)).toBe('D608CG83290200BCZ   ');
    expect(text(fix.firmwareImage, 0x2e26, 4)).toBe('A0A1');
    const other = loadedDialog();
    other.coverBarcodeTextBox.Text = 'D608CG83290200BCZ   ';
    await other.ApplyCoverBarcode();
    expect(other.firmwareImage[0x2e2a]).toBe(0x11);
  });

  it('editing a box turns OK off until it is applied', async () => {
    const fix = loadedDialog();
    expect(fix.okButton.Enabled).toBe(true);
    fix.pcbLine2TextBox.Text = '0024092';
    expect(fix.okButton.Enabled).toBe(false);
    fix.pcbLine2TextBox.Text = '00240924';
    await fix.pcbLine2TextBox_Leave();
    expect(fix.okButton.Enabled).toBe(true);
  });
});

/** A Source phat (type 4, subtype 1) with `serial` at 0x1FF00 and the Target's slot empty. */
async function phatSource(serial: Uint8Array = serialBlock()): Promise<Form1> {
  const form = new Form1();
  const image = signatureImage({ signature: fwSig7485_fb });
  image.set(serial, 0x1ff00);
  // The 12 bytes at 64 are blank in a dummy: 0xFF for a phat.
  image.fill(0x55, 0x1ff40, 0x1ff4c);
  expect(await form.LoadFirmwareBuffer('Lite-OFW.bin', 5, image)).toBe(1);
  expect([form.slotPointers[0]!.type, form.slotPointers[0]!.subtype]).toEqual([4, 1]);
  return form;
}

/** Starts RepairSourceSerial; resolves with the dialog once its Load has run, and the call's promise. */
async function openRepair(form: Form1): Promise<{ dialog: FixSerial; closed: Promise<void> }> {
  const closed = form.RepairSourceSerial();
  const dialog = await vi.waitFor(() => {
    const active = Form.ActiveForm;
    if (!(active instanceof FixSerial) || active.coverBarcodeTextBox.TextLength !== 20)
      throw new Error('not open');
    return active;
  });
  return { dialog, closed };
}

describe('RepairSourceSerial', () => {
  it('does nothing for a Source that is not a Lite-On', async () => {
    const form = new Form1();
    await form.RepairSourceSerial();
    expect(Form.ActiveForm).not.toBeInstanceOf(FixSerial);
    expect(form.logTextBox.Text).toBe('');
  });

  it('opens the dialog over a copy of the Source: blank bytes at 64 made 0xFF in the record and the image', async () => {
    const form = await phatSource();
    const { dialog, closed } = await openRepair(form);
    expect(dialog.firmwareType).toBe(4);
    expect(dialog.firmwareSubtype).toBe(1);
    expect(dialog.driveKeyOffset).toBe(form.slotPointers[0]!.keyOffset);
    expect(dialog.serialData.length).toBe(80);
    expect(dialog.firmwareImage.length).toBe(0x40000);
    expect(dialog.serialData.subarray(64, 76)).toEqual(new Uint8Array(12).fill(0xff));
    expect(form.slotData[0]!.image.subarray(0x1ff40, 0x1ff4c)).toEqual(new Uint8Array(12).fill(0xff));
    expect(form.slotPointers[0]!.serial.subarray(64, 76)).toEqual(new Uint8Array(12).fill(0xff));
    expect(dialog.okButton.Enabled).toBe(true);
    dialog.cancelDialogButton.PerformClick();
    await closed;
    // Cancel loads nothing.
    expect(form.logTextBox.Text).not.toContain('Loading Fixed Dummy.bin file');
  });

  it('OK saves the image as dummy_fixed.bin and loads it as the Source', async () => {
    const form = await phatSource();
    const { dialog, closed } = await openRepair(form);
    picker.handle = fakeHandle('fixed.bin');
    dialog.laserBarcodeTextBox.Text = 'ab12cd34ef56gh78';
    dialog.pcbLine1TextBox.Text = 'S4P8731000';
    dialog.hwRevisionTextBox.Text = 'B2C3';
    // The focus leaving each box applies it.
    await dialog.laserBarcodeTextBox_Leave();
    await dialog.pcbLine1TextBox_Leave();
    await dialog.hwRevisionTextBox_Leave();
    expect(dialog.okButton.Enabled).toBe(true);
    dialog.okButton.PerformClick();
    await closed;

    expect(picker.options).toEqual([
      { filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*', fileName: 'dummy_fixed.bin' },
    ]);
    expect(dialog.savedImagePath).toBe('fixed.bin');
    expect(picker.written?.length).toBe(0x40000);
    // Leaving the box put the upper-case text back in it, which OK applies again.
    expect(text(picker.written!, 0x1ff18, 16)).toBe('AB12CD34EF56GH78');
    expect(text(picker.written!, 0x1ff28, 2) + text(picker.written!, 0x1ff4c, 2)).toBe('B2C3');
    // The saved image is what was loaded as the Source.
    const source = form.slotPointers[0]!;
    expect(cString(source.fileName)).toBe('fixed.bin');
    expect(text(source.serial, 24, 16)).toBe('AB12CD34EF56GH78');
    expect(text(form.slotData[0]!.image, 0x1ff18, 16)).toBe('AB12CD34EF56GH78');
    expect(form.logTextBox.Text).toContain('\r\nLoading Fixed Dummy.bin file \r\n');
    expect(form.logTextBox.Text).toContain('Loading firmware from buffer\r\n');
    expect(boxes.map((b) => b.caption)).toEqual(['Loading Source']);
  });

  it('OK with the save dialog cancelled closes the dialog with Cancel and loads nothing', async () => {
    const form = await phatSource();
    const logBefore = form.logTextBox.Text.length;
    const { dialog, closed } = await openRepair(form);
    picker.handle = null;
    dialog.okButton.PerformClick();
    await closed;
    expect(dialog.DialogResult).toBe(DialogResult.Cancel);
    expect(picker.written).toBeNull();
    expect(form.logTextBox.Text.slice(logBefore)).toBe('');
  });

  it("OK when the file can't be written says so, and still loads the image (the dialog closes OK)", async () => {
    const form = await phatSource();
    const { dialog, closed } = await openRepair(form);
    picker.handle = fakeHandle('broken.bin', true);
    dialog.okButton.PerformClick();
    await closed;
    expect(boxes[0]).toEqual({ text: 'broken.bin', caption: "Can't open file" });
    expect(dialog.savedImagePath).toBe('broken.bin');
    expect(form.logTextBox.Text).toContain('Loading Fixed Dummy.bin file');
  });

  it('leaving a box with a bad text shows its message and keeps OK off', async () => {
    const form = await phatSource();
    const { dialog, closed } = await openRepair(form);
    dialog.hwRevisionTextBox.Text = 'A';
    await dialog.hwRevisionTextBox_Leave();
    expect(boxes).toEqual([{ text: 'Rev must be 4 chars\ne.g. [A0A1]', caption: 'H/W Rev' }]);
    expect(dialog.okButton.Enabled).toBe(false);
    dialog.okButton.PerformClick();
    expect(picker.options).toEqual([]);
    dialog.cancelDialogButton.PerformClick();
    await closed;
  });

  it('is what a double-click on the Source serial box runs', async () => {
    const form = await phatSource();
    const done = form.sourceSerialTextBox_DoubleClick();
    const dialog = await vi.waitFor(() => {
      const active = Form.ActiveForm;
      if (!(active instanceof FixSerial)) throw new Error('not open');
      return active;
    });
    dialog.cancelDialogButton.PerformClick();
    await done;
  });
});

describe('CheckSourceSerialInfo', () => {
  it('offers the repair for a Source with no barcodes, and Yes opens the dialog', async () => {
    const blank = new Uint8Array(80).fill(0xff);
    const form = new Form1();
    const image = signatureImage({ signature: fwSig7485_fb });
    image.set(blank, 0x1ff00);
    const answers: DialogResult[] = [DialogResult.Yes, DialogResult.Yes];
    const defaults: unknown[] = [];
    const { MessageBox } = await import('../../src/forms/messagebox');
    vi.mocked(MessageBox.Show).mockImplementation(
      (msg: string, caption?: string, _b?: unknown, _i?: unknown, d?: unknown) => {
        boxes.push({ text: msg, caption: caption ?? '' });
        defaults.push(d);
        return Promise.resolve(answers.shift() ?? DialogResult.No);
      },
    );
    const loading = form.LoadFirmwareBuffer('dummy.bin', 0, image);
    const dialog = await vi.waitFor(() => {
      const active = Form.ActiveForm;
      if (!(active instanceof FixSerial)) throw new Error('not open');
      return active;
    });
    expect(boxes.map((b) => b.caption)).toEqual(['Loading Dummy.bin', 'Loading Dummy.bin']);
    expect(boxes[1]!.text).toBe('Do you wish to repair the serial from drive barcodes ?\n');
    expect(defaults).toEqual([MessageBoxDefaultButton.Button2, MessageBoxDefaultButton.Button2]);
    // All 0xFF: the laser box can't be applied as is.
    expect(dialog.okButton.Enabled).toBe(false);
    dialog.cancelDialogButton.PerformClick();
    await loading;
  });
});
