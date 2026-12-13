// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep (recorded), and a clock a test can push forward (the intro loops give up after 10 s to 200 s).
const time = vi.hoisted(() => ({ slept: [] as number[], offset: 0 }));
vi.mock('../../src/time', () => ({
  sleep: (ms: number) => {
    time.slept.push(ms);
    return Promise.resolve();
  },
  timeGetTime: () => performance.now() + time.offset,
}));

import { DialogResult, KeyEventArgs, Keys, MessageBoxDefaultButton } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import { resetKeyboard, simulateKey, VK_CONTROL, VK_ESCAPE } from '../../src/forms/keyboard';
import { spiWait } from '../../src/app/phat';
import { fwSig7485_fb } from '../../src/generated/data/form1_data';
import { buildPhatImage, SIM_PHAT_KEY } from '../../src/usb/sim';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

beforeEach(() => {
  time.slept.length = 0;
  time.offset = 0;
  resetKeyboard();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetKeyboard();
});

/** A started form on the simulated phat, with the answers to its message boxes. */
async function start(answer?: (text: string) => DialogResult) {
  const s = await startForm('mock=liteon-phat', undefined, answer ? { answer } : {});
  return s;
}

/** The vendor primitives of phat.ts (the simulated phat's vendor mode is not needed to test the flows above them). */
function stub(form: Form1, methods: Partial<Record<keyof Form1, unknown>>): void {
  Object.assign(form, methods);
}

const log = (form: Form1): string => form.logTextBox.Text;

/** A working folder in memory: getFileHandle and createWritable as saveFile needs them. */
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
}

function useWorkingFolder(form: Form1): FakeDirectory {
  const dir = new FakeDirectory();
  form.hasBackupFolder = true;
  form.workingFolder = dir as unknown as FileSystemDirectoryHandle;
  form.workingFolderPath = 'C:\\Jobs\\Test';
  return dir;
}

describe('IdentifyFlashChip', () => {
  it('names a known chip, sets the labels and the CK3 Pro lines, and returns 0', async () => {
    const { form } = await start();
    expect(await form.IdentifyFlashChip(0xef11)).toBe(0);
    expect(form.flashVendorIdLabel.Text).toBe('0xEF');
    expect(form.flashDeviceIdLabel.Text).toBe('0x11');
    expect(form.flashNameLabel.Text).toBe('Winbond/NEX(W25P20/NX25P20)');
    expect(form.flashSizeLabel.Text).toBe('262144 bytes');
    expect(form.ck3cpLine1).toBe('DevID: 0xEF 0x11');
    expect(form.ck3cpLine2).toBe('Winbond(W25P20)');
    expect(form.mtkDriveVendorLabel.Text).toBe('Drive in Vendor Mode!');
    expect(log(form)).toContain(
      'Manufacturer ID: 0xEF\r\nDevice ID: 0x11\r\nFlash Name:  Winbond/NEX(W25P20/NX25P20)\r\nFlash Size:  262144 bytes\r\n',
    );
  });

  it('prints the numbers without padding, and knows the 2 MB parts', async () => {
    const { form } = await start();
    expect(await form.IdentifyFlashChip(0x1000)).toBe(0);
    expect(form.flashVendorIdLabel.Text).toBe('0x10');
    expect(form.flashDeviceIdLabel.Text).toBe('0x0');
    expect(form.flashNameLabel.Text).toBe('Spansion(S25FL002D)');
    expect(await form.IdentifyFlashChip(0xc214)).toBe(0);
    expect(form.flashNameLabel.Text).toBe('MXIC(MX25L1605D)');
    expect(form.flashSizeLabel.Text).toBe('2097152 bytes');
  });

  it('returns 1 for an unknown chip', async () => {
    const { form } = await start();
    expect(await form.IdentifyFlashChip(0xffff)).toBe(1);
    expect(form.flashNameLabel.Text).toBe('Unknown type');
    expect(form.flashSizeLabel.Text).toBe('n/a');
    expect(log(form)).toContain('Flash Name:  Unknown type\r\nFlash Size:  n/a\r\n');
  });
});

