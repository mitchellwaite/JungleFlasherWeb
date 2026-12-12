import { describe, expect, it } from 'vitest';
import { DecryptHitachiFirmware, EncryptHitachiFirmware, PermuteWordBits } from '../../src/crypto/hitachi';
import { benqMagicKeys_tr } from '../../src/generated/data/form1_data';

describe('the Hitachi firmware cipher', () => {
  it('PermuteWordBits takes bit perm[i] as the result bit i from the top', () => {
    const identity = Array.from({ length: 32 }, (_, i) => 31 - i);
    expect(PermuteWordBits(0x12345678, identity)).toBe(0x12345678);
    const reverse = Array.from({ length: 32 }, (_, i) => i);
    expect(PermuteWordBits(0x00000001, reverse)).toBe(0x80000000);
    expect(PermuteWordBits(0x80000000, reverse)).toBe(0x00000001);
    expect(PermuteWordBits(0xffffffff, reverse)).toBe(0xffffffff);
  });

  it('encrypts a zero word as the permuted XOR constant', () => {
    // 0 ^ 0x8B8B8B8B, then permuted: the permutation keeps the count of set bits.
    const out = new Uint8Array(4);
    EncryptHitachiFirmware(new Uint8Array(4), out, 4);
    const word = ((out[0]! << 24) | (out[1]! << 16) | (out[2]! << 8) | out[3]!) >>> 0;
    const bits = (n: number): number => n.toString(2).split('1').length - 1;
    expect(bits(word)).toBe(bits(0x8b8b8b8b));
    expect(word).not.toBe(0x8b8b8b8b);
  });

  it('decrypting undoes encrypting, for the BenQ magic keys and for every word value tried', () => {
    const enc = new Uint8Array(benqMagicKeys_tr.length);
    const dec = new Uint8Array(benqMagicKeys_tr.length);
    EncryptHitachiFirmware(benqMagicKeys_tr, enc, enc.length);
    expect(enc).not.toEqual(benqMagicKeys_tr);
    DecryptHitachiFirmware(enc, dec, dec.length);
    expect(dec).toEqual(benqMagicKeys_tr);
    const words = new Uint8Array(4 * 256);
    for (let i = 0; i < words.length; i++) words[i] = (i * 73 + (i >> 2) * 151) & 0xff;
    const e = new Uint8Array(words.length);
    const d = new Uint8Array(words.length);
    EncryptHitachiFirmware(words, e, e.length);
    DecryptHitachiFirmware(e, d, d.length);
    expect(d).toEqual(words);
  });
});
