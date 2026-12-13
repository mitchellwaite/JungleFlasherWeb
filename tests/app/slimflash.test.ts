// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep (recorded), and a real clock (the simulator's chip times use it).
const time = vi.hoisted(() => ({ slept: [] as number[] }));
vi.mock('../../src/time', () => ({
  sleep: (ms: number) => {
    time.slept.push(ms);
    return Promise.resolve();
  },
  timeGetTime: () => performance.now(),
  Beep: () => Promise.resolve(),
}));

// The MD5 of a 4 KB buffer, which a test can replace: the sector 0x3E000 hashes ReadFlashSlimOnline knows belong to
// real firmware, which synthetic data can't match.
const md5 = vi.hoisted(() => ({ override: null as string | null }));
vi.mock('../../src/crypto/md5', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/crypto/md5')>();
  return {
    ...real,
    getHashFromBuffer: (data: Uint8Array, length: number): string =>
      md5.override !== null && length === 0x1000 ? md5.override : real.getHashFromBuffer(data, length),
  };
});

import {
  SLIM_SECTOR_MODDED_A,
  SLIM_SECTOR_MODDED_B,
  SLIM_SECTOR_MODDED_C,
  SLIM_SECTOR_MODDED_D,
  SLIM_SECTOR_STOCK_A,
  SLIM_SECTOR_STOCK_B,
  slimOnlineHashes,
} from '../../src/app/slimflash';
import { spiWait } from '../../src/app/phat';
import { DialogResult } from '../../src/forms/core';
import { resetKeyboard, simulateKey, VK_ESCAPE } from '../../src/forms/keyboard';
import { sector3EBlock0, sector3EBlock1_y } from '../../src/generated/data/form1_data';
import type { SimX360Device } from '../../src/usb/sim';
import { slimImage, type SlimStockKind } from '../../src/usb/sim/slimimage';
import type { SimSlimSecure } from '../../src/usb/sim/slimsecure';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

afterEach(() => {
  vi.restoreAllMocks();
  resetKeyboard();
  spiWait.ms = 30000;
  md5.override = null;
  time.slept.length = 0;
});

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const log = (form: Form1): string => form.logTextBox.Text;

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

interface Setup {
  form: Form1;
  dev: SimX360Device;
  secure: SimSlimSecure;
  /** The drive's SPI flash contents. */
  flash: Uint8Array;
  boxes: { text: string; caption: string }[];
  dir: FakeDirectory;
}

/** A started form on a simulated slim, with a working folder (the dump's save goes there). */
async function start(
  profile: string,
  answer?: (text: string) => DialogResult,
  folder = true,
): Promise<Setup> {
  const { form, mock, boxes } = await startForm(`mock=${profile}`, undefined, answer ? { answer } : {});
  const dev = mock.adapters[0]!;
  const dir = new FakeDirectory();
  if (folder) {
    form.hasBackupFolder = true;
    form.workingFolder = dir as unknown as FileSystemDirectoryHandle;
    form.workingFolderPath = 'C:\\Jobs\\Test';
  }
  boxes.length = 0;
  return { form, dev, secure: dev.drive.slimSecure!, flash: dev.drive.phat!.flash.data, boxes, dir };
}

