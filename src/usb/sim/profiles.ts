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
import type { HitachiOptions } from './hitachi';
import { hitachiRevisionById, type HitachiRevisionId } from './hitachiimage';
import type { PhatOptions } from './phat';
import {
  SIM_SLIM2_KEY,
  SIM_SLIM_BARCODE,
  SIM_SLIM_KEY,
  slimImage,
  SLIM_KINDS,
  type SlimStockKind,
} from './slimimage';
import { SIM_SLIM_HASHES } from './slimhashes';
import type { SlimSecureOptions } from './slimsecure';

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
  /**
   * A Lite-On slim's unlock password, secure channel, key challenge and (DG-16D5S) key write (slimsecure.ts): the
   * ATAPI side of app/slimsecure.ts. Its `unlocked` flag is what SimPhat's slim model reads.
   */
  readonly slimSecure?: SlimSecureOptions;
  /**
   * A Hitachi-LG GDR-3120L's firmware (hitachi.ts): the revision, stock or LT-Plus, the key, the Mode B pin, the disc.
   * The drive answers every ATAPI command itself; `hitachiKey` and `modeB` are not used with it.
   */
  readonly hitachi?: HitachiOptions;
}

export const INQUIRY_LENGTH = 116;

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

/**
 * A stock DG-16D4S's INQUIRY from JungleFlasher's own table of its revision (slimimage.ts's inquiry: what
 * ParseFirmwareImage compares a dummy's 36 bytes at 0x2E00 with), the synthetic barcode at 96, spaces after. So the
 * Dummy.bin that SlimKey builds from it parses as the drive's own revision.
 */
function slimStockInquiry(kind: SlimStockKind): Uint8Array {
  const data = new Uint8Array(INQUIRY_LENGTH).fill(0x20);
  data.set(SLIM_KINDS[kind].inquiry!.subarray(0, 96));
  for (let i = 0; i < SIM_SLIM_BARCODE.length; i++) data[96 + i] = SIM_SLIM_BARCODE.charCodeAt(i);
  return data;
}

/** A stock DG-16D4S of one revision: its identity, its flash and its secure areas from the same synthetic image. */
function slimRevision(revision: string, kind: SlimStockKind): DriveProfile {
  const image = slimImage({ kind, key: SIM_SLIM_KEY, serial: SIM_SLIM_BARCODE });
  const name = 'liteon-slim-' + revision;
  return {
    ...withBarcode(atapi(name, 'PLDS    DG-16D4S        ' + revision), 96, SIM_SLIM_BARCODE),
    inquiry: slimStockInquiry(kind),
    phat: { model: 'slim', image },
    slimSecure: { model: 'slim', image, hashes: SIM_SLIM_HASHES[kind] },
  };
}

/** The user's stock DG-16D4S 0225 (`liteon-slim-locked`, above). */
function lockedSlim0225(): DriveProfile {
  const profile = slimRevision('0225', 'stock0225');
  return {
    ...profile,
    phat: { ...profile.phat, model: 'slim', unlocked: true, flash: { status: 0x8c } },
    slimSecure: { ...profile.slimSecure!, refusesUnlock: true },
  };
}

function withBarcode(base: DriveProfile, at: number, text: string): DriveProfile {
  return { ...base, inquiry: buildInquiry(base.identity ?? '', { at, text }) };
}

