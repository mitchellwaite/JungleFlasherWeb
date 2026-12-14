// @vitest-environment happy-dom
// The Hitachi tab's operations (RunHitachiOperation, Form1.h), each run end to end on the simulated GDR-3120L
// (src/usb/sim/hitachi.ts) with synthetic images only (buildHitachiImage): the log line by line where it matters,
// the message boxes, and the simulated drive's flash afterwards. The stock and LT-Plus "files" the auto-loads read
// are synthetic too (the auto-loads are stubbed to load them, as their MD5 check wants JungleFlasher's real files;
// that check has its own tests in hitachiFlash.test.ts); the not-stubbed paths (the "Non-Stock" box and "Can't open
// file") are tested once each.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A clock that only the code moves: Sleep advances it by what it asks, every read of it by a quarter of a
// millisecond (so "Dumped in N mS" is a number and the drive's busy times pass).
const time = vi.hoisted(() => ({ now: 0 }));
vi.mock('../../src/time', () => ({
  sleep: (ms: number) => {
    time.now += ms;
    return Promise.resolve();
  },
  timeGetTime: () => (time.now += 0.25),
}));

import { FreeKey } from '../../src/dialogs/freeKey';
import {
  CheckState,
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import type { SimHitachi } from '../../src/usb/sim/hitachi';
import {
  buildHitachiImage,
  hitachiFirmwareChecksum,
  hitachiRevisionById,
  type HitachiRevisionId,
} from '../../src/usb/sim/hitachiimage';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

beforeEach(() => {
  time.now = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'showSaveFilePicker');
});

// ---------------------------------------------------------------------------------------------------------
// The rig

interface Box {
  text: string;
  caption: string;
  buttons: unknown;
  icon: unknown;
  def: unknown;
}

interface Rig {
  form: Form1;
  h: SimHitachi;
  boxes: Box[];
  /** The working folder's files (when the rig has one). */
  files: Map<string, Uint8Array>;
  /** The addresses FlashHitachiSector was called with, in order. */
  flashed: number[];
  log: () => string;
}

/** A working folder in memory: getFileHandle (with create) and createWritable, as the saves need them. */
class FakeDirectory {
  readonly files = new Map<string, Uint8Array>();
  getFileHandle(name: string, options?: { create?: boolean }): Promise<unknown> {
    if (!this.files.has(name)) {
      if (!options?.create) return Promise.reject(new DOMException('missing', 'NotFoundError'));
      this.files.set(name, new Uint8Array());
    }
    return Promise.resolve({
      name,
      createWritable: () =>
        Promise.resolve({
          write: (bytes: Uint8Array) => {
            this.files.set(name, new Uint8Array(bytes));
            return Promise.resolve();
          },
          close: () => Promise.resolve(),
        }),
    });
  }
  getDirectoryHandle(): Promise<never> {
    return Promise.reject(new DOMException('missing', 'NotFoundError'));
  }
}

/** A save picker that hands out files in memory, for the saves without a working folder. */
function usePicker(): Map<string, Uint8Array> {
  const saved = new Map<string, Uint8Array>();
  const picker = vi.fn((options: { suggestedName: string }) =>
    Promise.resolve({
      name: options.suggestedName,
      createWritable: () =>
        Promise.resolve({
          write: (bytes: Uint8Array) => {
            saved.set(options.suggestedName, new Uint8Array(bytes));
            return Promise.resolve();
          },
          close: () => Promise.resolve(),
        }),
    }),
  );
  Object.defineProperty(window, 'showSaveFilePicker', { value: picker, configurable: true });
  return saved;
}

