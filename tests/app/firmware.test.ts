// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { BAD_LO83INFO_KEYS } from '../../src/app/firmware';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { DialogResult, KeyEventArgs, Keys } from '../../src/forms/core';
import { FormatHexDump } from '../../src/firmware/format';
import { GENUINE_FIRMWARE } from '../../src/firmware/genuine';
import { DecodeLtuKey, EncodeLtuKey } from '../../src/firmware/ltu';
import { findLtPlusFile, ltPlusImageFor } from '../../src/firmware/ltplus';
import {
  ix150,
  liteonIxLt,
  liteonIxLt11,
  liteonLt,
  liteonLtPlus,
  stockLiteon1,
} from '../../src/firmware/signatures';
import { cString } from '../../src/firmware/slot';
import {
  fwSig0251_bd,
  fwSig0225,
  fwSig7485_fb,
  fwSig8385_ms,
  fwSig8385b_sm,
  fwSig9302,
  fwSig9302b_am,
  fwSig9345_a,
  id7485_aa,
  inq7485_l,
  inq9504_w,
  inqMs25_dp,
  ltu2Sig1175_d,
  ltu2Xor1,
  ltu2Xor2_b,
  ltu2Xor3_j,
  ltuSig1175_kb,
  ltuSigDl10n,
  spoofBlockLt_q,
  spoofMs25_bz,
  idMs25_ks,
} from '../../src/generated/data/form1_data';
import { Registry } from '../../src/storage/registry';
import { FakeDir, FakeFile } from './fakeFolder';
import { stubMessageBoxes } from './helpers';
import {
  fileOf,
  filler,
  IMAGE_SIZE,
  KEY_SCATTER,
  keyHexText,
  patternKey,
  signatureImage,
} from './firmwareImages';

// The save dialog: each test says what it returns.
const savePicker = vi.hoisted(() => ({
  result: null as unknown,
  calls: [] as unknown[],
  opened: null as unknown,
  openCalls: [] as unknown[][],
}));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  openFileDialog: (...args: unknown[]) => {
    savePicker.openCalls.push(args);
    return Promise.resolve(savePicker.opened);
  },
  saveFileDialog: (options: unknown) => {
    savePicker.calls.push(options);
    return Promise.resolve(savePicker.result);
  },
}));

// The LT-Plus table names images whose hashes a synthetic file can't have: a test can stand one in.
const ltPlusOverride = vi.hoisted(() => ({ value: null as { fileName: string; expected: string } | null }));
vi.mock('../../src/firmware/ltplus', async (original) => {
  const real = await original<typeof import('../../src/firmware/ltplus')>();
  return {
    ...real,
    ltPlusImageFor: (...args: Parameters<typeof real.ltPlusImageFor>) =>
      ltPlusOverride.value ?? real.ltPlusImageFor(...args),
  };
});

