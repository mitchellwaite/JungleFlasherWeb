// AES-128 against FIPS-197 and NIST SP 800-38A, and the CBC block wrappers against Node's crypto.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AesDecryptCbcBlock,
  AesEncryptCbcBlock,
  rijndaelDecrypt,
  rijndaelEncrypt,
  rijndaelKeySetupDec,
  rijndaelKeySetupEnc,
} from '../../src/crypto/aes';

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, 'hex'));
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

function encrypt(key: string, plain: string, keyBits = 128): string {
  const rk = new Uint32Array(60);
  const nr = rijndaelKeySetupEnc(rk, bytes(key), keyBits);
  const ct = new Uint8Array(16);
  rijndaelEncrypt(rk, nr, bytes(plain), ct);
  return hex(ct);
}

function decrypt(key: string, cipher: string, keyBits = 128): string {
  const rk = new Uint32Array(60);
  const nr = rijndaelKeySetupDec(rk, bytes(key), keyBits);
  const pt = new Uint8Array(16);
  rijndaelDecrypt(rk, nr, bytes(cipher), pt);
  return hex(pt);
}

const vectors = [
  // FIPS-197 Appendix C.1
  [
    '000102030405060708090a0b0c0d0e0f',
    '00112233445566778899aabbccddeeff',
    '69c4e0d86a7b0430d8cdb78070b4c55a',
  ],
  // NIST SP 800-38A F.1.1 (ECB-AES128), blocks 1 to 4
  [
    '2b7e151628aed2a6abf7158809cf4f3c',
    '6bc1bee22e409f96e93d7e117393172a',
    '3ad77bb40d7a3660a89ecaf32466ef97',
  ],
  [
    '2b7e151628aed2a6abf7158809cf4f3c',
    'ae2d8a571e03ac9c9eb76fac45af8e51',
    'f5d3d58503b9699de785895a96fdbaaf',
  ],
  [
    '2b7e151628aed2a6abf7158809cf4f3c',
    '30c81c46a35ce411e5fbc1191a0a52ef',
    '43b1cd7f598ece23881b00e3ed030688',
  ],
  [
    '2b7e151628aed2a6abf7158809cf4f3c',
    'f69f2445df4f9b17ad2b417be66c3710',
    '7b0c785e27e8ad3f8223207104725dd4',
  ],
] as const;

describe('AES-128 (crypto.cpp)', () => {
  it.each(vectors)('key %s: encrypts %s', (key, plain, cipher) => {
    expect(encrypt(key, plain)).toBe(cipher);
  });

  it.each(vectors)('key %s: decrypts to %s', (key, plain, cipher) => {
    expect(decrypt(key, cipher)).toBe(plain);
  });

  it('returns 10 rounds for 128-bit keys and 0 for a bad size', () => {
    expect(rijndaelKeySetupEnc(new Uint32Array(60), new Uint8Array(32), 128)).toBe(10);
    expect(rijndaelKeySetupEnc(new Uint32Array(60), new Uint8Array(32), 100)).toBe(0);
  });

  it('handles 192- and 256-bit keys (FIPS-197 C.2, C.3)', () => {
    const plain = '00112233445566778899aabbccddeeff';
    const k192 = '000102030405060708090a0b0c0d0e0f1011121314151617';
    const k256 = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    expect(encrypt(k192, plain, 192)).toBe('dda97ca4864cdfe06eaf70a0ec0d7191');
    expect(decrypt(k192, 'dda97ca4864cdfe06eaf70a0ec0d7191', 192)).toBe(plain);
    expect(encrypt(k256, plain, 256)).toBe('8ea2b7ca516745bfeafc49904b496089');
    expect(decrypt(k256, '8ea2b7ca516745bfeafc49904b496089', 256)).toBe(plain);
  });
});

describe('AesEncryptCbcBlock and AesDecryptCbcBlock (Form1.h)', () => {
  it('one block of CBC: ECB of (in XOR iv), as Node computes it', () => {
    for (let n = 0; n < 20; n++) {
      const key = randomBytes(16);
      const iv = randomBytes(16);
      const input = randomBytes(16);
      const out = new Uint8Array(16);
      AesEncryptCbcBlock(key, iv, input, out);

      const node = createCipheriv('aes-128-cbc', key, iv);
      node.setAutoPadding(false);
      const expected = Buffer.concat([node.update(input), node.final()]);
      expect(hex(out)).toBe(expected.toString('hex'));

      const back = new Uint8Array(16);
      AesDecryptCbcBlock(key, iv, out, back);
      expect(hex(back)).toBe(input.toString('hex'));
    }
  });

  it('decrypt is ECB-decrypt then XOR iv, as Node computes it', () => {
    const key = randomBytes(16);
    const iv = randomBytes(16);
    const input = randomBytes(16);
    const out = new Uint8Array(16);
    AesDecryptCbcBlock(key, iv, input, out);

    const node = createDecipheriv('aes-128-ecb', key, null);
    node.setAutoPadding(false);
    const ecb = Buffer.concat([node.update(input), node.final()]);
    const expected = Buffer.from(ecb.map((b, i) => b ^ iv[i]!));
    expect(hex(out)).toBe(expected.toString('hex'));
  });

  it('may write its result over its input', () => {
    const key = randomBytes(16);
    const iv = randomBytes(16);
    const block = Uint8Array.from(randomBytes(16));
    const plain = block.slice();
    AesEncryptCbcBlock(key, iv, block, block);
    expect(hex(block)).not.toBe(hex(plain));
    AesDecryptCbcBlock(key, iv, block, block);
    expect(hex(block)).toBe(hex(plain));
  });
});
