// MD5 against the RFC 1321 test suite (appendix A.5), through md5wrapper's functions.

import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  convToString,
  getDigestFromBuffer,
  getHashFromBuffer,
  getHashFromString,
} from '../../src/crypto/md5';

const suite: [string, string][] = [
  ['', 'd41d8cd98f00b204e9800998ecf8427e'],
  ['a', '0cc175b9c0f1b6a831c399e269772661'],
  ['abc', '900150983cd24fb0d6963f7d28e17f72'],
  ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
  ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
  ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 'd174ab98d277d9f5a5611c2c9f419d9f'],
  [
    '12345678901234567890123456789012345678901234567890123456789012345678901234567890',
    '57edf4a22be3c955ac49da2e2107b67a',
  ],
];

describe('md5wrapper', () => {
  it.each(suite)('getHashFromString(%j)', (text, hash) => {
    expect(getHashFromString(text)).toBe(hash);
  });

  it.each(suite)('getHashFromBuffer(%j)', (text, hash) => {
    const data = Uint8Array.from(Buffer.from(text, 'latin1'));
    expect(getHashFromBuffer(data, data.length)).toBe(hash);
  });

  it('hashes only the first `length` bytes', () => {
    const data = Uint8Array.from(Buffer.from('abcXYZ', 'latin1'));
    expect(getHashFromBuffer(data, 3)).toBe('900150983cd24fb0d6963f7d28e17f72');
  });

  it('matches Node across the 64-byte and 1024-byte boundaries', () => {
    for (const n of [55, 56, 57, 63, 64, 65, 119, 120, 1023, 1024, 1025, 2048, 5000, 70000]) {
      const data = Uint8Array.from(randomBytes(n));
      expect(getHashFromBuffer(data, n), String(n)).toBe(createHash('md5').update(data).digest('hex'));
    }
  });

  it('getDigestFromBuffer is the raw digest and convToString writes 32 lowercase hex digits', () => {
    const data = Uint8Array.from(Buffer.from('abc', 'latin1'));
    const digest = getDigestFromBuffer(data, 3);
    expect(digest).toHaveLength(16);
    expect(convToString(digest)).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(convToString(new Uint8Array(16).fill(0x0a))).toBe('0a'.repeat(16));
  });
});
