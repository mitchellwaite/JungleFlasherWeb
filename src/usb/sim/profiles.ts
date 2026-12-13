// The simulated drives. EVERYTHING here is the simulator's own, not real: the keys and barcodes are obvious
// synthetic patterns (never a real drive's), and the adapter's default version (1.0, in adapter.ts) is not a
// real X360USB firmware version. The identity strings are JungleFlasher's own (Form1.h's detection probes
// compare against them); the bytes the probes check (the barcode's 'D6' and 'CG', the model at INQUIRY [16..23])
// are met so that DetectDriveMake finds each drive. The Hitachi's synthetic key will not pass JungleFlasher's
// VerifyDriveKey, so its probe sees "key read succeeded, key not verified"; the Samsung (phase 6) answers the key
// challenge with the key in its flash, as the phat does, so its key verifies.

import { inq7485_l, inq8385_cd } from '../../generated/data/form1_data';
import { BENQ_0442_IDENTITY } from './benqimage';
import { SAMSUNG_MS28_IDENTITY } from './samsungimage';
import type { PhatOptions } from './phat';

/** What a simulated drive is: an ATAPI drive, an ATA hard disk, or nothing on the channel. */
export interface DriveProfile {
  readonly name: string;
  readonly kind: 'atapi' | 'ata' | 'none';
  /** ATAPI: 8 vendor + 16 model + 4 revision characters (INQUIRY [8..35]). */
  readonly identity?: string;
  /** ATAPI: the 116-byte INQUIRY data. */
  readonly inquiry?: Uint8Array;
  /** ATA hard disk: the IDENTIFY DEVICE strings. */
  readonly hdd?: { readonly model: string; readonly serial: string; readonly firmware: string };
  /** The 16 bytes the Hitachi key read (E7 'HIT' 01 00 91 00 4F ...) returns, if the drive has it. */
  readonly hitachiKey?: Uint8Array;
  /** The Hitachi Mode B probe (E7 'HIT' 30 90 90 D0 01) succeeds. */
  readonly modeB?: boolean;
  /** The 16 bytes the Samsung key read (FF 08 05 00 05 01 03 ...) returns, if the drive has it. */
  readonly samsungKey?: Uint8Array;
  /** The BenQ probe (FD 0F 'BENQ' ...) is accepted. */
  readonly benq?: boolean;
  /**
   * A Lite-On phat's vendor mode, SPI flash and key challenge (phat.ts). Its flash holds a synthetic stock image;
   * the vendor intro (0x2A) answers 0x52, and only the Lite-On Erase (0x2E) plus a power cycle gets 0x72. With
   * `model: 'benq'`, a BenQ's (the unlock, then 0x73); with `model: 'samsung'`, a Samsung's (a key write, then 0x70).
   */
  readonly phat?: PhatOptions;
}

export const INQUIRY_LENGTH = 116;

function patternKey(a: number, b: number): Uint8Array {
  const key = new Uint8Array(16);
  for (let i = 0; i < 16; i++) key[i] = i % 2 === 0 ? a : b;
  return key;
}

/** INQUIRY data: 116 bytes, the fixed header, the identity at [8..35], spaces, and a barcode if given. */
function buildInquiry(identity: string, barcode?: { at: number; text: string }): Uint8Array {
  if (identity.length !== 28) throw new Error(`Identity string must be 28 characters: "${identity}"`);
  const data = new Uint8Array(INQUIRY_LENGTH).fill(0x20);
  data[0] = 0x05;
  data[1] = 0x80;
  data[2] = 0x00;
  // 0x32: what JungleFlasher takes for a real drive's plain INQUIRY (RequestIxtremeDriveKey, DumpFile's Inquiry.bin check).
  data[3] = 0x32;
  data[4] = 111;
  data[5] = 0x00;
  data[6] = 0x00;
  data[7] = 0x00;
  for (let i = 0; i < 28; i++) data[8 + i] = identity.charCodeAt(i);
  if (barcode) {
    for (let i = 0; i < barcode.text.length; i++) data[barcode.at + i] = barcode.text.charCodeAt(i);
  }
  return data;
}

function atapi(name: string, identity: string, rest: Partial<DriveProfile> = {}): DriveProfile {
  return { name, kind: 'atapi', identity, inquiry: buildInquiry(identity), ...rest };
}

// Synthetic barcodes: 17 characters, a fixed pattern. The Phat's has the 'D6' ... 'CG' that JungleFlasher
// looks for at [42], [43], [46], [47].
const PHAT_BARCODE = 'D600CGSYNTHETIC00'; // 6 + 11 = 17
const SLIM_BARCODE = 'SYNTHETICSLIM0000'; // 9 + 4 + 4 = 17

/**
 * A Lite-On phat's INQUIRY from JungleFlasher's own table of it (inq7485_l, inq8385_cd: what ParseFirmwareImage
 * compares a dump's or a dummy's 36 bytes at 0x2E00 with): its first 42 bytes ([4] 0x5B, then the identity,
 * "74850C" or "83850C" at [32], "A0" and "A1" at [38] and [40]), then the synthetic barcode at [42], spaces after.
 * So a Dummy.bin built from it parses as the drive's own revision.
 */
