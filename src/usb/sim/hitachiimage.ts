// The simulated Hitachi-LG GDR-3120L's flash image: 256 KB, the CPU's decrypted view (what JungleFlasher dumps and
// what ParseFirmwareImage's Hitachi branch reads), built for each of JungleFlasher's 15 revisions (0032, 0036, 0040,
// 0046, 0047, 0058, 0059 and 0078 and 0079 with key slot 0x4B00, 0x4C30, 0x4D20 or 0x4E10), stock or iXtreme LT-Plus
// (2.0 for 0032 to 0059, 3.0 for 0078 and 0079). Never a real image: the filler is a seeded pseudo-random byte in
// 0x40 to 0x7F (so no signature JungleFlasher scans for can turn up by chance), the strings are the drive's own
// (the INQUIRY and IDENTIFY templates the firmware keeps, which JungleFlasher's tables and the user's drives
// show), the key an obvious pattern.
//
// What the parser and the simulated drive read, and where (the facts are the drive firmware's, from reading it; the
// addresses and checksums are JungleFlasher's own: IdentifyHitachiFirmware, AutoLoadLtPlusFirmware):
// - The recovery IDENTIFY at 0x2000 and the recovery INQUIRY at 0x20B2 (the signature scan's first hits, so the
//   parser takes this for type 2), and the normal ones at 0x3D47C (INQUIRY, 96 bytes) and 0x3D4EC (IDENTIFY, 256).
// - The revision checksum (CalculateRevisionChecksum: words 0xB000 to 0x1AFF8, negated) equal to the revision's, by
//   a fix-up word at 0xB100.
// - The firmware checksum (CalculateFirmwareChecksum: words 0x6000 to 0x3E7F8, negated), by a fix-up word at
//   0x3E7F8. A stock drive stores it at 0x3E7FC (the value AutoLoadLtPlusFirmware expects, "Master Checksum not
//   set"); an LT-Plus drive stores 0 there ("Master Checksum is Set"), and its calculated checksum is the one the
//   real LT-Plus images have.
// - The drive key at the key slot (0x4F00, or the build's slot on 0078/0079), the 20-byte serial at 0x4F80.
// - The version markers (ParseFirmwareImage): all 0xFF at 0x37F0, 0x3474, 0x3445, 0x36B0 and 0x3800 in stock; LT-Plus
//   2.0 has 0x3445 = 0xFC and 0x3474 neither 0 nor 0xFF; LT-Plus 3.0 has 0x3474 = 0, 0x3445 = 0xFC, 0x36B0 = 0x34
//   and 0x3800 = 0xFC.
// - LT-Plus's code: 0x3000 to 0x3FFF (blank 0xFF in stock; filler up to 0x3967 in 2.0, 0x3C47 in 3.0), for 2.0 also
//   0x5000 to 0x5A2F (blank 0x74 in stock and 3.0), and a few patch sites in the main firmware where the stock
//   instructions are replaced by a jump into it (sites below; the real ones, per revision). On 2.0 the stealth view
//   of a drive's own copies (hitachi.ts) returns stock for the hidden blocks, which the image keeps at 0x5800 (the
//   firmware's `ltp_shadow` is there too; the layout here is the sim's own).
// - 0x74 is how erased flash reads in the CPU view; the blank areas (0x3E800 to the end, the parameter sector's
//   gaps) are 0x74, the boot sector's gaps 0xFF.
//
// Facts about the real images (from the 30 images in ixtreme-hitachi/build, the same ones JungleFlasher 0.1.96
// ships; their MD5s are the ones AutoLoadLtPlusFirmware and AutoLoadStockFirmware expect): a stock image's word at
// 0x3E7FC is 0 in the files (the drive has the checksum there), and so is an LT-Plus image's; both stock and LT-Plus
// files have the key slot zeroed. This module's tests compare its constants with those images when they are present.

export const HITACHI_IMAGE_SIZE = 0x40000;
/** Offsets the parser and the sim use. */
export const HITACHI_RECOVERY_IDENTIFY = 0x2000;
export const HITACHI_RECOVERY_INQUIRY = 0x20b2;
export const HITACHI_INQUIRY_OFFSET = 0x3d47c;
export const HITACHI_IDENTIFY_OFFSET = 0x3d4ec;
export const HITACHI_SERIAL_OFFSET = 0x4f80;
export const HITACHI_CHECKSUM_WORD = 0x3e7fc;
/** The fix-up words (the sim's choice of place). */
export const HITACHI_REVISION_FIXUP = 0xb100;
export const HITACHI_FIRMWARE_FIXUP = 0x3e7f8;
/** LT-Plus 2.0's shadow table of stock bytes for the stealth view (the sim's layout). */
export const HITACHI_SHADOW_BASE = 0x5800;

