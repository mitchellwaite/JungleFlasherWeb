// The simulated Hitachi-LG GDR-3120L (revisions 0032 to 0059, 0078 and 0079, stock or iXtreme LT-Plus): what its
// firmware does with the ATAPI commands JungleFlasher's Hitachi code sends, behind SimDrive (drive.ts), which does the
// ATA side (registers, PIO transfers) and calls `run` for each PACKET command.
//
// The model is the drive's own firmware, read from the annotated source in ixtreme-hitachi (labels cited below in
// the form `label`), not JungleFlasher's code. The CPU can't be run, so what JungleFlasher uploads is recognised by
// its bytes (the read routine, the flash routine, the 47/59 unlock code and the 79 Unlock CD's code) and does what
// that code does. Where the firmware doesn't settle a behaviour, the choice is marked "sim's choice".
//
// What it models:
// - Opcodes. The drive has two ATAPI opcode tables, `atapi_opcode_index` (normal, 17 opcodes) and
//   `atapi_opcode_index_modeb` (Mode B, 44); any other opcode reaches `atapi_invalid_opcode` (cmd_error 0x11:
//   sense 05/81/00, in Mode B remapped by `sense_remap_modeb` to 05/24/00). `is_mode_b` is drive_flags bit 0x40.
//   Allowed opcodes whose behaviour doesn't matter here (READ, READ TOC, ...) are accepted without data (sim's choice).
// - INQUIRY (`atapi_inquiry`): 96 bytes of `inquiry_data` (the template in the flash at 0x3D47C), bytes 36 to 39
//   "0BMA"; outside Mode B the control byte cdb[5] must have bits 0xC0 set (else cmd_error 0x0D, 05/55/00; 0x11 on
//   0032). IDENTIFY PACKET DEVICE (`ata_identify_packet`): `identify_packet_data` (256 bytes, at 0x3D4EC).
// - Unit attention (`atapi_check_attention`, `atapi_check_ready`): after power-on or a reset (`host_reset_st_start`
//   sets drive_flags bit 0x01) the first TEST UNIT READY, START STOP UNIT or MODE SELECT gets CHECK CONDITION
//   06/29/00 (cmd_error 0x12) and clears it; in Mode B a medium change (mode_req_flags bit 0x20, set when a disc
//   becomes ready) gives 06/28/00 (0x15) to the next one. INQUIRY, REQUEST SENSE and E7 don't check it.
// - Readiness (`atapi_check_ready`): tray open or no disc: 02/3A/00 (cmd_error 4).
// - START STOP UNIT (`atapi_start_stop_unit`): outside Mode B (and test mode) cmd_error 0x11; LoEj/Start 2 ejects,
//   3 loads (the tray), 0 stops, 1 starts, power conditions 2, 3, 5 accepted, others cmd_error 0x0A.
// - PLAY AUDIO(10/12), PAUSE/RESUME (Mode B only): the start is cdb[2..5] and the length cdb[6..9] of the (12), so
//   JungleFlasher's cdb[8] = 1, cdb[9] = 43 is a length of 299 blocks from LBA 0, not an LBA. PAUSE or RESUME with
//   nothing playing or paused: cmd_error 0x11 (`pause_resume_bad_state`).
// - E7 (`atapi_vendor_e7`; cdb[1] is not checked but for 0E 'HL'; no Mode B test; the table is the same in both
//   modes): E7 0E 'HL' (`vendor_e7_hl_reset`: raises the reset unit attention); on 0032 to 0059 E7 xx 'RPC' ... 'JD4 '
//   sets host_flags_59e bit 0x10; E7 xx 'IT' then cdb[4]: 01 read memory (`vendor_read_mem_start`: refused silently
//   for an address or an end in 0x90xxxxxx and the DRAM windows 0x8002EC00-0x80037300 and 0x8003A000-0x8003A300;
//   so JungleFlasher's 0x91xxxxxx mirror is read, through `copy_to_dram`, which on LT-Plus 2.0 is the stealth view),
//   02 write memory (no check), AA INQUIRY template, CC poke a DRAM byte (`vendor_e7_poke_dram`: byte cdb[5] to
//   cdb[8..11], 0x80000000 + i is DRAM offset i), 30 90 90 xx (`vendor_e7_3090`: D0 01 Mode B: drive_flags |= 0x50),
//   3B 06 upload and 3B 07 execute; 0078/0079 removed 01, 02, 03, AA, BB, CC, 99 and 52 (cmd_error 0x11).
//   Not modelled (cmd_error 0x11, sim's choice): E7 03, 2B, 52, 99, BB, DD, EE and the other 30 90 90 sub-commands
//   (which succeed without effect).
// - E7 3B 06 (`vendor_e7_3b_upload`, `vendor_upload_start`): on 0047, 0059 and 0079 only with power_flags bit 0x10
//   (0x5A5, 0x5A9, 0x5BD), else it returns without a data phase; length cdb[8..11] (JungleFlasher puts it in
//   cdb[10..11]), the bytes go to DRAM from offset 0, checksum rule of `vendor_upload_wait`: the 16-bit sum of all
//   bytes but the last two plus the u16 (little-endian) in them is 0, else cmd_error 7 and host_flags_59e bit 0x08
//   (set at the start) cleared. The two checksum bytes are stored with the data, so a 20-byte re-upload overwrites
//   DRAM bytes 18 and 19 with its checksum. E7 3B 07 (`vendor_upload_exec`): the CDB goes to DRAM 0x10010, cdb[8..11]
//   0 does nothing, otherwise it must be 1 to 0x60000 and bit 0x08 set (else cmd_error 0x0A), then `vendor_jump_to_dram`
//   runs DRAM 0; the code ends the command itself (cmd_phase = 4 at the revision's address).
// - The uploaded code. Recognised: the read routines (hitachiRead*: size at 2, address at 11, cmd_phase's address at
//   300 and 335), the flash routine (header, two code blocks, the encrypted sector; erases and programs the sector
//   and ends the command through the address the header's byte 64 names), and any code made of `bset`/`bclr`
//   imm8,(abs16), `mov imm8,d0`, `movbu d0,(abs16)`, `rets` (the 47/59 unlock, the unlock CD's code). A routine whose
//   cmd_phase address isn't this revision's never ends the command: the drive hangs until a power cycle (the real
//   drive stays in cmd_phase 2). Other code: ends the command, no effect (sim's choice; a real drive would run it).
// - MODE SELECT(10) (`atapi_mode_select10`, `mode_select_apply`, `mode_select_commit`): page 0x3B is the key challenge
//   (`key_write_handler`, `aes_unwrap_session_key`, MODE SENSE `mode_sense_page_3b`, `aes_key_page_reply`: the 32
//   bytes are CBC-decrypted with the key slot's key into a session key and an extra block, neither may be all zero;
//   the answer is zeros and the extra block CBC-encrypted under the session key). A header-only list (cdb[8] = 8)
//   in Mode B goes to `mode_select_commit`, which sets host_flags_59e bit 0x08 ("execute mode on") when the page code
//   byte atapi_resp_buf[8] has none of the bits 0xBF; page 9 on 0036 to 0059 sets power_flags bit 0x10 when Mode B
//   was entered at power-on (drive_flags 0x40 set, 0x10 clear). With the bit set on 0032 to 0059, a MODE SELECT whose
//   cdb[3..4] is 'HL' runs DRAM 0 (the unlock), and a bare one ("execute mode off") fails with cmd_error 0x0B and
//   clears the bit (`mode_select_upload_blk`); on 0078 and 0079 neither exists, and a bare one just fails.
// - Mode B (drive_flags bit 0x40): `power_on_init_ports` sets it when port 0xD98D bit 4 reads 0 (stock 0078/0079
//   also need `key_slot_has_key` = 0; LT-Plus `ltp_init_port` also when the tray is half open, and on 0079 sets
//   power_flags bit 0x10 then); E7 30 90 90 D0 01 sets it and nothing clears it but a power cycle (or E7 02 writing
//   drive_flags on 0032 to 0059). Nothing in the firmware names the port, so the pin is the profile's `modeBPin`
//   (sim's choice, default high: normal mode).
// - LT-Plus 2.0's stealth (`ltp_stealth_copy`, patch S): copies from flash through `copy_to_dram` (E7 01) read the
//   stock bytes of the hidden ranges (0x3000-0x3FFF as 0xFF, 0x5000-0x5FFF as 0x74, the patch-site blocks, the checksum
//   word as stock's on all but 0032 and 0036). JungleFlasher's uploaded read routine reads the chip itself. Where
//   the stock bytes come from (a table in the image at 0x5800) is the sim's layout. If the hook is there and 0x5000
//   is blank, the drive hangs on its next copy (docs/ANALYSIS.md, "The brick").
// - The 79 Unlock CD: `unlockCd` as the profile's disc. PLAY AUDIO from LBA 0 with the CD loads its code into DRAM
//   from offset 0; PAUSE inside a window after the play (sim's choice, `unlockWindowMs`: from 100 ms to 1500 ms) leaves
//   it there, later the audio buffer has overwritten it, earlier it isn't loaded yet. Executing it sets 0x5BD bit 0x10.
// - Power: a power cycle clears RAM, DRAM, Mode B, the flags and the hang, and recomputes Mode B as above.
//
// Not modelled: BB (key write and unlock) and the parameter sector's erase, the recovery mode (checksum word wrong:
// the firmware's recovery code answers INQUIRY and E7 3B only), disc reads, the other pages of MODE SELECT/SENSE.

