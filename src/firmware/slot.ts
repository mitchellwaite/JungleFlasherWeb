// structs.h's FirmwareSlot: a firmware slot's information, 0x958 bytes. The original mallocs and memsets it and
// copies parts of it with memcpy at byte offsets, so here it is one buffer with a view per field at the
// original's offset: an overrun from one field into the next, a memset or a memcpy of the whole record
// behave as they do in the original. `image` is the 256 KB image the original's `image` pointer points to.

/** The record's size (AllocateSlotBuffers mallocs 0x958 bytes). */
export const FIRMWARE_SLOT_SIZE = 0x958;
/** A firmware image's size: every slot image is 256 KB. */
export const FIRMWARE_IMAGE_SIZE = 0x40000;

export class FirmwareSlot {
  /** The whole record, for memset and memcpy. */
  readonly bytes = new Uint8Array(FIRMWARE_SLOT_SIZE);
  readonly #view = new DataView(this.bytes.buffer);

  /** +0x004: the firmware file's name (Path::GetFileName), char[260], NUL-terminated. */
  readonly fileName = this.bytes.subarray(0x004, 0x108);
  /** +0x108: the firmware file's MD5 digest. */
  readonly fileMd5 = this.bytes.subarray(0x108, 0x118);
  /** +0x118: the drive key. */
  readonly key = this.bytes.subarray(0x118, 0x128);
  /** +0x12C: the file's full path, char[260]. */
  readonly filePath = this.bytes.subarray(0x12c, 0x230);
  /** +0x238: ATAPI INQUIRY, 116 bytes. */
  readonly inquiry = this.bytes.subarray(0x238, 0x2ac);
  /** +0x2AC: Lite-On's INQUIRY, 96 bytes. */
  readonly liteonInquiry = this.bytes.subarray(0x2ac, 0x30c);
  /** +0x30C: the start of IDENTIFY PACKET DEVICE, 0xB4 bytes. */
  readonly identify = this.bytes.subarray(0x30c, 0x3c0);
  /** +0x3C0 */
  readonly field3C0 = this.bytes.subarray(0x3c0, 0x3c4);
  /** +0x3C4: five AES keys, picked by inquiry[57]. */
  readonly liteonKeys = this.bytes.subarray(0x3c4, 0x414);
  /** +0x414: the IV the decrypted block is XORed with. */
  readonly liteonIv = this.bytes.subarray(0x414, 0x424);
  /** +0x424: the encrypted drive key. */
  readonly liteonKeyEnc = this.bytes.subarray(0x424, 0x434);
  /** +0x434: LO83info's INQUIRY, 96 bytes. */
  readonly lo83Inquiry = this.bytes.subarray(0x434, 0x494);
  /** +0x494: LO83info's serial block, 80 bytes. */
  readonly lo83Serial = this.bytes.subarray(0x494, 0x4e4);
  /** +0x4E4: LO83info's key. */
  readonly lo83Key = this.bytes.subarray(0x4e4, 0x4f4);
  /** +0x4F4 */
  readonly field4F4 = this.bytes.subarray(0x4f4, 0x7e4);
  /** +0x7EC: the serial block saved as Serial.bin, 0x100 bytes (a union with the three fields below). */
  readonly serial = this.bytes.subarray(0x7ec, 0x8ec);
  /** +0x7EC: the union's first 0x80 bytes. */
  readonly serialHead = this.bytes.subarray(0x7ec, 0x86c);
  /** +0x86C: the 96-byte INQUIRY kept with the serial block. */
  readonly serialInquiry = this.bytes.subarray(0x86c, 0x8cc);
  /** +0x8CC: the union's last 0x20 bytes. */
  readonly serialTail = this.bytes.subarray(0x8cc, 0x8ec);
  /** +0x8EC: the firmware's OSIG text, char[32]. */
  readonly osig = this.bytes.subarray(0x8ec, 0x90c);
  /** +0x90C: the OSIG the spoof writes, char[32]. */
  readonly spoofOsig = this.bytes.subarray(0x90c, 0x92c);
  /** +0x92C: the 18 bytes after iXtreme's key, in 32. */
  readonly firmwareVersion = this.bytes.subarray(0x92c, 0x94c);
  /** +0x94C */
  readonly field94C = this.bytes.subarray(0x94c, 0x94e);
  /** +0x952 */
  readonly field952 = this.bytes.subarray(0x952, 0x954);

