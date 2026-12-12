// JungleFlasher's MD5: md5.cpp (RSA Data Security's RFC 1321 reference code as members of class MD5) and
// md5wrapper.cpp. The C++ classes become free functions named after their methods. getHashFromFile is not
// ported (the browser has bytes, not paths): its digest overload is getDigestFromBuffer.

/** md5.h MD5_CTX: state (4 words), count (bit count, 2 words), buffer (64 bytes). */
export interface MD5_CTX {
  state: Uint32Array;
  count: Uint32Array;
  buffer: Uint8Array;
}

/* Constants for MD5Transform routine. */
const S11 = 7;
const S12 = 12;
const S13 = 17;
const S14 = 22;
const S21 = 5;
const S22 = 9;
const S23 = 14;
const S24 = 20;
const S31 = 4;
const S32 = 11;
const S33 = 16;
const S34 = 23;
const S41 = 6;
const S42 = 10;
const S43 = 15;
const S44 = 21;

// md5.cpp PADDING
const PADDING = new Uint8Array(64);
PADDING[0] = 0x80;

/* F, G, H and I are basic MD5 functions. */
const F = (x: number, y: number, z: number): number => (x & y) | (~x & z);
const G = (x: number, y: number, z: number): number => (x & z) | (y & ~z);
const H = (x: number, y: number, z: number): number => x ^ y ^ z;
const I = (x: number, y: number, z: number): number => y ^ (x | ~z);

/* ROTATE_LEFT rotates x left n bits. */
const ROTATE_LEFT = (x: number, n: number): number => (x << n) | (x >>> (32 - n));

type Round = (x: number, y: number, z: number) => number;
/** md5.cpp's FF, GG, HH and II macros: a += f(b, c, d) + x + ac; a = rotate(a, s); a += b (mod 2^32). */
const step = (
  f: Round,
  a: number,
  b: number,
  c: number,
  d: number,
  x: number,
  s: number,
  ac: number,
): number => {
  a = (a + f(b, c, d) + x + ac) | 0;
  a = ROTATE_LEFT(a, s);
  return (a + b) | 0;
};

/** md5.cpp MD5::MD5Init: begins an MD5 operation, writing a new context. */
export function MD5Init(): MD5_CTX {
  const context: MD5_CTX = {
    state: new Uint32Array(4),
    count: new Uint32Array(2),
    buffer: new Uint8Array(64),
  };
  context.count[0] = context.count[1] = 0;
  /* Load magic initialization constants. */
  context.state[0] = 0x67452301;
  context.state[1] = 0xefcdab89;
  context.state[2] = 0x98badcfe;
  context.state[3] = 0x10325476;
  return context;
}

/**
 * md5.cpp MD5::MD5Update: continues an MD5 message-digest operation, processing `inputLen` bytes of
 * `input` from `offset` (the C passes a pointer) and updating the context.
 */
export function MD5Update(context: MD5_CTX, input: Uint8Array, inputLen: number, offset = 0): void {
  let i: number;
  let index: number;

  /* Compute number of bytes mod 64 */
  index = (context.count[0]! >>> 3) & 0x3f;

  /* Update number of bits */
  const bits = (inputLen << 3) >>> 0;
  const sum = context.count[0]! + bits;
  context.count[0] = sum;
  if (sum > 0xffffffff) context.count[1]!++;
  context.count[1] = (context.count[1]! + (inputLen >>> 29)) >>> 0;

  const partLen = 64 - index;

  /* Transform as many times as possible. */
  if (inputLen >= partLen) {
    context.buffer.set(input.subarray(offset, offset + partLen), index);
    MD5Transform(context.state, context.buffer, 0);

    for (i = partLen; i + 63 < inputLen; i += 64) MD5Transform(context.state, input, offset + i);

    index = 0;
  } else i = 0;

  /* Buffer remaining input */
  context.buffer.set(input.subarray(offset + i, offset + inputLen), index);
}

/**
 * md5.cpp MD5::MD5Final: ends an MD5 message-digest operation, writing the message digest to `digest`
 * (16 bytes) and zeroizing the context.
 */
export function MD5Final(digest: Uint8Array, context: MD5_CTX): void {
  const bits = new Uint8Array(8);

  /* Save number of bits */
  Encode(bits, context.count, 8);

  /* Pad out to 56 mod 64. */
  const index = (context.count[0]! >>> 3) & 0x3f;
  const padLen = index < 56 ? 56 - index : 120 - index;
  MD5Update(context, PADDING, padLen);

  /* Append length (before padding) */
  MD5Update(context, bits, 8);
  /* Store state in digest */
  Encode(digest, context.state, 16);

  /* Zeroize sensitive information. */
  context.state.fill(0);
  context.count.fill(0);
  context.buffer.fill(0);
}

