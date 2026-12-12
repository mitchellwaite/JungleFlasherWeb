// The C runtime's memcmp, memcpy and memset on byte arrays, so a port of firmware code reads like its source.
// A pointer plus an offset (`img + 0x2E00`) is `img.subarray(0x2E00)`.

/** A byte of a buffer or of a C string literal (Latin-1); reads past a literal's end give its NUL, then 0. */
function byteAt(b: Uint8Array | string, i: number): number {
  if (typeof b === 'string') return i < b.length ? b.charCodeAt(i) & 0xff : 0;
  return b[i] ?? 0;
}

/** memcmp(a, b, n): 0 when the first n bytes are equal, else the difference of the first bytes that differ. */
export function memcmp(a: Uint8Array | string, b: Uint8Array | string, n: number): number {
  for (let i = 0; i < n; i++) {
    const d = byteAt(a, i) - byteAt(b, i);
    if (d !== 0) return d;
  }
  return 0;
}

/** memcpy(dst, src, n): copies n bytes (a string's bytes, then its NUL, then 0s where a literal is shorter). */
export function memcpy(dst: Uint8Array, src: Uint8Array | string, n: number): void {
  for (let i = 0; i < n; i++) dst[i] = byteAt(src, i);
}

/** memset(dst, value, n). */
export function memset(dst: Uint8Array, value: number, n: number): void {
  dst.fill(value & 0xff, 0, n);
}