/** The synthetic drive key every simulated Hitachi has: an obvious pattern, 5A A5 5A A5 .... */
export const SIM_HITACHI_KEY: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) =>
  i % 2 === 0 ? 0x5a : 0xa5,
);
/** The synthetic serial: 20 characters. */
export const SIM_HITACHI_SERIAL = 'SIMHITACHI000000001';

export type HitachiRevisionId =
  | '0032'
  | '0036'
  | '0040'
  | '0046'
  | '0047'
  | '0058'
  | '0059'
  | '0078-4b00'
  | '0078-4c30'
  | '0078-4d20'
  | '0078-4e10'
  | '0079-4b00'
  | '0079-4c30'
  | '0079-4d20'
  | '0079-4e10';

export interface HitachiRevision {
  readonly id: HitachiRevisionId;
  /** The four characters at INQUIRY [32..35]. */
  readonly revision: string;
  /** The revision number as JungleFlasher's radio buttons have it (32, 36, 40, 46, 47, 58, 59, 78, 79). */
  readonly number: number;
  /** ParseFirmwareImage's `model` (IdentifyHitachiFirmware's type), 1 to 15. */
  readonly type: number;
  /** The key slot's offset in the flash. */
  readonly keySlot: number;
  /** CalculateRevisionChecksum of every image of this revision, stock or LT-Plus. */
  readonly revisionChecksum: number;
  /** The checksum a stock drive stores at 0x3E7FC (CalculateFirmwareChecksum of the stock image). */
  readonly stockChecksum: number;
  /** CalculateFirmwareChecksum of the LT-Plus image (its stored word is 0). */
  readonly ltPlusChecksum: number;
  /** LT-Plus 2.0 for 0032 to 0059, 3.0 for 0078 and 0079. */
  readonly ltPlusVersion: '2.0' | '3.0';
  /** The date text the INQUIRY carries at [44..51]. */
  readonly date: string;
  /** The drive's internal RAM addresses of the flags the sim keeps (memory.inc, per revision). */
  readonly ram: {
    readonly driveFlags: number;
    readonly hostFlags: number;
    readonly powerFlags: number;
    readonly cmdPhase: number;
  };
  /** JungleFlasher's file names for the revision's stock and LT-Plus images. */
  readonly stockFile: string;
  readonly ltPlusFile: string;
  /** The patch sites of LT-Plus in the main firmware, [offset, length] (LT-Plus 2.0: its 14 runs, the stealth hook and the init hook among them). */
  readonly sites: readonly (readonly [number, number])[];
  /** The power-on init site LT-Plus patches (a jump to ltp_init_port), and 2.0's stealth hook site (copy_to_dram). */
  readonly initSite: number;
  readonly hookSite: number | null;
}

type Row = readonly [
  id: HitachiRevisionId,
  type: number,
  revisionChecksum: number,
  stockChecksum: number,
  ltPlusChecksum: number,
  date: string,
  ramColumn: number,
];

// The RAM columns of memory.inc: 0032, 0036, 0040, 0046, 0047, 0058, 0059, 0078, 0079.
const DRIVE_FLAGS = [0x594, 0x590, 0x594, 0x598, 0x598, 0x59c, 0x59c, 0x5b0, 0x5b0];
const HOST_FLAGS = [0x59a, 0x596, 0x59a, 0x59e, 0x59e, 0x5a2, 0x5a2, 0x5b6, 0x5b6];
const POWER_FLAGS = [0x5a1, 0x59d, 0x5a1, 0x5a5, 0x5a5, 0x5a9, 0x5a9, 0x5bd, 0x5bd];
const CMD_PHASE = [0x6d5, 0x6d1, 0x6d5, 0x6d9, 0x6d9, 0x6dd, 0x6dd, 0x6f1, 0x6f1];

