// The DG-16D4S key sector's cipher (Form1.h DecryptKeySector0225/0401/1071, VerifyExtractedKeySector* and
// VerifySourceKeySector*, which repeat the same steps with a different secret): pure functions on bytes, so the
// Form1 methods (app/slimfw.ts) and the simulator's synthetic images (usb/sim/slimimage.ts) share them.
//
// The drive key is not stored in the 4 KB key sector in the clear. The sector's secret (one per revision), XORed
// with 16 bytes of the drive's serial, is an AES key; two blocks encrypted with it pick, nibble by nibble, 16
// positions in the sector (one per low nibble 0..15); the 16 bytes found there are the key, encrypted.
// The 9504 and 0272 revisions keep the key as is, scattered (ParseFirmwareImage, VerifySourceKeySector9504).

import { AesDecryptCbcBlock, AesEncryptCbcBlock } from '../crypto/aes';

/** The three revisions with an encrypted key sector: 0225 (subtype 2), 0401 (3) and 1071 (5). */
export type SlimKeyRevision = '0225' | '0401' | '1071';

/** Each revision's secret (from the original's three Decrypt/Verify methods; JungleFlasher's, kept to src/). */
const SLIM_SECRETS: Readonly<Record<SlimKeyRevision, Uint8Array>> = {
  '0225': Uint8Array.from([
    0xc3, 0xdc, 0x12, 0x5b, 0x6e, 0x55, 0xb7, 0x38, 0x2b, 0xce, 0xf1, 0xbe, 0x13, 0x36, 0x44, 0x1e,
  ]),
  '0401': Uint8Array.from([
    0x11, 0xb1, 0x61, 0x05, 0xfc, 0x2a, 0x43, 0x20, 0xca, 0x81, 0xb8, 0x4f, 0xb5, 0x5c, 0xea, 0x7a,
  ]),
  '1071': Uint8Array.from([
    0xed, 0x58, 0x98, 0x34, 0x51, 0x05, 0x59, 0x5b, 0xb1, 0xe3, 0xdf, 0xe6, 0x0f, 0xe5, 0xac, 0x1c,
  ]),
};

/** The slim subtype (ParseFirmwareImage's) of each encrypted revision. */
export const SLIM_SUBTYPE_REVISION: Readonly<Record<number, SlimKeyRevision>> = {
  2: '0225',
  3: '0401',
  5: '1071',
};

/** The AES key and the 16 sector positions a revision and a serial give (the steps shared by every method). */
function slimKeySectorPlan(
  secret: Uint8Array,
  serial: Uint8Array,
): { aesKey: Uint8Array; index: Uint16Array } {
  const iv = new Uint8Array(16);
  const aesKey = new Uint8Array(16);
  const enc1 = new Uint8Array(16);
  const enc2 = new Uint8Array(16);
  const lo = new Uint8Array(16);
  const hi = new Uint8Array(16);
  const nibbles = new Uint8Array(16);
  const adj = new Uint8Array(16);
  const index = new Uint16Array(16);
  for (let i = 0; i < 16; i++) aesKey[i] = serial[i]! ^ secret[i]!;
  AesEncryptCbcBlock(aesKey, secret, iv, enc1);
  for (let i = 0; i < 16; i++) lo[i] = (enc1[i]! & 0x0f) << 4;
  AesEncryptCbcBlock(aesKey, enc1, iv, enc2);
  for (let i = 0; i < 16; i++) hi[i] = (enc2[i]! & 0xf0) >> 4;
  for (let i = 0; i < 16; i++) nibbles[i] = hi[i]! | lo[i]!;
  for (let i = 0; i < 16; i++) {
    adj[i] = nibbles[i]!;
    if ((nibbles[i]! & 0x0f) === 0x0f) adj[i] = adj[i]! - 1;
  }
  for (let i = 0; i < 16; i++) index[i] = (adj[i]! << 4) | i;
  return { aesKey, index };
}

/**
 * The key a key sector holds: `table` is the 0x1000-byte sector, `serial` the 16 bytes from the serial block's
 * second byte (image 0x1FF01, or INQUIRY byte 97). Returns the 16 key bytes.
 */
export function SlimKeyFromSector(
  revision: SlimKeyRevision,
  table: Uint8Array,
  serial: Uint8Array,
): Uint8Array {
  const secret = SLIM_SECRETS[revision];
  const { aesKey, index } = slimKeySectorPlan(secret, serial);
  const block = new Uint8Array(16);
  const plain = new Uint8Array(16);
  for (let i = 0; i < 16; i++) block[i] = table[index[i]!]!;
  AesDecryptCbcBlock(aesKey, secret, block, plain);
  return plain;
}

/**
 * The inverse, for synthetic images: writes `key`, encrypted for `serial`, into the 0x1000-byte `table` (the
 * 16 positions SlimKeyFromSector reads; the rest of the table is untouched).
 */
export function SlimKeyIntoSector(
  revision: SlimKeyRevision,
  table: Uint8Array,
  serial: Uint8Array,
  key: Uint8Array,
): void {
  const secret = SLIM_SECRETS[revision];
  const { aesKey, index } = slimKeySectorPlan(secret, serial);
  const block = new Uint8Array(16);
  AesEncryptCbcBlock(aesKey, secret, key, block);
  for (let i = 0; i < 16; i++) table[index[i]!] = block[i]!;
}
