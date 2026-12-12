// @vitest-environment happy-dom
// The DVDKey 32 tab's three Dummy buttons, on the simulated Lite-On phat: Dummy from the files an extraction
// saved (DumpFile), Dummy from iXtreme and Dummy from KeyDB. The keys are synthetic patterns; the logs they appear
// in are compared with the key text replaced.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep, and a clock that runs fast; Escape is pressed from its Nth look on.
const clock = vi.hoisted(() => ({ ticks: 0, escapeFrom: 0, looks: 0 }));
vi.mock('../../src/time', () => ({
  sleep: () => Promise.resolve(),
  timeGetTime: () => (clock.ticks += 5),
}));
vi.mock('../../src/forms/keyboard', async (original) => ({
  ...(await original<typeof import('../../src/forms/keyboard')>()),
  GetAsyncKeyState: () => (clock.escapeFrom > 0 && ++clock.looks >= clock.escapeFrom ? 1 : 0),
}));
// The file dialogs: each test says what they answer.
const dialogs = vi.hoisted(() => ({
  save: null as FileSystemFileHandle | null,
  saved: [] as unknown[],
  open: [] as unknown[],
}));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  saveFileDialog: (options: unknown) => {
    dialogs.saved.push(options);
    return Promise.resolve(dialogs.save);
  },
  openFileDialog: () => Promise.resolve(dialogs.open.shift() ?? null),
}));

import type { Form1 } from '../../src/app/index';
import { Common_Barcode } from '../../src/dialogs/commonBarcode';
import { DumpFile } from '../../src/dialogs/dumpFile';
import { CheckState, DialogResult, MessageBoxButtons, MessageBoxIcon } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { MessageBox } from '../../src/forms/messagebox';
import { Registry } from '../../src/storage/registry';
import { getProfile, SIM_PHAT_KEY } from '../../src/usb/sim';
import { patternKey, keyHexText } from './firmwareImages';
import { startForm } from './helpers';

/** A folder in memory: the files by name, and names that can't be opened for writing. */
class FakeFolder {
  readonly files = new Map<string, Uint8Array>();
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandle> {
    if (!this.files.has(name) && !options?.create)
      return Promise.reject(new DOMException('not found', 'NotFoundError'));
    return Promise.resolve(fileHandle(name, this.files));
  }
}

function fileHandle(name: string, files: Map<string, Uint8Array>, fail = false): FileSystemFileHandle {
  return {
    name,
    createWritable: () => {
      if (fail) return Promise.reject(new DOMException('denied', 'NotAllowedError'));
      let written = new Uint8Array(0);
      return Promise.resolve({
        write: (bytes: Uint8Array) => {
          written = bytes.slice();
          return Promise.resolve();
        },
        close: () => {
          files.set(name, written);
          return Promise.resolve();
        },
      });
    },
  } as unknown as FileSystemFileHandle;
}

const FOLDER_PATH = 'C:\\Jobs\\Test';

function giveFolder(form: Form1): FakeFolder {
  const folder = new FakeFolder();
  form.hasBackupFolder = true;
  form.workingFolderPath = FOLDER_PATH;
  form.workingFolder = folder as unknown as FileSystemDirectoryHandle;
  return folder;
}

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

const SIM_KEY_TEXT = keyHexText(SIM_PHAT_KEY);
const WRONG_KEY_TEXT = keyHexText(patternKey(0x10));
/** The simulated phat's barcode (INQUIRY [42..58]). */
const SIM_BARCODE = 'D600CGSYNTHETIC00';
const COMMON_BARCODE = 'D608CG73880800348';
const COVER_BARCODE = 'D608CG833907010F0';

/** The log with every key text replaced, so a failing comparison prints no key. */
function scrub(text: string): string {
  return text.replaceAll(SIM_KEY_TEXT, '<sim key>').replaceAll(WRONG_KEY_TEXT, '<wrong key>');
}

/** The key database as the original keeps it: records 1..n with their keys, and the barcodes listed. */
function fillKeyDb(keys: string[], barcodes: Record<string, number> = {}): void {
  const db = Registry.CurrentUser.CreateSubKey('JF_KeyDB');
  db.SetValue('Index', String(keys.length));
  keys.forEach((key, i) => {
    const record = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + (i + 1));
    record.SetValue('Key', key);
    record.SetValue('JobName', 'Job' + (i + 1));
    record.SetValue('WorkingDir', 'C:\\Jobs\\Job' + (i + 1));
    if (i === 0) record.SetValue('LastFile', 'C:\\Jobs\\Job1\\ix16.bin');
  });
  const serials = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList');
  for (const [barcode, record] of Object.entries(barcodes)) serials.SetValue(barcode, String(record));
}