beforeEach(() => {
  localStorage.clear();
  savePicker.result = null;
  savePicker.calls = [];
  savePicker.opened = null;
  savePicker.openCalls = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A form whose Source or Target slot holds `image`, parsed as LoadFirmwareBuffer does after copying it. */
async function loaded(image: Uint8Array, slot: number, form = new Form1()): Promise<Form1> {
  form.slotData[slot]!.image.set(image);
  expect(await form.ParseFirmwareImage(slot)).toBe(1);
  return form;
}

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

describe('ParseFirmwareImage: the Lite-On phat', () => {
  // The signature (at 0x14100) picks the subtype, and with it the INQUIRY, IDENTIFY and osig of the revision.
  it.each([
    ['7485', fwSig7485_fb, 1, 'PLDS    DG-16D2S        7485'],
    ['8385', fwSig8385_ms, 2, 'PLDS    DG-16D2S        8385'],
    ['8385 (second signature)', fwSig8385b_sm, 2, 'PLDS    DG-16D2S        8385'],
    ['8385 v2', fwSig9302, 3, 'PLDS    DG-16D2S        8385'],
    ['8385 v2 (second signature)', fwSig9302b_am, 3, 'PLDS    DG-16D2S        8385'],
    ['9345', fwSig9345_a, 4, 'PLDS    DG-16D2S        9345'],
    ['0251', fwSig0251_bd, 5, 'PLDS    DG-16D2S        0251'],
  ])('%s', async (_name, signature, subtype, osig) => {
    const key = patternKey(0xa0);
    const image = signatureImage({ signature, key });
    const form = await loaded(image, 0);
    const slot = form.slotPointers[0]!;
    expect([slot.type, slot.subtype]).toEqual([4, subtype]);
    expect(cString(slot.osig)).toBe(osig);
    expect(cString(slot.firmwareVersion)).toBe('Stock');
    expect(slot.keyOffset).toBe(0x1c000);
    expect(same(slot.key, key)).toBe(true);
    expect(slot.serialOffset).toBe(0x1ff00);
    expect(same(slot.serial.subarray(0, 224), image.subarray(0x1ff00, 0x1ff00 + 224))).toBe(true);
    expect(slot.spoofType).toBe(0);
    expect(form.logTextBox.Text).toContain('Firmware Osig: [' + osig + ']\r\n');
  });

  it('takes the INQUIRY and IDENTIFY from the tables, with the barcode copied in', async () => {
    const image = signatureImage({ signature: fwSig7485_fb, barcode: 'D600CGBARCODE00000' });
    const slot = (await loaded(image, 0)).slotPointers[0]!;
    const barcode = image.subarray(0x1ff00, 0x1ff00 + 20);
    // inquiry[42..61] and identify[20..39] are the barcode; inquiry[38..41] come from 0x1FF28 and 0x1FF4C.
    expect(same(slot.inquiry.subarray(0, 38), inq7485_l.subarray(0, 38))).toBe(true);
    expect(same(slot.inquiry.subarray(42, 62), barcode)).toBe(true);
    expect(same(slot.identify.subarray(20, 40), barcode)).toBe(true);
    expect([...slot.inquiry.subarray(38, 42)]).toEqual([
      image[0x1ff28],
      image[0x1ff29],
      image[0x1ff4c],
      image[0x1ff4d],
    ]);
    expect(same(slot.identify.subarray(0, 20), id7485_aa.subarray(0, 20))).toBe(true);
  });

  it.each([0x1a000, 0x1b000, 0x1c000, 0x1e000])(
    'finds the key sector at 0x%s by its marker',
    async (keyOffset) => {
      const key = patternKey(0x30);
      const form = await loaded(signatureImage({ signature: fwSig7485_fb, keyOffset, key }), 0);
      const slot = form.slotPointers[0]!;
      expect(slot.keyOffset).toBe(keyOffset);
      expect(same(slot.key, key)).toBe(true);
      // The key's offset is hidden for these four sectors, as the log and the label do.
      expect(form.logTextBox.Text).toContain('Drive key @ n/a ' + keyHexText(key) + '\r\n');
    },
  );

  it('says "Drive key not found" for a phat image with no key sector marker', async () => {
    const shown = stubMessageBoxes();
    const image = signatureImage({ signature: fwSig7485_fb });
    image.fill(0x11, 0x1d000, 0x1d006);
    const form = new Form1();
    form.slotData[0]!.image.set(image);
    expect(await form.ParseFirmwareImage(0)).toBe(0);
    expect(shown).toEqual([{ text: 'Drive Key not found', caption: 'Parse Firmware' }]);
  });

  it('knows an image it has no signature for no better than the original: Parse Failed', async () => {
    const form = new Form1();
    form.slotData[0]!.image.set(filler());
    expect(await form.ParseFirmwareImage(0)).toBe(0);
  });

  it.each([
    ['stock', stockLiteon1, 0x13fe0, 'Stock'],
    ['iXtreme 1.50', ix150, 0x13fe0, 'iXtreme v1.50-12X'],
  ])('reads the version marker: %s', async (_name, marker, at, version) => {
    const image = signatureImage({ signature: fwSig7485_fb });
    image.set(marker, at);
    expect(cString((await loaded(image, 0)).slotPointers[0]!.firmwareVersion)).toBe(version);
  });

  describe('LT and LT-Plus', () => {
    function lt(at3d4b0: Uint8Array): Uint8Array {
      const image = signatureImage({ signature: fwSig7485_fb });
      image.set(liteonLt, 0x1f000);
      image.set(at3d4b0, 0x3d4b0);
      return image;
    }

    it('iXtreme LT', async () => {
      const form = await loaded(lt(liteonIxLt), 0);
      expect(cString(form.slotPointers[0]!.firmwareVersion)).toBe('iXtreme LT');
    });

    it('LT-Plus', async () => {
      const form = await loaded(lt(liteonLtPlus), 0);
      expect(cString(form.slotPointers[0]!.firmwareVersion)).toBe('LT-Plus');
    });

    it.each([
      ['1.1', [], 'LT-Plus 1.1   '],
      ['1.9', [[0x3d4e0, 0x69]], 'LT-Plus 1.9   '],
      [
        '1.91',
        [
          [0x3d4e0, 0x69],
          [0x1f39c, 0x50],
        ],
        'LT-Plus 1.91  ',
      ],
      ['2.0', [[0x3d000, 0x4a]], 'LT-Plus 2.0   '],
      ['3.0', [[0x1b693, 0x3a]], 'LT-Plus 3.0   '],
    ] as [string, [number, number][], string][])(
      'LT-Plus %s by its marker bytes',
      async (_v, bytes, version) => {
        const image = lt(liteonIxLt11);
        image[0x1b733] = 0xb2;
        for (const [at, value] of bytes) image[at] = value;
        expect(cString((await loaded(image, 0)).slotPointers[0]!.firmwareVersion)).toBe(version);
      },
    );

    it("keeps the original's bug 10: an LT-Plus Target patches the image being parsed as the Source", async () => {
      const form = new Form1();
      const target = form.slotPointers[1]!;
      target.type = 4;
      target.firmwareVersion.set(Uint8Array.from('LT-Plus', (c) => c.charCodeAt(0)));
      const dump = signatureImage({ signature: fwSig7485_fb });
      const before = dump.slice(0x13e00, 0x13e00 + 0x114);
      await loaded(dump, 0, form);
      const after = form.slotData[0]!.image.subarray(0x13e00, 0x13e00 + 0x114);
      expect(same(before, after)).toBe(false);
      expect(same(after, spoofBlockLt_q)).toBe(true);
    });

    it('without an LT-Plus Target leaves a dump alone', async () => {
      const dump = signatureImage({ signature: fwSig7485_fb });
      const form = await loaded(dump, 0);
      expect(same(form.slotData[0]!.image, dump)).toBe(true);
    });
  });

  it('an LTU (type 6) takes its key from the LTU cipher at 0x1EFF0 and its serial from 0x3FF00', async () => {
    const image = signatureImage({ signature: ltuSig1175_kb, signatureOffset: 0x14000, marker: false });
    const slot = (await loaded(image, 0)).slotPointers[0]!;
    expect([slot.type, slot.subtype, slot.keyOffset, slot.serialOffset]).toEqual([6, 1, 0x1eff0, 0x3ff00]);
    expect(cString(slot.firmwareVersion)).toBe('LTU v1.0');
    const decoded = new Uint8Array(16);
    DecodeLtuKey(image.subarray(0x1eff0), decoded);
    expect(same(slot.key, decoded)).toBe(true);
    expect(same(slot.serial, image.subarray(0x3ff00, 0x3ff00 + 0x100))).toBe(true);
  });

  it('the DL10N LTU is told by img[0x1E430]', async () => {
    const image = signatureImage({ signature: ltuSigDl10n, signatureOffset: 0x14000 });
    image[0x1e430] = 0x5d;
    expect((await loaded(image, 0)).slotPointers[0]!.subtype).toBe(3);
    image[0x1e430] = 0x55;
    expect((await loaded(image, 0, new Form1())).slotPointers[0]!.subtype).toBe(4);
  });

  it('an LTU2 (type 7) scatters its key as a phat does, at 0x1C000', async () => {
    const key = patternKey(0x70);
    const image = signatureImage({ signature: ltu2Sig1175_d, key });
    const slot = (await loaded(image, 0)).slotPointers[0]!;
    expect([slot.type, slot.subtype, slot.keyOffset, slot.serialOffset]).toEqual([7, 1, 0x1c000, 0x1ff00]);
    expect(same(slot.key, key)).toBe(true);
    expect(cString(slot.firmwareVersion)).toBe('LTU2 v1.0');
  });

  it('the slim DG-16D4S 0225 (type 5) has its key sector at 0x2A000, whose check is phase 11', async () => {
    const image = signatureImage({ signature: fwSig0225, signatureOffset: 0x14000, keyOffset: 0x1f000 });
    const slot = (await loaded(image, 0)).slotPointers[0]!;
    expect([slot.type, slot.subtype, slot.keyOffset]).toEqual([5, 2, 0x2a000]);
  });

  describe('a dummy file', () => {
    /** A Dummy.bin: the INQUIRY at 0x2E00, IDENTIFY at 0x2C00, the key at 0xA030, the serial at 0x1FF00. */
    function dummy(inquiry: Uint8Array, identify: Uint8Array, key = patternKey(0xc0)): Uint8Array {
      const image = filler(2);
      image.set(identify.subarray(0, 180), 0x2c00);
      image.set(inquiry.subarray(0, 96), 0x2e00);
      image.set(key, 0xa030);
      return image;
    }

    it('is parsed as a Source: the key at 0xA030, the serial at 0x1FF00, the revision from the INQUIRY', async () => {
      const key = patternKey(0xc0);
      const image = dummy(inq7485_l, id7485_aa, key);
      const form = await loaded(image, 0);
      const slot = form.slotPointers[0]!;
      expect([slot.type, slot.subtype, slot.keyOffset, slot.serialOffset]).toEqual([4, 1, 0xa030, 0x1ff00]);
      expect(slot.inquiryOffset).toBe(0x2e00);
      expect(slot.identifyOffset).toBe(0x2c00);
      expect(same(slot.key, key)).toBe(true);
      expect(form.logTextBox.Text).toContain('Inquiry string found\r\nIdentify string found\r\n');
      expect(form.logTextBox.Text).toContain('Drive key @ 0xA030 ' + keyHexText(key) + '\r\n');
    });

    it('is refused as a Target: "Dummy files are not suitable for flashing."', async () => {
      const shown = stubMessageBoxes();
      const form = new Form1();
      form.slotData[1]!.image.set(dummy(inq7485_l, id7485_aa));
      expect(await form.ParseFirmwareImage(1)).toBe(0);
      expect(shown).toEqual([
        { text: 'Dummy files are not suitable for flashing.', caption: 'Parse Firmware' },
      ]);
    });

    it('of a Samsung drive: its osig is the Samsung one, and as that is also the spoof osig (the INQUIRY text) the spoof is cleared', async () => {
      const slot = (await loaded(dummy(inqMs25_dp, idMs25_ks), 0)).slotPointers[0]!;
      expect([slot.type, slot.subtype, slot.spoofType, slot.spoofSubtype]).toEqual([4, 1, 0, 0]);
      expect(cString(slot.osig)).toBe('TSSTcorpDVD-ROM TS-H943Ams25');
      expect(cString(slot.spoofOsig)).toBe('');
    });

    it('of a slim drive is type 5 (its key sector is checked: tests/app/slimfw.test.ts)', async () => {
      // The 9504's key is the 16 bytes scattered over the key sector at 0x2A000 that 0xA030 repeats.
      const image = dummy(inq9504_w, id7485_aa);
      KEY_SCATTER.forEach((offset, i) => {
        image[0x2a000 + offset] = image[0xa030 + i]!;
      });
      const slot = (await loaded(image, 0)).slotPointers[0]!;
      expect([slot.type, slot.subtype]).toEqual([5, 1]);
      expect(cString(slot.osig)).toBe('PLDS    DG-16D4S        9504');
    });
  });
});

describe('FormatHexDump', () => {
  it('writes 16 bytes a line with offsets, a gap at 8 and the text', () => {
    const data = Uint8Array.from({ length: 20 }, (_, i) => 0x41 + i);
    // The last line's 12 missing bytes are 3 spaces each, and 2 more stand for the gap at 8; then 12 spaces.
    expect(FormatHexDump(data, 20, 0)).toBe(
      '0000: 41 42 43 44 45 46 47 48 - 49 4A 4B 4C 4D 4E 4F 50 ABCDEFGHIJKLMNOP\r\n' +
        '0010: 51 52 53 54 ' +
        ' '.repeat(2 + 36) +
        'QRST' +
        ' '.repeat(12) +
        '\r\n',
    );
  });

  it('shows what is not printable as a dot and an empty dump as a line end', () => {
    expect(FormatHexDump(Uint8Array.of(0, 0x7f, 0x80, 0x20), 4, 0x100)).toBe(
      '0100: 00 7F 80 20 ' + ' '.repeat(2 + 36) + '... ' + ' '.repeat(12) + '\r\n',
    );
    expect(FormatHexDump(new Uint8Array(0), 0, 0)).toBe('\r\n');
  });
});

describe('the LTU key cipher', () => {
  it('EncodeLtuKey undoes DecodeLtuKey', () => {
    const key = patternKey(0x21);
    const coded = new Uint8Array(16);
    const back = new Uint8Array(16);
    EncodeLtuKey(key, coded);
    DecodeLtuKey(coded, back);
    expect(same(back, key)).toBe(true);
    expect(same(coded, key)).toBe(false);
  });
});

describe('ReportGenuineFirmware', () => {
  it("has the original's 93 hashes, each once or twice", () => {
    expect(GENUINE_FIRMWARE).toHaveLength(93);
    expect(GENUINE_FIRMWARE.every(([hash]) => /^[0-9a-f]{32}$/.test(hash))).toBe(true);
  });

  it('logs the line of a known hash and returns 0', async () => {
    const form = new Form1();
    expect(await form.ReportGenuineFirmware('c95fc1cf2f6f35bf1b84ae546cf58b97')).toBe(0);
    expect(form.logTextBox.Text).toBe('Genuine LT-Plus\r\n');
    expect(form.is0800FirmwareLoaded).toBe(false);
  });

  it('warns about an 0800 image and sets is0800FirmwareLoaded (after the box)', async () => {
    const shown = stubMessageBoxes();
    const form = new Form1();
    await form.ReportGenuineFirmware('bbc6a11e18d0a01842e63bfba6dcba1c');
    expect(form.logTextBox.Text).toBe('Genuine Lite-On iXtreme 1.6 0800\r\n');
    expect(shown).toEqual([
      { text: '0800 f/w should not be used in a console, it is for external use only', caption: 'Warning' },
    ]);
    expect(form.is0800FirmwareLoaded).toBe(true);
  });

  it('returns 1 for a Kreon image, and logs nothing for an unknown hash', async () => {
    const form = new Form1();
    expect(await form.ReportGenuineFirmware('17eb69239a0b09774e8048e65f0fec73')).toBe(1);
    expect(form.logTextBox.Text).toBe('Genuine SH-D162C Kreon V1.00\r\n');
    form.logTextBox.Text = '';
    expect(await form.ReportGenuineFirmware('0'.repeat(32))).toBe(0);
    expect(form.logTextBox.Text).toBe('');
  });

  it('is told by LoadFirmwareFile with the MD5 of the file, which ClearTargetFields forgets', async () => {
    const shown = stubMessageBoxes();
    const form = new Form1();
    form.is0800FirmwareLoaded = true;
    form.ClearTargetFields();
    expect(form.is0800FirmwareLoaded).toBe(false);
    expect(shown).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('LoadFirmwareFile', () => {
  it('logs, hashes, parses and shows a phat dump as the Source', async () => {
    const key = patternKey(0xa0);
    const image = signatureImage({ signature: fwSig7485_fb, key, barcode: 'D600CGSYNTHETIC00' });
    // No LT-Plus image is looked for with no working folder unless the user says yes: say no.
    const shown = stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    expect(await form.LoadFirmwareFile(fileOf(image, 'Lite-OFW.bin'), 0)).toBe(1);
    const hash = getHashFromBuffer(image, image.length);
    expect(form.logTextBox.Text).toBe(
      'Loading firmware file Lite-OFW.bin\r\n' +
        'MD5 hash:  ' +
        hash +
        '\r\n' +
        'Drive key @ n/a ' +
        keyHexText(key) +
        '\r\n' +
        'Firmware Osig: [PLDS    DG-16D2S        7485]\r\n' +
        'Firmware is:  Stock                           \r\n',
    );
    // The Source's labels.
    expect(form.sourceVendorLabel.Text).toBe('Lite-On');
    expect(form.sourceModelLabel.Text).toBe('DG-16D2S');
    expect(form.sourceRevLabel.Text).toBe('74850C');
    expect(form.sourceKeyOffsetLabel.Text).toBe('n/a');
    expect(form.sourceKeyTextBox.Text).toBe(keyHexText(key));
    expect(form.sourceOsigLabel.Text).toBe('[PLDS    DG-16D2S        7485]');
    expect(form.sourceSpoofOsigLabel.Text).toBe('[]');
    expect(form.sourceSpoofOsigLabel.element.hidden).toBe(true);
    expect(form.sourcePathTextBox.Text).toBe('Lite-OFW.bin');
    expect(form.sourceFirmwareTypeLabel.Text).toBe('Stock'.padEnd(32, ' '));
    expect(form.advSourceModelLabel.Text).toBe('DG-16D2S');
    expect(form.sourceInquiryTextBox.Text.split('\r\n')).toHaveLength(7); // 6 lines of 16 and the empty rest
    expect(form.sourceInquiryTextBox.Text.startsWith('0000: 05 80 00 32 ')).toBe(true);
    expect(form.sourceSerialTextBox.Text.split('\r\n')).toHaveLength(6); // 80 bytes: 5 lines
    expect(form.sourceIdentifyTextBox.Text.split('\r\n')).toHaveLength(13); // 0xB4 bytes: 12 lines
    expect(form.DumpDrive.Enabled).toBe(true);
    expect(form.sourceVerifyKeyMenuItem.Enabled).toBe(true);
    expect(form.sourceAutoLtPlusMenuItem.Enabled).toBe(true);
    expect(form.spoofSourceToTargetButton.Enabled).toBe(false);
    // The slot: file name and MD5 (the digest).
    const slot = form.slotPointers[0]!;
    expect(cString(slot.fileName)).toBe('Lite-OFW.bin');
    expect(cString(slot.filePath)).toBe('Lite-OFW.bin');
    expect(keyHexText(slot.fileMd5).toLowerCase()).toBe(hash);
    // It offered to auto-load the LT-Plus image, and was told no.
    expect(shown).toHaveLength(1);
    expect(shown[0]).toEqual({
      text: 'Lite-On firmware loaded to Source buffer!\nDo you wish to auto-load Lite-On LT-Plus ?',
      caption: 'Loading Source',
    });
  });

  it('refuses a file that is not 256 KB, and parses what the slot held', async () => {
    const shown = stubMessageBoxes();
    const form = new Form1();
    expect(await form.LoadFirmwareFile(fileOf(new Uint8Array(1000), 'short.bin'), 0)).toBe(0);
    expect(shown[0]).toEqual({ text: 'Firmware file must be 256Kb', caption: 'Parse Firmware' });
    expect(form.logTextBox.Text).toContain('Parse Failed !\r\n\r\n');
  });

  it('tells a Target apart: no auto-load, and the spoof button once both are loaded', async () => {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(signatureImage({ signature: fwSig7485_fb }), 'a.bin'), 0);
    expect(form.spoofSourceToTargetButton.Enabled).toBe(false);
    await form.LoadFirmwareFile(fileOf(signatureImage({ signature: fwSig7485_fb, seed: 3 }), 'b.bin'), 1);
    expect(form.spoofSourceToTargetButton.Enabled).toBe(true);
    expect(form.targetModelLabel.Text).toBe('DG-16D2S');
    expect(form.SaveTarget.Enabled).toBe(true);
    expect(form.targetSaveDummyMenuItem.Enabled).toBe(true);
    expect(form.targetPathTextBox.Text).toBe('b.bin');
  });

  it('slot 5 loads the Source without the auto-load question', async () => {
    const shown = stubMessageBoxes();
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(signatureImage({ signature: fwSig7485_fb }), 'a.bin'), 5);
    expect(form.slotPointers[0]!.type).toBe(4);
    expect(shown).toEqual([]);
  });

  it('clears the Source and says so when the image does not parse', async () => {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(signatureImage({ signature: fwSig7485_fb }), 'a.bin'), 0);
    expect(form.sourceModelLabel.Text).toBe('DG-16D2S');
    await form.LoadFirmwareFile(fileOf(filler(9), 'junk.bin'), 0);
    expect(form.sourceModelLabel.Text).toBe('');
    expect(form.logTextBox.Text.endsWith('Parse Failed !\r\n\r\n')).toBe(true);
  });
});

describe('the Source and Target menus', () => {
  it('Clear empties the slot and its labels', async () => {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(signatureImage({ signature: fwSig7485_fb }), 'a.bin'), 0);
    await form.LoadFirmwareFile(fileOf(signatureImage({ signature: fwSig7485_fb, seed: 3 }), 'b.bin'), 1);
    form.sourceClearMenuItem_Click();
    form.targetClearMenuItem_Click();
    expect(form.slotPointers[0]!.type).toBe(0);
    expect(form.slotPointers[1]!.type).toBe(0);
    expect(form.sourceKeyTextBox.Text).toBe('');
    expect(form.targetKeyTextBox.Text).toBe('');
    expect(form.sourceClearMenuItem.Enabled).toBe(false);
    expect(form.targetClearMenuItem.Enabled).toBe(false);
    expect(form.spoofSourceToTargetButton.Enabled).toBe(false);
  });

  it('refuses a Target whose key is one of the bad LO83info keys', async () => {
    const shown = stubMessageBoxes();
    const form = new Form1();
    form.targetKeyTextBox.Text = BAD_LO83INFO_KEYS[0]!;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(shown).toEqual([
      { text: 'This key is from a bad LO83info file, try redumping.', caption: 'Spoofing iXtreme' },
    ]);
    expect(form.targetKeyTextBox.Text).toBe('');
  });
});

// ---------------------------------------------------------------------------------------------------------------

/** The Source and Target slots loaded from `source` and `target` images (names a.bin and b.bin), no questions asked. */
async function sourceAndTarget(source: Uint8Array, target: Uint8Array): Promise<Form1> {
  stubMessageBoxes(() => DialogResult.No);
  const form = new Form1();
  await form.LoadFirmwareFile(fileOf(source, 'a.bin'), 0);
  await form.LoadFirmwareFile(fileOf(target, 'b.bin'), 1);
  form.logTextBox.Text = '';
  return form;
}

/** `image` with the 16 bytes of `key` scattered at keyOffset and the first 80 bytes of `serial` at 0x1FF00. */
function withKeyAndSerial(
  image: Uint8Array,
  keyOffset: number,
  key: Uint8Array,
  serial: Uint8Array,
): Uint8Array {
  const out = image.slice();
  KEY_SCATTER.forEach((offset, i) => {
    out[keyOffset + offset] = key[i]!;
  });
  out.set(serial.subarray(0, 80), 0x1ff00);
  return out;
}

describe('the phat spoof (SpoofTargetFromSource and ApplyTargetInfoToImage)', () => {
  const keyA = patternKey(0xa0);
  const keyB = patternKey(0x50);

  it('copies the key and the serial into an LT-Plus target and leaves its ID strings (byte for byte)', async () => {
    const source = signatureImage({ signature: fwSig7485_fb, key: keyA, barcode: 'D600CGSOURCE0000' });
    const target = signatureImage({
      signature: fwSig7485_fb,
      key: keyB,
      seed: 3,
      barcode: 'D600CGTARGET0000',
    });
    target.set(liteonLt, 0x1f000);
    target.set(liteonLtPlus, 0x3d4b0);
    // An LT-Plus image has the LT spoof block where parsing it (as an LT-Plus Target, bug 10) puts it.
    target.set(spoofBlockLt_q.subarray(0, 0x114), 0x13e00);
    const form = await sourceAndTarget(source, target);
    expect(cString(form.slotPointers[1]!.firmwareVersion)).toBe('LT-Plus');
    await form.spoofSourceToTargetButton_Click();
    expect(form.logTextBox.Text).toBe(
      'Spoofing Target\r\n' +
        'DVD Key copied to target\r\n' +
        'Target is LT - ID strings not copied to Target\r\n' +
        'Serial data copied from Source to Target\r\n' +
        '\r\n',
    );
    // The image: the Target's own, but the key scattered over its key sector and the 80 bytes of serial at 0x1FF00
    // (the INQUIRY and IDENTIFY strings of an LT-Plus come from the serial block, not into the image).
    const expected = withKeyAndSerial(target, 0x1c000, keyA, source.subarray(0x1ff00));
    expect(same(form.slotData[1]!.image, expected)).toBe(true);
    expect(form.isTargetSpoofed).toBe(true);
    expect(form.slotPointers[1]!.spoofType).toBe(0);
    expect(form.targetKeyTextBox.Text).toBe(keyHexText(keyA));
    expect(form.targetSpoofOsigLabel.element.hidden).toBe(true);
    // The slot's INQUIRY and IDENTIFY take the Source's barcode (inquiry[42..61], identify[20..39]).
    const barcode = source.subarray(0x1ff00, 0x1ff00 + 20);
    expect(same(form.slotPointers[1]!.inquiry.subarray(42, 62), barcode)).toBe(true);
    expect(same(form.slotPointers[1]!.identify.subarray(20, 40), barcode)).toBe(true);
  });

  it("spoofs a stock target as the drive the source is spoofed as, and writes that drive's block at 0x13E00", async () => {
    // A Source that is an iXtreme image spoofing a Samsung TS-H943A MS25 (its spoof block at 0x13E00).
    const source = signatureImage({ signature: fwSig7485_fb, key: keyA, barcode: 'D600CGSOURCE0000' });
    source.set(ix150, 0x13fe0);
    source.set(spoofMs25_bz.subarray(0, 0x114), 0x13e00);
    const target = signatureImage({
      signature: fwSig7485_fb,
      key: keyB,
      seed: 3,
      barcode: 'D600CGTARGET0000',
    });
    const form = await sourceAndTarget(source, target);
    expect(form.slotPointers[0]!.spoofType).toBe(1);
    expect(cString(form.slotPointers[0]!.spoofOsig)).toBe('TSSTcorpDVD-ROM TS-H943Ams25');
    await form.spoofSourceToTargetButton_Click();
    expect(form.logTextBox.Text).toBe(
      'Spoofing Target\r\n' +
        'DVD Key copied to target\r\n' +
        'Inquiry string copied to Target\r\n' +
        'Identify string copied to Target\r\n' +
        'Serial data copied from Source to Target\r\n' +
        '\r\n',
    );
    const expected = withKeyAndSerial(target, 0x1c000, keyA, source.subarray(0x1ff00));
    expected.set(spoofMs25_bz.subarray(0, 0x114), 0x13e00);
    expect(same(form.slotData[1]!.image, expected)).toBe(true);
    const slot = form.slotPointers[1]!;
    expect([slot.spoofType, slot.spoofSubtype]).toEqual([1, 1]);
    expect(same(slot.inquiry.subarray(0, 96), inqMs25_dp.subarray(0, 96))).toBe(true);
    expect(form.targetSpoofOsigLabel.Text).toBe('[TSSTcorpDVD-ROM TS-H943Ams25]');
    expect(form.targetSpoofOsigLabel.element.hidden).toBe(false);
  });

  it('says what is already the same', async () => {
    const image = signatureImage({ signature: fwSig7485_fb, key: keyA });
    const form = await sourceAndTarget(image, image);
    expect(await form.SpoofTargetFromSource()).toBe(1);
    expect(form.logTextBox.Text).toBe(
      'Spoofing Target\r\n' +
        'DVD Key already matches\r\n' +
        'ID strings already match\r\n' +
        'Serial data already matches\r\n' +
        '\r\n',
    );
  });

  it('wants both slots loaded', async () => {
    const shown = stubMessageBoxes();
    const form = new Form1();
    expect(await form.SpoofTargetFromSource()).toBe(0);
    form.slotPointers[0]!.type = 4;
    expect(await form.SpoofTargetFromSource()).toBe(0);
    expect(shown).toEqual([
      { text: 'No Source f/w loaded', caption: 'Spoof Target' },
      { text: 'No Target f/w loaded', caption: 'Spoof Target' },
    ]);
  });

  it('puts the LTU key sector of an LTU source into an LTU2 target (the conversion)', async () => {
    const source = signatureImage({ signature: ltuSig1175_kb, signatureOffset: 0x14000, marker: false });
    const target = signatureImage({ signature: ltu2Sig1175_d, seed: 3 });
    const form = await sourceAndTarget(source, target);
    expect([form.slotPointers[0]!.type, form.slotPointers[1]!.type]).toEqual([6, 7]);
    await form.SpoofTargetFromSource();
    const out = form.slotData[1]!.image;
    // Each of the three blocks is the Source's block XORed with a table, to where the LTU2 keeps it.
    for (const [from, to, length, table] of [
      [0xf400, 0x2d900, 0xbf3, ltu2Xor1],
      [0x1f200, 0x2e4f3, 0xdf4, ltu2Xor2_b],
      [0x2f200, 0x2f2e7, 0xb5b, ltu2Xor3_j],
    ] as const) {
      const expected = Uint8Array.from({ length }, (_, i) => source[from + i]! ^ table[i]!);
      expect(same(out.subarray(to, to + length), expected)).toBe(true);
    }
    expect(same(out.subarray(0x1ff00, 0x1ff00 + 80), source.subarray(0x3ff00, 0x3ff00 + 80))).toBe(true);
  });
});

describe('Save to File and Save Dummy', () => {
  function handle(name: string): FakeFile {
    const file = new FakeFile(name, new Uint8Array(0));
    savePicker.result = file;
    return file;
  }

  it("Lite_CFW.bin: the Target's image and the log line; the working folder is where the dialog starts", async () => {
    const target = signatureImage({ signature: fwSig7485_fb, seed: 3 });
    const form = await sourceAndTarget(signatureImage({ signature: fwSig7485_fb }), target);
    await form.spoofSourceToTargetButton_Click();
    form.hasBackupFolder = true;
    form.workingFolder = new FakeDir().handle;
    const file = handle('Lite_CFW.bin');
    form.logTextBox.Text = '';
    await form.SaveTarget_Click();
    expect(savePicker.calls).toEqual([
      {
        filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
        fileName: 'Lite_CFW.bin',
        startIn: form.workingFolder,
        log: form.logTextBox,
      },
    ]);
    expect(file.written && same(file.written, form.slotData[1]!.image)).toBe(true);
    expect(file.written?.length).toBe(IMAGE_SIZE);
    expect(form.logTextBox.Text).toBe('\r\nTarget f/w saved as: Lite_CFW.bin\r\n');
    expect(form.targetPathTextBox.Text).toBe('Lite_CFW.bin');
    expect(form.advTargetPathTextBox.Text).toBe('Lite_CFW.bin');
  });

  it('warns that the Target was not spoofed, and a cancelled dialog saves nothing', async () => {
    const shown = stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(signatureImage({ signature: fwSig7485_fb }), 'b.bin'), 1);
    form.logTextBox.Text = '';
    savePicker.result = null;
    await form.SaveTargetFirmware();
    expect(shown).toContainEqual({ text: "Target hasn't been Spoofed", caption: 'Saving Target' });
    expect(form.logTextBox.Text).toBe('');
    expect(savePicker.calls).toEqual([
      {
        filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
        fileName: 'Lite_CFW.bin',
        startIn: null,
        log: form.logTextBox,
      },
    ]);
  });

  it("Dummy.bin: the key, the serial and the revision's strings, laid out as a dummy file is read back", async () => {
    const key = patternKey(0xa0);
    const source = signatureImage({ signature: fwSig7485_fb, key, barcode: 'D600CGSYNTHETIC00' });
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(source, 'b.bin'), 1);
    const file = handle('Dummy.bin');
    form.logTextBox.Text = '';
    await form.targetSaveDummyMenuItem_Click();
    expect(form.logTextBox.Text).toBe('Dummy from Lite-On f/w saved as: Dummy.bin\r\n');
    expect(savePicker.calls[0]).toMatchObject({ fileName: 'Dummy.bin' });
    const dummy = file.written!;
    expect(dummy.length).toBe(IMAGE_SIZE);
    expect(same(dummy.subarray(0xa030, 0xa040), key)).toBe(true);
    expect(same(dummy.subarray(0x1ff00, 0x1ff00 + 0xe0), source.subarray(0x1ff00, 0x1ff00 + 0xe0))).toBe(
      true,
    );
    // The INQUIRY's 20 bytes at 42 are the drive's barcode.
    expect(same(dummy.subarray(0x2e00, 0x2e00 + 42), inq7485_l.subarray(0, 42))).toBe(true);
    expect(same(dummy.subarray(0x2e00 + 62, 0x2e00 + 96), inq7485_l.subarray(62, 96))).toBe(true);
    expect(same(dummy.subarray(0x2e2a, 0x2e2a + 20), source.subarray(0x1ff00, 0x1ff00 + 20))).toBe(true);
    expect(cString(dummy.subarray(0x5fc0, 0x5fc0 + 32))).toBe('Dummy from Encrtypted f/w');
    expect(dummy[0xa000]).toBe(0x7f);
    expect(dummy[0xa020]).toBe(0);
    expect(dummy[0xa02f]).toBe(0xfa);
    expect(dummy[0xa040]).toBe(0xff);
    // It is a dummy ParseFirmwareImage reads as a Source of the same revision, with the same key.
    const reread = await loaded(dummy, 0, new Form1());
    expect([reread.slotPointers[0]!.type, reread.slotPointers[0]!.subtype]).toEqual([4, 1]);
    expect(same(reread.slotPointers[0]!.key, key)).toBe(true);
  });
});

