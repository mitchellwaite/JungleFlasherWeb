// @vitest-environment happy-dom

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The ATA functions the dump and flash send through, recorded (the rest of ata.ts is real).
const sent = vi.hoisted(() => ({
  calls: [] as { kind: string; cdb: number[]; data: number[] | null; total: number; dev: number }[],
  /** The reply for each AtapiDataIn: given its call index (counting data-ins only). */
  reply: (_index: number, buf: Uint8Array, total: number): void => void fill(buf, total),
  /** Which call (0-based, counting all) fails, or -1. */
  failAt: -1,
}));
function fill(buf: Uint8Array, total: number): void {
  buf.fill(0xa5, 0, total);
}
vi.mock('../../src/ata/ata', async (original) => {
  const actual = await original<typeof import('../../src/ata/ata')>();
  const record = (
    kind: string,
    cdb: Uint8Array,
    dev: number,
    data: Uint8Array | null,
    total: number,
  ): number => {
    const index = sent.calls.length;
    sent.calls.push({
      kind,
      cdb: Array.from(cdb.subarray(0, 12)),
      data: data ? Array.from(data.subarray(0, total)) : null,
      total,
      dev,
    });
    return index === sent.failAt ? 1 : 0;
  };
  return {
    ...actual,
    AtapiDataIn: vi.fn(
      (cdb: Uint8Array, _l: number, dev: number, _b: number, buf: Uint8Array, _d: unknown, total: number) => {
        const failed = record('in', cdb, dev, null, total);
        if (!failed) sent.reply(sent.calls.filter((c) => c.kind === 'in').length - 1, buf, total);
        return Promise.resolve(failed);
      },
    ),
    AtapiDataOut: vi.fn(
      (cdb: Uint8Array, _l: number, dev: number, _b: number, buf: Uint8Array, _d: unknown, total: number) =>
        Promise.resolve(record('out', cdb, dev, buf, total)),
    ),
    AtapiNonData: vi.fn((cdb: Uint8Array, _l: number, dev: number) =>
      Promise.resolve(record('none', cdb, dev, null, 0)),
    ),
  };
});

import { Form1 } from '../../src/app/index';
import { AtaChannelInfo } from '../../src/app/structs';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { DialogResult } from '../../src/forms/core';
import {
  hitachiFlashCode1_y,
  hitachiFlashCode2_ei,
  hitachiFlashHeader_v,
  hitachiRead32_n,
  hitachiRead36_i,
  hitachiRead47_p,
  hitachiRead59_w,
  hitachiRead79,
} from '../../src/generated/data/form1_data';
import { FakeDir } from './fakeFolder';

