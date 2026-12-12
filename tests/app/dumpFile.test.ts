// @vitest-environment happy-dom
// Load DVDKey Extracts (DumpFile): the dialog's Load box, its four file pickers and the dummy image OK builds. The
// files are synthetic patterns made here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DumpFile } from '../../src/dialogs/dumpFile';
import {
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { MessageBox } from '../../src/forms/messagebox';

const picker = vi.hoisted(() => ({ next: [] as unknown[], calls: [] as unknown[][] }));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  openFileDialog: (...args: unknown[]) => {
    picker.calls.push(args);
    return Promise.resolve(picker.next.shift() ?? null);
  },
}));

interface Shown {
  text: string;
  caption: string;
  buttons: unknown;
  icon: unknown;
  defaultButton: unknown;
}
let shown: Shown[];
let answer: DialogResult;

beforeEach(() => {
  picker.next = [];
  picker.calls = [];
  shown = [];
  answer = DialogResult.Yes;
  vi.spyOn(MessageBox, 'Show').mockImplementation(
    (text: string, caption?: string, buttons?: unknown, icon?: unknown, defaultButton?: unknown) => {
      shown.push({ text, caption: caption ?? '', buttons, icon, defaultButton });
      return Promise.resolve(answer);
    },
  );
});

afterEach(async () => {
  const open = Form.ActiveForm;
  if (open instanceof DumpFile) {
    open.Close();
    await vi.waitFor(() => expect(Form.ActiveForm).not.toBe(open));
  }
  vi.restoreAllMocks();
});

/** A picked file, as openFileDialog returns it. */
function pick(name: string, bytes: Uint8Array): void {
  picker.next.push({ file: new File([new Uint8Array(bytes)], name), handle: {} });
}

const counter = (a: number, length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, i) => (a + i * 3) & 0xff);

/** A key, an INQUIRY and an IDENTIFY the dialog accepts, and a serial block. */
function keyFile(): Uint8Array {
  return counter(0x40, 16);
}
function inquiryFile(): Uint8Array {
  const data = counter(0x20, 96);
  data.set([5, 0x80, 0, 0x32], 0);
  data[5] = 0;
  data[6] = 0;
  return data;
}
function identifyFile(): Uint8Array {
  const data = counter(0x31, 512);
  data.set([0xc0, 0x85, 0, 0, 0, 0], 0);
  return data;
}
function serialFile(): Uint8Array {
  return counter(0x70, 80);
}

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** The dialog, with its Load box answered, once Load has run. */
async function opened(): Promise<{ dialog: DumpFile; result: Promise<DialogResult> }> {
  const dialog = new DumpFile();
  const result = dialog.ShowDialog(null);
  await vi.waitFor(() => expect(shown.length).toBeGreaterThan(0));
  await vi.waitFor(() => expect(Form.ActiveForm).toBe(dialog));
  return { dialog, result };
}

async function loadAll(dialog: DumpFile, serial = false): Promise<void> {
  pick('Key.bin', keyFile());
  await dialog.browseKeyButton_Click();
  pick('Inquiry.bin', inquiryFile());
  await dialog.browseInquiryButton_Click();
  pick('Identify.bin', identifyFile());
  await dialog.browseIdentifyButton_Click();
  if (serial) {
    pick('Serial.bin', serialFile());
    await dialog.browseSerialButton_Click();
  }
}

describe('DumpFile_Load', () => {
  it('asks whether to go on, with the original text, Hand icon and No as the default', async () => {
    const { dialog } = await opened();
    expect(shown).toEqual([
      {
        text:
          'You are about to generate a Dummy.bin from previously     \n' +
          'dumped files. This is intended for Legacy support only \n' +
          'and creating a Dummy.bin in this way will mean \n' +
          'certain drive specific info will be missing!\n' +
          'Only use this method if the drive is no longer available.\n\n' +
          'If possible you should re-extract your drive info with the\n' +
          'latest tools..\n' +
          '        1. JungleFlasher, this tool - DVDKey32 Tab\n' +
          '        2. Dosflash 1.7+\n' +
          '        3. DVDKey32 0.7+\n' +
          'Do you wish to proceed anyway ?\n',
        caption: 'Load from dump files',
        buttons: MessageBoxButtons.YesNo,
        icon: MessageBoxIcon.Hand,
        defaultButton: MessageBoxDefaultButton.Button2,
      },
    ]);
    expect(Form.ActiveForm).toBe(dialog);
    expect(dialog.okButton.Enabled).toBe(false);
    expect(dialog.Text).toBe('Load DVDKey Extracts');
  });

  it('No closes the dialog with Cancel', async () => {
    answer = DialogResult.No;
    const dialog = new DumpFile();
    expect(await dialog.ShowDialog(null)).toBe(DialogResult.Cancel);
    expect(shown).toHaveLength(1);
  });
});

