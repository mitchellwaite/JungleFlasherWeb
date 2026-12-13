// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep, and a real clock (the simulator's chip times use it).
vi.mock('../../src/time', () => ({
  sleep: () => Promise.resolve(),
  timeGetTime: () => performance.now(),
  Beep: () => Promise.resolve(),
}));

import { spiWait } from '../../src/app/phat';
import { DialogResult, MessageBoxDefaultButton } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import { resetKeyboard, simulateKey, VK_ESCAPE } from '../../src/forms/keyboard';
import { SIM_SLIM_KEY, type SimX360Device } from '../../src/usb/sim';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

afterEach(() => {
  vi.restoreAllMocks();
  resetKeyboard();
  spiWait.ms = 30000;
});

type Model = 'slim' | 'slim2';

interface Setup {
  form: Form1;
  dev: SimX360Device;
  boxes: { text: string; caption: string }[];
}

/** A started form on a simulated slim (or slim2) profile, with the model's radio button checked. */
async function drive(profile: string, model: Model, answer?: (text: string) => DialogResult): Promise<Setup> {
  const { form, mock, boxes } = await startForm(`mock=${profile}`, undefined, answer ? { answer } : {});
  if (model === 'slim') form.slimCommandsRadioButton.Checked = true;
  else form.slim2CommandsRadioButton.Checked = true;
  return { form, dev: mock.adapters[0]!, boxes };
}

