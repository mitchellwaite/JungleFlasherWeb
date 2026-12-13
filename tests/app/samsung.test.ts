// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep (recorded), and a real clock.
const time = vi.hoisted(() => ({ slept: [] as number[] }));
vi.mock('../../src/time', () => ({
  sleep: (ms: number) => {
    time.slept.push(ms);
    return Promise.resolve();
  },
  timeGetTime: () => performance.now(),
}));

import { DialogResult, Keys } from '../../src/forms/core';
import { resetKeyboard, simulateKey, VK_ESCAPE } from '../../src/forms/keyboard';
import { cString } from '../../src/firmware/slot';
import { samsungIxLt, samsungLt19 } from '../../src/firmware/signatures';
import {
  buildSamsungImage,
  readSamsungImageKey,
  SAMSUNG_KEY_RECORD_SIZE,
  SAMSUNG_KEY_RECORDS,
  samsungKeyRecord,
  SIM_SAMSUNG_KEY,
  SimParallelFlash,
  SimPhat,
  type SimX360Device,
} from '../../src/usb/sim';
import { Registry } from '../../src/storage/registry';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

afterEach(() => {
  vi.restoreAllMocks();
  resetKeyboard();
  time.slept.length = 0;
  Reflect.deleteProperty(window, 'showSaveFilePicker');
});

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');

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

