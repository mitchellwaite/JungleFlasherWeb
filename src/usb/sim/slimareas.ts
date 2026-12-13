// The DG-16D4S's secure areas (ReadDriveBlockSecure: area, sector, offset, 16 bytes) as the SlimKey extraction and
// Key C/R read them, consistent with the simulated drive so that the extracted key verifies. Registered into
// SimSlimSecure.areas by its constructor. Sim's choices all through (the real areas' layout is not modelled; what the
// host's code reads from them is):
// - Area 0, sector s (0 to 15), offset o (0 to 0xF0): the 4 KB key sector, byte s * 256 + o on: the stock image's
//   (slimimage.ts) 0x2A000 on, which holds the drive's key (scattered, or encrypted for the serial; SIM_SLIM_BARCODE's
//   bytes 1 to 16 are what the INQUIRY's bytes 97 to 112 give). Only a drive with a stock image has it.
// - Area 3, sectors 8 and 9, offset o: ExtractSlimKey reads (3, s, o + 6) for o a multiple of 16: 512 bytes, which
//   the host takes the serial from at 0xD0 (80 bytes) and the serial's INQUIRY from at 0x140 (96 bytes). The byte at
//   the host's position p = (s - 8) * 256 + (o - 6) is here: the image's serial block (0x1FF00, 80 bytes) at 0xD0, a
//   synthetic text at 0x140, FF elsewhere. Key C/R's reads of this area (the RAM blocks) fall in the same stream.
// - Area 2 (Key C/R's RAM blocks at (2, 0xB4 or 0xB5, 0x60 and 0x70)) and any other area stay the filler of
//   SimSlimSecure.blockSource.

import type { SimSlimSecure } from './slimsecure';
import { SIM_SLIM_BARCODE, slimImage, SLIM_KEY_SECTOR_OFFSET, SLIM_SERIAL_OFFSET } from './slimimage';

/** Where the serial block and its INQUIRY are in area 3's stream (ExtractSlimKey's `sector + 0xD0` and `+ 0x140`). */
export const AREA3_SERIAL = 0xd0;
export const AREA3_INQUIRY = 0x140;
/** The text the serial's INQUIRY is, 96 bytes with spaces after (sim's choice). */
export const SIM_SLIM_SERIAL_INQUIRY = 'SYNTHETIC SLIM SERIAL INQUIRY';

/** Area 3's 512 bytes, as the host's positions have them. */
export function slimSerialStream(serialBlock: Uint8Array): Uint8Array {
  const stream = new Uint8Array(0x200).fill(0xff);
  stream.set(serialBlock.subarray(0, 80), AREA3_SERIAL);
  const text = SIM_SLIM_SERIAL_INQUIRY.padEnd(96, ' ');
  for (let i = 0; i < 96; i++) stream[AREA3_INQUIRY + i] = text.charCodeAt(i);
  return stream;
}

/**
 * Registers areas 0 and 3 of `secure` from `image`, a stock DG-16D4S image (default for a DG-16D4S: the synthetic
 * 9504 with the drive's key and SIM_SLIM_BARCODE). A DG-16D5S has no stock image: its area 3 serial block is
 * SIM_SLIM_BARCODE and FF.
 */
export function registerSlimAreas(secure: SimSlimSecure, image?: Uint8Array): void {
  const stock =
    image ??
    (secure.model === 'slim'
      ? slimImage({ kind: 'stock9504', key: secure.key, serial: SIM_SLIM_BARCODE })
      : undefined);
  let serialBlock: Uint8Array;
  if (stock) {
    serialBlock = stock.slice(SLIM_SERIAL_OFFSET, SLIM_SERIAL_OFFSET + 0xe0);
    const sector = stock.slice(SLIM_KEY_SECTOR_OFFSET, SLIM_KEY_SECTOR_OFFSET + 0x1000);
    secure.areas.set(0, (b, c) => sector.slice(b * 256 + c, b * 256 + c + 16));
  } else {
    serialBlock = new Uint8Array(0xe0).fill(0xff);
    for (let i = 0; i < 20; i++) serialBlock[i] = SIM_SLIM_BARCODE.padEnd(20, ' ').charCodeAt(i);
  }
  const stream = slimSerialStream(serialBlock);
  secure.areas.set(3, (b, c) => {
    const at = (b - 8) * 256 + (c - 6);
    return Uint8Array.from({ length: 16 }, (_, i) => stream[at + i] ?? 0xff);
  });
}