import { AesDecryptCbcBlock, AesEncryptCbcBlock } from '../../crypto/aes';
import { DecryptHitachiFirmware } from '../../crypto/hitachi';
import {
  hitachiFlashCode1_y,
  hitachiFlashCode2_ei,
  hitachiFlashHeader_v,
  hitachiRead32_n,
  hitachiRead36_i,
  hitachiRead47_p,
  hitachiRead59_w,
  hitachiRead79,
} from '../../generated/data/form1_data';
import { timeGetTime } from '../../time';
import {
  buildHitachiImage,
  HITACHI_IDENTIFY_OFFSET,
  HITACHI_IMAGE_SIZE,
  HITACHI_INQUIRY_OFFSET,
  HITACHI_REVISIONS,
  HITACHI_SHADOW_BASE,
  hitachiRevisionById,
  hitachiRevisionChecksum,
  hitachiShadowBlocks,
  type HitachiRevision,
  type HitachiRevisionId,
} from './hitachiimage';

export type HitachiTray = 'closed' | 'open' | 'half';

export interface HitachiOptions {
  /** The revision (and key slot) to build the flash for. */
  revision: HitachiRevisionId;
  ltPlus?: boolean;
  /** The drive key (default SIM_HITACHI_KEY), or null for a blank key slot. */
  key?: Uint8Array | null;
  serial?: string;
  seed?: number;
  /** A flash image to start with (256 KB) instead of the built one. */
  image?: Uint8Array;
  /** Port 0xD98D bit 4 reads 0 at power-on, which starts the drive in Mode B (sim's choice, see above). */
  modeBPin?: boolean;
  /** The disc in the tray: JungleFlasher's 79 Unlock CD, an ordinary audio CD, or none (default). */
  disc?: 'unlock79' | 'audio' | null;
  /** How long erasing and programming one flash sector keeps the drive busy, ms (sim's choice, default 50). */
  flashSectorMs?: number;
  /** The window after PLAY AUDIO in which PAUSE leaves the unlock CD's code in DRAM, ms from/to (sim's choice). */
  unlockWindowMs?: readonly [number, number];
  /** How long the drive is busy (BSY) after power comes on, ms (default 0): JungleFlasher's Mode B loop covers it. */
  powerUpMs?: number;
  /** How long the drive reports "becoming ready" (02/04/01) after its tray closes on a disc, ms (default 0). */
  becomingReadyMs?: number;
}

/** What `run` hands back to SimDrive (the drive's own CdbResult plus a busy time and the hang). */
export type HitachiCheck = { kind: 'check'; key: number; asc: number; ascq?: number };
export type HitachiResult =
  | { kind: 'none'; busyMs?: number }
  | { kind: 'in'; data: Uint8Array; busyMs?: number }
  | { kind: 'out'; length: number; done: (data: Uint8Array) => void | Uint8Array | HitachiCheck }
  | HitachiCheck
  | { kind: 'hang' };

