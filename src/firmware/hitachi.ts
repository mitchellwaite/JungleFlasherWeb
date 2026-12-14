// The GDR3120L's firmware images: what ParseFirmwareImage's Hitachi branch and IdentifyHitachiFirmware keep in
// tables and loops (Form1.h). Pure functions over a 256 KB image; the Form1 methods are in app/hitachifw.ts.

/**
 * The "revision checksum" of CalculateRevisionChecksum and IdentifyHitachiFirmware: the words from 0xB000 up to
 * 0x1B000, each added the next time round, so the last word read (0x1AFFC) is not in the sum; the result is the
 * negated sum, kept unsigned (the original's `int` return is signed, its `unsigned int` sum is not).
 */
export function revisionChecksum(image: Uint8Array): number {
  let word = 0;
  let sum = 0;
  for (let i = 0xb000; i < 0x1b000; i += 4) {
    sum = (sum + word) >>> 0;
    word = ((image[i + 3]! << 24) | (image[i + 2]! << 16) | (image[i + 1]! << 8) | image[i]!) >>> 0;
  }
  return (0 - sum) >>> 0;
}

/**
 * The firmware checksum of CalculateFirmwareChecksum: the same loop over 0x6000 to 0x3E800, whose last word read is
 * the stored checksum at 0x3E7FC, so it is not in the sum.
 */
export function firmwareChecksum(image: Uint8Array): number {
  let word = 0;
  let sum = 0;
  for (let i = 0x6000; i < 0x3e800; i += 4) {
    sum = (sum + word) >>> 0;
    word = ((image[i + 3]! << 24) | (image[i + 2]! << 16) | (image[i + 1]! << 8) | image[i]!) >>> 0;
  }
  return (0 - sum) >>> 0;
}

/** The revision checksums IdentifyHitachiFirmware knows, by model 1 to 15 (index + 1). */
export const HITACHI_REVISION_SUMS: readonly number[] = [
  0x2f0d9d76, 0x1f90d17e, 0x673151c9, 0xfc84038c, 0x010c5fd1, 0xb2ce9a7e, 0x0f14e0c6, 0x2df679d5, 0x9fc72e42,
  0xc098682c, 0x5857b477, 0xa068c006, 0x30579292, 0x3c24a460, 0xcac9faa7,
];

/** ParseFirmwareImage's osig and key offset for each model 1 to 15 (index + 1). */
export const HITACHI_MODELS: readonly (readonly [osig: string, keyOffset: number])[] = [
  ['HL-DT-STDVD-ROM GDR3120L0032', 0x4f00],
  ['HL-DT-STDVD-ROM GDR3120L0036', 0x4f00],
  ['HL-DT-STDVD-ROM GDR3120L0040', 0x4f00],
  ['HL-DT-STDVD-ROM GDR3120L0046', 0x4f00],
  ['HL-DT-STDVD-ROM GDR3120L0047', 0x4f00],
  ['HL-DT-STDVD-ROM GDR3120L0058', 0x4f00],
  ['HL-DT-STDVD-ROM GDR3120L0059', 0x4f00],
  ['HL-DT-STDVD-ROM GDR3120L0078', 0x4b00],
  ['HL-DT-STDVD-ROM GDR3120L0078', 0x4c30],
  ['HL-DT-STDVD-ROM GDR3120L0078', 0x4d20],
  ['HL-DT-STDVD-ROM GDR3120L0078', 0x4e10],
  ['HL-DT-STDVD-ROM GDR3120L0079', 0x4b00],
  ['HL-DT-STDVD-ROM GDR3120L0079', 0x4c30],
  ['HL-DT-STDVD-ROM GDR3120L0079', 0x4d20],
  ['HL-DT-STDVD-ROM GDR3120L0079', 0x4e10],
];

/** IdentifyHitachiFirmware's model, 1 to 15, for an image's revision checksum; 0 when it is none of them. */
export function hitachiModel(image: Uint8Array): number {
  return HITACHI_REVISION_SUMS.indexOf(revisionChecksum(image)) + 1;
}
