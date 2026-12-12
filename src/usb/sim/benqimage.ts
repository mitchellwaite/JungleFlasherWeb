// The simulated BenQ VAD6038's flash image: 256 KB that ParseFirmwareImage identifies as a BenQ 0442 (type 3,
// subtype 3), with a synthetic INQUIRY, IDENTIFY, drive key and serial where the parser reads them. Never a real
// image: the filler is a counter, the strings are the simulator's, the key an obvious pattern.
//
// Where the parser reads (ParseFirmwareImage's branch for an INQUIRY found at 0x26DC):
// - The INQUIRY, the first `05 80 00 32 .. 00 .. 00` from 0x2000; at 0x26DC it is a 0442. ApplyTargetInfoToImage
//   writes it in four copies, 0x10000 apart, and so does this image.
// - The IDENTIFY, the first `C0 85 00 00 00 00` from 0x2000 (its strings byte-swapped as a drive keeps them; the
//   parser swaps bytes 20 to 93 back). Its offset, 0x2800, is the sim's choice, with the same four copies.
// - The version: an iXtreme text at 0x5FE0 if that byte isn't 0, else LT-Plus 3.0 if 0xD200 is '~', else markers
//   at 0x15000, 0xD160, 0xD000, else "Stock". This image is stock (0x5FE0 is 0, 0xD200 isn't '~') unless
//   `ltPlus30` is set.
// - The key: in the blocks 0xA000 to 0xEFFF but 0xD000, the first block whose last row is blank (0xFF); in it the
//   row before the first blank row from the third on. Here block 0xA000: filler to 0xA030, the key at 0xA030,
//   blank after it. The other key blocks are filler (no blank last row).
// - The serial: 80 bytes at 0xFF00.

export const BENQ_IMAGE_SIZE = 0x40000;
export const BENQ_INQUIRY_OFFSET = 0x26dc;
export const BENQ_IDENTIFY_OFFSET = 0x2800;
export const BENQ_KEY_OFFSET = 0xa030;
export const BENQ_SERIAL_OFFSET = 0xff00;

/** The identity a 0442's INQUIRY carries at [8..35] (ParseFirmwareImage's osig for it). */
export const BENQ_0442_IDENTITY = 'PBDS    VAD6038         0442';

/** The synthetic drive key every simulated BenQ has: an obvious pattern, B0 B1 B2 ... BF. */
export const SIM_BENQ_KEY: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 0xb0 + i);

/** The serial block's text: synthetic, space padded to 80 bytes. */
export const SIM_BENQ_SERIAL = 'SYNTHETICBENQ0000';

export interface BenqImageOptions {
  /** The drive key to embed. Default SIM_BENQ_KEY. */
  key?: Uint8Array;
  /** The serial text (80 bytes, space padded). Default SIM_BENQ_SERIAL. */
  serial?: string;
  /** Mark the image as LT-Plus 3.0 (img[0xD200] = '~'), the parser's test for it. Default false: stock. */
  ltPlus30?: boolean;
  /** Seeds the filler, so two images can differ in more than the key. Default 1. */
  seed?: number;
}

/** The 96-byte INQUIRY the image carries: the fixed header the parser looks for, the identity, spaces. */
export function benqInquiry(identity = BENQ_0442_IDENTITY): Uint8Array {
  const data = new Uint8Array(96).fill(0x20);
  data.set([0x05, 0x80, 0x00, 0x32, 0x5b, 0x00, 0x00, 0x00]);
  for (let i = 0; i < 28; i++) data[8 + i] = identity.charCodeAt(i);
  return data;
}

/** The 180-byte IDENTIFY PACKET DEVICE the image carries, its strings byte-swapped (sim's choice of content). */
export function benqIdentify(): Uint8Array {
  const data = new Uint8Array(180);
  data.set([0xc0, 0x85, 0x00, 0x00, 0x00, 0x00]);
  const put = (at: number, text: string, length: number): void => {
    const padded = text.padEnd(length, ' ');
    // A drive keeps each word's two characters the other way round.
    for (let i = 0; i < length; i += 2) {
      data[at + i] = padded.charCodeAt(i + 1);
      data[at + i + 1] = padded.charCodeAt(i);
    }
  };
  put(20, SIM_BENQ_SERIAL, 20);
  put(46, '0442', 8);
  put(54, 'PBDS VAD6038', 40);
  return data;
}

/** The key a BenQ image carries, found as ParseFirmwareImage finds it, or null if it finds none. */
export function readBenqImageKey(image: Uint8Array): Uint8Array | null {
  const blank = (at: number): boolean => {
    for (let i = 0; i < 16; i++) if (image[at + i] !== 0xff) return false;
    return true;
  };
  for (let block = 0xa000; block < 0xf000; block += 0x1000) {
    if (block === 0xd000 || !blank(block + 0xff0)) continue;
    for (let n = 32; n < 0x1000; n += 16) {
      if (blank(block + n + 16)) return image.slice(block + n, block + n + 16);
    }
  }
  return null;
}

/** Whether the image has a running firmware (its INQUIRY isn't erased): the sim's test for "the drive boots". */
export function benqImageRuns(image: Uint8Array): boolean {
  const area = image.subarray(BENQ_INQUIRY_OFFSET, BENQ_INQUIRY_OFFSET + 8);
  return !area.every((b) => b === 0xff) && !area.every((b) => b === 0x00);
}

/** A synthetic BenQ 0442 image (see the file's header). */
export function buildBenqImage(options: BenqImageOptions = {}): Uint8Array {
  const image = new Uint8Array(BENQ_IMAGE_SIZE);
  // Filler: 0x01 to 0xF0, so no run looks like erased flash or like the parser's INQUIRY or IDENTIFY pattern.
  let state = ((options.seed ?? 1) * 2246822519) >>> 0;
  for (let i = 0; i < image.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    image[i] = ((state >>> 24) % 0xf0) + 0x01;
  }
  const inquiry = benqInquiry();
  const identify = benqIdentify();
  for (let copy = 0; copy < 4; copy++) {
    image.set(inquiry, BENQ_INQUIRY_OFFSET + copy * 0x10000);
    image.set(identify, BENQ_IDENTIFY_OFFSET + copy * 0x10000);
  }
  image[0x5fe0] = 0; // no iXtreme version text
  image[0xd200] = options.ltPlus30 ? 0x7e : 0x20;
  image.set(options.key ?? SIM_BENQ_KEY, BENQ_KEY_OFFSET);
  image.fill(0xff, BENQ_KEY_OFFSET + 16, 0xb000);
  const serial = (options.serial ?? SIM_BENQ_SERIAL).padEnd(80, ' ').slice(0, 80);
  for (let i = 0; i < 80; i++) image[BENQ_SERIAL_OFFSET + i] = serial.charCodeAt(i);
  return image;
}