/** A Hitachi-LG GDR-3120L: the INQUIRY identity is JungleFlasher's for the revision; the firmware is hitachi.ts's. */
function hitachiProfile(
  name: string,
  id: HitachiRevisionId,
  rest: Partial<HitachiOptions> = {},
): DriveProfile {
  const revision = hitachiRevisionById(id).revision;
  return atapi(name, 'HL-DT-STDVD-ROM GDR3120L' + revision, { hitachi: { revision: id, ...rest } });
}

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
  // An LTU2 drive as the user's is (2026-12-13): a phat-type controller (the DG-16D2S's vendor intro, vendor
  // commands and SPI flash) whose LTU2 firmware reports DG-16D5S, so detection takes it for a D5S; MTK Flash 32
  // reaches it in Phat mode, with the intro sent as the drive powers up (the first 1.5 s; later it is refused,
  // 0x51). Its secure channel answers as a D5S's (the key challenge), with the image's key.
  'liteon-ltu2-phat': {
    ...withBarcode(atapi('liteon-ltu2-phat', 'PLDS    DG-16D5S        1175'), 96, SIM_SLIM_BARCODE),
    phat: {
      firmwareAcceptsIntro: true,
      introWindowMs: 1500,
      image: slimImage({ kind: 'ltu2_1175', key: SIM_SLIM2_KEY, serial: SIM_SLIM_BARCODE }),
    },
    slimSecure: { model: 'slim2', key: SIM_SLIM2_KEY },
  },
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
  // The Lite-On slims (phase 11, phat.ts): the vendor intro is taken only once the drive is unlocked, or when its
  // flash is blank; `-unlocked` is a drive that is, `-blank` one with blank flash (the boot ROM takes the intro).
  'liteon-slim': {
    ...withBarcode(atapi('liteon-slim', 'PLDS    DG-16D4S        9504'), 96, SIM_SLIM_BARCODE),
    inquiry: slimStockInquiry('stock9504'),
    phat: { model: 'slim' },
    slimSecure: { model: 'slim', hashes: SIM_SLIM_HASHES.stock9504 },
  },
  'liteon-slim-unlocked': {
    ...withBarcode(atapi('liteon-slim-unlocked', 'PLDS    DG-16D4S        9504'), 96, SIM_SLIM_BARCODE),
    inquiry: slimStockInquiry('stock9504'),
    phat: { model: 'slim', unlocked: true },
    slimSecure: { model: 'slim', unlocked: true, hashes: SIM_SLIM_HASHES.stock9504 },
  },
  // A stock DG-16D4S as the user's stock boards are (a 0225, 2026-12-13): its SPI status register is locked (0x8C:
  // BPL and both block protect bits), so the flash can't be erased or written until the status is cleared; it takes
  // the vendor intro without the unlock password, and refuses the unlock packet (FD 0F 'PLDS' 'w').
  'liteon-slim-locked': lockedSlim0225(),
  'liteon-slim-blank': {
    ...withBarcode(atapi('liteon-slim-blank', 'PLDS    DG-16D4S        9504'), 96, SIM_SLIM_BARCODE),
    inquiry: slimStockInquiry('stock9504'),
    phat: { model: 'slim', image: 'blank' },
    slimSecure: { model: 'slim', hashes: SIM_SLIM_HASHES.stock9504 },
  },
  // The other stock DG-16D4S revisions (slimimage.ts's synthetic images for them, with the drive's key and barcode in
  // the flash, and the hashes of slimhashes.ts's group for the revision): SlimKey and Key C/R can be tried on each.
  'liteon-slim-0225': slimRevision('0225', 'stock0225'),
  'liteon-slim-0401': slimRevision('0401', 'stock0401'),
  'liteon-slim-0272': slimRevision('0272', 'stock0272'),
  'liteon-slim-1071': slimRevision('1071', 'stock1071'),
  // A DVD-ROM DL10N (an LG-branded Lite-On slim: Key C/R's third slim kind, which reads only its serial): the D4S's
  // vendor mode, unlock and secure channel under its own INQUIRY identity (sim's choice).
  'liteon-dl10n': {
    ...withBarcode(atapi('liteon-dl10n', 'HL-DT-STDVD-ROM DL10N   0500'), 96, SIM_SLIM_BARCODE),
    phat: { model: 'slim' },
    slimSecure: { model: 'slim' },
  },
  'liteon-slim2': {
    ...withBarcode(atapi('liteon-slim2', 'PLDS    DG-16D5S        1175'), 96, SIM_SLIM_BARCODE),
    phat: { model: 'slim2' },
    slimSecure: { model: 'slim2' },
  },
  'liteon-slim2-unlocked': {
    ...withBarcode(atapi('liteon-slim2-unlocked', 'PLDS    DG-16D5S        1175'), 96, SIM_SLIM_BARCODE),
    phat: { model: 'slim2', unlocked: true },
    slimSecure: { model: 'slim2', unlocked: true },
  },
  'liteon-slim2-blank': {
    ...withBarcode(atapi('liteon-slim2-blank', 'PLDS    DG-16D5S        1175'), 96, SIM_SLIM_BARCODE),
    phat: { model: 'slim2', image: 'blank' },
    slimSecure: { model: 'slim2' },
  },
  // A DG-16D5S running LTU2 (slimimage.ts's synthetic LTU2 1175 image, with the drive's key and barcode).
  'liteon-slim2-ltu2': {
    ...withBarcode(atapi('liteon-slim2-ltu2', 'PLDS    DG-16D5S        1175'), 96, SIM_SLIM_BARCODE),
    phat: {
      model: 'slim2',
      image: slimImage({ kind: 'ltu2_1175', key: SIM_SLIM2_KEY, serial: SIM_SLIM_BARCODE }),
    },
    slimSecure: { model: 'slim2' },
  },
  // A DG-16D5S whose INQUIRY barcode is blank (sixteen spaces): its unlock password is computed from 0xFF bytes.
  'liteon-slim2-nobarcode': {
    ...atapi('liteon-slim2-nobarcode', 'PLDS    DG-16D5S        1175'),
    phat: { model: 'slim2' },
    slimSecure: { model: 'slim2' },
  },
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
  // The Hitachi-LG GDR-3120L (phase 7, hitachi.ts): the drive's own firmware answers everything, from a synthetic image
  // (hitachiimage.ts) with the key 5A A5 5A A5 ... in its key slot, so its key verifies. Stock drives start in normal
  // mode (Mode B comes from E7 'HIT' 30 90 90 D0 01); the names say the revision.
  //   hitachi              0047 stock (the default)        hitachi-47-modeb   0047 that powers on in Mode B (the pin low)
  //   hitachi-32 -36 -40 -46 -58 -59   those stock         hitachi-47-ltplus  0047 with LT-Plus 2.0 (stealth, tray half open)
  //   hitachi-32-ltplus    0032 LT-Plus 2.0 (no checksum hiding)
  //   hitachi-78           0078 stock, key slot 0x4B00      hitachi-79        0079 stock, key slot 0x4C30
  //   hitachi-79-ltplus    0079 LT-Plus 3.0                 hitachi-79-nokey  0079 with a blank key slot and the pin low (Mode B at power-on)
  //   hitachi-79-unlockcd  0079 with the 79 Unlock CD in the tray
  hitachi: hitachiProfile('hitachi', '0047'),
  'hitachi-32': hitachiProfile('hitachi-32', '0032'),
  'hitachi-36': hitachiProfile('hitachi-36', '0036'),
  'hitachi-40': hitachiProfile('hitachi-40', '0040'),
  'hitachi-46': hitachiProfile('hitachi-46', '0046'),
  'hitachi-58': hitachiProfile('hitachi-58', '0058'),
  'hitachi-59': hitachiProfile('hitachi-59', '0059'),
  'hitachi-47-modeb': hitachiProfile('hitachi-47-modeb', '0047', { modeBPin: true }),
  'hitachi-47-ltplus': hitachiProfile('hitachi-47-ltplus', '0047', { ltPlus: true }),
  'hitachi-32-ltplus': hitachiProfile('hitachi-32-ltplus', '0032', { ltPlus: true }),
  'hitachi-78': hitachiProfile('hitachi-78', '0078-4b00'),
  // The sim's choice of key slot for the default 0079 (the images have four).
  'hitachi-79': hitachiProfile('hitachi-79', '0079-4c30'),
  'hitachi-79-ltplus': hitachiProfile('hitachi-79-ltplus', '0079-4c30', { ltPlus: true }),
  'hitachi-79-nokey': hitachiProfile('hitachi-79-nokey', '0079-4c30', { key: null, modeBPin: true }),
  'hitachi-79-unlockcd': hitachiProfile('hitachi-79-unlockcd', '0079-4c30', { disc: 'unlock79' }),
  // A plain ATAPI drive with no vendor features at all: it answers INQUIRY, and refuses every vendor command, MODE SELECT
  // and MODE SENSE with ILLEGAL REQUEST (05/20/00). What the Hitachi profiles stood in for before phase 7, in the tests
  // that need a drive that takes none of a make's protocols.
  'generic-atapi': atapi('generic-atapi', 'ACME    PLAIN-DVD-ROM   0001'),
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
