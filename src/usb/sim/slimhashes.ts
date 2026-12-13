// The hashes (MODE SENSE page 0x23, indexes 0 to 3) the simulated DG-16D4S answers, from JungleFlasher's own tables
// (firmware/slimhashes.ts, which MatchSlimDriveHashes compares them with). Which firmware revision answers which
// group is the simulator's choice: the original names the groups A to F and never says which revision each is (only
// that B's drives are marked 0x60 at 0x1F000, which ParseFirmwareImage reads as a 0225 'v3.0u'). A: 9504, B: 0225,
// C: 0401, D: 0272, E: 1071. Every other path through the tables is in SLIM_HASH_PATHS, for the tests.

import { SLIM_HASHES as t } from '../../firmware/slimhashes';
import type { SlimStockKind } from './slimimage';

/** The four hashes (indexes 0 to 3) each stock revision answers. */
export const SIM_SLIM_HASHES: Readonly<Record<SlimStockKind, readonly Uint8Array[]>> = {
  stock9504: [t.hashA0, t.hashA1, t.hashA2, t.hashA3],
  stock0225: [t.hashB0, t.hashB1, t.hashB2, t.hashB3],
  stock0401: [t.hashC0, t.hashC1, t.hashB2, t.hashB3],
  stock0272: [t.hashD0, t.hashD1, t.hashD2, t.hashD3],
  stock1071: [t.hashE0, t.hashE1, t.hashE2, t.hashE4],
};

/**
 * Every path through MatchSlimDriveHashes's tables that ends in a match, with the markers it sets at 0x3F000 to
 * 0x3F003 of the extracted image (and `b` at 0x1F000 for the B group), as the original sets them.
 */
export const SLIM_HASH_PATHS: Readonly<
  Record<string, { hashes: readonly Uint8Array[]; markers: readonly number[]; at1f000?: number }>
> = {
  A: { hashes: [t.hashA0, t.hashA1, t.hashA2, t.hashA3], markers: [0xff, 0xff, 0xff, 0xff] },
  B: { hashes: [t.hashB0, t.hashB1, t.hashB2, t.hashB3], markers: [0xff, 0xff, 0xff, 0xff], at1f000: 0x60 },
  C_B3: { hashes: [t.hashC0, t.hashC1, t.hashB2, t.hashB3], markers: [0xbb, 1, 0xff, 0xff] },
  C2_B3: { hashes: [t.hashC0, t.hashC1, t.hashC2, t.hashB3], markers: [0xbb, 1, 0xbb, 0xff] },
  C2_C3: { hashes: [t.hashC0, t.hashC1, t.hashC2, t.hashC3], markers: [0xbb, 1, 0xbb, 0x7f] },
  C2_C4: { hashes: [t.hashC0, t.hashC1, t.hashC2, t.hashC4], markers: [0xbb, 1, 0xbb, 0x3f] },
  D: { hashes: [t.hashD0, t.hashD1, t.hashD2, t.hashD3], markers: [0xff, 0xff, 0xff, 0xff] },
  E: { hashes: [t.hashE0, t.hashE1, t.hashE2, t.hashE4], markers: [0xbb, 1, 0xff, 0xff] },
  E3_E4: { hashes: [t.hashE0, t.hashE1, t.hashE3, t.hashE4], markers: [0xbb, 1, 0xbb, 0xff] },
  E3_E5: { hashes: [t.hashE0, t.hashE1, t.hashE3, t.hashE5], markers: [0xbb, 1, 0xbb, 0x3f] },
  E3_E6: { hashes: [t.hashE0, t.hashE1, t.hashE3, t.hashE6], markers: [0xbb, 1, 0xbb, 0x7f] },
  F: { hashes: [t.hashF0, t.hashF1, t.hashF2, t.hashF4], markers: [0xbb, 1, 0xff, 0xff] },
  F3_F4: { hashes: [t.hashF0, t.hashF1, t.hashF3, t.hashF4], markers: [0xbb, 1, 0xbb, 0xff] },
  F3_F5: { hashes: [t.hashF0, t.hashF1, t.hashF3, t.hashF5], markers: [0xbb, 1, 0xbb, 0x3f] },
  F3_F6: { hashes: [t.hashF0, t.hashF1, t.hashF3, t.hashF6], markers: [0xbb, 1, 0xbb, 0x7f] },
};