function useWorkingFolder(form: Form1): FakeDirectory {
  const dir = new FakeDirectory();
  form.hasBackupFolder = true;
  form.workingFolder = dir as unknown as FileSystemDirectoryHandle;
  form.workingFolderPath = 'C:\\Jobs\\Test';
  return dir;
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

async function samsung(
  profile = 'samsung',
  answer: (text: string) => DialogResult = () => DialogResult.Yes,
): Promise<{ form: Form1; dev: SimX360Device; boxes: { text: string; caption: string }[] }> {
  const { form, mock, boxes } = await startForm(`mock=${profile}`, undefined, { answer });
  boxes.length = 0;
  return { form, dev: mock.adapters[0]!, boxes };
}

const log = (form: Form1): string => form.logTextBox.Text;

const SAMMY_PROMPT =
  'Sammy_Un_Lock will unlock a Samsung MS28 with stock f/w and LT \n' +
  'and LT+ flashed drives. \n' +
  'For iXtreme ver 1.4 and before, unlock using 0800 DVD. \n' +
  'For iXtreme 1.5, unlock drive by powering up with tray half open.\n' +
  'Do you wish to proceed anyway ?\n';

describe('detection and the unlock', () => {
  it('detection finds a Samsung whose key verifies, and its vendor intro is refused until the unlock', async () => {
    const { form, dev } = await samsung();
    form.logTextBox.Text = '';
    await form.IdentifySelectedDrive();
    expect(log(form)).toContain(
      '\r\nKey NOT in KeyDB \r\nKey is: ' +
        hex(SIM_SAMSUNG_KEY) +
        '\r\nKey has been tested and verified, thanks C4eva ! \r\n',
    );
    expect(log(form)).toContain('Drive is Samsung.. \r\n');
    expect(form.mtkDvdKeyStatusLabel.Text).toBe('Verified');
    expect((await form.SendPhatVendorIntro()) & 0xff).not.toBe(0x70);
    expect(dev.drive.phat!.inVendor).toBe(false);
  });

  it('a key found in the key database: its record and job name', async () => {
    const { form } = await samsung();
    Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList').SetValue(hex(SIM_SAMSUNG_KEY), '7');
    const record = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\7');
    record.SetValue('JobName', 'Sammy');
    record.SetValue('WorkingDir', 'C:\\Jobs\\Sammy');
    record.SetValue('LastFile', 'C:\\Jobs\\Sammy\\SAM-OFW.bin');
    record.SetValue('Index', '7');
    form.logTextBox.Text = '';
    await form.DetectSamsungAndCheckKeyDb();
    expect(log(form)).toContain('\r\nKey found in KeyDB at record (7 - Sammy)\r\n');
    expect(form.keyDbWorkingDir).toBe('C:\\Jobs\\Sammy');
  });

  it('the Sammy button: the prompt, the three stages, status 0x70 and the flash ID', async () => {
    const { form, dev, boxes } = await samsung();
    form.slim2CommandsRadioButton.Checked = true;
    form.logTextBox.Text = '';
    await form.samsungUnlockButton_Click();
    expect(boxes).toEqual([{ text: SAMMY_PROMPT, caption: 'Sammy-Un-Lock' }]);
    expect(form.phatCommandsRadioButton.Checked).toBe(true);
    expect(log(form)).toMatch(
      new RegExp(
        '^\r\nSending Sammy_Un_Lock to Drive on port ' +
          form.keyPortAddressLabel.Text +
          '\r\nStage 1, Complete!\r\nStage 2, Complete!\r\nStage 3, Complete!\r\nDone!\r\n' +
          'Sending Vendor Intro\r\nRequesting Device ID\r\n',
      ),
    );
    expect(await form.GetPortStatus()).toBe(0x70);
    expect(form.flashTypeLabel.Text).toBe('Parallel flash with Status 0x70');
    expect(form.flashNameLabel.Text).toBe('SST(SST39SF020)');
    // Stage 3 wrote the drive's own key back: one more record, the same key.
    const flash = dev.drive.phat!.parallel!;
    expect(same(readSamsungImageKey(flash.data)!, SIM_SAMSUNG_KEY)).toBe(true);
    expect(flash.operations).toEqual(['id', 'exit']);
    expect(form.mtkIntroButton.Enabled).toBe(true);
    // Stage 2 retried nothing; the 2 s before stage 3.
    expect(time.slept).toContain(2000);
  });

  it('answered No: "Sammy-Un-Lock NOT sent ", and nothing sent', async () => {
    const { form, dev } = await samsung(undefined, () => DialogResult.No);
    await form.UnlockSamsungDrive();
    expect(log(form)).toContain('Sammy-Un-Lock NOT sent \r\n');
    expect(log(form)).not.toContain('Sending Sammy_Un_Lock');
    expect(dev.drive.phat!.isUnlocked).toBe(false);
  });

  it('a drive that does not answer the key read: "Failed at Stage 1"', async () => {
    const { form, boxes } = await samsung('liteon-phat');
    await form.UnlockSamsungDrive();
    expect(boxes.map((b) => [b.text, b.caption])).toEqual([
      [SAMMY_PROMPT, 'Sammy-Un-Lock'],
      ['Failed at Stage 1', 'Sammy_Un_Lock'],
    ]);
    expect(log(form)).not.toContain('Stage 1, Complete!');
  });

  it('a drive that refuses the MODE SELECT twice: "Failed at Stage 2", 2 s apart', async () => {
    const { form, boxes } = await samsung();
    const out = vi.spyOn(await import('../../src/ata/ata'), 'AtapiDataOut').mockResolvedValue(1);
    time.slept.length = 0;
    await form.UnlockSamsungDrive();
    expect(out).toHaveBeenCalledTimes(2);
    expect(time.slept).toContain(2000);
    expect(boxes.map((b) => b.text)).toEqual([SAMMY_PROMPT, 'Failed at Stage 2']);
  });

  it('an intro refused four times: "Vendor Intro Failed", 250 ms apart', async () => {
    const { form } = await samsung();
    const intro = vi.fn(() => Promise.resolve(0x51));
    Object.assign(form, { SendPhatVendorIntro: intro });
    time.slept.length = 0;
    await form.UnlockSamsungDrive();
    expect(intro).toHaveBeenCalledTimes(4);
    expect(time.slept.filter((ms) => ms === 250)).toHaveLength(3);
    expect(log(form)).toContain('Sending Vendor Intro\r\nVendor Intro Failed\r\n');
    expect(log(form)).not.toContain('Requesting Device ID');
  });

  it('keeps bug 6: a second intro that works leaves the flash type label unset', async () => {
    const { form } = await samsung();
    const intro = form.SendPhatVendorIntro.bind(form);
    let calls = 0;
    Object.assign(form, {
      SendPhatVendorIntro: vi.fn(async () => (++calls === 1 ? 0x51 : intro())),
    });
    await form.UnlockSamsungDrive();
    expect(log(form)).toContain('Sending Vendor Intro\r\nRequesting Device ID\r\n');
    expect(form.flashNameLabel.Text).toBe('SST(SST39SF020)');
    expect(form.flashTypeLabel.Text).toBe('');
  });

  it('a bare PCB (blank flash): the key read fails, and the boot ROM takes the intro at once', async () => {
    const { form, boxes } = await samsung('samsung-blank');
    await form.UnlockSamsungDrive();
    expect(boxes.map((b) => b.text)).toEqual([SAMMY_PROMPT, 'Failed at Stage 1']);
    expect((await form.SendPhatVendorIntro()) & 0xff).toBe(0x70);
    expect(await form.ReadParallelFlashId()).toBe(0xbfb6);
  });

  it('the Intro button on a bare PCB: status 0x70 and the SST39SF020', async () => {
    const { form } = await samsung('samsung-blank');
    await form.mtkIntroButton_Click();
    expect(await form.GetPortStatus()).toBe(0x70);
    expect(form.flashNameLabel.Text).toBe('SST(SST39SF020)');
    expect(form.mtkDriveVendorLabel.Text).toBe('Drive in Vendor Mode!');
  });

  it('the CK3 Pro menu entry runs the unlock', async () => {
    const { form, dev } = await samsung();
    form.ck3cpMenuLevel = 3;
    form.ck3cpMenuIndex = 1;
    form.ck3cpSubMenuIndex = 2;
    await form.HandleCk3cpMenuButton(4);
    expect(dev.drive.phat!.isUnlocked).toBe(true);
    expect(form.ck3cpMenuLevel).toBe(0);
  });

  it('the simulated drive unlocks on a key write armed by a blank one, until its power is cycled', () => {
    const drive = new SimPhat({ model: 'samsung' });
    const page = (key: Uint8Array): Uint8Array => {
      const p = new Uint8Array(58).fill(0xff);
      p.fill(0, 0, 8);
      p[8] = 0xfb;
      p[9] = 0x30;
      p.set(key, 10);
      return p;
    };
    drive.modeSelect(page(SIM_SAMSUNG_KEY));
    expect(drive.isUnlocked).toBe(false);
    drive.modeSelect(page(new Uint8Array(16).fill(0xff)));
    expect(drive.isUnlocked).toBe(false);
    drive.modeSelect(page(SIM_SAMSUNG_KEY));
    expect(drive.isUnlocked).toBe(true);
    drive.powerCycle();
    expect(drive.isUnlocked).toBe(false);
  });
});

describe('the simulated parallel flash', () => {
  const cycle = (chip: SimParallelFlash, ...writes: [number, number][]): void => {
    for (const [a, v] of writes) chip.write(a, v);
  };

  it('answers its ID in ID mode, and programs only with AA 55 A0 first', () => {
    const chip = new SimParallelFlash();
    cycle(chip, [0x5555, 0xaa], [0x2aaa, 0x55], [0x5555, 0x90]);
    expect([chip.read(0), chip.read(1)]).toEqual([0xbf, 0xb6]);
    cycle(chip, [0x5555, 0xaa], [0x2aaa, 0x55], [0x5555, 0xf0]);
    expect(chip.read(0)).toBe(0xff);
    chip.write(0x1234, 0x12);
    expect(chip.read(0x1234)).toBe(0xff);
    cycle(chip, [0x5555, 0xaa], [0x2aaa, 0x55], [0x5555, 0xa0], [0x31234, 0x12]);
    expect(chip.read(0x31234)).toBe(0x12);
    // Programming can only clear bits.
    cycle(chip, [0x5555, 0xaa], [0x2aaa, 0x55], [0x5555, 0xa0], [0x31234, 0x21]);
    expect(chip.read(0x31234)).toBe(0x00);
  });

  it('erases a 4 KB sector or the whole chip', () => {
    const chip = new SimParallelFlash({}, new Uint8Array(0x40000));
    const erase = [
      [0x5555, 0xaa],
      [0x2aaa, 0x55],
      [0x5555, 0x80],
      [0x5555, 0xaa],
      [0x2aaa, 0x55],
    ] as [number, number][];
    cycle(chip, ...erase, [0x21000, 0x30]);
    expect(chip.data.subarray(0x21000, 0x22000).every((b) => b === 0xff)).toBe(true);
    expect(chip.data[0x20fff]).toBe(0);
    expect(chip.data[0x22000]).toBe(0);
    cycle(chip, ...erase, [0x5555, 0x10]);
    expect(chip.data.every((b) => b === 0xff)).toBe(true);
    expect(chip.operations).toEqual(['sector-erase@21000', 'chip-erase']);
  });
});

describe('the flash in vendor mode', () => {
  async function unlocked(profile = 'samsung', answer?: (text: string) => DialogResult) {
    const started = await samsung(profile, answer);
    if (profile === 'samsung-blank') await started.form.mtkIntroButton_Click();
    else await started.form.UnlockSamsungDrive();
    started.boxes.length = 0;
    return started;
  }

  it('Read: dumps the chip, saves SAM-OFW.bin and loads it as a Samsung MS28 Source with its key', async () => {
    const { form, dev } = await unlocked();
    const dir = useWorkingFolder(form);
    form.logTextBox.Text = '';
    await form.mtkReadFlashButton_Click();
    const text = log(form);
    expect(text).toContain('Parallel flash found with Status 0x70\r\n');
    expect(text).toContain('\r\nReading Bank 0: ................\r\nReading Bank 1: ');
    expect(text).toMatch(/\r\nDumped in \d+mS\r\n/);
    expect(text).toContain('\r\nSamsung Dump file saved to C:\\Jobs\\Test\\SAM-OFW.bin\r\n');
    expect(text).toContain('\r\nLoading MTK_Flash source file \r\n');
    expect(same(dir.files.get('SAM-OFW.bin')!, dev.drive.phat!.parallel!.data)).toBe(true);
    const source = form.slotPointers[0]!;
    expect([source.type, source.subtype]).toEqual([1, 2]);
    expect(same(source.key, SIM_SAMSUNG_KEY)).toBe(true);
    expect(cString(source.osig)).toBe('TSSTcorpDVD-ROM TS-H943Ams28');
    expect(form.sourceVendorLabel.Text).toBe('Samsung');
    expect(form.sourceFirmwareTypeLabel.Text.trimEnd()).toBe('Stock');
  });

  it('a second dump goes to SAM-OFW_1.bin; without a working folder the save picker asks', async () => {
    const { form } = await unlocked();
    const dir = useWorkingFolder(form);
    dir.files.set('SAM-OFW.bin', new Uint8Array(1));
    await form.ReadFlashByStatus();
    expect(dir.files.get('SAM-OFW_1.bin')?.length).toBe(0x40000);
    form.hasBackupFolder = false;
    form.workingFolder = null;
    const saved = usePicker();
    await form.ReadFlashByStatus();
    expect(saved.get('SAM-OFW.bin')?.length).toBe(0x40000);
    expect(log(form)).toContain('\r\nSamsung Dump file saved to SAM-OFW.bin\r\n');
  });

  it('Escape aborts the read', async () => {
    const { form } = await unlocked();
    simulateKey(VK_ESCAPE, true);
    expect(await form.ReadParallelFlashChip()).toBe(1);
    expect(log(form)).toContain('\r\nAborted by User!\r\n');
  });

  it('keeps bug 12: two failed packets anywhere in the chip fail the read', async () => {
    const { form } = await unlocked();
    const read = form.UsbReadParallelFlashBytes.bind(form);
    let calls = 0;
    Object.assign(form, {
      UsbReadParallelFlashBytes: vi.fn(async (...args: Parameters<Form1['UsbReadParallelFlashBytes']>) => {
        calls++;
        // One failure in bank 0, page 3 and one in bank 2, page 40; each retried page then reads.
        if (calls === 3 * 5 + 2 || calls === 600 * 5 + 1) return 0;
        return read(...args);
      }),
    });
    form.logTextBox.Text = '';
    expect(await form.ReadParallelFlashChip()).toBe(1);
    expect(log(form)).toContain('Read Failed!\r\n');
    expect(log(form)).toContain('Reading Bank 2: ');
    expect(log(form)).not.toContain('Reading Bank 3: ');
  });

  it('a packet the drive answers out of vendor mode is retried and fails', async () => {
    const { form, dev } = await unlocked();
    const data = new Uint8Array(56);
    await form.mtkOutroButton_Click();
    expect(dev.drive.phat!.inVendor).toBe(false);
    expect(await form.UsbReadParallelFlashBytes(0, 0, 0, 56, data)).toBe(0);
    expect(await form.UsbWriteParallelFlashBytes(0, 0, 0, 56, data)).toBe(0);
  });

  it('Erase: confirmed, the chip erase, 3 s, then the blank test', async () => {
    const { form, dev, boxes } = await unlocked();
    form.logTextBox.Text = '';
    time.slept.length = 0;
    await form.mtkEraseFlashButton_Click();
    expect(boxes.map((b) => b.caption)).toEqual(['Erase Flash']);
    const text = log(form);
    expect(text).toContain('Parallel flash found with Status 0x70\r\n');
    expect(text).toContain(
      '\r\nSending Chip Erase request to port ' +
        form.keyPortAddressLabel.Text +
        '\r\nErasing:............\r\n',
    );
    expect(text).toContain('Blank Test !\r\nReading Bank 0: ................\r\nReading Bank 1: ');
    expect(text).toContain('Blank verified OK !\r\n');
    expect(time.slept.filter((ms) => ms === 250)).toHaveLength(12);
    const flash = dev.drive.phat!.parallel!;
    expect(flash.data.every((b) => b === 0xff)).toBe(true);
    expect(flash.operations).toContain('chip-erase');
  });

  it('an erase that leaves a sector: "Blank test Failed !" after 17 bytes', async () => {
    const { form, dev } = await unlocked();
    dev.drive.phat!.parallel!.stuckSectors.add(0x12);
    await form.EraseFlashByStatus();
    // Sector 2 of bank 1 starts at page 32: three dots, then 17 bytes that aren't 0xFF.
    expect(log(form)).toContain('Reading Bank 1: ...' + 'x'.repeat(17) + 'Blank test Failed !\r\n');
  });

  it('Write: refuses a Target that is not a Samsung image', async () => {
    const { form, boxes } = await unlocked();
    form.slotPointers[1]!.type = 3;
    form.isTargetSpoofed = true;
    await form.WriteFlashByStatus();
    expect(boxes.map((b) => b.text)).toEqual(['Firmware in Target buffer is not Samsung, write aborted']);
  });

  it('Write: erases, writes bank by bank (pages 0 last) and verifies', async () => {
    const { form, dev } = await unlocked();
    const target = buildSamsungImage({ lt201: true, seed: 7 });
    await form.LoadFirmwareBuffer('LT-sammy-v2.01.bin', 1, target);
    expect([form.slotPointers[1]!.type, form.slotPointers[1]!.subtype]).toEqual([1, 2]);
    form.isTargetSpoofed = true;
    const pages: string[] = [];
    const write = form.UsbWriteParallelFlashBytes.bind(form);
    Object.assign(form, {
      UsbWriteParallelFlashBytes: vi.fn(async (...args: Parameters<Form1['UsbWriteParallelFlashBytes']>) => {
        if (args[2] === 0) pages.push(`${args[0]}:${args[1]}`);
        return write(...args);
      }),
    });
    form.logTextBox.Text = '';
    await form.mtkWriteFlashButton_Click();
    const text = log(form);
    expect(text).toContain('Writing target buffer to flash\r\n\r\nSending Chip Erase request to port ');
    // A dot, then one per 16 pages from page 16 (page 0 goes last).
    expect(text).toContain('Writing Bank 0: ................\r\nWriting Bank 1: ');
    expect(text).toContain('\r\nFlash Verification Test !\r\nReading Bank 0: ');
    expect(text).toContain('Write verified OK !\r\n\r\n');
    expect(same(dev.drive.phat!.parallel!.data, form.slotData[1]!.image.subarray(0, 0x40000))).toBe(true);
    expect(form.ck3cpLine1).toBe('Write verified !');
    // Bank 3 first, page 1 to 255; then page 0 of banks 3, 2, 1, 0.
    expect(pages.slice(0, 2)).toEqual(['3:1', '3:2']);
    expect(pages[255]).toBe('2:1');
    expect(pages.slice(-4)).toEqual(['3:0', '2:0', '1:0', '0:0']);
    // Each bank's 16 sectors erased before it is written.
    expect(dev.drive.phat!.parallel!.operations.filter((op) => op.startsWith('sector-erase'))).toHaveLength(
      64,
    );
  });

  it('Write, unspoofed: the box answered Yes writes the Target as it is (a bare PCB)', async () => {
    const { form, dev, boxes } = await unlocked('samsung-blank');
    const target = buildSamsungImage({ lt201: true, seed: 5 });
    await form.LoadFirmwareBuffer('LT-sammy-v2.01.bin', 1, target);
    form.isTargetSpoofed = false;
    await form.WriteFlashByStatus();
    expect(boxes.map((b) => b.text)).toEqual([
      'Target has not been spoofed,\nAre you sure you wish to proceed ?',
    ]);
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    expect(same(dev.drive.phat!.parallel!.data, target)).toBe(true);
    // After a power cycle the drive runs the firmware: it answers the key read with the image's key.
    dev.drive.phat!.powerCycle();
    expect(dev.drive.phat!.runs).toBe(true);
    expect(same(dev.drive.phat!.samsungKeyRead(), SIM_SAMSUNG_KEY)).toBe(true);
  });

  it('a failed page: "Write Failed!" after two tries, no verify', async () => {
    const { form } = await unlocked();
    await form.LoadFirmwareBuffer('t.bin', 1, buildSamsungImage({ lt201: true }));
    form.isTargetSpoofed = true;
    Object.assign(form, { UsbWriteParallelFlashBytes: vi.fn(() => Promise.resolve(0)) });
    await form.WriteFlashByStatus();
    expect(log(form)).toContain('Writing Bank 0: .Write Failed!\r\n');
    expect(log(form)).not.toContain('Flash Verification Test');
  });

  it('a sector that does not erase: "Write Verify Failed !"', async () => {
    const { form, dev } = await unlocked();
    await form.LoadFirmwareBuffer('t.bin', 1, buildSamsungImage({ lt201: true, seed: 11 }));
    form.isTargetSpoofed = true;
    dev.drive.phat!.parallel!.stuckSectors.add(0x05);
    await form.WriteFlashByStatus();
    expect(log(form)).toContain('Write Verify Failed !\r\n');
  });

  it('Ctrl+Write takes a file, erases, writes and verifies', async () => {
    const { form, dev } = await unlocked();
    const image = buildSamsungImage({ seed: 3 });
    Object.assign(form, {
      LoadFirmwareFileForWrite: vi.fn(async () => {
        await form.LoadFirmwareBuffer('f.bin', 1, image);
        return 1;
      }),
    });
    await form.ForceWriteFirmwareFromFile();
    expect(log(form)).toContain('Parallel flash found with Status 0x70\r\n');
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    expect(same(dev.drive.phat!.parallel!.data, image)).toBe(true);
  });

  it('the outro takes the drive out of vendor mode', async () => {
    const { form, dev } = await unlocked();
    await form.mtkOutroButton_Click();
    expect(dev.drive.phat!.inVendor).toBe(false);
  });
});

describe('AutoFlashSamsung (an unlock with a working folder)', () => {
  it('dumps and saves; with no LT image to load, "Load Failed"', async () => {
    const { form, dev, boxes } = await samsung();
    const dir = useWorkingFolder(form);
    await form.samsungUnlockButton_Click();
    expect(same(dir.files.get('SAM-OFW.bin')!, dev.drive.phat!.parallel!.data)).toBe(true);
    expect(boxes.map((b) => b.caption)).toEqual(['Auto-Load iXtreme']);
    expect(boxes[0]!.text).toBe("Can't open file C:\\Jobs\\Test\\firmware\\LT-sammy-v2.01.bin");
    expect(log(form)).toContain('Load Failed\r\n');
  });

  /** The LT image, as AutoLoadLtPlusTarget would load it (a synthetic one: the real one is the user's). */
  function giveLt(form: Form1): Uint8Array {
    const lt = buildSamsungImage({ lt201: true, seed: 9, keys: [new Uint8Array(16).fill(0x11)] });
    Object.assign(form, {
      AutoLoadLtPlusTarget: vi.fn(async () => {
        form.logTextBox.AppendText('Auto-');
        await form.LoadFirmwareBuffer('LT-sammy-v2.01.bin', 1, lt);
        return 1;
      }),
    });
    return lt;
  }

  it('answered No: "Auto-Flashing was aborted!", the flash untouched', async () => {
    const { form, dev, boxes } = await samsung(undefined, (text) =>
      text.startsWith('Drive has been unlocked') ? DialogResult.No : DialogResult.Yes,
    );
    useWorkingFolder(form);
    giveLt(form);
    const before = dev.drive.phat!.parallel!.data.slice();
    await form.samsungUnlockButton_Click();
    expect(boxes.map((b) => b.caption)).toEqual(['Auto Flash']);
    expect(log(form)).toContain('Auto-Flashing was aborted!\r\n');
    // The unlock's stage 3 appended a key record; nothing else changed.
    const free = SAMSUNG_KEY_RECORDS + SAMSUNG_KEY_RECORD_SIZE;
    before.set(samsungKeyRecord(SIM_SAMSUNG_KEY), free);
    expect(same(dev.drive.phat!.parallel!.data, before)).toBe(true);
  });

  it('answered Yes: the spoofed LT image goes to the flash with the drive key, and verifies', async () => {
    const { form, dev } = await samsung();
    useWorkingFolder(form);
    giveLt(form);
    await form.samsungUnlockButton_Click();
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    const flash = dev.drive.phat!.parallel!.data;
    expect(same(readSamsungImageKey(flash)!, SIM_SAMSUNG_KEY)).toBe(true);
    expect(flash[0x5d4b]).toBe(0x16);
  });
});

describe('the drive key: Ctrl+Shift+F1 and Write Key', () => {
  it('Ctrl+Shift+F1 saves the key as <key>.bin in the working folder', async () => {
    const { form } = await samsung();
    const dir = useWorkingFolder(form);
    form.logTextBox.Text = '';
    await form.Form1_KeyDown(form, { KeyCode: Keys.F1, Control: true, Shift: true, Alt: false } as never);
    const name = hex(SIM_SAMSUNG_KEY) + '.bin';
    expect(same(dir.files.get(name)!, SIM_SAMSUNG_KEY)).toBe(true);
    expect(log(form)).toBe(
      '\r\nRetrieving Key from Samsung Drive on port ' +
        form.keyPortAddressLabel.Text +
        '\r\nExtracted drive key ' +
        hex(SIM_SAMSUNG_KEY) +
        '\r\nSammy key saved to C:\\Jobs\\Test\\' +
        name +
        '\r\n',
    );
  });

  it('without a working folder the picker saves it; a drive without the key read: "Failed to retrieve key"', async () => {
    const { form } = await samsung();
    const saved = usePicker();
    await form.SaveSamsungDriveKey();
    expect(same(saved.get(hex(SIM_SAMSUNG_KEY) + '.bin')!, SIM_SAMSUNG_KEY)).toBe(true);
    const other = await samsung('liteon-phat');
    await other.form.SaveSamsungDriveKey();
    expect(other.boxes.map((b) => [b.text, b.caption])).toEqual([['Failed to retrieve key', 'Sammy_Key']]);
  });

  it("Write Key writes the Target's key to the drive in two stages", async () => {
    const { form, dev } = await samsung();
    const newKey = Uint8Array.from({ length: 16 }, (_, i) => 0x30 + i);
    await form.LoadFirmwareBuffer('t.bin', 1, buildSamsungImage({ keys: [newKey] }));
    form.logTextBox.Text = '';
    await form.targetWriteKeyMenuItem_Click();
    expect(log(form)).toBe('Stage 1, Complete!\r\nStage 2, Complete!\r\nDone!\r\n');
    expect(same(dev.drive.phat!.key!, newKey)).toBe(true);
  });
});

describe('ParseFirmwareImage, the Samsung images', () => {
  async function parse(image: Uint8Array, answer?: (text: string) => DialogResult) {
    const started = await samsung(undefined, answer);
    const result = await started.form.LoadFirmwareBuffer('x.bin', 0, image);
    return { ...started, result };
  }

  const version = (form: Form1): string => cString(form.slotPointers[0]!.firmwareVersion);

  it('an MS28 by default, an MS25 by the bytes at 0x868, 0x869 and 0x86E', async () => {
    const ms28 = await parse(buildSamsungImage());
    expect(ms28.result).toBe(1);
    expect([ms28.form.slotPointers[0]!.type, ms28.form.slotPointers[0]!.subtype]).toEqual([1, 2]);
    const { form } = await parse(buildSamsungImage({ ms25: true }));
    expect(form.slotPointers[0]!.subtype).toBe(1);
    expect(cString(form.slotPointers[0]!.osig)).toBe('TSSTcorpDVD-ROM TS-H943Ams25');
  });

  it('the versions: a text at 0xFFE0, iXtreme LT, LT v1.9, v2.0, v2.01, Stock', async () => {
    const withText = buildSamsungImage();
    withText.fill(0, 0xffe0, 0x10000);
    withText.set(
      Uint8Array.from('iXtreme v1.61 sim', (c) => c.charCodeAt(0)),
      0xffe0,
    );
    expect(version((await parse(withText)).form)).toBe('iXtreme v1.61 sim');
    const ix = buildSamsungImage();
    ix.set(samsungIxLt, 0x2380);
    expect(version((await parse(ix)).form)).toBe('iXtreme LT');
    const lt19 = buildSamsungImage();
    lt19.set(samsungLt19, 0x2380);
    expect(version((await parse(lt19)).form)).toBe('LT v1.9   ');
    lt19[0x5000] = 2;
    expect(version((await parse(lt19)).form)).toBe('LT v2.0   ');
    expect(version((await parse(buildSamsungImage({ lt201: true }))).form)).toBe('LT v2.01  ');
    expect(version((await parse(buildSamsungImage())).form)).toBe('Stock');
  });

  it('the key is the last record before the first blank one', async () => {
    const keys = [1, 2, 3].map((k) => new Uint8Array(16).fill(k));
    const { form } = await parse(buildSamsungImage({ keys }));
    expect(same(form.slotPointers[0]!.key, keys[2]!)).toBe(true);
    expect(form.slotPointers[0]!.keyOffset).toBe(SAMSUNG_KEY_RECORDS + 2 * SAMSUNG_KEY_RECORD_SIZE + 4);
  });

  it('no blank record by 0x49E0: "Drive Key not found", and the parse fails', async () => {
    const keys = Array.from({ length: 60 }, (_, k) => new Uint8Array(16).fill(k + 1));
    const { result, boxes } = await parse(buildSamsungImage({ keys }));
    expect(result).toBe(0);
    expect(boxes.map((b) => [b.text, b.caption])).toEqual([['Drive Key not found', 'Parse Firmware']]);
  });

  it('a Source whose key is zero: the key list, and the repair to the last good key (SAM-OFW-Fixed.bin)', async () => {
    const good = new Uint8Array(16).fill(0x42);
    const bad = Uint8Array.of(0xbb, 0xbb, 0xbb, ...new Array<number>(13).fill(0xff));
    const image = buildSamsungImage({ keys: [good, good, bad, new Uint8Array(16)] });
    const saved = usePicker();
    const { form, boxes } = await parse(image);
    const text = log(form);
    expect(text).toContain(
      '\r\nScanning sector 0x4000 for keys\r\n\r\n' +
        '0x401A  ' +
        hex(good) +
        '\r\n0x4044  ' +
        hex(good) +
        '\r\n0x406E  ' +
        hex(bad) +
        '\r\n0x4098  ' +
        '00'.repeat(16) +
        '\r\n5 keys populated \r\n\r\n' +
        '0x401A  ' +
        hex(good) +
        ' x 2\r\n',
    );
    expect(boxes.map((b) => b.caption)).toContain('Sammy-Un-Lock Repair');
    expect(boxes.find((b) => b.caption === 'Sammy-Un-Lock Repair')!.text).toBe(
      'Last good key ' +
        hex(good) +
        ' found 2 times, starting at 0x401A\nDo you wish to revert to this key ?\n\nPress yes to proceed.',
    );
    expect(text).toContain('Reverting to last good key ' + hex(good) + ' found at 0x401A\r\n');
    expect(text).toContain('\r\nF/W file saved to SAM-OFW-Fixed.bin\r\n');
    const fixed = saved.get('SAM-OFW-Fixed.bin')!;
    expect(fixed[0x401a + 16]).toBe(0xff);
    expect(fixed.subarray(0x401a + 16, 0x5000).every((b) => b === 0xff)).toBe(true);
    // The fixed image is loaded as the Source: its key is the good one.
    expect(same(form.slotPointers[0]!.key, good)).toBe(true);
    expect(form.lastSavedFilePath).toBe('SAM-OFW-Fixed.bin');
  });

  it('Ctrl+Shift+F10 lists a good Source key without the repair', async () => {
    const { form, boxes } = await parse(buildSamsungImage());
    form.sourceKeyTextBox.Text = hex(SIM_SAMSUNG_KEY);
    form.logTextBox.Text = '';
    boxes.length = 0;
    await form.Form1_KeyDown(form, { KeyCode: Keys.F10, Control: true, Shift: true, Alt: false } as never);
    expect(log(form)).toBe(
      '\r\nScanning sector 0x4000 for keys\r\n\r\n0x401A  ' +
        hex(SIM_SAMSUNG_KEY) +
        '\r\n2 keys populated \r\n\r\n',
    );
    expect(boxes).toEqual([]);
  });
});