const ROWS: readonly Row[] = [
  ['0032', 1, 0x2f0d9d76, 0x0c78d10d, 0x5862c85a, '05/04/07', 0],
  ['0036', 2, 0x1f90d17e, 0x101594d5, 0xa290d8bc, '05/06/20', 1],
  ['0040', 3, 0x673151c9, 0x21a5cf5e, 0x95a8ff1e, '05/07/13', 2],
  ['0046', 4, 0xfc84038c, 0xdf4b94ec, 0x7a564c9b, '05/07/27', 3],
  ['0047', 5, 0x010c5fd1, 0x33681cb6, 0x58878c60, '05/07/27', 4],
  ['0058', 6, 0xb2ce9a7e, 0x7f153102, 0x4df4b0a0, '06/01/10', 5],
  ['0059', 7, 0x0f14e0c6, 0x671788b9, 0xbad10549, '06/01/24', 6],
  ['0078-4b00', 8, 0x2df679d5, 0xda7f6caa, 0x3d804885, '06/05/25', 7],
  ['0078-4c30', 9, 0x9fc72e42, 0x16345fb6, 0xc0c983a7, '06/05/25', 7],
  ['0078-4d20', 10, 0xc098682c, 0x252bd54a, 0x76d5a63b, '06/05/25', 7],
  ['0078-4e10', 11, 0x5857b477, 0x6d957603, 0x29f5ec30, '06/05/25', 7],
  ['0079-4b00', 12, 0xa068c006, 0x657c07e1, 0xb73aa498, '06/05/25', 8],
  ['0079-4c30', 13, 0x30579292, 0x2688ed20, 0x38dbcc7c, '06/05/25', 8],
  ['0079-4d20', 14, 0x3c24a460, 0xac7f040c, 0xf89d0ba9, '06/05/25', 8],
  ['0079-4e10', 15, 0xcac9faa7, 0x034d6c96, 0xabfa7236, '06/05/25', 8],
];

/** LT-Plus 2.0's patch sites in the main firmware (offset, length), per revision: the runs where it differs from stock. */
const SITES_20: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  '0032': [
    [0x6658, 5],
    [0xa6e6, 1],
    [0x1c56d, 6],
    [0x26d97, 1],
    [0x26e6f, 5],
    [0x2ddf1, 3],
    [0x33779, 11],
    [0x340a5, 5],
    [0x351eb, 4],
    [0x351f3, 4],
    [0x3524e, 1],
    [0x3526a, 1],
    [0x352a6, 1],
    [0x352bb, 6],
  ],
  '0036': [
    [0x6658, 5],
    [0xa788, 1],
    [0x1c355, 6],
    [0x26bdb, 1],
    [0x26cec, 5],
    [0x2dd61, 3],
    [0x336fd, 11],
    [0x34029, 5],
    [0x3516f, 4],
    [0x35177, 4],
    [0x351d2, 1],
    [0x351ee, 1],
    [0x3522a, 1],
    [0x3523f, 6],
  ],
  '0040': [
    [0x665d, 5],
    [0xa7b2, 1],
    [0x1c810, 6],
    [0x270bd, 1],
    [0x271ce, 5],
    [0x2e243, 3],
    [0x33bdf, 11],
    [0x3450b, 5],
    [0x35658, 4],
    [0x35660, 4],
    [0x356bb, 1],
    [0x356d7, 1],
    [0x35713, 1],
    [0x35728, 6],
  ],
  '0046': [
    [0x665d, 5],
    [0xa80c, 1],
    [0x1c85c, 6],
    [0x27109, 1],
    [0x2721a, 5],
    [0x2e280, 3],
    [0x33c1c, 11],
    [0x34548, 5],
    [0x35695, 4],
    [0x3569d, 4],
    [0x356f8, 1],
    [0x35714, 1],
    [0x35750, 1],
    [0x35765, 6],
  ],
  '0047': [
    [0x665d, 5],
    [0xa80c, 1],
    [0x1c85c, 6],
    [0x27118, 1],
    [0x27229, 5],
    [0x2e296, 3],
    [0x33c32, 11],
    [0x3455e, 5],
    [0x356ab, 4],
    [0x356b3, 4],
    [0x3570e, 1],
    [0x3572a, 1],
    [0x35766, 1],
    [0x3577b, 6],
  ],
  '0058': [
    [0x665d, 5],
    [0xa813, 1],
    [0x1cacd, 6],
    [0x2737a, 1],
    [0x2748b, 5],
    [0x2e4f1, 3],
    [0x33e8d, 11],
    [0x347b9, 5],
    [0x35906, 4],
    [0x3590e, 4],
    [0x35969, 1],
    [0x35985, 1],
    [0x359c1, 1],
    [0x359d6, 6],
  ],
  '0059': [
    [0x665d, 5],
    [0xa813, 1],
    [0x1cacd, 6],
    [0x27389, 1],
    [0x2749a, 5],
    [0x2e507, 3],
    [0x33ea3, 11],
    [0x347cf, 5],
    [0x3591c, 4],
    [0x35924, 4],
    [0x3597f, 1],
    [0x3599b, 1],
    [0x359d7, 1],
    [0x359ec, 6],
  ],
};