/** What SimHitachi needs of the drive around it. */
export interface HitachiHost {
  tray(): HitachiTray;
  openTray(): void;
  closeTray(): void;
}

const DRAM_SIZE = 0x80000;
const RAM_SIZE = 0x10000;

// The drive_flags bits (memory.inc), host_flags_59e and power_flags_5a5.
const DF_ATTENTION = 0x01;
const DF_MODE_B_COMMAND = 0x10;
const DF_MODE_B = 0x40;
const HF_UPLOAD_VALID = 0x08; // "execute mode" too: one bit
const HF_RPC = 0x10;
const PF_UPLOAD_ALLOWED = 0x10;

/** `sense_code_table`: key, ASC, ASCQ per cmd_error. */
const SENSE: readonly (readonly [number, number, number])[] = [
  [0x00, 0x00, 0x00],
  [0x01, 0x80, 0x00],
  [0x02, 0x04, 0x01],
  [0x02, 0x30, 0x00],
  [0x02, 0x3a, 0x00],
  [0x03, 0x57, 0x00],
  [0x03, 0x80, 0x00],
  [0x04, 0x00, 0x00],
  [0x04, 0x08, 0x03],
  [0x05, 0x21, 0x00],
  [0x05, 0x24, 0x00],
  [0x05, 0x26, 0x00],
  [0x05, 0x30, 0x02],
  [0x05, 0x55, 0x00],
  [0x05, 0x64, 0x00],
  [0x05, 0x6f, 0x00],
  [0x05, 0x80, 0x00],
  [0x05, 0x81, 0x00],
  [0x06, 0x29, 0x00],
  [0x06, 0x2e, 0x00],
  [0x0f, 0xff, 0xff],
  [0x06, 0x28, 0x00],
  [0x00, 0x00, 0x00],
  [0x05, 0x24, 0x00],
  [0x06, 0x28, 0x00],
  [0x06, 0x29, 0x00],
  [0x06, 0x2a, 0x00],
  [0x02, 0x04, 0x01],
  [0x05, 0x80, 0x01],
  [0x02, 0x3a, 0x00],
  [0x03, 0x11, 0x00],
  [0x05, 0x21, 0x00],
];
/** `sense_remap_modeb`: Mode B shows the vendor codes as standard ones (the entries above 0x1F are the standard ones). */
const SENSE_MODE_B: Readonly<Record<number, readonly [number, number, number]>> = {
  0x1e: [0x03, 0x11, 0x00],
  0x17: [0x05, 0x24, 0x00],
  0x33: [0x05, 0x30, 0x02],
  0x2e: [0x02, 0x06, 0x00],
};

/** `atapi_opcode_index_modeb` and `atapi_opcode_index`: the opcodes that reach a handler. */
const OPCODES_MODE_B = new Set([
  0x00, 0x01, 0x03, 0x12, 0x1b, 0x1e, 0x23, 0x25, 0x28, 0x2b, 0x3b, 0x3c, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47,
  0x49, 0x4a, 0x4b, 0x4e, 0x51, 0x52, 0x55, 0x5a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa7, 0xa8, 0xa9, 0xac, 0xad, 0xb6,
  0xb9, 0xba, 0xbb, 0xbd, 0xbe, 0xe7, 0xfe, 0xff,
]);
const OPCODES_NORMAL = new Set([
  0x00, 0x03, 0x12, 0x1b, 0x25, 0x28, 0x2b, 0x3b, 0x3c, 0x43, 0x55, 0x5a, 0xa3, 0xa4, 0xad, 0xbe, 0xe7,
]);

