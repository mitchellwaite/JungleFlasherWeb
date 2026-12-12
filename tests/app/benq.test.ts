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
}));

import { spiWait } from '../../src/app/phat';
import { DialogResult } from '../../src/forms/core';
import { resetKeyboard, simulateKey, VK_ESCAPE } from '../../src/forms/keyboard';
import { cString } from '../../src/firmware/slot';
import {
  vad0442Lt19,
  vad0442Lt191,
  vad0442Lt20,
  vadIxLt,
  vadLt,
  vadLtPlus,
  vadLtPlus11,
} from '../../src/firmware/signatures';
import {
  BENQ_INQUIRY_OFFSET,
  BENQ_KEY_OFFSET,
  BENQ_UNLOCK_BLOCKS,
  buildBenqImage,
  SIM_BENQ_KEY,
  SimPhat,
  type SimX360Device,
} from '../../src/usb/sim';
import { EncryptHitachiFirmware } from '../../src/crypto/hitachi';
import { benqMagicKeys_tr } from '../../src/generated/data/form1_data';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

afterEach(() => {
  vi.restoreAllMocks();
  resetKeyboard();
  spiWait.ms = 30000;
  time.slept.length = 0;
  Reflect.deleteProperty(window, 'showSaveFilePicker');
});

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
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

async function benq(
  profile = 'benq',
  answer?: (text: string) => DialogResult,
): Promise<{ form: Form1; dev: SimX360Device; boxes: { text: string; caption: string }[] }> {
  const { form, mock, boxes } = await startForm(`mock=${profile}`, undefined, answer ? { answer } : {});
  boxes.length = 0;
  return { form, dev: mock.adapters[0]!, boxes };
}

const log = (form: Form1): string => form.logTextBox.Text;