/** A working folder to save into: getFileHandle (with create) and createWritable. */
class SaveDir {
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
import { stubMessageBoxes } from './helpers';

afterEach(() => {
  vi.restoreAllMocks();
  sent.calls.length = 0;
  sent.failAt = -1;
  sent.reply = (_i, buf, total) => fill(buf, total);
  Reflect.deleteProperty(window, 'showSaveFilePicker');
});

const log = (form: Form1): string => form.logTextBox.Text;

/** A form with one adapter port (port 0, master) and the Hitachi Port I/O settings. */
function hitachiForm(revision = 79, method = 1): Form1 {
  const form = new Form1();
  form.ioPortComboBox.Items.Add('0x0000');
  const channel = new AtaChannelInfo();
  channel.drive = 0xa0;
  form.channelList[0] = channel;
  form.ioPortComboBox.SelectedIndex = 0;
  form.hitachiRevision = revision;
  form.hitachiTransferMethod = method;
  form.hitachiAccessMethod = 1;
  return form;
}

const sum16 = (bytes: ArrayLike<number>, n: number): number => {
  let s = 0;
  for (let i = 0; i < n; i++) s += bytes[i]!;
  return s & 0xffff;
};
const u32 = (bytes: ArrayLike<number>, at: number): number =>
  (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;

// -----------------------------------------------------------------------------------------------------

describe('SectorDiffers and the Find*SectorDiffs', () => {
  const pair = (): [Uint8Array, Uint8Array] => [new Uint8Array(0x40000), new Uint8Array(0x40000)];
  const listed = (form: Form1): string[] =>
    Array.from({ length: form.sectorListBox.Items.Count }, (_, i) => String(form.sectorListBox.Items.get(i)));

  it('SectorDiffers compares 0x1000 bytes at the offset', () => {
    const form = new Form1();
    const [a, b] = pair();
    expect(form.SectorDiffers(a, b, 0x5000)).toBe(0);
    b[0x5fff] = 1;
    expect(form.SectorDiffers(a, b, 0x5000)).toBe(1);
    expect(form.SectorDiffers(a, b, 0x4000)).toBe(0);
    expect(form.SectorDiffers(a, b, 0x6000)).toBe(0);
  });

  it('FindAllSectorDiffs lists every differing sector, as unsigned addresses, and fills the list box', async () => {
    const form = new Form1();
    const [a, b] = pair();
    b[0x4000] = 1;
    b[0x3f000] = 1;
    b[0] = 1;
    const sectors: number[] = [];
    form.sectorListBox.Items.Add('old');
    expect(await form.FindAllSectorDiffs(a, b, sectors)).toBe(3);
    expect(sectors.slice(0, 3)).toEqual([0x90000000, 0x90004000, 0x9003f000]);
    expect(log(form)).toBe('3 Sector Differences Found\r\n');
    expect(listed(form)).toEqual(['0x90000000', '0x90004000', '0x9003F000']);
  });

  it('FindAllSectorDiffs with no differences: "0 Sector Differences Found" and an empty list', async () => {
    const form = new Form1();
    const [a, b] = pair();
    expect(await form.FindAllSectorDiffs(a, b, [])).toBe(0);
    expect(log(form)).toBe('0 Sector Differences Found\r\n');
    expect(form.sectorListBox.Items.Count).toBe(0);
  });

  it('FindLtPlusSectorDiffs puts 0x3E000 first and skips the key sector 0x4000', async () => {
    const form = new Form1();
    const [a, b] = pair();
    b[0x1000] = 1;
    b[0x4000] = 1;
    b[0x3e000] = 1;
    b[0x3f000] = 1;
    const sectors: number[] = [];
    expect(await form.FindLtPlusSectorDiffs(a, b, sectors)).toBe(3);
    expect(sectors.slice(0, 3)).toEqual([0x9003e000, 0x90001000, 0x9003f000]);
    expect(listed(form)).toEqual(['0x9003E000', '0x90001000', '0x9003F000']);
    expect(log(form)).toBe('3 Sector Differences Found\r\n');
  });

  it('FindLtPlusSectorDiffs lists 0x3E000 once, and not at all when it matches', async () => {
    const form = new Form1();
    const [a, b] = pair();
    b[0x3e000] = 1;
    const sectors: number[] = [];
    expect(await form.FindLtPlusSectorDiffs(a, b, sectors)).toBe(1);
    expect(sectors[0]).toBe(0x9003e000);
    b[0x3e000] = 0;
    b[0x7000] = 1;
    expect(await form.FindLtPlusSectorDiffs(a, b, sectors)).toBe(1);
    expect(sectors[0]).toBe(0x90007000);
  });

  it('FindRestoreSectorDiffs starts at 0x6000, skips five sectors, and appends them in its own order', async () => {
    const form = new Form1();
    const [a, b] = pair();
    for (const at of [
      0x0000, 0x1000, 0x3000, 0x5000, 0x6000, 0x1d000, 0x24000, 0x25000, 0x3e000, 0x3f000, 0x7000,
    ])
      b[at] = 1;
    const sectors: number[] = [];
    expect(await form.FindRestoreSectorDiffs(a, b, sectors)).toBe(9);
    // 0x0000 and 0x1000 are below 0x6000 and never looked at.
    expect(sectors.slice(0, 9)).toEqual([
      0x90006000, 0x90007000, 0x9003e000, 0x90003000, 0x9001d000, 0x90024000, 0x90025000, 0x9003f000,
      0x90005000,
    ]);
    expect(log(form)).toBe('9 Sector Differences Found\r\n');
    expect(listed(form)[3]).toBe('0x90003000');
  });

  it('FindFreeFlashSectorDiffs asks about the key sector (default No) and lists it on Yes', async () => {
    const [a, b] = pair();
    b[0x4000] = 1;
    b[0x8000] = 1;
    const no = stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    const sectors: number[] = [];
    expect(await form.FindFreeFlashSectorDiffs(a, b, sectors)).toBe(1);
    expect(no).toEqual([
      {
        text: 'Key Sector shows differences, Do you want to sector 0x90004000 in the list for flashing?',
        caption: 'Free Flash Firmware',
      },
    ]);
    expect(sectors[0]).toBe(0x90008000);
    vi.restoreAllMocks();
    stubMessageBoxes(() => DialogResult.Yes);
    expect(await form.FindFreeFlashSectorDiffs(a, b, sectors)).toBe(2);
    expect(sectors.slice(0, 2)).toEqual([0x90004000, 0x90008000]);
    expect(listed(form)).toEqual(['0x90004000', '0x90008000']);
  });

  it('FindFreeFlashSectorDiffs does not ask when the key sector matches', async () => {
    const [a, b] = pair();
    b[0x2000] = 1;
    const boxes = stubMessageBoxes();
    expect(await new Form1().FindFreeFlashSectorDiffs(a, b, [])).toBe(1);
    expect(boxes).toEqual([]);
  });
});

// -----------------------------------------------------------------------------------------------------

describe('SaveAndLoadHitachiDump', () => {
  function folderForm(dir: SaveDir): Form1 {
    const form = new Form1();
    form.workingFolder = dir as unknown as FileSystemDirectoryHandle;
    form.workingFolderPath = 'D:\\Backups\\Job';
    form.hasBackupFolder = true;
    form.slotData[2]!.image.fill(0x11);
    vi.spyOn(form, 'LoadFirmwareBuffer').mockResolvedValue(1);
    return form;
  }

  it('saves Hit-OFW.bin in the working folder and loads it to the Source whatever the slot (bug 18)', async () => {
    const dir = new SaveDir();
    const form = folderForm(dir);
    await form.SaveAndLoadHitachiDump(1);
    expect(dir.files.get('Hit-OFW.bin')!).toEqual(new Uint8Array(0x40000).fill(0x11));
    expect(log(form)).toBe('\r\nHitachi-On Dump file saved to D:\\Backups\\Job\\Hit-OFW.bin\r\n');
    expect(vi.mocked(form.LoadFirmwareBuffer).mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['D:\\Backups\\Job\\Hit-OFW.bin', 0],
    ]);
  });

  it('numbers the next saves Hit-OFW_1.bin, Hit-OFW_2.bin', async () => {
    const dir = new SaveDir();
    dir.files.set('Hit-OFW.bin', new Uint8Array(1));
    const form = folderForm(dir);
    await form.SaveAndLoadHitachiDump(0);
    expect(dir.files.get('Hit-OFW_1.bin')!.length).toBe(0x40000);
    expect(log(form)).toContain('saved to D:\\Backups\\Job\\Hit-OFW_1.bin\r\n');
    await form.SaveAndLoadHitachiDump(0);
    expect(dir.files.has('Hit-OFW_2.bin')).toBe(true);
  });

  it('with Hit-OFW.bin to Hit-OFW_8.bin taken it falls to the save dialog', async () => {
    const dir = new SaveDir();
    dir.files.set('Hit-OFW.bin', new Uint8Array(1));
    for (let n = 1; n < 9; n++) dir.files.set(`Hit-OFW_${n}.bin`, new Uint8Array(1));
    const form = folderForm(dir);
    const saved = usePicker();
    await form.SaveAndLoadHitachiDump(1);
    expect(dir.files.has('Hit-OFW_9.bin')).toBe(false);
    expect([...saved.keys()]).toEqual(['Hit-OFW.bin']);
    expect(vi.mocked(form.LoadFirmwareBuffer).mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['Hit-OFW.bin', 1],
    ]);
  });

  it('with no working folder the save dialog gets the file, and the buffer is loaded to the slot', async () => {
    const form = new Form1();
    form.slotData[2]!.image.fill(0x22);
    vi.spyOn(form, 'LoadFirmwareBuffer').mockResolvedValue(1);
    const saved = usePicker();
    await form.SaveAndLoadHitachiDump(1);
    expect(saved.get('Hit-OFW.bin')).toEqual(new Uint8Array(0x40000).fill(0x22));
    expect(log(form)).toBe('\r\nHitachi Dump file saved to Hit-OFW.bin\r\n');
    expect(vi.mocked(form.LoadFirmwareBuffer).mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['Hit-OFW.bin', 1],
    ]);
  });