export const HITACHI_REVISIONS: readonly HitachiRevision[] = ROWS.map(
  ([id, type, revisionChecksum, stockChecksum, ltPlusChecksum, date, column]): HitachiRevision => {
    const number = Number(id.slice(2, 4));
    const keySlot = number >= 78 ? Number('0x' + id.slice(5)) : 0x4f00;
    const ltPlusVersion = number >= 78 ? '3.0' : '2.0';
    const sites = SITES_20[id] ?? [[0x6681, 17]];
    const file = number >= 78 ? id.slice(2) : String(number);
    return {
      id,
      revision: id.slice(0, 4),
      number,
      type,
      keySlot,
      revisionChecksum,
      stockChecksum,
      ltPlusChecksum,
      ltPlusVersion,
      date,
      ram: {
        driveFlags: DRIVE_FLAGS[column]!,
        hostFlags: HOST_FLAGS[column]!,
        powerFlags: POWER_FLAGS[column]!,
        cmdPhase: CMD_PHASE[column]!,
      },
      stockFile: `orig${file}.bin`,
      ltPlusFile: `LTPlus-${file}-${ltPlusVersion}.bin`,
      sites,
      initSite: sites[0]![0],
      hookSite: ltPlusVersion === '2.0' ? (sites.find(([, length]) => length === 11)?.[0] ?? null) : null,
    };
  },
);

export function hitachiRevisionById(id: string): HitachiRevision {
  const found = HITACHI_REVISIONS.find((r) => r.id === id);
  if (!found)
    throw new Error(
      `Unknown Hitachi revision "${id}". Valid: ${HITACHI_REVISIONS.map((r) => r.id).join(', ')}`,
    );
  return found;
}

/** The revision whose CalculateRevisionChecksum `sum` is (IdentifyHitachiFirmware), or null. */
export function hitachiRevisionByChecksum(sum: number): HitachiRevision | null {
  return HITACHI_REVISIONS.find((r) => r.revisionChecksum === sum >>> 0) ?? null;
}

/** Form1::CalculateRevisionChecksum: words 0xB000 to 0x1AFF8, summed, negated (the last word, 0x1AFFC, is not in it). */
export function hitachiRevisionChecksum(image: Uint8Array): number {
  let sum = 0;
  for (let i = 0xb000; i + 4 < 0x1b000; i += 4) sum = (sum + word(image, i)) >>> 0;
  return (0 - sum) >>> 0;
}

/** Form1::CalculateFirmwareChecksum: words 0x6000 to 0x3E7F8, summed, negated (the stored word at 0x3E7FC is not in it). */
export function hitachiFirmwareChecksum(image: Uint8Array): number {
  let sum = 0;
  for (let i = 0x6000; i + 4 < 0x3e800; i += 4) sum = (sum + word(image, i)) >>> 0;
  return (0 - sum) >>> 0;
}

function word(image: Uint8Array, at: number): number {
  return (
    ((image[at] ?? 0) |
      ((image[at + 1] ?? 0) << 8) |
      ((image[at + 2] ?? 0) << 16) |
      ((image[at + 3] ?? 0) << 24)) >>>
    0
  );
}

function putWord(image: Uint8Array, at: number, value: number): void {
  image[at] = value & 0xff;
  image[at + 1] = (value >>> 8) & 0xff;
  image[at + 2] = (value >>> 16) & 0xff;
  image[at + 3] = (value >>> 24) & 0xff;
}