/** md5.cpp MD5::MD5Transform: transforms `state` by the 64-byte block of `block` at `offset`. */
export function MD5Transform(state: Uint32Array, block: Uint8Array, offset = 0): void {
  let a = state[0]! | 0,
    b = state[1]! | 0,
    c = state[2]! | 0,
    d = state[3]! | 0;
  const x = new Uint32Array(16);

  Decode(x, block, 64, offset);

  /* Round 1 */
  a = step(F, a, b, c, d, x[0]!, S11, 0xd76aa478); /* 1 */
  d = step(F, d, a, b, c, x[1]!, S12, 0xe8c7b756); /* 2 */
  c = step(F, c, d, a, b, x[2]!, S13, 0x242070db); /* 3 */
  b = step(F, b, c, d, a, x[3]!, S14, 0xc1bdceee); /* 4 */
  a = step(F, a, b, c, d, x[4]!, S11, 0xf57c0faf); /* 5 */
  d = step(F, d, a, b, c, x[5]!, S12, 0x4787c62a); /* 6 */
  c = step(F, c, d, a, b, x[6]!, S13, 0xa8304613); /* 7 */
  b = step(F, b, c, d, a, x[7]!, S14, 0xfd469501); /* 8 */
  a = step(F, a, b, c, d, x[8]!, S11, 0x698098d8); /* 9 */
  d = step(F, d, a, b, c, x[9]!, S12, 0x8b44f7af); /* 10 */
  c = step(F, c, d, a, b, x[10]!, S13, 0xffff5bb1); /* 11 */
  b = step(F, b, c, d, a, x[11]!, S14, 0x895cd7be); /* 12 */
  a = step(F, a, b, c, d, x[12]!, S11, 0x6b901122); /* 13 */
  d = step(F, d, a, b, c, x[13]!, S12, 0xfd987193); /* 14 */
  c = step(F, c, d, a, b, x[14]!, S13, 0xa679438e); /* 15 */
  b = step(F, b, c, d, a, x[15]!, S14, 0x49b40821); /* 16 */

  /* Round 2 */
  a = step(G, a, b, c, d, x[1]!, S21, 0xf61e2562); /* 17 */
  d = step(G, d, a, b, c, x[6]!, S22, 0xc040b340); /* 18 */
  c = step(G, c, d, a, b, x[11]!, S23, 0x265e5a51); /* 19 */
  b = step(G, b, c, d, a, x[0]!, S24, 0xe9b6c7aa); /* 20 */
  a = step(G, a, b, c, d, x[5]!, S21, 0xd62f105d); /* 21 */
  d = step(G, d, a, b, c, x[10]!, S22, 0x02441453); /* 22 */
  c = step(G, c, d, a, b, x[15]!, S23, 0xd8a1e681); /* 23 */
  b = step(G, b, c, d, a, x[4]!, S24, 0xe7d3fbc8); /* 24 */
  a = step(G, a, b, c, d, x[9]!, S21, 0x21e1cde6); /* 25 */
  d = step(G, d, a, b, c, x[14]!, S22, 0xc33707d6); /* 26 */
  c = step(G, c, d, a, b, x[3]!, S23, 0xf4d50d87); /* 27 */
  b = step(G, b, c, d, a, x[8]!, S24, 0x455a14ed); /* 28 */
  a = step(G, a, b, c, d, x[13]!, S21, 0xa9e3e905); /* 29 */
  d = step(G, d, a, b, c, x[2]!, S22, 0xfcefa3f8); /* 30 */
  c = step(G, c, d, a, b, x[7]!, S23, 0x676f02d9); /* 31 */
  b = step(G, b, c, d, a, x[12]!, S24, 0x8d2a4c8a); /* 32 */

  /* Round 3 */
  a = step(H, a, b, c, d, x[5]!, S31, 0xfffa3942); /* 33 */
  d = step(H, d, a, b, c, x[8]!, S32, 0x8771f681); /* 34 */
  c = step(H, c, d, a, b, x[11]!, S33, 0x6d9d6122); /* 35 */
  b = step(H, b, c, d, a, x[14]!, S34, 0xfde5380c); /* 36 */
  a = step(H, a, b, c, d, x[1]!, S31, 0xa4beea44); /* 37 */
  d = step(H, d, a, b, c, x[4]!, S32, 0x4bdecfa9); /* 38 */
  c = step(H, c, d, a, b, x[7]!, S33, 0xf6bb4b60); /* 39 */
  b = step(H, b, c, d, a, x[10]!, S34, 0xbebfbc70); /* 40 */
  a = step(H, a, b, c, d, x[13]!, S31, 0x289b7ec6); /* 41 */
  d = step(H, d, a, b, c, x[0]!, S32, 0xeaa127fa); /* 42 */
  c = step(H, c, d, a, b, x[3]!, S33, 0xd4ef3085); /* 43 */
  b = step(H, b, c, d, a, x[6]!, S34, 0x04881d05); /* 44 */
  a = step(H, a, b, c, d, x[9]!, S31, 0xd9d4d039); /* 45 */
  d = step(H, d, a, b, c, x[12]!, S32, 0xe6db99e5); /* 46 */
  c = step(H, c, d, a, b, x[15]!, S33, 0x1fa27cf8); /* 47 */
  b = step(H, b, c, d, a, x[2]!, S34, 0xc4ac5665); /* 48 */

  /* Round 4 */
  a = step(I, a, b, c, d, x[0]!, S41, 0xf4292244); /* 49 */
  d = step(I, d, a, b, c, x[7]!, S42, 0x432aff97); /* 50 */
  c = step(I, c, d, a, b, x[14]!, S43, 0xab9423a7); /* 51 */
  b = step(I, b, c, d, a, x[5]!, S44, 0xfc93a039); /* 52 */
  a = step(I, a, b, c, d, x[12]!, S41, 0x655b59c3); /* 53 */
  d = step(I, d, a, b, c, x[3]!, S42, 0x8f0ccc92); /* 54 */
  c = step(I, c, d, a, b, x[10]!, S43, 0xffeff47d); /* 55 */
  b = step(I, b, c, d, a, x[1]!, S44, 0x85845dd1); /* 56 */
  a = step(I, a, b, c, d, x[8]!, S41, 0x6fa87e4f); /* 57 */
  d = step(I, d, a, b, c, x[15]!, S42, 0xfe2ce6e0); /* 58 */
  c = step(I, c, d, a, b, x[6]!, S43, 0xa3014314); /* 59 */
  b = step(I, b, c, d, a, x[13]!, S44, 0x4e0811a1); /* 60 */
  a = step(I, a, b, c, d, x[4]!, S41, 0xf7537e82); /* 61 */
  d = step(I, d, a, b, c, x[11]!, S42, 0xbd3af235); /* 62 */
  c = step(I, c, d, a, b, x[2]!, S43, 0x2ad7d2bb); /* 63 */
  b = step(I, b, c, d, a, x[9]!, S44, 0xeb86d391); /* 64 */

  state[0] = state[0]! + a;
  state[1] = state[1]! + b;
  state[2] = state[2]! + c;
  state[3] = state[3]! + d;

  /* Zeroize sensitive information. */
  x.fill(0);
}