function phatInquiryFromTable(table: Uint8Array): Uint8Array {
  const data = new Uint8Array(INQUIRY_LENGTH).fill(0x20);
  data.set(table.subarray(0, 42));
  for (let i = 0; i < PHAT_BARCODE.length; i++) data[42 + i] = PHAT_BARCODE.charCodeAt(i);
  return data;
}

function withBarcode(base: DriveProfile, at: number, text: string): DriveProfile {
  return { ...base, inquiry: buildInquiry(base.identity ?? '', { at, text }) };
}

const HITACHI_KEY = patternKey(0x5a, 0xa5);

export const PROFILES: Readonly<Record<string, DriveProfile>> = {
  // The sim's choice of default: a stock drive. Its vendor intro answers 0x52 (the key can be read) and the flash
  // is reached only after the Lite-On Erase and a power cycle (or with a blank chip, below).
  'liteon-phat': {
    ...withBarcode(atapi('liteon-phat', 'PLDS    DG-16D2S        7485'), 42, PHAT_BARCODE),
    phat: {},
  },
  // The same drive after an iXtreme or LT-Plus flash: its firmware answers the vendor intro with 0x72 (SPI mode).
  'liteon-phat-ixtreme': {
    ...withBarcode(atapi('liteon-phat-ixtreme', 'PLDS    DG-16D2S        7485'), 42, PHAT_BARCODE),
    phat: { firmwareAcceptsIntro: true },
  },
  // The same drive with blank flash (after a Lite-On Erase and a power cycle): only the boot ROM answers, and the
  // vendor intro gives 0x72.
  'liteon-phat-blank': {
    ...withBarcode(atapi('liteon-phat-blank', 'PLDS    DG-16D2S        7485'), 42, PHAT_BARCODE),
    phat: { image: 'blank' },
  },
  // A stock drive that DVDKey32 and LO83info can get its key from (phat.ts, "the key exploit"): its INQUIRY is
  // JungleFlasher's own table's for the 74850C or the 83850C (the version LO83info looks for, v1 firmware) with the
  // synthetic barcode; its Lite-On INQUIRY is not one of the v2 or 7491 ones. Everything else is the `liteon-phat`
  // drive's.
  'liteon-phat-74850c': {
    ...withBarcode(atapi('liteon-phat-74850c', 'PLDS    DG-16D2S        7485'), 42, PHAT_BARCODE),
    inquiry: phatInquiryFromTable(inq7485_l),
    phat: { exploitable: true },
  },
  'liteon-phat-83850c': {
    ...withBarcode(atapi('liteon-phat-83850c', 'PLDS    DG-16D2S        8385'), 42, PHAT_BARCODE),
    inquiry: phatInquiryFromTable(inq8385_cd),
    phat: { exploitable: true },
  },
  'liteon-slim': withBarcode(atapi('liteon-slim', 'PLDS    DG-16D4S        9504'), 96, SLIM_BARCODE),
  'liteon-slim2': withBarcode(atapi('liteon-slim2', 'PLDS    DG-16D5S        1175'), 96, SLIM_BARCODE),
  // A BenQ VAD6038 0442 with stock firmware (benqimage.ts): the unlock puts it in vendor mode (status 0x73).
  benq: atapi('benq', BENQ_0442_IDENTITY, { benq: true, phat: { model: 'benq' } }),
  // The same drive with blank flash (an erase not followed by a write): the boot ROM takes the intro at once.
  'benq-blank': atapi('benq-blank', BENQ_0442_IDENTITY, {
    benq: true,
    phat: { model: 'benq', image: 'blank' },
  }),
  // A Samsung TS-H943 MS28 with stock firmware (samsungimage.ts): its key comes from its flash's key records, and the
  // Sammy unlock (a key write) puts it in vendor mode (status 0x70, a parallel flash).
  samsung: atapi('samsung', SAMSUNG_MS28_IDENTITY, { phat: { model: 'samsung' } }),
  // The same drive with blank flash (a bare PCB, or an erase not followed by a write): nothing but the boot ROM
  // answers, and it takes the vendor intro at once.
  'samsung-blank': atapi('samsung-blank', SAMSUNG_MS28_IDENTITY, {
    phat: { model: 'samsung', image: 'blank' },
  }),
  hitachi: atapi('hitachi', 'HL-DT-STDVD-ROM GDR3120L0047', { hitachiKey: HITACHI_KEY, modeB: true }),
  // The sim's assumption: a 0079 answers the Mode B probe and not the key read.
  'hitachi-79': atapi('hitachi-79', 'HL-DT-STDVD-ROM GDR3120L0079', { modeB: true }),
  hdd: {
    name: 'hdd',
    kind: 'ata',
    hdd: { model: 'SIM HD-1000', serial: 'SIM-SERIAL-0000001', firmware: 'SIM1.00' },
  },
  'no-drive': { name: 'no-drive', kind: 'none' },
};

export function profileNames(): string[] {
  return Object.keys(PROFILES);
}

export function getProfile(name: string): DriveProfile {
  const profile = Object.hasOwn(PROFILES, name) ? PROFILES[name] : undefined;
  if (!profile) throw new Error(`Unknown simulated drive "${name}". Valid: ${profileNames().join(', ')}`);
  return profile;
}
