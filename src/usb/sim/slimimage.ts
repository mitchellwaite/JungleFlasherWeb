// Synthetic Lite-On slim firmware images (256 KB) for the tests and the simulated drives: every kind
// ParseFirmwareImage knows, built from JungleFlasher's own signature tables plus filler, with a synthetic drive key
// and serial where the parser reads them. Never a real image: the filler is a counter (bytes 0x01 to 0xF0), the
// key an obvious pattern. Each choice that is the sim's and not JungleFlasher's is marked "sim's choice".
//
// The kinds (type, subtype as ParseFirmwareImage gives them):
//   stock DG-16D4S, type 5: 9504 (1), 0225 (2), 0401 (3), 0272 (4), 1071 (5). The signature is at 0x14000. The
//   key sector is the 4 KB at 0x2A000: for 9504 and 0272 the key is scattered over it as is; for 0225, 0401 and 1071
//   it is encrypted for the serial (firmware/slimkeysector.ts, the inverse of DecryptKeySector*). The serial block
//   is at 0x1FF00 (224 bytes), its bytes 1 to 16 are the cipher's serial.
//   LTU, type 6: 1175 (1), 1532 (2), DL10N 0500 (3) and 0502 (4), 0225 (5), 0401 (6), 1071 (7). Signature at
//   0x14000 (DL10N: the byte at 0x1E430, 0x5D or 0x55, picks 0500 or 0502); the key encoded (EncodeLtuKey) at
//   0x1EFF0; the serial block at 0x3FF00 (256 bytes).
//   LTU2, type 7: 1175 (1), 1532 (2), DL10N 0500 (3) and 0502 (4; the byte at 0x13930, 3 or 0x0B), 0272 (5), 0225
//   (6), 0401 (7), 1071 (8). Signature at 0x14100; the key scattered over the sector at 0x1C000 (the marker at
//   0x1D000 selects it; the parser needs the marker for subtypes 5 to 8); the serial block at 0x1FF00 (80 bytes).
// There is no stock DG-16D5S image kind: the parser knows the D5S only as LTU and LTU2.
// The dummy files (ParseFirmwareImage's INQUIRY at 0x2E00 branch, what BuildSlimDummyBin saves) are slimDummyImage.

import {
  fwSig0225,
  fwSig0272_dg,
  fwSig0401_v,
  fwSig1071_je,
  fwSig9504_c,
  id0225_fy,
  id0272,
  id0401,
  id1071_aw,
  id9504_gy,
  inq0225_m,
  inq0272_x,
  inq0401_f,
  inq1071,
  inq9504_w,
  ltu2Sig0225_bk,
  ltu2Sig0272_dn,
  ltu2Sig0401_et,
  ltu2Sig1071_q,
  ltu2Sig1175_d,
  ltu2Sig1532_o,
  ltuSig0225_bn,
  ltuSig0401_z,
  ltuSig1071_bl,
  ltuSig1175_kb,
  ltuSig1532_dh,
  ltuSigDl10n,
} from '../../generated/data/form1_data';
import { DecodeLtuKey, EncodeLtuKey } from '../../firmware/ltu';
import { keyAt1C000 } from '../../firmware/signatures';
import { SlimKeyFromSector, SlimKeyIntoSector, type SlimKeyRevision } from '../../firmware/slimkeysector';

export const SLIM_IMAGE_SIZE = 0x40000;
/** Where the 4 KB key sector is in a stock DG-16D4S image (and in a dummy file). */
export const SLIM_KEY_SECTOR_OFFSET = 0x2a000;
/** Where the stock image's and the LTU2's serial block is. */
export const SLIM_SERIAL_OFFSET = 0x1ff00;
/** Where the LTU image's serial block is. */
export const LTU_SERIAL_OFFSET = 0x3ff00;
/** Where the LTU image's encoded key is. */
export const LTU_KEY_OFFSET = 0x1eff0;
/** Where the LTU2 image's key sector is (the marker at 0x1D000 selects it). */
export const LTU2_KEY_OFFSET = 0x1c000;

/** keyOffset + each of these is where key[i] sits in a scattered key sector (ParseFirmwareImage). */
export const SLIM_KEY_SCATTER = [
  0x138, 0xaec, 0x742, 0x680, 0xecd, 0xb34, 0x83f, 0x725, 0x52a, 0x201, 0x9df, 0x23, 0x4a0, 0x59a, 0x3fe,
  0xf49,
] as const;

