// @vitest-environment happy-dom

// FirmwareTool 32 for Hitachi images (phase 7d): ParseFirmwareImage's type 2 branch for each of the 15 models, the
// checksums, the encrypted image, the spoof, ApplyTargetInfoToImage, CopySourceKeyToTarget and the save of
// Hit_CFW.bin and Hit_CFW.e.bin. The images are synthetic (filler plus the markers the parser looks for); the last
// describe parses JungleFlasher's real GDR3120L images when the folder is there (JF_HITACHI_FW, default
// ../ixtreme-hitachi/build) and prints nothing of them.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { DecryptHitachiFirmware, EncryptHitachiFirmware } from '../../src/crypto/hitachi';
import {
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import { FormatHexDump } from '../../src/firmware/format';
import { cString } from '../../src/firmware/slot';
import { encHitachi } from '../../src/firmware/signatures';
import { FakeDir, FakeFile } from './fakeFolder';
import { stubMessageBoxes } from './helpers';
import { fileOf, filler, IMAGE_SIZE, keyHexText, patternKey } from './firmwareImages';

const savePicker = vi.hoisted(() => ({ results: [] as unknown[], calls: [] as unknown[] }));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  saveFileDialog: (options: unknown) => {
    savePicker.calls.push(options);
    return Promise.resolve(savePicker.results.shift() ?? null);
  },
}));

beforeEach(() => {
  localStorage.clear();
  savePicker.results = [];
  savePicker.calls = [];
});
afterEach(() => {
  vi.restoreAllMocks();
});

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

// The 15 models, typed here from IdentifyHitachiFirmware and ParseFirmwareImage's branch: [revision checksum,
// revision text, key offset].
const MODELS: readonly (readonly [sum: number, rev: string, keyOffset: number])[] = [
  [0x2f0d9d76, '0032', 0x4f00],
  [0x1f90d17e, '0036', 0x4f00],
  [0x673151c9, '0040', 0x4f00],
  [0xfc84038c, '0046', 0x4f00],
  [0x010c5fd1, '0047', 0x4f00],
  [0xb2ce9a7e, '0058', 0x4f00],
  [0x0f14e0c6, '0059', 0x4f00],
  [0x2df679d5, '0078', 0x4b00],
  [0x9fc72e42, '0078', 0x4c30],
  [0xc098682c, '0078', 0x4d20],
  [0x5857b477, '0078', 0x4e10],
  [0xa068c006, '0079', 0x4b00],
  [0x30579292, '0079', 0x4c30],
  [0x3c24a460, '0079', 0x4d20],
  [0xcac9faa7, '0079', 0x4e10],
];
const osigOf = (model: number): string => 'HL-DT-STDVD-ROM GDR3120L' + MODELS[model - 1]![1];

/** The original's checksum loop, written again: the words from `from` to `to` each added a round late. */
function loopSum(image: Uint8Array, from: number, to: number): number {
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  let word = 0;
  let sum = 0;
  for (let i = from; i < to; i += 4) {
    sum = (sum + word) >>> 0;
    word = view.getUint32(i, true);
  }
  return (0 - sum) >>> 0;
}

/** Sets the word at `from` (the first word of the summed range) so that the loop's result is `target`. */
function fixUp(image: Uint8Array, from: number, to: number, target: number): void {
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  view.setUint32(from, 0, true);
  const rest = (0 - loopSum(image, from, to)) >>> 0;
  view.setUint32(from, (((0 - target) >>> 0) - rest) >>> 0, true);
}

type Version = 'stock' | 'lt3' | 'lt2' | 'lt191' | 'lt11a' | 'lt11b' | { text: string };

interface HitachiOptions {
  model: number;
  seed?: number;
  version?: Version;
  key?: Uint8Array;
  serial?: Uint8Array;
  /** The checksum the image calculates (default a value from the model). */
  checksum?: number;
  /** True: the stored checksum word is not the calculated one. */
  badChecksum?: boolean;
  /** False: the revision checksum is left as the filler makes it (an unknown revision). */
  knownRevision?: boolean;
  omitInquiry?: boolean;
  omitIdentify?: boolean;
}