  it('a cancelled dialog loads the buffer with an empty path', async () => {
    const form = new Form1();
    vi.spyOn(form, 'LoadFirmwareBuffer').mockResolvedValue(1);
    // No showSaveFilePicker: the dialog returns Cancel.
    await form.SaveAndLoadHitachiDump(0);
    expect(vi.mocked(form.LoadFirmwareBuffer).mock.calls.map((c) => [c[0], c[1]])).toEqual([['', 0]]);
  });

  it('a file the dialog gave that can\'t be written: the "Can\'t open file" box and nothing is loaded', async () => {
    const form = new Form1();
    vi.spyOn(form, 'LoadFirmwareBuffer').mockResolvedValue(1);
    const boxes = stubMessageBoxes();
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: () => Promise.resolve({ name: 'x.bin', createWritable: () => Promise.reject(new Error('no')) }),
    });
    await form.SaveAndLoadHitachiDump(0);
    expect(boxes).toEqual([{ text: 'x.bin', caption: "Can't open file" }]);
    expect(form.LoadFirmwareBuffer).not.toHaveBeenCalled();
  });

  it('LoadHitachiDumpToSource saves, then logs "Loading Hitachi Dump to Source Buffer"', async () => {
    const form = new Form1();
    vi.spyOn(form, 'LoadFirmwareBuffer').mockResolvedValue(1);
    usePicker();
    await form.LoadHitachiDumpToSource();
    expect(log(form)).toContain('Loading Hitachi Dump to Source Buffer\r\n');
    expect(log(form).endsWith('Loading Hitachi Dump to Source Buffer\r\n')).toBe(true);
    expect(vi.mocked(form.LoadFirmwareBuffer).mock.calls[0]![1]).toBe(0);
  });
});

/** A save picker that hands out files in memory. */
function usePicker(): Map<string, Uint8Array> {
  const saved = new Map<string, Uint8Array>();
  Object.defineProperty(window, 'showSaveFilePicker', {
    configurable: true,
    value: (options: { suggestedName: string }) =>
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
  });
  return saved;
}

// -----------------------------------------------------------------------------------------------------

