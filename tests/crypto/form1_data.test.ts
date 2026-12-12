// The generated data tables (src/generated/data/form1_data.ts) against the decompilation's form1_data.inc,
// when it is checked out: every array's length is its declaration, every byte is the source's.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readInc } from '../../tools/inc';
import * as data from '../../src/generated/data/form1_data';

const decomp = resolve(
  process.env['JF_DECOMP'] ?? join(import.meta.dirname, '..', '..', '..', 'JungleFlasherDecomp'),
);
const incPath = join(decomp, 'src', 'JungleFlasher', 'form1_data.inc');

describe('generated form1_data', () => {
  const exported = Object.entries(data) as [string, Uint8Array][];

  it('exports only byte arrays, none empty', () => {
    expect(exported.length).toBeGreaterThan(100);
    for (const [name, bytes] of exported) {
      expect(bytes, name).toBeInstanceOf(Uint8Array);
      expect(bytes.length, name).toBeGreaterThan(0);
    }
  });

  it.skipIf(!existsSync(incPath))(
    'has every array of form1_data.inc, with its declared length and bytes',
    () => {
      const arrays = readInc(new TextDecoder('windows-1252').decode(readFileSync(incPath)));
      expect(arrays.length).toBe(exported.length);
      for (const a of arrays) {
        const bytes = (data as Record<string, Uint8Array>)[a.name];
        expect(bytes, a.name).toBeDefined();
        expect(bytes!.length, a.name).toBe(a.length);
        expect(Buffer.compare(bytes!, a.bytes), a.name).toBe(0);
      }
    },
  );
});