/** A 256 KB image ParseFirmwareImage reads as the given model. Never a real image: filler and the parser's markers. */
function hitachiImage(o: HitachiOptions): Uint8Array {
  const image = filler(o.seed ?? o.model);
  const [sum, , keyOffset] = MODELS[o.model - 1]!;
  const view = new DataView(image.buffer);
  image.set([5, 0x80, 0, 0x32, 0x11, 0, 0x22, 0], 0x20b2);
  if (!o.omitInquiry) {
    image.set([5, 0x80, 0, 0x32, 0x11, 0, 0x22, 0], 0x3c100);
    image.set(new TextEncoder().encode(osigOf(o.model)), 0x3c108);
  }
  if (!o.omitIdentify) image.set([0xc0, 0x85, 0, 0, 0, 0], 0x3c300);
  image.set(o.key ?? patternKey(0x40 + o.model), keyOffset);
  image.set(o.serial ?? Uint8Array.from({ length: 20 }, (_, i) => 0x30 + o.model + i), 0x4f80);
  const version = o.version ?? 'stock';
  image[0x37f0] = 0xff;
  if (typeof version === 'object') {
    image.fill(0, 0x37f0, 0x3810);
    image.set(new TextEncoder().encode(version.text), 0x37f0);
  } else if (version === 'stock') image[0x3474] = 0xff;
  else if (version === 'lt3') image[0x3474] = 0;
  else if (version === 'lt2') {
    image[0x3474] = 0x11;
    image[0x3445] = 0xfc;
  } else if (version === 'lt191') {
    image[0x3474] = 0x11;
    image[0x3445] = 0x11;
    image[0x36b0] = 0x22;
  } else {
    image[0x3474] = 0x11;
    image[0x3445] = 0x11;
    image[0x36b0] = 0xff;
    image[0x3800] = version === 'lt11a' ? 0x22 : 0xff;
  }
  if (o.knownRevision !== false) fixUp(image, 0xb000, 0x1b000, sum);
  const checksum = o.checksum ?? (0x13572468 + o.model * 0x01010101) >>> 0;
  fixUp(image, 0x6000, 0x3e800, checksum);
  view.setUint32(0x3e7fc, o.badChecksum ? (checksum ^ 1) >>> 0 : checksum, true);
  return image;
}

async function loaded(image: Uint8Array, slot: number, form = new Form1()): Promise<Form1> {
  form.slotData[slot]!.image.set(image);
  expect(await form.ParseFirmwareImage(slot)).toBe(1);
  return form;
}