/** The IDENTIFY PACKET DEVICE data (256 bytes): the words the firmware's template has, the strings as ATA strings. */
export function hitachiIdentifyData(revision: HitachiRevision): Uint8Array {
  const data = new Uint8Array(256);
  const view = new DataView(data.buffer);
  view.setUint16(0, 0x85c0, true); // ATAPI, CD-ROM, removable, 12-byte packets
  const put = (firstWord: number, chars: number, text: string): void => {
    const padded = text.padEnd(chars, ' ').slice(0, chars);
    for (let i = 0; i < chars; i += 2) {
      data[firstWord * 2 + i] = padded.charCodeAt(i + 1);
      data[firstWord * 2 + i + 1] = padded.charCodeAt(i);
    }
  };
  put(10, 20, ''); // the serial: spaces
  put(23, 8, revision.revision); // the firmware revision, as the INQUIRY has it
  put(27, 40, 'HL-DT-STDVD-ROM GDR3120L');
  // The template's other words (the same in every revision): capabilities, DMA modes, versions.
  const words: ReadonlyArray<readonly [number, number]> = [
    [49, 0x0f00],
    [51, 0x0200],
    [53, 0x0006],
    [63, 0x0007],
    [64, 0x0003],
    [65, 0x0078],
    [66, 0x0078],
    [67, 0x0078],
    [68, 0x0078],
    [80, 0x007c],
    [81, 0x1819],
    [82, 0x4218],
    [83, 0x4000],
    [84, 0x4000],
    [85, 0x4218],
    [87, 0x4000],
    [88, 0x003f],
    [125, 0xfffe],
  ];
  for (const [w, value] of words) view.setUint16(w * 2, value, true);
  return data;
}

/** The INQUIRY data template the firmware keeps (96 bytes): header, identity at [8..35], "0BMBB   <date>" at [36..]. */
export function hitachiInquiryData(revision: HitachiRevision): Uint8Array {
  const data = new Uint8Array(0x60);
  data.set([0x05, 0x80, 0x00, 0x32, 0x5b, 0x00, 0x00, 0x00]);
  const text = `HL-DT-STDVD-ROM GDR3120L${revision.revision}0BMBB   ${revision.date}    `;
  for (let i = 0; i < text.length; i++) data[8 + i] = text.charCodeAt(i);
  data[8 + text.length] = 0x00;
  data[9 + text.length] = 0x01;
  return data;
}

export interface HitachiImageOptions {
  /** The revision, one of HITACHI_REVISIONS' ids. */
  revision: HitachiRevisionId;
  /** iXtreme LT-Plus (2.0 or 3.0 by revision) instead of stock. */
  ltPlus?: boolean;
  /** The drive key at the key slot; `null` leaves the slot blank (0x74). Default SIM_HITACHI_KEY. */
  key?: Uint8Array | null;
  /** The 20-byte serial at 0x4F80 (padded with NUL or cut). Default SIM_HITACHI_SERIAL. */
  serial?: string;
  /** Seeds the filler, so two images can differ in more than the key. Default 1. */
  seed?: number;
}

/** A 32-bit xorshift: filler is 0x40 | (random & 0x3F), which is none of the bytes of any signature JungleFlasher scans for. */
function filler(seed: number): () => number {
  let state = (seed * 2654435761 + 12345) >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return 0x40 | (state & 0x3f);
  };
}

function fill(image: Uint8Array, from: number, to: number, next: () => number): void {
  for (let i = from; i < to; i++) image[i] = next();
}

/**
 * The 16-byte blocks LT-Plus 2.0's stealth hides behind shadows, ascending: those of the patch sites, and, but on 0032
 * and 0036, the block of the checksum word (0x3E7F0), so the view's checksum is valid.
 */
export function hitachiShadowBlocks(revision: HitachiRevision): number[] {
  if (revision.ltPlusVersion !== '2.0') return [];
  const blocks = new Set<number>();
  for (const [at, length] of revision.sites) {
    blocks.add(at & ~0xf);
    blocks.add((at + length - 1) & ~0xf);
  }
  if (revision.number > 36) blocks.add(0x3e7f0);
  return [...blocks].sort((a, b) => a - b);
}