/**
 * The synthetic drive key every simulated slim has: an obvious pattern, B0 B3 B6 ... DD (sim's choice). Not B0 B1 B2:
 * the key block holds key[i] ^ i, which that would make all B0, and ReadSlimDriveKey refuses a block whose bytes 127
 * to 131 are equal.
 */
export const SIM_SLIM_KEY: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 0xb0 + i * 3);

/** A different synthetic key, for an image that carries another drive's key: 60 61 62 ... 6F (sim's choice). */
export const SIM_OTHER_SLIM_KEY: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 0x60 + i);

/** The serial block's first 20 bytes: a synthetic barcode (sim's choice). */
export const SIM_SLIM_SERIAL = 'SLIMSYNTHETIC0000000';

/** The simulated DG-16D5S's drive key: an obvious pattern, 20 25 2A ... 6B (sim's choice; see SIM_SLIM_KEY). */
export const SIM_SLIM2_KEY: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 0x20 + i * 5);

/**
 * The simulated slims' barcode, INQUIRY bytes 96 on (17 characters, spaces after): the serial block of the image
 * in their flash starts with it too, so the INQUIRY's bytes 97 to 112 are the key sector cipher's serial (sim's
 * choice).
 */
export const SIM_SLIM_BARCODE = 'SYNTHETICSLIM0000';

export type SlimKind =
  | 'stock9504'
  | 'stock0225'
  | 'stock0401'
  | 'stock0272'
  | 'stock1071'
  | 'ltu1175'
  | 'ltu1532'
  | 'ltuDl10n0500'
  | 'ltuDl10n0502'
  | 'ltu0225'
  | 'ltu0401'
  | 'ltu1071'
  | 'ltu2_1175'
  | 'ltu2_1532'
  | 'ltu2Dl10n0500'
  | 'ltu2Dl10n0502'
  | 'ltu2_0272'
  | 'ltu2_0225'
  | 'ltu2_0401'
  | 'ltu2_1071';

export type SlimStockKind = 'stock9504' | 'stock0225' | 'stock0401' | 'stock0272' | 'stock1071';

export interface SlimKindInfo {
  /** ParseFirmwareImage's slot type: 5 (stock DG-16D4S), 6 (LTU) or 7 (LTU2). */
  type: 5 | 6 | 7;
  subtype: number;
  signature: Uint8Array;
  signatureOffset: number;
  /** The key sector's cipher for a stock image of 0225, 0401 or 1071; absent where the key is stored as is. */
  revision?: SlimKeyRevision;
  /** The INQUIRY and IDENTIFY tables of a stock image (the dummy file carries them). */
  inquiry?: Uint8Array;
  identify?: Uint8Array;
  /** The image's osig, as the parser sets it. */
  osig: string;
}