/** md5.cpp MD5::Encode: encodes `len` bytes' worth of words of `input` into `output`, little-endian. */
export function Encode(output: Uint8Array, input: Uint32Array, len: number): void {
  for (let i = 0, j = 0; j < len; i++, j += 4) {
    output[j] = input[i]! & 0xff;
    output[j + 1] = (input[i]! >>> 8) & 0xff;
    output[j + 2] = (input[i]! >>> 16) & 0xff;
    output[j + 3] = (input[i]! >>> 24) & 0xff;
  }
}

/** md5.cpp MD5::Decode: decodes `len` bytes of `input` (from `offset`) into words of `output`, little-endian. */
export function Decode(output: Uint32Array, input: Uint8Array, len: number, offset = 0): void {
  for (let i = 0, j = 0; j < len; i++, j += 4) {
    output[i] =
      input[offset + j]! |
      (input[offset + j + 1]! << 8) |
      (input[offset + j + 2]! << 16) |
      (input[offset + j + 3]! << 24);
  }
}

/** md5wrapper.cpp md5wrapper::convToString (smethod_110): 16 digest bytes as 32 lowercase hex digits (`%02x`). */
export function convToString(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < 16; i++) s += bytes[i]!.toString(16).padStart(2, '0');
  return s;
}

/**
 * md5wrapper.cpp md5wrapper::getHashFromString (smethod_113, hashit): the hash of a string's bytes. The C
 * string holds one byte per character; characters are taken as their low byte (Windows-1252/Latin-1 text).
 */
export function getHashFromString(text: string): string {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  const ctx = MD5Init();
  MD5Update(ctx, bytes, bytes.length);
  const buff = new Uint8Array(16);
  MD5Final(buff, ctx);
  return convToString(buff);
}

/**
 * md5wrapper.cpp md5wrapper::getHashFromBuffer (smethod_115): the hash of the first `length` bytes of
 * `data`, hashed in 1024-byte pieces as the original does.
 */
export function getHashFromBuffer(data: Uint8Array, length: number): string {
  return convToString(getDigestFromBuffer(data, length));
}

/**
 * The buffer version of md5wrapper::getHashFromFile(filename, digest) (smethod_116), which returns the
 * raw 16-byte digest instead of its hex form: here from the first `length` bytes of `data`, hashed in
 * 1024-byte pieces as getHashFromBuffer does.
 */
export function getDigestFromBuffer(data: Uint8Array, length: number): Uint8Array {
  const context = MD5Init();
  const digest = new Uint8Array(16);
  const blocks = Math.floor(length / 1024);
  const rest = length % 1024;
  for (let i = 0; i < blocks; i++) MD5Update(context, data, 1024, i * 1024);
  if (rest) MD5Update(context, data, rest, blocks * 1024);
  MD5Final(digest, context);
  return digest;
}
