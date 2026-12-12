// Synthetic firmware images for the FirmwareTool tests: JungleFlasher's own signature tables plus filler, laid out
// where ParseFirmwareImage looks. Never a real image: the filler is a counter, the keys are obvious patterns.

import { keyAt1A000, keyAt1B000, keyAt1C000, keyAt1E000 } from '../../src/firmware/signatures';

export const IMAGE_SIZE = 0x40000;

/** Where keyOffset + each of these is a byte of the drive key (ParseFirmwareImage, ApplyTargetInfoToImage). */
export const KEY_SCATTER = [
  0x138, 0xaec, 0x742, 0x680, 0xecd, 0xb34, 0x83f, 0x725, 0x52a, 0x201, 0x9df, 0x23, 0x4a0, 0x59a, 0x3fe,
  0xf49,
] as const;

/** The marker at 0x1D000 that selects each key sector. */
export const KEY_MARKER: Readonly<Record<number, Uint8Array>> = {
  0x1a000: keyAt1A000,
  0x1b000: keyAt1B000,
  0x1c000: keyAt1C000,
  0x1e000: keyAt1E000,
};

/** A synthetic key: `base`, `base + 1`, ... */
export function patternKey(base: number): Uint8Array {
  return Uint8Array.from({ length: 16 }, (_, i) => (base + i) & 0xff);
}

/** The key as upper-case hex, which is how the original shows it (the tests' keys are synthetic). */
export function keyHexText(key: Uint8Array): string {
  return [...key].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
}

/** 256 KB of bytes 0x01 to 0xF0: no zeros and no 0xFF, so nothing looks like an INQUIRY, IDENTIFY or erased flash. */
export function filler(seed = 1): Uint8Array {
  const image = new Uint8Array(IMAGE_SIZE);
  let state = (seed * 2654435761) >>> 0;
  for (let i = 0; i < image.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    image[i] = ((state >>> 24) % 0xf0) + 0x01;
  }
  return image;
}

export interface PhatOptions {
  /** The 256-byte signature ParseFirmwareImage recognises the image by. */
  signature: Uint8Array;
  /** 0x14100 for a phat (default); 0x14000 for the slim, LTU and Dl10n signatures. */
  signatureOffset?: number;
  /** Which key sector the marker at 0x1D000 selects (default 0x1C000). */
  keyOffset?: number;
  key?: Uint8Array;
  /** False: no key sector marker at 0x1D000 (an LTU or a slim image has none). Default true. */
  marker?: boolean;
  /** The barcode at 0x1FF00 (20 characters, space padded). */
  barcode?: string;
  seed?: number;
}

/** An image of a phat (or any image found by its signature): the signature, the key marker, the key and the serial. */
export function signatureImage(options: PhatOptions): Uint8Array {
  const image = filler(options.seed ?? 1);
  image.set(options.signature.subarray(0, 0x100), options.signatureOffset ?? 0x14100);
  const keyOffset = options.keyOffset ?? 0x1c000;
  const marker = KEY_MARKER[keyOffset];
  if (marker && options.marker !== false) image.set(marker, 0x1d000);
  const key = options.key ?? patternKey(0xa0);
  KEY_SCATTER.forEach((offset, i) => {
    image[keyOffset + offset] = key[i] ?? 0;
  });
  const barcode = (options.barcode ?? 'D600CGSYNTHETIC00').padEnd(20, ' ');
  for (let i = 0; i < 20; i++) image[0x1ff00 + i] = barcode.charCodeAt(i);
  return image;
}

/** A File as the picker gives one. */
export function fileOf(bytes: Uint8Array, name: string): File {
  return new File([new Uint8Array(bytes)], name);
}