describe('ParseFirmwareImage: the Hitachi GDR3120L', () => {
  it.each(MODELS.map((m, i) => [i + 1, m[1], m[2]] as const))(
    'model %i (%s, key at 0x%s) is parsed',
    async (model, rev, keyOffset) => {
      const key = patternKey(0x90 + model);
      const serial = Uint8Array.from({ length: 20 }, (_, i) => 0x41 + i);
      const image = hitachiImage({ model, key, serial, checksum: 0xa1b2c3d4 });
      const form = await loaded(image, 0);
      const slot = form.slotPointers[0]!;
      expect([slot.type, slot.subtype]).toEqual([2, model]);
      expect(cString(slot.osig)).toBe('HL-DT-STDVD-ROM GDR3120L' + rev);
      expect(slot.keyOffset).toBe(keyOffset);
      expect(same(slot.key, key)).toBe(true);
      expect(slot.serialOffset).toBe(0x4f80);
      expect(same(slot.serial.subarray(0, 20), serial)).toBe(true);
      expect(slot.fwChecksum).toBe(0xa1b2c3d4);
      expect(slot.inquiryOffset).toBe(0x3c100);
      expect(slot.identifyOffset).toBe(0x3c300);
      expect(same(slot.inquiry.subarray(0, 96), image.subarray(0x3c100, 0x3c100 + 96))).toBe(true);
      expect(same(slot.identify.subarray(0, 180), image.subarray(0x3c300, 0x3c300 + 180))).toBe(true);
      expect(cString(slot.firmwareVersion)).toBe('Stock');
      // The INQUIRY's own product string equals the osig, so there is no spoof.
      expect(slot.spoofType).toBe(0);
      expect(slot.spoofSubtype).toBe(0);
      const offset = keyOffset.toString(16).toUpperCase().padStart(4, '0');
      expect(form.logTextBox.Text).toContain('Drive key @ 0x' + offset + ' ' + keyHexText(key) + '\r\n');
      expect(form.logTextBox.Text).toContain('Firmware Osig: [HL-DT-STDVD-ROM GDR3120L' + rev + ']\r\n');
      expect(form.logTextBox.Text).toContain('Inquiry string found\r\n');
    },
  );

  it('reads the key where its revision keeps it, not at 0x4F00, for the 0078 and 0079 variants', async () => {
    const image = hitachiImage({ model: 13, key: patternKey(0x10) });
    // A different key at 0x4F00 is ignored.
    image.set(patternKey(0xe0), 0x4f00);
    const slot = (await loaded(image, 0)).slotPointers[0]!;
    expect(slot.keyOffset).toBe(0x4c30);
    expect(same(slot.key, patternKey(0x10))).toBe(true);
  });

  it('reads the version: text at 0x37F0, Stock, and the LT-Plus markers', async () => {
    const text = 'iXtreme test version 1.0';
    const cases: [Version, string][] = [
      [{ text }, text],
      ['stock', 'Stock'],
      ['lt3', 'LT-Plus 3.0 '],
      ['lt2', 'LT-Plus 2.0 '],
      ['lt191', 'LT-Plus 1.91'],
      ['lt11a', 'LT-Plus 1.1 '],
      ['lt11b', 'LT-Plus 1.1 '],
    ];
    for (const [version, expected] of cases) {
      const form = await loaded(hitachiImage({ model: 5, version }), 0);
      expect(cString(form.slotPointers[0]!.firmwareVersion)).toBe(expected);
    }
  });

  it('says "Inquiry string not found" and "Identify string not found", and fails', async () => {
    const shown = stubMessageBoxes();
    const form = new Form1();
    form.slotData[0]!.image.set(hitachiImage({ model: 3, omitInquiry: true }));
    expect(await form.ParseFirmwareImage(0)).toBe(0);
    form.slotData[0]!.image.set(hitachiImage({ model: 3, omitIdentify: true }));
    expect(await form.ParseFirmwareImage(0)).toBe(0);
    expect(shown).toEqual([
      { text: 'Inquiry string not found', caption: 'Parse Firmware' },
      { text: 'Identify string not found', caption: 'Parse Firmware' },
    ]);
  });

  it('fails an unknown revision without a box, and LoadFirmwareFile logs Parse Failed', async () => {
    const shown = stubMessageBoxes();
    const form = new Form1();
    const image = hitachiImage({ model: 2, knownRevision: false });
    expect(await form.LoadFirmwareFile(fileOf(image, 'x.bin'), 0)).toBe(0);
    expect(shown).toEqual([]);
    expect(form.logTextBox.Text).toContain('Parse Failed !\r\n\r\n');
  });

  it('IdentifyHitachiFirmware and CalculateRevisionChecksum are the revision checksum, unsigned', () => {
    const form = new Form1();
    for (let model = 1; model <= 15; model++) {
      form.slotData[2]!.image.set(hitachiImage({ model }));
      expect(form.IdentifyHitachiFirmware(2)).toBe(model);
      expect(form.CalculateRevisionChecksum(form.slotData[2]!.image)).toBe(MODELS[model - 1]![0]);
    }
    form.slotData[2]!.image.set(hitachiImage({ model: 1, knownRevision: false }));
    expect(form.IdentifyHitachiFirmware(2)).toBe(0);
  });

  it('the last word each loop reads is not in its sum', () => {
    const form = new Form1();
    const image = hitachiImage({ model: 7 });
    const before = form.CalculateRevisionChecksum(image);
    image[0x1affc]! ^= 0x55;
    expect(form.CalculateRevisionChecksum(image)).toBe(before);
    image[0x1aff8]! ^= 0x55;
    expect(form.CalculateRevisionChecksum(image)).not.toBe(before);
  });
});