// The answers to the boxes the flows show, by the start of the text.
let answers: Record<string, DialogResult>;
let shown: string[];
let cleanups: (() => void)[];

async function start(profile = 'liteon-phat'): Promise<{
  form: Form1;
  boxes: { text: string; caption: string }[];
}> {
  const s = await startForm('mock=' + profile, undefined, {
    answer: (text) => {
      shown.push(text);
      for (const [prefix, result] of Object.entries(answers)) if (text.startsWith(prefix)) return result;
      return DialogResult.OK;
    },
  });
  s.form.logTextBox.Text = '';
  s.boxes.length = 0;
  shown.length = 0;
  return { form: s.form, boxes: s.boxes };
}

/** SendLiteOnErase on the simulator is its own tests' business: here it is only counted. */
function countErase(form: Form1): ReturnType<typeof vi.fn> {
  const erase = vi.fn(() => Promise.resolve());
  form.SendLiteOnErase = erase;
  return erase;
}

beforeEach(() => {
  clock.escapeFrom = 0;
  clock.looks = 0;
  dialogs.save = null;
  dialogs.saved.length = 0;
  dialogs.open.length = 0;
  answers = {};
  shown = [];
  cleanups = [];
});

afterEach(async () => {
  for (const cleanup of cleanups) cleanup();
  const open = Form.ActiveForm;
  if (open instanceof DumpFile || open instanceof Common_Barcode) {
    open.Close();
    await vi.waitFor(() => expect(Form.ActiveForm).not.toBe(open));
  }
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------------
describe('Dummy from iXtreme', () => {
  it('asks the drive for its key, saves the five files and loads the dummy as Source', async () => {
    const { form, boxes } = await start('liteon-phat-ixtreme');
    const folder = giveFolder(form);
    const erase = countErase(form);
    await form.dummyFromIXtremeButton_Click();

    expect(form.driveKeyStatusLabel.Text).toBe('Good');
    expect(form.driveKeyLabel.Text).toBe(SIM_KEY_TEXT);
    expect(same(form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
    // The version the drive answered, 18 characters, in the slot; the rest of its 32 bytes zero.
    expect(new TextDecoder().decode(form.slotPointers[2]!.firmwareVersion.slice(0, 18))).toBe(
      'iXtreme sim v1.61 ',
    );
    expect(form.slotPointers[2]!.firmwareVersion.slice(18).every((b) => b === 0)).toBe(true);
    expect([...folder.files.keys()].sort()).toEqual(
      ['Dummy.bin', 'Identify.bin', 'Inquiry.bin', 'Key.bin', 'Serial.bin'].sort(),
    );
    expect(same(folder.files.get('Key.bin')!, SIM_PHAT_KEY)).toBe(true);
    expect(same(folder.files.get('Dummy.bin')!.slice(0xa030, 0xa040), SIM_PHAT_KEY)).toBe(true);
    expect(new TextDecoder().decode(folder.files.get('Dummy.bin')!.slice(0x5fc0, 0x5fd2))).toBe(
      'iXtreme sim v1.61 ',
    );

    const log = scrub(form.logTextBox.Text);
    expect(log).toContain('Sending iXtreme DVDkey request to port ' + form.keyPortAddressLabel.Text + '\r\n');
    expect(log).toContain('\r\nExtracted drive key <sim key>\r\n\r\niXtreme sim v1.61 \r\n\r\n');
    expect(log).toContain('\r\nDummy.bin file saved to ' + FOLDER_PATH + '\\Dummy.bin\r\n');
    expect(boxes).toEqual([]);
    expect(form.dummyFromIXtremeButton.Enabled).toBe(true);
    // The Target has no key yet: nothing verifies, so no erase.
    expect(erase).not.toHaveBeenCalled();
  });

  it('with the working folder and a Target key the drive accepts it goes on to Lite-On Erase', async () => {
    const { form } = await start('liteon-phat-ixtreme');
    giveFolder(form);
    const erase = countErase(form);
    form.slotPointers[1]!.key.set(SIM_PHAT_KEY);
    await form.dummyFromIXtremeButton_Click();
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Verified');
    expect(form.mtkDvdKeyStatusLabel.Text).toBe('Verified');
    expect(form.mainTabControl.SelectedTab).toBe(form.Benq);
    expect(form.logTextBox.Text).toContain(
      'Target Key verified, thanks C4eva !\r\nProceeding with LO-Erase\r\n',
    );
    expect(erase).toHaveBeenCalledTimes(1);
  });

  it('without a working folder it never erases, even with a Target key the drive accepts', async () => {
    const { form } = await start('liteon-phat-ixtreme');
    const erase = countErase(form);
    form.slotPointers[1]!.key.set(SIM_PHAT_KEY);
    await form.dummyFromIXtremeButton_Click();
    expect(same(form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
    expect(form.logTextBox.Text).not.toContain('Proceeding with LO-Erase');
    expect(erase).not.toHaveBeenCalled();
  });

  it('Dummy Only leaves the key, INQUIRY, IDENTIFY and serial files out', async () => {
    const { form } = await start('liteon-phat-ixtreme');
    const folder = giveFolder(form);
    form.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    await form.dummyFromIXtremeButton_Click();
    expect([...folder.files.keys()]).toEqual(['Dummy.bin']);
  });

  it('a stock drive answers the plain INQUIRY: "extraction failed" with the box, and nothing is saved', async () => {
    // The simulated drive's INQUIRY has 0x32 at byte 3, as a real one: how RequestIxtremeDriveKey knows a plain answer.
    const { form, boxes } = await start('liteon-phat');
    const folder = giveFolder(form);
    const erase = countErase(form);
    const show = vi.mocked(MessageBox.Show);
    await form.dummyFromIXtremeButton_Click();
    expect(boxes).toEqual([
      {
        text: 'iXtreme DVDkey extraction failed!\nPower drive with tray half open. ',
        caption: 'Dummy from iXtreme',
      },
    ]);
    expect(show.mock.calls[0]!.slice(2)).toEqual([MessageBoxButtons.OK, MessageBoxIcon.Exclamation]);
    expect(form.logTextBox.Text).toContain('\r\niXtreme DVDkey extraction failed!\r\n\r\n');
    expect(form.driveKeyStatusLabel.Text).toBe(' ');
    expect(form.driveKeyLabel.Text).toBe(' ');
    expect(folder.files.size).toBe(0);
    expect(erase).not.toHaveBeenCalled();
    expect(form.dummyFromIXtremeButton.Enabled).toBe(true);
  });

  it('no drive: the log line and box, labels " "', async () => {
    const { form, boxes } = await start('no-drive');
    await form.dummyFromIXtremeButton_Click();
    expect(form.logTextBox.Text).toContain(
      '\r\nNo Drive Detected! DVDkey files extraction aborted! \r\n\r\n',
    );
    expect(boxes).toEqual([
      {
        text: '        No Drive Detected!\nDVDkey files extraction aborted! ',
        caption: 'Dummy from iXtreme',
      },
    ]);
    expect(vi.mocked(MessageBox.Show).mock.calls[0]!.slice(2)).toEqual([
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    ]);
    expect(form.driveKeyStatusLabel.Text).toBe(' ');
    expect(form.driveKeyLabel.Text).toBe(' ');
  });

  it('a drive left in vendor mode: the log line and box', async () => {
    const { form, boxes } = await start('liteon-phat-ixtreme');
    expect(await form.SendPhatVendorIntro()).toBe(0x72);
    form.logTextBox.Text = '';
    await form.dummyFromIXtremeButton_Click();
    expect(form.logTextBox.Text).toContain(
      '\r\nDrive in Vendor Mode! DVDkey files extraction aborted! \r\n\r\n',
    );
    expect(boxes).toEqual([
      {
        text: '        Drive in Vendor Mode!\nDVDkey files extraction aborted! ',
        caption: 'Dummy from iXtreme',
      },
    ]);
    expect(form.driveKeyStatusLabel.Text).toBe(' ');
  });

  it('runs the reads in the original order; each failure ends it with "DVDkey files extraction aborted!"', async () => {
    const { form } = await start('liteon-phat-ixtreme');
    const order: string[] = [];
    const note = (name: string, value: number) =>
      vi.fn(() => {
        order.push(name);
        return Promise.resolve(value);
      });
    form.SaveKeyBin = vi.fn(() => {
      order.push('Key.bin');
      return Promise.resolve();
    });
    form.ReadAndSaveInquiry = note('inquiry', 1);
    form.ReadLiteonSecretInquiry = note('secret', 1);
    form.ReadAndSaveIdentify = note('identify', 1);
    form.ReadAndSaveSerialBlock = note('serial', 1);
    form.BuildDummyBin = vi.fn(() => {
      order.push('dummy');
      return Promise.resolve();
    });
    await form.dummyFromIXtremeButton_Click();
    expect(order).toEqual(['Key.bin', 'inquiry', 'secret', 'identify', 'serial', 'dummy']);

    for (const failing of ['inquiry', 'secret', 'identify', 'serial'] as const) {
      order.length = 0;
      form.logTextBox.Text = '';
      form.ReadAndSaveInquiry = note('inquiry', failing === 'inquiry' ? 0 : 1);
      form.ReadLiteonSecretInquiry = note('secret', failing === 'secret' ? 0 : 1);
      form.ReadAndSaveIdentify = note('identify', failing === 'identify' ? 0 : 1);
      form.ReadAndSaveSerialBlock = note('serial', failing === 'serial' ? 0 : 1);
      await form.dummyFromIXtremeButton_Click();
      expect(order.at(-1)).toBe(failing);
      expect(order).not.toContain('dummy');
      expect(form.logTextBox.Text).toContain('\r\nDVDkey files extraction aborted! \r\n\r\n');
      expect(form.driveKeyStatusLabel.Text).toBe(' ');
      expect(form.driveKeyLabel.Text).toBe(' ');
    }
  });

  it('RequestIxtremeDriveKey is 0 with no ports', async () => {
    const { form } = await start('liteon-phat-ixtreme');
    form.ioPortComboBox.Items.Clear();
    expect(await form.RequestIxtremeDriveKey()).toBe(0);
    expect(form.logTextBox.Text).toBe('');
  });
});

// ---------------------------------------------------------------------------------------------------------
describe('Dummy from KeyDB', () => {
  it('finds the key by the drive barcode, saves the files and loads the dummy', async () => {
    const { form, boxes } = await start();
    fillKeyDb([SIM_KEY_TEXT], { [SIM_BARCODE]: 1 });
    const folder = giveFolder(form);
    const erase = countErase(form);
    await form.dummyFromKeyDbButton_Click();

    const log = scrub(form.logTextBox.Text);
    expect(log).toContain(
      '\r\nKey found in KeyDB at record (1 - Job1)\r\nKey is: <sim key>\r\nKey has been tested and verified, thanks C4eva ! \r\n',
    );
    expect(log).toContain('\r\nLite-On barcode found, key verified, thanks C4eva ! \r\n');
    expect(form.keyDbRecordIndex).toBe('1');
    expect(form.keyDbLastFile).toBe('C:\\Jobs\\Job1\\ix16.bin');
    expect(form.keyDbWorkingDir).toBe('C:\\Jobs\\Job1');
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Verified');
    expect(form.loadLastFileMenuItem.Enabled).toBe(true);
    expect(scrub(form.mainToolTip.GetToolTip(form.keyVerifiedPictureBox))).toBe(
      'Drive Barcode found in KeyDB (1 - Job1)\r\nBarcode is: ' + SIM_BARCODE + '\r\nKey is: <sim key>',
    );
    expect(same(form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
    expect([...folder.files.keys()].sort()).toEqual(
      ['Dummy.bin', 'Identify.bin', 'Inquiry.bin', 'Key.bin', 'Serial.bin'].sort(),
    );
    expect(same(folder.files.get('Key.bin')!, SIM_PHAT_KEY)).toBe(true);
    expect(same(folder.files.get('Dummy.bin')!.slice(0xa030, 0xa040), SIM_PHAT_KEY)).toBe(true);
    expect(boxes).toEqual([]);
    expect(form.dummyFromKeyDbButton.Enabled).toBe(true);
    expect(erase).not.toHaveBeenCalled();
  });

  it('with the working folder and a Target key the drive accepts it goes on to Lite-On Erase', async () => {
    const { form } = await start();
    fillKeyDb([SIM_KEY_TEXT], { [SIM_BARCODE]: 1 });
    giveFolder(form);
    const erase = countErase(form);
    form.slotPointers[1]!.key.set(SIM_PHAT_KEY);
    await form.dummyFromKeyDbButton_Click();
    expect(form.logTextBox.Text).toContain(
      'Target Key verified, thanks C4eva !\r\nProceeding with LO-Erase\r\n',
    );
    expect(erase).toHaveBeenCalledTimes(1);
  });

  it('without a working folder it never erases', async () => {
    const { form } = await start();
    fillKeyDb([SIM_KEY_TEXT], { [SIM_BARCODE]: 1 });
    const erase = countErase(form);
    form.slotPointers[1]!.key.set(SIM_PHAT_KEY);
    await form.dummyFromKeyDbButton_Click();
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Verified');
    expect(form.logTextBox.Text).not.toContain('Proceeding with LO-Erase');
    expect(erase).not.toHaveBeenCalled();
  });

  it('a barcode that is not listed asks to try every key: Yes scans and finds it', async () => {
    const { form, boxes } = await start();
    fillKeyDb([WRONG_KEY_TEXT, SIM_KEY_TEXT]);
    const folder = giveFolder(form);
    answers = { 'Lite-On barcode not found in KeyDB': DialogResult.Yes };
    const show = vi.mocked(MessageBox.Show);
    await form.dummyFromKeyDbButton_Click();
    expect(boxes).toEqual([
      {
        text: 'Lite-On barcode not found in KeyDB !\nDo you wish to try all DB keys for a match.\nThis could take a while',
        caption: 'Dummy from KeyDB',
      },
    ]);
    expect(show.mock.calls[0]!.slice(2)).toEqual([MessageBoxButtons.YesNo, MessageBoxIcon.Question]);
    const log = scrub(form.logTextBox.Text);
    expect(log).toContain(
      'Scanning KeyDB and testing 2 keys\r\n..\r\nKey found in KeyDB at record (2 - Job2)',
    );
    expect(log).toContain('Key has been tested and verified, thanks C4eva ! \r\n\r\n');
    expect(form.keyDbRecordIndex).toBe('2');
    expect(form.keyDbLastFile).toBe('');
    expect(form.loadLastFileMenuItem.Enabled).toBe(false);
    expect(scrub(form.mainToolTip.GetToolTip(form.keyVerifiedPictureBox))).toBe(
      'Drive Key found in KeyDB (2 - Job2)\r\nKey is: <sim key>',
    );
    expect(log).not.toContain('Lite-On barcode found');
    expect(same(form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
    expect(folder.files.has('Dummy.bin')).toBe(true);
  });

  it('No to the scan question ends it: nothing scanned, nothing saved', async () => {
    const { form } = await start();
    fillKeyDb([SIM_KEY_TEXT]);
    const folder = giveFolder(form);
    const erase = countErase(form);
    answers = { 'Lite-On barcode not found in KeyDB': DialogResult.No };
    await form.dummyFromKeyDbButton_Click();
    expect(form.logTextBox.Text).not.toContain('Scanning KeyDB');
    expect(folder.files.size).toBe(0);
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Not Found');
    expect(erase).not.toHaveBeenCalled();
    expect(form.dummyFromKeyDbButton.Enabled).toBe(true);
  });

  it('a scan that finds no key says "Key was not found" and saves nothing', async () => {
    const { form } = await start();
    fillKeyDb([WRONG_KEY_TEXT, keyHexText(patternKey(0x20))]);
    const folder = giveFolder(form);
    answers = { 'Lite-On barcode not found in KeyDB': DialogResult.Yes };
    await form.dummyFromKeyDbButton_Click();
    expect(scrub(form.logTextBox.Text)).toContain(
      'Scanning KeyDB and testing 2 keys\r\n..\r\nKey was not found\r\n',
    );
    expect(folder.files.size).toBe(0);
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Not Found');
  });

  it('Escape stops the scan with "Aborted by User!"', async () => {
    const { form } = await start();
    fillKeyDb([WRONG_KEY_TEXT, WRONG_KEY_TEXT, SIM_KEY_TEXT]);
    clock.escapeFrom = 3;
    expect(await form.ScanKeyDbForDriveKey()).toBe(0);
    expect(form.logTextBox.Text).toBe('Scanning KeyDB and testing 3 keys\r\n..\r\nAborted by User!\r\n');
    expect(form.keyDbKeyText).toBe('');
  });

  it('a key database with no Index has nothing to scan', async () => {
    const { form } = await start();
    expect(await form.ScanKeyDbForDriveKey()).toBe(0);
    expect(form.logTextBox.Text).toBe('');
  });

  it('the shared barcode asks for the cover barcode: its record is found by the one typed', async () => {
    const profile = getProfile('liteon-phat');
    const original = profile.inquiry!.slice(42, 59);
    profile.inquiry!.set(
      Uint8Array.from(COMMON_BARCODE, (c) => c.charCodeAt(0)),
      42,
    );
    try {
      const { form, boxes } = await start();
      fillKeyDb([WRONG_KEY_TEXT, SIM_KEY_TEXT], { [COMMON_BARCODE]: 1, [COVER_BARCODE]: 2 });
      answers = { 'Barcode is common to all Lite-On': DialogResult.Yes };
      const run = form.dummyFromKeyDbButton_Click();
      const dialog = await vi.waitFor(() => {
        const active = Form.ActiveForm;
        if (!(active instanceof Common_Barcode)) throw new Error('not open');
        return active;
      });
      expect(dialog.coverBarcodeTextBox.Text).toBe('D608CG73880800348   ');
      dialog.coverBarcodeTextBox.Text = COVER_BARCODE + '   ';
      dialog.okButton.PerformClick();
      await run;
      expect(boxes).toEqual([
        {
          text: 'Barcode is common to all Lite-On DG-16D2S following the 13146 System update\nKey DB entrys from before update may exist and match\nClick YES to manually enter and search for the Case Barcode.',
          caption: 'Dummy-From-KeyDB',
        },
      ]);
      expect(form.keyDbRecordIndex).toBe('2');
      expect(scrub(form.mainToolTip.GetToolTip(form.keyVerifiedPictureBox))).toBe(
        'Drive Barcode found in KeyDB (2 - Job2)\r\nBarcode is: ' + COVER_BARCODE + '\r\nKey is: <sim key>',
      );
      expect(scrub(form.logTextBox.Text)).toContain('Key found in KeyDB at record (2 - Job2)');
      expect(same(form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
    } finally {
      profile.inquiry!.set(original, 42);
    }
  });

  it('a cover barcode that is not listed ends with "not found" and no files', async () => {
    const profile = getProfile('liteon-phat');
    const original = profile.inquiry!.slice(42, 59);
    profile.inquiry!.set(
      Uint8Array.from(COMMON_BARCODE, (c) => c.charCodeAt(0)),
      42,
    );
    try {
      const { form } = await start();
      fillKeyDb([WRONG_KEY_TEXT], { [COMMON_BARCODE]: 1 });
      const folder = giveFolder(form);
      answers = { 'Barcode is common to all Lite-On': DialogResult.Yes };
      const run = form.IdentifyDriveForKeyDbDummy();
      const dialog = await vi.waitFor(() => {
        const active = Form.ActiveForm;
        if (!(active instanceof Common_Barcode)) throw new Error('not open');
        return active;
      });
      dialog.coverBarcodeTextBox.Text = COVER_BARCODE;
      dialog.okButton.PerformClick();
      expect(await run).toBe(1);
      expect(form.keyDvdKeyStatusLabel.Text).toBe('Not Found');
      expect(folder.files.size).toBe(0);
    } finally {
      profile.inquiry!.set(original, 42);
    }
  });

  it('Cancel in the cover barcode dialog, or No to its box, goes on with the listed key, which fails', async () => {
    const profile = getProfile('liteon-phat');
    const original = profile.inquiry!.slice(42, 59);
    profile.inquiry!.set(
      Uint8Array.from(COMMON_BARCODE, (c) => c.charCodeAt(0)),
      42,
    );
    try {
      const { form } = await start();
      fillKeyDb([WRONG_KEY_TEXT], { [COMMON_BARCODE]: 1 });
      answers = { 'Barcode is common to all Lite-On': DialogResult.Yes };
      const run = form.IdentifyDriveForKeyDbDummy();
      const dialog = await vi.waitFor(() => {
        const active = Form.ActiveForm;
        if (!(active instanceof Common_Barcode)) throw new Error('not open');
        return active;
      });
      dialog.cancelDialogButton.PerformClick();
      expect(await run).toBe(1);
      expect(shown).toHaveLength(1);

      shown.length = 0;
      answers = { 'Barcode is common to all Lite-On': DialogResult.No };
      expect(await form.IdentifyDriveForKeyDbDummy()).toBe(1);
      expect(shown).toHaveLength(1);
      expect(Form.ActiveForm).not.toBeInstanceOf(Common_Barcode);
    } finally {
      profile.inquiry!.set(original, 42);
    }
  });

  it('IdentifyDriveForKeyDbDummy: no drive and a drive in vendor mode are 0, a drive of another make 1', async () => {
    let s = await start('no-drive');
    expect(await s.form.IdentifyDriveForKeyDbDummy()).toBe(0);
    expect(s.form.mtkDriveVendorLabel.Text).toBe('No Drive Detected!');
    s = await start('liteon-phat-ixtreme');
    expect(await s.form.SendPhatVendorIntro()).toBe(0x72);
    expect(await s.form.IdentifyDriveForKeyDbDummy()).toBe(0);
    expect(s.form.mtkDriveVendorLabel.Text).toBe('Drive in Vendor Mode!');
    expect(s.form.keyDriveModelLabel.Text).toBe('');
    s = await start('benq');
    expect(await s.form.IdentifyDriveForKeyDbDummy()).toBe(1);
    expect(s.form.mtkDvdKeyStatusLabel.Text).toBe('Not Found');
    s = await start('hdd');
    expect(await s.form.IdentifyDriveForKeyDbDummy()).toBe(0);
  });

  it('no drive: Dummy from KeyDB stops without a box or a file', async () => {
    const { form, boxes } = await start('no-drive');
    fillKeyDb([SIM_KEY_TEXT]);
    const folder = giveFolder(form);
    await form.dummyFromKeyDbButton_Click();
    expect(boxes).toEqual([]);
    expect(folder.files.size).toBe(0);
    expect(form.dummyFromKeyDbButton.Enabled).toBe(true);
  });

  it('a drive in vendor mode stops it without a box or a file', async () => {
    const { form, boxes } = await start('liteon-phat-ixtreme');
    fillKeyDb([SIM_KEY_TEXT], { [SIM_BARCODE]: 1 });
    expect(await form.SendPhatVendorIntro()).toBe(0x72);
    const folder = giveFolder(form);
    await form.dummyFromKeyDbButton_Click();
    expect(boxes).toEqual([]);
    expect(folder.files.size).toBe(0);
  });

  it('runs the reads in the original order; each failure ends it with its own log line', async () => {
    const { form } = await start();
    fillKeyDb([SIM_KEY_TEXT], { [SIM_BARCODE]: 1 });
    const order: string[] = [];
    const note = (name: string, value: number) =>
      vi.fn(() => {
        order.push(name);
        return Promise.resolve(value);
      });
    const setUp = (failing: string): void => {
      form.DetectLiteOnDrive = note('detect', failing === 'detect' ? 0 : 1);
      form.ReadLiteonSecretInquiry = note('secret', failing === 'secret' ? 0 : 1);
      form.SaveKeyBin = vi.fn(() => {
        order.push('Key.bin');
        return Promise.resolve();
      });
      form.ReadAndSaveInquiry = note('inquiry', failing === 'inquiry' ? 0 : 1);
      form.ReadAndSaveIdentify = note('identify', failing === 'identify' ? 0 : 1);
      form.ReadAndSaveSerialBlock = note('serial', failing === 'serial' ? 0 : 1);
      form.BuildDummyBin = vi.fn(() => {
        order.push('dummy');
        return Promise.resolve();
      });
    };
    setUp('none');
    await form.dummyFromKeyDbButton_Click();
    // DetectDriveMake (inside the identification) calls DetectLiteOnDrive too.
    expect(order).toEqual([
      'detect',
      'detect',
      'secret',
      'Key.bin',
      'inquiry',
      'identify',
      'serial',
      'dummy',
    ]);

    for (const failing of ['secret', 'inquiry', 'identify', 'serial'] as const) {
      order.length = 0;
      form.logTextBox.Text = '';
      setUp(failing);
      await form.dummyFromKeyDbButton_Click();
      expect(order.at(-1)).toBe(failing);
      expect(form.logTextBox.Text).toContain('\r\nDummy from KeyDB files extraction aborted! \r\n\r\n');
      expect(form.driveKeyStatusLabel.Text).toBe(' ');
      expect(form.driveKeyLabel.Text).toBe(' ');
    }
    order.length = 0;
    form.logTextBox.Text = '';
    setUp('detect');
    await form.dummyFromKeyDbButton_Click();
    expect(order).toEqual(['detect', 'detect']);
    expect(form.logTextBox.Text).not.toContain('aborted');
  });

  it('Dummy Only leaves the key, INQUIRY, IDENTIFY and serial files out', async () => {
    const { form } = await start();
    fillKeyDb([SIM_KEY_TEXT], { [SIM_BARCODE]: 1 });
    const folder = giveFolder(form);
    form.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    await form.dummyFromKeyDbButton_Click();
    expect([...folder.files.keys()]).toEqual(['Dummy.bin']);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe('Dummy from the extracted files', () => {
  const counter = (a: number, length: number): Uint8Array =>
    Uint8Array.from({ length }, (_, i) => (a + i * 3) & 0xff);
  const queue = (name: string, bytes: Uint8Array): void => {
    dialogs.open.push({ file: new File([new Uint8Array(bytes)], name), handle: {} });
  };

  /** The files the dialog accepts. */
  function queueFiles(): { key: Uint8Array } {
    const key = counter(0x40, 16);
    const inquiry = counter(0x20, 96);
    inquiry.set([5, 0x80, 0, 0x32], 0);
    inquiry[5] = 0;
    inquiry[6] = 0;
    const identify = counter(0x31, 512);
    identify.set([0xc0, 0x85, 0, 0, 0, 0], 0);
    queue('Key.bin', key);
    queue('Inquiry.bin', inquiry);
    queue('Identify.bin', identify);
    return { key };
  }

  /** Clicks the button, waits for the dialog, loads the files in it and clicks `button`. */
  async function run(form: Form1, button: 'okButton' | 'cancelDialogButton', files: boolean): Promise<void> {
    const click = form.dummyGenButton_Click();
    const dialog = await vi.waitFor(() => {
      const active = Form.ActiveForm;
      if (!(active instanceof DumpFile)) throw new Error('not open');
      return active;
    });
    await vi.waitFor(() => expect(shown.length).toBeGreaterThan(0));
    if (files) {
      await dialog.browseKeyButton_Click();
      await dialog.browseInquiryButton_Click();
      await dialog.browseIdentifyButton_Click();
    }
    dialog[button].PerformClick();
    await click;
  }

  beforeEach(() => {
    answers = { 'You are about to generate a Dummy.bin': DialogResult.Yes };
  });

  it('builds the image, saves it where the dialog says and loads it as Source', async () => {
    const { form } = await start();
    const { key } = queueFiles();
    const files = new Map<string, Uint8Array>();
    dialogs.save = fileHandle('dummy.bin', files);
    const load = vi.spyOn(form, 'LoadFirmwareBuffer');
    await run(form, 'okButton', true);

    expect(dialogs.saved).toEqual([
      {
        filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
        fileName: 'dummy.bin',
        startIn: null,
        log: form.logTextBox,
      },
    ]);
    const image = files.get('dummy.bin')!;
    expect(image.length).toBe(0x40000);
    expect(same(image.slice(0xa030, 0xa040), key)).toBe(true);
    expect(new TextDecoder().decode(image.slice(0x5fc0, 0x5fd0))).toBe('DVDKey32 extract');
    expect(form.logTextBox.Text.startsWith('\r\nLoading DVDkey source file \r\n')).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]![0]).toBe('dummy.bin');
    expect(load.mock.calls[0]![1]).toBe(0);
    expect(same(load.mock.calls[0]![2], image)).toBe(true);
    expect(form.mainTabControl.SelectedTab).toBe(form.Firmtools);
    expect(form.dummyGenButton.Enabled).toBe(true);
  });

  it('starts the pickers and the save dialog in the working folder', async () => {
    const { form } = await start();
    const folder = giveFolder(form);
    queueFiles();
    dialogs.save = fileHandle('dummy.bin', new Map());
    vi.spyOn(form, 'LoadFirmwareBuffer').mockResolvedValue(1);
    await run(form, 'okButton', true);
    expect(dialogs.saved).toEqual([
      {
        filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
        fileName: 'dummy.bin',
        startIn: folder,
        log: form.logTextBox,
      },
    ]);
  });

  it('Cancel in the dialog saves and loads nothing', async () => {
    const { form } = await start();
    queueFiles();
    const load = vi.spyOn(form, 'LoadFirmwareBuffer');
    await run(form, 'cancelDialogButton', true);
    expect(dialogs.saved).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    expect(form.logTextBox.Text).toBe('');
    expect(form.dummyGenButton.Enabled).toBe(true);
  });

  it("No to the dialog's first question closes it", async () => {
    const { form } = await start();
    answers = { 'You are about to generate a Dummy.bin': DialogResult.No };
    const load = vi.spyOn(form, 'LoadFirmwareBuffer');
    await form.dummyGenButton_Click();
    expect(dialogs.saved).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    expect(form.dummyGenButton.Enabled).toBe(true);
  });

  it('Cancel in the save dialog loads nothing', async () => {
    const { form } = await start();
    queueFiles();
    dialogs.save = null;
    const load = vi.spyOn(form, 'LoadFirmwareBuffer');
    await run(form, 'okButton', true);
    expect(dialogs.saved).toHaveLength(1);
    expect(load).not.toHaveBeenCalled();
    expect(form.logTextBox.Text).toBe('');
  });

  it('a file that can not be opened gives "Can\'t open file" and stops (the original then writes to a null file)', async () => {
    const { form, boxes } = await start();
    queueFiles();
    dialogs.save = fileHandle('dummy.bin', new Map(), true);
    const load = vi.spyOn(form, 'LoadFirmwareBuffer');
    await run(form, 'okButton', true);
    expect(boxes.at(-1)).toEqual({ text: 'dummy.bin', caption: "Can't open file" });
    expect(load).not.toHaveBeenCalled();
    expect(form.logTextBox.Text).not.toContain('Loading DVDkey source file');
    expect(form.dummyGenButton.Enabled).toBe(true);
  });

  it('an OK that built no image (a file picked again and cancelled) stops before the save dialog', async () => {
    const { form } = await start();
    queueFiles();
    const click = form.dummyGenButton_Click();
    const dialog = await vi.waitFor(() => {
      const active = Form.ActiveForm;
      if (!(active instanceof DumpFile)) throw new Error('not open');
      return active;
    });
    await vi.waitFor(() => expect(shown.length).toBeGreaterThan(0));
    await dialog.browseKeyButton_Click();
    await dialog.browseInquiryButton_Click();
    await dialog.browseIdentifyButton_Click();
    await dialog.browseKeyButton_Click(); // cancelled
    expect(dialog.okButton.Enabled).toBe(true);
    dialog.okButton.PerformClick();
    await click;
    expect(dialogs.saved).toEqual([]);
  });
});
