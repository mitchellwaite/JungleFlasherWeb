// Reads the decompilation's form1_data.inc: JungleFlasher's data tables, written by its own tools as
// `unsigned char <name>[<N>] = {  // <struct comment>` followed by rows of `0x..` values and `};`. The
// reader accepts only that form and throws on anything else, and on an array whose values are not
// exactly its declared length, so a change in the file's shape is noticed rather than mis-read.

export interface IncArray {
  /** The array's C name, exactly. */
  readonly name: string;
  /** The comment after the opening brace (`struct46_0`), without the `//`. */
  readonly comment: string;
  /** The declared length. */
  readonly length: number;
  readonly bytes: Uint8Array;
  /** The line of its declaration, from 1. */
  readonly line: number;
}

const DECLARATION = /^unsigned char ([A-Za-z_]\w*)\[(\d+)\] = \{\s*(?:\/\/\s*(.*?))?\s*$/;

export function readInc(text: string, file = 'form1_data.inc'): IncArray[] {
  const arrays: IncArray[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);
  let current: { name: string; comment: string; length: number; values: number[]; line: number } | undefined;
  lines.forEach((raw, index) => {
    const line = raw.trim();
    const where = `${file}:${index + 1}`;
    if (current) {
      if (line === '};') {
        if (current.values.length !== current.length) {
          throw new Error(
            `${where}: ${current.name} declares ${current.length} bytes, has ${current.values.length}`,
          );
        }
        arrays.push({ ...current, bytes: Uint8Array.from(current.values) });
        current = undefined;
      } else if (/^(0x[0-9A-Fa-f]{2},\s*)*0x[0-9A-Fa-f]{2},?$/.test(line)) {
        for (const v of line.matchAll(/0x([0-9A-Fa-f]{2})/g)) current.values.push(parseInt(v[1]!, 16));
      } else {
        throw new Error(`${where}: unexpected line inside ${current.name}: ${line}`);
      }
      return;
    }
    if (line === '' || line.startsWith('//')) return;
    const m = DECLARATION.exec(line);
    if (!m) throw new Error(`${where}: unsupported declaration: ${line}`);
    const name = m[1]!;
    if (seen.has(name)) throw new Error(`${where}: ${name} is declared twice`);
    seen.add(name);
    current = { name, comment: m[3] ?? '', length: Number(m[2]), values: [], line: index + 1 };
  });
  if (current) throw new Error(`${file}: ${(current as { name: string }).name} is not closed`);
  return arrays;
}

/** The TypeScript module for the arrays: one `export const <name> = Uint8Array.of(...)` each. */
export function emitIncModule(arrays: readonly IncArray[], header: readonly string[]): string {
  const out = header.map((l) => `// ${l}`.trimEnd());
  out.push('');
  for (const a of arrays) {
    out.push(`/** ${a.comment ? `${a.comment}, ` : ''}${a.length} bytes. */`);
    out.push(`export const ${a.name} = /* @__PURE__ */ Uint8Array.of(`);
    for (let i = 0; i < a.bytes.length; i += 16) {
      const row = [...a.bytes.subarray(i, i + 16)].map((b) => `0x${b.toString(16).padStart(2, '0')}`);
      out.push(`  ${row.join(', ')},`);
    }
    out.push(');', '');
  }
  return out.join('\n');
}