describe('AutoLoadLtPlusTarget', () => {
  // The table names LT-Plus images whose hashes a synthetic file can't have: this stands one in.
  afterEach(() => {
    ltPlusOverride.value = null;
  });

  const lt = (): Uint8Array => {
    const image = signatureImage({ signature: fwSig7485_fb, seed: 5, key: patternKey(0x10) });
    image.set(liteonLt, 0x1f000);
    image.set(liteonLtPlus, 0x3d4b0);
    return image;
  };
  const md5 = (bytes: Uint8Array): string => getHashFromBuffer(bytes, bytes.length);

  async function sourceLoaded(folder: FakeDir | null, answer: () => DialogResult = () => DialogResult.Yes) {
    const shown = stubMessageBoxes(answer);
    const form = new Form1();
    if (folder) {
      form.workingFolder = folder.handle;
      form.workingFolderPath = 'D:\\Backups\\Job';
      form.hasBackupFolder = true;
    }
    await form.LoadFirmwareFile(
      fileOf(signatureImage({ signature: fwSig7485_fb, key: patternKey(0xa0) }), 'Orig.bin'),
      0,
    );
    return { form, shown };
  }

  it('asks first when there is no working folder, and says no', async () => {
    const { form, shown } = await sourceLoaded(null, () => DialogResult.No);
    expect(shown.map((s) => s.caption)).toEqual(['Loading Source']);
    expect(form.slotPointers[1]!.type).toBe(0);
  });

  it('with no firmware folder: "Can\'t open file" and the path it looked at', async () => {
    const { form, shown } = await sourceLoaded(new FakeDir());
    expect(shown).toEqual([
      {
        text: "Can't open file D:\\Backups\\Job\\firmware\\LTPlus-748v1.1.bin",
        caption: 'Auto-Load iXtreme',
      },
    ]);
    expect(form.slotPointers[1]!.type).toBe(0);
  });

  it('with no working folder and a yes: "Can\'t open file" and the firmware folder\'s relative path', async () => {
    const { shown } = await sourceLoaded(null, () => DialogResult.Yes);
    expect(shown.map((s) => s.text)).toEqual([
      'Lite-On firmware loaded to Source buffer!\nDo you wish to auto-load Lite-On LT-Plus ?',
      "Can't open file firmware\\LTPlus-748v1.1.bin",
    ]);
  });

  it('a file by that name with the wrong MD5 is refused: "iXtreme file failed MD5 hash check!"', async () => {
    const folder = new FakeDir();
    folder.addDir('firmware').addFile('LTPlus-748v1.1.bin', lt());
    const { form, shown } = await sourceLoaded(folder);
    expect(shown).toEqual([{ text: 'iXtreme file failed MD5 hash check!', caption: 'Load iXtreme' }]);
    expect(form.slotPointers[1]!.type).toBe(0);
  });

  it('a file with the right MD5 is loaded as the Target and the Source is spoofed onto it', async () => {
    const image = lt();
    ltPlusOverride.value = { fileName: 'LTPlus-748v1.1.bin', expected: md5(image) };
    const folder = new FakeDir();
    folder.addDir('firmware').addFile('LTPlus-748v1.1.bin', image);
    const { form, shown } = await sourceLoaded(folder);
    expect(shown).toEqual([]);
    expect(form.logTextBox.Text).toContain('Auto-Loading firmware file LTPlus-748v1.1.bin\r\n');
    expect(cString(form.slotPointers[1]!.firmwareVersion)).toBe('LT-Plus');
    expect(form.isTargetSpoofed).toBe(true);
    expect(form.targetKeyTextBox.Text).toBe(keyHexText(patternKey(0xa0)));
    expect(form.logTextBox.Text).toContain('Spoofing Target\r\nDVD Key copied to target\r\n');
    // The key sector of the Target now has the Source's key.
    const key = KEY_SCATTER.map((offset) => form.slotData[1]!.image[0x1c000 + offset]!);
    expect(same(Uint8Array.from(key), patternKey(0xa0))).toBe(true);
  });

  it('finds the image under another name by its MD5', async () => {
    const image = lt();
    ltPlusOverride.value = { fileName: 'LTPlus-748v1.1.bin', expected: md5(image) };
    const folder = new FakeDir();
    const firmware = folder.addDir('firmware');
    firmware.addFile('notes.txt', new Uint8Array(10));
    firmware.addFile('LTPlus-748v1.1.bin', filler(8)); // the right name, the wrong contents
    firmware.addFile('my copy of LT-Plus.bin', image);
    const { form, shown } = await sourceLoaded(folder);
    expect(shown).toEqual([]);
    expect(form.logTextBox.Text).toContain('Auto-Loading firmware file my copy of LT-Plus.bin\r\n');
    expect(form.slotPointers[1]!.type).toBe(4);
  });

  it('findLtPlusFile: by name first, then by MD5, never a file of another size, and nothing without a folder', async () => {
    const image = lt();
    const folder = new FakeDir();
    folder.addFile('small.bin', new Uint8Array(100));
    folder.addFile('copy.bin', image);
    const expected = md5(image);
    const byHash = await findLtPlusFile(folder.handle, 'LTPlus-x.bin', expected);
    expect(byHash.file?.name).toBe('copy.bin');
    folder.addFile('LTPlus-x.bin', image);
    expect((await findLtPlusFile(folder.handle, 'LTPlus-x.bin', expected)).file?.name).toBe('LTPlus-x.bin');
    expect(await findLtPlusFile(folder.handle, 'LTPlus-x.bin', '0'.repeat(32))).toEqual({
      file: null,
      wrongHash: true,
    });
    expect(await findLtPlusFile(new FakeDir().handle, 'LTPlus-x.bin', expected)).toEqual({
      file: null,
      wrongHash: false,
    });
    expect(await findLtPlusFile(null, 'LTPlus-x.bin', expected)).toEqual({ file: null, wrongHash: false });
  });

  it("knows each drive's LT-Plus file and hash", () => {
    const blank = new Uint8Array(IMAGE_SIZE);
    expect(ltPlusImageFor(4, 5, blank)).toEqual({
      fileName: 'LTPlus-0251-v3.0.bin',
      expected: 'd14fe82b96741b7a18e5c1e7adbf0a98',
    });
    expect(ltPlusImageFor(4, 1, blank)?.fileName).toBe('LTPlus-748v1.1.bin');
    expect(ltPlusImageFor(1, 1, blank)?.fileName).toBe('LT-sammy-v2.01.bin');
    expect(ltPlusImageFor(5, 2, blank)?.fileName).toBe('LTPlus-0225-v3.0.bin');
    blank[0x1f000] = 0x60;
    expect(ltPlusImageFor(5, 2, blank)?.fileName).toBe('LTPlus-0225-v3.0u.bin');
    blank[0x1f000] = 0x7d;
    expect(ltPlusImageFor(5, 2, blank)?.fileName).toBe('LTPlus-0225-v3.0d.bin');
    expect(ltPlusImageFor(6, 1, blank)).toBeNull();
    expect(ltPlusImageFor(7, 1, blank)).toBeNull();
  });

  it('the Auto LT-Plus menu item asks nothing: it behaves as if a working folder were set, then restores that', async () => {
    const image = lt();
    ltPlusOverride.value = { fileName: 'LTPlus-748v1.1.bin', expected: md5(image) };
    const folder = new FakeDir();
    folder.addDir('firmware').addFile('LTPlus-748v1.1.bin', image);
    const shown = stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(signatureImage({ signature: fwSig7485_fb }), 'Orig.bin'), 5);
    form.workingFolder = folder.handle;
    expect(form.hasBackupFolder).toBe(false);
    await form.sourceAutoLtPlusMenuItem_Click();
    expect(form.hasBackupFolder).toBe(false);
    expect(shown).toEqual([]);
    expect(form.slotPointers[1]!.type).toBe(4);
    expect(form.isTargetSpoofed).toBe(true);
  });
});