function be32(b: Uint8Array, at: number): number {
  return (((b[at] ?? 0) << 24) | ((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0)) >>> 0;
}
function be16(b: Uint8Array, at: number): number {
  return ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
}
function le32(b: Uint8Array, at: number): number {
  return ((b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) | ((b[at + 2] ?? 0) << 16) | ((b[at + 3] ?? 0) << 24)) >>> 0;
}
function allEqual(b: Uint8Array, value: number): boolean {
  return b.every((x) => x === value);
}

/** The read routines by revision, as JungleFlasher's tables hold them. */
const READ_ROUTINES: readonly (readonly [string, Uint8Array])[] = [
  ['0032', hitachiRead32_n],
  ['0036', hitachiRead36_i],
  ['0047', hitachiRead47_p],
  ['0059', hitachiRead59_w],
  ['0079', hitachiRead79],
];

/** `bytes` equals `table` but at the half-open ranges `except`. */
function equalExcept(
  bytes: Uint8Array,
  table: Uint8Array,
  at: number,
  except: readonly (readonly [number, number])[],
): boolean {
  for (let i = 0; i < table.length; i++) {
    if (except.some(([from, to]) => i + at >= from && i + at < to)) continue;
    if (bytes[at + i] !== table[i]) return false;
  }
  return true;
}

/** A recognised piece of uploaded code. */
type Routine =
  | { kind: 'read'; size: number; address: number; phase: number }
  | { kind: 'flash'; address: number; length: number; phase: number }
  | {
      kind: 'tiny';
      effects: ReadonlyArray<{ op: 'bset' | 'bclr' | 'store'; address: number; value: number }>;
    }
  | { kind: 'unknown' };

export class SimHitachi {
  readonly options: HitachiOptions;
  /** The flash, the CPU's (decrypted) view. */
  readonly flash: Uint8Array;
  /** The drive's DRAM (CPU 0x80000000) and internal RAM (CPU 0x0000). */
  readonly dram = new Uint8Array(DRAM_SIZE);
  readonly ram = new Uint8Array(RAM_SIZE);
  private readonly host: HitachiHost;
  private cachedRevision: HitachiRevision | null = null;
  private mediumChanged = false;
  private readyAt = 0;
  private discPresent: 'unlock79' | 'audio' | null;
  private audio: { state: 'none' | 'playing' | 'paused'; startedAt: number } = {
    state: 'none',
    startedAt: 0,
  };
  /** atapi_resp_buf: the response buffer MODE SELECT lists and MODE SENSE answers go through (stale between commands). */
  private readonly respBuf = new Uint8Array(0x100);
  private authenticated = false;
  private sessionIv = new Uint8Array(16);
  private sessionKey = new Uint8Array(16);
  private sessionExtra = new Uint8Array(16);
  /** Set by the unlock CD's playback: the unlock code is in DRAM. */
  hangs = false;

  constructor(options: HitachiOptions, host: HitachiHost) {
    this.options = options;
    this.host = host;
    this.discPresent = options.disc ?? null;
    const image =
      options.image ??
      buildHitachiImage({
        revision: options.revision,
        ltPlus: options.ltPlus,
        key: options.key,
        serial: options.serial,
        seed: options.seed,
      });
    if (image.length !== HITACHI_IMAGE_SIZE) throw new Error('A Hitachi flash image is 256 KB');
    this.flash = image.slice();
    this.powerCycle(host.tray());
  }

  // ---- the flash and what it says about the drive ----

  /** The firmware's revision, from the revision checksum JungleFlasher uses (the options' as a fallback). */
  get revision(): HitachiRevision {
    this.cachedRevision ??=
      HITACHI_REVISIONS.find((r) => r.revisionChecksum === hitachiRevisionChecksum(this.flash)) ??
      hitachiRevisionById(this.options.revision);
    return this.cachedRevision;
  }

  /** The flash was programmed: forget what was derived from it. */
  private flashChanged(): void {
    this.cachedRevision = null;
  }

  /** Does the key slot hold a key (`key_slot_has_key`: not 16 x 0x74 and not 16 x 0xFF)? */
  get keyPresent(): boolean {
    const slot = this.flash.subarray(this.revision.keySlot, this.revision.keySlot + 16);
    return !allEqual(slot, 0x74) && !allEqual(slot, 0xff);
  }

  /** The drive key as the slot holds it. */
  get key(): Uint8Array {
    return this.flash.slice(this.revision.keySlot, this.revision.keySlot + 16);
  }

  /** LT-Plus's init hook is in the flash (the power-on init jumps to `ltp_init_port`). */
  get ltPlusInit(): boolean {
    return this.flash[this.revision.initSite] === 0xdc;
  }

  /** LT-Plus 2.0's stealth hook is in the flash (`copy_to_dram` jumps to 0x5000). */
  get stealthHook(): boolean {
    const site = this.revision.hookSite;
    return site !== null && this.flash[site] === 0xdc;
  }

  /** The hook is there but the code it jumps to is gone (erased): the next copy never returns. */
  get stealthBroken(): boolean {
    if (!this.stealthHook) return false;
    const code = this.flash.subarray(0x5000, 0x6000);
    return allEqual(code, 0x74) || allEqual(code, 0xff);
  }

  get modeB(): boolean {
    return (this.ram[this.revision.ram.driveFlags]! & DF_MODE_B) !== 0;
  }

  private flag(address: number, mask: number): boolean {
    return (this.ram[address]! & mask) !== 0;
  }

  private setFlag(address: number, mask: number, on: boolean): void {
    this.ram[address] = on ? this.ram[address]! | mask : this.ram[address]! & ~mask;
  }

  get uploadValid(): boolean {
    return this.flag(this.revision.ram.hostFlags, HF_UPLOAD_VALID);
  }

  get uploadAllowed(): boolean {
    return this.flag(this.revision.ram.powerFlags, PF_UPLOAD_ALLOWED);
  }

  get disc(): 'unlock79' | 'audio' | null {
    return this.discPresent;
  }

  insertDisc(disc: 'unlock79' | 'audio' | null): void {
    this.discPresent = disc;
  }

  // ---- power, resets, the tray ----

  /**
   * Power comes on (`power_on_init_ports`, `host_reset_st_start`): RAM and DRAM clear, the reset attention is
   * pending, Mode B is set as the firmware's rules say for `tray` (see the top).
   */
  powerCycle(tray: HitachiTray): void {
    this.cachedRevision = null;
    this.ram.fill(0);
    this.dram.fill(0);
    this.respBuf.fill(0);
    this.hangs = false;
    this.audio = { state: 'none', startedAt: 0 };
    this.authenticated = false;
    this.mediumChanged = false;
    const r = this.revision;
    this.setFlag(r.ram.driveFlags, DF_ATTENTION, true);
    const pinLow = this.options.modeBPin ?? false;
    let modeB: boolean;
    if (this.ltPlusInit) {
      // `ltp_init_port`: the pin, or tray_port bit 0 (the tray half open); 0079 also sets power_flags bit 0x10.
      modeB = pinLow || tray === 'half';
      if (modeB && r.number === 79) this.setFlag(r.ram.powerFlags, PF_UPLOAD_ALLOWED, true);
    } else if (r.number >= 78)
      modeB = pinLow && !this.keyPresent; // `poweron_modeb_keyslot`
    else modeB = pinLow;
    this.setFlag(r.ram.driveFlags, DF_MODE_B, modeB);
    if (this.discPresent !== null && tray === 'closed')
      this.readyAt = timeGetTime() + (this.options.becomingReadyMs ?? 0);
  }

  /** A host reset (DEVICE RESET, SRST): the reset unit attention. Mode B stays. */
  hostReset(): void {
    this.setFlag(this.revision.ram.driveFlags, DF_ATTENTION, true);
    this.audio = { state: 'none', startedAt: 0 };
  }

  /** The tray moved (the drive calls this after the move): a disc coming in raises the medium change. */
  trayMoved(state: HitachiTray): void {
    this.audio = { state: 'none', startedAt: 0 };
    if (state === 'closed' && this.discPresent !== null) {
      this.mediumChanged = true; // `discinit_st8_done`: mode_req_flags bit 0x20
      this.readyAt = timeGetTime() + (this.options.becomingReadyMs ?? 0);
    }
  }

  // ---- ATA side ----

  /** IDENTIFY PACKET DEVICE (`ata_identify_packet`): the template, 256 bytes. */
  identifyPacket(): Uint8Array {
    const at = this.find([0xc0, 0x85, 0, 0, 0, 0]) ?? HITACHI_IDENTIFY_OFFSET;
    const data = new Uint8Array(512); // the template is 256 bytes, the rest of the block zero (`xbuf_clear`)
    data.set(this.flash.subarray(at, at + 256));
    return data;
  }

  /** The 96-byte INQUIRY template: ParseFirmwareImage's scan (05 80 00 32 .. 00 .. 00 from 0x3C000). */
  private inquiryTemplate(): Uint8Array {
    for (let i = 0x3c000; i < 0x3e000; i++) {
      const f = this.flash;
      if (
        f[i] === 5 &&
        f[i + 1] === 0x80 &&
        f[i + 2] === 0 &&
        f[i + 3] === 0x32 &&
        f[i + 5] === 0 &&
        f[i + 7] === 0
      )
        return this.flash.slice(i, i + 0x60);
    }
    return this.flash.slice(HITACHI_INQUIRY_OFFSET, HITACHI_INQUIRY_OFFSET + 0x60);
  }

  private find(pattern: number[]): number | null {
    for (let i = 0x3c000; i < 0x3e000; i++) {
      if (pattern.every((b, k) => this.flash[i + k] === b)) return i;
    }
    return null;
  }

  // ---- commands ----

  /** cmd_error `code`: the CHECK CONDITION the drive reports for it (remapped in Mode B). */
  private fail(code: number): HitachiCheck {
    let entry = SENSE[code] ?? SENSE[0x11]!;
    if (this.modeB) {
      const mapped =
        code === 1 || code === 6
          ? 0x1e
          : code === 0x10 || code === 0x11 || code === 0x14
            ? 0x17
            : code === 3
              ? 0x33
              : code === 5
                ? 0x2e
                : null;
      if (mapped !== null) entry = SENSE_MODE_B[mapped] ?? entry;
    }
    return { kind: 'check', key: entry[0], asc: entry[1], ascq: entry[2] };
  }

  /** `atapi_check_attention`: the reset attention, or in Mode B the medium change; null when the command may go on. */
  private attention(): HitachiCheck | null {
    const flags = this.revision.ram.driveFlags;
    if (this.flag(flags, DF_ATTENTION)) {
      this.setFlag(flags, DF_ATTENTION, false);
      this.mediumChanged = false;
      return this.fail(0x12);
    }
    if (this.mediumChanged) {
      this.mediumChanged = false;
      if (this.modeB) return this.fail(0x15);
    }
    return null;
  }

  /** `atapi_check_ready`: the attention, then the tray and the disc. */
  private notReady(): HitachiCheck | null {
    const att = this.attention();
    if (att) return att;
    if (this.host.tray() !== 'closed' || this.discPresent === null) return this.fail(4);
    if (timeGetTime() < this.readyAt) return this.fail(2);
    return null;
  }

  /** The command SimDrive passes: null where the drive's own generic handler answers (REQUEST SENSE). */
  run(cdb: Uint8Array): HitachiResult | null {
    const op = cdb[0] ?? 0;
    if (!(this.modeB ? OPCODES_MODE_B : OPCODES_NORMAL).has(op)) return this.fail(0x11); // atapi_invalid_opcode
    switch (op) {
      case 0x00: // atapi_test_unit_ready
        return this.notReady() ?? { kind: 'none' };
      case 0x03:
        // atapi_request_sense builds its 18 bytes in atapi_resp_buf, which overwrites what a MODE SENSE left there.
        this.respBuf.fill(0, 0, 18);
        return null;
      case 0x12:
        return this.inquiry(cdb);
      case 0x1b:
        return this.startStop(cdb);
      case 0x45:
      case 0xa5:
        return this.playAudio();
      case 0x4b:
        return this.pauseResume(cdb);
      case 0x55:
        return this.modeSelect(cdb);
      case 0x5a:
        return this.modeSense(cdb);
      case 0xe7:
        return this.vendor(cdb);
      default:
        return this.notReady() ?? { kind: 'none' }; // sim's choice: allowed, not modelled
    }
  }

  private inquiry(cdb: Uint8Array): HitachiResult {
    // atapi_inquiry: EVPD/CmdDt or a page code: invalid field; outside Mode B the control byte needs 0xC0.
    if (((cdb[1] ?? 0) & 0x03) !== 0 || (cdb[2] ?? 0) !== 0) return this.fail(0x0a);
    if (!this.modeB && ((cdb[5] ?? 0) & 0xc0) !== 0xc0)
      return this.fail(this.revision.number >= 36 ? 0x0d : 0x11);
    const length = Math.min(cdb[4] ?? 0, 0x60);
    if (length === 0) return { kind: 'none' };
    const data = this.inquiryTemplate();
    data.set([0x30, 0x42, 0x4d, 0x41], 36); // bytes 36 to 39: "0BMA"
    return { kind: 'in', data: data.slice(0, length) };
  }

  private startStop(cdb: Uint8Array): HitachiResult {
    if (!this.modeB) return this.fail(0x11); // outside Mode B (and test mode) before anything else
    const att = this.attention();
    if (att) return att;
    const power = (cdb[4] ?? 0) & 0xf0;
    const load = (cdb[4] ?? 0) & 3;
    if (power === 0) {
      if (load === 2) this.host.openTray();
      else if (load === 3) this.host.closeTray();
      return { kind: 'none' };
    }
    if (power === 0x20 || power === 0x30 || power === 0x50) return { kind: 'none' };
    return this.fail(0x0a);
  }

  private playAudio(): HitachiResult {
    const bad = this.notReady();
    if (bad) return bad;
    this.audio = { state: 'playing', startedAt: timeGetTime() };
    return { kind: 'none' };
  }

  private pauseResume(cdb: Uint8Array): HitachiResult {
    const bad = this.attention();
    if (bad) return bad;
    if (this.audio.state === 'none') return this.fail(0x11);
    if (((cdb[8] ?? 0) & 1) !== 0) {
      if (this.audio.state === 'paused') this.audio = { state: 'playing', startedAt: timeGetTime() };
      return { kind: 'none' };
    }
    if (this.audio.state === 'playing') {
      const elapsed = timeGetTime() - this.audio.startedAt;
      const [from, to] = this.options.unlockWindowMs ?? [100, 1500];
      if (this.discPresent === 'unlock79' && elapsed >= from) {
        // The audio buffer is DRAM from offset 0: the CD's code, until the playback overwrites it.
        if (elapsed <= to) this.dram.set(UNLOCK_CD_CODE, 0);
        else this.dram.fill(0x40, 0, UNLOCK_CD_CODE.length + 16);
      }
      this.audio = { state: 'paused', startedAt: this.audio.startedAt };
    }
    return { kind: 'none' };
  }

  // ---- MODE SELECT and MODE SENSE ----

  private modeSelect(cdb: Uint8Array): HitachiResult {
    const att = this.attention();
    if (att) return att;
    const r = this.revision;
    const flags = r.ram.hostFlags;
    const bit8 = this.flag(flags, HF_UPLOAD_VALID);
    if (r.number <= 59) {
      // `.L90026451`: with the upload valid, 'HL' in cdb[3..4] runs DRAM 0 (the unlock).
      if (bit8 && cdb[3] === 0x48 && cdb[4] === 0x4c) return this.execute(false);
      if (this.flag(flags, HF_RPC)) return { kind: 'none' }; // vendor_upload_recv (sim's choice: accepted, no effect)
    }
    const length = ((cdb[7] ?? 0) << 8) | (cdb[8] ?? 0);
    if (!bit8) {
      if ((cdb[7] ?? 0) !== 0) return this.fail(0x0b);
      if ((cdb[8] ?? 0) === 0) return { kind: 'none' };
      if ((cdb[8] ?? 0) > 0x78) return this.fail(0x0b);
    } else if (r.number <= 59) {
      // `mode_select_upload_blk`: the data (or what is left in DRAM 0x3CC00) must have 'HL' at 4 and 5, else
      // cmd_error 0x0B and the execute mode is off; 0047, 0059 and 0079 also need the power flag.
      const finish = (data: Uint8Array): void | HitachiCheck => {
        this.dram.set(data, 0x3cc00);
        if ((r.number === 47 || r.number === 59) && !this.uploadAllowed) return this.fail(0x0b);
        if (this.dram[0x3cc04] !== 0x48 || this.dram[0x3cc05] !== 0x4c) {
          this.setFlag(flags, HF_UPLOAD_VALID, false);
          return this.fail(0x0b);
        }
        // A real MODE SELECT upload block: not modelled (the Mode Select transfer isn't reachable by Port I/O).
        return this.fail(0x0b);
      };
      if (length === 0) {
        const result = finish(new Uint8Array(0));
        return result ?? { kind: 'none' };
      }
      return { kind: 'out', length, done: (data) => finish(data) ?? undefined };
    }
    if (length === 0) return this.fail(0x0b); // 0078/0079 with the bit set: mode_select_apply of nothing
    return { kind: 'out', length, done: (data) => this.applyModeSelect(data) };
  }

  /** `mode_select_apply` for a received parameter list of `data.length` bytes (atapi_cdb[8]). */
  private applyModeSelect(data: Uint8Array): void | HitachiCheck {
    const r = this.revision;
    this.respBuf.set(data.subarray(0, this.respBuf.length), 0);
    this.dram.set(data, 0x3cc00);
    const page = this.respBuf[8]!;
    if (r.number >= 36 && r.number <= 59 && page === 9) {
      // Page 9: Mode B entered at power-on (drive_flags 0x40 without 0x10) arms the upload.
      const flags = this.ram[r.ram.driveFlags]!;
      if ((flags & DF_MODE_B) !== 0 && (flags & DF_MODE_B_COMMAND) === 0) {
        this.setFlag(r.ram.powerFlags, PF_UPLOAD_ALLOWED, true);
        return;
      }
      return this.fail(0x0b);
    }
    switch (page & 0x3f) {
      case 0x01:
      case 0x20:
      case 0x3c:
      case 0x3e:
        return; // generic pages the sim doesn't model (accepted)
      case 0x3b:
        return this.keyWrite(data);
      case 0x3a:
        return this.fail(0x0b);
      case 0x39:
        if (r.number >= 78) return;
        break;
      default:
        break;
    }
    if (!this.modeB) return this.fail(0x0b);
    if (data.length === 8) {
      // mode_select_commit with no pages: the page code byte (stale or not) with none of 0xBF set arms the execute mode.
      if ((page & 0xbf) === 0) this.setFlag(r.ram.hostFlags, HF_UPLOAD_VALID, true);
      return;
    }
    return; // other lists in Mode B: pages the sim doesn't model (accepted)
  }

  /** `key_write_handler`, the 0x3B (authentication) case: needs a stored key, derives the session key. */
  private keyWrite(data: Uint8Array): void | HitachiCheck {
    if (data.length === 8) return;
    if (data.length !== 8 + 0x32 || data[9] !== 0x30) return this.fail(0x0b);
    if ((data[8]! & 0x80) !== 0) return this.fail(0x0b); // 0xBB (unlock, key write): not modelled
    const first = data.subarray(10, 26);
    const second = data.subarray(26, 42);
    if (allEqual(first, 0) || allEqual(second, 0)) return this.fail(0x10);
    if (allEqual(first, 0xff)) return;
    this.authenticated = false;
    if (!this.keyPresent) return;
    const key = this.key;
    this.sessionIv = data.slice(42, 58);
    AesDecryptCbcBlock(key, this.sessionIv, first, this.sessionKey);
    AesDecryptCbcBlock(key, first, second, this.sessionExtra);
    if (allEqual(this.sessionKey, 0) || allEqual(this.sessionExtra, 0)) return this.fail(0x10);
    this.authenticated = true;
  }

  private modeSense(cdb: Uint8Array): HitachiResult {
    if (((cdb[2] ?? 0) & 0x3f) !== 0x3b) return this.fail(0x0a);
    const response = new Uint8Array(0x3c);
    response[1] = 0x38;
    response[8] = 0x3b;
    response[9] = 0x30;
    if (this.authenticated && this.keyPresent) {
      // aes_key_page_reply: 16 zero bytes and the extra block, CBC-encrypted under the session key; the IV after them.
      const a = new Uint8Array(16);
      const b = new Uint8Array(16);
      AesEncryptCbcBlock(this.sessionKey, this.sessionIv, new Uint8Array(16), a);
      AesEncryptCbcBlock(this.sessionKey, a, this.sessionExtra, b);
      response.set(a, 10);
      response.set(b, 26);
      response.set(this.sessionIv, 42);
    }
    this.respBuf.set(response, 0);
    const length = Math.min(be16(cdb, 7), 0x3a);
    return { kind: 'in', data: response.slice(0, length) };
  }

  // ---- E7 ----

  private vendor(cdb: Uint8Array): HitachiResult {
    const r = this.revision;
    if (cdb[1] === 0x0e && cdb[2] === 0x48 && cdb[3] === 0x4c) {
      this.hostReset(); // vendor_e7_hl_reset
      return { kind: 'none' };
    }
    if (
      r.number <= 59 &&
      cdb[2] === 0x52 &&
      cdb[3] === 0x50 &&
      cdb[4] === 0x43 &&
      be32(cdb, 8) === 0x4a443420
    ) {
      this.setFlag(r.ram.hostFlags, HF_RPC, true); // 'RPC' ... 'JD4 '
      return { kind: 'none' };
    }
    if (cdb[2] !== 0x49 || cdb[3] !== 0x54) return this.fail(0x11);
    const old = r.number <= 59;
    switch (cdb[4]) {
      case 0x01:
        return old ? this.readMemory(be32(cdb, 6), be16(cdb, 10)) : this.fail(0x11);
      case 0x02:
        return old ? this.writeMemory(be32(cdb, 6), be16(cdb, 10)) : this.fail(0x11);
      case 0x30:
        return this.service(cdb);
      case 0x3b:
        return cdb[5] === 6 ? this.upload(cdb) : cdb[5] === 7 ? this.executeUpload(cdb) : this.fail(0x11);
      case 0x3c:
        return this.fail(0x11);
      case 0xaa: {
        if (!old) return this.fail(0x11);
        if (cdb[5] !== 1) return { kind: 'none' };
        return { kind: 'in', data: this.inquiryTemplate().slice(0, Math.min(be16(cdb, 10), 0x60)) };
      }
      case 0xcc: {
        if (!old) return this.fail(0x11);
        const at = be32(cdb, 8);
        const offset = at >= 0x80000000 ? at - 0x80000000 : at;
        if (offset < DRAM_SIZE) this.dram[offset] = cdb[5] ?? 0;
        return { kind: 'none' };
      }
      case 0xff:
        return { kind: 'none' };
      default:
        return this.fail(0x11); // not modelled
    }
  }

  /** E7 'IT' 30 90 90 xx: only D0 01 (Mode B) matters; the rest succeeds without effect. */
  private service(cdb: Uint8Array): HitachiResult {
    if (be16(cdb, 5) !== 0x9090) return this.fail(0x11);
    if (cdb[7] === 0xd0 && cdb[8] === 1) {
      const flags = this.revision.ram.driveFlags;
      this.ram[flags] = this.ram[flags]! | DF_MODE_B | DF_MODE_B_COMMAND;
    }
    return { kind: 'none' };
  }

  /** The memory a read sees (`copy_to_dram` from the CPU address space); `stealth` for the flash through the hook. */
  private memoryByte(address: number, stealth: boolean): number {
    if (address >>> 28 === 9) {
      const offset = address & 0x3ffff;
      return stealth && this.stealthHook ? this.stealthByte(offset) : this.flash[offset]!;
    }
    if (address >>> 31 === 1) return this.dram[address & 0x7ffffff] ?? 0;
    if (address < RAM_SIZE) return this.ram[address]!;
    return 0;
  }

  /** The byte `ltp_stealth_copy` presents for flash offset `offset`: stock's where LT-Plus 2.0 hides itself. */
  private stealthByte(offset: number): number {
    const r = this.revision;
    if (offset >= 0x1a0 && offset < 0x1000) return 0xff;
    if (offset >= 0x3000 && offset < 0x4000) return 0xff;
    if (offset >= 0x5000 && offset < 0x6000) return 0x74;
    if (offset >= 0x3e800) return 0x74;
    const block = offset & ~0xf;
    const k = hitachiShadowBlocks(r).indexOf(block);
    if (k >= 0) return this.flash[HITACHI_SHADOW_BASE + k * 16 + (offset & 15)]!;
    return this.flash[offset]!;
  }

  /** E7 'IT' 01 (`vendor_read_mem_start`): refused silently for flash (0x90) and the protected DRAM windows. */
  private readMemory(address: number, length: number): HitachiResult {
    const end = (address + length) >>> 0;
    if (address >>> 24 === 0x90 || end >>> 24 === 0x90) return { kind: 'none' };
    const windows: readonly (readonly [number, number])[] = [
      [0x8002ec00, 0x80037300],
      [0x8003a000, 0x8003a300],
    ];
    if (windows.some(([from, to]) => address < to && end > from)) return { kind: 'none' };
    if (length === 0) return { kind: 'none' };
    if (this.stealthBroken && address >>> 28 === 9) return { kind: 'hang' };
    const data = new Uint8Array(length);
    for (let i = 0; i < length; i++) data[i] = this.memoryByte((address + i) >>> 0, true);
    return { kind: 'in', data };
  }

  /** E7 'IT' 02 (`vendor_write_mem_start`): no check; RAM and DRAM take the bytes, the flash doesn't. */
  private writeMemory(address: number, length: number): HitachiResult {
    if (length === 0) return { kind: 'none' };
    return {
      kind: 'out',
      length,
      done: (data) => {
        for (let i = 0; i < data.length; i++) {
          const a = (address + i) >>> 0;
          if (a >>> 31 === 1) this.dram[a & 0x7ffffff] = data[i]!;
          else if (a < RAM_SIZE) this.ram[a] = data[i]!;
        }
      },
    };
  }

  // ---- the upload ----

  /** E7 'IT' 3B 06 (`vendor_upload_start`, `vendor_upload_wait`). */
  private upload(cdb: Uint8Array): HitachiResult {
    const r = this.revision;
    if ((r.number === 47 || r.number === 59 || r.number === 79) && !this.uploadAllowed)
      return { kind: 'none' };
    const length = be32(cdb, 8);
    if (length === 0) return { kind: 'none' };
    if (length < 2 || length > DRAM_SIZE) return this.fail(0x0a);
    this.setFlag(r.ram.hostFlags, HF_UPLOAD_VALID, true);
    return {
      kind: 'out',
      length,
      done: (data) => {
        this.dram.set(data, 0);
        let sum = 0;
        for (let i = 0; i < length - 2; i++) sum = (sum + data[i]!) & 0xffff;
        sum = (sum + ((data[length - 2] ?? 0) | ((data[length - 1] ?? 0) << 8))) & 0xffff;
        if (sum !== 0) {
          this.setFlag(r.ram.hostFlags, HF_UPLOAD_VALID, false);
          return this.fail(7);
        }
        return undefined;
      },
    };
  }

  /** E7 'IT' 3B 07 (`vendor_upload_exec`). */
  private executeUpload(cdb: Uint8Array): HitachiResult {
    this.dram.set(cdb.subarray(0, 12), 0x10010);
    const argument = be32(cdb, 8);
    if (argument === 0) return { kind: 'none' };
    if (!this.uploadValid || argument > 0x60000) return this.fail(0x0a);
    return this.execute(true);
  }

  /** `vendor_jump_to_dram`: run what is in DRAM 0 (see the top). `dataPhase`: the E7 3B 07 form (a read answers with data). */
  private execute(dataPhase: boolean): HitachiResult {
    const r = this.revision;
    this.ram[r.ram.cmdPhase] = 2;
    const routine = this.recognise();
    let data: Uint8Array | null = null;
    let busyMs = 0;
    let phase = r.ram.cmdPhase; // the address the code ends the command through
    switch (routine.kind) {
      case 'read':
        phase = routine.phase;
        data = new Uint8Array(routine.size);
        for (let i = 0; i < routine.size; i++) data[i] = this.memoryByte((routine.address + i) >>> 0, false);
        break;
      case 'flash':
        phase = routine.phase;
        busyMs = this.program(routine.address, routine.length);
        break;
      case 'tiny':
        for (const effect of routine.effects) {
          if (effect.address >= RAM_SIZE) continue;
          if (effect.op === 'bset') this.ram[effect.address] = this.ram[effect.address]! | effect.value;
          else if (effect.op === 'bclr') this.ram[effect.address] = this.ram[effect.address]! & ~effect.value;
          else this.ram[effect.address] = effect.value;
        }
        break;
      default:
        this.ram[r.ram.cmdPhase] = 4; // sim's choice: unknown code ends the command without effect
        break;
    }
    if (routine.kind === 'read' || routine.kind === 'flash') this.ram[phase] = 4; // the routine's own store
    const ended = this.ram[r.ram.cmdPhase] === 4;
    this.ram[r.ram.cmdPhase] = 0;
    if (!ended) {
      this.hangs = true;
      return { kind: 'hang' };
    }
    if (data && dataPhase) return { kind: 'in', data };
    return { kind: 'none', busyMs };
  }

  private recognise(): Routine {
    const d = this.dram;
    // The read routines: equal to a table but for the size (2), the address (11), two bytes at 18 and the checksum.
    for (const [, table] of READ_ROUTINES) {
      if (
        equalExcept(d, table, 0, [
          [2, 6],
          [11, 15],
          [18, 20],
          [0x17e, 0x180],
        ])
      )
        return { kind: 'read', size: le32(d, 2), address: le32(d, 11), phase: d[300]! | (d[301]! << 8) };
    }
    // The flash routine: header (address at 8, 30; length at 48; the cmd_phase byte at 64), two code blocks, then the sector.
    if (
      equalExcept(d, hitachiFlashHeader_v, 0, [
        [8, 12],
        [30, 34],
        [48, 52],
        [64, 65],
      ]) &&
      equalExcept(d, hitachiFlashCode1_y, 74, []) &&
      equalExcept(d, hitachiFlashCode2_ei, 0x4ba, [])
    )
      return { kind: 'flash', address: le32(d, 8), length: le32(d, 48), phase: 0x600 | d[64]! };
    // Tiny code: bset/bclr imm8,(abs16); mov imm8,d0; movbu d0,(abs16); rets.
    const effects: { op: 'bset' | 'bclr' | 'store'; address: number; value: number }[] = [];
    let d0 = 0;
    for (let i = 0; i < 64;) {
      if (d[i] === 0xfe && (d[i + 1] === 0x80 || d[i + 1] === 0x81)) {
        effects.push({
          op: d[i + 1] === 0x80 ? 'bset' : 'bclr',
          address: d[i + 2]! | (d[i + 3]! << 8),
          value: d[i + 4]!,
        });
        i += 5;
      } else if (d[i] === 0x80) {
        d0 = d[i + 1]!;
        i += 2;
      } else if (d[i] === 0x02) {
        effects.push({ op: 'store', address: d[i + 1]! | (d[i + 2]! << 8), value: d0 });
        i += 3;
      } else if (d[i] === 0xf0 && d[i + 1] === 0xfc) return { kind: 'tiny', effects };
      else break;
    }
    return { kind: 'unknown' };
  }

  /** The flash routine's work: decrypt the sector received with it, erase and program. Returns the busy time, ms. */
  private program(address: number, length: number): number {
    if (address >>> 28 !== 9 || length === 0 || length > 0x10000) return 0;
    const sector = this.dram.slice(0x886, 0x886 + length);
    const plain = new Uint8Array(length);
    DecryptHitachiFirmware(sector, plain, length);
    const start = address & 0x3ffff;
    const first = start & ~0xfff;
    const last = (start + length - 1) & ~0xfff;
    this.flash.fill(0x74, first, Math.min(last + 0x1000, this.flash.length));
    this.flash.set(plain.subarray(0, Math.min(length, this.flash.length - start)), start);
    this.flashChanged();
    return (((last - first) >> 12) + 1) * (this.options.flashSectorMs ?? 50);
  }
}

/**
 * The 79 Unlock CD's code, as the sim's synthetic stand-in: it sets power_flags bit 0x10 (0x5BD on 0078 and 0079) and
 * ends the command (cmd_phase 0x6F1), the 12-byte shape of the 47/59 unlock. The real CD isn't available.
 */
export const UNLOCK_CD_CODE: Uint8Array = Uint8Array.of(
  0xfe,
  0x80,
  0xbd,
  0x05,
  0x10,
  0x80,
  0x04,
  0x02,
  0xf1,
  0x06,
  0xf0,
  0xfc,
);