/** JungleFlasher's revision checksum, stored checksum, log line, the box's revision, the file and its MD5. */
const LT_PLUS: [number, number, string, string, string, string][] = [
  [
    0x2f0d9d76,
    0x0c78d10d,
    'Drive is Stock, rev 0032',
    '0032',
    'LTPlus-32-2.0.bin',
    'b0967f0c91d94983bdc491b584376164',
  ],
  [
    0x1f90d17e,
    0x101594d5,
    'Drive is Stock, rev 0036',
    '0036',
    'LTPlus-36-2.0.bin',
    'a7417f533673b4378d5899aa2703f80e',
  ],
  [
    0x673151c9,
    0x21a5cf5e,
    'Drive is Stock, rev 0040',
    '0036',
    'LTPlus-40-2.0.bin',
    'dbc02297fe8416c10d722e8febef3529',
  ],
  [
    0xfc84038c,
    0xdf4b94ec,
    'Drive is Stock, rev 0046',
    '0040',
    'LTPlus-46-2.0.bin',
    '7b4277d66791adefca382dda7776c3fb',
  ],
  [
    0x010c5fd1,
    0x33681cb6,
    'Drive is Stock, rev 0047',
    '0047',
    'LTPlus-47-2.0.bin',
    'd0aa72da4a0663ba90dcd464ba70417f',
  ],
  [
    0xb2ce9a7e,
    0x7f153102,
    'Drive is Stock, rev 0058',
    '0058',
    'LTPlus-58-2.0.bin',
    '3a5b12f9570dea10d5fcceab8f866777',
  ],
  [
    0x0f14e0c6,
    0x671788b9,
    'Drive is Stock, rev 0059',
    '0059',
    'LTPlus-59-2.0.bin',
    'eddd064142a0fc770bc6077e49de9791',
  ],
  [
    0x2df679d5,
    0xda7f6caa,
    'Drive is Stock, rev 0078',
    '0078',
    'LTPlus-78-4b00-3.0.bin',
    '8def3de4f7b43c49d5e2c70bbd7ca02f',
  ],
  [
    0x9fc72e42,
    0x16345fb6,
    'Drive is Stock, rev 0078',
    '0078',
    'LTPlus-78-4c30-3.0.bin',
    '234f01b84a4c1114082e94ebacf856d5',
  ],
  [
    0xc098682c,
    0x252bd54a,
    'Drive is Stock, rev 0078',
    '0078',
    'LTPlus-78-4d20-3.0.bin',
    '56633315e7ad292781dde92b9502682c',
  ],
  [
    0x5857b477,
    0x6d957603,
    'Drive is Stock, rev 0078',
    '0078',
    'LTPlus-78-4e10-3.0.bin',
    '5851cf7254417842aa99e8fbdf741a29',
  ],
  [
    0xa068c006,
    0x657c07e1,
    'Drive is Stock, rev 0079',
    '0079',
    'LTPlus-79-4b00-3.0.bin',
    'ca7d8743b2574f99121791ee3e09d3ed',
  ],
  [
    0x30579292,
    0x2688ed20,
    'LTPlus is Stock, rev 0079',
    '0079',
    'LTPlus-79-4c30-3.0.bin',
    'ba28a150680f636fbde8e493def1a51c',
  ],
  [
    0x3c24a460,
    0xac7f040c,
    'Drive is Stock, rev 0079',
    '0079',
    'LTPlus-79-4d20-3.0.bin',
    'a10b48a812341119e1b7b926151ce3d1',
  ],
  [
    0xcac9faa7,
    0x034d6c96,
    'Drive is Stock, rev 0079',
    '0079',
    'LTPlus-79-4e10-3.0.bin',
    'f746451ff81bbf8546449223f9e88a10',
  ],
];

/** The revision checksum, the log line, the file and its MD5 of AutoLoadStockFirmware. */
const STOCK: [number, string, string, string][] = [
  [0x2f0d9d76, 'Drive is rev 0032', 'orig32.bin', '058074454a168a18129d44c4b504ae51'],
  [0x1f90d17e, 'Drive is rev 0036', 'orig36.bin', '0de3e5f4a183ccad27b88c484770511e'],
  [0x673151c9, 'Drive is rev 0040', 'orig40.bin', 'c7ed7f4594262037abfc1dafd2319e02'],
  [0xfc84038c, 'Drive is rev 0046', 'orig46.bin', '8d6a1b95ca4ec5862be291446264aae7'],
  [0x010c5fd1, 'Drive is rev 0047', 'orig47.bin', 'a784664c1e38cb928014c60aa0ddbf9e'],
  [0xb2ce9a7e, 'Drive is rev 0058', 'orig58.bin', '6c4fb9606c3594e061b09cb90629c149'],
  [0x0f14e0c6, 'Drive is rev 0059', 'orig59.bin', '8788995e164450f026f7bc0ac828e353'],
  [0x2df679d5, 'Drive is rev 0078-4B00', 'orig78-4b00.bin', '8b77fdc3478e8491da7b84a5225fd5d3'],
  [0x9fc72e42, 'Drive is rev 0078-4C30', 'orig78-4c30.bin', '35cf4723847cdcb3e0fec8ec983058b5'],
  [0xc098682c, 'Drive is rev 0078-4D20', 'orig78-4d20.bin', 'ec14386c45bcb8f2915a122c0b84ca73'],
  [0x5857b477, 'Drive is rev 0078-4E10', 'orig78-4e10.bin', '7446249cfbd63642632e2481e0dc7b7d'],
  [0xa068c006, 'Drive is rev 0079-4B00', 'orig79-4b00.bin', 'bb08e540dcabb44cb15551d10e6a4b03'],
  [0x30579292, 'Drive is rev 0079-4C30', 'orig79-4c30.bin', '53f8bb9c57b2e1f3d643adfe6fa3ff30'],
  [0x3c24a460, 'Drive is rev 0079-4D20', 'orig79-4d20.bin', 'df7bcaa6c29063e3da95800d7694d5d9'],
  [0xcac9faa7, 'Drive is rev 0079-4E10', 'orig79-4e10.bin', 'a61fa8b34dfe21531d1428346d68149d'],
];