describe('detection and the unlock', () => {
  it('detection finds a BenQ, whose vendor intro is refused until the unlock', async () => {
    const { form, dev } = await benq();
    await form.IdentifySelectedDrive();
    expect(log(form)).toContain('Drive is Benq.. \r\n');
    expect((await form.SendPhatVendorIntro()) & 0xff).not.toBe(0x73);
    expect(dev.drive.phat!.isUnlocked).toBe(false);
    expect(dev.drive.phat!.inVendor).toBe(false);
  });

  it('the Benq button sends the 49 magic keys, gets status 0x73 and identifies the flash', async () => {
    const { form, dev, boxes } = await benq();
    form.slim2CommandsRadioButton.Checked = true;
    await form.benqUnlockButton_Click();
    expect(boxes).toEqual([]);
    expect(form.phatCommandsRadioButton.Checked).toBe(true);
    expect(dev.drive.phat!.isUnlocked).toBe(true);
    expect(await form.GetPortStatus()).toBe(0x73);
    expect(log(form)).toContain(
      '\r\nSending Magic Keys to Drive on port ' +
        form.keyPortAddressLabel.Text +
        '\r\n' +
        '.'.repeat(BENQ_UNLOCK_BLOCKS) +
        '\r\nDone!\r\nSending Vendor Intro\r\nRequesting Device ID\r\n',
    );
    // The drive refuses the first intro after the unlock, as the user's did: bug 6 leaves the label unset.
    expect(form.flashTypeLabel.Text).toBe('');
    expect(form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
    // An SST 25LF020 gets its block protection cleared (EWSR, WRSR).
    const chip = dev.drive.phat!.flash.instructions;
    expect(chip.slice(chip.indexOf(0x90))).toEqual([0x90, 0x50, 0x01]);
    expect(form.mtkIntroButton.Enabled).toBe(true);
  });

  it('a second unlock finds the drive in vendor mode and stops', async () => {
    const { form, boxes } = await benq();
    await form.benqUnlockButton_Click();
    await form.benqUnlockButton_Click();
    expect(boxes).toEqual([
      { text: 'Drive in Vendor Mode!\nBenq Un Lock aborted!', caption: 'Benq Un Lock' },
    ]);
    expect(form.driveKeyLabel.Text).toBe(' ');
    expect(form.driveKeyStatusLabel.Text).toBe(' ');
  });

  it('no drive: the box, and nothing sent', async () => {
    const { form, dev, boxes } = await benq('no-drive');
    await form.UnlockBenqDrive();
    expect(boxes).toEqual([{ text: 'No Drive Detected!\nBenq Un Lock aborted! ', caption: 'Benq Un Lock' }]);
    expect(log(form)).not.toContain('Sending Magic Keys');
    expect(dev.drive.phat).toBeNull();
  });

  it('a drive that refuses the blocks: "Benq-Un-Lock command returned an Error"', async () => {
    const { form, boxes } = await benq('liteon-phat');
    await form.UnlockBenqDrive();
    expect(boxes).toEqual([{ text: 'Benq-Un-Lock command returned an Error', caption: 'Warning' }]);
    expect(log(form)).not.toContain('Done!');
  });

  it('an intro refused four times: "Vendor Intro Failed", 250 ms apart, and the flash type label is not set', async () => {
    const { form } = await benq();
    const intro = vi.fn(() => Promise.resolve(0x51));
    Object.assign(form, { SendPhatVendorIntro: intro });
    time.slept.length = 0;
    await form.UnlockBenqDrive();
    expect(intro).toHaveBeenCalledTimes(4);
    expect(time.slept.filter((ms) => ms === 250)).toHaveLength(3);
    expect(log(form)).toContain('Sending Vendor Intro\r\nVendor Intro Failed\r\n');
    expect(log(form)).not.toContain('Requesting Device ID');
  });

  it('keeps bug 6: the flash type label is set only when the first intro works', async () => {
    // The default drive refuses the first intro after the unlock (as the user's did): the second one works.
    let { form, dev } = await benq();
    await form.UnlockBenqDrive();
    expect(log(form)).toContain('Sending Vendor Intro\r\nRequesting Device ID\r\n');
    expect(dev.drive.phat!.intros).toHaveLength(1);
    expect(form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
    expect(form.flashTypeLabel.Text).toBe('');
    // A drive that takes the first one gets the label.
    ({ form, dev } = await benq());
    const phat = dev.drive.phat!;
    const unlockBlock = phat.unlockBlock.bind(phat);
    vi.spyOn(phat, 'unlockBlock').mockImplementation((data: Uint8Array) => {
      unlockBlock(data);
      if (phat.isUnlocked) phat.introRefusals = 0;
    });
    await form.UnlockBenqDrive();
    expect(form.flashTypeLabel.Text).toBe('Serial flash with status 0x73');
  });

  it('a drive with blank flash takes the intro without the unlock (its boot ROM)', async () => {
    const { form } = await benq('benq-blank');
    expect((await form.SendPhatVendorIntro()) & 0xff).toBe(0x73);
    expect(await form.ReadSpi73FlashId()).toBe(0xbf43);
  });

  it('the simulated drive unlocks only on the 49 blocks in order, until its power is cycled', () => {
    const drive = new SimPhat({ model: 'benq' });
    const block = (k: number): Uint8Array => {
      const enc = new Uint8Array(16);
      EncryptHitachiFirmware(benqMagicKeys_tr.slice(k * 16, k * 16 + 16), enc, 16);
      return enc;
    };
    for (let k = 0; k < 48; k++) drive.unlockBlock(block(k));
    drive.unlockBlock(Uint8Array.from({ length: 16 }, (_, i) => i)); // DetectBenqDrive's 16 bytes
    drive.unlockBlock(block(48));
    expect(drive.isUnlocked).toBe(false);
    for (let k = 0; k < 49; k++) drive.unlockBlock(block(k));
    expect(drive.isUnlocked).toBe(true);
    drive.powerCycle();
    expect(drive.isUnlocked).toBe(false);
  });

  it('the CK3 Pro menu entry runs the unlock', async () => {
    const { form, dev } = await benq();
    form.ck3cpMenuLevel = 3;
    form.ck3cpMenuIndex = 1;
    form.ck3cpSubMenuIndex = 1;
    await form.HandleCk3cpMenuButton(4);
    expect(dev.drive.phat!.isUnlocked).toBe(true);
    expect(form.ck3cpMenuLevel).toBe(0);
  });
});

describe('the flash in vendor mode', () => {
  async function unlocked(profile = 'benq') {
    const started = await benq(profile, () => DialogResult.Yes);
    await started.form.UnlockBenqDrive();
    return started;
  }

  it('Read: dumps the chip, saves BENQ-OFW.bin and loads it as a BenQ 0442 Source with its key', async () => {
    const { form, dev } = await unlocked();
    const dir = useWorkingFolder(form);
    await form.mtkReadFlashButton_Click();
    const text = log(form);
    expect(text).toContain('Serial flash found with Status 0x73\r\n');
    expect(text).toContain('\r\nReading Bank 0: ................');
    expect(text).toMatch(/\r\nDumped in \d+mS\r\n/);
    expect(text).toContain('\r\nBenq Dump file saved to C:\\Jobs\\Test\\BENQ-OFW.bin\r\n');
    expect(text).toContain('\r\nLoading MTK_Flash source file \r\n');
    expect(same(dir.files.get('BENQ-OFW.bin')!, dev.drive.phat!.flash.data)).toBe(true);
    const source = form.slotPointers[0]!;
    expect([source.type, source.subtype]).toEqual([3, 3]);
    expect(source.keyOffset).toBe(BENQ_KEY_OFFSET);
    expect(same(source.key, SIM_BENQ_KEY)).toBe(true);
    expect(form.sourceVendorLabel.Text).toBe('Benq');
    expect(form.sourceRevLabel.Text).toBe('04421C');
    expect(form.sourceFirmwareTypeLabel.Text.trimEnd()).toBe('Stock');
  });

  it('a second dump goes to BENQ-OFW_1.bin; without a working folder the save picker asks', async () => {
    const { form } = await unlocked();
    const dir = useWorkingFolder(form);
    dir.files.set('BENQ-OFW.bin', new Uint8Array(1));
    await form.ReadFlashByStatus();
    expect(dir.files.get('BENQ-OFW_1.bin')?.length).toBe(0x40000);
    form.hasBackupFolder = false;
    form.workingFolder = null;
    const saved = usePicker();
    await form.ReadFlashByStatus();
    expect(saved.get('BENQ-OFW.bin')?.length).toBe(0x40000);
    expect(log(form)).toContain('\r\nBenq Dump file saved to BENQ-OFW.bin\r\n');
  });

  it('Escape aborts the read', async () => {
    const { form } = await unlocked();
    simulateKey(VK_ESCAPE, true);
    expect(await form.ReadSpi73FlashChip()).toBe(1);
    expect(log(form)).toContain('\r\nAborted by User!\r\n');
  });

  it('Erase: confirmed, always chip erase C7 (bug 3), then the blank test', async () => {
    const { form, dev, boxes } = await unlocked();
    await form.mtkEraseFlashButton_Click();
    expect(boxes.map((b) => b.caption)).toEqual(['Erase Flash']);
    expect(log(form)).toContain('SPi flash found with Status 0x73\r\n');
    expect(log(form)).toContain('Sending Chip Erase to Port ');
    expect(log(form)).toContain('Blank Test !\r\n');
    expect(log(form)).toContain('Blank verified OK !\r\n');
    const flash = dev.drive.phat!.flash;
    expect(flash.data.every((b) => b === 0xff)).toBe(true);
    // The chip is an SST, whose own erase is 60: the original's test compares references and sends C7.
    expect(flash.instructions).toContain(0xc7);
    expect(flash.instructions).not.toContain(0x60);
  });

  it('an erase that never finishes logs "Erase did not complete!", and the blank test runs anyway', async () => {
    const { form, dev } = await unlocked();
    spiWait.ms = 50;
    dev.drive.phat!.flash.eraseNeverFinishes = true;
    await form.EraseFlashByStatus();
    // (The busy simulated chip reads as 0xFF, so the blank test passes: the sim's, not a drive's.)
    expect(log(form)).toContain('\r\nErase did not complete!\r\nBlank Test !\r\n');
  });

  it('Write: refuses a Target that is not a BenQ image', async () => {
    const { form, boxes } = await unlocked();
    form.slotPointers[1]!.type = 4;
    form.isTargetSpoofed = true;
    await form.WriteFlashByStatus();
    expect(boxes.map((b) => b.text)).toEqual(['Firmware in Target buffer is not Benq, write aborted']);
  });

  it('Write: erases, writes the Target and verifies it', async () => {
    const { form, dev } = await unlocked();
    const target = buildBenqImage({ ltPlus30: true, seed: 7 });
    await form.LoadFirmwareBuffer('LTPlus-0442-v3.0.bin', 1, target);
    expect([form.slotPointers[1]!.type, form.slotPointers[1]!.subtype]).toEqual([3, 3]);
    form.isTargetSpoofed = true;
    await form.mtkWriteFlashButton_Click();
    expect(log(form)).toContain('Writing target buffer to flash\r\nWriting Bank 0: ');
    expect(log(form)).toContain('\r\nFlash Verification Test !');
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    expect(same(dev.drive.phat!.flash.data, form.slotData[1]!.image)).toBe(true);
    expect(form.ck3cpLine1).toBe('Write verified !');
  });

  it('a page that never finishes: "Write failed at bank N, page N", no verify', async () => {
    const { form, dev } = await unlocked();
    await form.LoadFirmwareBuffer('t.bin', 1, buildBenqImage({ ltPlus30: true }));
    form.isTargetSpoofed = true;
    dev.drive.phat!.flash.stuckPages.add(2 * 256 + 9);
    spiWait.ms = 50;
    await form.WriteFlashByStatus();
    expect(log(form)).toContain('\r\nWrite failed at bank 2, page 9\r\n');
    expect(log(form)).not.toContain('Flash Verification Test');
  });

  it('Ctrl+Write takes a file, erases, writes and verifies', async () => {
    const { form, dev } = await unlocked();
    const image = buildBenqImage({ seed: 3 });
    Object.assign(form, {
      LoadFirmwareFileForWrite: vi.fn(async () => {
        await form.LoadFirmwareBuffer('f.bin', 1, image);
        return 1;
      }),
    });
    await form.ForceWriteFirmwareFromFile();
    expect(log(form)).toContain('SPi flash found with Status 0x73\r\n');
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    expect(same(dev.drive.phat!.flash.data, image)).toBe(true);
  });

  it('the outro takes the drive out of vendor mode', async () => {
    const { form, dev } = await unlocked();
    await form.mtkOutroButton_Click();
    expect(dev.drive.phat!.inVendor).toBe(false);
    expect(form.mtkDriveVendorLabel.Text).not.toBe('Drive in Vendor Mode!');
  });
});

describe('AutoFlashBenq (an unlock with a working folder)', () => {
  it('dumps and saves; with no LT-Plus image to load, "Load Failed"', async () => {
    const { form, dev, boxes } = await benq();
    const dir = useWorkingFolder(form);
    await form.benqUnlockButton_Click();
    expect(same(dir.files.get('BENQ-OFW.bin')!, dev.drive.phat!.flash.data)).toBe(true);
    expect(boxes.map((b) => b.caption)).toEqual(['Auto-Load iXtreme']);
    expect(boxes[0]!.text).toBe("Can't open file C:\\Jobs\\Test\\firmware\\LTPlus-0442-v3.0.bin");
    expect(log(form)).toContain('Load Failed\r\n');
  });

  /** The LT-Plus 0442 image, as AutoLoadLtPlusTarget would load it (a synthetic one: the real one is the user's). */
  function giveLtPlus(form: Form1): Uint8Array {
    const lt = buildBenqImage({ ltPlus30: true, seed: 9, key: new Uint8Array(16).fill(0x11) });
    Object.assign(form, {
      AutoLoadLtPlusTarget: vi.fn(async () => {
        form.logTextBox.AppendText('Auto-');
        await form.LoadFirmwareBuffer('LTPlus-0442-v3.0.bin', 1, lt);
        return 1;
      }),
    });
    return lt;
  }

  it('answered No: "Auto-Flashing was aborted!", the flash untouched', async () => {
    const { form, dev, boxes } = await benq(undefined, (text) =>
      text.startsWith('Drive has been unlocked') ? DialogResult.No : DialogResult.OK,
    );
    useWorkingFolder(form);
    giveLtPlus(form);
    const before = dev.drive.phat!.flash.data.slice();
    await form.benqUnlockButton_Click();
    expect(boxes.map((b) => b.caption)).toEqual(['Auto Flash']);
    expect(boxes[0]!.text).toBe(
      'Drive has been unlocked, put in vendor mode and dumped.\n' +
        'iXtreme has auto-loaded and been spoofed from source.\n\n' +
        'Do You wish to proceed with erase and Flash\n',
    );
    expect(log(form)).toContain('Auto-Flashing was aborted!\r\n');
    expect(same(dev.drive.phat!.flash.data, before)).toBe(true);
  });

  it('answered Yes: the spoofed LT-Plus goes to the flash with the drive key, and verifies', async () => {
    const { form, dev } = await benq(undefined, () => DialogResult.Yes);
    useWorkingFolder(form);
    giveLtPlus(form);
    await form.benqUnlockButton_Click();
    expect(log(form)).toContain('Target is LT - ID strings not copied to Target\r\n');
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    const flash = dev.drive.phat!.flash.data;
    expect(same(flash.subarray(BENQ_KEY_OFFSET, BENQ_KEY_OFFSET + 16), SIM_BENQ_KEY)).toBe(true);
    expect(flash[0xd200]).toBe(0x7e);
  });
});

describe('Dump Drive (FirmwareTool 32)', () => {
  it("saves the Source's key, INQUIRY and IDENTIFY", async () => {
    const { form } = await benq();
    await form.LoadFirmwareBuffer('BENQ-OFW.bin', 0, buildBenqImage());
    const saved = usePicker();
    await form.DumpDrive_Click();
    expect(same(saved.get('Key.bin')!, SIM_BENQ_KEY)).toBe(true);
    expect(saved.get('Inquiry.bin')?.length).toBe(96);
    expect(saved.get('Identify.bin')?.length).toBe(0xb4);
    expect(same(saved.get('Inquiry.bin')!, form.slotPointers[0]!.inquiry.subarray(0, 96))).toBe(true);
    expect(log(form)).toContain(
      'Key data saved to Key.bin\r\n\r\nInquiry data saved to Inquiry.bin\r\n\r\nIdentify data saved to Identify.bin\r\n\r\n',
    );
  });
});

describe('ParseFirmwareImage, the BenQ images', () => {
  /** A synthetic BenQ image with its INQUIRY (and only it) moved to `at`. */
  function withInquiryAt(at: number, image = buildBenqImage()): Uint8Array {
    const inquiry = image.slice(BENQ_INQUIRY_OFFSET, BENQ_INQUIRY_OFFSET + 96);
    image.fill(0x11, BENQ_INQUIRY_OFFSET, BENQ_INQUIRY_OFFSET + 96);
    image.set(inquiry, at);
    return image;
  }

  async function parse(image: Uint8Array): Promise<{ form: Form1; result: number }> {
    const { form } = await benq();
    const result = await form.LoadFirmwareBuffer('x.bin', 0, image);
    return { form, result };
  }

  const version = (form: Form1): string => cString(form.slotPointers[0]!.firmwareVersion);
  const osig = (form: Form1): string => cString(form.slotPointers[0]!.osig);

  it('the 62430C and the 64930C by where the INQUIRY is, with their osigs', async () => {
    for (const [at, subtype, sig, rev] of [
      [0x253a, 1, 'SATA    DVD-ROM         6243', '62430C'],
      [0x2d57, 1, 'SATA    DVD-ROM         6243', '62430C'],
      [0x26a0, 1, 'SATA    DVD-ROM         6243', '62430C'],
      [0x26a5, 2, 'PBDS    VAD6038-64930C      ', '64930C'],
      [0x2d5c, 2, 'PBDS    VAD6038-64930C      ', '64930C'],
    ] as const) {
      const { form, result } = await parse(withInquiryAt(at));
      expect(result).toBe(1);
      expect([form.slotPointers[0]!.type, form.slotPointers[0]!.subtype]).toEqual([3, subtype]);
      expect(osig(form)).toBe(sig);
      expect(form.sourceRevLabel.Text).toBe(rev);
      expect(version(form)).toBe('Stock');
      expect(same(form.slotPointers[0]!.key, SIM_BENQ_KEY)).toBe(true);
    }
  });

  it('the 0442: its osig, the IDENTIFY swapped back, the serial at 0xFF00', async () => {
    const { form } = await parse(buildBenqImage());
    const sl = form.slotPointers[0]!;
    expect(osig(form)).toBe('PBDS    VAD6038         0442');
    expect(String.fromCharCode(...sl.identify.subarray(54, 66))).toBe('PBDS VAD6038');
    expect(String.fromCharCode(...sl.identify.subarray(20, 37))).toBe('SYNTHETICBENQ0000');
    expect(sl.serialOffset).toBe(0xff00);
    expect(String.fromCharCode(...sl.serial.subarray(0, 17))).toBe('SYNTHETICBENQ0000');
    expect(form.sourceKeyOffsetLabel.Text).toBe('A030');
  });

  it('the 62430C and 64930C versions: an iXtreme text at 0x5FE0, or the LT markers', async () => {
    const text = (image: Uint8Array, at: number, value: string): Uint8Array => {
      for (let i = 0; i < value.length; i++) image[at + i] = value.charCodeAt(i);
      return image;
    };
    let { form } = await parse(text(withInquiryAt(0x26a5), 0x5fe0, 'iXtreme v1.6'));
    expect(version(form).startsWith('iXtreme v1.6')).toBe(true);
    const lt = (marker: Uint8Array, extra?: (image: Uint8Array) => void): Uint8Array => {
      const image = withInquiryAt(0x26a5);
      image.set(vadLt, 0xfab0);
      image.set(marker, 0x16580);
      extra?.(image);
      return image;
    };
    ({ form } = await parse(lt(vadIxLt)));
    expect(version(form)).toBe('iXtreme LT');
    ({ form } = await parse(lt(vadIxLt, (image) => (image[0x1d006] = 0x43))));
    expect(version(form)).toBe('iXtreme LT 1.2');
    ({ form } = await parse(lt(vadIxLt, (image) => (image[0xf678] = 0x54))));
    expect(version(form)).toBe('iXtreme LT 1.1');
    ({ form } = await parse(lt(vadLtPlus)));
    expect(version(form)).toBe('LT-Plus');
    ({ form } = await parse(lt(vadLtPlus11)));
    expect(version(form)).toBe('LT-Plus 1.1');
  });

  it('the 0442 versions: LT-Plus 3.0, 2.0, 1.91 and 1.9', async () => {
    let { form } = await parse(buildBenqImage({ ltPlus30: true }));
    expect(version(form)).toBe('LT-Plus 3.0');
    for (const [marker, at, name] of [
      [vad0442Lt20, 0x15000, 'LT-Plus 2.0'],
      [vad0442Lt191, 0xd160, 'LT-Plus 1.91'],
      [vad0442Lt19, 0xd000, 'LT-Plus 1.9'],
    ] as const) {
      const image = buildBenqImage();
      image.set(marker, at);
      ({ form } = await parse(image));
      expect(version(form)).toBe(name);
    }
  });

  it('the key is in the first key block whose last row is blank, 0xD000 skipped', async () => {
    const image = buildBenqImage();
    image.fill(0x22, 0xa000, 0xb000); // block 0xA000 no longer qualifies
    image.fill(0xff, 0xd000, 0xe000); // 0xD000 would, but is skipped
    image.fill(0x33, 0xe000, 0xe050);
    image.fill(0xff, 0xe050, 0xf000); // rows to 0xE04F, so the key is the row at 0xE040
    const { form } = await parse(image);
    expect(form.slotPointers[0]!.keyOffset).toBe(0xe040);
    expect(form.slotPointers[0]!.key.every((b) => b === 0x33)).toBe(true);
  });

  it('no key block: "Drive Key not found", and the parse fails', async () => {
    const image = buildBenqImage();
    image.fill(0x22, 0xa000, 0xb000);
    const { form, boxes } = await benq();
    expect(await form.LoadFirmwareBuffer('x.bin', 0, image)).toBe(0);
    expect(boxes).toEqual([{ text: 'Drive Key not found', caption: 'Parse Firmware' }]);
    expect(log(form)).toContain('Parse Failed !\r\n\r\n');
  });
});