describe('CalculateFirmwareChecksum', () => {
  it('logs the calculated and the stored checksum and returns the calculated one, unsigned', () => {
    const form = new Form1();
    const image = hitachiImage({ model: 4, checksum: 0xfedcba98 });
    expect(form.CalculateFirmwareChecksum(image)).toBe(0xfedcba98);
    expect(form.logTextBox.Text).toBe(
      '\r\nCalculated Checksum 0xFEDCBA98\r\nActual Checksum     0xFEDCBA98\r\n',
    );
  });

  it('shows a stored checksum that differs, and does not sum the stored word', () => {
    const form = new Form1();
    const image = hitachiImage({ model: 4, checksum: 0x80000001, badChecksum: true });
    expect(form.CalculateFirmwareChecksum(image)).toBe(0x80000001);
    expect(form.logTextBox.Text).toBe(
      '\r\nCalculated Checksum 0x80000001\r\nActual Checksum     0x80000000\r\n',
    );
    expect(loopSum(image, 0x6000, 0x3e800)).toBe(0x80000001);
  });
});

describe('an encrypted Hitachi image', () => {
  /** The first 32 bytes of the plain image are made what the cipher turns into the marker the parser looks for. */
  function encryptedImage(plain: Uint8Array): Uint8Array {
    DecryptHitachiFirmware(encHitachi, plain, 32);
    const encrypted = new Uint8Array(IMAGE_SIZE);
    EncryptHitachiFirmware(plain, encrypted, IMAGE_SIZE);
    expect(same(encrypted.subarray(0, 32), encHitachi.subarray(0, 32))).toBe(true);
    return encrypted;
  }

  it('is detected, decrypted in place and answered with 2; LoadFirmwareFile parses it again', async () => {
    stubMessageBoxes();
    const encrypted = encryptedImage(hitachiImage({ model: 9, version: 'lt3' }));
    const decrypted = new Uint8Array(IMAGE_SIZE);
    DecryptHitachiFirmware(encrypted, decrypted, IMAGE_SIZE);

    const raw = new Form1();
    raw.slotData[1]!.image.set(encrypted);
    expect(await raw.ParseFirmwareImage(1)).toBe(2);
    expect(raw.logTextBox.Text).toBe('Encrypted Hitachi f/w detected\r\nDeCrypting \r\n');
    expect(same(raw.slotData[1]!.image, decrypted)).toBe(true);
    // The original decrypts into slot 2's image and copies it back.
    expect(same(raw.slotData[2]!.image, decrypted)).toBe(true);

    const form = new Form1();
    expect(await form.LoadFirmwareFile(fileOf(encrypted, 'e.bin'), 1)).toBe(1);
    const slot = form.slotPointers[1]!;
    expect([slot.type, slot.subtype]).toEqual([2, 9]);
    expect(cString(slot.firmwareVersion)).toBe('LT-Plus 3.0 ');
    expect(form.logTextBox.Text).toContain('Encrypted Hitachi f/w detected\r\nDeCrypting \r\n');
    expect(form.logTextBox.Text).toContain('Firmware is:  LT-Plus 3.0');
    expect(same(form.slotData[1]!.image, decrypted)).toBe(true);
  });

  it('LoadFirmwareBuffer does not parse again (the original does not): result 2 carries on as success', async () => {
    stubMessageBoxes();
    const encrypted = encryptedImage(hitachiImage({ model: 2 }));
    const form = new Form1();
    expect(await form.LoadFirmwareBuffer('', 1, encrypted)).toBe(1);
    expect(form.slotPointers[1]!.type).toBe(0);
  });
});