export const SLIM_KINDS: Readonly<Record<SlimKind, SlimKindInfo>> = {
  stock9504: {
    type: 5,
    subtype: 1,
    signature: fwSig9504_c,
    signatureOffset: 0x14000,
    inquiry: inq9504_w,
    identify: id9504_gy,
    osig: 'PLDS    DG-16D4S        9504',
  },
  stock0225: {
    type: 5,
    subtype: 2,
    signature: fwSig0225,
    signatureOffset: 0x14000,
    revision: '0225',
    inquiry: inq0225_m,
    identify: id0225_fy,
    osig: 'PLDS    DG-16D4S        0225',
  },
  stock0401: {
    type: 5,
    subtype: 3,
    signature: fwSig0401_v,
    signatureOffset: 0x14000,
    revision: '0401',
    inquiry: inq0401_f,
    identify: id0401,
    osig: 'PLDS    DG-16D4S        0401',
  },
  stock0272: {
    type: 5,
    subtype: 4,
    signature: fwSig0272_dg,
    signatureOffset: 0x14000,
    inquiry: inq0272_x,
    identify: id0272,
    osig: 'PLDS    DG-16D4S        0272',
  },
  stock1071: {
    type: 5,
    subtype: 5,
    signature: fwSig1071_je,
    signatureOffset: 0x14000,
    revision: '1071',
    inquiry: inq1071,
    identify: id1071_aw,
    osig: 'PLDS    DG-16D4S        1071',
  },
  ltu1175: {
    type: 6,
    subtype: 1,
    signature: ltuSig1175_kb,
    signatureOffset: 0x14000,
    osig: 'PLDS    DG-16D5S        1175',
  },
  ltu1532: {
    type: 6,
    subtype: 2,
    signature: ltuSig1532_dh,
    signatureOffset: 0x14000,
    osig: 'PLDS    DG-16D5S        1532',
  },
  ltuDl10n0500: {
    type: 6,
    subtype: 3,
    signature: ltuSigDl10n,
    signatureOffset: 0x14000,
    osig: 'HL-DT-STDVD-ROM DL10N   0500',
  },
  ltuDl10n0502: {
    type: 6,
    subtype: 4,
    signature: ltuSigDl10n,
    signatureOffset: 0x14000,
    osig: 'HL-DT-STDVD-ROM DL10N   0502',
  },
  ltu0225: {
    type: 6,
    subtype: 5,
    signature: ltuSig0225_bn,
    signatureOffset: 0x14000,
    osig: 'PLDS    DG-16D4S        0225',
  },
  ltu0401: {
    type: 6,
    subtype: 6,
    signature: ltuSig0401_z,
    signatureOffset: 0x14000,
    osig: 'PLDS    DG-16D4S        0401',
  },
  ltu1071: {
    type: 6,
    subtype: 7,
    signature: ltuSig1071_bl,
    signatureOffset: 0x14000,
    osig: 'PLDS    DG-16D4S        1071',
  },
  ltu2_1175: {
    type: 7,
    subtype: 1,
    signature: ltu2Sig1175_d,
    signatureOffset: 0x14100,
    osig: 'PLDS    DG-16D5S        1175',
  },
  ltu2_1532: {
    type: 7,
    subtype: 2,
    signature: ltu2Sig1532_o,
    signatureOffset: 0x14100,
    osig: 'PLDS    DG-16D5S        1532',
  },
  ltu2Dl10n0500: {
    type: 7,
    subtype: 3,
    signature: ltu2Sig1175_d,
    signatureOffset: 0x14100,
    osig: 'HL-DT-STDVD-ROM DL10N   0500',
  },
  ltu2Dl10n0502: {
    type: 7,
    subtype: 4,
    signature: ltu2Sig1175_d,
    signatureOffset: 0x14100,
    osig: 'HL-DT-STDVD-ROM DL10N   0502',
  },
  ltu2_0272: {
    type: 7,
    subtype: 5,
    signature: ltu2Sig0272_dn,
    signatureOffset: 0x14100,
    osig: 'PLDS    DG-16D4S        0272',
  },
  ltu2_0225: {
    type: 7,
    subtype: 6,
    signature: ltu2Sig0225_bk,
    signatureOffset: 0x14100,
    osig: 'PLDS    DG-16D4S        0225',
  },
  ltu2_0401: {
    type: 7,
    subtype: 7,
    signature: ltu2Sig0401_et,
    signatureOffset: 0x14100,
    osig: 'PLDS    DG-16D4S        0401',
  },
  ltu2_1071: {
    type: 7,
    subtype: 8,
    signature: ltu2Sig1071_q,
    signatureOffset: 0x14100,
    osig: 'PLDS    DG-16D4S        1071',
  },
};

export interface SlimImageOptions {
  /** Which image. */
  kind: SlimKind;
  /** The drive key to embed. Default SIM_SLIM_KEY. */
  key?: Uint8Array;
  /** The first 20 bytes of the serial block. Default SIM_SLIM_SERIAL. A stock 0225, 0401 or 1071 key is encrypted for it. */
  serial?: string;
  /** Seeds the filler, so two images can differ in more than the key. Default 1. */
  seed?: number;
  /** A stock image of 0225, 0401 or 1071 with a blank (all FF) key sector, as a drive that has none. Default false. */
  blankKeySector?: boolean;
  /** LTU2 only: false leaves out the marker at 0x1D000 (the parser then says "Drive Key not found" for subtypes 5 to 8). */
  marker?: boolean;
}

/** 256 KB of bytes 0x01 to 0xF0 (sim's choice): no zeros and no FF, so nothing looks like an INQUIRY or erased flash. */
function filler(seed: number): Uint8Array {
  const image = new Uint8Array(SLIM_IMAGE_SIZE);
  let state = (seed * 2654435761) >>> 0;
  for (let i = 0; i < image.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    image[i] = ((state >>> 24) % 0xf0) + 0x01;
  }
  return image;
}

function putSerial(image: Uint8Array, offset: number, serial: string): void {
  const text = serial.padEnd(20, ' ').slice(0, 20);
  for (let i = 0; i < 20; i++) image[offset + i] = text.charCodeAt(i);
}