  /** +0x954: the firmware image (256 KB). The original's pointer; here its own buffer, kept by memset. */
  image: Uint8Array = new Uint8Array(FIRMWARE_IMAGE_SIZE);

  /** +0x000 (unsigned short) */
  get type(): number {
    return this.#view.getUint16(0x000, true);
  }
  set type(v: number) {
    this.#view.setUint16(0x000, v & 0xffff, true);
  }
  /** +0x002 (unsigned short) */
  get subtype(): number {
    return this.#view.getUint16(0x002, true);
  }
  set subtype(v: number) {
    this.#view.setUint16(0x002, v & 0xffff, true);
  }
  /** +0x128: where the key is in the image (unsigned long). */
  get keyOffset(): number {
    return this.#view.getUint32(0x128, true);
  }
  set keyOffset(v: number) {
    this.#view.setUint32(0x128, v >>> 0, true);
  }
  /** +0x230: where the INQUIRY template is in the image (int). */
  get inquiryOffset(): number {
    return this.#view.getInt32(0x230, true);
  }
  set inquiryOffset(v: number) {
    this.#view.setInt32(0x230, v | 0, true);
  }
  /** +0x234: where the IDENTIFY template is in the image (int). */
  get identifyOffset(): number {
    return this.#view.getInt32(0x234, true);
  }
  set identifyOffset(v: number) {
    this.#view.setInt32(0x234, v | 0, true);
  }
  /** +0x7E4: the image's checksum (unsigned long). */
  get fwChecksum(): number {
    return this.#view.getUint32(0x7e4, true);
  }
  set fwChecksum(v: number) {
    this.#view.setUint32(0x7e4, v >>> 0, true);
  }
  /** +0x7E8: where the serial block is in the image (unsigned long). */
  get serialOffset(): number {
    return this.#view.getUint32(0x7e8, true);
  }
  set serialOffset(v: number) {
    this.#view.setUint32(0x7e8, v >>> 0, true);
  }
  /** +0x94E: the type of the drive spoofed (unsigned short). */
  get spoofType(): number {
    return this.#view.getUint16(0x94e, true);
  }
  set spoofType(v: number) {
    this.#view.setUint16(0x94e, v & 0xffff, true);
  }
  /** +0x950: the subtype of the drive spoofed (unsigned short). */
  get spoofSubtype(): number {
    return this.#view.getUint16(0x950, true);
  }
  set spoofSubtype(v: number) {
    this.#view.setUint16(0x950, v & 0xffff, true);
  }

  /** memset(slot, 0, 0x958): the record's fields, not the image. */
  clear(): void {
    this.bytes.fill(0);
  }
}

/** The C string at the start of `field` (up to its first NUL), as Latin-1 (the original's char strings). */
export function cString(field: Uint8Array): string {
  let end = field.indexOf(0);
  if (end < 0) end = field.length;
  let s = '';
  for (let i = 0; i < end; i++) s += String.fromCharCode(field[i] ?? 0);
  return s;
}

/** strcpy/sprintf into a char field: the text's low bytes, then a NUL, cut to the field (the original's own
 * lengths never overflow these). */
export function setCString(field: Uint8Array, text: string): void {
  const n = Math.min(text.length, field.length - 1);
  for (let i = 0; i < n; i++) field[i] = text.charCodeAt(i) & 0xff;
  field[n] = 0;
}