describe('spoofing a Hitachi target from a Hitachi source', () => {
  async function pair(): Promise<Form1> {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    const source = hitachiImage({ model: 5, key: patternKey(0xa0), seed: 50, checksum: 0x11111111 });
    const target = hitachiImage({ model: 13, key: patternKey(0x20), seed: 130, checksum: 0x22222222 });
    await form.LoadFirmwareFile(fileOf(source, 'src.bin'), 0);
    await form.LoadFirmwareFile(fileOf(target, 'tgt.bin'), 1);
    form.logTextBox.Text = '';
    return form;
  }

  it('copies the key, the ID strings and the serial, and what the Target is spoofed as', async () => {
    const form = await pair();
    const source = form.slotPointers[0]!;
    const target = form.slotPointers[1]!;
    expect(await form.SpoofTargetFromSource()).toBe(1);
    expect(form.logTextBox.Text).toBe(
      'Spoofing Target\r\nDVD Key copied to target\r\nInquiry string copied to Target\r\n' +
        'Identify string copied to Target\r\n\r\n',
    );
    expect(same(target.key, patternKey(0xa0))).toBe(true);
    expect(same(target.inquiry.subarray(0, 96), source.inquiry.subarray(0, 96))).toBe(true);
    expect(same(target.identify.subarray(0, 180), source.identify.subarray(0, 180))).toBe(true);
    expect(same(target.serial.subarray(0, 20), source.serial.subarray(0, 20))).toBe(true);
    expect(cString(target.spoofOsig)).toBe('HL-DT-STDVD-ROM GDR3120L0047');
    // The Target is spoofed as the Source's own type and subtype.
    expect([target.spoofType, target.spoofSubtype]).toEqual([2, 5]);
    expect(form.isTargetSpoofed).toBe(true);
    // Its own revision is left alone.
    expect(cString(target.osig)).toBe('HL-DT-STDVD-ROM GDR3120L0079');
    expect(target.keyOffset).toBe(0x4c30);
  });

  it('ApplyTargetInfoToImage writes them into the image, and the stored checksum from the slot', async () => {
    const form = await pair();
    await form.spoofSourceToTargetButton_Click();
    const target = form.slotPointers[1]!;
    const image = form.slotData[1]!.image;
    const source = form.slotData[0]!.image;
    expect(same(image.subarray(0x3c100, 0x3c100 + 96), source.subarray(0x3c100, 0x3c100 + 96))).toBe(true);
    expect(same(image.subarray(0x3c300, 0x3c300 + 180), source.subarray(0x3c300, 0x3c300 + 180))).toBe(true);
    expect(same(image.subarray(0x4c30, 0x4c30 + 16), patternKey(0xa0))).toBe(true);
    expect(same(image.subarray(0x4f80, 0x4f80 + 20), source.subarray(0x4f80, 0x4f80 + 20))).toBe(true);
    expect(new DataView(image.buffer).getUint32(0x3e7fc, true)).toBe(0x22222222);
    // The checksum comes from the slot, as the original does it: change it and apply again.
    target.fwChecksum = 0xdeadbeef;
    form.ApplyTargetInfoToImage();
    expect([...image.subarray(0x3e7fc, 0x3e800)]).toEqual([0xef, 0xbe, 0xad, 0xde]);
    form.ShowTargetFirmwareInfo();
    expect(form.targetChecksumLabel.Text).toBe('0xDEADBEEF');
    expect(form.targetVendorLabel.Text).toBe('Hitachi');
    expect(form.targetModelLabel.Text).toBe('GDR3120L');
    expect(form.targetRevLabel.Text).toBe('0079');
    expect(form.targetSpoofOsigLabel.Text).toBe('[HL-DT-STDVD-ROM GDR3120L0047]');
    expect(form.targetSerialTextBox.Text).toBe(FormatHexDump(target.serial, 20, 0));
  });
});

describe('CopySourceKeyToTarget', () => {
  it("copies the Source's 0x4000 sector (key and serial) into the Target's image and slot, and the boxes", async () => {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    const sourceImage = hitachiImage({ model: 6, key: patternKey(0xb0), seed: 60 });
    const targetImage = hitachiImage({ model: 6, key: patternKey(0x10), seed: 61 });
    await form.LoadFirmwareFile(fileOf(sourceImage, 's.bin'), 0);
    await form.LoadFirmwareFile(fileOf(targetImage, 't.bin'), 1);
    const targetBefore = form.slotData[1]!.image.slice();
    form.CopySourceKeyToTarget();
    const target = form.slotPointers[1]!;
    const image = form.slotData[1]!.image;
    expect(same(image.subarray(0x4000, 0x5000), sourceImage.subarray(0x4000, 0x5000))).toBe(true);
    expect(same(image.subarray(0, 0x4000), targetBefore.subarray(0, 0x4000))).toBe(true);
    expect(same(image.subarray(0x5000), targetBefore.subarray(0x5000))).toBe(true);
    expect(same(target.key, patternKey(0xb0))).toBe(true);
    expect(same(target.serial.subarray(0, 20), sourceImage.subarray(0x4f80, 0x4f80 + 20))).toBe(true);
    expect(form.targetKeyTextBox.Text).toBe(keyHexText(patternKey(0xb0)));
    expect(form.advTargetKeyTextBox.Text).toBe(form.targetKeyTextBox.Text);
    expect(form.targetSerialTextBox.Text).toBe(FormatHexDump(target.serial, 20, 0));
  });
});