function autoForm(dir: FakeDir | null): Form1 {
  const form = new Form1();
  if (dir) {
    form.workingFolder = dir.handle;
    form.workingFolderPath = 'D:\\Backups\\Job';
    form.hasBackupFolder = true;
  }
  vi.spyOn(form, 'LoadFirmwareFile').mockResolvedValue(1);
  return form;
}

describe('AutoLoadLtPlusFirmware', () => {
  it.each(LT_PLUS)(
    'rev %#: a missing file is "Can\'t open file" with its path',
    async (rev, sum, line, _box, file) => {
      void line;
      const boxes = stubMessageBoxes();
      const form = autoForm(new FakeDir());
      expect(await form.AutoLoadLtPlusFirmware(rev, sum)).toBe(1);
      expect(boxes).toEqual([
        { text: `Can't open file D:\\Backups\\Job\\firmware\\${file}`, caption: 'Auto-Load LT-Plus' },
      ]);
      expect(log(form)).toBe(`\r\n${line}\r\n`);
    },
  );

  it.each(LT_PLUS)('rev %#: a file with another MD5 is refused', async (rev, sum, _line, _box, file) => {
    const boxes = stubMessageBoxes();
    const dir = new FakeDir();
    dir.addDir('firmware').addFile(file, new Uint8Array(0x40000).fill(7));
    const form = autoForm(dir);
    expect(await form.AutoLoadLtPlusFirmware(rev, sum)).toBe(1);
    expect(boxes).toEqual([{ text: 'LT-Plus file failed MD5 hash check!', caption: 'Flash LT-Plus' }]);
    expect(form.LoadFirmwareFile).not.toHaveBeenCalled();
  });

  it.each(LT_PLUS)(
    'rev %#: a stored checksum that is not stock is the "Non-Stock" box',
    async (rev, sum, _line, box) => {
      const boxes = stubMessageBoxes();
      const form = autoForm(new FakeDir());
      expect(await form.AutoLoadLtPlusFirmware(rev, sum ^ 1)).toBe(1);
      expect(boxes).toEqual([
        {
          text: `Drive is Non-Stock rev ${box} But Master Checksum is not Set\nUse Fix Checksum to set Master Checksum, then\nUse Restore Firmware to Restore to Stock!`,
          caption: 'Non-Stock f/w',
        },
      ]);
      expect(log(form)).toBe('');
    },
  );

  it('an unknown revision returns 1 without a word', async () => {
    const boxes = stubMessageBoxes();
    const form = autoForm(new FakeDir());
    expect(await form.AutoLoadLtPlusFirmware(0x12345678, 0)).toBe(1);
    expect(boxes).toEqual([]);
    expect(log(form)).toBe('');
  });

  it('with no working folder the path is the relative one', async () => {
    const boxes = stubMessageBoxes();
    const form = autoForm(null);
    expect(await form.AutoLoadLtPlusFirmware(0x2f0d9d76, 0x0c78d10d)).toBe(1);
    expect(boxes[0]!.text).toBe("Can't open file firmware\\LTPlus-32-2.0.bin");
  });

  it('finds the file whatever its case (here refused by its MD5, so it was opened)', async () => {
    // A file whose MD5 equals JungleFlasher's can't be built; the check is made on the hash function's side.
    const bytes = new Uint8Array(0x40000).fill(7);
    const real = LT_PLUS[0]!;
    const dir = new FakeDir();
    dir.addDir('firmware').addFile(real[4].toUpperCase(), bytes);
    const boxes = stubMessageBoxes();
    const form = autoForm(dir);
    // The name is found by its other case (the box is the MD5's, so the file was opened).
    expect(await form.AutoLoadLtPlusFirmware(real[0], real[1])).toBe(1);
    expect(boxes.map((b) => b.caption)).toEqual(['Flash LT-Plus']);
    expect(getHashFromBuffer(bytes, bytes.length)).not.toBe(real[5]);
  });
});

describe('AutoLoadStockFirmware', () => {
  it.each(STOCK)('rev %#: a missing file is "Can\'t open file" with its path', async (rev, line, file) => {
    const boxes = stubMessageBoxes();
    const form = autoForm(new FakeDir());
    expect(await form.AutoLoadStockFirmware(rev)).toBe(1);
    expect(boxes).toEqual([
      { text: `Can't open file D:\\Backups\\Job\\firmware\\${file}`, caption: 'Auto-Load Stock f/w' },
    ]);
    expect(log(form)).toBe(`\r\n${line}\r\n`);
  });

  it.each(STOCK)('rev %#: a file with another MD5 is refused', async (rev, _line, file) => {
    const boxes = stubMessageBoxes();
    const dir = new FakeDir();
    dir.addDir('firmware').addFile(file, new Uint8Array(0x40000).fill(7));
    const form = autoForm(dir);
    expect(await form.AutoLoadStockFirmware(rev)).toBe(1);
    expect(boxes).toEqual([{ text: 'Orig bin file failed MD5 hash check!', caption: 'Restore Firmware' }]);
    expect(form.LoadFirmwareFile).not.toHaveBeenCalled();
  });

  it('an unknown revision logs "Drive rev undetermined, Aborting!" and returns 1', async () => {
    const boxes = stubMessageBoxes();
    const form = autoForm(new FakeDir());
    expect(await form.AutoLoadStockFirmware(0x12345678)).toBe(1);
    expect(boxes).toEqual([]);
    expect(log(form)).toBe('\r\nDrive rev undetermined, Aborting!\r\n');
  });
});

