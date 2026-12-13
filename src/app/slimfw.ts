// Phase 11 (the Lite-On slims): FirmwareTool 32's key sector checks and decryptions for the DG-16D4S images.
// Form1.h VerifyExtractedKeySector9504/0225/0401/1071, VerifySourceKeySector9504/0225/0401/1071 and
// DecryptKeySector0225/0401/1071. The original repeats the cipher's steps in each method with a different secret;
// the steps are shared in firmware/slimkeysector.ts (the secrets are there, in src/ only).
//
// VerifySource* check a dummy file loaded as the Source (ParseFirmwareImage's INQUIRY at 0x2E00 branch): its drive key
// at 0xA030 must be the key its key sector (0x2A000) holds for its serial (0x1FF01). VerifyExtracted* do the same for
// a key extracted from a drive (ExtractSlimKey): the sector is slotData[2].image's first 0x1000 bytes, the key
// slotPointers[2]'s and the serial its INQUIRY's bytes 97 to 112.

import { memcmp, memcpy } from '../firmware/mem';
import { SlimKeyFromSector, type SlimKeyRevision } from '../firmware/slimkeysector';
import { Form1 } from './form1';

declare module './form1' {
  interface Form1 {
    VerifyExtractedKeySector9504(): number;
    VerifySourceKeySector9504(): number;
    VerifyExtractedKeySector0225(): number;
    VerifySourceKeySector0225(): number;
    VerifyExtractedKeySector0401(): number;
    VerifySourceKeySector0401(): number;
    VerifyExtractedKeySector1071(): number;
    VerifySourceKeySector1071(): number;
    DecryptKeySector0225(slot: number): number;
    DecryptKeySector0401(slot: number): number;
    DecryptKeySector1071(slot: number): number;
  }
}

/** Where the 16 bytes of the key sit in the key sector, in order (the Lite-On key scatter). */
const SECTOR_KEY_OFFSETS = [
  0x138, 0xaec, 0x742, 0x680, 0xecd, 0xb34, 0x83f, 0x725, 0x52a, 0x201, 0x9df, 0x23, 0x4a0, 0x59a, 0x3fe,
  0xf49,
];

/** The 9504 and 0272 sectors: the key is the 16 scattered bytes, compared with the drive's key. */
function verifyScattered(sector: Uint8Array, driveKey: Uint8Array): number {
  const key = new Uint8Array(16);
  for (let i = 0; i < 16; i++) key[i] = sector[SECTOR_KEY_OFFSETS[i]!]!;
  return memcmp(key, driveKey, 16) === 0 ? 1 : 0;
}

/** The other revisions: the key decrypted from the sector for the serial, compared with the drive's key. */
function verifyEncrypted(
  revision: SlimKeyRevision,
  table: Uint8Array,
  serial: Uint8Array,
  key: Uint8Array,
): number {
  const plain = SlimKeyFromSector(revision, table, serial);
  return memcmp(key, plain, 16) === 0 ? 1 : 0;
}

/** DecryptKeySector*: the slot's key from its key sector (0x2A000) and serial (0x1FF01); a blank sector gives FF. */
function decryptKeySector(that: Form1, revision: SlimKeyRevision, slot: number): number {
  const image = that.slotData[slot]!.image;
  const table = image.slice(0x2a000, 0x2a000 + 0x1000);
  const serial = image.slice(0x1ff01, 0x1ff01 + 16);
  const blank = new Uint8Array(0x1000).fill(0xff);
  if (memcmp(table, blank, 0x1000) === 0) {
    memcpy(that.slotPointers[slot]!.key, blank, 16);
    return 1;
  }
  memcpy(that.slotPointers[slot]!.key, SlimKeyFromSector(revision, table, serial), 16);
  return 1;
}

/** The source dummy's sector, serial and key: 0x2A000, 0x1FF01 and 0xA030 of slotData[0]. */
function sourceParts(that: Form1): { table: Uint8Array; serial: Uint8Array; key: Uint8Array } {
  const image = that.slotData[0]!.image;
  return {
    table: image.slice(0x2a000, 0x2a000 + 0x1000),
    serial: image.slice(0x1ff01, 0x1ff01 + 16),
    key: image.slice(0xa030, 0xa030 + 16),
  };
}

/** The extracted drive's sector, serial and key: slotData[2]'s first 0x1000 bytes, slotPointers[2]'s INQUIRY[97] and key. */
function extractedParts(that: Form1): { table: Uint8Array; serial: Uint8Array; key: Uint8Array } {
  return {
    table: that.slotData[2]!.image.slice(0, 0x1000),
    serial: that.slotPointers[2]!.inquiry.slice(97, 97 + 16),
    key: that.slotPointers[2]!.key.slice(0, 16),
  };
}

Form1.prototype.VerifyExtractedKeySector9504 = function (this: Form1): number {
  // VerifyExtractedKeySector9504
  const { table, key } = extractedParts(this);
  return verifyScattered(table, key);
};

Form1.prototype.VerifySourceKeySector9504 = function (this: Form1): number {
  // VerifySourceKeySector9504 (ParseFirmwareImage also uses it for the 0272)
  const { table, key } = sourceParts(this);
  return verifyScattered(table, key);
};

Form1.prototype.VerifyExtractedKeySector0225 = function (this: Form1): number {
  // VerifyExtractedKeySector0225
  const { table, serial, key } = extractedParts(this);
  return verifyEncrypted('0225', table, serial, key);
};

Form1.prototype.VerifySourceKeySector0225 = function (this: Form1): number {
  // VerifySourceKeySector0225
  const { table, serial, key } = sourceParts(this);
  return verifyEncrypted('0225', table, serial, key);
};

Form1.prototype.VerifyExtractedKeySector0401 = function (this: Form1): number {
  // VerifyExtractedKeySector0401
  const { table, serial, key } = extractedParts(this);
  return verifyEncrypted('0401', table, serial, key);
};

Form1.prototype.VerifySourceKeySector0401 = function (this: Form1): number {
  // VerifySourceKeySector0401
  const { table, serial, key } = sourceParts(this);
  return verifyEncrypted('0401', table, serial, key);
};

Form1.prototype.VerifyExtractedKeySector1071 = function (this: Form1): number {
  // VerifyExtractedKeySector1071
  const { table, serial, key } = extractedParts(this);
  return verifyEncrypted('1071', table, serial, key);
};

Form1.prototype.VerifySourceKeySector1071 = function (this: Form1): number {
  // VerifySourceKeySector1071
  const { table, serial, key } = sourceParts(this);
  return verifyEncrypted('1071', table, serial, key);
};

Form1.prototype.DecryptKeySector0225 = function (this: Form1, slot: number): number {
  // DecryptKeySector0225
  return decryptKeySector(this, '0225', slot);
};

Form1.prototype.DecryptKeySector0401 = function (this: Form1, slot: number): number {
  // DecryptKeySector0401
  return decryptKeySector(this, '0401', slot);
};

Form1.prototype.DecryptKeySector1071 = function (this: Form1, slot: number): number {
  // DecryptKeySector1071
  return decryptKeySector(this, '1071', slot);
};
