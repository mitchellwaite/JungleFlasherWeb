// @vitest-environment happy-dom

// FirmwareTool 32 for the Lite-On slim images (phase 11): the key sector checks and decryptions
// (app/slimfw.ts), their use in ParseFirmwareImage, and the LTU/LTU2 conversion of SpoofTargetFromSource.
// The images are synthetic (usb/sim/slimimage.ts) and so are the keys: they are compared, never shown.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { DialogResult } from '../../src/forms/core';
import { SlimKeyFromSector, SlimKeyIntoSector } from '../../src/firmware/slimkeysector';
import { cString } from '../../src/firmware/slot';
import { ltu2Xor1, ltu2Xor2_b, ltu2Xor3_j } from '../../src/generated/data/form1_data';
import {
  LTU_SERIAL_OFFSET,
  readSlimImageKey,
  SIM_OTHER_SLIM_KEY,
  SIM_SLIM_KEY,
  SLIM_KINDS,
  slimDummyImage,
  slimImage,
  type SlimKind,
  type SlimStockKind,
} from '../../src/usb/sim/slimimage';
import { FakeDir, FakeFile } from './fakeFolder';
import { stubMessageBoxes } from './helpers';
import { fileOf } from './firmwareImages';

const savePicker = vi.hoisted(() => ({ result: null as unknown }));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  openFileDialog: () => Promise.resolve(null),
  saveFileDialog: () => Promise.resolve(savePicker.result),
}));