// The real images (JF_HITACHI_FW, default ../ixtreme-hitachi/build): skipped where the folder is absent. Only
// hashes are compared; no image byte is printed.
const imageDir = resolve(process.env.JF_HITACHI_FW ?? '../ixtreme-hitachi/build');
describe.skipIf(!existsSync(imageDir))('the real images (JF_HITACHI_FW)', () => {
  function realFolder(names: string[]): FakeDir {
    const dir = new FakeDir();
    const firmware = dir.addDir('firmware');
    for (const name of names) firmware.addFile(name, new Uint8Array(readFileSync(resolve(imageDir, name))));
    return dir;
  }

  it.each(LT_PLUS)(
    'LT-Plus rev %#: %s is accepted and loaded as the Target',
    async (rev, sum, line, _box, file, md5) => {
      const dir = realFolder([file]);
      const boxes = stubMessageBoxes();
      const form = autoForm(dir);
      expect(await form.AutoLoadLtPlusFirmware(rev, sum)).toBe(0);
      expect(boxes).toEqual([]);
      expect(log(form)).toBe(`\r\n${line}\r\nAuto-`);
      const call = vi.mocked(form.LoadFirmwareFile).mock.calls[0]!;
      expect(call[1]).toBe(1);
      const bytes = new Uint8Array(await call[0].arrayBuffer());
      expect(getHashFromBuffer(bytes, bytes.length)).toBe(md5);
    },
  );

  it.each(STOCK)('stock rev %#: %s is accepted and loaded as the Target', async (rev, line, file, md5) => {
    const dir = realFolder([file]);
    const boxes = stubMessageBoxes();
    const form = autoForm(dir);
    expect(await form.AutoLoadStockFirmware(rev)).toBe(0);
    expect(boxes).toEqual([]);
    expect(log(form)).toBe(`\r\n${line}\r\nAuto-`);
    const call = vi.mocked(form.LoadFirmwareFile).mock.calls[0]!;
    const bytes = new Uint8Array(await call[0].arrayBuffer());
    expect(getHashFromBuffer(bytes, bytes.length)).toBe(md5);
  });
});

// -----------------------------------------------------------------------------------------------------

describe('DumpHitachiFlash', () => {
  it('dispatches RAM Upload in Port I/O, and Classic (method 0) falls to "return 1"', async () => {
    const form = hitachiForm(79, 0);
    expect(await form.DumpHitachiFlash(0, 1, 0x1000, 1)).toBe(1);
    expect(sent.calls).toEqual([]);
    form.hitachiTransferMethod = 1;
    expect(await form.DumpHitachiFlash(0, 1, 0x1000, 1)).toBe(0);
    expect(sent.calls.map((c) => c.kind)).toEqual(['out', 'in']);
  });

  it('the WinAPI branches and the unreachable Port I/O methods return 1 and send nothing', async () => {
    const form = hitachiForm();
    for (const [method, access] of [
      [1, 0],
      [2, 0],
      [3, 0],
      [2, 1],
      [3, 1],
    ] as const) {
      form.hitachiTransferMethod = method;
      form.hitachiAccessMethod = access;
      expect(await form.DumpHitachiFlash(0, 1, 0x1000, 1)).toBe(1);
      expect(await form.FlashHitachiSector(new Uint8Array(0x40000), 0x90000000, 0x1000)).toBe(1);
    }
    expect(sent.calls).toEqual([]);
  });
});

describe('DumpHitachiFlashClassicPortIo', () => {
  it('sends E7 HIT 01 with the address and the size, and collects the blocks into Source-side slot 2', async () => {
    const form = hitachiForm();
    sent.reply = (index, buf, total) => buf.fill(index + 1, 0, total);
    expect(await form.DumpHitachiFlashClassicPortIo(0, 3, 0x8000, 100)).toBe(0);
    expect(sent.calls.map((c) => [c.kind, c.dev, c.total])).toEqual([
      ['in', 0, 0x8000],
      ['in', 0, 0x8000],
      ['in', 0, 0x8000],
    ]);
    expect(sent.calls.map((c) => c.cdb)).toEqual([
      [0xe7, 0x48, 0x49, 0x54, 1, 0, 0, 0, 0, 0, 0x80, 0],
      [0xe7, 0x48, 0x49, 0x54, 1, 0, 0, 0, 0x80, 0, 0x80, 0],
      [0xe7, 0x48, 0x49, 0x54, 1, 0, 0, 1, 0, 0, 0x80, 0],
    ]);
    const image = form.slotData[2]!.image;
    expect(image[0]).toBe(1);
    expect(image[0x8000]).toBe(2);
    expect(image[0x10000]).toBe(3);
    expect(image[0x18000]).toBe(0);
    expect(log(form)).toBe('.');
  });

  it('logs a dot every dotEvery blocks, by the block number', async () => {
    const form = hitachiForm();
    expect(await form.DumpHitachiFlashClassicPortIo(0, 8, 0x1000, 4)).toBe(0);
    expect(log(form)).toBe('..'); // blocks 0 and 4
  });

  it('a slave drive (0xB0) is device 0x10', async () => {
    const form = hitachiForm();
    form.channelList[0]!.drive = 0xb0;
    await form.DumpHitachiFlashClassicPortIo(0, 1, 0x1000, 1);
    expect(sent.calls[0]!.dev).toBe(0x10);
  });

  it('a failed read: "Classic Dump Failed" and 1, the image untouched', async () => {
    const form = hitachiForm();
    form.slotData[2]!.image.fill(0x33);
    sent.failAt = 1;
    expect(await form.DumpHitachiFlashClassicPortIo(0, 4, 0x1000, 1000)).toBe(1);
    expect(log(form)).toBe('.Classic Dump Failed\r\n');
    expect(form.slotData[2]!.image[0]).toBe(0x33);
    expect(sent.calls.length).toBe(2);
  });

  it('with no port it returns 0 and does nothing (bug 18)', async () => {
    const form = new Form1();
    expect(await form.DumpHitachiFlashClassicPortIo(0, 4, 0x1000, 1)).toBe(0);
    expect(sent.calls).toEqual([]);
  });
});