/** Build a synthetic Hitachi image (see the top of the file). */
export function buildHitachiImage(options: HitachiImageOptions): Uint8Array {
  const revision = hitachiRevisionById(options.revision);
  const ltPlus = options.ltPlus ?? false;
  const seed = options.seed ?? 1;
  const next = filler(seed);
  const image = new Uint8Array(HITACHI_IMAGE_SIZE).fill(0xff);

  // 0x0000: the header (filler), the boot code area stays blank; the recovery strings.
  fill(image, 0, 0x20, next);
  const identify = hitachiIdentifyData(revision);
  image.set(identify.subarray(0, 0xb2), HITACHI_RECOVERY_IDENTIFY);
  const inquiry = hitachiInquiryData(revision);
  image.set(inquiry.subarray(0, 0x3a), HITACHI_RECOVERY_INQUIRY);
  // 0x3000 to 0x3FFF: blank in stock; LT-Plus's code.
  // 0x4000: the parameter sector. Record, then erased bytes, the key, the vendor block with the serial.
  image.fill(0x74, 0x4000, 0x5000);
  image.fill(0xff, 0x4000, 0x4004);
  const key = options.key === undefined ? SIM_HITACHI_KEY : options.key;
  if (key) image.set(key.subarray(0, 16), revision.keySlot);
  image.fill(0xff, 0x4f80, 0x5000);
  image.fill(0, 0x4f80, 0x4f94);
  const serial = options.serial ?? SIM_HITACHI_SERIAL;
  for (let i = 0; i < Math.min(20, serial.length); i++) image[0x4f80 + i] = serial.charCodeAt(i);
  // 0x5000 to 0x5FFF: erased (0x74).
  image.fill(0x74, 0x5000, 0x6000);
  // 0x6000: the main firmware: the copyright text, then filler.
  const copyright = 'HL-DT-STDVD-ROM Copyright Hitachi,Ltd.2002 All rights reserved. ';
  for (let i = 0; i < copyright.length; i++) image[0x6000 + i] = copyright.charCodeAt(i);
  fill(image, 0x6040, 0x3e780, next);
  fill(image, 0x3e780, 0x3e7fc, next);
  image.fill(0x74, 0x3e800, HITACHI_IMAGE_SIZE);
  // The templates the drive answers from.
  image.set(inquiry, HITACHI_INQUIRY_OFFSET);
  image.set(identify, HITACHI_IDENTIFY_OFFSET);

  if (ltPlus) {
    // The stock image of the same options: the shadows hold its bytes (checksum word and fix-up included).
    const stock = buildHitachiImage({ ...options, ltPlus: false });
    const twoO = revision.ltPlusVersion === '2.0';
    fill(image, 0x3000, twoO ? 0x3968 : 0x3c48, next);
    image.fill(0xff, 0x37f0, 0x3800); // no version text: ParseFirmwareImage's first test
    image[0x3445] = 0xfc;
    if (twoO) {
      image[0x3474] = 0x5a;
      fill(image, 0x5000, 0x5a30, next);
    } else {
      image[0x3474] = 0;
      image[0x36b0] = 0x34;
      image[0x3800] = 0xfc;
    }
    // The patch sites: other bytes where stock has its instructions; the init site and the stealth hook are jumps
    // (0xDC, a 32-bit displacement relative to the jump), as the real ones are.
    for (const [at, length] of revision.sites) {
      for (let i = 0; i < length; i++) image[at + i] = (stock[at + i]! ^ 0x35) & 0xff || 0x35;
    }
    const jump = (at: number, target: number, total: number): void => {
      image[at] = 0xdc;
      putWord(image, at + 1, (target - at) >>> 0);
      image.fill(0xcb, at + 5, at + total); // nop
    };
    jump(revision.initSite, 0x3150, revision.sites[0]![1]);
    if (revision.hookSite !== null) {
      jump(revision.hookSite, 0x5000, 11);
      // The shadow table: the stock bytes of every hidden block, then the stock checksum word (the stealth view's).
      const blocks = hitachiShadowBlocks(revision);
      blocks.forEach((block, k) =>
        image.set(stock.subarray(block, block + 16), HITACHI_SHADOW_BASE + k * 16),
      );
    }
  }

  // The fix-up words and the checksum word.
  putWord(image, HITACHI_REVISION_FIXUP, 0);
  let sum = 0;
  for (let i = 0xb000; i + 4 < 0x1b000; i += 4) sum = (sum + word(image, i)) >>> 0;
  putWord(image, HITACHI_REVISION_FIXUP, (0 - revision.revisionChecksum - sum) >>> 0);
  putWord(image, HITACHI_FIRMWARE_FIXUP, 0);
  sum = 0;
  for (let i = 0x6000; i + 4 < 0x3e800; i += 4) sum = (sum + word(image, i)) >>> 0;
  const target = ltPlus ? revision.ltPlusChecksum : revision.stockChecksum;
  putWord(image, HITACHI_FIRMWARE_FIXUP, (0 - target - sum) >>> 0);
  putWord(image, HITACHI_CHECKSUM_WORD, ltPlus ? 0 : revision.stockChecksum);
  return image;
}