describe('SaveTargetFirmware for a Hitachi target', () => {
  function handle(name: string): FakeFile {
    const file = new FakeFile(name, new Uint8Array(0));
    savePicker.results.push(file);
    return file;
  }

  async function withTarget(answer: (text: string) => DialogResult): Promise<Form1> {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(hitachiImage({ model: 7 }), 'src.bin'), 0);
    await form.LoadFirmwareFile(fileOf(hitachiImage({ model: 3, seed: 33 }), 'tgt.bin'), 1);
    await form.spoofSourceToTargetButton_Click();
    form.logTextBox.Text = '';
    vi.restoreAllMocks();
    stubMessageBoxes(answer);
    return form;
  }

  it('saves Hit_CFW.bin, then offers an encrypted copy and saves Hit_CFW.e.bin as EncryptHitachiFirmware does', async () => {
    const asked: string[] = [];
    const form = await withTarget((text) => {
      asked.push(text);
      return DialogResult.Yes;
    });
    const dir = new FakeDir();
    form.hasBackupFolder = true;
    form.workingFolder = dir.handle;
    const plain = handle('Hit_CFW.bin');
    const encrypted = handle('Hit_CFW.e.bin');
    await form.SaveTarget_Click();
    const filter = 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*';
    expect(savePicker.calls).toEqual([
      { filter, fileName: 'Hit_CFW.bin', startIn: dir.handle, log: form.logTextBox },
      { filter, fileName: 'Hit_CFW.e.bin', startIn: dir.handle, log: form.logTextBox },
    ]);
    expect(asked).toEqual(['Do you wish to save an Encrypted copy?']);
    // The box: Save Target, Yes/No, Question, the second button the default.
    expect(vi.mocked(MessageBox.Show).mock.calls).toEqual([
      [
        'Do you wish to save an Encrypted copy?',
        'Save Target',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      ],
    ]);
    expect(plain.written && same(plain.written, form.slotData[1]!.image)).toBe(true);
    const expected = new Uint8Array(IMAGE_SIZE);
    EncryptHitachiFirmware(form.slotData[1]!.image, expected, IMAGE_SIZE);
    expect(encrypted.written?.length).toBe(IMAGE_SIZE);
    expect(encrypted.written && same(encrypted.written, expected)).toBe(true);
    expect(form.logTextBox.Text).toBe(
      '\r\nTarget f/w saved as: Hit_CFW.bin\r\nEnCrypted target f/w saved as: Hit_CFW.e.bin\r\n',
    );
    expect(form.targetPathTextBox.Text).toBe('Hit_CFW.bin');
  });

  it('answering No saves only Hit_CFW.bin', async () => {
    const form = await withTarget(() => DialogResult.No);
    const plain = handle('Hit_CFW.bin');
    await form.SaveTarget_Click();
    expect(savePicker.calls.length).toBe(1);
    expect(plain.written?.length).toBe(IMAGE_SIZE);
    expect(form.logTextBox.Text).toBe('\r\nTarget f/w saved as: Hit_CFW.bin\r\n');
  });

  it('asks about the encrypted copy even when the first dialog was cancelled', async () => {
    const asked: string[] = [];
    const form = await withTarget((text) => {
      asked.push(text);
      return DialogResult.No;
    });
    await form.SaveTarget_Click();
    expect(asked).toEqual(['Do you wish to save an Encrypted copy?']);
    expect(form.logTextBox.Text).toBe('');
  });

  it('a cancelled second dialog saves no encrypted copy', async () => {
    const form = await withTarget(() => DialogResult.Yes);
    handle('Hit_CFW.bin');
    savePicker.results.push(null);
    await form.SaveTarget_Click();
    expect(savePicker.calls.length).toBe(2);
    expect(form.logTextBox.Text).toBe('\r\nTarget f/w saved as: Hit_CFW.bin\r\n');
  });
});

// JungleFlasher's 30 GDR3120L images, when the folder is there.
const FW_DIR = resolve(process.env.JF_HITACHI_FW ?? '../ixtreme-hitachi/build');
const REAL = existsSync(resolve(FW_DIR, 'orig47.bin'));