describe('the Browse buttons', () => {
  it('OK is enabled once Key.bin, Inquiry.bin and Identify.bin are loaded; Serial.bin is optional', async () => {
    const dialog = new DumpFile();
    pick('Key.bin', keyFile());
    await dialog.browseKeyButton_Click();
    expect(dialog.keyFileTextBox.Text).toBe('Key.bin');
    expect(dialog.isKeyLoaded).toBe(true);
    expect(dialog.okButton.Enabled).toBe(false);
    pick('Inquiry.bin', inquiryFile());
    await dialog.browseInquiryButton_Click();
    expect(dialog.inquiryFileTextBox.Text).toBe('Inquiry.bin');
    expect(dialog.okButton.Enabled).toBe(false);
    pick('Identify.bin', identifyFile());
    await dialog.browseIdentifyButton_Click();
    expect(dialog.identifyFileTextBox.Text).toBe('Identify.bin');
    expect(dialog.okButton.Enabled).toBe(true);
    expect(dialog.isSerialLoaded).toBe(false);
    pick('Serial.bin', serialFile());
    await dialog.browseSerialButton_Click();
    expect(dialog.serialFileTextBox.Text).toBe('Serial.bin');
    expect(dialog.isSerialLoaded).toBe(true);
    expect(dialog.okButton.Enabled).toBe(true);
    expect(shown).toEqual([]);
  });

  it('the pickers have the original filters and start in the working folder only when it is used', async () => {
    const dialog = new DumpFile();
    const folder = {} as FileSystemDirectoryHandle;
    dialog.workingFolderHandle = folder;
    await dialog.browseKeyButton_Click();
    dialog.useWorkingFolder = true;
    await dialog.browseInquiryButton_Click();
    await dialog.browseIdentifyButton_Click();
    await dialog.browseSerialButton_Click();
    expect(picker.calls).toEqual([
      ['Key file (*.bin)|*.bin|All Files (*.*)|*.*', null],
      ['Inquiry file (*.bin)|*.bin|All Files (*.*)|*.*', folder],
      ['Identify file (*.bin)|*.bin|All Files (*.*)|*.*', folder],
      ['Serial file (*.bin)|*.bin|All Files (*.*)|*.*', folder],
    ]);
  });

  it('a cancelled picker loads nothing and leaves the text, but forgets that the file was loaded', async () => {
    const dialog = new DumpFile();
    await loadAll(dialog);
    expect(dialog.okButton.Enabled).toBe(true);
    await dialog.browseKeyButton_Click(); // cancelled: the picker has no file queued
    expect(dialog.isKeyLoaded).toBe(false);
    expect(dialog.keyFileTextBox.Text).toBe('Key.bin');
    // The original's OK button stays enabled (the text didn't change), but its OK builds nothing.
    expect(dialog.okButton.Enabled).toBe(true);
    dialog.okButton_Click();
    expect(dialog.dummyImage).toBeNull();
    expect(shown).toEqual([]);
  });

  it.each([
    ['browseKeyButton_Click', 'keyFileTextBox', 'Key.bin', 15, 'Key file should be 16 bytes'],
    ['browseInquiryButton_Click', 'inquiryFileTextBox', 'Inquiry.bin', 97, 'Inquiry file should be 96 bytes'],
    [
      'browseIdentifyButton_Click',
      'identifyFileTextBox',
      'Identify.bin',
      180,
      'Identify file should be 512 bytes',
    ],
    ['browseSerialButton_Click', 'serialFileTextBox', 'Serial.bin', 79, 'Serial file should be 80 bytes'],
  ] as const)(
    '%s with a file of the wrong size says so and clears the text',
    async (method, box, name, size, text) => {
      const dialog = new DumpFile();
      await loadAll(dialog, true);
      pick(name, counter(1, size));
      await dialog[method]();
      expect(shown).toEqual([
        {
          text,
          caption: 'Loading File',
          buttons: MessageBoxButtons.OK,
          icon: undefined,
          defaultButton: undefined,
        },
      ]);
      expect(dialog[box].Text).toBe('');
      expect(dialog.okButton.Enabled).toBe(method === 'browseSerialButton_Click');
    },
  );

  it('a file that can not be read gives "Can\'t open file" with its name', async () => {
    const dialog = new DumpFile();
    const file = new File([new Uint8Array(16)], 'Key.bin');
    vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('denied'));
    picker.next.push({ file, handle: {} });
    await dialog.browseKeyButton_Click();
    expect(shown.map((b) => [b.text, b.caption])).toEqual([['Key.bin', "Can't open file"]]);
    expect(dialog.isKeyLoaded).toBe(false);
    expect(dialog.keyFileTextBox.Text).toBe('');
  });

  it('an INQUIRY that is not a CD-ROM INQUIRY is "invalid"', async () => {
    const dialog = new DumpFile();
    for (const [index, value] of [
      [0, 0],
      [1, 0],
      [3, 2],
      [5, 1],
      [6, 1],
    ] as const) {
      shown.length = 0;
      const data = inquiryFile();
      data[index] = value;
      pick('Inquiry.bin', data);
      await dialog.browseInquiryButton_Click();
      expect(shown).toEqual([
        {
          text: 'Inquiry file is invalid!',
          caption: 'Loading File',
          buttons: MessageBoxButtons.OK,
          icon: undefined,
          defaultButton: undefined,
        },
      ]);
      expect(dialog.isInquiryLoaded).toBe(false);
      expect(dialog.inquiryFileTextBox.Text).toBe('');
    }
  });

  it('an IDENTIFY that does not begin C0 85 00 00 00 00 is "invalid"', async () => {
    const dialog = new DumpFile();
    for (let index = 0; index < 6; index++) {
      shown.length = 0;
      const data = identifyFile();
      data[index] = data[index]! ^ 0x01;
      pick('Identify.bin', data);
      await dialog.browseIdentifyButton_Click();
      expect(shown.map((b) => b.text)).toEqual(['Identify file is invalid!']);
      expect(dialog.isIdentifyLoaded).toBe(false);
    }
  });

  it('a bad file after a good one disables OK', async () => {
    const dialog = new DumpFile();
    await loadAll(dialog);
    expect(dialog.okButton.Enabled).toBe(true);
    pick('Identify.bin', counter(1, 512));
    await dialog.browseIdentifyButton_Click();
    expect(dialog.okButton.Enabled).toBe(false);
    expect(dialog.identifyFileTextBox.Text).toBe('');
  });
});