describe('DumpHitachiFlashRamUploadPortIo', () => {
  const routines: [number, Uint8Array][] = [
    [32, hitachiRead32_n],
    [36, hitachiRead36_i],
    [47, hitachiRead47_p],
    [59, hitachiRead59_w],
    [79, hitachiRead79],
  ];

  it.each(routines)(
    'rev %i: uploads its routine patched with the size, the address and a checksum, then executes',
    async (revision, table) => {
      const form = hitachiForm(revision);
      expect(await form.DumpHitachiFlashRamUploadPortIo(2, 2, 0x8000, 1000)).toBe(0);
      expect(sent.calls.map((c) => c.kind)).toEqual(['out', 'in', 'out', 'in']);
      const first = sent.calls[0]!;
      expect(first.cdb).toEqual([0xe7, 0x48, 0x49, 0x54, 0x3b, 6, 0, 0, 0, 0, 0x01, 0x80]);
      expect(first.total).toBe(0x180);
      const code = first.data!;
      expect(code.length).toBe(0x180);
      expect(u32(code, 2)).toBe(0x8000);
      expect(u32(code, 11)).toBe(0x10000); // block 2 of 0x8000
      // The rest is the table's, except the two patched fields and the checksum in the last two bytes.
      for (let i = 0; i < 0x17e; i++) {
        if ((i >= 2 && i < 6) || (i >= 11 && i < 15)) continue;
        expect(code[i]).toBe(table[i]);
      }
      expect((sum16(code, 0x17e) + (code[0x17e]! | (code[0x17f]! << 8))) & 0xffff).toBe(0);
      expect(sent.calls[1]!.cdb).toEqual([0xe7, 0x48, 0x49, 0x54, 0x3b, 7, 0, 0, 0, 0, 0, 1]);
      expect(sent.calls[1]!.total).toBe(0x8000);
      // The second upload is the first 20 bytes only, patched for block 3, with its own checksum at 18..19.
      const second = sent.calls[2]!;
      expect(second.cdb).toEqual([0xe7, 0x48, 0x49, 0x54, 0x3b, 6, 0, 0, 0, 0, 0, 20]);
      expect(second.total).toBe(20);
      expect(u32(second.data!, 11)).toBe(0x18000);
      expect((sum16(second.data!, 18) + (second.data![18]! | (second.data![19]! << 8))) & 0xffff).toBe(0);
      expect(
        second.data!.slice(0, 18).every((b, i) => (i >= 2 && i < 6) || (i >= 11 && i < 15) || b === table[i]),
      ).toBe(true);
    },
  );

  it('the data-in of `size` bytes fills the image block by block', async () => {
    const form = hitachiForm(47);
    sent.reply = (index, buf, total) => buf.fill(0x10 + index, 0, total);
    expect(await form.DumpHitachiFlashRamUploadPortIo(0, 2, 0x8000, 1000)).toBe(0);
    const image = form.slotData[2]!.image;
    expect(image[0]).toBe(0x10);
    expect(image[0x7fff]).toBe(0x10);
    expect(image[0x8000]).toBe(0x11);
    expect(image[0xffff]).toBe(0x11);
  });

  it('a failed upload: "Ram Upload - Upload Failed"; a failed execute: "Ram Upload - Execute Failed"', async () => {
    const form = hitachiForm(79);
    sent.failAt = 0;
    expect(await form.DumpHitachiFlashRamUploadPortIo(0, 2, 0x1000, 1000)).toBe(1);
    expect(log(form)).toBe('Ram Upload - Upload Failed\r\n');
    const other = hitachiForm(79);
    sent.calls.length = 0;
    sent.failAt = 1;
    expect(await other.DumpHitachiFlashRamUploadPortIo(0, 2, 0x1000, 1000)).toBe(1);
    expect(log(other)).toBe('Ram Upload - Execute Failed\r\n');
  });

  it("an unknown revision uploads a zero-filled routine (the original's is uninitialised)", async () => {
    const form = hitachiForm(0);
    expect(await form.DumpHitachiFlashRamUploadPortIo(0, 1, 0x1000, 1000)).toBe(0);
    const code = sent.calls[0]!.data!;
    expect(u32(code, 2)).toBe(0x1000);
    expect(code[100]).toBe(0);
  });
});