/** The drive powers on in Mode B (the pin low), as hitachi-47-modeb does. */
function putInModeB(h: SimHitachi): void {
  h.options.modeBPin = true;
  h.powerCycle('closed');
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

type Answer = (text: string, caption: string) => DialogResult;
const YES: Answer = () => DialogResult.Yes;

/**
 * A form on a simulated drive profile, Mode B (unless `modeB: false`), the RAM Upload method, the Intel check box
 * off. `folder` gives it a working folder (so no "Do you wish to Continue ?" box and the saves go there); without
 * one the dump's save goes to a picker. Every message box is recorded with its buttons and answered by `answer`
 * (Yes by default).
 */
async function rig(
  profile: string,
  options: { modeB?: boolean; folder?: boolean; answer?: Answer } = {},
): Promise<Rig> {
  const { form, mock } = await startForm(`mock=${profile}`);
  const h = mock.adapters[0]!.drive.hitachi!;
  if (options.modeB !== false) putInModeB(h);
  const boxes: Box[] = [];
  const answer = options.answer ?? YES;
  vi.spyOn(MessageBox, 'Show').mockImplementation(
    (text: string, caption?: string, buttons?: unknown, icon?: unknown, def?: unknown) => {
      boxes.push({ text, caption: caption ?? '', buttons, icon, def });
      return Promise.resolve(answer(text, caption ?? ''));
    },
  );
  let files: Map<string, Uint8Array>;
  if (options.folder) {
    const dir = new FakeDirectory();
    form.hasBackupFolder = true;
    form.workingFolder = dir as unknown as FileSystemDirectoryHandle;
    form.workingFolderPath = 'C:\\Jobs\\Test';
    files = dir.files;
  } else files = usePicker();
  form.ramUploadTransferRadioButton.Checked = true;
  form.intelChipsetCheckBox.CheckState = CheckState.Unchecked;
  const flashed: number[] = [];
  const original = form.FlashHitachiSector.bind(form);
  vi.spyOn(form, 'FlashHitachiSector').mockImplementation((image, addr, len) => {
    flashed.push(addr >>> 0);
    return original(image, addr, len);
  });
  form.logTextBox.Text = '';
  return { form, h, boxes, files, flashed, log: () => form.logTextBox.Text };
}

/** Choose the operation's radio button (the others follow) and press the Hitachi button. */
async function run(r: Rig, operation: number): Promise<void> {
  const radios = [
    r.form.dumpDriveRadioButton,
    r.form.manualSpoofRadioButton,
    r.form.autoSpoofRadioButton,
    r.form.flashLtPlusRadioButton,
    r.form.restoreFirmwareRadioButton,
    r.form.setChecksumRadioButton,
    r.form.freeFlashRadioButton,
  ];
  radios[operation]!.Checked = true;
  await r.form.hitachiFlashButton_Click();
}

/** A JungleFlasher image file: its key slot and stored checksum word zeroed (the "master checksum"). */
function fileImage(revision: HitachiRevisionId, ltPlus: boolean, seed?: number): Uint8Array {
  const image = buildHitachiImage({ revision, ltPlus, seed });
  const slot = hitachiRevisionById(revision).keySlot;
  image.fill(0, slot, slot + 16);
  image.fill(0, 0x3e7fc, 0x3e800);
  return image;
}

/** Stub the auto-loads: the LT-Plus and stock "files" are synthetic, loaded to the Target as the originals do. */
function stubAutoLoads(r: Rig, revision: HitachiRevisionId): { ltPlus: number[][]; stock: number[] } {
  const calls = { ltPlus: [] as number[][], stock: [] as number[] };
  vi.spyOn(r.form, 'AutoLoadLtPlusFirmware').mockImplementation(async (rev, checksum) => {
    calls.ltPlus.push([rev >>> 0, checksum >>> 0]);
    r.form.logTextBox.AppendText('Auto-');
    await r.form.LoadFirmwareBuffer('LTPlus.bin', 1, fileImage(revision, true));
    return 0;
  });
  vi.spyOn(r.form, 'AutoLoadStockFirmware').mockImplementation(async (rev) => {
    calls.stock.push(rev >>> 0);
    r.form.logTextBox.AppendText('Auto-');
    await r.form.LoadFirmwareBuffer('orig.bin', 1, fileImage(revision, false));
    return 0;
  });
  return calls;
}

/** The text between two markers of the log (for line-by-line checks). */
function lines(text: string): string[] {
  return text.split('\r\n');
}

const SAVE_NAME = 'Hit-OFW.bin';
const KEY_SECTOR = 0x4000;
const STOCK_47 = (): Uint8Array => buildHitachiImage({ revision: '0047' });
const LTPLUS_47 = (): Uint8Array => buildHitachiImage({ revision: '0047', ltPlus: true });

// ---------------------------------------------------------------------------------------------------------
// 0 Dump

describe('operation 0, Dump', () => {
  it('Classic (pre-78): the box, the dots, "Dumped in", the revision, the radio, Hit-OFW.bin saved and loaded to Source', async () => {
    const r = await rig('hitachi', { modeB: false, folder: true });
    r.form.classicTransferRadioButton.Checked = true;
    r.form.hitachiRev36RadioButton.Checked = true;
    await run(r, 0);
    expect(r.boxes).toHaveLength(1);
    expect(r.boxes[0]).toEqual({
      text:
        'If the drive is modified with a firmware that employs f/w stealth\r\n' +
        'a Classic Dump will appear to be stock firmware. For a true dump\r\n' +
        'use one of the other transfer methods.\r\n\r\n' +
        'Also, classic mode works in mode-a over PortIO as there is no\r\n' +
        'requirement for a windows drive letter and will return data.\r\n' +
        'A classic dump is no guarantee the drive is in mode-b.\r\n',
      caption: 'Classic Dump',
      buttons: MessageBoxButtons.OK,
      icon: MessageBoxIcon.Asterisk,
      def: undefined,
    });
    const log = lines(r.log());
    expect(log.slice(0, 2)).toEqual([
      'Dumping f/w of Hitachi Pre 78 by Classic Ram Peek Method over Port IO',
      'No Disc in Drive, proceeding.',
    ]);
    // 32 dots, then the revision, then "Dumped in N mS" after a blank line.
    expect(log[2]).toBe('.'.repeat(32));
    expect(log[3]).toBe('Drive is rev 0047');
    expect(log[4]).toBe('');
    expect(log[5]).toMatch(/^Dumped in \d+mS$/);
    // The revision radio follows the dump, not what was chosen.
    expect(r.form.hitachiRev47RadioButton.Checked).toBe(true);
    // Not unlocked: the Classic read needs no unlock.
    expect(r.log()).not.toContain('UnLocked!');
    expect(same(r.files.get(SAVE_NAME)!, r.h.flash)).toBe(true);
    expect(same(r.form.slotData[2]!.image, r.h.flash)).toBe(true);
    expect(r.log()).toContain('Loading Hitachi Dump to Source Buffer');
    expect(r.form.slotPointers[0]!.type).toBe(2);
  });

  it('Classic on an LT-Plus 2.0 drive reads as stock (the firmware stealth)', async () => {
    const r = await rig('hitachi-47-ltplus', { modeB: false, folder: true });
    r.form.classicTransferRadioButton.Checked = true;
    await run(r, 0);
    const dumped = r.files.get(SAVE_NAME)!;
    // The drive's flash is LT-Plus, the Classic dump is not: the hidden blocks read as stock.
    expect(same(dumped, r.h.flash)).toBe(false);
    expect(r.log()).toContain('Drive is rev 0047');
    expect(r.log()).not.toContain('LT-Plus');
  });

  const REVISIONS: [string, string, HitachiRevisionId, number][] = [
    ['hitachi-32', '0032', '0032', 32],
    ['hitachi-36', '0036', '0036', 36],
    ['hitachi-40', '0040', '0040', 32],
    ['hitachi-46', '0046', '0046', 47],
    ['hitachi', '0047', '0047', 47],
    ['hitachi-58', '0058', '0058', 59],
    ['hitachi-59', '0059', '0059', 59],
    ['hitachi-78', '0078-4B00', '0078-4b00', 79],
    // A stock 79 only takes an upload after the 79 Unlock CD (PF_UPLOAD_ALLOWED), an LT-Plus 79 in Mode B at once.
    ['hitachi-79-ltplus', '0079-4C30', '0079-4c30', 79],
  ];
  it.each(REVISIONS)(
    'RAM Upload on %s: the dump equals the flash and is saved',
    async (profile, name, id, radio) => {
      const r = await rig(profile, { folder: true });
      if (id === '0078-4b00') {
        // A 78 starts in Mode B only with a blank key slot (poweron_modeb_keyslot).
        r.h.flash.fill(0x74, 0x4b00, 0x4b10);
        putInModeB(r.h);
      }
      const radios = {
        32: r.form.hitachiRev32RadioButton,
        36: r.form.hitachiRev36RadioButton,
        47: r.form.hitachiRev47RadioButton,
        59: r.form.hitachiRev59RadioButton,
        79: r.form.hitachiRev79RadioButton,
      } as const;
      radios[radio as keyof typeof radios].Checked = true;
      await run(r, 0);
      expect(r.log()).toContain('by Ram Upload Method over Port IO\r\n');
      expect(r.log()).toContain('\r\nDrive is rev ' + name + '\r\n');
      expect(r.log()).toMatch(/\r\nDumped in \d+mS\r\n/);
      expect(same(r.files.get(SAVE_NAME)!, r.h.flash)).toBe(true);
      expect(r.boxes).toEqual([]);
      void id;
    },
  );

  it('the 47 and 59 unlock runs before the dump, the others have none', async () => {
    for (const [profile, unlocked] of [
      ['hitachi', true],
      ['hitachi-59', true],
      ['hitachi-36', false],
    ] as const) {
      const r = await rig(profile, { folder: true });
      await run(r, 0);
      const log = r.log();
      expect(log.includes('UnLocked!')).toBe(unlocked);
      if (unlocked) expect(log.indexOf('UnLocked!')).toBeLessThan(log.indexOf('.'.repeat(32)));
      vi.restoreAllMocks();
    }
  });

  it('the Intel check box reads 0x100 blocks of 0x400 bytes, eight to a dot', async () => {
    const r = await rig('hitachi', { folder: true });
    r.form.intelChipsetCheckBox.CheckState = CheckState.Checked;
    await run(r, 0);
    expect(lines(r.log())).toContain('.'.repeat(32));
    expect(same(r.files.get(SAVE_NAME)!, r.h.flash)).toBe(true);
  });

  it('a 79 not in Mode B and without its Unlock CD fails the upload and saves nothing', async () => {
    // (A pre-78 drive takes the upload in normal mode in the simulator, so the 79 shows what a missing Mode B does.)
    const r = await rig('hitachi-79', { modeB: false, folder: true });
    r.form.hitachiRev79RadioButton.Checked = true;
    await run(r, 0);
    expect(r.log().endsWith('\r\nRam Upload - Execute Failed\r\n')).toBe(true);
    expect(r.log()).not.toContain('Dumped in');
    expect(r.files.has(SAVE_NAME)).toBe(false);
  });

  it('an unknown revision stops before the dump is saved (bug 14)', async () => {
    const r = await rig('hitachi', { folder: true });
    r.h.flash[0xb200] = ~r.h.flash[0xb200]! & 0xff; // the revision checksum no longer is one of the 15
    putInModeB(r.h);
    await run(r, 0);
    expect(r.log()).toContain('\r\nDrive rev undetermined, Aborting!\r\n');
    expect(r.log()).not.toContain('Dumped in');
    expect(r.files.has(SAVE_NAME)).toBe(false);
  });

  it('a wrong revision radio hangs the upload: it fails and nothing is saved', async () => {
    const r = await rig('hitachi', { folder: true });
    r.form.hitachiRev36RadioButton.Checked = true;
    await run(r, 0);
    expect(lines(r.log())[0]).toBe('Dumping f/w of Hitachi 0036 by Ram Upload Method over Port IO');
    expect(r.log()).toContain('Ram Upload - Execute Failed\r\n');
    expect(r.files.has(SAVE_NAME)).toBe(false);
  });

  it('without a working folder the dump is saved through the picker', async () => {
    const r = await rig('hitachi');
    await run(r, 0);
    expect(same(r.files.get(SAVE_NAME)!, r.h.flash)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 1 Manual Spoof

/** Answer the Manual Spoof dialog: record what it was given, change the key, press OK (or Cancel). */
function answerFreeKey(ok: boolean, seen: Record<string, unknown> = {}): void {
  vi.spyOn(FreeKey.prototype, 'ShowDialog').mockImplementation(function (this: FreeKey) {
    seen['keyFamily'] = this.keyFamily;
    seen['keyModel'] = this.keyModel;
    seen['driveFamily'] = this.driveFamily;
    seen['driveModel'] = this.driveModel;
    seen['keyLength'] = this.dvdKeyData.length;
    seen['inquiryLength'] = this.inquiryData.length;
    seen['identifyLength'] = this.identifyData.length;
    seen['keyText'] = this.driveKeyTextBox.Text;
    if (ok) this.dvdKeyData = Uint8Array.from({ length: 16 }, (_, i) => 0x10 + i);
    return Promise.resolve(ok ? DialogResult.OK : DialogResult.Cancel);
  });
}

describe('operation 1, Manual Spoof', () => {
  it('shows the FreeKey dialog with the drive, flashes the new key and verifies', async () => {
    const r = await rig('hitachi', { folder: true });
    const seen: Record<string, unknown> = {};
    answerFreeKey(true, seen);
    await run(r, 1);
    expect(seen).toMatchObject({
      keyFamily: 2,
      keyModel: 5,
      keyLength: 16,
      inquiryLength: 96,
      identifyLength: 0xb4,
    });
    const log = r.log();
    expect(log).toContain('Flashing Keys to Hitachi 0046/0047 by Ram Upload Method over Port IO\r\n');
    expect(log).toContain('Dumping Flash:' + '.'.repeat(32) + '\r\nDrive is rev 0047\r\n');
    expect(log).toContain('2 Sector Differences Found\r\n');
    expect(log).toContain(
      'Flash Stability Test\r\nFlashing Sector 9003F000\r\nDumping Sector 9003F000:....\r\n' +
        'Read back & compare, complete, Flashing Stable!\r\nRepairing Test Sector.\r\n' +
        'Flashing Sector 9003F000\r\nDone !\r\n',
    );
    expect(log).toContain(
      'Flashing Sector 90004000\r\nDone !\r\nWrite verify test..\r\nDumping Flash:' +
        '.'.repeat(32) +
        '\r\nRead back & compare completed, Write Verified!\r\nFlash Complete !\r\n',
    );
    expect(r.boxes).toEqual([]);
    // The stability test, its repair, then the key sector.
    // 0x3E000 (the checksum) is listed first, the key sector last.
    expect(r.flashed).toEqual([0x9003f000, 0x9003f000, 0x9003e000, 0x90004000]);
    const key = r.h.flash.subarray(0x4f00, 0x4f10);
    expect(Array.from(key)).toEqual(Array.from({ length: 16 }, (_, i) => 0x10 + i));
    // Everything else is as it was.
    const before = STOCK_47();
    expect(same(r.h.flash.subarray(0, KEY_SECTOR), before.subarray(0, KEY_SECTOR))).toBe(true);
    expect(same(r.h.flash.subarray(0x5000, 0x3e000), before.subarray(0x5000, 0x3e000))).toBe(true);
    expect(same(r.h.flash.subarray(0x3f000), before.subarray(0x3f000))).toBe(true);
  });

  it('Cancel in the dialog ends the operation after the dump: the flash is untouched', async () => {
    const r = await rig('hitachi', { folder: true });
    answerFreeKey(false);
    await run(r, 1);
    expect(r.flashed).toEqual([]);
    expect(r.log()).not.toContain('Sector Differences');
    expect(same(r.h.flash, STOCK_47())).toBe(true);
  });

  it('asks "Do you wish to Continue ?" without a working folder, and No stops (the test sector repaired)', async () => {
    const r = await rig('hitachi', {
      answer: (t) => (t.includes('Do you wish') ? DialogResult.No : DialogResult.Yes),
    });
    answerFreeKey(true);
    await run(r, 1);
    expect(r.boxes).toEqual([
      {
        text: 'Flashing stabilty test reports stable.\n\nDo you wish to Continue ?',
        caption: 'Flash Keys',
        buttons: MessageBoxButtons.YesNo,
        icon: MessageBoxIcon.Question,
        def: MessageBoxDefaultButton.Button2,
      },
    ]);
    expect(r.log().endsWith('Done !\r\nFlash Keys Aborted !\r\n')).toBe(true);
    expect(r.flashed).toEqual([0x9003f000, 0x9003f000]);
    expect(same(r.h.flash, STOCK_47())).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 2 Auto Spoof

describe('operation 2, Auto Spoof', () => {
  it('spoofs the Target from a Source loaded from a file and flashes the sectors that differ', async () => {
    const r = await rig('hitachi', { folder: true });
    const open = vi.spyOn(r.form, 'OpenSourceFirmwareFile').mockImplementation(async (slot) => {
      expect(slot).toBe(5);
      await r.form.LoadFirmwareBuffer('Source.bin', 0, buildHitachiImage({ revision: '0046', seed: 7 }));
    });
    await run(r, 2);
    expect(open).toHaveBeenCalledTimes(1);
    const log = r.log();
    expect(log).toContain("Flashing Spoof ID's to Hitachi 0046/0047 by Ram Upload Method over Port IO\r\n");
    expect(log).toContain('Setting Master Checksum.');
    expect(log).toContain('Flash Complete !\r\n');
    expect(log).toContain('Read back & compare, complete, Flashing Stable!');
    expect(r.boxes).toEqual([]);
    // The master checksum is set, the drive is a 0047 still.
    const flash = r.h.flash;
    expect(Array.from(flash.subarray(0x3e7fc, 0x3e800))).toEqual([0, 0, 0, 0]);
    // The key sector is the drive's own (a spoof doesn't touch it).
    expect(
      same(
        flash.subarray(KEY_SECTOR, KEY_SECTOR + 0x1000),
        STOCK_47().subarray(KEY_SECTOR, KEY_SECTOR + 0x1000),
      ),
    ).toBe(true);
    expect(r.flashed[0]).toBe(0x9003f000);
    expect(r.flashed[1]).toBe(0x9003f000);
    expect(r.flashed.length).toBeGreaterThan(2);
  });

  it('with a Source already loaded no file is asked for; with none and no file chosen it stops', async () => {
    const loaded = await rig('hitachi', { folder: true });
    const open = vi.spyOn(loaded.form, 'OpenSourceFirmwareFile').mockResolvedValue(undefined);
    await loaded.form.LoadFirmwareBuffer('Source.bin', 0, buildHitachiImage({ revision: '0046', seed: 7 }));
    await run(loaded, 2);
    expect(open).not.toHaveBeenCalled();
    expect(loaded.log()).toContain('Flash Complete !\r\n');
    vi.restoreAllMocks();

    const none = await rig('hitachi', { folder: true });
    const open2 = vi.spyOn(none.form, 'OpenSourceFirmwareFile').mockResolvedValue(undefined);
    await run(none, 2);
    expect(open2).toHaveBeenCalledTimes(1);
    expect(none.log()).not.toContain('Setting Master Checksum.');
    expect(none.flashed).toEqual([]);
    expect(same(none.h.flash, STOCK_47())).toBe(true);
  });

  it('asks "Do you wish to Continue ?" without a working folder; No leaves the flash as it was', async () => {
    const r = await rig('hitachi', {
      answer: (t) => (t.includes('Do you wish') ? DialogResult.No : DialogResult.Yes),
    });
    await r.form.LoadFirmwareBuffer('Source.bin', 0, buildHitachiImage({ revision: '0046', seed: 7 }));
    await run(r, 2);
    expect(r.boxes).toHaveLength(1);
    expect(r.boxes[0]).toMatchObject({ caption: 'Flash ID Strings', buttons: MessageBoxButtons.YesNo });
    expect(r.log().endsWith('Flash ID Strings Aborted !\r\n')).toBe(true);
    expect(same(r.h.flash, STOCK_47())).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 3 Flash LT-Plus

describe('operation 3, Flash LT-Plus', () => {
  it('flashes LT-Plus to a stock 0047: the stability test, the sectors, the verify', async () => {
    const r = await rig('hitachi', { folder: true });
    const calls = stubAutoLoads(r, '0047');
    await run(r, 3);
    const stock = hitachiRevisionById('0047');
    expect(calls.ltPlus).toEqual([[stock.revisionChecksum, stock.stockChecksum]]);
    const log = lines(r.log());
    expect(log[0]).toBe('Flashing Hacked f/w to Hitachi 0046/0047 by Ram Upload Method over Port IO');
    expect(r.log()).toContain('Dumping Flash:' + '.'.repeat(32) + '\r\nDrive is rev 0047\r\n');
    expect(r.log()).toContain('Auto-');
    expect(r.log()).toContain(
      '11 Sector Differences Found\r\nFlash Stability Test\r\nFlashing Sector 9003F000\r\n' +
        'Dumping Sector 9003F000:....\r\nRead back & compare completed, Flashing Stable!\r\n' +
        'Repairing Test Sector.\r\nFlashing Sector 9003F000\r\nDone !\r\nFlashing Sector 9003E000\r\n',
    );
    expect(
      r
        .log()
        .endsWith(
          'Flashing Sector 90035000\r\nDone !\r\nWrite verify test..\r\nDumping Flash:' +
            '.'.repeat(32) +
            '\r\nRead back & compare completed, Write Verified!\r\nFlash Complete !\r\n',
        ),
    ).toBe(true);
    expect(r.boxes).toEqual([]);
    // The stability test on 0x3F000 and its repair come first; the key sector is never flashed.
    expect(r.flashed.slice(0, 2)).toEqual([0x9003f000, 0x9003f000]);
    expect(r.flashed).not.toContain(0x90004000);
    expect(r.flashed).toHaveLength(2 + 11);
    // The drive's flash is the LT-Plus target with the drive's own key sector, its master checksum 0.
    const expected = LTPLUS_47();
    expect(same(r.h.flash, expected)).toBe(true);
    expect(Array.from(r.h.flash.subarray(0x3e7fc, 0x3e800))).toEqual([0, 0, 0, 0]);
    expect(r.h.ltPlusInit).toBe(true);
  });

  it('refuses a drive whose master checksum is set (an LT-Plus drive)', async () => {
    const r = await rig('hitachi-47-ltplus', { folder: true });
    const calls = stubAutoLoads(r, '0047');
    await run(r, 3);
    expect(r.boxes).toEqual([
      {
        text: 'Master Checksum is Set, this is normal for a modded drive.\nRestore Drive to Stock first',
        caption: 'Flash iXtreme',
        buttons: MessageBoxButtons.OK,
        icon: MessageBoxIcon.Exclamation,
        def: undefined,
      },
    ]);
    expect(r.log().endsWith('Flash Aborted\r\n')).toBe(true);
    expect(calls.ltPlus).toEqual([]);
    expect(r.flashed).toEqual([]);
  });

  it('shows the "Non-Stock" box when the stored checksum is not the stock one (the real auto-load)', async () => {
    const r = await rig('hitachi', { folder: true });
    r.h.flash[0x3e7fc] = r.h.flash[0x3e7fc]! ^ 0x55; // neither 0 nor the stock checksum
    putInModeB(r.h);
    await run(r, 3);
    expect(r.boxes).toHaveLength(1);
    expect(r.boxes[0]).toEqual({
      text:
        'Drive is Non-Stock rev 0047 But Master Checksum is not Set\n' +
        'Use Fix Checksum to set Master Checksum, then\n' +
        'Use Restore Firmware to Restore to Stock!',
      caption: 'Non-Stock f/w',
      buttons: MessageBoxButtons.OK,
      icon: MessageBoxIcon.Asterisk,
      def: undefined,
    });
    expect(r.flashed).toEqual([]);
  });

  it('the real auto-load says "Can\'t open file" when the firmware folder has no LT-Plus file', async () => {
    const r = await rig('hitachi', { folder: true });
    await run(r, 3);
    expect(r.boxes).toHaveLength(1);
    expect(r.boxes[0]!.text).toMatch(/^Can't open file C:\\Jobs\\Test\\firmware\\LTPlus-47-2\.0\.bin$/i);
    expect(r.boxes[0]!.caption).toBe('Auto-Load LT-Plus');
    expect(r.boxes[0]!.buttons).toBe(MessageBoxButtons.OK);
    expect(r.flashed).toEqual([]);
    expect(same(r.h.flash, STOCK_47())).toBe(true);
  });

  it('asks "Do you wish to Continue ?" without a working folder; No leaves the flash as it was', async () => {
    const r = await rig('hitachi', {
      answer: (t) => (t.includes('Do you wish') ? DialogResult.No : DialogResult.Yes),
    });
    stubAutoLoads(r, '0047');
    await run(r, 3);
    expect(r.boxes).toEqual([
      {
        text: 'Flashing stabilty test reports stable.\n\nDo you wish to Continue ?',
        caption: 'Flash iXtreme',
        buttons: MessageBoxButtons.YesNo,
        icon: MessageBoxIcon.Question,
        def: MessageBoxDefaultButton.Button2,
      },
    ]);
    expect(r.log().endsWith('Done !\r\nFlash Aborted !\r\n')).toBe(true);
    expect(r.flashed).toEqual([0x9003f000, 0x9003f000]);
    expect(same(r.h.flash, STOCK_47())).toBe(true);
  });

  it('with the box answered Yes it flashes the same as with a working folder', async () => {
    const r = await rig('hitachi');
    stubAutoLoads(r, '0047');
    await run(r, 3);
    expect(r.boxes).toHaveLength(1);
    expect(same(r.h.flash, LTPLUS_47())).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 4 Restore to Stock

describe('operation 4, Restore to Stock', () => {
  it('restores an LT-Plus drive to stock, then sets the checksum (sector 0x3E000)', async () => {
    const r = await rig('hitachi-47-ltplus', { folder: true });
    const calls = stubAutoLoads(r, '0047');
    await run(r, 4);
    expect(calls.stock).toEqual([hitachiRevisionById('0047').revisionChecksum]);
    const log = r.log();
    expect(log).toContain('Restoring Stock f/w to Hitachi 0046/0047 by Ram Upload Method over Port IO\r\n');
    expect(log).toContain(
      'Read back & compare completed, Write Verified!\r\nFlash Complete !\r\n\r\nSetting Checksum!\r\n' +
        '\r\nCalculated Checksum 0x33681CB6\r\nActual Checksum     0x00000000\r\nFlashing Sector 9003E000\r\n' +
        'Dumping Sector 9003E000:....\r\nRead back & compare completed, Write Verified!\r\nFlash Checksum Complete !\r\n',
    );
    expect(log.endsWith('Flash Checksum Complete !\r\n')).toBe(true);
    expect(r.boxes).toEqual([]);
    expect(r.flashed[r.flashed.length - 1]).toBe(0x9003e000);
    expect(r.flashed.slice(0, 2)).toEqual([0x9003f000, 0x9003f000]);
    // The flash is the stock image, with its stock checksum.
    expect(same(r.h.flash, STOCK_47())).toBe(true);
    expect(r.h.ltPlusInit).toBe(false);
  });

  it('refuses a drive whose checksum is not the master checksum', async () => {
    const r = await rig('hitachi', { folder: true });
    const calls = stubAutoLoads(r, '0047');
    await run(r, 4);
    expect(r.boxes).toEqual([
      {
        text: 'Master Checksum is not Set, this is not normal for a modded drive.\nDrive is not likely Hacked',
        caption: 'Flash Restore',
        buttons: MessageBoxButtons.OK,
        icon: MessageBoxIcon.Exclamation,
        def: undefined,
      },
    ]);
    expect(r.log().endsWith('Restore Aborted\r\n')).toBe(true);
    expect(calls.stock).toEqual([]);
  });

  it('the real auto-load says "Can\'t open file" without the stock file', async () => {
    const r = await rig('hitachi-47-ltplus', { folder: true });
    await run(r, 4);
    expect(r.boxes).toHaveLength(1);
    expect(r.boxes[0]!.text).toMatch(/^Can't open file C:\\Jobs\\Test\\firmware\\orig47\.bin$/i);
    expect(r.boxes[0]!.caption).toBe('Auto-Load Stock f/w');
  });

  it('asks "Do you wish to Continue ?" without a working folder; No stops', async () => {
    const r = await rig('hitachi-47-ltplus', {
      answer: (t) => (t.includes('Do you wish') ? DialogResult.No : DialogResult.Yes),
    });
    const before = r.h.flash.slice();
    stubAutoLoads(r, '0047');
    await run(r, 4);
    expect(r.boxes).toEqual([
      {
        text: 'Flashing stabilty test reports stable.\n\nDo you wish to Continue ?',
        caption: 'Restore Firmware',
        buttons: MessageBoxButtons.YesNo,
        icon: MessageBoxIcon.Question,
        def: MessageBoxDefaultButton.Button2,
      },
    ]);
    expect(r.log().endsWith('Done !\r\nRestore Aborted !\r\n')).toBe(true);
    expect(same(r.h.flash, before)).toBe(true);
  });

  it('without a working folder the checksum is reported "still Set" (the drive had 0), then flashed', async () => {
    const r = await rig('hitachi-47-ltplus');
    stubAutoLoads(r, '0047');
    await run(r, 4);
    expect(r.boxes.map((b) => b.caption)).toEqual(['Restore Firmware', 'Fix Checksum']);
    expect(r.boxes[1]).toEqual({
      text:
        'Master Checksum is still Set, this is normal for a modded drive.\n' +
        'However Checksum should be set for a full restore!',
      caption: 'Fix Checksum',
      buttons: MessageBoxButtons.OK,
      icon: MessageBoxIcon.Asterisk,
      def: undefined,
    });
    expect(same(r.h.flash, STOCK_47())).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 5 Fix Checksum

const FIX = 'Fix Checksum';
describe('operation 5, Fix Checksum', () => {
  it('the checksum is already correct: "Continue and set Master Checksum ?", Yes writes 0', async () => {
    const r = await rig('hitachi', { folder: false });
    await run(r, 5);
    expect(r.boxes.map((b) => [b.text, b.caption, b.buttons, b.def])).toEqual([
      [
        'The Correct Checksum is already set !\nContinue and set Master Checksum ?',
        FIX,
        MessageBoxButtons.YesNo,
        MessageBoxDefaultButton.Button2,
      ],
      [
        'Flashing stabilty test reports stable.\n\nDo you wish to Continue ?',
        FIX,
        MessageBoxButtons.YesNo,
        MessageBoxDefaultButton.Button2,
      ],
    ]);
    expect(
      r
        .log()
        .endsWith(
          'Dumping Sector 9003E000:....\r\nRead back & compare completed, Write Verified!\r\nFlash Checksum Complete !\r\n',
        ),
    ).toBe(true);
    expect(r.flashed).toEqual([0x9003f000, 0x9003f000, 0x9003e000]);
    expect(Array.from(r.h.flash.subarray(0x3e7fc, 0x3e800))).toEqual([0, 0, 0, 0]);
    // Only the checksum word differs from stock.
    const expected = STOCK_47();
    expected.fill(0, 0x3e7fc, 0x3e800);
    expect(same(r.h.flash, expected)).toBe(true);
  });

  it('the checksum is the master checksum: two boxes ("normal for a modded drive", then "incorrect, but is set"), Yes sets the correct one', async () => {
    const r = await rig('hitachi', { folder: true });
    r.h.flash.fill(0, 0x3e7fc, 0x3e800);
    putInModeB(r.h);
    await run(r, 5);
    expect(r.boxes.map((b) => [b.text, b.caption])).toEqual([
      ['Master Checksum is Set, this is normal for a modded drive.\nDo you wish to Continue ?', FIX],
      [
        'The current Checksum is incorrect, but is set to Master Checksum!\n\nContinue and flash Checksum ?',
        FIX,
      ],
    ]);
    expect(
      r.boxes.every((b) => b.buttons === MessageBoxButtons.YesNo && b.icon === MessageBoxIcon.Question),
    ).toBe(true);
    expect(r.flashed).toEqual([0x9003f000, 0x9003f000, 0x9003e000]);
    // The stock checksum is back: the flash is the stock image again.
    expect(same(r.h.flash, STOCK_47())).toBe(true);
  });

  it('the checksum is wrong and not the master: "AND is NOT set to Master Checksum", Yes corrects it', async () => {
    const r = await rig('hitachi', { folder: true });
    r.h.flash[0x3e7fc] = r.h.flash[0x3e7fc]! ^ 0x55;
    putInModeB(r.h);
    await run(r, 5);
    expect(r.boxes).toHaveLength(1);
    expect(r.boxes[0]!.text).toBe(
      'The current Checksum is incorrect, AND is NOT set to Master Checksum!\n' +
        'Drive will not boot next time if not corrected !!\n' +
        'Continue and flash Checksum ?',
    );
    expect(same(r.h.flash, STOCK_47())).toBe(true);
  });

  it.each([
    ['correct', 'The Correct Checksum is already set !'],
    ['wrong', 'The current Checksum is incorrect, AND'],
    ['master', 'Master Checksum is Set, this is normal'],
  ])('No to the first box (%s) flashes nothing', async (kind, boxText) => {
    const r = await rig('hitachi', {
      folder: true,
      answer: (t) => (t.includes(boxText) ? DialogResult.No : DialogResult.Yes),
    });
    if (kind === 'wrong') r.h.flash[0x3e7fc] = r.h.flash[0x3e7fc]! ^ 0x55;
    if (kind === 'master') r.h.flash.fill(0, 0x3e7fc, 0x3e800);
    putInModeB(r.h);
    const before = r.h.flash.slice();
    await run(r, 5);
    expect(r.boxes).toHaveLength(1);
    expect(r.flashed).toEqual([]);
    expect(same(r.h.flash, before)).toBe(true);
  });

  it('No to "Do you wish to Continue ?" ends with "Fix Checksum Aborted !"', async () => {
    const r = await rig('hitachi', {
      answer: (t) => (t.includes('Do you wish') ? DialogResult.No : DialogResult.Yes),
    });
    const before = r.h.flash.slice();
    await run(r, 5);
    expect(r.log().endsWith('Done !\r\nFix Checksum Aborted !\r\n')).toBe(true);
    expect(same(r.h.flash, before)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 6 Free Flash (hidden)

describe('operation 6, Free Flash', () => {
  it('says so when no firmware is loaded to the Target', async () => {
    const r = await rig('hitachi', { folder: true });
    expect(r.form.SaveTarget.Enabled).toBe(false);
    await run(r, 6);
    expect(r.boxes).toEqual([
      {
        text: 'No Firmware is loaded to Target buffer',
        caption: 'Free Flash',
        buttons: MessageBoxButtons.OK,
        icon: MessageBoxIcon.Hand,
        def: undefined,
      },
    ]);
    expect(r.flashed).toEqual([]);
  });

  it('flashes the sectors that differ from a Target of the same revision (the key sector excepted)', async () => {
    const r = await rig('hitachi', { folder: true });
    const target = buildHitachiImage({ revision: '0047', seed: 9 });
    await r.form.LoadFirmwareBuffer('Free.bin', 1, target);
    expect(r.form.SaveTarget.Enabled).toBe(true);
    await run(r, 6);
    const boxText = r.boxes[0]!.text;
    expect(boxText).toMatch(
      /^Sector Compare detected \d+ Differences!\n\nAre you sure you wish to Continue \?$/,
    );
    expect(r.boxes[0]).toMatchObject({
      caption: 'Free Flash Firmware',
      buttons: MessageBoxButtons.YesNo,
      icon: MessageBoxIcon.Question,
      def: MessageBoxDefaultButton.Button2,
    });
    expect(r.log().endsWith('Read back & compare completed, Write Verified!\r\nFlash Complete !\r\n')).toBe(
      true,
    );
    // The drive is the Target, but for its own key sector.
    const expected = target.slice();
    expected.set(STOCK_47().subarray(0x4000, 0x5000), 0x4000);
    expect(same(r.h.flash.subarray(0, 0x4000), expected.subarray(0, 0x4000))).toBe(true);
    expect(same(r.h.flash.subarray(0x5000), expected.subarray(0x5000))).toBe(true);
    expect(same(r.h.flash.subarray(0x4000, 0x5000), STOCK_47().subarray(0x4000, 0x5000))).toBe(true);
  });

  it('a Target of another revision asks "Are you absolutely sure ..."; No stops, Yes logs "are a Match!" (bug 18)', async () => {
    const no = await rig('hitachi', {
      folder: true,
      answer: (t) => (t.includes('absolutely sure') ? DialogResult.No : DialogResult.Yes),
    });
    await no.form.LoadFirmwareBuffer('Free.bin', 1, buildHitachiImage({ revision: '0046' }));
    await run(no, 6);
    expect(no.boxes).toEqual([
      {
        text: 'Rev of Attached Drive and Target buffer do Not Match!\n\nAre you absolutely sure you wish to Continue ?',
        caption: 'Free Flash Firmware',
        buttons: MessageBoxButtons.YesNo,
        icon: MessageBoxIcon.Question,
        def: MessageBoxDefaultButton.Button2,
      },
    ]);
    expect(
      no.log().endsWith('Rev of Attached Drive and Target buffer do Not Match!\r\nUser Aborted !\r\n'),
    ).toBe(true);
    vi.restoreAllMocks();

    const yes = await rig('hitachi', {
      folder: true,
      answer: (t) => (t.includes('Sector Compare') ? DialogResult.No : DialogResult.Yes),
    });
    await yes.form.LoadFirmwareBuffer('Free.bin', 1, buildHitachiImage({ revision: '0046' }));
    await run(yes, 6);
    expect(yes.log()).toContain(
      'Rev of Attached Drive and Target buffer do Not Match!\r\nRev of Attached Drive and Target buffer are a Match!\r\n',
    );
    expect(yes.log().endsWith('Free Flash Aborted by User !\r\n')).toBe(true);
    expect(yes.flashed).toEqual([]);
  });

  it('asks "Do you wish to Continue ?" (captioned "Restore Firmware", bug 18) without a working folder', async () => {
    const r = await rig('hitachi', {
      answer: (t) => (t.includes('Do you wish') ? DialogResult.No : DialogResult.Yes),
    });
    await r.form.LoadFirmwareBuffer('Free.bin', 1, buildHitachiImage({ revision: '0047', seed: 9 }));
    const before = r.h.flash.slice();
    await run(r, 6);
    expect(r.boxes.map((b) => b.caption)).toEqual(['Free Flash Firmware', 'Restore Firmware']);
    expect(r.log().endsWith('Done !\r\nFree Flash Aborted by User !\r\n')).toBe(true);
    expect(same(r.h.flash, before)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// The round trip, and the CK3 Pro menu

describe('end to end', () => {
  it('dump a stock 0047, flash LT-Plus, restore to stock, fix the checksum: the flash is the stock image again', async () => {
    const r = await rig('hitachi', { folder: true });
    stubAutoLoads(r, '0047');
    const stock = STOCK_47();
    await run(r, 0);
    expect(same(r.form.slotData[2]!.image, stock)).toBe(true);
    await run(r, 3);
    expect(same(r.h.flash, LTPLUS_47())).toBe(true);
    await run(r, 4);
    expect(same(r.h.flash, stock)).toBe(true);
    // Master checksum (the "already set" box), then back to the stock checksum.
    await run(r, 5);
    expect(Array.from(r.h.flash.subarray(0x3e7fc, 0x3e800))).toEqual([0, 0, 0, 0]);
    r.form.logTextBox.Text = '';
    await run(r, 5);
    expect(same(r.h.flash, stock)).toBe(true);
    expect(hitachiFirmwareChecksum(r.h.flash)).toBe(hitachiRevisionById('0047').stockChecksum);
  });
});

describe('the CK3 Pro menu and the button', () => {
  it('hitachiFlashButton_Click runs RunHitachiOperation through runOperation', async () => {
    const { form } = await startForm('mock=hitachi');
    const ran = vi.spyOn(form, 'RunHitachiOperation').mockResolvedValue(undefined);
    const queued = vi.spyOn(form, 'runOperation');
    await form.hitachiFlashButton_Click();
    expect(queued).toHaveBeenCalledTimes(1);
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it.each([
    [3, 'restoreFirmwareRadioButton'],
    [4, 'flashLtPlusRadioButton'],
  ] as const)(
    'entry %i chooses its operation and runs RunHitachiOperation as an operation',
    async (sub, radio) => {
      const { form } = await startForm('mock=liteon-phat');
      const seen: boolean[] = [];
      vi.spyOn(form, 'RunHitachiOperation').mockImplementation(() => {
        seen.push(form[radio].Checked);
        return Promise.resolve();
      });
      vi.spyOn(form, 'RestoreCk3cpLcdTitleLater').mockResolvedValue(undefined);
      const queued = vi.spyOn(form, 'runOperation');
      form.ck3cpMenuLevel = 3;
      form.ck3cpMenuIndex = 3;
      form.ck3cpSubMenuIndex = sub;
      await form.HandleCk3cpMenuButton(4);
      expect(seen).toEqual([true]);
      expect(queued).toHaveBeenCalledTimes(1);
      expect([form.ck3cpMenuLevel, form.ck3cpMenuIndex, form.ck3cpSubMenuIndex]).toEqual([0, 1, 1]);
    },
  );
});