describe('OK', () => {
  it('builds the dummy image from the three files and closes with OK', async () => {
    const { dialog, result } = await opened();
    await loadAll(dialog);
    expect(dialog.dummyImage).toBeNull();
    dialog.okButton.PerformClick();
    expect(await result).toBe(DialogResult.OK);

    const image = dialog.dummyImage!;
    const key = keyFile();
    const inquiry = inquiryFile();
    const identify = identifyFile();
    expect(image.length).toBe(0x40000);
    // IDENTIFY with the words 23 to 46 byte-swapped (bytes 46 to 93), at 0x2C00; INQUIRY at 0x2E00.
    const swapped = identify.slice();
    for (let i = 46; i < 93; i += 2) {
      swapped[i] = identify[i + 1]!;
      swapped[i + 1] = identify[i]!;
    }
    expect(same(image.slice(0x2c00, 0x2e00), swapped)).toBe(true);
    expect(same(image.slice(0x2e00, 0x2e60), inquiry)).toBe(true);
    expect(new TextDecoder().decode(image.slice(0x5fc0, 0x5fd0))).toBe('DVDKey32 extract');
    // The key sector: 0xFF to 0xA030 but for the header, then the key.
    expect([...image.slice(0xa000, 0xa004)]).toEqual([0x7f, 0xff, 0xff, 0xff]);
    expect([...image.slice(0xa020, 0xa030)]).toEqual([
      0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xfa,
    ]);
    expect(same(image.slice(0xa030, 0xa040), key)).toBe(true);
    expect(image.slice(0xa040, 0xb000).every((b) => b === 0xff)).toBe(true);
    // Without Serial.bin: the barcode, and the revision halves from INQUIRY, in the serial block, the rest 0xFF.
    const block = image.slice(0x1ff00, 0x1ff50);
    expect(same(block.slice(0, 20), inquiry.slice(42, 62))).toBe(true);
    expect(block.slice(20, 40).every((b) => b === 0xff)).toBe(true);
    expect(same(block.slice(40, 42), inquiry.slice(38, 40))).toBe(true);
    expect(block.slice(42, 76).every((b) => b === 0xff)).toBe(true);
    expect(same(block.slice(76, 78), inquiry.slice(40, 42))).toBe(true);
    // Everything else is zero.
    for (const [from, to] of [
      [0, 0x2c00],
      [0x2e60, 0x5fc0],
      [0x5fd0, 0xa000],
      [0xb000, 0x1ff00],
      [0x1ff50, 0x40000],
    ] as const)
      expect(image.slice(from, to).every((b) => b === 0)).toBe(true);
  });

  it('with Serial.bin its 80 bytes are the serial block and its barcode and revision go into the strings', async () => {
    const { dialog, result } = await opened();
    await loadAll(dialog, true);
    dialog.okButton.PerformClick();
    expect(await result).toBe(DialogResult.OK);
    const image = dialog.dummyImage!;
    const serial = serialFile();
    expect(same(image.slice(0x1ff00, 0x1ff50), serial)).toBe(true);
    expect(same(image.slice(0x2c14, 0x2c28), serial.slice(0, 20))).toBe(true);
    expect(same(image.slice(0x2e2a, 0x2e3e), serial.slice(0, 20))).toBe(true);
    expect(same(image.slice(0x2e26, 0x2e28), serial.slice(40, 42))).toBe(true);
    expect(same(image.slice(0x2e28, 0x2e2a), serial.slice(76, 78))).toBe(true);
  });

  it('Cancel closes with Cancel and builds nothing', async () => {
    const { dialog, result } = await opened();
    await loadAll(dialog);
    dialog.cancelDialogButton.PerformClick();
    expect(await result).toBe(DialogResult.Cancel);
    expect(dialog.dummyImage).toBeNull();
  });
});
