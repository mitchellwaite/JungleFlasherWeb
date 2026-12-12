// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep, and a clock that runs fast (5 ms a look) and that a test moves (SendPhatKeyVendorIntro's 20 s).
const clock = vi.hoisted(() => ({ offset: 0, ticks: 0, escape: false }));
vi.mock('../../src/time', () => ({
  sleep: () => Promise.resolve(),
  timeGetTime: () => (clock.ticks += 5) + clock.offset,
}));
vi.mock('../../src/forms/keyboard', async (original) => ({
  ...(await original<typeof import('../../src/forms/keyboard')>()),
  GetAsyncKeyState: () => (clock.escape ? 1 : 0),
}));
// The save dialog: each test says what it answers.
const dialog = vi.hoisted(() => ({ next: null as FileSystemFileHandle | null, asked: [] as unknown[] }));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  saveFileDialog: (options: unknown) => {
    dialog.asked.push(options);
    return Promise.resolve(dialog.next);
  },
}));

import { CheckState, DialogResult } from '../../src/forms/core';
import { getProfile, SIM_PHAT_KEY, type SimPhat, type SimX360Device } from '../../src/usb/sim';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

/** A folder in memory: the files by name, and names that can't be opened for writing. */
class FakeFolder {
  readonly files = new Map<string, Uint8Array>();
  readonly locked = new Set<string>();

  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandle> {
    if (!this.files.has(name) && !options?.create) {
      return Promise.reject(new DOMException('not found', 'NotFoundError'));
    }
    if (this.locked.has(name)) return Promise.reject(new DOMException('denied', 'NotAllowedError'));
    return Promise.resolve(fileHandle(name, this.files));
  }
}

