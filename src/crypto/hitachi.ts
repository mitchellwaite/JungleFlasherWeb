// JungleFlasher's Hitachi firmware cipher (Form1.cpp): each 32-bit big-endian word is XORed with 0x8B8B8B8B and
// its bits permuted (encrypt), or permuted back and XORed (decrypt). Not a standard cipher. The original's are
// Form1 methods; here they are free functions. EncryptHitachiFirmware also encrypts the BenQ unlock's magic key
// blocks (UnlockBenqDrive, phase 5); DecryptHitachiFirmware is phase 7's encrypted Hitachi images, and the
// simulated BenQ's check of the blocks it is sent.

/** Form1::PermuteWordBits: bit i of the result, from the top, is bit perm[i] of `value`. */
export function PermuteWordBits(value: number, perm: readonly number[]): number {
  // PermuteWordBits
  let result = 0;
  for (let i = 0; i < 32; i++) {
    const p = perm[i]!;
    const bit = ((value >>> 0) & ((1 << p) >>> 0)) >>> p;
    result = ((result << 1) | bit) >>> 0;
  }
  return result >>> 0;
}

const ENCRYPT_PERM = [
  22, 27, 3, 10, 14, 16, 1, 28, 26, 7, 15, 21, 5, 19, 29, 12, 2, 11, 24, 20, 13, 18, 4, 30, 9, 17, 23, 0, 6,
  31, 8, 25,
] as const;

const DECRYPT_PERM = [
  2, 8, 17, 24, 30, 23, 0, 13, 5, 31, 20, 12, 18, 10, 6, 26, 21, 27, 11, 16, 14, 28, 7, 1, 22, 3, 19, 9, 29,
  15, 25, 4,
] as const;

function readWord(src: Uint8Array, i: number): number {
  return (
    (((src[i] ?? 0) << 24) | ((src[i + 1] ?? 0) << 16) | ((src[i + 2] ?? 0) << 8) | (src[i + 3] ?? 0)) >>> 0
  );
}

function writeWord(dest: Uint8Array, i: number, word: number): void {
  dest[i] = (word >>> 24) & 0xff;
  dest[i + 1] = (word >>> 16) & 0xff;
  dest[i + 2] = (word >>> 8) & 0xff;
  dest[i + 3] = word & 0xff;
}

/** Form1::EncryptHitachiFirmware: `length` bytes of `src` into `dest`, a word (4 bytes) at a time. */
export function EncryptHitachiFirmware(src: Uint8Array, dest: Uint8Array, length: number): void {
  // EncryptHitachiFirmware
  for (let i = 0; i < length; i += 4) {
    let word = readWord(src, i);
    word = (word ^ 0x8b8b8b8b) >>> 0;
    word = PermuteWordBits(word, ENCRYPT_PERM);
    writeWord(dest, i, word);
  }
}

/** Form1::DecryptHitachiFirmware: the inverse of EncryptHitachiFirmware. */
export function DecryptHitachiFirmware(src: Uint8Array, dest: Uint8Array, length: number): void {
  // DecryptHitachiFirmware
  for (let i = 0; i < length; i += 4) {
    let word = readWord(src, i);
    word = PermuteWordBits(word, DECRYPT_PERM);
    word = (word ^ 0x8b8b8b8b) >>> 0;
    writeWord(dest, i, word);
  }
}