describe('FlashHitachiSectorRamUploadPortIo', () => {
  const image = (): Uint8Array => {
    const bytes = new Uint8Array(0x40000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7 + (i >> 8)) & 0xff;
    return bytes;
  };

  it.each([
    [79, 0xf1],
    [59, 0xdd],
    [47, 0xd9],
    [36, 0xd1],
    [32, 0xd5],
  ])(
    'rev %i: the upload is header, code 1, code 2, the sector and a checksum; then 3B 07',
    async (revision, tag) => {
      const form = hitachiForm(revision);
      const img = image();
      expect(await form.FlashHitachiSectorRamUploadPortIo(img, 0x9003e000, 0x1000)).toBe(0);
      expect(log(form)).toBe('Flashing Sector 9003E000\r\n');
      expect(sent.calls.map((c) => c.kind)).toEqual(['out', 'none']);
      const up = sent.calls[0]!;
      expect(up.total).toBe(0x1888);
      expect(up.cdb).toEqual([0xe7, 0x48, 0x49, 0x54, 0x3b, 6, 0, 0, 0, 0, 0x18, 0x88]);
      const buf = up.data!;
      expect(u32(buf, 8)).toBe(0x9003e000);
      expect(u32(buf, 30)).toBe(0x9003e000);
      expect(u32(buf, 48)).toBe(0x1000);
      expect(buf[64]).toBe(tag);
      // Everything else of the header is the table's.
      for (let i = 0; i < 74; i++) {
        if ([8, 9, 10, 11, 30, 31, 32, 33, 48, 49, 50, 51, 64].includes(i)) continue;
        expect(buf[i]).toBe(hitachiFlashHeader_v[i]);
      }
      expect(buf.slice(74, 74 + 0x470)).toEqual(Array.from(hitachiFlashCode1_y));
      expect(buf.slice(0x4ba, 0x4ba + 0x3cc)).toEqual(Array.from(hitachiFlashCode2_ei));
      expect(buf.slice(0x886, 0x886 + 0x1000)).toEqual(Array.from(img.subarray(0x3e000, 0x3f000)));
      expect((sum16(buf, 0x1886) + (buf[0x1886]! | (buf[0x1887]! << 8))) & 0xffff).toBe(0);
      expect(sent.calls[1]!.cdb).toEqual([0xe7, 0x48, 0x49, 0x54, 0x3b, 7, 0, 0, 0, 0, 0, 1]);
    },
  );

  it('the shared header table is not changed (bug 17: the port patches a copy)', async () => {
    const before = Array.from(hitachiFlashHeader_v);
    await hitachiForm(79).FlashHitachiSectorRamUploadPortIo(image(), 0x90001000, 0x1000);
    expect(Array.from(hitachiFlashHeader_v)).toEqual(before);
  });

  it('the total is len + 0x888 rounded up to a multiple of 4', async () => {
    const form = hitachiForm(59);
    await form.FlashHitachiSectorRamUploadPortIo(image(), 0x90002000, 0x1001);
    expect(sent.calls[0]!.total).toBe(0x1889 + 3);
    expect(sent.calls[0]!.cdb.slice(10)).toEqual([0x18, 0x8c]);
    expect(u32(sent.calls[0]!.data!, 48)).toBe(0x1001);
    // The sector is read from image + (addr - 0x90000000); the bytes after it are zero.
    expect(sent.calls[0]!.data!.slice(0x886, 0x886 + 0x1001)).toEqual(
      Array.from(image().subarray(0x2000, 0x3001)),
    );
  });

  it('a failed upload: "Ram Upload Dump Failed"; a failed execute: "Flash Code Execute Failed!"', async () => {
    const form = hitachiForm();
    sent.failAt = 0;
    expect(await form.FlashHitachiSectorRamUploadPortIo(image(), 0x90000000, 0x1000)).toBe(1);
    expect(log(form)).toBe('Flashing Sector 90000000\r\nRam Upload Dump Failed\r\n');
    const other = hitachiForm();
    sent.calls.length = 0;
    sent.failAt = 1;
    expect(await other.FlashHitachiSectorRamUploadPortIo(image(), 0x90000000, 0x1000)).toBe(1);
    expect(log(other)).toBe('Flashing Sector 90000000\r\nFlash Code Execute Failed!\r\n');
  });

  it('FlashHitachiSector dispatches RAM Upload in Port I/O and returns its result', async () => {
    const form = hitachiForm();
    expect(await form.FlashHitachiSector(image(), 0x90005000, 0x1000)).toBe(0);
    expect(sent.calls.map((c) => c.kind)).toEqual(['out', 'none']);
    sent.failAt = 2;
    expect(await form.FlashHitachiSector(image(), 0x90005000, 0x1000)).toBe(1);
  });

  it('with no port it returns 0 and does nothing (bug 18)', async () => {
    const form = new Form1();
    form.hitachiTransferMethod = 1;
    expect(await form.FlashHitachiSectorRamUploadPortIo(image(), 0x90000000, 0x1000)).toBe(0);
    expect(sent.calls).toEqual([]);
  });
});