function fileHandle(name: string, files: Map<string, Uint8Array>): FileSystemFileHandle {
  return {
    name,
    createWritable: () => {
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

/** The form's working folder, as the path text the log shows. */
const FOLDER_PATH = 'C:\\Jobs\\Test';

function giveFolder(form: Form1): FakeFolder {
  const folder = new FakeFolder();
  form.hasBackupFolder = true;
  form.workingFolderPath = FOLDER_PATH;
  form.workingFolder = folder as unknown as FileSystemDirectoryHandle;
  return folder;
}

/** What the original's code makes of the simulated phat's answers. */
const PHAT = getProfile('liteon-phat');

let boxes: { text: string; caption: string }[];

async function start(): Promise<Form1> {
  const s = await startForm('mock=liteon-phat');
  boxes = s.boxes;
  s.form.logTextBox.Text = '';
  boxes.length = 0;
  dialog.next = null;
  dialog.asked.length = 0;
  return s.form;
}

beforeEach(() => {
  clock.offset = 0;
  clock.escape = false;
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A synthetic 16-byte key that is obviously not a drive's. */
function syntheticKey(a: number): Uint8Array {
  return Uint8Array.from({ length: 16 }, (_, i) => (a + i) & 0xff);
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

describe('Key.bin', () => {
  it('goes into the working folder as the 16 bytes of the slot 2 key, and is logged', async () => {
    const form = await start();
    const folder = giveFolder(form);
    form.slotPointers[2]!.key.set(syntheticKey(0x40));
    await form.SaveKeyBin();
    expect(same(folder.files.get('Key.bin')!, syntheticKey(0x40))).toBe(true);
    expect(form.logTextBox.Text).toBe('\r\nKey data saved to ' + FOLDER_PATH + '\\Key.bin\r\n');
    expect(form.lastSavedFilePath).toBe(FOLDER_PATH + '\\Key.bin');
    expect(dialog.asked).toHaveLength(0);
  });

  it('asks where when there is already a Key.bin, proposing Key.bin in the working folder', async () => {
    const form = await start();
    const folder = giveFolder(form);
    folder.files.set('Key.bin', new Uint8Array([1]));
    const picked = new Map<string, Uint8Array>();
    dialog.next = fileHandle('Elsewhere.bin', picked);
    form.slotPointers[2]!.key.set(syntheticKey(0x50));
    await form.SaveKeyBin();
    expect(folder.files.get('Key.bin')).toEqual(new Uint8Array([1]));
    expect(same(picked.get('Elsewhere.bin')!, syntheticKey(0x50))).toBe(true);
    expect(form.logTextBox.Text).toBe('Key data saved to Elsewhere.bin\r\n\r\n');
    expect(dialog.asked).toEqual([
      {
        filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
        fileName: 'Key.bin',
        startIn: folder,
        log: form.logTextBox,
      },
    ]);
  });

  it('with no working folder goes straight to the dialog, with no start folder; Cancel saves nothing', async () => {
    const form = await start();
    await form.SaveKeyBin();
    expect(dialog.asked).toEqual([
      {
        filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
        fileName: 'Key.bin',
        startIn: null,
        log: form.logTextBox,
      },
    ]);
    expect(form.logTextBox.Text).toBe('');
    expect(boxes).toHaveLength(0);
  });

  it("says \"Can't open file\" with the path when the folder's file can't be written, then asks", async () => {
    const form = await start();
    const folder = giveFolder(form);
    folder.locked.add('Key.bin');
    await form.SaveKeyBin();
    expect(boxes).toEqual([{ text: FOLDER_PATH + '\\Key.bin', caption: "Can't open file" }]);
    expect(dialog.asked).toHaveLength(1);
  });
});

describe('INQUIRY, the Lite-On INQUIRY and IDENTIFY', () => {
  it('ReadAndSaveInquiry keeps the 96 bytes in slot 2, logs the dump and saves Inquiry.bin', async () => {
    const form = await start();
    const folder = giveFolder(form);
    expect(await form.ReadAndSaveInquiry()).toBe(1);
    const inquiry = PHAT.inquiry!.slice(0, 96);
    expect(same(folder.files.get('Inquiry.bin')!, inquiry)).toBe(true);
    expect(same(form.slotPointers[2]!.inquiry.slice(0, 96), inquiry)).toBe(true);
    const log = form.logTextBox.Text;
    expect(log.startsWith('0000: 05 80 00 32 6F 00 00 00 - 50 4C 44 53 20 20 20 20 ')).toBe(true);
    expect(log).toContain('0050: ');
    expect(log).toContain('\r\nInquiry String saved to ' + FOLDER_PATH + '\\Inquiry.bin\r\n');
  });

  it('the dump keeps the original\'s layout: offsets, "- " in the middle, the text at the end', async () => {
    const form = await start();
    await form.ReadLiteonSecretInquiry();
    const lines = form.logTextBox.Text.split('\r\n');
    expect(lines[0]).toBe('0000: 05 80 00 32 6F 00 00 00 - 50 4C 44 53 20 20 20 20 ...2o...PLDS    ');
    expect(lines[5]!.startsWith('0050: ')).toBe(true);
    expect(lines).toHaveLength(8);
    expect(lines.slice(6)).toEqual(['', '']);
  });

  it('the Dummy Only check box stops the files, not the reads', async () => {
    const form = await start();
    const folder = giveFolder(form);
    form.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    expect(await form.ReadAndSaveInquiry()).toBe(1);
    expect(await form.ReadAndSaveIdentify()).toBe(1);
    expect(folder.files.size).toBe(0);
    expect(same(form.slotPointers[2]!.inquiry.slice(0, 96), PHAT.inquiry!.slice(0, 96))).toBe(true);
  });

  it('ReadLiteonSecretInquiry accepts PLDS at byte 8 and keeps the 96 bytes in the Lite-On INQUIRY', async () => {
    const form = await start();
    expect(await form.ReadLiteonSecretInquiry()).toBe(1);
    expect(same(form.slotPointers[2]!.liteonInquiry.slice(0, 96), PHAT.inquiry!.slice(0, 96))).toBe(true);
  });

  it('ReadLiteonSecretInquiry stops on a drive that is not Lite-On', async () => {
    const s = await startForm('mock=benq');
    s.form.logTextBox.Text = '';
    expect(await s.form.ReadLiteonSecretInquiry()).toBe(0);
    expect(s.form.logTextBox.Text).toBe('Drive is NOT Lite-On, Aborting ! ');
    expect(s.form.slotPointers[2]!.liteonInquiry.every((b) => b === 0)).toBe(true);
  });

  it('ReadAndSaveIdentify saves 512 bytes: the first 0xB4 of IDENTIFY, then zeros', async () => {
    const form = await start();
    const folder = giveFolder(form);
    expect(await form.ReadAndSaveIdentify()).toBe(1);
    const file = folder.files.get('Identify.bin')!;
    expect(file.length).toBe(0x200);
    expect(same(file.slice(0, 0xb4), form.slotPointers[2]!.identify.slice(0, 0xb4))).toBe(true);
    expect(file.slice(0xb4).every((b) => b === 0)).toBe(true);
    // The drive's IDENTIFY PACKET DEVICE words: the simulated serial is in words 10 to 19.
    expect(form.slotPointers[2]!.identify.some((b) => b !== 0)).toBe(true);
    expect(form.logTextBox.Text).toContain(
      '\r\nIdentify String saved to ' + FOLDER_PATH + '\\Identify.bin\r\n',
    );
  });

  it('a failed save in the dialog returns 0 with "Can\'t open file" and the file name', async () => {
    const form = await start();
    dialog.next = {
      name: 'Locked.bin',
      createWritable: () => Promise.reject(new DOMException('denied', 'NotAllowedError')),
    } as unknown as FileSystemFileHandle;
    expect(await form.ReadAndSaveInquiry()).toBe(0);
    expect(boxes).toEqual([{ text: 'Locked.bin', caption: "Can't open file" }]);
  });
});

describe('Dummy.bin', () => {
  /** Slot 2 filled as the extraction fills it. */
  function fillSlot(form: Form1): void {
    const slot = form.slotPointers[2]!;
    slot.identify.set(Uint8Array.from({ length: 0xb4 }, (_, i) => (i * 3 + 1) & 0xff));
    slot.inquiry.set(Uint8Array.from({ length: 116 }, (_, i) => (i + 7) & 0xff));
    slot.liteonInquiry.set(Uint8Array.from({ length: 96 }, (_, i) => (i + 9) & 0xff));
    slot.firmwareVersion.set(Uint8Array.from({ length: 32 }, (_, i) => 0x41 + (i % 26)));
    slot.key.set(syntheticKey(0x60));
    slot.serial.set(Uint8Array.from({ length: 80 }, (_, i) => (i + 5) & 0xff));
  }

  it("BuildDummyBin lays the slot out at the original's offsets", async () => {
    const form = await start();
    const folder = giveFolder(form);
    form.LoadFirmwareBuffer = vi.fn().mockResolvedValue(1);
    fillSlot(form);
    await form.BuildDummyBin();
    const image = folder.files.get('Dummy.bin')!;
    const slot = form.slotPointers[2]!;
    expect(image.length).toBe(0x40000);
    // IDENTIFY: the 0xB4 bytes, the model name's (words 23 to 46, bytes 46 to 93) bytes swapped in pairs.
    const identify = new Uint8Array(0x200);
    identify.set(slot.identify.slice(0, 0xb4));
    for (let i = 46; i < 93; i += 2) {
      identify[i] = slot.identify[i + 1]!;
      identify[i + 1] = slot.identify[i]!;
    }
    expect(same(image.slice(0x2c00, 0x2e00), identify)).toBe(true);
    expect(same(image.slice(0x2e00, 0x2e00 + 116), slot.inquiry.slice(0, 116))).toBe(true);
    expect(same(image.slice(0x2f00, 0x2f00 + 96), slot.liteonInquiry.slice(0, 96))).toBe(true);
    expect(same(image.slice(0x5fc0, 0x5fe0), slot.firmwareVersion.slice(0, 32))).toBe(true);
    // The key block: 0x7F then 0xFF to 32, the ID pattern, the key, then blank (0xFF) to 0xB000.
    expect(image[0xa000]).toBe(0x7f);
    expect(image.slice(0xa001, 0xa020).every((b) => b === 0xff)).toBe(true);
    expect(Array.from(image.slice(0xa020, 0xa030))).toEqual([
      0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xfa,
    ]);
    expect(same(image.slice(0xa030, 0xa040), syntheticKey(0x60))).toBe(true);
    expect(image.slice(0xa040, 0xb000).every((b) => b === 0xff)).toBe(true);
    expect(same(image.slice(0x1ff00, 0x1ff50), slot.serial.slice(0, 80))).toBe(true);
    // Everything else is zero.
    const covered = [
      [0x2c00, 0x2e00 + 116 + 0],
      [0x2f00, 0x2f60],
      [0x5fc0, 0x5fe0],
      [0xa000, 0xb000],
      [0x1ff00, 0x1ff50],
    ] as const;
    let stray = 0;
    image.forEach((b, i) => {
      if (b !== 0 && !covered.some(([from, to]) => i >= from && i < to)) stray++;
    });
    expect(stray).toBe(0);
    expect(same(form.slotData[2]!.image, image)).toBe(true);
    expect(form.logTextBox.Text).toBe('\r\nDummy.bin file saved to ' + FOLDER_PATH + '\\Dummy.bin\r\n');
    expect(form.LoadFirmwareBuffer).toHaveBeenCalledWith(
      FOLDER_PATH + '\\Dummy.bin',
      0,
      form.slotData[2]!.image,
    );
  });

  it('SaveDummyBin numbers a second and third dummy Dummy_1.bin and Dummy_2.bin', async () => {
    const form = await start();
    const folder = giveFolder(form);
    form.LoadFirmwareBuffer = vi.fn().mockResolvedValue(1);
    form.slotData[2]!.image.fill(0x5a);
    await form.SaveDummyBin();
    await form.SaveDummyBin();
    await form.SaveDummyBin();
    expect([...folder.files.keys()]).toEqual(['Dummy.bin', 'Dummy_1.bin', 'Dummy_2.bin']);
    expect(form.logTextBox.Text).toBe(
      ['Dummy.bin', 'Dummy_1.bin', 'Dummy_2.bin']
        .map((n) => '\r\nDummy.bin file saved to ' + FOLDER_PATH + '\\' + n + '\r\n')
        .join(''),
    );
    expect(vi.mocked(form.LoadFirmwareBuffer).mock.calls.map((c) => c[0])).toEqual([
      FOLDER_PATH + '\\Dummy.bin',
      FOLDER_PATH + '\\Dummy_1.bin',
      FOLDER_PATH + '\\Dummy_2.bin',
    ]);
  });

  it('after nine tries it asks, and Cancel loads an empty path as Source', async () => {
    const form = await start();
    const folder = giveFolder(form);
    form.LoadFirmwareBuffer = vi.fn().mockResolvedValue(1);
    folder.files.set('Dummy.bin', new Uint8Array(1));
    for (let n = 1; n < 10; n++) folder.files.set(`Dummy_${n}.bin`, new Uint8Array(1));
    await form.SaveDummyBin();
    // Dummy_9.bin is never looked at (the loop ends as it picks the name), as in the original.
    expect(folder.files.size).toBe(10);
    expect(dialog.asked).toHaveLength(1);
    expect(vi.mocked(form.LoadFirmwareBuffer).mock.calls.map((c) => c[0])).toEqual(['']);
  });

  it('the dialog saves Dummy.bin where it says and loads it as Source by that name', async () => {
    const form = await start();
    form.LoadFirmwareBuffer = vi.fn().mockResolvedValue(1);
    const picked = new Map<string, Uint8Array>();
    dialog.next = fileHandle('My dummy.bin', picked);
    form.slotData[2]!.image.fill(0x33);
    await form.SaveDummyBin();
    expect(picked.get('My dummy.bin')!.length).toBe(0x40000);
    expect(form.logTextBox.Text).toBe('\r\nDummy.bin file saved to My dummy.bin\r\n');
    expect(vi.mocked(form.LoadFirmwareBuffer).mock.calls.map((c) => c[0])).toEqual(['My dummy.bin']);
  });
});

describe('SendPhatKeyVendorIntro', () => {
  async function started(statuses: number[]): Promise<Form1> {
    const form = await start();
    form.keyPortAddressLabel.Text = '0170';
    const next = [...statuses];
    form.SendPhatVendorIntro = vi.fn(() => Promise.resolve(next.shift() ?? 0));
    form.ProbeSpiFlashIdAndModel = vi.fn().mockResolvedValue(0);
    form.IdentifyFlashChip = vi.fn().mockResolvedValue(0);
    return form;
  }

  it('status 0x52 is the phat key mode', async () => {
    const form = await started([0x52]);
    expect(await form.SendPhatKeyVendorIntro()).toBe(1);
    expect(form.logTextBox.Text).toBe(
      'Sending Vendor Intro to port 0170\r\n\r\nSerial flash found with Status 0x52\r\n',
    );
    expect(form.flashTypeLabel.Text).toBe('Serial flash with status 0x52');
    expect(form.vendorIntroFlag).toBe(false);
  });

  it('status 0x72 means a drive that is not a stock phat: flash ID asked for, 0', async () => {
    const form = await started([0x72]);
    expect(await form.SendPhatKeyVendorIntro()).toBe(0);
    expect(form.logTextBox.Text).toContain('\r\nSerial flash found with Status 0x72\r\n');
    expect(form.logTextBox.Text).toContain('\r\nSending Device ID request to port 0170\r\n');
    expect(form.ProbeSpiFlashIdAndModel).toHaveBeenCalledTimes(1);
  });

  it('another status is logged in hex and the box offers to resend; anything but Yes ends it', async () => {
    const form = await started([0xa]);
    boxes.length = 0;
    expect(await form.SendPhatKeyVendorIntro()).toBe(0);
    expect(form.logTextBox.Text).toContain('Status 0xA\r\n');
    expect(boxes).toEqual([
      {
        text: 'To resend the command you should click Yes.\nPress and hold Probe 3 cable button... Probe MPX01... Then release cable button.\n\nPress Escape to cancel.',
        caption: 'MTK Vendor Intro failed',
      },
    ]);
    expect(form.SendPhatVendorIntro).toHaveBeenCalledTimes(1);
  });

  async function answeringYes(statuses: number[]): Promise<Form1> {
    const form = await started(statuses);
    const { MessageBox } = await import('../../src/forms/messagebox');
    vi.spyOn(MessageBox, 'Show').mockResolvedValue(DialogResult.Yes);
    return form;
  }

  it('Yes resends until 0x52 comes, with a dot for each try', async () => {
    const form = await answeringYes([0x00, 0x00, 0x13, 0x52]);
    expect(await form.SendPhatKeyVendorIntro()).toBe(1);
    expect(form.logTextBox.Text).toContain('Status 0x0\r\n');
    expect(form.logTextBox.Text).toContain('Re-sending Vendor Intro: \r\n..' + '.');
    expect(form.logTextBox.Text).toContain('\r\nSerial flash found with Status 0x52\r\n');
    expect(form.SendPhatVendorIntro).toHaveBeenCalledTimes(4);
    expect(form.flashTypeLabel.Text).toBe('Serial flash with status 0x52');
  });

  it('Escape ends the resending with "Aborted by User!"', async () => {
    const form = await answeringYes([0x00]);
    clock.escape = true;
    expect(await form.SendPhatKeyVendorIntro()).toBe(0);
    expect(form.logTextBox.Text).toContain('Re-sending Vendor Intro: \r\n\r\nAborted by User!\r\n');
    expect(form.SendPhatVendorIntro).toHaveBeenCalledTimes(1);
  });

  it('20 seconds of no answer end it with "Device Intro failed!"', async () => {
    const form = await answeringYes([0x00]);
    const original = form.SendPhatVendorIntro;
    form.SendPhatVendorIntro = vi.fn(async () => {
      clock.offset += 25000;
      return original();
    });
    expect(await form.SendPhatKeyVendorIntro()).toBe(0);
    expect(form.logTextBox.Text).toContain('\r\nDevice Intro failed!\r\n');
  });
});

describe('ReadPhatKeyFromDrive', () => {
  /** A key block whose bytes 97 to 112 are the key (and 98 to 113 the other try). */
  function keyBlock(): Uint8Array {
    const buf = new Uint8Array(256);
    for (let i = 0; i < 256; i++) buf[i] = (i * 5 + 3) & 0xff;
    return buf;
  }

  async function ready(
    verify: (key: Uint8Array) => number,
  ): Promise<{ form: Form1; verified: Uint8Array[] }> {
    const form = await start();
    const verified: Uint8Array[] = [];
    form.SendPhatKeyVendorIntro = vi.fn().mockResolvedValue(1);
    form.UsbReadPhatKeyBlock = vi.fn((_page: number, out: Uint8Array) => {
      out.set(keyBlock());
      return Promise.resolve(1);
    });
    form.PowerOffViaComDevice = vi.fn().mockResolvedValue(0);
    form.VerifyDriveKey = vi.fn((key: Uint8Array) => {
      verified.push(key.slice());
      return Promise.resolve(verify(key));
    });
    return { form, verified };
  }

  it('reads page 0x52, takes bytes 97 to 112, and on Verification keeps it in slot 2', async () => {
    const { form, verified } = await ready(() => 1);
    expect(await form.ReadPhatKeyFromDrive()).toBe(1);
    expect(form.UsbReadPhatKeyBlock).toHaveBeenCalledWith(0x52, expect.any(Uint8Array));
    expect(verified).toHaveLength(1);
    expect(same(verified[0]!, keyBlock().slice(97, 113))).toBe(true);
    expect(same(form.slotPointers[2]!.key.slice(0, 16), keyBlock().slice(97, 113))).toBe(true);
    expect(new TextDecoder().decode(form.slotPointers[2]!.firmwareVersion.slice(0, 16))).toBe(
      'PhatKey Extract ',
    );
    expect(form.slotPointers[2]!.firmwareVersion.slice(16).every((b) => b === 0)).toBe(true);
    expect(form.driveKeyStatusLabel.Text).toBe('Good');
    expect(form.driveKeyLabel.Text).toMatch(/^[0-9A-F]{32}$/);
    expect(form.driveKeyLabel.Text).toBe(
      Array.from(keyBlock().slice(97, 113), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(''),
    );
    expect(form.logTextBox.Text).toContain('\r\nExtracted drive key passed Verification !\r\n\r\n');
    expect(form.logTextBox.Text).toContain('key returned: ' + form.driveKeyLabel.Text + '\r\n');
    expect(boxes).toEqual([
      {
        text: 'Extract complete !\r\n\r\nTo continue, you must:\r\nEnsure probe is removed.. Power Off Drive... Wait 5 seconds...\r\nPower On...  then press OK',
        caption: 'PhatKey',
      },
    ]);
  });

  it('tries the key one byte later when the first fails', async () => {
    const { form, verified } = await ready((key) => (key[0] === keyBlock()[98] ? 1 : 0));
    expect(await form.ReadPhatKeyFromDrive()).toBe(1);
    expect(verified).toHaveLength(2);
    expect(same(form.slotPointers[2]!.key.slice(0, 16), keyBlock().slice(98, 114))).toBe(true);
  });

  it('a key that fails both is "bad", with the original\'s log line', async () => {
    const { form } = await ready(() => 0);
    expect(await form.ReadPhatKeyFromDrive()).toBe(0);
    expect(form.driveKeyStatusLabel.Text).toBe('bad');
    expect(form.driveKeyLabel.Text).toBe('');
    expect(form.logTextBox.Text).toContain('\r\nExtracted drive key failed Verification !\r\n\r\n');
    expect(form.slotPointers[2]!.key.every((b) => b === 0)).toBe(true);
  });

  it('without the intro there is no key and no box', async () => {
    const { form } = await ready(() => 1);
    form.SendPhatKeyVendorIntro = vi.fn().mockResolvedValue(0);
    expect(await form.ReadPhatKeyFromDrive()).toBe(0);
    expect(form.UsbReadPhatKeyBlock).not.toHaveBeenCalled();
    expect(boxes).toHaveLength(0);
  });

  it('with the CK3i the kit powers the drive off and on, and eight dots follow', async () => {
    const { form } = await ready(() => 1);
    form.PowerOffViaComDevice = vi.fn().mockResolvedValue(1);
    form.PowerOnViaComDevice = vi.fn().mockResolvedValue(1);
    expect(await form.ReadPhatKeyFromDrive()).toBe(1);
    expect(form.PowerOnViaComDevice).toHaveBeenCalledTimes(1);
    expect(boxes[0]!.text).toBe(
      'Extract complete !\r\n\r\nCK3i has powered off your drive.Before you continue, remove Probe 3... then press OK\r\n... CK3i will power on your the drive.  ',
    );
    expect(form.logTextBox.Text.startsWith('........')).toBe(true);
  });
});

describe('the Extract Phat Key button', () => {
  it("stops on no drive with the original's log line and box", async () => {
    const s = await startForm('mock=no-drive');
    s.form.logTextBox.Text = '';
    s.boxes.length = 0;
    await s.form.phatKeyButton_Click();
    expect(s.form.logTextBox.Text).toContain(
      '\r\nNo Drive Detected! DVDkey files extraction aborted! \r\n\r\n',
    );
    expect(s.boxes).toEqual([
      { text: '        No Drive Detected!\nPhatKey extraction aborted! ', caption: 'PhatKey' },
    ]);
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
    expect(s.form.driveKeyLabel.Text).toBe(' ');
    expect(s.form.phatKeyButton.Enabled).toBe(true);
  });

  it('runs the reads in the original\'s order and builds the dummy; "failed" when the key does', async () => {
    const form = await start();
    const order: string[] = [];
    const note = (name: string, value: number) =>
      vi.fn(() => {
        order.push(name);
        return Promise.resolve(value);
      });
    form.ReadPhatKeyFromDrive = note('key', 1);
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
    form.hasBackupFolder = false;
    await form.phatKeyButton_Click();
    expect(order).toEqual(['key', 'Key.bin', 'inquiry', 'secret', 'identify', 'serial', 'dummy']);

    order.length = 0;
    form.ReadAndSaveIdentify = note('identify', 0);
    form.logTextBox.Text = '';
    await form.phatKeyButton_Click();
    expect(order).toEqual(['key', 'Key.bin', 'inquiry', 'secret', 'identify']);
    expect(form.logTextBox.Text).toContain('\r\nPhatKey files extraction aborted! \r\n\r\n');
    expect(form.driveKeyStatusLabel.Text).toBe(' ');

    boxes.length = 0;
    form.ReadPhatKeyFromDrive = note('key', 0);
    form.logTextBox.Text = '';
    await form.phatKeyButton_Click();
    expect(boxes).toEqual([{ text: 'PhatKey failed!', caption: 'PhatKey' }]);
    expect(form.logTextBox.Text).toContain('\r\nPhatKey extraction failed!\r\n\r\n');
  });

  it('Dummy Only leaves Key.bin out', async () => {
    const form = await start();
    form.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    form.ReadPhatKeyFromDrive = vi.fn().mockResolvedValue(1);
    form.SaveKeyBin = vi.fn().mockResolvedValue(undefined);
    form.ReadAndSaveInquiry = vi.fn().mockResolvedValue(0);
    await form.phatKeyButton_Click();
    expect(form.SaveKeyBin).not.toHaveBeenCalled();
  });

  it('with the working folder and a verified Source key it goes on to Lite-On Erase', async () => {
    const form = await start();
    giveFolder(form);
    form.ReadPhatKeyFromDrive = vi.fn().mockResolvedValue(1);
    form.SaveKeyBin = vi.fn().mockResolvedValue(undefined);
    form.ReadAndSaveInquiry = vi.fn().mockResolvedValue(1);
    form.ReadLiteonSecretInquiry = vi.fn().mockResolvedValue(1);
    form.ReadAndSaveIdentify = vi.fn().mockResolvedValue(1);
    form.ReadAndSaveSerialBlock = vi.fn().mockResolvedValue(1);
    form.BuildDummyBin = vi.fn().mockResolvedValue(undefined);
    form.VerifyDriveKey = vi.fn().mockResolvedValue(1);
    form.SendLiteOnErase = vi.fn().mockResolvedValue(undefined);
    form.logTextBox.Text = '';
    await form.phatKeyButton_Click();
    expect(form.VerifyDriveKey).toHaveBeenCalledWith(form.slotPointers[1]!.key);
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Verified');
    expect(form.mtkDvdKeyStatusLabel.Text).toBe('Verified');
    expect(form.mainTabControl.SelectedTab).toBe(form.Benq);
    expect(form.logTextBox.Text).toContain(
      'Target Key verified, thanks C4eva !\r\nProceeding with LO-Erase\r\n',
    );
    expect(form.SendLiteOnErase).toHaveBeenCalledTimes(1);
  });
});

describe('the extraction on the simulated phat', () => {
  let lastPhat: SimPhat | null = null;

  async function phatForm(profile = 'liteon-phat'): Promise<Form1> {
    let drive: SimX360Device['drive'] | null = null;
    const s = await startForm(
      'mock=' + profile,
      (mock) => {
        drive = (mock.adapters[0] as SimX360Device).drive;
        lastPhat = drive.phat;
      },
      {
        // The user's power cycle that the "Extract complete !" box asks for.
        answer: (text) => {
          if (text.startsWith('Extract complete !')) {
            drive!.setPowered(false);
            drive!.setPowered(true);
          }
          return DialogResult.OK;
        },
      },
    );
    boxes = s.boxes;
    s.form.logTextBox.Text = '';
    boxes.length = 0;
    dialog.next = null;
    dialog.asked.length = 0;
    return s.form;
  }

  it('recovers the profile key, saves the five files and loads the dummy as Source', async () => {
    const form = await phatForm();
    const folder = giveFolder(form);
    await form.phatKeyButton_Click();

    expect(form.driveKeyStatusLabel.Text).toBe('Good');
    expect(same(form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
    expect(form.driveKeyLabel.Text).toBe(
      Array.from(SIM_PHAT_KEY, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(''),
    );
    expect([...folder.files.keys()].sort()).toEqual(
      ['Dummy.bin', 'Identify.bin', 'Inquiry.bin', 'Key.bin', 'Serial.bin'].sort(),
    );

    expect(same(folder.files.get('Key.bin')!, SIM_PHAT_KEY)).toBe(true);
    const inquiry = PHAT.inquiry!.slice(0, 96);
    expect(same(folder.files.get('Inquiry.bin')!, inquiry)).toBe(true);

    const identify = folder.files.get('Identify.bin')!;
    expect(identify.length).toBe(0x200);
    expect(same(identify.slice(0, 0xb4), form.slotPointers[2]!.identify.slice(0, 0xb4))).toBe(true);
    expect(identify.slice(0xb4).every((b) => b === 0)).toBe(true);
    // The simulated IDENTIFY PACKET DEVICE: the model name in words 27 to 46, bytes swapped in pairs.
    const model = String.fromCharCode(...Array.from({ length: 40 }, (_, i) => identify[54 + (i ^ 1)]!));
    expect(model).toContain('DG-16D2S');

    // Serial.bin as ReadAndSaveSerialBlock lays it out from INQUIRY and the secret block.
    const secret = lastPhat!.secretBlock();
    const serial = new Uint8Array(80).fill(0xff);
    serial.set(PHAT.inquiry!.slice(42, 62), 0);
    serial.set(secret.slice(0, 16), 24);
    serial.set(secret.slice(18, 20), 40);
    serial.set(secret.slice(2, 22), 44);
    serial.set(secret.slice(20, 22), 76);
    expect(same(folder.files.get('Serial.bin')!, serial)).toBe(true);

    // Dummy.bin from the same answers.
    const dummy = folder.files.get('Dummy.bin')!;
    expect(dummy.length).toBe(0x40000);
    expect(same(dummy.slice(0x2e00, 0x2e00 + 96), inquiry)).toBe(true);
    expect(same(dummy.slice(0x2f00, 0x2f60), inquiry)).toBe(true);
    expect(same(dummy.slice(0xa030, 0xa040), SIM_PHAT_KEY)).toBe(true);
    expect(same(dummy.slice(0x1ff00, 0x1ff50), serial)).toBe(true);
    expect(new TextDecoder().decode(dummy.slice(0x5fc0, 0x5fd0))).toBe('PhatKey Extract ');
    expect(dummy.slice(0x5fd0, 0x5fe0).every((b) => b === 0)).toBe(true);

    const log = form.logTextBox.Text;
    for (const line of [
      'Sending Vendor Intro to port ',
      '\r\nSerial flash found with Status 0x52\r\n',
      '\r\nExtracted drive key passed Verification !\r\n\r\n',
      '\r\nKey data saved to ' + FOLDER_PATH + '\\Key.bin\r\n',
      '\r\nInquiry String saved to ' + FOLDER_PATH + '\\Inquiry.bin\r\n',
      '\r\nIdentify String saved to ' + FOLDER_PATH + '\\Identify.bin\r\n',
      '\r\nSerial String saved to ' + FOLDER_PATH + '\\Serial.bin\r\n',
      '\r\nDummy.bin file saved to ' + FOLDER_PATH + '\\Dummy.bin\r\n',
    ]) {
      expect(log).toContain(line);
    }
    expect(boxes.map((b) => b.caption)).toEqual(['PhatKey']);
    expect(form.slotPointers[0]!.fileName.some((b) => b !== 0)).toBe(true);
    expect(form.phatKeyButton.Enabled).toBe(true);
  });

  it('Dummy Only saves only Dummy.bin', async () => {
    const form = await phatForm();
    const folder = giveFolder(form);
    form.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    await form.phatKeyButton_Click();
    expect([...folder.files.keys()]).toEqual(['Dummy.bin']);
    expect(same(form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
  });

  it('a drive left in vendor mode ends it at once, with the box', async () => {
    const form = await phatForm('liteon-phat-ixtreme');
    const folder = giveFolder(form);
    expect(await form.SendPhatVendorIntro()).toBe(0x72);
    await form.phatKeyButton_Click();
    expect(form.logTextBox.Text).toContain(
      '\r\nDrive in Vendor Mode! DVDkey files extraction aborted! \r\n\r\n',
    );
    expect(boxes).toEqual([
      { text: '        Drive in Vendor Mode!\nPhatKey extraction aborted! ', caption: 'PhatKey' },
    ]);
    expect(form.driveKeyStatusLabel.Text).toBe(' ');
    expect(folder.files.size).toBe(0);
    expect(form.phatKeyButton.Enabled).toBe(true);
  });

  it('a drive that takes the intro with 0x72 (no key mode) fails the extraction', async () => {
    const form = await phatForm('liteon-phat-ixtreme');
    await form.phatKeyButton_Click();
    expect(boxes.map((b) => b.text)).toEqual(['PhatKey failed!']);
    expect(form.logTextBox.Text).toContain('\r\nPhatKey extraction failed!\r\n\r\n');
  });
});

describe('SendPhatKeyVendorIntro on the simulated phat', () => {
  async function stock(profile: string): Promise<{ form: Form1; phat: SimPhat }> {
    let phat: SimPhat | null = null;
    const s = await startForm('mock=' + profile, (mock) => {
      phat = (mock.adapters[0] as SimX360Device).drive.phat;
    });
    boxes = s.boxes;
    s.form.logTextBox.Text = '';
    boxes.length = 0;
    return { form: s.form, phat: phat! };
  }

  it('a stock drive answers 0x52', async () => {
    const { form } = await stock('liteon-phat');
    expect(await form.SendPhatKeyVendorIntro()).toBe(1);
    expect(form.flashTypeLabel.Text).toBe('Serial flash with status 0x52');
    expect(form.logTextBox.Text).toContain('\r\nSerial flash found with Status 0x52\r\n');
    expect(boxes).toHaveLength(0);
  });

  it('a drive that takes the intro with 0x72 gets its flash ID asked for, and 0', async () => {
    const { form } = await stock('liteon-phat-ixtreme');
    expect(await form.SendPhatKeyVendorIntro()).toBe(0);
    expect(form.logTextBox.Text).toContain('\r\nSerial flash found with Status 0x72\r\n');
    expect(form.logTextBox.Text).toContain('\r\nSending Device ID request to port ');
    expect(form.flashTypeLabel.Text).toBe('Serial flash with status 0x72');
  });

  it('a refused intro offers the resend; Yes tries again until the drive answers', async () => {
    const { form, phat } = await stock('liteon-phat');
    phat.introRefusals = 2;
    const { MessageBox } = await import('../../src/forms/messagebox');
    vi.spyOn(MessageBox, 'Show').mockResolvedValue(DialogResult.Yes);
    expect(await form.SendPhatKeyVendorIntro()).toBe(1);
    expect(phat.introRefusals).toBe(0);
    expect(form.logTextBox.Text).toContain('Re-sending Vendor Intro: \r\n');
    expect(form.logTextBox.Text).toContain('\r\nSerial flash found with Status 0x52\r\n');
  });

  it('a refused intro and No ends it with 0', async () => {
    const { form, phat } = await stock('liteon-phat');
    phat.introRefusals = 1;
    expect(await form.SendPhatKeyVendorIntro()).toBe(0);
    expect(boxes.map((b) => b.caption)).toEqual(['MTK Vendor Intro failed']);
    expect(form.logTextBox.Text).not.toContain('Re-sending');
  });

  it('Escape stops the resending', async () => {
    const { form, phat } = await stock('liteon-phat');
    phat.introRefusals = 1000;
    const { MessageBox } = await import('../../src/forms/messagebox');
    vi.spyOn(MessageBox, 'Show').mockResolvedValue(DialogResult.Yes);
    clock.escape = true;
    expect(await form.SendPhatKeyVendorIntro()).toBe(0);
    expect(form.logTextBox.Text).toContain('\r\nAborted by User!\r\n');
  });
});
