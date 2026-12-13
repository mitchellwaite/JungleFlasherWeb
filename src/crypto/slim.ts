// The Lite-On slims' (DG-16D4S, DG-16D5S) constants and block routines, from Form1.h: ComputeSlimUnlockPassword,
// ComputeSlimUnlockPasswordD5S, DeriveSlimSessionKey, ComputeSlimAuthMac, ShiftBlockLeftOneBit, and the constants
// of ReadDriveBlockSecure and VerifySlimDriveKey. They are here, not in app/slimsecure.ts, so that the simulated
// drive (usb/sim/slimsecure.ts), which answers with the same computations, uses the same code. The Form1 methods
// of those names (app/slimsecure.ts) call these.
//
// The values are JungleFlasher's own secrets, copied from the decompilation; they are used here and nowhere else.

import { AesEncryptCbcBlock } from './aes';

const text = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** ComputeSlimUnlockPassword's key (DG-16D4S). */
export const SLIM_UNLOCK_KEY = Uint8Array.of(
  0xdc,
  0xaf,
  0x0b,
  0xc0,
  0xfb,
  0x2c,
  0xf6,
  3,
  0x83,
  0x0d,
  0x0a,
  0x96,
  0xc5,
  0xa5,
  0x3e,
  0xd9,
);
/** ComputeSlimUnlockPasswordD5S's key (DG-16D5S). */
export const SLIM2_UNLOCK_KEY = Uint8Array.of(
  0xf7,
  0xb3,
  0xcc,
  0xd6,
  0xe8,
  0x21,
  0xce,
  0xc5,
  0x70,
  0xfc,
  0xaa,
  0x86,
  0x2d,
  0x2f,
  0x65,
  7,
);
/** The IV of both unlock passwords: 16, 17, ... 31. */
export const SLIM_UNLOCK_IV = Uint8Array.of(16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31);
/** The secure channel's constants (ReadDriveBlockSecure, SendSecurePage24Command, ReadSecureModePage). */
export const SECURE_JUNGLE = Uint8Array.of(...text('Jungle Flasher '), 0);
export const SECURE_IV = Uint8Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
export const SECURE_COMMADORE = text('Commadore 4 ever');
/** VerifySlimDriveKey's `genuine` constant. */
export const SLIM_GENUINE = text('GENUINE XBOX ODD');

/** ComputeSlimUnlockPassword: AES of INQUIRY's 16 bytes at 96 with the D4S's key and the fixed IV. */
export function slimUnlockPassword(inquiry96: Uint8Array): Uint8Array {
  const out = new Uint8Array(16);
  AesEncryptCbcBlock(SLIM_UNLOCK_KEY, SLIM_UNLOCK_IV, inquiry96.slice(0, 16), out);
  return out;
}

/** ComputeSlimUnlockPasswordD5S: the same with the D5S's key, and 0xFF for a blank (all spaces) barcode. */
export function slim2UnlockPassword(inquiry96: Uint8Array): Uint8Array {
  const input = inquiry96.slice(0, 16);
  if (input.every((b) => b === 32)) input.fill(0xff);
  const out = new Uint8Array(16);
  AesEncryptCbcBlock(SLIM2_UNLOCK_KEY, SLIM_UNLOCK_IV, input, out);
  return out;
}

/** ShiftBlockLeftOneBit: the 16 bytes as one big-endian number, shifted left a bit, in place. */
export function shiftBlockLeftOneBit(block: Uint8Array): void {
  const shifted = new Uint8Array(16);
  shifted[15] = (block[15]! << 1) & 0xfe;
  for (let i = 14; i >= 0; i--) shifted[i] = ((block[i]! << 1) & 0xfe) | ((block[i + 1]! >> 7) & 1);
  block.set(shifted);
}

/**
 * DeriveSlimSessionKey: 128 rounds, each shifting a counter (which starts at 1) and the seed left a bit (the seed
 * is consumed, as in the original), ORing the seed's top bit into the counter's last byte together with what is
 * left there, and encrypting the counter with the previous result as the key. Returns 1.
 */
export function deriveSlimSessionKey(baseKey: Uint8Array, seed: Uint8Array, derived: Uint8Array): number {
  const ctr = new Uint8Array(16);
  const iv = new Uint8Array(16);
  const out = new Uint8Array(16);
  ctr[15] = 1;
  derived.set(baseKey.subarray(0, 16));
  for (let i = 128; i > 0; i--) {
    shiftBlockLeftOneBit(ctr);
    const carry = ctr[15]!;
    let bit = seed[0]!;
    bit = bit >> 7;
    bit = bit | carry;
    ctr[15] = bit & 0xff;
    shiftBlockLeftOneBit(seed);
    AesEncryptCbcBlock(derived, iv, ctr, out);
    derived.set(out);
  }
  return 1;
}

/** ComputeSlimAuthMac: `keys` is 32 bytes, the two AES keys of two rounds over `message`. */
export function computeSlimAuthMac(message: Uint8Array, keys: Uint8Array, mac: Uint8Array): void {
  const block = new Uint8Array(16);
  const enc = new Uint8Array(16);
  const iv = new Uint8Array(16);
  block.set(message.subarray(0, 16));
  AesEncryptCbcBlock(keys, iv, block, enc);
  for (let i = 0; i < 16; i++) block[i] = block[i]! ^ enc[i]!;
  AesEncryptCbcBlock(keys.subarray(16), iv, block, enc);
  for (let i = 0; i < 16; i++) block[i] = block[i]! ^ enc[i]!;
  mac.set(block);
}