beforeEach(() => {
  localStorage.clear();
  savePicker.result = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** A form whose slot holds `image`, parsed as LoadFirmwareBuffer does after copying it. */
async function loaded(image: Uint8Array, slot: number, form = new Form1()): Promise<Form1> {
  form.slotData[slot]!.image.set(image);
  expect(await form.ParseFirmwareImage(slot)).toBe(1);
  return form;
}

/** The Source and Target slots loaded from files, no questions asked; the log is cleared. */
async function sourceAndTarget(source: Uint8Array, target: Uint8Array): Promise<Form1> {
  stubMessageBoxes(() => DialogResult.No);
  const form = new Form1();
  await form.LoadFirmwareFile(fileOf(source, 'a.bin'), 0);
  await form.LoadFirmwareFile(fileOf(target, 'b.bin'), 1);
  form.logTextBox.Text = '';
  return form;
}

const STOCK: readonly SlimStockKind[] = ['stock9504', 'stock0225', 'stock0401', 'stock0272', 'stock1071'];
const ALL = Object.keys(SLIM_KINDS) as SlimKind[];
const ENCRYPTED: readonly SlimStockKind[] = ['stock0225', 'stock0401', 'stock1071'];

describe('ParseFirmwareImage: the slim, LTU and LTU2 images', () => {
  it.each(ALL)('%s, as Source and as Target', async (kind) => {
    const info = SLIM_KINDS[kind];
    const image = slimImage({ kind });
    for (const slotNumber of [0, 1]) {
      const form = await loaded(image, slotNumber);
      const slot = form.slotPointers[slotNumber]!;
      expect([slot.type, slot.subtype]).toEqual([info.type, info.subtype]);
      expect(cString(slot.osig)).toBe(info.osig);
      expect(cString(slot.firmwareVersion)).toBe(
        info.type === 5 ? 'Stock' : info.type === 6 ? 'LTU v1.0' : 'LTU2 v1.0',
      );
      expect(slot.keyOffset).toBe(info.type === 5 ? 0x2a000 : info.type === 6 ? 0x1eff0 : 0x1c000);
      expect(slot.serialOffset).toBe(info.type === 6 ? 0x3ff00 : 0x1ff00);
      expect(same(slot.key, SIM_SLIM_KEY)).toBe(true);
      expect(same(readSlimImageKey(image, kind)!, SIM_SLIM_KEY)).toBe(true);
      expect(form.logTextBox.Text).toContain('Firmware Osig: [' + info.osig + ']\r\n');
    }
  });

  it.each(ALL)('%s: the key follows the image', async (kind) => {
    const form = await loaded(slimImage({ kind, key: SIM_OTHER_SLIM_KEY, serial: 'ANOTHERSERIAL000000' }), 0);
    expect(same(form.slotPointers[0]!.key, SIM_OTHER_SLIM_KEY)).toBe(true);
    expect(same(form.slotPointers[0]!.key, SIM_SLIM_KEY)).toBe(false);
  });

  it.each(ENCRYPTED)(
    '%s: the key is not in the image in the clear, and depends on the serial',
    async (kind) => {
      const image = slimImage({ kind });
      const clear = Uint8Array.from({ length: 16 }, (_, i) => image[0x2a000 + [0x138, 0xaec][i % 2]!]!);
      expect(same(clear, SIM_SLIM_KEY)).toBe(false);
      // Another serial decrypts the same sector to another key.
      const other = image.slice();
      other.set(new TextEncoder().encode('X'), 0x1ff01);
      const form = await loaded(other, 0);
      expect(same(form.slotPointers[0]!.key, SIM_SLIM_KEY)).toBe(false);
    },
  );

  it.each(ENCRYPTED)('%s: a blank key sector gives the key FF x 16 (DecryptKeySector*)', async (kind) => {
    const form = await loaded(slimImage({ kind, blankKeySector: true }), 0);
    expect(form.slotPointers[0]!.key.every((b) => b === 0xff)).toBe(true);
    expect(readSlimImageKey(slimImage({ kind, blankKeySector: true }), kind)).toBeNull();
  });

  it.each(['ltu2_0272', 'ltu2_0225', 'ltu2_0401', 'ltu2_1071'] as const)(
    '%s without its key sector marker: "Drive Key not found"',
    async (kind) => {
      const shown = stubMessageBoxes();
      const form = new Form1();
      form.slotData[0]!.image.set(slimImage({ kind, marker: false }));
      expect(await form.ParseFirmwareImage(0)).toBe(0);
      expect(shown).toEqual([{ text: 'Drive Key not found', caption: 'Parse Firmware' }]);
    },
  );

  it('an LTU2 1175 image without the DL10N bytes is the 1175, with them the DL10N 0500 or 0502', async () => {
    const image = slimImage({ kind: 'ltu2_1175' });
    expect(image[0x13930]).toBe(1);
    const plain = (await loaded(image, 0)).slotPointers[0]!;
    expect(plain.subtype).toBe(1);
    expect((await loaded(slimImage({ kind: 'ltu2Dl10n0500' }), 0)).slotPointers[0]!.subtype).toBe(3);
    expect((await loaded(slimImage({ kind: 'ltu2Dl10n0502' }), 0)).slotPointers[0]!.subtype).toBe(4);
  });
});

describe('the dummy file of a slim: VerifySourceKeySector*', () => {
  it.each(STOCK)('%s: parsed as a Source, its key at 0xA030 checked against the key sector', async (kind) => {
    const info = SLIM_KINDS[kind];
    const form = await loaded(slimDummyImage({ kind }), 0);
    const slot = form.slotPointers[0]!;
    expect([slot.type, slot.subtype, slot.keyOffset, slot.serialOffset]).toEqual([
      5,
      info.subtype,
      0xa030,
      0x1ff00,
    ]);
    expect(cString(slot.osig)).toBe(info.osig);
    expect(same(slot.key, SIM_SLIM_KEY)).toBe(true);
    expect(form.logTextBox.Text).toContain('Inquiry string found\r\nIdentify string found\r\n');
  });

  it.each(STOCK)(
    "%s: a key that is not the key sector's gives the box, and the log has what was found",
    async (kind) => {
      const shown = stubMessageBoxes();
      const form = new Form1();
      form.slotData[0]!.image.set(slimDummyImage({ kind, dummyKey: SIM_OTHER_SLIM_KEY }));
      expect(await form.ParseFirmwareImage(0)).toBe(0);
      expect(shown).toEqual([
        { text: 'Key sector area is incomplete or invalid !', caption: 'Parse Firmware' },
      ]);
      expect(form.logTextBox.Text).toBe('Inquiry string found\r\nIdentify string found\r\n');
      // The original sets the type before the check and does not undo it.
      expect(form.slotPointers[0]!.type).toBe(5);
    },
  );

  it('a corrupted key sector: the decrypted key no longer matches', async () => {
    const shown = stubMessageBoxes();
    const image = slimDummyImage({ kind: 'stock0225' });
    // Every byte of the sector, so the 16 positions the serial picks are corrupted too.
    for (let i = 0; i < 0x1000; i++) image[0x2a000 + i] = image[0x2a000 + i]! ^ 0x5a;
    const form = new Form1();
    form.slotData[0]!.image.set(image);
    expect(await form.ParseFirmwareImage(0)).toBe(0);
    expect(shown.map((b) => b.text)).toEqual(['Key sector area is incomplete or invalid !']);
  });

  it('a dummy that passes the check is still refused as a Target', async () => {
    const shown = stubMessageBoxes();
    const form = new Form1();
    // VerifySourceKeySector* always read slot 0's image, whichever slot is being parsed (the original's quirk), so
    // the same dummy is in slot 0 for the check to pass.
    form.slotData[0]!.image.set(slimDummyImage({ kind: 'stock1071' }));
    form.slotData[1]!.image.set(slimDummyImage({ kind: 'stock1071' }));
    expect(await form.ParseFirmwareImage(1)).toBe(0);
    expect(shown).toEqual([
      { text: 'Dummy files are not suitable for flashing.', caption: 'Parse Firmware' },
    ]);
  });

  it('the 0272 is checked as the 9504 is (the scattered key)', async () => {
    const form = new Form1();
    form.slotData[0]!.image.set(slimDummyImage({ kind: 'stock0272' }));
    expect(form.VerifySourceKeySector9504()).toBe(1);
    form.slotData[0]!.image[0x2a000 + 0x138] = form.slotData[0]!.image[0x2a000 + 0x138]! ^ 1;
    expect(form.VerifySourceKeySector9504()).toBe(0);
  });
});

describe('VerifySourceKeySector*, VerifyExtractedKeySector* and DecryptKeySector*', () => {
  const REVISIONS = [
    ['0225', 'stock0225'],
    ['0401', 'stock0401'],
    ['1071', 'stock1071'],
  ] as const;

  it.each(REVISIONS)('%s: the Source check passes for its own key only', (revision, kind) => {
    const form = new Form1();
    form.slotData[0]!.image.set(slimDummyImage({ kind }));
    const verify = form[`VerifySourceKeySector${revision}`].bind(form);
    expect(verify()).toBe(1);
    form.slotData[0]!.image.set(SIM_OTHER_SLIM_KEY, 0xa030);
    expect(verify()).toBe(0);
    // Each revision has its own secret: another revision's check of the same dummy fails.
    form.slotData[0]!.image.set(SIM_SLIM_KEY, 0xa030);
    const others = REVISIONS.filter(([r]) => r !== revision).map(([r]) =>
      form[`VerifySourceKeySector${r}`](),
    );
    expect(others).toEqual([0, 0]);
  });

  it.each(REVISIONS)(
    '%s: the Extracted check reads the sector and key of slot 2 and the serial of its INQUIRY',
    (revision, _kind) => {
      const form = new Form1();
      const serial = Uint8Array.from({ length: 16 }, (_, i) => 0x41 + i);
      const table = new Uint8Array(0x1000).fill(0x33);
      SlimKeyIntoSector(revision, table, serial, SIM_SLIM_KEY);
      form.slotData[2]!.image.set(table);
      form.slotPointers[2]!.inquiry.set(serial, 97);
      form.slotPointers[2]!.key.set(SIM_SLIM_KEY);
      const verify = form[`VerifyExtractedKeySector${revision}`].bind(form);
      expect(verify()).toBe(1);
      form.slotPointers[2]!.key.set(SIM_OTHER_SLIM_KEY);
      expect(verify()).toBe(0);
      form.slotPointers[2]!.key.set(SIM_SLIM_KEY);
      form.slotPointers[2]!.inquiry[97] = form.slotPointers[2]!.inquiry[97]! ^ 1;
      expect(verify()).toBe(0);
    },
  );

  it('9504: the Extracted check compares the scattered key', () => {
    const form = new Form1();
    const table = new Uint8Array(0x1000).fill(0x33);
    [
      0x138, 0xaec, 0x742, 0x680, 0xecd, 0xb34, 0x83f, 0x725, 0x52a, 0x201, 0x9df, 0x23, 0x4a0, 0x59a, 0x3fe,
      0xf49,
    ].forEach((offset, i) => {
      table[offset] = SIM_SLIM_KEY[i]!;
    });
    form.slotData[2]!.image.set(table);
    form.slotPointers[2]!.key.set(SIM_SLIM_KEY);
    expect(form.VerifyExtractedKeySector9504()).toBe(1);
    form.slotPointers[2]!.key.set(SIM_OTHER_SLIM_KEY);
    expect(form.VerifyExtractedKeySector9504()).toBe(0);
  });

  it.each(REVISIONS)('%s: DecryptKeySector gives the slot the key, whatever the slot', (revision, kind) => {
    const form = new Form1();
    form.slotData[1]!.image.set(slimImage({ kind }));
    expect(form[`DecryptKeySector${revision}`](1)).toBe(1);
    expect(same(form.slotPointers[1]!.key, SIM_SLIM_KEY)).toBe(true);
    expect(same(form.slotPointers[0]!.key, SIM_SLIM_KEY)).toBe(false);
  });

  it('the cipher round trips for any serial', () => {
    const table = new Uint8Array(0x1000).fill(0x77);
    for (const revision of ['0225', '0401', '1071'] as const) {
      for (let s = 0; s < 40; s++) {
        const serial = Uint8Array.from({ length: 16 }, (_, i) => (s * 7 + i * 13) & 0xff);
        SlimKeyIntoSector(revision, table, serial, SIM_OTHER_SLIM_KEY);
        expect(same(SlimKeyFromSector(revision, table, serial), SIM_OTHER_SLIM_KEY)).toBe(true);
      }
    }
  });
});

describe('Spoof Source to Target between slim kinds', () => {
  it.each(ENCRYPTED)(
    '%s to %s: the key sector and the serial are copied, and the saved Target holds the Source key',
    async (kind) => {
      const source = slimImage({ kind, key: SIM_SLIM_KEY, serial: 'SOURCESERIAL0000000', seed: 1 });
      const target = slimImage({ kind, key: SIM_OTHER_SLIM_KEY, serial: 'TARGETSERIAL0000000', seed: 3 });
      const form = await sourceAndTarget(source, target);
      expect(same(form.slotPointers[1]!.key, SIM_OTHER_SLIM_KEY)).toBe(true);
      await form.spoofSourceToTargetButton_Click();
      expect(form.logTextBox.Text).toBe(
        'Spoofing Target\r\n' +
          'DVD Key copied to target\r\n' +
          'Key Sector copied from Source to Target\r\n' +
          'Target is LT - ID strings not copied to Target\r\n' +
          '\r\n',
      );
      expect(form.isTargetSpoofed).toBe(true);
      expect(form.slotPointers[1]!.spoofType).toBe(0);
      expect(same(form.slotPointers[1]!.key, SIM_SLIM_KEY)).toBe(true);
      const file = new FakeFile('Lite_CFW.bin', new Uint8Array(0));
      savePicker.result = file;
      form.hasBackupFolder = true;
      form.workingFolder = new FakeDir().handle;
      await form.SaveTarget_Click();
      const saved = file.written!;
      expect(saved.length).toBe(0x40000);
      expect(same(saved.subarray(0x2a000, 0x2b000), source.subarray(0x2a000, 0x2b000))).toBe(true);
      // The Source's serial came with it: the saved image decrypts to the Source's key.
      expect(same(saved.subarray(0x1ff00, 0x1ff14), source.subarray(0x1ff00, 0x1ff14))).toBe(false);
      expect(same(saved.subarray(0x1ff01, 0x1ff11), source.subarray(0x1ff01, 0x1ff11))).toBe(true);
      const reread = await loaded(saved, 0);
      expect(same(reread.slotPointers[0]!.key, SIM_SLIM_KEY)).toBe(true);
    },
  );

  it('9504: the key is scattered in the sector that is copied', async () => {
    const source = slimImage({ kind: 'stock9504', key: SIM_SLIM_KEY });
    const target = slimImage({ kind: 'stock9504', key: SIM_OTHER_SLIM_KEY, seed: 3 });
    const form = await sourceAndTarget(source, target);
    await form.SpoofTargetFromSource();
    expect(same(readSlimImageKey(form.slotData[1]!.image, 'stock9504')!, SIM_SLIM_KEY)).toBe(true);
  });

  it('the log when nothing differs', async () => {
    const image = slimImage({ kind: 'stock0401' });
    const form = await sourceAndTarget(image, image);
    await form.SpoofTargetFromSource();
    expect(form.logTextBox.Text).toBe(
      'Spoofing Target\r\n' +
        'DVD Key already matches\r\n' +
        'Key Sector copied from Source to Target\r\n' +
        'Target is LT - ID strings not copied to Target\r\n' +
        'Serial data already matches\r\n' +
        '\r\n',
    );
  });

  /** The three blocks of an LTU image and where the LTU2 keeps them, with the pads it XORs them with. */
  const BLOCKS = [
    [0xf400, 0x2d900, 0xbf3, ltu2Xor1],
    [0x1f200, 0x2e4f3, 0xdf4, ltu2Xor2_b],
    [0x2f200, 0x2f2e7, 0xb5b, ltu2Xor3_j],
  ] as const;

  it('LTU to LTU2: the blocks XORed, the 80 bytes of serial moved, and the saved Target holds the Source key', async () => {
    const source = slimImage({ kind: 'ltu1175', key: SIM_SLIM_KEY, serial: 'LTUSOURCESERIAL0000', seed: 1 });
    const target = slimImage({
      kind: 'ltu2_1175',
      key: SIM_OTHER_SLIM_KEY,
      serial: 'LTU2TARGETSERIAL000',
      seed: 3,
    });
    const form = await sourceAndTarget(source, target);
    expect([form.slotPointers[0]!.type, form.slotPointers[1]!.type]).toEqual([6, 7]);
    await form.spoofSourceToTargetButton_Click();
    expect(form.logTextBox.Text).toBe(
      'Spoofing Target\r\n' +
        'DVD Key copied to target\r\n' +
        'Inquiry string copied to Target\r\n' +
        'Identify string copied to Target\r\n' +
        'Serial data already matches\r\n' +
        '\r\n',
    );
    const out = form.slotData[1]!.image;
    for (const [from, to, length, pad] of BLOCKS) {
      const expected = Uint8Array.from({ length }, (_, i) => source[from + i]! ^ pad[i]!);
      expect(same(out.subarray(to, to + length), expected)).toBe(true);
    }
    expect(
      same(out.subarray(0x1ff00, 0x1ff50), source.subarray(LTU_SERIAL_OFFSET, LTU_SERIAL_OFFSET + 80)),
    ).toBe(true);
    const file = new FakeFile('Lite_CFW.bin', new Uint8Array(0));
    savePicker.result = file;
    await form.SaveTarget_Click();
    const saved = file.written!;
    expect(same(readSlimImageKey(saved, 'ltu2_1175')!, SIM_SLIM_KEY)).toBe(true);
    const reread = await loaded(saved, 0);
    expect([reread.slotPointers[0]!.type, reread.slotPointers[0]!.subtype]).toEqual([7, 1]);
    expect(same(reread.slotPointers[0]!.key, SIM_SLIM_KEY)).toBe(true);
  });

  it("LTU2 to LTU: the inverse conversion, and a round trip gives the first LTU image's blocks back", async () => {
    const ltu = slimImage({ kind: 'ltu0225', key: SIM_SLIM_KEY, seed: 1 });
    const ltu2 = slimImage({ kind: 'ltu2_0225', key: SIM_OTHER_SLIM_KEY, seed: 3 });
    const there = await sourceAndTarget(ltu, ltu2);
    await there.spoofSourceToTargetButton_Click();
    const converted = there.slotData[1]!.image.slice();
    const back = await sourceAndTarget(
      converted,
      slimImage({ kind: 'ltu0225', key: SIM_OTHER_SLIM_KEY, seed: 5 }),
    );
    expect([back.slotPointers[0]!.type, back.slotPointers[1]!.type]).toEqual([7, 6]);
    await back.SpoofTargetFromSource();
    const out = back.slotData[1]!.image;
    for (const [from, , length] of BLOCKS) {
      expect(same(out.subarray(from, from + length), ltu.subarray(from, from + length))).toBe(true);
    }
    expect(
      same(
        out.subarray(LTU_SERIAL_OFFSET, LTU_SERIAL_OFFSET + 80),
        ltu.subarray(LTU_SERIAL_OFFSET, LTU_SERIAL_OFFSET + 80),
      ),
    ).toBe(true);
    // The converted image carries the key it was spoofed with: the Source's.
    expect(same(back.slotPointers[1]!.key, SIM_SLIM_KEY)).toBe(true);
  });

  it('LTU to LTU: the three blocks are copied as they are', async () => {
    const source = slimImage({ kind: 'ltu1071', key: SIM_SLIM_KEY, seed: 1 });
    const target = slimImage({ kind: 'ltu1071', key: SIM_OTHER_SLIM_KEY, seed: 3 });
    const form = await sourceAndTarget(source, target);
    await form.SpoofTargetFromSource();
    const out = form.slotData[1]!.image;
    for (const [from, , length] of BLOCKS) {
      expect(same(out.subarray(from, from + length), source.subarray(from, from + length))).toBe(true);
    }
    // The 0x100 bytes of serial are copied, with no line in the log (only the phat's has one).
    expect(
      same(form.slotPointers[1]!.serial.subarray(0, 0x100), source.subarray(0x3ff00, 0x3ff00 + 0x100)),
    ).toBe(true);
    expect(form.logTextBox.Text).not.toContain('Serial data copied');
  });

  it('LTU2 to LTU2: 0x2542 bytes from 0x2D900 are copied', async () => {
    const source = slimImage({ kind: 'ltu2_1071', key: SIM_SLIM_KEY, seed: 1 });
    const target = slimImage({ kind: 'ltu2_1071', key: SIM_OTHER_SLIM_KEY, seed: 3 });
    const form = await sourceAndTarget(source, target);
    await form.SpoofTargetFromSource();
    const out = form.slotData[1]!.image;
    expect(same(out.subarray(0x2d900, 0x2d900 + 0x2542), source.subarray(0x2d900, 0x2d900 + 0x2542))).toBe(
      true,
    );
    expect(out[0x2d900 + 0x2542]).toBe(target[0x2d900 + 0x2542]);
  });
});
