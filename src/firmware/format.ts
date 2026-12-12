// Form1.h's text formatting helpers (FormatHexDump, FormatHexString, FormatAsciiText32/28, FormatAsciiText,
// ParseHexValue). The original's helpers leave their result in the member `formattedText`, which the caller
// reads at once; here they return it.

/** sprintf("%02X", n). */
function hex2(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

/**
 * FormatHexDump(data, length, offset): 16 bytes a line, "0000: 4C 30 ... - ... text", each line ending "\r\n".
 * A last line of fewer than 16 bytes is padded to the same width.
 */
export function FormatHexDump(data: Uint8Array, length: number, offset: number): string {
  let dump = '';
  const line = new Uint8Array(16);
  let col = 0;
  const text = (): string => {
    let s = '';
    for (let j = 0; j < 16; j++) {
      const c = line[j] ?? 0;
      // The original's line_e is a signed char: bytes of 0x80 and up are negative, so not printable either.
      s += c >= 32 && c <= 126 ? String.fromCharCode(c) : '.';
    }
    return s;
  };
  for (let i = 0; i < length; i++) {
    col = i % 16;
    if (col === 0) {
      if (i !== 0) dump += text() + '\r\n';
      dump += ((offset + i) >>> 0).toString(16).toUpperCase().padStart(4, '0') + ': ';
    } else if (i !== 0 && i % 8 === 0) dump += '- ';
    line[col] = data[i] ?? 0;
    dump += hex2(data[i] ?? 0) + ' ';
  }
  if (length === 0) dump += '\r\n';
  else {
    const pad = 16 - (length % 16);
    if (pad !== 16) {
      if (pad >= 8) dump += '  ';
      col++;
      for (let i = 0; i < pad; i++) {
        line[col + i] = 32;
        dump += '   ';
      }
    }
    dump += text() + '\r\n';
  }
  return dump;
}

/** FormatHexString(data, length, offset): the bytes as "%02X" with nothing between (the offset is unused). */
export function FormatHexString(data: Uint8Array, length: number, _offset: number): string {
  let text = '';
  for (let i = 0; i < length; i++) text += hex2(data[i] ?? 0);
  return text;
}

/** FormatAsciiText(data, length): printable characters as they are, everything else a space. */
export function FormatAsciiText(data: Uint8Array, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) {
    const c = data[i] ?? 0;
    text += c >= 32 && c <= 126 ? String.fromCharCode(c) : ' ';
  }
  return text;
}

/** FormatAsciiText32(data): FormatAsciiText of 32 bytes. */
export function FormatAsciiText32(data: Uint8Array): string {
  return FormatAsciiText(data, 32);
}

/** FormatAsciiText28(data): FormatAsciiText of 28 bytes. */
export function FormatAsciiText28(data: Uint8Array): string {
  return FormatAsciiText(data, 28);
}

/**
 * ParseHexValue(dest, hex, length): hex digits to bytes, the last two digits in dest[0]; a character that
 * isn't a hex digit gives 1. dest is cleared first.
 */
export function ParseHexValue(dest: Uint8Array, hex: string, length: number): number {
  dest.fill(0, 0, length);
  const last = hex.length - 1;
  for (let i = last; i >= 0; i--) {
    const c = hex.charCodeAt(i);
    let val: number;
    if (c >= 48 && c <= 57) val = c - 48;
    else if (c >= 97 && c <= 102) val = c - 96 + 9;
    else if (c >= 65 && c <= 70) val = c - 64 + 9;
    else return 1;
    let n = last - i;
    if (n & 1) val = (val << 4) & 0xff;
    n = n >> 1;
    if (n >= length || n < 0) break;
    dest[n] = (dest[n] ?? 0) | val;
  }
  return 0;
}
