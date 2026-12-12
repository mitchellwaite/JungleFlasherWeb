// The simulated Lite-On phat's flash image: 256 KB that ParseFirmwareImage identifies as a Lite-On phat (type 4,
// subtype 1, the 7485), built from JungleFlasher's own signature table plus filler, with a synthetic drive key
// and serial block where the parser reads them. Never a real image: the filler is a counter, the key an obvious
// pattern, the serial the profile's synthetic barcode.
//
// Where the parser reads (ParseFirmwareImage, the final else branch for an image with no INQUIRY at 0x2000 to
// 0x3000): the signature fwSig7485_fb at 0x14100 (0x100 bytes); a 6-byte marker at 0x1D000 that picks the key
// sector (keyOffset 0x1A000, 0x1C000, 0x1E000 or 0x1B000); the key's 16 bytes scattered over that sector at the
// offsets in PHAT_KEY_SCATTER; the serial block at 0x1FF00.

import { fwSig7485_fb } from '../../generated/data/form1_data';

export const PHAT_IMAGE_SIZE = 0x40000;
export const PHAT_SIGNATURE_OFFSET = 0x14100;
export const PHAT_SIGNATURE_LENGTH = 0x100;
export const PHAT_SERIAL_OFFSET = 0x1ff00;
export const PHAT_MARKER_OFFSET = 0x1d000;

/** keyOffset + each of these is where key[i] sits (ParseFirmwareImage). */
export const PHAT_KEY_SCATTER = [
  0x138, 0xaec, 0x742, 0x680, 0xecd, 0xb34, 0x83f, 0x725, 0x52a, 0x201, 0x9df, 0x23, 0x4a0, 0x59a, 0x3fe,
  0xf49,
] as const;

/** The 6 bytes at 0x1D000 that select each key sector (keyAt1A000, 1C000, 1E000, 1B000 in the parser). */
export const PHAT_KEY_MARKERS: readonly { keyOffset: number; marker: readonly number[] }[] = [
  { keyOffset: 0x1a000, marker: [0xf1, 0x4c, 0xb6, 0x79, 0x4b, 0xab] },
  { keyOffset: 0x1c000, marker: [0xd9, 0x6c, 0x0a, 0x27, 0x5f, 0x52] },
  { keyOffset: 0x1e000, marker: [0xd6, 0x04, 0x68, 0x38, 0xd0, 0x63] },
  { keyOffset: 0x1b000, marker: [0x9c, 0x4d, 0xc9, 0x5a, 0x23, 0xd0] },
];

/** The synthetic drive key every simulated phat has: an obvious pattern, A0 A1 A2 ... AF. */
export const SIM_PHAT_KEY: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);

/** A different synthetic key, for an image that carries another drive's key: 50 51 52 ... 5F. */
export const SIM_OTHER_PHAT_KEY: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 0x50 + i);

/** The serial block's first 20 bytes: the profile's synthetic barcode, space padded. */
export const SIM_PHAT_SERIAL = 'D600CGSYNTHETIC00   ';

export interface PhatImageOptions {
  /** The drive key to embed. Default SIM_PHAT_KEY. */
  key?: Uint8Array;
  /** The 20-byte serial. Default SIM_PHAT_SERIAL. */
  serial?: string;
  /** Which key sector (0x1A000, 0x1C000, 0x1E000 or 0x1B000). Default 0x1C000. */
  keyOffset?: number;
  /** Seeds the filler, so two images can differ in more than the key. Default 1. */
  seed?: number;
}

/** The key a phat image carries, found as ParseFirmwareImage finds it, or null if no key sector marker matches. */
export function readPhatImageKey(image: Uint8Array): Uint8Array | null {
  for (const { keyOffset, marker } of PHAT_KEY_MARKERS) {
    if (marker.every((b, i) => image[PHAT_MARKER_OFFSET + i] === b)) {
      return Uint8Array.from(PHAT_KEY_SCATTER, (offset) => image[keyOffset + offset] ?? 0);
    }
  }
  return null;
}

/** Whether the image has a running firmware's signature area (not blank): the sim's test for "the drive boots". */
export function phatImageRuns(image: Uint8Array): boolean {
  const area = image.subarray(PHAT_SIGNATURE_OFFSET, PHAT_SIGNATURE_OFFSET + PHAT_SIGNATURE_LENGTH);
  return !area.every((b) => b === 0xff) && !area.every((b) => b === 0x00);
}

/** A synthetic 7485 phat image (see the file's header). */
export function buildPhatImage(options: PhatImageOptions = {}): Uint8Array {
  const image = new Uint8Array(PHAT_IMAGE_SIZE);
  // Filler: a counter mixed so that no byte run looks like erased flash (0xFF) or like JungleFlasher's INQUIRY
  // pattern (05 80 00 32 ..), which would make the parser take the image for a dummy file.
  let state = ((options.seed ?? 1) * 2654435761) >>> 0;
  for (let i = 0; i < image.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    image[i] = ((state >>> 24) % 0xf0) + 0x01; // 0x01 to 0xF0
  }
  image.set(fwSig7485_fb.subarray(0, PHAT_SIGNATURE_LENGTH), PHAT_SIGNATURE_OFFSET);

  const keyOffset = options.keyOffset ?? 0x1c000;
  const entry = PHAT_KEY_MARKERS.find((m) => m.keyOffset === keyOffset);
  if (!entry) throw new Error(`Not a key sector offset: 0x${keyOffset.toString(16)}`);
  image.set(entry.marker, PHAT_MARKER_OFFSET);
  const key = options.key ?? SIM_PHAT_KEY;
  PHAT_KEY_SCATTER.forEach((offset, i) => {
    image[keyOffset + offset] = key[i] ?? 0;
  });

  const serial = (options.serial ?? SIM_PHAT_SERIAL).padEnd(20, ' ').slice(0, 20);
  for (let i = 0; i < 20; i++) image[PHAT_SERIAL_OFFSET + i] = serial.charCodeAt(i);
  return image;
}