/** A drive already in vendor mode, with the model's own intro sent. */
async function ready(model: Model, options = ''): Promise<Setup> {
  const s = await drive(`liteon-${model}-unlocked${options}`, model);
  const intro = model === 'slim' ? s.form.SendSlimVendorIntro() : s.form.SendSlim2VendorIntro();
  expect(await intro).toBe(0x72);
  s.form.flashVendorIdLabel.Text = '0xBF';
  return s;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function pattern(seed: number): Uint8Array {
  const image = new Uint8Array(0x40000);
  for (let i = 0; i < image.length; i++) image[i] = (i * 31 + (i >> 8) + seed) & 0xff;
  return image;
}

const log = (form: Form1): string => form.logTextBox.Text;

const MODELS: Model[] = ['slim', 'slim2'];

describe.each(MODELS)('the %s vendor intro and outro', (model) => {
  const intro = (f: Form1) => (model === 'slim' ? f.SendSlimVendorIntro() : f.SendSlim2VendorIntro());
  const outro = (f: Form1) => (model === 'slim' ? f.SendSlimVendorOutro() : f.SendSlim2VendorOutro());

  it('is refused by a locked drive and taken once it is unlocked', async () => {
    const { form, dev } = await drive(`liteon-${model}`, model);
    expect(await intro(form)).not.toBe(0x72);
    expect(dev.drive.phat!.inVendor).toBe(false);
    dev.drive.phat!.unlock();
    expect(await intro(form)).toBe(0x72);
    expect(await form.GetPortStatus()).toBe(0x72);
    expect(dev.drive.phat!.intros.length).toBe(1);
  });

  it('is taken by a drive that starts unlocked, and by one with blank flash', async () => {
    const a = await drive(`liteon-${model}-unlocked`, model);
    expect(await intro(a.form)).toBe(0x72);
    const b = await drive(`liteon-${model}-blank`, model);
    expect(b.dev.drive.phat!.flash.data.every((x) => x === 0xff)).toBe(true);
    expect(await intro(b.form)).toBe(0x72);
  });

  it('leaves vendor mode with the outro', async () => {
    const { form, dev } = await ready(model);
    expect(dev.drive.phat!.inVendor).toBe(true);
    await outro(form);
    expect(dev.drive.phat!.inVendor).toBe(false);
    expect(await form.GetPortStatus()).not.toBe(0x72);
  });

  it('is lost with the power when a password unlocked it: the next intro is refused again', async () => {
    const { form, dev } = await drive(`liteon-${model}`, model);
    dev.drive.phat!.unlock();
    expect(await intro(form)).toBe(0x72);
    dev.drive.phat!.powerCycle();
    expect(await intro(form)).not.toBe(0x72);
  });

  it('is taken again after a power cycle by a drive that starts unlocked', async () => {
    const { form, dev } = await ready(model);
    dev.drive.phat!.powerCycle();
    expect(await intro(form)).toBe(0x72);
  });
});

describe('the Slim2 takes the Slim intro too', () => {
  it('(SendIntroDeviceIdSlim2 sends it first)', async () => {
    const { form } = await drive('liteon-slim2-unlocked', 'slim2');
    expect(await form.SendSlimVendorIntro()).toBe(0x72);
  });

  it('but a Slim does not take the Slim2 intro', async () => {
    const { form } = await drive('liteon-slim-unlocked', 'slim');
    expect(await form.SendSlim2VendorIntro()).not.toBe(0x72);
  });
});

describe.each(MODELS)('the %s flash chip', (model) => {
  const readId = (f: Form1) => (model === 'slim' ? f.ReadSlimSpiFlashId() : f.ReadSlim2SpiFlashId());
  const readChip = (f: Form1) => (model === 'slim' ? f.ReadSlimSpiFlashChip() : f.ReadSlim2SpiFlashChip());

  it('identifies', async () => {
    const { form } = await ready(model);
    expect(await readId(form)).toBe(0xbf43);
  });

  it("reads vendor bytes at register level, with the model's own commands only", async () => {
    const { form, dev } = await ready(model);
    const write = model === 'slim' ? form.WriteSlimVendorByte : form.WriteSlim2VendorByte;
    const read = model === 'slim' ? form.ReadSlimVendorByte : form.ReadSlim2VendorByte;
    const otherWrite = model === 'slim' ? form.WriteSlim2VendorByte : form.WriteSlimVendorByte;
    expect(await write.call(form, 0, 0xa0, 0x72, 0x8810, 0x5a)).toBe(0);
    const one = { value: 0 };
    // 1 is success for the Slim's reads (the phat's is the other way round).
    expect(await read.call(form, 0, 0xa0, 0x72, 0x8810, one)).toBe(1);
    expect(one.value).toBe(0x5a);
    // The other model's write command, and the phat's, mean nothing to this drive.
    await otherWrite.call(form, 0, 0xa0, 0x72, 0x8811, 0x33);
    await form.WritePhatVendorByte(0, 0xa0, 0x72, 0x8812, 0x44);
    expect(dev.drive.phat!.buffer[0x11]).toBe(0);
    expect(dev.drive.phat!.buffer[0x12]).toBe(0);
  });

  it('reads the whole chip over USB, as the log shows', async () => {
    const { form, dev } = await ready(model);
    expect(await readChip(form)).toBe(0);
    expect(same(form.slotData[2]!.image, dev.drive.phat!.flash.data)).toBe(true);
    expect(log(form)).toContain('\r\nReading Bank 0: ................');
    expect(log(form)).toContain('\r\nReading Bank 3: ');
    expect(form.ck3cpLine1).toBe('Done! ');
  });

  it('reads a page through the Alt packet like the first', async () => {
    const { form, dev } = await ready(model);
    const data = Uint8Array.of(3, 0, 0, 0);
    data[2] = 7;
    const buf = new Uint8Array(256);
    const writeBytes = model === 'slim' ? form.UsbWriteSlimVendorBytes : form.UsbWriteSlim2VendorBytes;
    const exec = model === 'slim' ? form.UsbExecSlimSpiCommand : form.UsbExecSlim2SpiCommand;
    const page = model === 'slim' ? form.UsbReadSlimSpiPage : form.UsbReadSlim2SpiPage;
    const alt = model === 'slim' ? form.UsbReadSlimSpiPageAlt : form.UsbReadSlim2SpiPageAlt;
    expect(await writeBytes.call(form, 0x72, 0, 4, data)).toBe(1);
    expect(await exec.call(form, 0x72, 4, 0, 0, 1)).toBe(1);
    expect(await page.call(form, 0x72, buf)).toBe(1);
    expect(same(buf, dev.drive.phat!.flash.data.subarray(0x700, 0x800))).toBe(true);
    const buf2 = new Uint8Array(256);
    expect(await alt.call(form, 0x72, buf2)).toBe(1);
    expect(same(buf2, buf)).toBe(true);
  });

  it('answers the vendor-byte packets of its own family only', async () => {
    const { form } = await ready(model);
    const own = model === 'slim' ? form.UsbReadSlimVendorBytes : form.UsbReadSlim2VendorBytes;
    const ownWrite = model === 'slim' ? form.UsbWriteSlimVendorBytes : form.UsbWriteSlim2VendorBytes;
    const otherRead = model === 'slim' ? form.UsbReadSlim2VendorBytes : form.UsbReadSlimVendorBytes;
    expect(await ownWrite.call(form, 0x72, 0x8800, 4, Uint8Array.of(1, 2, 3, 4))).toBe(1);
    const out = new Uint8Array(4);
    expect(await own.call(form, 0x72, 0x8800, 4, out)).toBe(1);
    expect(Array.from(out)).toEqual([1, 2, 3, 4]);
    // The other family's packet is answered (the adapter reports the drive's status) but the drive does nothing.
    expect(await otherRead.call(form, 0x72, 0x8800, 4, out)).toBe(1);
    expect(Array.from(out)).toEqual([0, 0, 0, 0]);
  });

  it('a wrong ready status fails the packets after 8 tries', async () => {
    const { form, dev } = await ready(model);
    const read = model === 'slim' ? form.UsbReadSlimVendorBytes : form.UsbReadSlim2VendorBytes;
    dev.clearLog();
    expect(await read.call(form, 0x73, 0, 4, new Uint8Array(4))).toBe(0);
    expect(dev.log.filter((e) => e.direction === 'out').length).toBe(8);
  });
});

describe.each(MODELS)('the %s erase and write', (model) => {
  const erase = (f: Form1) => (model === 'slim' ? f.EraseSlimSpiFlashChip() : f.EraseSlim2SpiFlashChip());
  const write = (f: Form1) => (model === 'slim' ? f.WriteSlimSpiFlashChip() : f.WriteSlim2SpiFlashChip());
  const read = (f: Form1) => (model === 'slim' ? f.ReadSlimSpiFlashChip() : f.ReadSlim2SpiFlashChip());

  it('erases the chip, writes an image and reads it back', async () => {
    const { form, dev } = await ready(model);
    const flash = dev.drive.phat!.flash;
    expect(await erase(form)).toBe(1);
    expect(flash.data.every((b) => b === 0xff)).toBe(true);
    expect(log(form)).toContain('\r\nSending Chip Erase to Port ' + form.keyPortAddressLabel.Text + '\r\n');
    expect(log(form)).toContain('Erasing:');
    expect(form.ck3cpLine1).toBe('Erasing Chip: ');
    const image = pattern(model === 'slim' ? 3 : 9);
    form.slotData[1]!.image.set(image);
    expect(await write(form)).toBe(0);
    expect(same(flash.data, image)).toBe(true);
    expect(log(form)).toContain('Writing Bank 3: ');
    expect(await read(form)).toBe(0);
    expect(same(form.slotData[2]!.image, image)).toBe(true);
  });

  it('always sends C7, whatever the maker label says (bug 3)', async () => {
    const { form, dev } = await ready(model);
    form.flashVendorIdLabel.Text = '0xBF';
    expect(await erase(form)).toBe(1);
    const instructions = dev.drive.phat!.flash.instructions;
    expect(instructions).toContain(0xc7);
    expect(instructions).not.toContain(0x60);
    expect(instructions).not.toContain(0x62);
  });

  it('an erase that outlasts 0x200 polls still finishes within the wait', async () => {
    const { form, dev } = await ready(model);
    dev.drive.phat!.flash.eraseMs = 1200;
    const polls = () => dev.log.filter((e) => e.direction === 'out' && e.data[0] === 0x27).length;
    const before = polls();
    expect(await erase(form)).toBe(1);
    expect(polls() - before).toBeGreaterThan(0x200 * 3);
    expect(dev.drive.phat!.flash.data.every((b) => b === 0xff)).toBe(true);
    expect(log(form)).not.toContain('Erase did not complete!');
  });

  it('an erase that never finishes logs "Erase did not complete!" after the wait', async () => {
    const { form, dev } = await ready(model);
    spiWait.ms = 100;
    dev.drive.phat!.flash.eraseNeverFinishes = true;
    const start = performance.now();
    expect(await erase(form)).toBe(0);
    expect(performance.now() - start).toBeGreaterThanOrEqual(100);
    expect(log(form)).toContain('\r\nErase did not complete!\r\n');
  });

  it('a page that never finishes logs "Write failed at bank N, page N" and stops', async () => {
    const { form, dev } = await ready(model);
    await erase(form);
    dev.drive.phat!.flash.stuckPages.add(256 + 5);
    form.slotData[1]!.image.fill(0x5a);
    expect(await write(form)).toBe(1);
    expect(log(form)).toContain('\r\nWrite failed at bank 1, page 5\r\n');
    expect(log(form)).not.toContain('Writing Bank 2');
  });

  it('Escape aborts a read, a write and a wait', async () => {
    const { form } = await ready(model);
    simulateKey(VK_ESCAPE, true);
    expect(await read(form)).toBe(1);
    expect(log(form)).toContain('\r\nAborted by User!\r\n');
    simulateKey(VK_ESCAPE, true);
    expect(await write(form)).toBe(1);
    simulateKey(VK_ESCAPE, true);
    const wait = model === 'slim' ? form.WaitSlimSpiStatus : form.WaitSlim2SpiStatus;
    expect(await wait.call(form, 0, 0xa0, 0x72, 7)).toBe(1);
    simulateKey(VK_ESCAPE, false);
    const put = model === 'slim' ? form.WriteSlimVendorByte : form.WriteSlim2VendorByte;
    expect(await put.call(form, 0, 0xa0, 0x72, 0x8800, 1)).toBe(0);
  });
});

describe('the SPI lock', () => {
  it('shows the status on the button (Slim and Slim2)', async () => {
    for (const model of MODELS) {
      const { form } = await ready(model);
      if (model === 'slim') await form.UpdateSlimSpiLockButton();
      else await form.UpdateSlim2SpiLockButton();
      expect(form.spiLockButton.Text).toBe('0x00');
      expect(form.spiLockButton.Enabled).toBe(true);
      expect(log(form)).toContain('Spi Status: 0x00\r\n');
    }
  });

  it('locks and unlocks the status register (Slim)', async () => {
    const { form } = await ready('slim');
    expect(await form.LockSlimSpiStatus()).toBe(1);
    expect(await form.ReadSlimSpiStatus()).toBe(0x8c);
    expect(await form.LockSlimSpiStatus()).toBe(0);
    expect(log(form)).toContain('Spi Status: 0x8C.. Already locked !');
    await form.UpdateSlimSpiLockButton();
    expect(form.spiLockButton.Text).toBe('0x8C');
    expect(await form.UnlockSlimSpiStatus()).toBe(1);
    expect(form.flashTypeLabel.Text).toBe('Spi Status register 0x00');
    expect(await form.ReadSlimSpiStatus()).toBe(0);
    expect(form.spiLockButton.Text).toBe('0x00');
  });

  it('the Slim2 reads its status with its own commands', async () => {
    const { form } = await ready('slim2');
    expect(await form.ReadSlim2SpiStatus()).toBe(0);
  });

  it('ClearSlimSpiStatus clears a locked status', async () => {
    const { form } = await ready('slim');
    await form.LockSlimSpiStatus();
    expect(await form.ReadSlimSpiStatus()).toBe(0x8c);
    expect(await form.ClearSlimSpiStatus()).toBe(1);
    expect(await form.ReadSlimSpiStatus()).toBe(0);
  });

  it('the button toggles it, after the warning (ToggleSpiLockSlim)', async () => {
    const { form, boxes } = await ready('slim');
    await form.UpdateSlimSpiLockButton();
    await form.spiLockButton_Click();
    expect(boxes[0]!.caption).toBe('SPi Lock');
    expect(
      boxes[0]!.text.startsWith('***' + ' '.repeat(33) + 'Warning' + ' '.repeat(37) + '***\r\n\r\n'),
    ).toBe(true);
    expect(boxes[0]!.text).toContain(
      '\r\n' + ' '.repeat(38) + '-OR-  \r\nCannot do a Kamikaze hack on Winbond.',
    );
    expect(log(form)).toContain(
      '\r\nSending Spi Lock request to Port ' + form.keyPortAddressLabel.Text + '\r\n',
    );
    expect(form.spiLockButton.Text).toBe('0x8C');
    expect(await form.ReadSlimSpiStatus()).toBe(0x8c);
    await form.spiLockButton_Click();
    expect(log(form)).toContain('\r\nSending Spi UnLock request to Port ');
    expect(form.spiLockButton.Text).toBe('0x00');
    expect(await form.ReadSlimSpiStatus()).toBe(0);
  });

  it('Cancel at the warning leaves it unlocked', async () => {
    const { form, boxes } = await drive('liteon-slim-unlocked', 'slim', () => DialogResult.Cancel);
    await form.SendSlimVendorIntro();
    await form.UpdateSlimSpiLockButton();
    await form.spiLockButton_Click();
    expect(boxes.map((b) => b.caption)).toEqual(['SPi Lock']);
    // Cancel is the box's default button (the user's change; the original's is OK).
    expect(vi.mocked(MessageBox.Show).mock.calls.at(-1)![4]).toBe(MessageBoxDefaultButton.Button2);
    expect(log(form)).not.toContain('Sending Spi Lock request');
    expect(form.spiLockButton.Text).toBe('0x00');
    expect(await form.ReadSlimSpiStatus()).toBe(0);
  });

  it('PromptUnlockSlimSpi offers to clear a protected status, and clears it', async () => {
    const { form, boxes } = await drive('liteon-slim-unlocked', 'slim', () => DialogResult.Yes);
    await form.SendSlimVendorIntro();
    await form.PromptUnlockSlimSpi();
    expect(boxes.length).toBe(0); // not protected: no prompt
    await form.LockSlimSpiStatus();
    await form.PromptUnlockSlimSpi();
    expect(boxes.map((b) => b.caption)).toEqual(['SPI Status 0x8C']);
    expect(boxes[0]!.text).toBe(
      'Spi Status Register is S/W protected\nIf you wish to resend clear Spi Status Register\n\nPress Escape to cancel.',
    );
    expect(await form.ReadSlimSpiStatus()).toBe(0);
  });

  it('UnlockSlimSpiStatus fails with a status in the label when the intro is not answered', async () => {
    const { form } = await drive('liteon-slim', 'slim');
    expect(await form.UnlockSlimSpiStatus()).toBe(0);
    expect(form.flashTypeLabel.Text).toBe('Status 0x8C');
  });
});

describe('the sector at 0x3E000', () => {
  it('is erased and written (Slim)', async () => {
    const { form, dev } = await ready('slim');
    const flash = dev.drive.phat!.flash;
    expect(await form.EraseSlimSpiSector3E000()).toBe(1);
    expect(flash.data.subarray(0x3e000, 0x3f000).every((b) => b === 0xff)).toBe(true);
    expect(flash.data[0x3d000]).not.toBe(0xff);
    expect(log(form)).toContain('Sending Sector Erase to Port ');
    expect(log(form)).toContain('Erasing: 0x3E000\r\n');
    expect(form.ck3cpLine1).toBe('Erasing:  0x3E000');
    const sector = pattern(5).subarray(0, 0x1000);
    expect(await form.WriteSlimSpiSector3E000(sector)).toBe(1);
    expect(same(flash.data.subarray(0x3e000, 0x3f000), sector)).toBe(true);
    expect(log(form)).toContain('Writing: 0x3E000 ');
  });

  it('a write is aborted by Escape', async () => {
    const { form } = await ready('slim');
    simulateKey(VK_ESCAPE, true);
    expect(await form.WriteSlimSpiSector3E000(new Uint8Array(0x1000))).toBe(0);
    expect(log(form)).toContain('\r\nAborted by User!\r\n');
  });
});

describe('the drive key', () => {
  it('is read from the key block (ReadSlimDriveKey)', async () => {
    const { form } = await ready('slim');
    expect(await form.ReadSlimDriveKey()).toBe(1);
    expect(same(form.slotPointers[2]!.key, SIM_SLIM_KEY)).toBe(true);
  });
});

describe.each(MODELS)('SendIntroDeviceId for the %s', (model) => {
  const send = (f: Form1) => (model === 'slim' ? f.SendIntroDeviceIdSlim() : f.SendIntroDeviceIdSlim2());

  it('finds the serial flash and identifies the chip', async () => {
    const { form } = await drive(`liteon-${model}-unlocked`, model);
    expect(await send(form)).toBe(1);
    expect(log(form)).toContain('Sending Vendor Intro to port ' + form.keyPortAddressLabel.Text + '\r\n');
    expect(log(form)).toContain('\r\nSerial flash found with Status 0x72\r\n');
    expect(log(form)).toContain(
      '\r\nSending Device ID request to port ' + form.keyPortAddressLabel.Text + '\r\n',
    );
    expect(form.flashTypeLabel.Text).toBe('Serial flash with status 0x72');
    expect(form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
    expect(form.flashVendorIdLabel.Text).toBe('0xBF');
    if (model === 'slim') expect(form.slimCommandsRadioButton.Checked).toBe(true);
  });

  it('asks to resend the intro, and resends it until the drive answers', async () => {
    const holder: { dev?: SimX360Device } = {};
    const { form, dev, boxes } = await drive(`liteon-${model}`, model, () => {
      holder.dev!.drive.phat!.unlock(); // the unlock the user does while the box is up
      return DialogResult.Yes;
    });
    holder.dev = dev;
    expect(await send(form)).toBe(1);
    expect(boxes.map((b) => b.caption)).toEqual(['MTK Vendor Intro failed']);
    expect(log(form)).toContain('Re-sending Vendor Intro: \r\n.');
    expect(form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
  });

  it('gives up when the box is answered No', async () => {
    const { form } = await drive(`liteon-${model}`, model, () => DialogResult.No);
    expect(await send(form)).toBe(0);
    expect(log(form)).toMatch(/Status 0x[0-9A-F]{2}\r\n$/);
  });

  it('Escape aborts the resending', async () => {
    const { form } = await drive(`liteon-${model}`, model, () => {
      simulateKey(VK_ESCAPE, true);
      return DialogResult.Yes;
    });
    expect(await send(form)).toBe(0);
    expect(log(form)).toContain('\r\nAborted by User!\r\n');
  });
});

describe('through the MTK tab', () => {
  it('the intro button finds a Slim and sets the SPI lock button', async () => {
    const { form } = await drive('liteon-slim-unlocked', 'slim');
    await form.mtkIntroButton_Click();
    expect(log(form)).toContain('\r\nSerial flash found with Status 0x72\r\n');
    expect(form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
    expect(form.spiLockButton.Text).toBe('0x00');
  });

  it('the intro button finds a Slim2 and sets the SPI lock button', async () => {
    const { form } = await drive('liteon-slim2-unlocked', 'slim2');
    await form.mtkIntroButton_Click();
    expect(log(form)).toContain('\r\nSerial flash found with Status 0x72\r\n');
    expect(form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
    expect(form.spiLockButton.Text).toBe('0x00');
  });

  it('the erase button erases a Slim2, after the box', async () => {
    const { form, dev, boxes } = await drive('liteon-slim2-unlocked', 'slim2');
    await form.mtkIntroButton_Click();
    form.slim2CommandsRadioButton.Checked = true;
    boxes.length = 0;
    await form.mtkEraseFlashButton_Click();
    expect(boxes.map((b) => b.caption)).toEqual(['Erase Flash']);
    expect(log(form)).toContain('SPi flash found with Status 0x72\r\n');
    expect(log(form)).toContain('Done !\r\n');
    expect(dev.drive.phat!.flash.data.every((b) => b === 0xff)).toBe(true);
  });

  it('the erase button of a Slim runs the Phat erase too (bug 8)', async () => {
    const { form, dev } = await drive('liteon-slim-unlocked', 'slim');
    await form.mtkIntroButton_Click();
    form.slimCommandsRadioButton.Checked = true;
    spiWait.ms = 50;
    await form.mtkEraseFlashButton_Click();
    expect(dev.drive.phat!.flash.data.every((b) => b === 0xff)).toBe(true);
    expect(log(form).split('Sending Chip Erase to Port ').length - 1).toBe(2);
  });

  it('the write button writes a Slim2 and does not verify it (bug 9)', async () => {
    const { form, dev, boxes } = await drive('liteon-slim2-unlocked', 'slim2');
    await form.mtkIntroButton_Click();
    form.slim2CommandsRadioButton.Checked = true;
    const image = pattern(11);
    form.slotData[1]!.image.set(image);
    form.slotPointers[1]!.type = 6;
    form.isTargetSpoofed = true;
    boxes.length = 0;
    await form.mtkWriteFlashButton_Click();
    expect(log(form)).toContain('SPi flash found with Status 0x72\r\n');
    expect(log(form)).toContain('Writing target buffer to flash\r\n');
    expect(same(dev.drive.phat!.flash.data, image)).toBe(true);
    expect(log(form)).not.toContain('Flash Verification Test !');
    expect(log(form)).not.toContain('Write verified OK !');
  });

  it('the write button refuses a locked Slim2, a missing target and a firmware of another make', async () => {
    const { form, boxes } = await drive('liteon-slim2-unlocked', 'slim2');
    await form.mtkIntroButton_Click();
    form.slim2CommandsRadioButton.Checked = true;
    boxes.length = 0;
    await form.mtkWriteFlashButton_Click();
    expect(boxes.map((b) => b.text)).toEqual(['No Firmware is loaded to Target buffer']);
    form.slotPointers[1]!.type = 3;
    form.isTargetSpoofed = true;
    boxes.length = 0;
    await form.mtkWriteFlashButton_Click();
    expect(boxes.map((b) => b.text)).toEqual(['Firmware in Target buffer is not Lite-On, write aborted']);
    form.slotPointers[1]!.type = 6;
    // A locked status register stops the write.
    await form.WriteSlim2VendorByte(0, 0xa0, 0x72, 0x8800, 6);
    await form.ExecSlim2SpiCommand(0, 0xa0, 0x72, 1, 0, 0, 0);
    await form.WriteSlim2VendorByte(0, 0xa0, 0x72, 0x8800, 1);
    await form.WriteSlim2VendorByte(0, 0xa0, 0x72, 0x8801, 0x8c);
    await form.ExecSlim2SpiCommand(0, 0xa0, 0x72, 2, 0, 0, 0);
    expect(await form.ReadSlim2SpiStatus()).toBe(0x8c);
    boxes.length = 0;
    await form.mtkWriteFlashButton_Click();
    expect(log(form)).toContain('Spi is locked, Aborting!\r\n');
  });

  it('the outro button sends the Slim2 outro', async () => {
    const { form, dev } = await drive('liteon-slim2-unlocked', 'slim2');
    await form.mtkIntroButton_Click();
    form.slim2CommandsRadioButton.Checked = true;
    expect(dev.drive.phat!.inVendor).toBe(true);
    await form.mtkOutroButton_Click();
    expect(dev.drive.phat!.inVendor).toBe(false);
  });
});

describe('DumpSlimFlashBanks', () => {
  it('is aborted by Escape', async () => {
    const { form } = await drive('liteon-slim', 'slim');
    simulateKey(VK_ESCAPE, true);
    expect(await form.DumpSlimFlashBanks(new Uint8Array(0x1000))).toBe(0);
    expect(log(form)).toContain('\r\nReading Bank 0: \r\nAborted by User!\r\n');
  });
});
