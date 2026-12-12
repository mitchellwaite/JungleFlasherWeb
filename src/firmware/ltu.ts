// The LTU's key cipher: a bit permutation of each byte and an XOR with a fixed pad (Form1.h's PermuteByteBits,
// DecodeLtuKey and EncodeLtuKey; Form1.cpp's PermuteWordBits).

/** PermuteWordBits(value, perm): bit perm[i] of value becomes bit 31 - i of the result. */
export function PermuteWordBits(value: number, perm: readonly number[]): number {
  let result = 0;
  for (let i = 0; i < 32; i++) {
    const p = perm[i] ?? 0;
    const bit = ((value & (1 << p)) >>> p) & 1;
    result = ((result << 1) | bit) >>> 0;
  }
  return result >>> 0;
}

/** PermuteByteBits(value, perm): bit perm[i] of value becomes bit 7 - i of the result. */
export function PermuteByteBits(value: number, perm: readonly number[]): number {
  let result = 0;
  for (let i = 0; i < 8; i++) {
    const p = perm[i] ?? 0;
    const bit = ((value & (1 << p)) >> p) & 1;
    result = ((result << 1) | bit) & 0xff;
  }
  return result;
}

const LTU_KEY_PAD = Uint8Array.of(
  0x6f,
  0x9f,
  0xa3,
  0xbf,
  0x3a,
  0x23,
  0xbb,
  0xad,
  0x6f,
  0x3b,
  0xee,
  0xfe,
  0x2d,
  0x7d,
  0x7c,
  0xbc,
);

/** DecodeLtuKey(src, dest): the 16 bytes at src, permuted and XORed with the pad, into dest. */
export function DecodeLtuKey(src: Uint8Array, dest: Uint8Array): void {
  const perm = [5, 4, 1, 0, 7, 6, 3, 2];
  for (let i = 0; i < 16; i++) {
    const out = PermuteByteBits(src[i] ?? 0, perm);
    dest[i] = out ^ (LTU_KEY_PAD[i] ?? 0);
  }
}

/** EncodeLtuKey(src, dest): the inverse of DecodeLtuKey. */
export function EncodeLtuKey(src: Uint8Array, dest: Uint8Array): void {
  const perm = [3, 2, 7, 6, 1, 0, 5, 4];
  for (let i = 0; i < 16; i++) {
    const inn = (src[i] ?? 0) ^ (LTU_KEY_PAD[i] ?? 0);
    dest[i] = PermuteByteBits(inn, perm);
  }
}
