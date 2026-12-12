// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep, and a real clock (the simulator's chip times use it).
vi.mock('../../src/time', () => ({
  sleep: () => Promise.resolve(),
  timeGetTime: () => performance.now(),
}));

import { spiWait } from '../../src/app/phat';
import { simulateKey, resetKeyboard, VK_ESCAPE } from '../../src/forms/keyboard';
import { SIM_OTHER_PHAT_KEY, SIM_PHAT_KEY, type SimX360Device } from '../../src/usb/sim';
import { CheckState, DialogResult } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import { startForm, stubMessageBoxes } from './helpers';
import type { Form1 } from '../../src/app/index';

afterEach(() => {
  vi.restoreAllMocks();
  resetKeyboard();
  spiWait.ms = 30000;
});

async function phat(
  profile = 'liteon-phat-ixtreme',
  options = '',
): Promise<{ form: Form1; dev: SimX360Device }> {
  const { form, mock } = await startForm(`mock=${profile}${options}`);
  return { form, dev: mock.adapters[0]! };
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

describe('vendor mode and the flash chip', () => {
  it('the intro gives 0x72 on a drive whose firmware accepts it, and the chip identifies', async () => {
    const { form } = await phat();
    expect(await form.GetPortStatus()).toBe(0x50);
    expect(await form.SendPhatVendorIntro()).toBe(0x72);
    expect(await form.GetPortStatus()).toBe(0x72);
    expect(await form.ReadPhatSpiFlashId()).toBe(0xbf43);
  });

  it('a stock drive answers the intro with 0x52 and gives its key block', async () => {
    const { form, dev } = await phat('liteon-phat');
    expect(await form.SendPhatVendorIntro()).toBe(0x52);
    const block = new Uint8Array(256);
    expect(await form.UsbReadPhatKeyBlock(0x52, block)).toBe(1);
    expect(same(block.subarray(97, 113), SIM_PHAT_KEY)).toBe(true);
    // The SPI chip is not reachable in key mode.
    expect(await form.UsbWritePhatVendorBytes(0x72, 0, 4, Uint8Array.of(3, 0, 0, 0))).toBe(0);
    expect(dev.drive.phat!.inVendor).toBe(true);
    expect(await form.SendPhatVendorOutro()).toBe(0x50);
  });

  it('reads the whole chip over USB into the Target-less read slot, as the log shows', async () => {
    const { form, dev } = await phat();
    await form.SendPhatVendorIntro();
    expect(await form.ReadPhatSpiFlashChip()).toBe(0);
    expect(same(form.slotData[2]!.image, dev.drive.phat!.flash.data)).toBe(true);
    const log = form.logTextBox.Text;
    expect(log).toContain('\r\nReading Bank 0: ................');
    expect(log).toContain('\r\nReading Bank 3: ');
    expect(form.ck3cpLine1).toBe('Done! ');
  });

  it('reads vendor bytes and dwords at register level', async () => {
    const { form } = await phat();
    await form.SendPhatVendorIntro();
    const id = { value: 0 };
    await form.WritePhatVendorByte(0, 0xa0, 0x72, 0x8800, 0x90);
    for (const a of [0x8801, 0x8802, 0x8803]) await form.WritePhatVendorByte(0, 0xa0, 0x72, a, 0);
    expect(await form.ExecPhatSpiCommand(0, 0xa0, 0x72, 4, 0, 2, 0)).toBe(0);
    expect(await form.ReadPhatVendorByte(0, 0xa0, 0x72, 0x8804, id)).toBe(0);
    expect(id.value).toBe(0xbf);
    expect(await form.PeekPhatVendorByte(0, 0xa0, 0x72, 0x8805)).toBe(0x43);
    const dword = new Uint8Array(4);
    expect(await form.ReadPhatVendorDword(0, 0xa0, 0x72, 0x8804, dword)).toBe(0);
    // (UsbReadReg16 sign-extends the low byte, as the original does, so only the first byte is exact.)
    expect(dword[0]).toBe(0xbf);
    // Out of vendor mode the read times out, but the original's off-by-one (bug 4) reports success with a stale byte.
    await form.SendPhatVendorOutro();
    expect(await form.ReadPhatVendorByte(0, 0xa0, 0x72, 0x8804, id)).toBe(0);
  });

  it('locks and unlocks the status register', async () => {
    const { form } = await phat();
    await form.SendPhatVendorIntro();
    await form.UpdatePhatSpiLockButton();
    expect(form.spiLockButton.Text).toBe('0x00');
    expect(await form.LockPhatSpiStatus()).toBe(1);
    expect(await form.ReadPhatSpiStatus()).toBe(0x8c);
    expect(await form.LockPhatSpiStatus()).toBe(0);
    await form.UpdatePhatSpiLockButton();
    expect(form.spiLockButton.Text).toBe('0x8C');
    expect(form.logTextBox.Text).toContain('Spi Status: 0x8C.. Already locked !');
    expect(await form.UnlockPhatSpiStatus()).toBe(1);
    expect(form.flashTypeLabel.Text).toBe('Spi Status register 0x00');
    expect(await form.ReadPhatSpiStatus()).toBe(0);
    await form.UnprotectPhatSstFlash();
    expect(await form.SendPhatSpiWriteEnable()).toBe(0);
    expect(await form.ReadPhatSpiStatus()).toBe(2);
  });
});

describe('erase and write', () => {
  async function ready(options = '', profile = 'liteon-phat-ixtreme') {
    const started = await phat(profile, options);
    await started.form.SendPhatVendorIntro();
    started.form.flashVendorIdLabel.Text = '0xBF';
    return started;
  }

  it('erases the chip, writes an image and reads it back', async () => {
    const { form, dev } = await ready();
    const flash = dev.drive.phat!.flash;
    expect(await form.ErasePhatSpiFlashChip()).toBe(1);
    expect(flash.data.every((b) => b === 0xff)).toBe(true);
    expect(form.logTextBox.Text).toContain('Sending Chip Erase to Port ');
    expect(form.logTextBox.Text).toContain('Erasing:');
    const image = new Uint8Array(0x40000);
    for (let i = 0; i < image.length; i++) image[i] = (i * 31 + (i >> 8)) & 0xff;
    form.slotData[1]!.image.set(image);
    expect(await form.WritePhatSpiFlashChip()).toBe(0);
    expect(same(flash.data, image)).toBe(true);
    expect(form.logTextBox.Text).toContain('Writing Bank 3: ');
    expect(await form.ReadPhatSpiFlashChip()).toBe(0);
    expect(same(form.slotData[2]!.image, image)).toBe(true);
  });

  it('an erase that outlasts 0x200 polls still finishes within the wait', async () => {
    const { form, dev } = await ready();
    dev.drive.phat!.flash.eraseMs = 1200;
    const polls = () => dev.log.filter((e) => e.direction === 'out' && e.data[0] === 0x27).length;
    const before = polls();
    expect(await form.ErasePhatSpiFlashChip()).toBe(1);
    // Each poll reads the status register at least three times (the vendor byte, the exec and the read).
    expect(polls() - before).toBeGreaterThan(0x200 * 3);
    expect(dev.drive.phat!.flash.data.every((b) => b === 0xff)).toBe(true);
    expect(form.logTextBox.Text).not.toContain('Erase did not complete!');
  });

  it('an erase that never finishes logs "Erase did not complete!" after the wait', async () => {
    const { form, dev } = await ready();
    spiWait.ms = 100;
    dev.drive.phat!.flash.eraseNeverFinishes = true;
    const start = performance.now();
    expect(await form.ErasePhatSpiFlashChip()).toBe(0);
    expect(performance.now() - start).toBeGreaterThanOrEqual(100);
    expect(form.logTextBox.Text).toContain('\r\nErase did not complete!\r\n');
  });

  it('a page that never finishes logs "Write failed at bank N, page N" and stops', async () => {
    const { form, dev } = await ready();
    await form.ErasePhatSpiFlashChip();
    dev.drive.phat!.flash.stuckPages.add(256 + 5);
    form.slotData[1]!.image.fill(0x5a);
    expect(await form.WritePhatSpiFlashChip()).toBe(1);
    expect(form.logTextBox.Text).toContain('\r\nWrite failed at bank 1, page 5\r\n');
    expect(form.logTextBox.Text).not.toContain('Writing Bank 2');
  });

  it('a write to a locked chip changes nothing (the chip ignores the program)', async () => {
    const { form, dev } = await ready();
    expect(await form.LockPhatSpiStatus()).toBe(1);
    const before = dev.drive.phat!.flash.data.slice();
    form.slotData[1]!.image.fill(0x00);
    expect(await form.WritePhatSpiFlashChip()).toBe(0);
    expect(same(dev.drive.phat!.flash.data, before)).toBe(true);
  });

  it('Escape aborts a read, a write and a wait', async () => {
    const { form } = await ready();
    simulateKey(VK_ESCAPE, true);
    expect(await form.ReadPhatSpiFlashChip()).toBe(1);
    expect(form.logTextBox.Text).toContain('\r\nAborted by User!\r\n');
    simulateKey(VK_ESCAPE, true);
    expect(await form.WritePhatSpiFlashChip()).toBe(1);
    simulateKey(VK_ESCAPE, true);
    expect(await form.WaitPhatSpiStatus(0, 0xa0, 0x72, 7)).toBe(1);
    simulateKey(VK_ESCAPE, false);
    expect(await form.WritePhatVendorByte(0, 0xa0, 0x72, 0x8800, 1)).toBe(0);
  });
});

describe('the packets', () => {
  it('give up after 8 tries on a short reply', async () => {
    const { form, dev } = await phat();
    await form.SendPhatVendorIntro();
    dev.inject({ kind: 'short-reply', count: 8 });
    expect(await form.UsbExecPhatSpiCommand(0x72, 1, 0, 0, 0)).toBe(0);
    expect(dev.log.filter((e) => e.direction === 'out' && e.data[0] === 0x52)).toHaveLength(8);
    dev.inject({ kind: 'short-reply', count: 3 });
    expect(await form.UsbExecPhatSpiCommand(0x72, 1, 0, 0, 0)).toBe(1);
  });

  it('give up when the packet gets no reply (after the timeouts)', async () => {
    vi.useFakeTimers();
    try {
      const { form, dev } = await phat();
      await form.SendPhatVendorIntro();
      dev.inject({ kind: 'no-reply', count: 8 });
      const result = form.UsbWritePhatVendorBytes(0x72, 0, 4, Uint8Array.of(6, 0, 0, 0));
      await vi.advanceTimersByTimeAsync(120000);
      expect(await result).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a wrong ready status fails the packet and the page read', async () => {
    const { form } = await phat();
    await form.SendPhatVendorIntro();
    const out = new Uint8Array(256);
    expect(await form.UsbReadPhatSpiPage(0x52, out)).toBe(0);
    expect(await form.UsbWritePhatVendorBytes(0x73, 0, 4, Uint8Array.of(6, 0, 0, 0))).toBe(0);
    expect(await form.UsbWritePhatSpiPage(0x52, new Uint8Array(260))).toBe(0);
  });

  it('the alternative page packets read and write like the first', async () => {
    const { form, dev } = await phat();
    await form.SendPhatVendorIntro();
    const flash = dev.drive.phat!.flash;
    expect(await form.UsbWritePhatVendorBytes(0x72, 0, 4, Uint8Array.of(3, 0, 2, 0))).toBe(1);
    expect(await form.UsbExecPhatSpiCommand(0x72, 4, 0, 0, 1)).toBe(1);
    const page = new Uint8Array(256);
    expect(await form.UsbReadPhatSpiPageAlt(0x72, page)).toBe(1);
    expect(same(page, flash.data.subarray(0x200, 0x300))).toBe(true);
    await form.ErasePhatSpiFlashChip();
    const block = new Uint8Array(260);
    block.set([2, 0, 7, 0]);
    block.fill(0x3c, 4);
    expect(await form.UsbWritePhatSpiPageAlt(0x72, block)).toBe(1);
    expect(flash.data.subarray(0x700, 0x800).every((b) => b === 0x3c)).toBe(true);
  });
});

describe('the Lite-On Erase and the key', () => {
  it('the erase blanks the flash; after a power cycle the drive answers the intro with 0x72', async () => {
    const { form, dev } = await phat('liteon-phat');
    expect(await form.SendLiteonEraseAndGetStatus()).toBe(0x00);
    expect(dev.drive.phat!.flash.data.every((b) => b === 0xff)).toBe(true);
    // Hung until the power is cycled.
    expect(await form.SendCustomVendorIntro(0x2e, 0x80)).toBe(0x00);
    dev.drive.powerCycle();
    expect(await form.SendCustomVendorIntro(0x2e, 0x80)).toBe(0x72);
    expect(await form.ReadPhatSpiFlashId()).toBe(0xbf43);
    expect(await form.SendPhatVendorOutro()).toBe(0x00); // no firmware to boot
  });

  it('the first status after a boot-ROM intro can be 0xF2', async () => {
    const { form, dev } = await phat('liteon-phat-blank');
    dev.drive.phat!.firstIntroStatus = 0xf2;
    expect(await form.SendPhatVendorIntro()).toBe(0xf2);
    expect(await form.GetPortStatus()).toBe(0x72);
  });

  it('a stock drive does not accept the intro as SPI mode, but a blank one does', async () => {
    const stock = await phat('liteon-phat');
    expect(await stock.form.SendPhatVendorIntro()).toBe(0x52);
    const blank = await phat('liteon-phat-blank');
    expect(await blank.form.SendPhatVendorIntro()).toBe(0x72);
  });

  it('answers VerifyPhatDriveKey only to the key in its flash', async () => {
    const { form } = await phat('liteon-phat');
    expect(await form.VerifyPhatDriveKey(SIM_PHAT_KEY.slice())).toBe(1);
    expect(await form.VerifyPhatDriveKey(SIM_OTHER_PHAT_KEY.slice())).toBe(0);
  });

  it('after a flash with an image carrying the same key it still verifies; with another it does not', async () => {
    const { buildPhatImage } = await import('../../src/usb/sim');
    for (const [key, verifies] of [
      [SIM_PHAT_KEY, 1],
      [SIM_OTHER_PHAT_KEY, 0],
    ] as const) {
      const { form, dev } = await phat('liteon-phat-ixtreme');
      await form.SendPhatVendorIntro();
      await form.ErasePhatSpiFlashChip();
      form.slotData[1]!.image.set(buildPhatImage({ key, seed: 7 }));
      expect(await form.WritePhatSpiFlashChip()).toBe(0);
      await form.SendPhatVendorOutro();
      dev.drive.powerCycle();
      expect(await form.VerifyPhatDriveKey(SIM_PHAT_KEY.slice())).toBe(verifies);
    }
  });

  it('answers the secret reads ReadAndSaveSerialBlock makes', async () => {
    const { mock } = await startForm('mock=liteon-phat');
    const block = mock.adapters[0]!.drive.phat!.secretBlock();
    expect(new TextDecoder().decode(block.subarray(2, 22))).toBe('D600CGSYNTHETIC00   ');
  });
});

describe('the synthetic image and the flows that read the drive', () => {
  it('ParseFirmwareImage takes the drive image for a Lite-On phat with the drive key', async () => {
    const { form, dev } = await phat('liteon-phat');
    form.slotData[0]!.image.set(dev.drive.phat!.flash.data);
    expect(await form.ParseFirmwareImage(0)).toBe(1);
    expect(form.slotPointers[0]!.type).toBe(4);
    expect(form.slotPointers[0]!.subtype).toBe(1);
    expect(same(form.slotPointers[0]!.key, SIM_PHAT_KEY)).toBe(true);
  });

  it('ReadPhatKeyFromDrive recovers the drive key from key mode', async () => {
    const { form, dev } = await phat('liteon-phat');
    // The box asks the user to power the drive off and on: the test does.
    vi.spyOn(MessageBox, 'Show').mockImplementation(() => {
      dev.drive.powerCycle();
      return Promise.resolve(DialogResult.OK);
    });
    expect(await form.ReadPhatKeyFromDrive()).toBe(1);
    expect(same(form.slotPointers[2]!.key, SIM_PHAT_KEY)).toBe(true);
    expect(form.driveKeyStatusLabel.Text).toBe('Good');
  });

  it('ReadAndSaveSerialBlock gets the serial block from the secret reads', async () => {
    const { form } = await phat('liteon-phat');
    stubBoxes();
    form.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    expect(await form.ReadAndSaveSerialBlock()).toBe(1);
    expect(new TextDecoder().decode(form.slotPointers[2]!.serial.subarray(44, 64))).toBe(
      'D600CGSYNTHETIC00   ',
    );
  });
});

function stubBoxes(): void {
  stubMessageBoxes();
}