describe('opening and dropping files', () => {
  const image = (): Uint8Array => signatureImage({ signature: fwSig7485_fb, key: patternKey(0xa0) });

  it('Open Source clears the Source first, then loads the picked file as slot 0', async () => {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    form.sourceKeyTextBox.Text = 'STALE';
    savePicker.opened = { file: fileOf(image(), 'Orig.bin') };
    await form.OpenSource_Click();
    expect(savePicker.openCalls[0]![0]).toBe('Firmware file (*.bin)|*.bin|All Files (*.*)|*.*');
    expect(form.sourceKeyTextBox.Text).toBe(keyHexText(patternKey(0xa0)));
    expect(form.slotPointers[0]!.type).toBe(4);
    // A cancelled dialog leaves the (now cleared) Source as it is.
    savePicker.opened = null;
    await form.sourceLoadFirmwareMenuItem_Click();
    expect(form.sourceKeyTextBox.Text).toBe('');
  });

  it("Open iXtreme loads slot 1; Load LT-Plus starts in the working folder's firmware folder", async () => {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    const folder = new FakeDir();
    const firmware = folder.addDir('firmware');
    form.workingFolder = folder.handle;
    savePicker.opened = { file: fileOf(image(), 'ix16.bin') };
    await form.OpeniXtreme_Click();
    expect(form.slotPointers[1]!.type).toBe(4);
    await form.targetLoadIXtremeMenuItem_Click();
    expect(savePicker.openCalls[1]![1]).toBe(firmware);
    form.workingFolder = new FakeDir().handle;
    await form.targetLoadIXtremeMenuItem_Click();
    expect(savePicker.openCalls[2]![1]).toBe(form.workingFolder);
  });

  it('Ctrl+F7 (a new session) forgets both slots', async () => {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(image(), 'a.bin'), 0);
    await form.LoadFirmwareFile(fileOf(image(), 'b.bin'), 1);
    expect(form.spoofSourceToTargetButton.Enabled).toBe(true);
    await form.Form1_KeyDown(null, new KeyEventArgs(Keys.Control | Keys.F7));
    expect([form.slotPointers[0]!.type, form.slotPointers[1]!.type]).toEqual([0, 0]);
    expect(form.sourceKeyTextBox.Text).toBe('');
    expect(form.targetKeyTextBox.Text).toBe('');
    expect(form.spoofSourceToTargetButton.Enabled).toBe(false);
  });

  it('a drop on the Source clears it and loads the file; one on the Target loads slot 1', async () => {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    form.sourceKeyTextBox.Text = 'STALE';
    const drop = (file: File) => ({ Data: { GetData: () => [file], GetDataPresent: () => true } }) as never;
    await form.sourceSerialTabPage_DragDrop(null, drop(fileOf(image(), 'Orig.bin')));
    expect(form.sourceKeyTextBox.Text).toBe(keyHexText(patternKey(0xa0)));
    await form.targetSerialTabPage_DragDrop(null, drop(fileOf(image(), 'b.bin')));
    expect(cString(form.slotPointers[1]!.fileName)).toBe('b.bin');
  });
});

