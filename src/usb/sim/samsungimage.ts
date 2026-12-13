// The simulated Samsung TS-H943's flash image: 256 KB that ParseFirmwareImage identifies as a Samsung (type 1),
// with a synthetic INQUIRY, IDENTIFY and drive key where the parser reads them. Never a real image: the filler is a
// counter, the strings are the simulator's, the key an obvious pattern.
//
// Where the parser reads (ParseFirmwareImage's branch for an INQUIRY found at 0x20B4):
// - The INQUIRY, the first `05 80 00 32 .. 00 .. 00` from 0x2000; at 0x20B4 it is a Samsung.
// - The IDENTIFY, the first `C0 85 00 00 00 00` from 0x2000. Its offset, 0x2400, is the sim's choice.
// - The model: an MS25 when bytes 0x868, 0x869 and 0x86E are E6 A0 BD, else an MS28 (this image's default).
// - The version: a text at 0xFFE0 if that byte is neither 0 nor 0xFF, else the iXtreme LT or LT v1.9 marker at
//   0x2380 (LT v1.9 becomes v2.0 with 2 at 0x5000 and v2.01 with 0x16 at 0x5D4B), else "Stock". This image is
//   stock unless `lt201` is set.
// - The key records, 42 bytes from 0x4016: the key is 4 bytes into the record before the first blank (20 x 0xFF)
//   one. A drive appends a record each time a key is written to it (the Sammy unlock's stage 3, Write Key), so the
//   last one is its key; RepairSamsungKeySector goes back past bad ones. Here the records are `keys` (default one,
//   SIM_SAMSUNG_KEY), then blank to 0x5000.

import { samsungLt19 } from '../../firmware/signatures';

export const SAMSUNG_IMAGE_SIZE = 0x40000;
export const SAMSUNG_INQUIRY_OFFSET = 0x20b4;
export const SAMSUNG_IDENTIFY_OFFSET = 0x2400;
/** The first key record; its key is 4 bytes in (0x401A). */
export const SAMSUNG_KEY_RECORDS = 0x4016;
export const SAMSUNG_KEY_RECORD_SIZE = 42;

/** The identity an MS28's INQUIRY carries at [8..35] (ParseFirmwareImage's osig for it). */
export const SAMSUNG_MS28_IDENTITY = 'TSSTcorpDVD-ROM TS-H943Ams28';

/** The synthetic drive key every simulated Samsung has: an obvious pattern, 50 51 52 ... 5F. */
export const SIM_SAMSUNG_KEY: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 0x50 + i);

export interface SamsungImageOptions {
  /** The key records' keys, oldest first (the last is the drive's key). Default [SIM_SAMSUNG_KEY]. */
  keys?: readonly Uint8Array[];
  /** An MS25 (the marker bytes at 0x868). Default false: an MS28. */
  ms25?: boolean;
  /** Mark the image as LT v2.01 (the LT v1.9 marker at 0x2380 and 0x16 at 0x5D4B). Default false: stock. */
  lt201?: boolean;
  /** Seeds the filler, so two images can differ in more than the key. Default 1. */
  seed?: number;
}

/** The 96-byte INQUIRY the image carries: the fixed header the parser looks for, the identity, spaces. */
export function samsungInquiry(identity = SAMSUNG_MS28_IDENTITY): Uint8Array {
  const data = new Uint8Array(96).fill(0x20);
  data.set([0x05, 0x80, 0x00, 0x32, 0x5b, 0x00, 0x00, 0x00]);
  for (let i = 0; i < 28; i++) data[8 + i] = identity.charCodeAt(i);
  return data;
}

/** The 180-byte IDENTIFY PACKET DEVICE the image carries, its strings byte-swapped (sim's choice of content). */
export function samsungIdentify(): Uint8Array {
  const data = new Uint8Array(180);
  data.set([0xc0, 0x85, 0x00, 0x00, 0x00, 0x00]);
  const put = (at: number, text: string, length: number): void => {
    const padded = text.padEnd(length, ' ');
    for (let i = 0; i < length; i += 2) {
      data[at + i] = padded.charCodeAt(i + 1);
      data[at + i + 1] = padded.charCodeAt(i);
    }
  };
  put(20, 'SYNTHETICSAMSUNG00', 20);
  put(46, 'ms28', 8);
  put(54, 'TSSTcorp DVD-ROM TS-H943A', 40);
  return data;
}

/** A key record: 4 header bytes (sim's choice), the key, 22 bytes of zero. */
export function samsungKeyRecord(key: Uint8Array): Uint8Array {
  const record = new Uint8Array(SAMSUNG_KEY_RECORD_SIZE);
  record.set([0x4b, 0x45, 0x59, 0x00]);
  record.set(key.subarray(0, 16), 4);
  return record;
}

/** Where the first blank key record is, or null if every record up to 0x5000 is used. */
export function samsungFreeKeyRecord(image: Uint8Array): number | null {
  for (let n = SAMSUNG_KEY_RECORDS; n + SAMSUNG_KEY_RECORD_SIZE <= 0x5000; n += SAMSUNG_KEY_RECORD_SIZE) {
    let blank = true;
    for (let i = 0; i < 20; i++) if (image[n + i] !== 0xff) blank = false;
    if (blank) return n;
  }
  return null;
}

/** The key a Samsung image carries, found as ParseFirmwareImage finds it, or null if it finds none. */
export function readSamsungImageKey(image: Uint8Array): Uint8Array | null {
  const free = samsungFreeKeyRecord(image);
  if (free === null || free > 0x49e0) return null;
  const at = free - SAMSUNG_KEY_RECORD_SIZE + 4;
  return image.slice(at, at + 16);
}

/** The firmware runs: the INQUIRY is where a Samsung's is (a blank or wrong chip has none, so only the boot ROM runs). */
export function samsungImageRuns(image: Uint8Array): boolean {
  return image[SAMSUNG_INQUIRY_OFFSET] === 0x05 && image[SAMSUNG_INQUIRY_OFFSET + 1] === 0x80;
}

/** A synthetic Samsung image (see the file's header). */
export function buildSamsungImage(options: SamsungImageOptions = {}): Uint8Array {
  const img = new Uint8Array(SAMSUNG_IMAGE_SIZE);
  // Filler: 0x01 to 0xF0, never 0 (so no stray INQUIRY or IDENTIFY header) and never a blank 0xFF row.
  let x = (options.seed ?? 1) >>> 0;
  for (let i = 0; i < img.length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    img[i] = 1 + ((x >>> 16) % 0xf0);
  }
  img.set(samsungInquiry(), SAMSUNG_INQUIRY_OFFSET);
  img.set(samsungIdentify(), SAMSUNG_IDENTIFY_OFFSET);
  if (options.ms25) {
    img[0x868] = 0xe6;
    img[0x869] = 0xa0;
    img[0x86e] = 0xbd;
  } else img[0x868] = 0x11;
  img[0xffe0] = 0;
  img[0x2380] = 0x11; // neither LT marker unless lt201
  if (options.lt201) {
    img.set(samsungLt19, 0x2380);
    img[0x5000] = 0x01;
    img[0x5d4b] = 0x16;
  }
  img.fill(0xff, SAMSUNG_KEY_RECORDS, 0x5000);
  let at = SAMSUNG_KEY_RECORDS;
  for (const key of options.keys ?? [SIM_SAMSUNG_KEY]) {
    img.set(samsungKeyRecord(key), at);
    at += SAMSUNG_KEY_RECORD_SIZE;
  }
  return img;
}