describe('the vendor intro', () => {
  /** The drive answers the intro with `statuses` in turn (the last one repeats), and has this flash ID. */
  function intro(form: Form1, statuses: number[], id = 0xef11) {
    let n = 0;
    const send = vi.fn(() => Promise.resolve(statuses[Math.min(n++, statuses.length - 1)] ?? 0));
    stub(form, {
      SendPhatVendorIntro: send,
      ReadPhatSpiFlashId: vi.fn(() => Promise.resolve(id)),
      UpdatePhatSpiLockButton: vi.fn(() => Promise.resolve()),
    });
    return send;
  }

  it('reaches 0x72, reads the flash ID and sets the flash chip labels', async () => {
    const { form } = await start();
    intro(form, [0x72]);
    await form.mtkIntroButton_Click();
    expect(log(form)).toContain(
      'Sending Vendor Intro to port ' +
        form.keyPortAddressLabel.Text +
        '\r\n\r\nSerial flash found with Status 0x72\r\n',
    );
    expect(log(form)).toContain(
      '\r\nSending Device ID request to port ' + form.keyPortAddressLabel.Text + '\r\n',
    );
    expect(form.flashTypeLabel.Text).toBe('Serial flash with status 0x72');
    expect(form.flashNameLabel.Text).toBe('Winbond/NEX(W25P20/NX25P20)');
    expect(time.slept).toContain(1000);
    expect(form.isFormReady).toBe(true);
    expect(form.mtkIntroButton.Enabled).toBe(true);
  });

  it('asks to power-cycle on another status, then re-sends until 0x72', async () => {
    const boxes: string[] = [];
    const { form } = await start((text) => {
      boxes.push(text);
      return DialogResult.Yes;
    });
    boxes.length = 0;
    const send = intro(form, [0x50, 0x50, 0x72]);
    await form.SendVendorIntroAndDeviceId();
    expect(boxes).toEqual([
      'If you wish to resend the command you should click Yes.\nPower off the drive and then back on (within 1 second).\n\nPress Escape to cancel.',
    ]);
    expect(log(form)).toContain('Status 0x50\r\n');
    expect(log(form)).toContain('Re-sending Vendor Intro: \r\n..');
    expect(send).toHaveBeenCalledTimes(3);
    expect(form.flashNameLabel.Text).toBe('Winbond/NEX(W25P20/NX25P20)');
    expect(time.slept).toContain(1500);
    expect(time.slept).toContain(250);
  });

  it('ends on No without resending', async () => {
    const { form } = await start(() => DialogResult.No);
    const send = intro(form, [0x50]);
    await form.SendVendorIntroAndDeviceId();
    expect(send).toHaveBeenCalledTimes(1);
    expect(log(form)).not.toContain('Re-sending');
    expect(form.flashNameLabel.Text).toBe('');
  });

  it('ends with "Aborted by User!" on Escape', async () => {
    const { form } = await start(() => DialogResult.Yes);
    const send = intro(form, [0x50]);
    simulateKey(VK_ESCAPE, true);
    simulateKey(VK_ESCAPE, false);
    await form.SendVendorIntroAndDeviceId();
    expect(log(form)).toContain('\r\nAborted by User!\r\n');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('gives up after 200 s with "Device Intro failed!"', async () => {
    const { form } = await start(() => DialogResult.Yes);
    const send = intro(form, [0x50]);
    send.mockImplementation(() => {
      time.offset += 120000;
      return Promise.resolve(0x50);
    });
    await form.SendVendorIntroAndDeviceId();
    expect(log(form)).toContain('\r\nDevice Intro failed!\r\n');
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('asks for the MRA hack to be returned when the ID reads 0xFFFF, and stops on Cancel', async () => {
    const boxes: { text: string; answer: DialogResult }[] = [];
    const { form } = await start((text) => {
      const answer = text.startsWith('Please return') ? DialogResult.Cancel : DialogResult.OK;
      boxes.push({ text, answer });
      return answer;
    });
    boxes.length = 0;
    intro(form, [0x72], 0xffff);
    await form.SendVendorIntroAndDeviceId();
    expect(boxes.map((b) => b.text)).toEqual([
      'Please return MRA Hack device to the Normal position !\r\n\r\nThen, press OK to continue.',
    ]);
    expect(form.flashNameLabel.Text).toBe('');
  });
});

describe('the outro', () => {
  it('sends it, clears the SPI lock button and the flash labels, and identifies the drive again', async () => {
    const { form } = await start();
    const outro = vi.fn(() => Promise.resolve(1));
    stub(form, { SendPhatVendorOutro: outro });
    form.spiLockButton.Text = '0x00';
    form.flashNameLabel.Text = 'x';
    await form.mtkOutroButton_Click();
    expect(outro).toHaveBeenCalledTimes(1);
    expect(log(form)).toContain('Sending Vendor Outro to port ' + form.keyPortAddressLabel.Text + '\r\n');
    expect(form.spiLockButton.Text).toBe('');
    expect(form.spiLockButton.Enabled).toBe(false);
    expect(form.flashNameLabel.Text).toBe('');
    expect(time.slept).toContain(1500);
    expect(form.mtkDriveModelLabel.Text).toContain('DG-16D2S');
    expect(form.mtkOutroButton.Enabled).toBe(true);
  });

  it("keeps the original's dangling else: with Slim selected the Phat outro is sent too", async () => {
    const { form } = await start();
    const outro = vi.fn(() => Promise.resolve(7));
    stub(form, { SendPhatVendorOutro: outro });
    form.slimCommandsRadioButton.Checked = true;
    expect(await form.SendVendorOutroForModel()).toBe(7);
    expect(outro).toHaveBeenCalledTimes(1);
  });
});

describe('read and save', () => {
  function readStubs(form: Form1, status = 0x72, fill = 0x5a) {
    const read = vi.fn(() => {
      form.slotData[2]!.image.fill(fill);
      return Promise.resolve(0);
    });
    const load = vi.fn(() => Promise.resolve(1));
    stub(form, {
      GetPortStatus: vi.fn(() => Promise.resolve(status)),
      ReadPhatSpiFlashChip: read,
      LoadFirmwareBuffer: load,
    });
    return { read, load };
  }

  it('refuses an unknown flash type', async () => {
    const { form } = await start();
    const { read } = readStubs(form);
    form.flashNameLabel.Text = 'Unknown type';
    await form.mtkReadFlashButton_Click();
    expect(log(form)).toContain('Unknown flash type Read aborted !\r\n');
    expect(read).not.toHaveBeenCalled();
  });

  it('reads at 0x72, logs the time, saves Lite-OFW.bin in the working folder and loads it as Source', async () => {
    const { form } = await start();
    const dir = useWorkingFolder(form);
    const { read, load } = readStubs(form);
    await form.mtkReadFlashButton_Click();
    expect(read).toHaveBeenCalledTimes(1);
    expect(log(form)).toMatch(
      /Serial flash found with Status 0x72\r\n\r\nDumped in \d+mS\r\n\r\nLite-On Dump file saved to C:\\Jobs\\Test\\Lite-OFW\.bin\r\n\r\nLoading MTK_Flash source file \r\n/,
    );
    const saved = dir.files.get('Lite-OFW.bin');
    expect(saved?.length).toBe(0x40000);
    expect(saved?.every((b) => b === 0x5a)).toBe(true);
    expect(load).toHaveBeenCalledWith('C:\\Jobs\\Test\\Lite-OFW.bin', 0, form.slotData[2]!.image);
    expect(form.mtkReadFlashButton.Enabled).toBe(true);
  });

  it('numbers a second dump Lite-OFW_1.bin', async () => {
    const { form } = await start();
    const dir = useWorkingFolder(form);
    dir.files.set('Lite-OFW.bin', new Uint8Array(1));
    const { load } = readStubs(form);
    await form.ReadFlashByStatus();
    expect(dir.files.get('Lite-OFW_1.bin')?.length).toBe(0x40000);
    expect(dir.files.get('Lite-OFW.bin')?.length).toBe(1);
    expect(load).toHaveBeenCalledWith('C:\\Jobs\\Test\\Lite-OFW_1.bin', 0, form.slotData[2]!.image);
  });

  it('asks where to save without a working folder, and loads an empty name when cancelled', async () => {
    const { form } = await start();
    const { load } = readStubs(form);
    const picker = vi.fn(() => Promise.reject(new DOMException('cancelled', 'AbortError')));
    vi.stubGlobal('showSaveFilePicker', picker);
    Object.defineProperty(window, 'showSaveFilePicker', { value: picker, configurable: true });
    await form.ReadFlashByStatus();
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'Lite-OFW.bin' }));
    expect(load).toHaveBeenCalledWith('', 0, form.slotData[2]!.image);
    Reflect.deleteProperty(window, 'showSaveFilePicker');
  });

  it('keeps bug 1: a failed read is still saved', async () => {
    const { form } = await start();
    const dir = useWorkingFolder(form);
    const { read } = readStubs(form);
    read.mockImplementation(() => Promise.resolve(1));
    await form.ReadFlashByStatus();
    expect(dir.files.has('Lite-OFW.bin')).toBe(true);
  });

  it('reports an invalid status', async () => {
    const { form } = await start();
    const { read } = readStubs(form, 0x50);
    await form.ReadFlashByStatus();
    expect(log(form)).toContain('Invalid Status 0x50\r\n');
    expect(read).not.toHaveBeenCalled();
  });
});

describe('erase', () => {
  function eraseStubs(form: Form1, status = 0x72, readFill = 0xff) {
    const erase = vi.fn(() => Promise.resolve(1));
    const read = vi.fn(() => {
      form.slotData[2]!.image.fill(readFill);
      return Promise.resolve(0);
    });
    stub(form, {
      GetPortStatus: vi.fn(() => Promise.resolve(status)),
      ErasePhatSpiFlashChip: erase,
      ReadPhatSpiFlashChip: read,
    });
    return { erase, read };
  }

  it('refuses an unknown flash type', async () => {
    const { form, boxes } = await start();
    const { erase } = eraseStubs(form);
    boxes.length = 0;
    form.flashNameLabel.Text = 'Unknown type';
    await form.mtkEraseFlashButton_Click();
    expect(log(form)).toContain('Unknown flash type Erase aborted !\r\n');
    expect(boxes).toEqual([]);
    expect(erase).not.toHaveBeenCalled();
  });

  it('does nothing when the confirm is answered No', async () => {
    const { form, boxes } = await start(() => DialogResult.No);
    const { erase } = eraseStubs(form);
    boxes.length = 0;
    await form.mtkEraseFlashButton_Click();
    expect(boxes).toEqual([
      {
        text: 'You are about to Erase your flash,\nAre you sure you wish to proceed ?',
        caption: 'Erase Flash',
      },
    ]);
    expect(erase).not.toHaveBeenCalled();
  });

  it('erases, blank-tests and logs "Blank verified OK !"', async () => {
    const { form } = await start(() => DialogResult.Yes);
    const { erase, read } = eraseStubs(form);
    await form.mtkEraseFlashButton_Click();
    expect(erase).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(log(form)).toContain(
      'SPi flash found with Status 0x72\r\nBlank Test !\r\nBlank verified OK !\r\n',
    );
    expect(form.mtkEraseFlashButton.Enabled).toBe(true);
  });

  it('logs "Blank test Failed !" when a byte is not 0xFF', async () => {
    const { form } = await start(() => DialogResult.Yes);
    eraseStubs(form, 0x72, 0x00);
    await form.EraseFlashByStatus();
    expect(log(form)).toContain('Blank test Failed !\r\n');
    expect(log(form)).not.toContain('Blank verified OK');
  });

  it('keeps the dangling else: with Slim selected EraseFlashByStatus still runs', async () => {
    const { form } = await start(() => DialogResult.Yes);
    const { erase } = eraseStubs(form);
    const slim = vi.fn(() => Promise.resolve(1));
    stub(form, { EraseSlimSpiFlashChip: slim });
    form.slimCommandsRadioButton.Checked = true;
    await form.EraseDriveFlash();
    expect(slim).toHaveBeenCalledTimes(1);
    expect(erase).toHaveBeenCalledTimes(1);
  });

  it('shows a box for an invalid status', async () => {
    const { form, boxes } = await start(() => DialogResult.Yes);
    eraseStubs(form, 0x50);
    boxes.length = 0;
    await form.EraseFlashByStatus();
    expect(log(form)).toContain('Invalid Status 0x50\r\n');
    expect(boxes.map((b) => b.caption)).toEqual(['Erase Flash', 'Flash Erase']);
  });
});

describe('write', () => {
  function writeStubs(
    form: Form1,
    options: { spi?: number; erase?: number; write?: number; flipVerify?: boolean } = {},
  ) {
    const erase = vi.fn(() => Promise.resolve(options.erase ?? 1));
    const write = vi.fn(() => Promise.resolve(options.write ?? 0));
    const read = vi.fn(() => {
      form.slotData[2]!.image.set(form.slotData[1]!.image);
      if (options.flipVerify) form.slotData[2]!.image[0x1234] = (form.slotData[2]!.image[0x1234] ?? 0) ^ 1;
      return Promise.resolve(0);
    });
    stub(form, {
      GetPortStatus: vi.fn(() => Promise.resolve(0x72)),
      ReadPhatSpiStatus: vi.fn(() => Promise.resolve(options.spi ?? 0)),
      ErasePhatSpiFlashChip: erase,
      WritePhatSpiFlashChip: write,
      ReadPhatSpiFlashChip: read,
    });
    form.flashNameLabel.Text = 'Winbond/NEX(W25P20/NX25P20)';
    form.slotPointers[1]!.type = 4;
    form.slotData[1]!.image.fill(0xa5);
    form.isTargetSpoofed = true;
    return { erase, write, read };
  }

  it('erases, writes, reads back and logs "Write verified OK !"', async () => {
    const { form } = await start();
    const { erase, write, read } = writeStubs(form);
    await form.mtkWriteFlashButton_Click();
    expect(erase).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(log(form)).toContain(
      'SPi flash found with Status 0x72\r\nWriting target buffer to flash\r\n\r\nFlash Verification Test !Write verified OK !\r\n\r\n',
    );
    expect(form.ck3cpLine1).toBe('Write verified !');
    expect(form.mtkWriteFlashButton.Enabled).toBe(true);
  });

  it('refuses an unknown flash type, an empty Target and an unspoofed one answered No', async () => {
    const { form, boxes } = await start(() => DialogResult.No);
    const { erase } = writeStubs(form);
    boxes.length = 0;
    form.flashNameLabel.Text = 'Unknown type';
    await form.WriteFlashByStatus();
    expect(log(form)).toContain('Unknown flash type Write aborted !\r\n');
    form.flashNameLabel.Text = 'x';
    form.slotPointers[1]!.type = 0;
    await form.WriteFlashByStatus();
    form.slotPointers[1]!.type = 4;
    form.isTargetSpoofed = false;
    await form.WriteFlashByStatus();
    expect(boxes).toEqual([
      { text: 'No Firmware is loaded to Target buffer', caption: 'F/W Write' },
      { text: 'Target has not been spoofed,\nAre you sure you wish to proceed ?', caption: 'F/W Write' },
    ]);
    expect(erase).not.toHaveBeenCalled();
  });

  it('proceeds on an unspoofed Target answered Yes, or an 0800 image', async () => {
    const { form, boxes } = await start(() => DialogResult.Yes);
    const { write } = writeStubs(form);
    form.isTargetSpoofed = false;
    boxes.length = 0;
    await form.WriteFlashByStatus();
    expect(boxes.length).toBe(1);
    form.is0800FirmwareLoaded = true;
    await form.WriteFlashByStatus();
    expect(boxes.length).toBe(1);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it.each([0x8c, 0x8e])('refuses with the SPI status %s: "Spi is locked, Aborting!"', async (spi) => {
    const { form } = await start();
    const { erase, write } = writeStubs(form, { spi });
    await form.WriteFlashByStatus();
    expect(log(form)).toContain('Spi is locked, Aborting!\r\n');
    expect(erase).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses a Target that is not Lite-On', async () => {
    const { form, boxes } = await start();
    const { erase } = writeStubs(form);
    form.slotPointers[1]!.type = 3;
    boxes.length = 0;
    await form.WriteFlashByStatus();
    expect(boxes).toEqual([
      { text: 'Firmware in Target buffer is not Lite-On, write aborted', caption: 'F/W Write' },
    ]);
    expect(erase).not.toHaveBeenCalled();
  });

  it('stops without writing when the erase did not complete', async () => {
    const { form } = await start();
    const { write, read } = writeStubs(form, { erase: 0 });
    await form.WriteFlashByStatus();
    expect(write).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(form.Cursor).toBe('default');
  });

  it('stops without a verify when a page failed', async () => {
    const { form } = await start();
    const { read } = writeStubs(form, { write: 1 });
    await form.WriteFlashByStatus();
    expect(read).not.toHaveBeenCalled();
    expect(log(form)).not.toContain('Write verified OK');
  });

  it('logs "Write Verify Failed !" when the read-back differs', async () => {
    const { form } = await start();
    writeStubs(form, { flipVerify: true });
    await form.WriteFlashByStatus();
    expect(log(form)).toContain('Write Verify Failed !\r\n');
    expect(log(form)).not.toContain('Write verified OK');
  });

  it('shows a box for an invalid status', async () => {
    const { form, boxes } = await start();
    writeStubs(form);
    form.GetPortStatus = vi.fn(() => Promise.resolve(0x50));
    boxes.length = 0;
    await form.WriteFlashByStatus();
    expect(log(form)).toContain('Invalid Status 0x50\r\n');
    expect(boxes).toEqual([{ text: 'Drive returned Invalid Status!', caption: 'F/W Write' }]);
  });

  it('Ctrl+click writes a file picked, clearing the Target first', async () => {
    const { form } = await start();
    const { erase, write } = writeStubs(form);
    const clear = vi.fn();
    const load = vi.fn((_path: string, slot: number, data: Uint8Array) => {
      form.slotPointers[slot]!.type = 4;
      form.slotData[slot]!.image.set(data.subarray(0, 0x40000));
      return Promise.resolve(1);
    });
    stub(form, { ClearTargetFields: clear, LoadFirmwareBuffer: load });
    form.driveKeyLabel.Text = 'k';
    const bytes = new Uint8Array(0x40000).fill(0x33);
    const file = new File([bytes], 'firm.bin');
    vi.stubGlobal('showOpenFilePicker', () => Promise.resolve([{ getFile: () => Promise.resolve(file) }]));
    Object.defineProperty(window, 'showOpenFilePicker', {
      value: window.showOpenFilePicker,
      configurable: true,
    });
    form.slotPointers[1]!.type = 7;
    simulateKey(VK_CONTROL, true);
    await form.mtkWriteFlashButton_Click();
    simulateKey(VK_CONTROL, false);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(form.driveKeyLabel.Text).toBe('');
    expect(load).toHaveBeenCalledWith('firm.bin', 1, expect.any(Uint8Array));
    expect(erase).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    Reflect.deleteProperty(window, 'showOpenFilePicker');
  });

  it('Ctrl+click does nothing more when the picker is cancelled', async () => {
    const { form } = await start();
    const { erase } = writeStubs(form);
    stub(form, { ClearTargetFields: vi.fn() });
    const picker = () => Promise.reject(new DOMException('cancelled', 'AbortError'));
    Object.defineProperty(window, 'showOpenFilePicker', { value: picker, configurable: true });
    await form.ForceWriteFirmwareFromFile();
    expect(erase).not.toHaveBeenCalled();
    expect(form.slotPointers[1]!.type).toBe(0);
    Reflect.deleteProperty(window, 'showOpenFilePicker');
  });
});

describe('the SPI lock', () => {
  it('asks before locking, and Cancel sends nothing', async () => {
    const { form, boxes } = await start(() => DialogResult.Cancel);
    const lock = vi.fn(() => Promise.resolve(1));
    stub(form, { LockPhatSpiStatus: lock });
    form.spiLockButton.Text = '0x00';
    boxes.length = 0;
    await form.ToggleSpiLock();
    expect(boxes.map((b) => b.caption)).toEqual(['SPi Lock']);
    expect(boxes[0]?.text).toContain('You should not attempt to lock a Phat Lite-on.');
    expect(lock).not.toHaveBeenCalled();
    expect(form.spiLockButton.Text).toBe('0x00');
  });

  it("warns that the lock is for aftermarket PCBs, with Cancel the default (the user's change)", async () => {
    const { form, boxes } = await start(() => DialogResult.Cancel);
    stub(form, { LockPhatSpiStatus: vi.fn(() => Promise.resolve(1)) });
    form.spiLockButton.Text = '0x00';
    boxes.length = 0;
    await form.ToggleSpiLock();
    expect(boxes[0]?.text).toBe(
      'This Lock is only for aftermarket drive PCBs:\r\n' +
        ' - Unlockable DG-16D4S\r\n' +
        ' - LTU\r\n' +
        ' - LTU2\r\n\r\n' +
        'Unlocked drives are fully functional on both retail and modified systems.\r\n' +
        'The lock is only required to minimize chances of a ban on retail.\r\n\r\n' +
        'You should not attempt to lock a Phat Lite-on.\r\n' +
        'If you do, LO-Erase will fail !\r\n' +
        'You will have no recourse other than to MRA \r\n' +
        'the drive to Intro it.',
    );
    const call = vi.mocked(MessageBox.Show).mock.calls.at(-1)!;
    expect(call[1]).toBe('SPi Lock');
    expect(call[4]).toBe(MessageBoxDefaultButton.Button2);
  });

  it('locks on OK, and unlocks', async () => {
    const { form } = await start(() => DialogResult.OK);
    stub(form, {
      LockPhatSpiStatus: vi.fn(() => Promise.resolve(1)),
      UnlockPhatSpiStatus: vi.fn(() => Promise.resolve(1)),
    });
    form.spiLockButton.Text = '0x00';
    await form.spiLockButton_Click();
    expect(form.spiLockButton.Text).toBe('0x8C');
    expect(log(form)).toContain(
      '\r\nSending Spi Lock request to Port ' + form.keyPortAddressLabel.Text + '\r\n',
    );
    await form.spiLockButton_Click();
    expect(form.spiLockButton.Text).toBe('0x00');
    expect(log(form)).toContain(
      '\r\nSending Spi UnLock request to Port ' + form.keyPortAddressLabel.Text + '\r\n',
    );
  });

  it('logs "Lock Failed !" when the lock does not take', async () => {
    const { form } = await start(() => DialogResult.OK);
    stub(form, { LockPhatSpiStatus: vi.fn(() => Promise.resolve(0)) });
    form.spiLockButton.Text = '0x00';
    await form.ToggleSpiLock();
    expect(log(form)).toContain('Lock Failed !\r\nSpi Status: 0x00\r\n');
    expect(form.spiLockButton.Text).toBe('0x00');
  });

  it('retries a protected unlock until it takes, dotting the log', async () => {
    const { form } = await start(() => DialogResult.Yes);
    let n = 0;
    stub(form, { UnlockPhatSpiStatus: vi.fn(() => Promise.resolve(++n >= 18 ? 1 : 0)) });
    form.spiLockButton.Text = '0x8C';
    await form.ToggleSpiLock();
    expect(n).toBe(18);
    expect(log(form).endsWith('Port ' + form.keyPortAddressLabel.Text + '\r\n..')).toBe(true);
    expect(time.slept.filter((ms) => ms === 5).length).toBe(16);
  });

  it('stops a protected unlock on Escape', async () => {
    const { form } = await start(() => DialogResult.Yes);
    stub(form, { UnlockPhatSpiStatus: vi.fn(() => Promise.resolve(0)) });
    form.spiLockButton.Text = '0x8C';
    simulateKey(VK_ESCAPE, true);
    simulateKey(VK_ESCAPE, false);
    await form.ToggleSpiLock();
    expect(log(form)).toContain('\r\nAborted by User!\r\n');
    expect(form.spiLockButton.Text).toBe('0x8C');
  });

  it('enables the lock button when the Slim radio button is checked and the button has a value', async () => {
    const { form } = await start();
    form.spiLockButton.Text = '0x00';
    form.spiLockButton.Enabled = false;
    form.slimCommandsRadioButton.Checked = true;
    expect(form.spiLockButton.Enabled).toBe(true);
  });
});

describe('Lite-On Erase', () => {
  /** What the five confirms ask, in the order they come. */
  const BOXES = [
    ['No Firmware is loaded to Target buffer,', 'Lite-On Erase'],
    ['Firmware in Target buffer is not Lite-On,', 'Lite-On Erase'],
    ["Target DVDKey Can't be verified to drive !", 'Lite-On Erase'],
    ['The Target f/w in does not appear to match the attached drive !', 'Lite-On Erase'],
    ['Are you 100% sure you have the Correct Drive Key', 'Lite-On-Erase'],
    ['When Erase is complete, Vendor Intro will be sent.', 'Lite-On-Erase'],
  ] as const;

  function eraseSetup(form: Form1, targetType: number) {
    stub(form, {
      ReadDriveSerialFromInquiry: vi.fn(() => Promise.resolve(1)),
      VerifyDriveKey: vi.fn(() => Promise.resolve(0)),
    });
    form.slotPointers[1]!.type = targetType;
    form.slotData[1]!.image.fill(0x11);
    form.slotPointers[2]!.serial.fill(0x22);
    form.hasBackupFolder = false;
  }

  it.each([
    [0, 0],
    [0, 2],
    [0, 4],
    [0, 5],
    [5, 1],
    [5, 2],
    [5, 4],
    [5, 5],
    [4, 2],
    [4, 3],
    [4, 4],
    [4, 5],
  ])('with a Target of type %i, No at box %i ends with "Lite-On-Erase NOT sent "', async (type, box) => {
    // The boxes this Target's path reaches, in order.
    const path = BOXES.filter((_, i) => {
      if (type === 0) return i !== 1 && i !== 3;
      if (type === 4) return i !== 0 && i !== 1;
      return i !== 0 && i !== 3;
    });
    const wanted = BOXES[box]!;
    const answered: string[] = [];
    const { form, boxes } = await start((text) => {
      answered.push(text);
      return text.startsWith(wanted[0]) ? DialogResult.No : DialogResult.Yes;
    });
    eraseSetup(form, type);
    boxes.length = 0;
    answered.length = 0;
    await form.SendLiteOnErase();
    expect(answered.at(-1)?.startsWith(wanted[0])).toBe(true);
    expect(answered.length).toBe(path.indexOf(wanted) + 1);
    expect(boxes.at(-1)?.caption).toBe(wanted[1]);
    expect(log(form)).toContain('Lite-On-Erase NOT sent \r\n');
    expect(log(form)).not.toContain('Sending Lite-On-Erase request');
  });

  it('sends the erase after the confirms, and gives up after 10 s without 0x72', async () => {
    const { form } = await start(() => DialogResult.Yes);
    eraseSetup(form, 4);
    form.slotData[1]!.image.subarray(0x1ff00, 0x1ff14).fill(0x22);
    time.offset = 0;
    const clock = vi.spyOn(performance, 'now');
    let t = 0;
    clock.mockImplementation(() => (t += 6000));
    await form.SendLiteOnErase();
    expect(log(form)).toContain(
      '\r\nSending Lite-On-Erase request to port ' + form.keyPortAddressLabel.Text + '\r\n..',
    );
    expect(log(form)).toContain('Drive returned Status 0x');
    expect(log(form)).toContain('\r\nDevice Intro failed!\r\n');
    expect(time.slept.filter((ms) => ms === 250).length).toBe(2 + 12);
  });

  it('stops on Escape', async () => {
    const { form } = await start(() => DialogResult.Yes);
    eraseSetup(form, 4);
    form.slotData[1]!.image.subarray(0x1ff00, 0x1ff14).fill(0x22);
    simulateKey(VK_ESCAPE, true);
    simulateKey(VK_ESCAPE, false);
    await form.SendLiteOnErase();
    expect(log(form)).toContain('\r\nAborted by User!\r\n');
  });

  it('AutoFlashAfterLiteOnErase refuses an empty or non-Lite-On Target', async () => {
    const { form, boxes } = await start();
    const erase = vi.fn(() => Promise.resolve(1));
    stub(form, { ErasePhatSpiFlashChip: erase });
    boxes.length = 0;
    await form.AutoFlashAfterLiteOnErase();
    form.slotPointers[1]!.type = 3;
    await form.AutoFlashAfterLiteOnErase();
    expect(boxes).toEqual([
      { text: 'No Firmware is loaded to Target buffer', caption: 'F/W Write' },
      { text: 'Firmware in Target buffer is not Lite-On, write aborted', caption: 'F/W Write' },
    ]);
    expect(erase).not.toHaveBeenCalled();
  });

  it('AutoFlashAfterLiteOnErase erases, writes and verifies', async () => {
    const { form } = await start();
    form.slotPointers[1]!.type = 4;
    form.slotData[1]!.image.fill(0x77);
    const erase = vi.fn(() => Promise.resolve(1));
    stub(form, {
      ErasePhatSpiFlashChip: erase,
      WritePhatSpiFlashChip: vi.fn(() => Promise.resolve(0)),
      ReadPhatSpiFlashChip: vi.fn(() => {
        form.slotData[2]!.image.set(form.slotData[1]!.image);
        return Promise.resolve(0);
      }),
      RestoreCk3cpLcdTitleLater: vi.fn(() => Promise.resolve()),
    });
    await form.AutoFlashAfterLiteOnErase();
    expect(erase).toHaveBeenCalledTimes(1);
    expect(log(form)).toContain(
      'Writing target buffer to flash\r\n\r\nFlash Verification Test !Write verified OK !\r\n\r\n',
    );
  });
});

describe('AutoFlashLiteOnPhat', () => {
  it('stops quietly when the dump is not the stock image', async () => {
    const { form, boxes } = await start();
    useWorkingFolder(form);
    stub(form, {
      ReadPhatSpiFlashChip: vi.fn(() => {
        form.slotData[2]!.image.fill(0);
        return Promise.resolve(0);
      }),
    });
    boxes.length = 0;
    await form.AutoFlashLiteOnPhat();
    expect(boxes).toEqual([]);
    expect(log(form)).not.toContain('Lite-On Dump file saved');
    expect(time.slept.filter((ms) => ms === 250).length).toBe(12);
  });

  it('saves the dump and, answered No, aborts', async () => {
    const { form, boxes } = await start(() => DialogResult.No);
    useWorkingFolder(form);
    form.slotPointers[1]!.type = 4;
    const erase = vi.fn(() => Promise.resolve(1));
    stub(form, {
      ReadPhatSpiFlashChip: vi.fn(() => {
        form.slotData[2]!.image.fill(0);
        form.slotData[2]!.image.set(fwSig7485_fb.subarray(0, 6), 0x14100);
        return Promise.resolve(0);
      }),
      LoadFirmwareBuffer: vi.fn(() => Promise.resolve(1)),
      ErasePhatSpiFlashChip: erase,
    });
    boxes.length = 0;
    await form.AutoFlashLiteOnPhat();
    expect(log(form)).toContain('Lite-On Dump file saved to C:\\Jobs\\Test\\Lite-OFW.bin');
    expect(boxes.map((b) => b.caption)).toEqual(['Auto Flash']);
    expect(log(form)).toContain('Auto-Flashing was aborted!\r\n');
    expect(erase).not.toHaveBeenCalled();
  });
});

describe("the drive make's commands", () => {
  it('ReadSpiFlashChipForModel keeps the dangling else: Slim selected still reads the Phat way', async () => {
    const { form } = await start();
    const read = vi.fn(() => Promise.resolve(0));
    stub(form, { ReadPhatSpiFlashChip: read });
    form.slimCommandsRadioButton.Checked = true;
    expect(await form.ReadSpiFlashChipForModel()).toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('SendSpiWriteEnableForModel sends the Phat write enable and returns its 1', async () => {
    const { form } = await start();
    const wren = vi.fn(() => Promise.resolve(1));
    stub(form, { SendPhatSpiWriteEnable: wren });
    expect(await form.SendSpiWriteEnableForModel()).toBe(1);
    wren.mockImplementation(() => Promise.resolve(0));
    expect(await form.SendSpiWriteEnableForModel()).toBe(0);
  });

  it('ProbeSpiFlashIdAndModel unprotects an SST 0xBF43 on the Phat path', async () => {
    const { form } = await start();
    const unprotect = vi.fn(() => Promise.resolve());
    stub(form, {
      ReadPhatSpiFlashId: vi.fn(() => Promise.resolve(0xbf43)),
      UnprotectPhatSstFlash: unprotect,
    });
    expect(await form.ProbeSpiFlashIdAndModel()).toBe(0xbf43);
    expect(unprotect).toHaveBeenCalledTimes(1);
  });

  it('QueryFlashDeviceId identifies the chip after an intro that reaches 0x72', async () => {
    const { form } = await start();
    stub(form, {
      SendPhatVendorIntro: vi.fn(() => Promise.resolve(0x72)),
      ReadPhatSpiFlashId: vi.fn(() => Promise.resolve(0xc213)),
    });
    await form.QueryFlashDeviceId();
    expect(form.flashNameLabel.Text).toBe('MXIC(MX25L8005)');
    expect(form.flashTypeLabel.Text).toBe('Serial flash with status 0x72');
  });
});

// -----------------------------------------------------------------------------------------------------
// End to end against the simulated phat's vendor mode, flash and kit (no stubs)

describe('against the simulated phat', () => {
  /** A form on `profile`; with `kit` the CK3i is selected with kit functions on. */
  async function sim(profile: string, answer?: (text: string) => DialogResult, kit = false) {
    const query = `mock=${profile}` + (kit ? '&kit=ck3i' : '');
    const s = await startForm(
      query,
      kit
        ? () => localStorage.setItem('jf:HKCU\\JungleFlasher', JSON.stringify({ Xswitch: '1' }))
        : undefined,
      answer ? { answer } : {},
    );
    await s.form.runOperation(async () => {});
    const phat = s.mock.adapters[0]!.drive.phat!;
    return { ...s, phat, drive: s.mock.adapters[0]!.drive };
  }

  /** Loads a synthetic phat image as the Target, as a spoofed one (the Target a write needs). */
  async function loadTarget(form: Form1, seed = 2): Promise<Uint8Array> {
    const image = buildPhatImage({ seed });
    await form.LoadFirmwareBuffer('target.bin', 1, image);
    expect(form.slotPointers[1]!.type).toBe(4);
    form.isTargetSpoofed = true;
    return image;
  }

  const same = (a: Uint8Array, b: Uint8Array): boolean =>
    a.length === b.length && a.every((x, i) => x === b[i]);

  afterEach(() => {
    spiWait.ms = 30000;
  });

  it('the intro reaches 0x72 and sets the flash chip labels', async () => {
    const { form } = await sim('liteon-phat-ixtreme');
    await form.mtkIntroButton_Click();
    expect(log(form)).toContain('\r\nSerial flash found with Status 0x72\r\n');
    expect(form.flashTypeLabel.Text).toBe('Serial flash with status 0x72');
    expect(form.flashVendorIdLabel.Text).toBe('0xBF');
    expect(form.flashDeviceIdLabel.Text).toBe('0x43');
    expect(form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
    expect(form.flashSizeLabel.Text).toBe('262144 bytes');
    expect(form.mtkDriveVendorLabel.Text).toBe('Drive in Vendor Mode!');
    expect(form.mtkIntroButton.Enabled).toBe(true);
  });

  it('Ctrl+F3 selects MTK Flash 32 and sends the basic vendor intro', async () => {
    const { form } = await sim('liteon-phat-ixtreme');
    form.mainTabControl.SelectedTab = form.Firmtools;
    await form.Form1_KeyDown(null, new KeyEventArgs(Keys.Control | Keys.F3));
    expect(form.mainTabControl.SelectedTab).toBe(form.Benq);
    expect(log(form)).toContain('\r\nSerial flash found with Status 0x72\r\n');
    expect(form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
  });

  it('read and save: Lite-OFW.bin equals the flash and is loaded as Source', async () => {
    const { form, phat } = await sim('liteon-phat-ixtreme');
    await form.mtkIntroButton_Click();
    // (With a working folder set before the intro, AutoFlashLiteOnPhat would dump the stock drive by itself.)
    const dir = useWorkingFolder(form);
    await form.mtkReadFlashButton_Click();
    expect(log(form)).toMatch(/Reading Bank 0: \.+/);
    expect(log(form)).toMatch(
      /Dumped in \d+mS\r\n\r\nLite-On Dump file saved to C:\\Jobs\\Test\\Lite-OFW\.bin/,
    );
    expect(same(dir.files.get('Lite-OFW.bin') ?? new Uint8Array(), phat.flash.data)).toBe(true);
    expect(same(form.slotData[0]!.image, phat.flash.data)).toBe(true);
    expect(form.slotPointers[0]!.type).toBe(4);
  });

  it('erase blanks the flash and verifies it', async () => {
    const { form, phat } = await sim('liteon-phat-ixtreme', () => DialogResult.Yes);
    await form.mtkIntroButton_Click();
    await form.mtkEraseFlashButton_Click();
    expect(log(form)).toContain('Blank Test !\r\n');
    expect(log(form)).toContain('Blank verified OK !\r\n');
    expect(phat.flash.data.every((b) => b === 0xff)).toBe(true);
  });

  it('erase then write: "Write verified OK !" and the flash equals the Target', async () => {
    const { form, phat } = await sim('liteon-phat-ixtreme', () => DialogResult.Yes);
    const target = await loadTarget(form);
    await form.mtkIntroButton_Click();
    await form.mtkWriteFlashButton_Click();
    expect(log(form)).toContain('Writing target buffer to flash\r\n');
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    expect(same(phat.flash.data, target)).toBe(true);
    expect(form.mtkWriteFlashButton.Enabled).toBe(true);
  });

  it('the SPI lock refuses a write', async () => {
    const { form, phat } = await sim('liteon-phat-ixtreme', () => DialogResult.OK);
    await loadTarget(form);
    await form.mtkIntroButton_Click();
    const before = phat.flash.data.slice();
    form.spiLockButton.Text = '0x00';
    await form.spiLockButton_Click();
    expect(form.spiLockButton.Text).toBe('0x8C');
    await form.mtkWriteFlashButton_Click();
    expect(log(form)).toContain('Spi is locked, Aborting!\r\n');
    expect(same(phat.flash.data, before)).toBe(true);
  });

  it('an erase that outlasts 0x200 polls still finishes', async () => {
    const { form, phat } = await sim('liteon-phat-ixtreme', () => DialogResult.Yes);
    await form.mtkIntroButton_Click();
    phat.flash.eraseMs = 400;
    let polls = 0;
    const write = form.WritePhatVendorByte.bind(form);
    form.WritePhatVendorByte = (port, device, ready, addr, data) => {
      if (addr === 0x8800 && data === 5) polls++;
      return write(port, device, ready, addr, data);
    };
    await form.mtkEraseFlashButton_Click();
    expect(polls).toBeGreaterThan(0x201);
    expect(log(form)).toContain('Blank verified OK !\r\n');
    expect(log(form)).not.toContain('Erase did not complete!');
  });

  it('an erase that never finishes: "Erase did not complete!" and nothing is written', async () => {
    const { form, phat } = await sim('liteon-phat-ixtreme', () => DialogResult.Yes);
    await loadTarget(form);
    await form.mtkIntroButton_Click();
    phat.flash.eraseNeverFinishes = true;
    spiWait.ms = 20;
    await form.mtkWriteFlashButton_Click();
    expect(log(form)).toContain('Erase did not complete!\r\n');
    expect(log(form)).not.toContain('Writing target buffer to flash');
    expect(log(form)).not.toContain('Write verified OK');
  });

  it('a stuck page: "Write failed at bank N, page N" and no verify', async () => {
    const { form, phat } = await sim('liteon-phat-ixtreme', () => DialogResult.Yes);
    await loadTarget(form);
    await form.mtkIntroButton_Click();
    phat.flash.stuckPages.add(1 * 256 + 7);
    spiWait.ms = 20;
    await form.mtkWriteFlashButton_Click();
    expect(log(form)).toContain('Write failed at bank 1, page 7\r\n');
    expect(log(form)).not.toContain('Flash Verification Test');
    expect(log(form)).not.toContain('Write verified OK');
  });

  it('Lite-On Erase on the stock drive with a CK3i, then Write, then the Outro', async () => {
    const boxes: string[] = [];
    const { form, phat } = await sim(
      'liteon-phat',
      (text) => {
        boxes.push(text);
        return DialogResult.Yes;
      },
      true,
    );
    expect(form.IsComDevicePowerControlEnabled()).toBe(1);
    const target = await loadTarget(form);
    form.slotPointers[1]!.key.set(SIM_PHAT_KEY);
    expect(phat.flash.data.every((b) => b === 0xff)).toBe(false);
    boxes.length = 0;
    await form.liteOnEraseButton_Click();
    expect(log(form)).toContain(
      '\r\nSending Lite-On-Erase request to port ' + form.keyPortAddressLabel.Text + '\r\n..',
    );
    expect(log(form)).toContain('\r\nSerial flash found with Status 0x72\r\n');
    expect(boxes.some((t) => t.startsWith('When Erase is complete'))).toBe(false);
    expect(phat.flash.data.every((b) => b === 0xff)).toBe(true);
    expect(form.flashNameLabel.Text).toBe('SST(25LF020/25VF020)');
    await form.mtkWriteFlashButton_Click();
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    expect(same(phat.flash.data, target)).toBe(true);
    await form.mtkOutroButton_Click();
    expect(log(form)).toContain('Sending Vendor Outro to port ' + form.keyPortAddressLabel.Text + '\r\n');
    expect(phat.inVendor).toBe(false);
  });

  it('Lite-On Erase with a working folder runs AutoFlashAfterLiteOnErase', async () => {
    const { form, phat } = await sim('liteon-phat', () => DialogResult.Yes, true);
    useWorkingFolder(form);
    const target = await loadTarget(form);
    form.slotPointers[1]!.key.set(SIM_PHAT_KEY);
    await form.liteOnEraseButton_Click();
    expect(log(form)).toContain('Writing target buffer to flash\r\n');
    expect(log(form)).toContain('Write verified OK !\r\n\r\n');
    expect(same(phat.flash.data, target)).toBe(true);
  });

  it('Lite-On Erase with no kit and every confirm answered No ends "NOT sent"', async () => {
    const { form, phat } = await sim('liteon-phat', () => DialogResult.No);
    const before = phat.flash.data.slice();
    await form.liteOnEraseButton_Click();
    expect(log(form)).toContain('Lite-On-Erase NOT sent \r\n');
    expect(same(phat.flash.data, before)).toBe(true);
  });
});