/** A D4S unlocked by its button and in vendor mode (status 0x72), its flash chip identified. */
async function unlocked(
  answer?: (text: string) => DialogResult,
  folder = true,
): Promise<Setup & { start: number }> {
  const s = await start('liteon-slim', answer, folder);
  await s.form.slimUnlockButton_Click();
  expect(s.form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
  expect(s.boxes).toEqual([]);
  s.form.logTextBox.Text = '';
  time.slept.length = 0;
  return { ...s, start: 0 };
}

/** Blanks the drive's flash sector 0x3E000 (the sim's stock image has filler there) and sets the hash the drive answers. */
function blankSector(s: Setup, hashIndex = 1): void {
  s.flash.fill(0xff, 0x3e000, 0x3f000);
  s.secure.hashes.set(0, slimOnlineHashes[hashIndex]!);
}

const SECTOR = (s: Setup): Uint8Array => s.flash.slice(0x3e000, 0x3f000);

// -----------------------------------------------------------------------------------------------------
describe('the Slim Unlock button', () => {
  it('on a D4S: unlocks, sends the intro, shows the flash chip and checks Slim', async () => {
    const s = await start('liteon-slim');
    expect(s.form.keyDriveModelLabel.Text.slice(0, 8)).toBe('DG-16D4S');
    await s.form.slimUnlockButton_Click();
    expect(s.boxes).toEqual([]);
    expect(s.secure.unlocked).toBe(true);
    expect(s.secure.passwordsAccepted).toBe(1);
    expect(s.form.slimCommandsRadioButton.Checked).toBe(true);
    expect(await s.form.GetPortStatus()).toBe(0x72);
    expect(s.form.flashTypeLabel.Text).toBe('Serial flash with status 0x72');
    expect(s.form.flashVendorIdLabel.Text).toBe('0xBF');
    expect(s.form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
    expect(s.form.slimUnlockButton.Enabled).toBe(true);
    expect(s.form.Cursor).toBe('default');
    expect(log(s.form)).toContain('Sending Password to Drive on port ' + s.form.keyPortAddressLabel.Text);
    expect(log(s.form)).toContain('\r\nSerial flash found with Status 0x72\r\n');
  });

  it('on a D5S: the DG-16D5S flow, with its own password and intro', async () => {
    const s = await start('liteon-slim2');
    expect(s.form.keyDriveModelLabel.Text.slice(0, 8)).toBe('DG-16D5S');
    const d4s = vi.spyOn(s.form, 'UnlockSlimDrive');
    const d5s = vi.spyOn(s.form, 'UnlockSlim2Drive');
    await s.form.slimUnlockButton_Click();
    expect(d4s).not.toHaveBeenCalled();
    expect(d5s).toHaveBeenCalledTimes(1);
    expect(s.boxes).toEqual([]);
    expect(s.secure.passwordsAccepted).toBe(1);
    expect(s.form.slimCommandsRadioButton.Checked).toBe(true);
    expect(s.form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
    expect(s.form.flashVendorIdLabel.Text).toBe('0xBF');
    expect(await s.form.GetPortStatus()).toBe(0x72);
  });

  it('and a D4S goes to UnlockSlimDrive', async () => {
    const s = await start('liteon-slim');
    const d4s = vi.spyOn(s.form, 'UnlockSlimDrive');
    const d5s = vi.spyOn(s.form, 'UnlockSlim2Drive');
    await s.form.slimUnlockButton_Click();
    expect(d4s).toHaveBeenCalledTimes(1);
    expect(d5s).not.toHaveBeenCalled();
  });

  it.each(['UnlockSlimDrive', 'UnlockSlim2Drive'] as const)(
    '%s with no drive: "No Drive Detected!", the key labels blanked, the wait cursor left (kept)',
    async (method) => {
      const { form, boxes } = await start('liteon-slim');
      vi.spyOn(form, 'IdentifySelectedDrive').mockImplementation(() => {
        form.mtkDriveVendorLabel.Text = 'No Drive Detected!';
        return Promise.resolve(0);
      });
      form.driveKeyLabel.Text = 'x';
      expect(await form[method]()).toBe(0);
      expect(boxes).toEqual([
        { text: 'No Drive Detected!\nSlim Un Lock aborted! ', caption: 'Slim Un Lock' },
      ]);
      expect(form.driveKeyStatusLabel.Text).toBe(' ');
      expect(form.driveKeyLabel.Text).toBe(' ');
      expect(form.slimCommandsRadioButton.Checked).toBe(true);
      expect(form.Cursor).toBe('wait');
    },
  );

  it('with the drive in vendor mode: a second click is refused', async () => {
    const s = await unlocked();
    await s.form.slimUnlockButton_Click();
    expect(s.boxes).toEqual([
      { text: 'Drive in Vendor Mode!\nSlim Un Lock aborted!', caption: 'Slim Un Lock' },
    ]);
    expect(s.secure.passwordsAccepted).toBe(1);
    expect(s.form.driveKeyLabel.Text).toBe(' ');
  });

  it.each(['UnlockSlimDrive', 'UnlockSlim2Drive'] as const)(
    '%s: "Unlock failed !" when the password transfer fails',
    async (method) => {
      const { form, boxes } = await start(method === 'UnlockSlimDrive' ? 'liteon-slim' : 'liteon-slim2');
      vi.spyOn(form, 'SendSlimUnlockPassword').mockResolvedValue(0);
      vi.spyOn(form, 'SendSlimUnlockPasswordD5S').mockResolvedValue(0);
      const intro = vi.spyOn(form, 'SendIntroDeviceIdSlim');
      expect(await form[method]()).toBe(0);
      expect(boxes).toEqual([{ text: 'Unlock failed !', caption: 'Slim Un Lock' }]);
      expect(intro).not.toHaveBeenCalled();
      expect(form.Cursor).toBe('default');
    },
  );

  it('a drive that refuses the password (the host cannot tell) fails at the intro', async () => {
    const { form, secure, boxes } = await start('liteon-slim', () => DialogResult.No);
    vi.spyOn(form, 'ComputeSlimUnlockPassword').mockImplementation((p) => {
      p.fill(0x11);
      return 1;
    });
    await form.slimUnlockButton_Click();
    expect(secure.passwordsRefused).toBe(1);
    expect(boxes.map((b) => b.caption)).toEqual(['MTK Vendor Intro failed']);
    expect(form.flashNameLabel.Text).not.toBe('SST(25LF020/25VF020)');
    expect(form.slimUnlockButton.Enabled).toBe(true);
  });

  it('the buttons are enabled again when a transfer throws', async () => {
    const { form } = await start('liteon-slim');
    vi.spyOn(form, 'ReadSlimInquiry').mockRejectedValue(new Error('usb'));
    await form.slimUnlockButton_Click();
    expect(form.slimUnlockButton.Enabled).toBe(true);
  });
});

// -----------------------------------------------------------------------------------------------------
describe('the simulator: the bank dump and the secure sector', () => {
  it('DumpSlimFlashBanks reads the whole flash by the PLDS commands, and the last one locks the unlock', async () => {
    const s = await unlocked();
    const marker = new Uint8Array(0x1000).fill(0x5a);
    await s.form.SendSlimVendorOutro();
    expect(await s.form.DumpSlimFlashBanks(marker)).toBe(1);
    expect(s.secure.dumpLog).toEqual([0, 0x8000, 0x10000, 0x18000, 0x20000, 0x28000, 0x30000, 0x38000]);
    // The sector passed in replaces the image's 0x3E000, the rest is the flash.
    const image = s.form.slotData[2]!.image;
    expect(same(image.subarray(0, 0x3e000), s.flash.subarray(0, 0x3e000))).toBe(true);
    expect(same(image.subarray(0x3e000, 0x3f000), marker)).toBe(true);
    expect(same(image.subarray(0x3f000), s.flash.subarray(0x3f000))).toBe(true);
    expect(log(s.form)).toMatch(/Reading Bank 3: \.{16}\r\nDumped in \d+mS\r\n\r\n$/);
    expect(s.secure.unlocked).toBe(false);
  });

  it('a Dump Failed ! when the drive has no flash to dump from (not a slim)', async () => {
    const s = await unlocked();
    s.secure.flashSource = null;
    expect(await s.form.DumpSlimFlashBanks(new Uint8Array(0x1000))).toBe(0);
    expect(log(s.form)).toContain('Dump Failed\r\n');
  });

  it('Escape aborts the dump', async () => {
    const s = await unlocked();
    simulateKey(VK_ESCAPE, true);
    expect(await s.form.DumpSlimFlashBanks(new Uint8Array(0x1000))).toBe(0);
    expect(log(s.form)).toContain('Aborted by User!');
    expect(s.secure.dumpLog).toEqual([]);
  });

  it('ReadDriveBlockSecure area 0, sectors 16 to 31, is the flash sector 0x3E000', async () => {
    const s = await unlocked();
    const block = new Uint8Array(16);
    await s.form.SendSlimVendorOutro();
    await s.form.SendSecurePage24Command(0, 0, 0, block);
    const got = new Uint8Array(0x1000);
    for (let b = 16; b < 32; b++)
      for (let c = 0; c < 0x100; c += 16) {
        expect(await s.form.ReadDriveBlockSecure(0, b, c, block)).toBe(1);
        got.set(block, (b - 16) * 0x100 + c);
      }
    expect(same(got, SECTOR(s))).toBe(true);
  });
});

// -----------------------------------------------------------------------------------------------------
describe('the MTK Read button on a D4S: ReadFlashSlimOnline', () => {
  it('a blank sector 0x3E000: patches it for the dump, dumps, restores it, saves Lite-OFW.bin as Source', async () => {
    const s = await unlocked();
    blankSector(s);
    const before = s.flash.slice();
    await s.form.mtkReadFlashButton_Click();
    const text = log(s.form);
    // (Loading the dump as Source tries iXtreme's auto-load, which has no file here.)
    expect(s.boxes.map((b) => b.caption)).toEqual(['Auto-Load iXtreme']);
    // The steps, in order.
    const steps = [
      'Serial flash found with Status 0x72\r\n',
      'Reading Drive Key.\r\n',
      '\r\nAuthorised !\r\n',
      'Grabbing sector 0x3E000.\r\n',
      'Blank 3E000 sector detected!\r\n',
      'Known f/w confirmed !\r\n',
      '\r\nUpdating flash for on-line dump.\r\n',
      'Erasing: 0x3E000',
      'Reading Bank 0: ',
      'Reading Bank 3: ',
      'Dumped in ',
      'Restoring sector 0x3E000.\r\n',
      '\r\nAuthorised !\r\n',
      'Restore 0x3E000 verified !\r\n',
      'Lite-On Dump file saved to C:\\Jobs\\Test\\Lite-OFW.bin\r\n',
    ];
    let at = 0;
    for (const step of steps) {
      const found = text.indexOf(step, at);
      expect(found, step).toBeGreaterThanOrEqual(0);
      at = found + step.length;
    }
    // Grabbing: sixteen dots, one per 256 bytes.
    expect(text).toContain('Grabbing sector 0x3E000.\r\n' + '.'.repeat(16) + '\r\n');
    // The sector held the online-dump patch when the dump ran.
    const online = s.secure.sectorAtFirstDump!;
    expect(same(online.subarray(0x800, 0x854), sector3EBlock1_y)).toBe(true);
    expect(online.subarray(0, 0x800).every((b) => b === 0xff)).toBe(true);
    // And is blank again after; nothing else in the flash was touched.
    expect(same(s.flash, before)).toBe(true);
    // The dump is the flash, saved and loaded as the Source.
    expect(same(s.dir.files.get('Lite-OFW.bin') ?? new Uint8Array(), before)).toBe(true);
    expect(same(s.form.slotData[0]!.image, before)).toBe(true);
    expect(s.form.slotPointers[0]!.type).toBe(5);
    // The drive is locked again by the dump's last command; the 12 x 250 ms waits ran three times.
    expect(text.match(/(?<!\.)\.{12}(?!\.)/g)).toHaveLength(3);
    expect(time.slept.filter((ms) => ms === 250).length).toBeGreaterThanOrEqual(36);
    expect(s.form.Cursor).toBe('default');
    expect(s.form.mtkReadFlashButton.Enabled).toBe(true);
  });

  it('the Read does write the flash: one sector erase and write to patch, one to restore', async () => {
    const s = await unlocked();
    blankSector(s);
    const erase = vi.spyOn(s.form, 'EraseSlimSpiSector3E000');
    const write = vi.spyOn(s.form, 'WriteSlimSpiSector3E000');
    const chip = vi.spyOn(s.form, 'EraseSlimSpiFlashChip');
    await s.form.mtkReadFlashButton_Click();
    expect(erase).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(2);
    expect(chip).not.toHaveBeenCalled();
    expect(same(write.mock.calls[0]![0].subarray(0x800, 0x854), sector3EBlock1_y)).toBe(true);
    expect(write.mock.calls[1]![0].every((b) => b === 0xff)).toBe(true);
  });

  it('the second hash set (hash4) patches with the other block', async () => {
    const s = await unlocked();
    blankSector(s, 3);
    await s.form.mtkReadFlashButton_Click();
    expect(log(s.form)).toContain('Known f/w confirmed !');
    expect(same(s.secure.sectorAtFirstDump!.subarray(0x800, 0x854), sector3EBlock0)).toBe(true);
    expect(log(s.form)).toContain('Restore 0x3E000 verified !');
  });

  it.each([1, 2, 4, 5])('the blank sector with hash %i is known', async (index) => {
    const s = await unlocked();
    blankSector(s, index);
    await s.form.mtkReadFlashButton_Click();
    expect(log(s.form)).toContain('Known f/w confirmed !');
    expect(same(s.secure.sectorAtFirstDump!.subarray(0x800, 0x854), sector3EBlock1_y)).toBe(true);
  });

  it('a blank sector with another hash: "Unknown f/w, Aborting !" and nothing written', async () => {
    const s = await unlocked();
    blankSector(s, 1);
    s.secure.hashes.set(0, new Uint8Array(16).fill(7));
    const before = s.flash.slice();
    const erase = vi.spyOn(s.form, 'EraseSlimSpiSector3E000');
    await s.form.mtkReadFlashButton_Click();
    expect(log(s.form)).toContain('Blank 3E000 sector detected!\r\nUnknown f/w, Aborting !\r\n');
    expect(erase).not.toHaveBeenCalled();
    expect(s.secure.dumpLog).toEqual([]);
    expect(same(s.flash, before)).toBe(true);
    expect(s.dir.files.size).toBe(0);
  });

  // Branches that need the real firmware's sector hashes: the MD5 is replaced (md5 above), the sim's sector is
  // synthetic.
  interface Branch {
    name: string;
    md5: string;
    hash: number[];
    wrong: number;
    lines: string[];
    unlocks: boolean;
    patches: boolean;
  }
  const BRANCHES: Branch[] = [
    {
      name: 'stock sector A',
      md5: SLIM_SECTOR_STOCK_A,
      hash: [0],
      wrong: 3,
      lines: ['Known f/w confirmed !\r\n'],
      unlocks: true,
      patches: true,
    },
    {
      name: 'modded sector A',
      md5: SLIM_SECTOR_MODDED_A,
      hash: [0],
      wrong: 3,
      lines: ['Modded sector detected !\r\nReady for on-line dump.\r\n'],
      unlocks: false,
      patches: false,
    },
    {
      name: 'stock sector B',
      md5: SLIM_SECTOR_STOCK_B,
      hash: [3],
      wrong: 0,
      lines: ['Known f/w confirmed !\r\n'],
      unlocks: true,
      patches: true,
    },
    {
      name: 'modded sector B',
      md5: SLIM_SECTOR_MODDED_B,
      hash: [3],
      wrong: 0,
      lines: ['Modded sector detected !\r\nReady for on-line dump.\r\n'],
      unlocks: false,
      patches: false,
    },
    {
      name: 'modded sector C',
      md5: SLIM_SECTOR_MODDED_C,
      hash: [1, 2, 4, 5],
      wrong: 0,
      lines: ['Modded sector detected !\r\nReady for on-line dump.\r\n'],
      unlocks: false,
      patches: false,
    },
    {
      name: 'modded sector D',
      md5: SLIM_SECTOR_MODDED_D,
      hash: [3],
      wrong: 0,
      lines: ['Modded sector detected !\r\nReady for on-line dump.\r\n'],
      unlocks: false,
      patches: false,
    },
  ];

  describe.each(BRANCHES)('$name', (b) => {
    it.each(b.hash)('with hash %i: the dump runs and the sector is restored', async (index) => {
      const s = await unlocked();
      s.secure.hashes.set(0, slimOnlineHashes[index]!);
      md5.override = b.md5;
      const stock = SECTOR(s);
      const unlock = vi.spyOn(s.form, 'UnlockSlimDrive');
      const write = vi.spyOn(s.form, 'WriteSlimSpiSector3E000');
      await s.form.mtkReadFlashButton_Click();
      for (const line of b.lines) expect(log(s.form)).toContain(line);
      expect(unlock).toHaveBeenCalledTimes(b.unlocks ? 1 : 0);
      // One write to patch for the dump (stock sectors only), and the restore.
      expect(write).toHaveBeenCalledTimes(b.patches ? 2 : 1);
      if (b.patches) expect(log(s.form)).toContain('\r\nUpdating flash for on-line dump.\r\n');
      else expect(log(s.form)).not.toContain('Updating flash');
      expect(log(s.form)).toContain('Restore 0x3E000 verified !\r\n');
      expect(s.dir.files.has('Lite-OFW.bin')).toBe(true);
      // A stock sector is restored as it was; a modded one is restored to the stock the original works out (the
      // un-modded sector, or 0xFF where it has no stock to give).
      if (b.patches) expect(same(SECTOR(s), stock)).toBe(true);
      else expect(same(SECTOR(s), stock)).toBe(false);
      if (b.patches) expect(same(s.secure.sectorAtFirstDump!, stock)).toBe(false);
    });

    it(`with the wrong hash: "Unknown f/w, aborting !", nothing written`, async () => {
      const s = await unlocked();
      s.secure.hashes.set(0, slimOnlineHashes[b.wrong]!);
      if (b.wrong === b.hash[0]) s.secure.hashes.set(0, new Uint8Array(16).fill(9));
      md5.override = b.md5;
      const before = s.flash.slice();
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).toContain('Unknown f/w, aborting !\r\n');
      expect(s.secure.dumpLog).toEqual([]);
      expect(same(s.flash, before)).toBe(true);
      expect(s.dir.files.size).toBe(0);
    });
  });

  it('a sector whose hash is none it knows goes on with a zero "stock" (bug kept) and restores zeros', async () => {
    const s = await unlocked();
    const before = s.flash.slice();
    await s.form.mtkReadFlashButton_Click();
    const text = log(s.form);
    expect(text).not.toContain('f/w');
    expect(text).toContain('Reading Bank 0: ');
    expect(text).toContain('Restore 0x3E000 verified !\r\n');
    // The dump is the flash as it was; the sector it holds afterwards is the zero buffer.
    expect(same(s.dir.files.get('Lite-OFW.bin') ?? new Uint8Array(), before)).toBe(true);
    expect(SECTOR(s).every((x) => x === 0)).toBe(true);
  });

  describe('failures', () => {
    it('"Unknown flash type Read aborted !"', async () => {
      const s = await unlocked();
      s.form.flashNameLabel.Text = 'Unknown type';
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).toBe('Unknown flash type Read aborted !\r\n');
    });

    it('"Invalid Status 0x.." when the drive is not in vendor mode', async () => {
      const s = await start('liteon-slim');
      s.form.slimCommandsRadioButton.Checked = true;
      s.form.flashNameLabel.Text = 'SST(25LF020/25VF020)';
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).toMatch(/Invalid Status 0x[0-9A-F]+\r\n$/);
      expect(s.dir.files.size).toBe(0);
    });

    it('"Spi is locked, Aborting!" for 0x8C and for 0x8E', async () => {
      const s = await unlocked();
      expect(await s.form.LockSlimSpiStatus()).toBe(1);
      s.form.logTextBox.Text = '';
      await s.form.mtkReadFlashButton_Click();
      expect(
        log(s.form).endsWith('Serial flash found with Status 0x72\r\nSpi is locked, Aborting!\r\n'),
      ).toBe(true);
      s.form.logTextBox.Text = '';
      vi.spyOn(s.form, 'ReadSlimSpiStatus').mockResolvedValue(0x8e);
      await s.form.mtkReadFlashButton_Click();
      expect(
        log(s.form).endsWith('Serial flash found with Status 0x72\r\nSpi is locked, Aborting!\r\n'),
      ).toBe(true);
    });

    it('"Authorisation Failed!" before the dump: nothing is written or saved', async () => {
      const s = await unlocked();
      blankSector(s);
      const before = s.flash.slice();
      vi.spyOn(s.form, 'VerifyDriveKey').mockResolvedValue(0);
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).toContain('Reading Drive Key.\r\n');
      expect(log(s.form)).toMatch(/\.{12}\r\nAuthorisation Failed!\r\n$/);
      expect(same(s.flash, before)).toBe(true);
      expect(s.dir.files.size).toBe(0);
    });

    it('"Read Failed !" while grabbing the sector', async () => {
      const s = await unlocked();
      blankSector(s);
      vi.spyOn(s.form, 'ReadDriveBlockSecure').mockResolvedValue(0);
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).toMatch(/Grabbing sector 0x3E000\.\r\n\r\nRead Failed !\r\n$/);
      expect(s.secure.dumpLog).toEqual([]);
      expect(s.dir.files.size).toBe(0);
    });

    it('"Drive hashing failed, aborting!"', async () => {
      const s = await unlocked();
      blankSector(s);
      vi.spyOn(s.form, 'ReadSecureModePage').mockResolvedValue(0);
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).toMatch(/\.{16}\r\nDrive hashing failed, aborting!\r\n$/);
      expect(s.dir.files.size).toBe(0);
    });

    it('asks the hash page for the digest with 16 and a third byte of 0 (the original passes n = 0x100)', async () => {
      const s = await unlocked();
      blankSector(s);
      const page = vi.spyOn(s.form, 'ReadSecureModePage');
      await s.form.mtkReadFlashButton_Click();
      expect(page).toHaveBeenCalledWith(0x23, 16, 0x100, expect.any(Uint8Array));
      expect(s.secure.secureLog.filter((e) => e.page === 0x23)).toEqual([
        { page: 0x23, a: 0x23, b: 16, c: 0 },
      ]);
    });

    it('a failed sector erase or write for the patch stops before the dump', async () => {
      for (const method of ['EraseSlimSpiSector3E000', 'WriteSlimSpiSector3E000'] as const) {
        const s = await unlocked();
        blankSector(s);
        vi.spyOn(s.form, method).mockResolvedValue(0);
        await s.form.mtkReadFlashButton_Click();
        expect(log(s.form)).toContain('Updating flash for on-line dump.\r\n');
        expect(log(s.form)).not.toContain('Restoring');
        expect(s.secure.dumpLog).toEqual([]);
        expect(s.dir.files.size).toBe(0);
        vi.restoreAllMocks();
      }
    });

    it('a failed dump leaves the Read without a save, the cursor back', async () => {
      const s = await unlocked();
      blankSector(s);
      vi.spyOn(s.form, 'DumpSlimFlashBanks').mockResolvedValue(0);
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).not.toContain('Restoring');
      expect(s.dir.files.size).toBe(0);
      expect(s.form.Cursor).toBe('default');
    });

    it.each(['ClearSlimSpiStatus', 'EraseSlimSpiSector3E000'] as const)(
      'when %s fails in the restore the dump is saved anyway',
      async (method) => {
        const s = await unlocked();
        blankSector(s);
        const real = s.form[method].bind(s.form) as () => Promise<number>;
        let calls = 0;
        // EraseSlimSpiSector3E000 is also called to patch: only its second call fails.
        vi.spyOn(s.form, method).mockImplementation(() => {
          calls++;
          return method === 'EraseSlimSpiSector3E000' && calls === 1 ? real() : Promise.resolve(0);
        });
        await s.form.mtkReadFlashButton_Click();
        expect(log(s.form)).toContain('Restoring sector 0x3E000.\r\n');
        expect(log(s.form)).not.toContain('verified');
        expect(s.dir.files.has('Lite-OFW.bin')).toBe(true);
        expect(s.form.Cursor).toBe('default');
      },
    );

    it('a failed restore write saves the dump, and leaves the patched sector in the drive', async () => {
      const s = await unlocked();
      blankSector(s);
      const real = s.form.WriteSlimSpiSector3E000.bind(s.form);
      let calls = 0;
      vi.spyOn(s.form, 'WriteSlimSpiSector3E000').mockImplementation((sector) => {
        calls++;
        return calls === 1 ? real(sector) : Promise.resolve(0);
      });
      await s.form.mtkReadFlashButton_Click();
      expect(s.dir.files.has('Lite-OFW.bin')).toBe(true);
      expect(same(SECTOR(s).subarray(0x800, 0x854), sector3EBlock1_y)).toBe(false);
      // The erase of the restore ran, and the write did not: the sector is blank.
      expect(SECTOR(s).every((x) => x === 0xff)).toBe(true);
    });

    it('"Authorisation Failed!" after the restore saves the dump', async () => {
      const s = await unlocked();
      blankSector(s);
      vi.spyOn(s.form, 'VerifyDriveKey').mockResolvedValueOnce(1).mockResolvedValue(0);
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).toMatch(/\r\nAuthorisation Failed!\r\n\r\nLite-On Dump file saved/);
      expect(log(s.form)).not.toContain('Restore 0x3E000');
    });

    it('"Read Failed !" while reading the restored sector saves the dump', async () => {
      const s = await unlocked();
      blankSector(s);
      const real = s.form.ReadDriveBlockSecure.bind(s.form);
      let calls = 0;
      vi.spyOn(s.form, 'ReadDriveBlockSecure').mockImplementation((a, b, c, out) => {
        calls++;
        return calls <= 256 ? real(a, b, c, out) : Promise.resolve(0);
      });
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).toMatch(/\r\nRead Failed !\r\n\r\nLite-On Dump file saved/);
      expect(s.dir.files.has('Lite-OFW.bin')).toBe(true);
    });

    it('"Restore 0x3E000 failed !" when the sector read back is not the stock one', async () => {
      const s = await unlocked();
      blankSector(s);
      const real = s.form.ReadDriveBlockSecure.bind(s.form);
      let calls = 0;
      vi.spyOn(s.form, 'ReadDriveBlockSecure').mockImplementation(async (a, b, c, out) => {
        calls++;
        const r = await real(a, b, c, out);
        if (calls > 256 && calls === 257) out[0] = 0x42;
        return r;
      });
      await s.form.mtkReadFlashButton_Click();
      expect(log(s.form)).toMatch(/Restore 0x3E000 failed !\r\n\r\nLite-On Dump file saved/);
    });
  });
});

