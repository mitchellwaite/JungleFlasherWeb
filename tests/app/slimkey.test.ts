// @vitest-environment happy-dom
// SlimKey (DVDKey 32's button for the Lite-On slims): slimKeyButton_Click, RunSlimKeyExtraction, ExtractSlimKey,
// ReadDriveIdentify, ReadAndSaveSlimInquiry, SaveSlimSerialBlock, MatchSlimDriveHashes and BuildSlimDummyBin, on the
// simulated DG-16D4S of each stock revision. The keys are the simulator's synthetic patterns, compared by equality and
// never printed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep, and a real clock.
vi.mock('../../src/time', () => ({
  sleep: () => Promise.resolve(),
  timeGetTime: () => performance.now(),
  Beep: () => Promise.resolve(),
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

import { SLIM_HASHES } from '../../src/firmware/slimhashes';
import { CheckState, DialogResult } from '../../src/forms/core';
import type { SimX360Device } from '../../src/usb/sim';
import { getProfile } from '../../src/usb/sim';
import { SLIM_HASH_PATHS } from '../../src/usb/sim/slimhashes';
import {
  SIM_OTHER_SLIM_KEY,
  SIM_SLIM_BARCODE,
  SIM_SLIM_KEY,
  SLIM_KINDS,
  slimImage,
  type SlimStockKind,
} from '../../src/usb/sim/slimimage';
import { SIM_SLIM_SERIAL_INQUIRY } from '../../src/usb/sim/slimareas';
import type { SimSlimSecure } from '../../src/usb/sim/slimsecure';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

beforeEach(() => {
  dialog.next = null;
  dialog.asked.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** A folder in memory: the files by name. */
class FakeFolder {
  readonly files = new Map<string, Uint8Array>();
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandle> {
    if (!this.files.has(name) && !options?.create) {
      return Promise.reject(new DOMException('not found', 'NotFoundError'));
    }
    return Promise.resolve({
      name,
      createWritable: () => {
        let written = new Uint8Array(0);
        return Promise.resolve({
          write: (bytes: Uint8Array) => {
            written = bytes.slice();
            return Promise.resolve();
          },
          close: () => {
            this.files.set(name, written);
            return Promise.resolve();
          },
        });
      },
    } as unknown as FileSystemFileHandle);
  }
}

const FOLDER_PATH = 'C:\\Jobs\\Test';

interface Started {
  form: Form1;
  sim: SimSlimSecure;
  dev: SimX360Device;
  folder: FakeFolder | null;
  boxes: { text: string; caption: string }[];
}

/**
 * A form on a simulated drive, with a working folder unless `folder` is false; the unlock box answers `unlock`
 * (Yes sends the password, which the locked profiles need), every other box OK. The log starts empty.
 */
async function start(
  profile: string,
  options: { unlock?: DialogResult; folder?: boolean; vendorStatus?: number } = {},
): Promise<Started> {
  const { form, mock, boxes } = await startForm(
    `mock=${profile}`,
    (mock) => {
      if (options.vendorStatus) (mock.adapters[0] as SimX360Device).drive.vendorStatus = options.vendorStatus;
    },
    {
      answer: (text) =>
        text === 'Do you wish to send Unlock to Slim'
          ? (options.unlock ?? DialogResult.Yes)
          : DialogResult.OK,
    },
  );
  const dev = mock.adapters[0] as SimX360Device;
  let folder: FakeFolder | null = null;
  if (options.folder !== false) {
    folder = new FakeFolder();
    form.hasBackupFolder = true;
    form.workingFolderPath = FOLDER_PATH;
    form.workingFolder = folder as unknown as FileSystemDirectoryHandle;
  }
  form.logTextBox.Text = '';
  boxes.length = 0;
  return { form, sim: dev.drive.slimSecure!, dev, folder, boxes };
}

/** The log with the key's hex (the one place the original prints it) left out, and the hex dumps' lines. */
function logLines(form: Form1): string[] {
  return form.logTextBox.Text.replace(/Key: [0-9A-F]{32} /, 'Key: <key> ')
    .split('\r\n')
    .filter((line) => line !== '' && !/^[0-9A-F]{4}: /.test(line));
}

const REVISIONS: {
  kind: SlimStockKind;
  profile: string;
  subtype: number;
  osig: string;
  /** What MatchSlimDriveHashes leaves at 0x3F000 to 0x3F003 (and 0x1F000) of the revision's drive. */
  markers: number[];
  at1f000?: number;
}[] = [
  {
    kind: 'stock9504',
    profile: 'liteon-slim',
    subtype: 1,
    osig: 'PLDS    DG-16D4S        9504',
    markers: [0xff, 0xff, 0xff, 0xff],
  },
  {
    kind: 'stock0225',
    profile: 'liteon-slim-0225',
    subtype: 2,
    osig: 'PLDS    DG-16D4S        0225',
    markers: [0xff, 0xff, 0xff, 0xff],
    at1f000: 0x60,
  },
  {
    kind: 'stock0401',
    profile: 'liteon-slim-0401',
    subtype: 3,
    osig: 'PLDS    DG-16D4S        0401',
    markers: [0xbb, 1, 0xff, 0xff],
  },
  {
    kind: 'stock0272',
    profile: 'liteon-slim-0272',
    subtype: 4,
    osig: 'PLDS    DG-16D4S        0272',
    markers: [0xff, 0xff, 0xff, 0xff],
  },
  {
    kind: 'stock1071',
    profile: 'liteon-slim-1071',
    subtype: 5,
    osig: 'PLDS    DG-16D4S        1071',
    markers: [0xbb, 1, 0xff, 0xff],
  },
];

describe('SlimKey on a DG-16D4S of each revision', () => {
  for (const r of REVISIONS) {
    it(`${r.osig.slice(-4)}: the log, the five files, and the Dummy.bin as the Source`, async () => {
      const { form, sim, folder } = await start(r.profile);
      await form.slimKeyButton_Click();

      // The log, from the unlock to the dummy (hex dumps and the key's hex are left out of what is compared).
      expect(logLines(form).slice(0, 4)).toEqual([
        'Drive is Slim Lite-On.. ',
        'Sending Password to Drive on port 0x0000',
        'Done!',
        'Sending Vendor Intro to port 0x0000',
      ]);
      const text = form.logTextBox.Text;
      expect(text).toContain('Serial flash found with Status 0x72');
      expect(text).toContain('............\r\nKey: ');
      expect(text).toMatch(
        / is verified, Thanks C4eva\r\n\r\nGrabbing Key sector: \.{16}\r\nKey Sector verified\.\r\n/,
      );
      expect(text).toContain('Grabbing Serial info: ........\r\n\r\n');
      expect(text).toContain('Hashing Drive: ................');
      expect(text).not.toContain('Unknown Hash');
      expect(text).not.toContain('failed');
      expect(text).toContain('Key data saved to ' + FOLDER_PATH + '\\Key.bin\r\n');
      expect(text).toContain('\r\nInquiry String saved to ' + FOLDER_PATH + '\\Inquiry.bin\r\n');
      expect(text).toContain('\r\nIdentify String saved to ' + FOLDER_PATH + '\\Identify.bin\r\n');
      expect(text).toContain('\r\nSerial String saved to ' + FOLDER_PATH + '\\Serial.bin\r\n');
      expect(text).toContain('\r\nDummy.bin file saved to ' + FOLDER_PATH + '\\Dummy.bin\r\n');
      // The order: the files, then the hashing, then the dummy.
      expect(text.indexOf('Key data saved')).toBeLessThan(text.indexOf('Inquiry String saved'));
      expect(text.indexOf('Serial String saved')).toBeLessThan(text.indexOf('Hashing Drive: '));
      expect(text.indexOf('Hashing Drive: ')).toBeLessThan(text.indexOf('Dummy.bin file saved'));

      // The files.
      expect([...folder!.files.keys()]).toEqual([
        'Key.bin',
        'Inquiry.bin',
        'Identify.bin',
        'Serial.bin',
        'Dummy.bin',
      ]);
      const key = sim.key;
      expect(same(folder!.files.get('Key.bin')!, key)).toBe(true);
      const inquiry = getProfile(r.profile).inquiry!;
      expect(folder!.files.get('Inquiry.bin')!.length).toBe(96);
      expect(same(folder!.files.get('Inquiry.bin')!, inquiry.subarray(0, 96))).toBe(true);
      const identify = folder!.files.get('Identify.bin')!;
      expect(identify.length).toBe(512);
      expect(identify.subarray(0xb4).every((b) => b === 0)).toBe(true);
      // The drive's IDENTIFY serial is its barcode, INQUIRY bytes 96 on (byte pairs swapped).
      expect(String.fromCharCode(...identify.subarray(0x14, 0x14 + 4))).toBe(swapped4(inquiry.subarray(96)));
      // Serial.bin: the image's serial block's 80 bytes with the INQUIRY barcode over the first 20 and FF at 20 to 23, FF to 0x80.
      const image = slimImage({ kind: r.kind, key, serial: SIM_SLIM_BARCODE });
      const serial = new Uint8Array(0xe0).fill(0xff);
      serial.set(image.subarray(0x1ff00, 0x1ff50));
      serial.set(inquiry.subarray(96, 116), 0);
      serial.fill(0xff, 20, 24);
      // The record's union holds the serial's INQUIRY (96 bytes) at 0x80, where the 0xE0 bytes of Serial.bin end.
      serial.set(new TextEncoder().encode(SIM_SLIM_SERIAL_INQUIRY.padEnd(96, ' ')), 0x80);
      expect(same(folder!.files.get('Serial.bin')!, serial)).toBe(true);

      // Dummy.bin, built piece by piece from what the drive gave.
      const dummy = folder!.files.get('Dummy.bin')!;
      expect(dummy.length).toBe(0x40000);
      const expected = new Uint8Array(0x40000);
      expected.set(image.subarray(0x2a000, 0x2b000), 0x2a000);
      expected.set(r.markers, 0x3f000);
      if (r.at1f000) expected[0x1f000] = r.at1f000;
      const swapped = new Uint8Array(512);
      swapped.set(identify.subarray(0, 0xb4));
      for (let i = 46; i < 93; i += 2) {
        swapped[i] = identify[i + 1]!;
        swapped[i + 1] = identify[i]!;
      }
      expected.set(swapped, 0x2c00);
      expected.set(inquiry.subarray(0, 116), 0x2e00);
      // 0x2F00 is slot 2's Lite-On INQUIRY, which SlimKey never reads: zeros.
      expected.set(new TextEncoder().encode('SlimKey Extract '), 0x5fc0);
      expected.fill(0xff, 0xa000, 0xb000);
      expected.set([0x7f], 0xa000);
      expected.set(
        [0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xfa],
        0xa020,
      );
      expected.set(key, 0xa030);
      expected.set(serial, 0x1ff00);
      expect(same(dummy, expected)).toBe(true);

      // Loaded as the Source, parsed as the drive's own revision, its key the drive's.
      expect(form.slotPointers[0]!.type).toBe(5);
      expect(form.slotPointers[0]!.subtype).toBe(r.subtype);
      expect(text).toContain('Firmware Osig: [' + r.osig + ']');
      expect(same(form.slotPointers[0]!.key, key)).toBe(true);
      expect(same(form.slotData[0]!.image, dummy)).toBe(true);
      expect(text).not.toContain('Key sector area is incomplete');
    });
  }

  it('the buttons are disabled meanwhile and come back; the labels are cleared first', async () => {
    const { form } = await start('liteon-slim');
    const seen: boolean[] = [];
    const real = form.IdentifySelectedDrive.bind(form);
    form.IdentifySelectedDrive = async () => {
      seen.push(form.slimKeyButton.Enabled);
      expect(form.driveKeyLabel.Text).toBe('');
      return real();
    };
    expect(form.slimKeyButton.Enabled).toBe(true);
    await form.slimKeyButton_Click();
    expect(seen[0]).toBe(false);
    expect(form.slimKeyButton.Enabled).toBe(true);
  });

  it("the drive's hashes decide the markers in the dummy: the 0225's are B, and 0x1F000 is 0x60", async () => {
    const { form, folder } = await start('liteon-slim-0225');
    await form.slimKeyButton_Click();
    const dummy = folder!.files.get('Dummy.bin')!;
    expect(dummy[0x1f000]).toBe(0x60);
    expect([...dummy.subarray(0x3f000, 0x3f004)]).toEqual([0xff, 0xff, 0xff, 0xff]);
  });

  it("the 0401 (group C) marks 0x3F000 with 0xBB and 0x3F001 with 1; its third hash is the 0225's", async () => {
    const { form, folder } = await start('liteon-slim-0401');
    await form.slimKeyButton_Click();
    expect([...folder!.files.get('Dummy.bin')!.subarray(0x3f000, 0x3f004)]).toEqual([0xbb, 1, 0xff, 0xff]);
  });
});

describe('MatchSlimDriveHashes', () => {
  function hashesOf(list: readonly Uint8Array[]): Uint8Array {
    const out = new Uint8Array(256).fill(0xee);
    list.forEach((h, i) => out.set(h, i * 16));
    return out;
  }

  it('every path through the tables sets its markers (and the B group 0x1F000)', async () => {
    const { form } = await start('liteon-slim', { folder: false });
    for (const [name, path] of Object.entries(SLIM_HASH_PATHS)) {
      form.slotData[2]!.image.fill(0x11);
      form.logTextBox.Text = '';
      expect(form.MatchSlimDriveHashes(hashesOf(path.hashes)), name).toBe(1);
      const image = form.slotData[2]!.image;
      expect([...image.subarray(0x3f000, 0x3f004)], name).toEqual(path.markers);
      // The two bytes after them are set to FF first and kept.
      expect([...image.subarray(0x3f004, 0x3f006)], name).toEqual([0xff, 0xff]);
      expect(image[0x1f000], name).toBe(path.at1f000 ?? 0x11);
      expect(form.logTextBox.Text, name).toBe('\r\n');
    }
  });

  it('an unknown hash logs "Unknown Hash n" and returns 0; the markers set before it stay', async () => {
    const { form } = await start('liteon-slim', { folder: false });
    const known = SLIM_HASH_PATHS.C2_C4!.hashes;
    const bad = new Uint8Array(16).fill(0x5a);
    for (const n of [1, 2, 3]) {
      form.slotData[2]!.image.fill(0x11);
      form.logTextBox.Text = '';
      const list = known.map((h, i) => (i === n ? bad : h));
      expect(form.MatchSlimDriveHashes(hashesOf(list))).toBe(0);
      expect(form.logTextBox.Text).toBe('Unknown Hash ' + n + '\r\n');
    }
    // C: the third hash unknown leaves 0x3F000 = 0xBB and 0x3F001 = 1 (0x3F002 and 0x3F003 are the FF it started with).
    form.slotData[2]!.image.fill(0x11);
    form.MatchSlimDriveHashes(hashesOf(known.map((h, i) => (i === 2 ? bad : h))));
    expect([...form.slotData[2]!.image.subarray(0x3f000, 0x3f004)]).toEqual([0xbb, 1, 0xff, 0xff]);
    form.logTextBox.Text = '';
    expect(form.MatchSlimDriveHashes(new Uint8Array(256))).toBe(0);
    expect(form.logTextBox.Text).toBe('Unknown Hash 0\r\n');
  });

  it("the tables are JungleFlasher's: the A group's first hash starts EF B4 86 0E", () => {
    expect([...SLIM_HASHES.hashA0.subarray(0, 4)]).toEqual([0xef, 0xb4, 0x86, 0x0e]);
    expect(Object.keys(SLIM_HASHES)).toHaveLength(35);
  });

  it('SlimKey with a drive whose hashes are unknown still builds and saves the dummy (the result is ignored)', async () => {
    const { form, sim, folder } = await start('liteon-slim');
    sim.hashes.set(2, new Uint8Array(16).fill(0x77));
    await form.slimKeyButton_Click();
    expect(form.logTextBox.Text).toContain('Hashing Drive: ................Unknown Hash 2\r\n');
    const dummy = folder!.files.get('Dummy.bin')!;
    // A: 0x3F000 and 0x3F001 were set (FF), the rest is as the table left it.
    expect([...dummy.subarray(0x3f000, 0x3f004)]).toEqual([0xff, 0xff, 0xff, 0xff]);
    expect(form.logTextBox.Text).toContain('Dummy.bin file saved to ' + FOLDER_PATH + '\\Dummy.bin');
  });

  it('a hash read that fails logs "x" and stops; the rest of the hashes are zeros, so Hash 0 is unknown', async () => {
    const { form } = await start('liteon-slim');
    let reads = 0;
    const real = form.ReadSecureModePage.bind(form);
    form.ReadSecureModePage = (a, b, c, out) => (++reads > 2 ? Promise.resolve(0) : real(a, b, c, out));
    await form.slimKeyButton_Click();
    expect(form.logTextBox.Text).toContain('Hashing Drive: ..xUnknown Hash 2\r\n');
  });
});

describe('the refusals', () => {
  it('no drive: the log line and the box, and nothing else', async () => {
    const { form, boxes } = await start('no-drive', { folder: false });
    await form.slimKeyButton_Click();
    expect(form.logTextBox.Text).toContain(
      '\r\nNo Drive Detected! DVDkey files extraction aborted! \r\n\r\n',
    );
    expect(boxes.at(-1)).toEqual({
      text: '        No Drive Detected!\nSlimKey extraction aborted! ',
      caption: 'SlimKey',
    });
    expect(form.driveKeyStatusLabel.Text).toBe(' ');
    expect(form.driveKeyLabel.Text).toBe(' ');
    expect(form.logTextBox.Text).not.toContain('Hashing Drive');
    expect(form.slimKeyButton.Enabled).toBe(true);
  });

  it('a drive in vendor mode: the log line and the box', async () => {
    const { form, boxes } = await start('liteon-slim', { folder: false, vendorStatus: 0x72 });
    await form.slimKeyButton_Click();
    expect(form.logTextBox.Text).toContain(
      '\r\nDrive in Vendor Mode! DVDkey files extraction aborted! \r\n\r\n',
    );
    expect(boxes.at(-1)).toEqual({
      text: '        Drive in Vendor Mode!\nSlimKey extraction aborted! ',
      caption: 'SlimKey',
    });
    expect(form.logTextBox.Text).not.toContain('Sending Password');
  });

  it('Cancel on the unlock question ends the extraction: "SlimKey failed!" and its log line, no password sent', async () => {
    const { form, boxes, sim, folder } = await start('liteon-slim', { unlock: DialogResult.Cancel });
    await form.slimKeyButton_Click();
    expect(boxes.map((b) => b.text)).toContain('Do you wish to send Unlock to Slim');
    expect(boxes.map((b) => [b.text, b.caption])).toContainEqual(['SlimKey failed!', 'SlimKey']);
    expect(form.logTextBox.Text).toContain('\r\nSlimKey extraction failed!\r\n\r\n');
    expect(form.logTextBox.Text).not.toContain('Sending Password');
    expect(sim.passwordsAccepted + sim.passwordsRefused).toBe(0);
    expect(folder!.files.size).toBe(0);
    expect(form.driveKeyStatusLabel.Text).toBe(' ');
  });

  it('No goes on without the unlock: a locked drive then fails at the vendor intro, an unlocked one extracts', async () => {
    const locked = await start('liteon-slim', { unlock: DialogResult.No });
    await locked.form.slimKeyButton_Click();
    expect(locked.form.logTextBox.Text).not.toContain('Sending Password');
    expect(locked.form.logTextBox.Text).toContain('SlimKey extraction failed!');
    expect(locked.folder!.files.size).toBe(0);

    const open = await start('liteon-slim-unlocked', { unlock: DialogResult.No });
    await open.form.slimKeyButton_Click();
    expect(open.form.logTextBox.Text).not.toContain('Sending Password');
    expect([...open.folder!.files.keys()]).toContain('Dummy.bin');
  });

  it('a key that does not verify: its line, "SlimKey failed!", and no key sector read', async () => {
    const { form, dev, sim, folder, boxes } = await start('liteon-slim');
    // The vendor key block gives another key than the one the drive's secure side holds.
    // (A pattern whose key block ReadSlimDriveKey takes: SIM_OTHER_SLIM_KEY's would have equal bytes 127 to 131.)
    const wrong = Uint8Array.from({ length: 16 }, (_, i) => 0xc0 + i * 3);
    dev.drive.phat!.slimKey = () => wrong;
    await form.slimKeyButton_Click();
    expect(logLines(form).some((l) => l.endsWith(' verification failed !') && l.startsWith('Key: '))).toBe(
      true,
    );
    expect(form.logTextBox.Text).not.toContain('Grabbing Key sector');
    expect(boxes.at(-1)).toEqual({ text: 'SlimKey failed!', caption: 'SlimKey' });
    expect(folder!.files.size).toBe(0);
    expect(sim.secureLog.filter((l) => l.page === 0x21)).toEqual([]);
    expect(form.driveKeyStatusLabel.Text).toBe(' ');
  });

  it('a key sector that does not hold the key: "Key Sector NOT verified !" and "SlimKey failed!"', async () => {
    const { form, sim, folder, boxes } = await start('liteon-slim');
    const other = slimImage({ kind: 'stock9504', key: SIM_OTHER_SLIM_KEY, serial: SIM_SLIM_BARCODE });
    sim.areas.set(0, (b, c) => other.slice(0x2a000 + b * 256 + c, 0x2a000 + b * 256 + c + 16));
    await form.slimKeyButton_Click();
    expect(form.logTextBox.Text).toContain(
      'Grabbing Key sector: ................\r\nKey Sector NOT verified !\r\n',
    );
    expect(form.logTextBox.Text).not.toContain('Grabbing Serial info');
    expect(boxes.at(-1)).toEqual({ text: 'SlimKey failed!', caption: 'SlimKey' });
    expect(folder!.files.size).toBe(0);
  });

  it('a block read that fails ends ExtractSlimKey (the original returns with the wait cursor on)', async () => {
    const { form, boxes } = await start('liteon-slim');
    let reads = 0;
    form.ReadDriveBlockSecure = () => Promise.resolve(++reads <= 3 ? 1 : 0);
    expect(await form.ExtractSlimKey()).toBe(0);
    expect(form.logTextBox.Text).toContain('Grabbing Key sector: ');
    expect(form.logTextBox.Text).not.toContain('Key Sector');
    expect(boxes.map((b) => b.caption)).not.toContain('Warning');
  });

  it('a DG-16D5S: the D4S unlock does not open it, and SlimKey fails; unlocked, it has no D4S key block either', async () => {
    const locked = await start('liteon-slim2', { folder: false });
    await locked.form.slimKeyButton_Click();
    expect(locked.form.logTextBox.Text).toContain('Sending Password');
    expect(locked.form.logTextBox.Text).toContain('SlimKey extraction failed!');
    // The D5S takes another packet than the D4S's: it is an invalid command to it, not a refused password.
    expect(locked.sim.passwordsAccepted + locked.sim.passwordsRefused).toBe(0);

    const open = await start('liteon-slim2-unlocked', { unlock: DialogResult.No, folder: false });
    await open.form.slimKeyButton_Click();
    expect(open.boxes.at(-1)).toEqual({ text: 'SlimKey failed!', caption: 'SlimKey' });
    expect(open.form.logTextBox.Text).not.toContain('Grabbing Key sector');
  });
});

describe('the files, as the original saves them', () => {
  it('"Dummy.bin only" saves the dummy and none of the four others', async () => {
    const { form, folder } = await start('liteon-slim');
    form.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    await form.slimKeyButton_Click();
    expect([...folder!.files.keys()]).toEqual(['Dummy.bin']);
    expect(form.logTextBox.Text).not.toContain('Key data saved');
    expect(form.logTextBox.Text).not.toContain('String saved');
    // The serial block, hashes and dummy are built all the same.
    expect(form.logTextBox.Text).toContain('Hashing Drive: ');
    expect(folder!.files.get('Dummy.bin')![0xa030]).toBe(SIM_SLIM_KEY[0]);
  });

  it('with no working folder each file goes through the save dialog, proposing its name; Cancel saves nothing', async () => {
    const { form } = await start('liteon-slim', { folder: false });
    await form.slimKeyButton_Click();
    expect(dialog.asked.map((o) => (o as { fileName: string }).fileName)).toEqual([
      'Key.bin',
      'Inquiry.bin',
      'Identify.bin',
      'Serial.bin',
      'Dummy.bin',
    ]);
    expect(dialog.asked.every((o) => (o as { startIn: unknown }).startIn === null)).toBe(true);
    // The dummy is the Source all the same (loaded from memory, with no name).
    expect(form.slotPointers[0]!.type).toBe(5);
    expect(form.logTextBox.Text).not.toContain('saved to');
  });

  it('a name taken in the working folder goes to the dialog; the dummy goes to Dummy_1.bin', async () => {
    const { form, folder } = await start('liteon-slim');
    const old = new Uint8Array([1, 2, 3]);
    folder!.files.set('Key.bin', old);
    folder!.files.set('Dummy.bin', old);
    const picked = new FakeFolder();
    dialog.next = await picked.getFileHandle('Elsewhere.bin', { create: true });
    await form.slimKeyButton_Click();
    expect(folder!.files.get('Key.bin')).toBe(old);
    // The dialog's file took the key, the first thing asked.
    expect(same(picked.files.get('Elsewhere.bin')!, SIM_SLIM_KEY)).toBe(true);
    expect(form.logTextBox.Text).toContain('Key data saved to Elsewhere.bin\r\n\r\n');
    expect(folder!.files.get('Dummy.bin')).toBe(old);
    expect(folder!.files.get('Dummy_1.bin')!.length).toBe(0x40000);
    expect(form.logTextBox.Text).toContain('Dummy.bin file saved to ' + FOLDER_PATH + '\\Dummy_1.bin\r\n');
  });
});

/** Four bytes as an ATA string holds them: each pair swapped. */
const swapped4 = (b: Uint8Array): string => String.fromCharCode(b[1]!, b[0]!, b[3]!, b[2]!);

describe('ReadDriveIdentify, ReadAndSaveSlimInquiry, SaveSlimSerialBlock', () => {
  it('ReadDriveIdentify logs the 512-byte dump and keeps the first 0xB4 bytes in slot 2', async () => {
    const { form } = await start('liteon-slim', { folder: false });
    expect(await form.ReadDriveIdentify()).toBe(1);
    const text = form.logTextBox.Text;
    expect(text.split('\r\n').filter((l) => /^[0-9A-F]{4}: /.test(l))).toHaveLength(32);
    expect(text.endsWith('\r\n\r\n')).toBe(true);
    expect(String.fromCharCode(...form.slotPointers[2]!.identify.subarray(0x14, 0x18))).toBe(
      swapped4(getProfile('liteon-slim').inquiry!.subarray(96)),
    );
  });

  it('ReadDriveIdentify and ReadAndSaveSlimInquiry are 0 with no port in the list', async () => {
    const { form } = await start('no-drive', { folder: false });
    form.ioPortComboBox.Items.Clear();
    expect(await form.ReadDriveIdentify()).toBe(0);
    expect(await form.ReadAndSaveSlimInquiry()).toBe(0);
  });

  it('ReadAndSaveSlimInquiry: 116 bytes into slot 2, the barcode as the serial, Inquiry.bin the first 96', async () => {
    const { form, folder } = await start('liteon-slim');
    expect(await form.ReadAndSaveSlimInquiry()).toBe(1);
    const inquiry = getProfile('liteon-slim').inquiry!;
    expect(same(form.slotPointers[2]!.inquiry.subarray(0, 116), inquiry)).toBe(true);
    expect(String.fromCharCode(...form.slotPointers[2]!.serial.subarray(0, 20))).toBe(
      SIM_SLIM_BARCODE.padEnd(20, ' '),
    );
    expect(folder!.files.get('Inquiry.bin')!.length).toBe(96);
    expect(form.logTextBox.Text.startsWith('0000: 05 80 00 32 5B ')).toBe(true);
  });

  it('SaveSlimSerialBlock: FF over bytes 20 to 23, the first 80 logged, Serial.bin the whole 0xE0', async () => {
    const { form, folder } = await start('liteon-slim');
    form.slotPointers[2]!.serial.fill(0x41, 0, 0xe0);
    expect(await form.SaveSlimSerialBlock()).toBe(1);
    const serial = folder!.files.get('Serial.bin')!;
    expect(serial.length).toBe(0xe0);
    expect([...serial.subarray(18, 26)]).toEqual([0x41, 0x41, 0xff, 0xff, 0xff, 0xff, 0x41, 0x41]);
    expect(serial.subarray(80).every((b) => b === 0x41)).toBe(true);
    expect(form.logTextBox.Text.split('\r\n').filter((l) => /^[0-9A-F]{4}: /.test(l))).toHaveLength(5);
    expect(form.slotPointers[2]!.serial[20]).toBe(0xff);
  });

  it("the unmet check in RunSlimKeyExtraction: 0x1F000 is 0x7D only when slot 2's own serial[3] is 54", async () => {
    // slotData[2].serial[3] is the record slotData keeps; nothing in the path fills it, so the 0x60 stays.
    const { form, folder } = await start('liteon-slim-0225');
    await form.slimKeyButton_Click();
    expect(folder!.files.get('Dummy.bin')![0x1f000]).toBe(0x60);
  });
});

describe('the simulated drive', () => {
  it('every stock revision profile has its own image and hash group, and its INQUIRY from the revision table', () => {
    for (const r of REVISIONS) {
      const profile = getProfile(r.profile);
      expect(profile.slimSecure!.hashes).toHaveLength(4);
      expect(String.fromCharCode(...profile.inquiry!.subarray(8, 36))).toBe(r.osig);
      expect(same(profile.inquiry!.subarray(0, 96), SLIM_KINDS[r.kind].inquiry!.subarray(0, 96))).toBe(true);
      expect(String.fromCharCode(...profile.inquiry!.subarray(96, 113))).toBe(SIM_SLIM_BARCODE);
    }
  });
});