describe('the key database (HKCU\\JF_KeyDB)', () => {
  async function source(key: Uint8Array, barcode: string, name: string): Promise<Form1> {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    await form.LoadFirmwareFile(fileOf(signatureImage({ signature: fwSig7485_fb, key, barcode }), name), 5);
    form.logTextBox.Text = '';
    return form;
  }
  const record = (n: number) => Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + n);

  it("adds a key as record 1 with the Source's fields, its barcode in SerList", async () => {
    const key = patternKey(0xa0);
    const form = await source(key, 'D600CGSYNTHETIC00', 'Orig.bin');
    await form.sourceUpdateKeyDbMenuItem_Click();
    expect(form.logTextBox.Text).toBe('Key added to database\r\n\r\n');
    expect(form.advSourceKeyOffsetCaptionLabel.Text).toBe('DVD Key *');
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB').GetValue('Index')).toBe('1');
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList').GetValue(keyHexText(key))).toBe('1');
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList').GetValue('D600CGSYNTHETIC00')).toBe('1');
    const r = record(1);
    expect(r.GetValue('Index')).toBe('1');
    expect(r.GetValue('Key')).toBe(keyHexText(key));
    expect(r.GetValue('KeyLoc')).toBe('n/a');
    expect(r.GetValue('Vendor')).toBe('Lite-On');
    expect(r.GetValue('Model')).toBe('DG-16D2S');
    expect(r.GetValue('Rev')).toBe('74850C');
    expect(r.GetValue('Osig')).toBe('[PLDS    DG-16D2S        7485]');
    expect(r.GetValue('Type')).toBe('Stock'.padEnd(32, ' '));
    expect(r.GetValue('LastFile')).toBe('Orig.bin');
    expect(r.GetValue('Spoof')).toBe('[]');
    expect(r.GetValue('Created')).toMatch(/^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/);
    expect(r.GetValue('JobName')).toBe('');
    expect(r.GetValue('WorkingDir')).toBe('');
  });

  it('a second time updates the record and numbers its dates', async () => {
    const key = patternKey(0xa0);
    const form = await source(key, 'D600CGSYNTHETIC00', 'Orig.bin');
    await form.AddSourceKeyToDatabase();
    form.logTextBox.Text = '';
    await form.AddSourceKeyToDatabase();
    await form.AddSourceKeyToDatabase();
    expect(form.logTextBox.Text).toBe('Key database updated\r\n\r\nKey database updated\r\n\r\n');
    expect(form.advSourceKeyOffsetCaptionLabel.Text).toBe('DVD Key @');
    const r = record(1);
    expect(r.GetValue('Date1')).not.toBeNull();
    expect(r.GetValue('Date2')).not.toBeNull();
    expect(r.GetValue('Date3')).toBeNull();
    expect(r.GetValue('Updated')).not.toBeNull();
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB').GetValue('Index')).toBe('1');
  });

  it('numbers new keys one after the other, and stays out when the database is disabled', async () => {
    const one = await source(patternKey(0xa0), 'D600CGSYNTHETIC00', 'a.bin');
    await one.AddSourceKeyToDatabase();
    const two = await source(patternKey(0x20), 'D600CGOTHERBARCODE', 'b.bin');
    await two.AddSourceKeyToDatabase();
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB').GetValue('Index')).toBe('2');
    expect(record(2).GetValue('Key')).toBe(keyHexText(patternKey(0x20)));
    const three = await source(patternKey(0x30), 'D600CGTHIRDBARCODE', 'c.bin');
    three.isKeyDbDisabled = true;
    await three.AddSourceKeyToDatabase();
    await three.sourceUpdateKeyDbMenuItem_Click();
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB').GetValue('Index')).toBe('2');
  });

  it("LoadFirmwareBuffer adds the Source to it (the original's way of keeping dumps)", async () => {
    stubMessageBoxes(() => DialogResult.No);
    const form = new Form1();
    const image = signatureImage({ signature: fwSig7485_fb, key: patternKey(0xa0) });
    expect(await form.LoadFirmwareBuffer('D:\\Job\\Lite-OFW.bin', 5, image)).toBe(1);
    expect(cString(form.slotPointers[0]!.fileName)).toBe('Lite-OFW.bin');
    expect(cString(form.slotPointers[0]!.filePath)).toBe('D:\\Job\\Lite-OFW.bin');
    expect(form.logTextBox.Text).toContain('Loading firmware from buffer\r\n');
    expect(form.logTextBox.Text).toContain('Key added to database\r\n\r\n');
    const r = record(1);
    expect(r.GetValue('LastFile')).toBe('D:\\Job\\Lite-OFW.bin');
    // Without a working folder the job is the directory the file is in.
    expect(r.GetValue('WorkingDir')).toBe('D:\\Job');
    expect(r.GetValue('JobName')).toBe('Job');
  });

  it("a record's job is the job folder when there is a working folder", async () => {
    const form = await source(patternKey(0xa0), 'D600CGSYNTHETIC00', 'Orig.bin');
    form.hasBackupFolder = true;
    form.currentJobName = 'Job7';
    form.workingFolderPath = 'D:\\Backups\\Job7';
    await form.AddSourceKeyToDatabase();
    expect(record(1).GetValue('JobName')).toBe('Job7');
    expect(record(1).GetValue('WorkingDir')).toBe('D:\\Backups\\Job7');
  });
});