// -----------------------------------------------------------------------------------------------------
describe('the MTK Write button on a D4S: WriteSlimFirmware', () => {
  /** A stock 0225 image (Target subtype 2) with a blank sector 0x3E000, loaded as the Target and spoofed. */
  async function target(s: Setup, kind: SlimStockKind = 'stock0225', blank = true): Promise<Uint8Array> {
    const image = slimImage({ kind, seed: 4 });
    if (blank) image.fill(0xff, 0x3e000, 0x3f000);
    await s.form.LoadFirmwareBuffer('target.bin', 1, image);
    expect(s.form.slotPointers[1]!.type).toBe(5);
    s.form.isTargetSpoofed = true;
    return image;
  }

  it('erases the chip, writes the image with the sector patched, verifies, restores and verifies the sector', async () => {
    const s = await unlocked();
    const image = await target(s);
    expect(s.form.slotPointers[1]!.subtype).toBe(2);
    const chip = vi.spyOn(s.form, 'EraseSlimSpiFlashChip');
    await s.form.mtkWriteFlashButton_Click();
    const text = log(s.form);
    expect(s.boxes).toEqual([]);
    expect(chip).toHaveBeenCalledTimes(1);
    const steps = [
      'SPi flash found with Status 0x72\r\n',
      'Writing target buffer to flash\r\n',
      '\r\nFlash Verification Test !',
      'Reading Bank 0: ',
      'Write verified OK !\r\n\r\n',
      'Restoring sector 0x3E000.\r\n',
      '\r\nAuthorised !\r\n',
      'Restore verified OK !\r\n',
    ];
    let at = 0;
    for (const step of steps) {
      const found = text.indexOf(step, at);
      expect(found, step).toBeGreaterThanOrEqual(0);
      at = found + step.length;
    }
    expect(s.form.ck3cpLine1).toBe('Restore verified !');
    // The chip now holds the image, its sector 0x3E000 as the Target had it (restored after the verify).
    expect(same(s.flash, image)).toBe(true);
    // The dump the verify made had the patched sector; the Target buffer has its own back.
    expect(same(s.form.slotData[1]!.image, image)).toBe(true);
    const patched = s.secure.sectorAtFirstDump!;
    expect(same(patched.subarray(0x800, 0x854), sector3EBlock1_y)).toBe(true);
    expect(time.slept).toContain(500);
    expect(s.form.mtkWriteFlashButton.Enabled).toBe(true);
  });

  it('subtypes 3 and 5 take the same patch, subtype 4 the other', async () => {
    for (const [kind, block] of [
      ['stock0401', sector3EBlock1_y],
      ['stock1071', sector3EBlock1_y],
      ['stock0272', sector3EBlock0],
    ] as const) {
      const s = await unlocked();
      const image = slimImage({ kind, seed: 5 });
      image.fill(0xff, 0x3e000, 0x3f000);
      await s.form.LoadFirmwareBuffer('target.bin', 1, image);
      s.form.isTargetSpoofed = true;
      await s.form.WriteSlimFirmware();
      expect(same(s.secure.sectorAtFirstDump!.subarray(0x800, 0x854), block), kind).toBe(true);
      expect(same(s.flash, image), kind).toBe(true);
      expect(log(s.form)).toContain('Restore verified OK !');
      vi.restoreAllMocks();
    }
  });

  it('the stock 9504 (subtype 1) with its known sector is patched by the XOR pad and restored', async () => {
    const s = await unlocked();
    const image = await target(s, 'stock9504', false);
    expect(s.form.slotPointers[1]!.subtype).toBe(1);
    md5.override = SLIM_SECTOR_STOCK_A;
    await s.form.mtkWriteFlashButton_Click();
    expect(log(s.form)).toContain('Write verified OK !');
    expect(log(s.form)).toContain('Restore verified OK !');
    expect(same(s.flash, image)).toBe(true);
    // The sector sent for the verify differs from the Target's in the pad's range.
    const sent = s.secure.sectorAtFirstDump!;
    expect(same(sent, image.subarray(0x3e000, 0x3f000))).toBe(false);
    expect(same(sent.subarray(0, 0x600), image.subarray(0x3e000, 0x3e600))).toBe(true);
  });

  it('subtype 4 with the other known sector (hash B) is patched at 0x810', async () => {
    const s = await unlocked();
    const image = await target(s, 'stock0272', false);
    md5.override = SLIM_SECTOR_STOCK_B;
    await s.form.WriteSlimFirmware();
    expect(log(s.form)).toContain('Restore verified OK !');
    const sent = s.secure.sectorAtFirstDump!;
    expect(same(sent.subarray(0, 0x810), image.subarray(0x3e000, 0x3e810))).toBe(true);
    expect(same(sent.subarray(0x810, 0x860), image.subarray(0x3e810, 0x3e860))).toBe(false);
  });

  it('a Target sector that is none of the known ones: returns without a word and writes nothing', async () => {
    const s = await unlocked();
    const before = s.flash.slice();
    const chip = vi.spyOn(s.form, 'EraseSlimSpiFlashChip');
    await target(s, 'stock0225', false);
    await s.form.mtkWriteFlashButton_Click();
    expect(log(s.form).endsWith('SPi flash found with Status 0x72\r\n')).toBe(true);
    expect(chip).not.toHaveBeenCalled();
    expect(same(s.flash, before)).toBe(true);
  });

  it('a Target of a subtype it has no patch for (no match) returns without a word', async () => {
    const s = await unlocked();
    await target(s);
    s.form.slotPointers[1]!.subtype = 9;
    const chip = vi.spyOn(s.form, 'EraseSlimSpiFlashChip');
    await s.form.WriteSlimFirmware();
    expect(chip).not.toHaveBeenCalled();
    expect(log(s.form).endsWith('SPi flash found with Status 0x72\r\n')).toBe(true);
  });

  it('"Unknown flash type Write aborted !"', async () => {
    const s = await unlocked();
    s.form.flashNameLabel.Text = 'Unknown type';
    await s.form.WriteSlimFirmware();
    expect(log(s.form)).toBe('Unknown flash type Write aborted !\r\n');
  });

  it('"No Firmware is loaded to Target buffer"', async () => {
    const s = await unlocked();
    await s.form.WriteSlimFirmware();
    expect(s.boxes).toEqual([{ text: 'No Firmware is loaded to Target buffer', caption: 'F/W Write' }]);
    expect(log(s.form)).not.toContain('flash found');
  });

  it('a Target not spoofed asks, and No ends the write', async () => {
    const s = await unlocked(() => DialogResult.No);
    await target(s);
    s.form.isTargetSpoofed = false;
    s.form.is0800FirmwareLoaded = false;
    const chip = vi.spyOn(s.form, 'EraseSlimSpiFlashChip');
    await s.form.WriteSlimFirmware();
    expect(s.boxes).toEqual([
      { text: 'Target has not been spoofed,\nAre you sure you wish to proceed ?', caption: 'F/W Write' },
    ]);
    expect(chip).not.toHaveBeenCalled();
  });

  it('a Target not spoofed and Yes goes on', async () => {
    const s = await unlocked(() => DialogResult.Yes);
    const image = await target(s);
    s.form.isTargetSpoofed = false;
    await s.form.WriteSlimFirmware();
    expect(s.boxes).toHaveLength(1);
    expect(same(s.flash, image)).toBe(true);
  });

  it('"Invalid Status" when the drive is not in vendor mode', async () => {
    const s = await start('liteon-slim');
    s.form.flashNameLabel.Text = 'SST(25LF020/25VF020)';
    await target(s);
    await s.form.WriteSlimFirmware();
    expect(log(s.form)).toMatch(/Invalid Status 0x[0-9A-F]+\r\n$/);
    expect(s.boxes).toEqual([{ text: 'Drive returned Invalid Status!', caption: 'F/W Write' }]);
  });

  it('"Spi is locked, Aborting!" for 0x8C and 0x8E', async () => {
    const s = await unlocked();
    await target(s);
    await s.form.LockSlimSpiStatus();
    s.form.logTextBox.Text = '';
    await s.form.WriteSlimFirmware();
    expect(log(s.form).endsWith('SPi flash found with Status 0x72\r\nSpi is locked, Aborting!\r\n')).toBe(
      true,
    );
    s.form.logTextBox.Text = '';
    vi.spyOn(s.form, 'ReadSlimSpiStatus').mockResolvedValue(0x8e);
    await s.form.WriteSlimFirmware();
    expect(log(s.form).endsWith('SPi flash found with Status 0x72\r\nSpi is locked, Aborting!\r\n')).toBe(
      true,
    );
  });

  it('"Firmware in Target buffer is not Lite-On, write aborted" for another type', async () => {
    const s = await unlocked();
    await s.form.LoadFirmwareBuffer('target.bin', 1, slimImage({ kind: 'ltu1175', seed: 4 }));
    expect(s.form.slotPointers[1]!.type).toBe(6);
    s.form.isTargetSpoofed = true;
    await s.form.WriteSlimFirmware();
    expect(s.boxes).toEqual([
      { text: 'Firmware in Target buffer is not Lite-On, write aborted', caption: 'F/W Write' },
    ]);
  });

  it('a failed chip erase puts the Target sector back and stops', async () => {
    const s = await unlocked();
    const image = await target(s);
    const before = s.flash.slice();
    vi.spyOn(s.form, 'EraseSlimSpiFlashChip').mockResolvedValue(0);
    await s.form.WriteSlimFirmware();
    expect(same(s.form.slotData[1]!.image, image)).toBe(true);
    expect(log(s.form)).not.toContain('Writing target buffer');
    expect(same(s.flash, before)).toBe(true);
    expect(s.form.Cursor).toBe('default');
  });

  it('a failed chip write (1) puts the Target sector back and stops', async () => {
    const s = await unlocked();
    const image = await target(s);
    vi.spyOn(s.form, 'WriteSlimSpiFlashChip').mockResolvedValue(1);
    await s.form.WriteSlimFirmware();
    expect(same(s.form.slotData[1]!.image, image)).toBe(true);
    expect(log(s.form)).toMatch(/Writing target buffer to flash\r\n$/);
    expect(log(s.form)).not.toContain('Flash Verification Test');
  });

  it("a chip erase that does not complete (slim.ts keeps JungleFlasherEx's wait) stops the write", async () => {
    const s = await unlocked();
    await target(s);
    // A chip that never finishes its erase.
    vi.spyOn(s.form, 'WaitSlimSpiStatus').mockResolvedValue(1);
    await s.form.WriteSlimFirmware();
    expect(log(s.form)).not.toContain('Writing target buffer to flash');
    expect(log(s.form)).not.toContain('Flash Verification Test');
  });

  it('"Write Verify Failed !" when the dump is not the Target, with the Target sector restored', async () => {
    const s = await unlocked();
    const image = await target(s);
    vi.spyOn(s.form, 'DumpSlimFlashBanks').mockImplementation(() => {
      s.form.slotData[2]!.image.fill(0x11);
      return Promise.resolve(1);
    });
    await s.form.WriteSlimFirmware();
    expect(log(s.form)).toMatch(/Write Verify Failed !\r\n$/);
    expect(same(s.form.slotData[1]!.image, image)).toBe(true);
    // The chip keeps the patched sector (the original does not undo it).
    expect(same(s.flash.subarray(0x800 + 0x3e000, 0x3e854 + 0), sector3EBlock1_y)).toBe(true);
  });

  it('a failed dump for the verify stops with the Target sector restored', async () => {
    const s = await unlocked();
    const image = await target(s);
    vi.spyOn(s.form, 'DumpSlimFlashBanks').mockResolvedValue(0);
    await s.form.WriteSlimFirmware();
    expect(log(s.form)).toMatch(/Flash Verification Test !$/);
    expect(same(s.form.slotData[1]!.image, image)).toBe(true);
  });

  it.each(['ClearSlimSpiStatus', 'EraseSlimSpiSector3E000', 'WriteSlimSpiSector3E000'] as const)(
    'when the restore step %s fails the write ends there, after "Restoring sector 0x3E000."',
    async (method) => {
      const s = await unlocked();
      await target(s);
      vi.spyOn(s.form, method).mockResolvedValue(0);
      await s.form.WriteSlimFirmware();
      expect(log(s.form)).toMatch(/Write verified OK !\r\n\r\nRestoring sector 0x3E000\.\r\n/);
      expect(log(s.form)).not.toContain('Authorised');
    },
  );

  it('"Authorisation Failed!" after the restore: "Restore Verify Failed !"', async () => {
    const s = await unlocked();
    await target(s);
    vi.spyOn(s.form, 'VerifyDriveKey').mockResolvedValue(0);
    await s.form.WriteSlimFirmware();
    expect(log(s.form)).toMatch(/\r\nAuthorisation Failed!\r\nRestore Verify Failed !\r\n$/);
  });

  it('"Restore Verify Failed !" when the sector read back is not the Target\'s', async () => {
    const s = await unlocked();
    // A Target whose sector is not blank, so that an erased sector (the write is stubbed) differs from it.
    await target(s, 'stock0272', false);
    md5.override = SLIM_SECTOR_STOCK_B;
    vi.spyOn(s.form, 'WriteSlimSpiSector3E000').mockResolvedValue(1);
    await s.form.WriteSlimFirmware();
    expect(log(s.form)).toMatch(/\r\nAuthorised !\r\n\.{16}\r\nRestore Verify Failed !\r\n/);
    expect(log(s.form)).not.toContain('Restore verified OK');
    // (The restore's erase set the line last; nothing set "Restore verified !".)
    expect(s.form.ck3cpLine1).toBe('Erasing:  0x3E000');
  });

  it('Read and Write are the Slim ones only with the Slim radio button checked', async () => {
    const s = await unlocked();
    const read = vi.spyOn(s.form, 'ReadFlashSlimOnline').mockResolvedValue();
    const write = vi.spyOn(s.form, 'WriteSlimFirmware').mockResolvedValue();
    await s.form.mtkReadFlashButton_Click();
    await s.form.mtkWriteFlashButton_Click();
    expect(read).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