describe.skipIf(!REAL)("JungleFlasher's real GDR3120L images", () => {
  /** [name stem as JungleFlasher names it, model, key offset, LT-Plus version]. */
  const FILES: readonly (readonly [string, number, number, string])[] = [
    ['32', 1, 0x4f00, '2.0'],
    ['36', 2, 0x4f00, '2.0'],
    ['40', 3, 0x4f00, '2.0'],
    ['46', 4, 0x4f00, '2.0'],
    ['47', 5, 0x4f00, '2.0'],
    ['58', 6, 0x4f00, '2.0'],
    ['59', 7, 0x4f00, '2.0'],
    ['78-4b00', 8, 0x4b00, '3.0'],
    ['78-4c30', 9, 0x4c30, '3.0'],
    ['78-4d20', 10, 0x4d20, '3.0'],
    ['78-4e10', 11, 0x4e10, '3.0'],
    ['79-4b00', 12, 0x4b00, '3.0'],
    ['79-4C30', 13, 0x4c30, '3.0'],
    ['79-4d20', 14, 0x4d20, '3.0'],
    ['79-4e10', 15, 0x4e10, '3.0'],
  ];

  const read = (name: string): Uint8Array => new Uint8Array(readFileSync(resolve(FW_DIR, name)));

  async function parse(name: string): Promise<{ form: Form1; image: Uint8Array }> {
    stubMessageBoxes();
    const image = read(name);
    expect(image.length).toBe(IMAGE_SIZE);
    const form = new Form1();
    expect(await form.LoadFirmwareFile(fileOf(image, name), 0)).toBe(1);
    return { form, image };
  }

  it.each(FILES.map((f) => [f[0], f[1], f[2]] as const))(
    'orig%s parses as model %i, key slot 0x%s, Stock, with the master checksum 0 stored',
    async (stem, model, keyOffset) => {
      const { form, image } = await parse(`orig${stem.toLowerCase()}.bin`);
      const slot = form.slotPointers[0]!;
      expect([slot.type, slot.subtype, slot.keyOffset]).toEqual([2, model, keyOffset]);
      expect(slot.serialOffset).toBe(0x4f80);
      expect(same(slot.key, image.subarray(keyOffset, keyOffset + 16))).toBe(true);
      expect(cString(slot.osig)).toBe(osigOf(model));
      expect(cString(slot.firmwareVersion)).toBe('Stock');
      expect(form.CalculateRevisionChecksum(image)).toBe(MODELS[model - 1]![0]);
      // JungleFlasher's images keep 0 (the master checksum) where the checksum goes: the calculated one is not stored.
      expect(slot.fwChecksum).toBe(0);
      form.logTextBox.Text = '';
      const calculated = form.CalculateFirmwareChecksum(image);
      expect(calculated).toBe(loopSum(image, 0x6000, 0x3e800));
      expect(calculated).not.toBe(0);
      expect(form.logTextBox.Text).toContain('Actual Checksum     0x00000000\r\n');
    },
  );

  it.each(FILES.map((f) => [f[0], f[1], f[2], f[3]] as const))(
    'LTPlus-%s parses as model %i, key slot 0x%s, LT-Plus %s',
    async (stem, model, keyOffset, version) => {
      const { form, image } = await parse(`LTPlus-${stem}-${version}.bin`);
      const slot = form.slotPointers[0]!;
      expect([slot.type, slot.subtype, slot.keyOffset]).toEqual([2, model, keyOffset]);
      expect(same(slot.key, image.subarray(keyOffset, keyOffset + 16))).toBe(true);
      expect(cString(slot.firmwareVersion)).toBe(`LT-Plus ${version} `);
      expect(slot.fwChecksum).toBe(0);
      expect(form.CalculateRevisionChecksum(image)).toBe(MODELS[model - 1]![0]);
    },
  );

  it('an LT-Plus image differs from its stock image in part of the flash only', () => {
    const stock = read('orig47.bin');
    const lt = read('LTPlus-47-2.0.bin');
    let differing = 0;
    for (let i = 0; i < IMAGE_SIZE; i++) if (stock[i] !== lt[i]) differing++;
    expect(differing).toBeGreaterThan(0);
    expect(differing).toBeLessThan(IMAGE_SIZE / 2);
  });
});