/** A synthetic slim image (see the file's header). */
export function slimImage(options: SlimImageOptions): Uint8Array {
  const info = SLIM_KINDS[options.kind];
  const image = filler(options.seed ?? 1);
  const key = options.key ?? SIM_SLIM_KEY;
  const serial = options.serial ?? SIM_SLIM_SERIAL;
  image.set(info.signature.subarray(0, 0x100), info.signatureOffset);
  if (info.type === 5) {
    putSerial(image, SLIM_SERIAL_OFFSET, serial);
    const table = image.subarray(SLIM_KEY_SECTOR_OFFSET, SLIM_KEY_SECTOR_OFFSET + 0x1000);
    if (info.revision === undefined) {
      SLIM_KEY_SCATTER.forEach((offset, i) => {
        table[offset] = key[i] ?? 0;
      });
    } else if (options.blankKeySector) {
      table.fill(0xff);
    } else {
      SlimKeyIntoSector(
        info.revision,
        table,
        image.subarray(SLIM_SERIAL_OFFSET + 1, SLIM_SERIAL_OFFSET + 17),
        key,
      );
    }
  } else if (info.type === 6) {
    putSerial(image, LTU_SERIAL_OFFSET, serial);
    EncodeLtuKey(key, image.subarray(LTU_KEY_OFFSET));
    if (info.subtype === 3) image[0x1e430] = 0x5d;
    if (info.subtype === 4) image[0x1e430] = 0x55;
  } else {
    putSerial(image, SLIM_SERIAL_OFFSET, serial);
    // The 1175 signature serves three subtypes; the byte at 0x13930 picks (the filler's would be any).
    image[0x13930] = info.subtype === 3 ? 3 : info.subtype === 4 ? 0x0b : 0x01;
    if (options.marker !== false) image.set(keyAt1C000, 0x1d000);
    SLIM_KEY_SCATTER.forEach((offset, i) => {
      image[LTU2_KEY_OFFSET + offset] = key[i] ?? 0;
    });
  }
  return image;
}

/** The key an image of `kind` carries, found as ParseFirmwareImage finds it (null: a blank key sector). */
export function readSlimImageKey(image: Uint8Array, kind: SlimKind): Uint8Array | null {
  const info = SLIM_KINDS[kind];
  if (info.type === 6) {
    const out = new Uint8Array(16);
    DecodeLtuKey(image.subarray(LTU_KEY_OFFSET), out);
    return out;
  }
  if (info.type === 7) return Uint8Array.from(SLIM_KEY_SCATTER, (o) => image[LTU2_KEY_OFFSET + o] ?? 0);
  const table = image.subarray(SLIM_KEY_SECTOR_OFFSET, SLIM_KEY_SECTOR_OFFSET + 0x1000);
  if (info.revision === undefined) return Uint8Array.from(SLIM_KEY_SCATTER, (o) => table[o] ?? 0);
  if (table.every((b) => b === 0xff)) return null;
  return SlimKeyFromSector(
    info.revision,
    table,
    image.subarray(SLIM_SERIAL_OFFSET + 1, SLIM_SERIAL_OFFSET + 17),
  );
}

export interface SlimDummyOptions {
  kind: SlimStockKind;
  key?: Uint8Array;
  serial?: string;
  seed?: number;
  /** The key at 0xA030: default the same as `key`; a different one makes VerifySourceKeySector fail. */
  dummyKey?: Uint8Array;
}

/**
 * A synthetic dummy file (what BuildSlimDummyBin saves) of a stock DG-16D4S: the INQUIRY at 0x2E00 and the IDENTIFY
 * at 0x2F00 (sim's choice for where the IDENTIFY goes), the firmware version text at 0x5FC0, the drive key in the
 * clear at 0xA030, the serial block at 0x1FF00 and the key sector at 0x2A000 (as slimImage makes it for `key`).
 */
export function slimDummyImage(options: SlimDummyOptions): Uint8Array {
  const info = SLIM_KINDS[options.kind];
  const key = options.key ?? SIM_SLIM_KEY;
  const image = slimImage({ kind: options.kind, key, serial: options.serial, seed: options.seed });
  image.set(info.inquiry!.subarray(0, 96), 0x2e00);
  image.set(info.identify!.subarray(0, 180), 0x2f00);
  image.fill(0, 0x5fc0, 0x5fe0);
  image.set(new TextEncoder().encode('Stock'), 0x5fc0);
  image.set(options.dummyKey ?? key, 0xa030);
  return image;
}
