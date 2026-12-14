// A simulated ATA channel with one device (the master): the task-file registers and PIO data transfers of
// ata.cpp's view of a drive, with an ATAPI drive (PACKET commands) or an ATA hard disk behind them. The
// adapter (adapter.ts) maps its register packets onto readReg/writeReg/readData/writeData.
//
// The simulator models the hardware as documented by ATA/ATAPI, not JungleFlasher's code. Choices made where
// the real drive's behaviour is not known are marked "sim's choice".

import { timeGetTime } from '../../time';
import { SimHitachi, type HitachiTray } from './hitachi';
import { SimPhat, type PhatOptions } from './phat';
import { SimSlimSecure, defaultBlock } from './slimsecure';
import { type DriveProfile, INQUIRY_LENGTH } from './profiles';

/** The version an iXtreme phat reports to iXtreme's key request (18 characters; the sim's choice of text). */
export const SIM_IXTREME_VERSION = 'iXtreme sim v1.61 ';

export const BSY = 0x80;
export const DRDY = 0x40;
export const DF = 0x20;
export const DSC = 0x10;
export const DRQ = 0x08;
export const ERR = 0x01;

/** Register numbers on the adapter (ata.cpp's UsbReadReg8 and UsbWriteReg8 numbering). */
export const REG_DATA = 0;
export const REG_ERROR = 1; // read; features when written
export const REG_FEATURES = 1;
export const REG_COUNT = 2;
export const REG_LBA_LOW = 3;
export const REG_LBA_MID = 4;
export const REG_LBA_HIGH = 5;
export const REG_DEVICE = 6;
export const REG_STATUS = 7; // read; command when written
export const REG_COMMAND = 7;
export const REG_CONTROL = 8; // device control when written; alternate status when read

export interface SimDriveOptions {
  /** How long BSY (status 0xD0) is held after a command, in ms: one value for all, or per ATA opcode. */
  busyMs?: number | Readonly<Record<number, number>>;
  /** While set (for example 0x72), status reads return it and commands are ignored (vendor mode). */
  vendorStatus?: number | null;
  /** How long the drive stays busy after power comes on (a reset), in ms. Default 0. */
  powerUpMs?: number;
  /**
   * The Lite-On phat's vendor mode and flash (phat.ts), over the profile's own `phat` options. Only a drive that
   * has either (the profile `liteon-phat` and its variants) is a phat.
   */
  phat?: PhatOptions;
  /** How long the tray takes to open fully, ms. Default 0. */
  trayOpenMs?: number;
}

type CheckResult = { kind: 'check'; key: number; asc: number; ascq?: number };
type CdbResult =
  | { kind: 'none'; busyMs?: number }
  | { kind: 'in'; data: Uint8Array; busyMs?: number }
  | { kind: 'out'; length: number; done: (data: Uint8Array) => void | Uint8Array | CheckResult }
  | CheckResult
  | { kind: 'hang' };

type Phase = 'idle' | 'cdb' | 'in' | 'out';

const SENSE_ILLEGAL_REQUEST = 5;
const ASC_INVALID_COMMAND = 0x20;

function matches(cdb: Uint8Array, pattern: readonly number[]): boolean {
  return pattern.every((b, i) => cdb[i] === b);
}

// The vendor probes, as Form1.h sends them.
const CDB_HITACHI_KEY = [0xe7, 0x48, 0x49, 0x54, 0x01, 0x00, 0x91, 0x00, 0x4f, 0x00, 0x00, 0x10];
const CDB_HITACHI_MODE_B = [0xe7, 0x48, 0x49, 0x54, 0x30, 0x90, 0x90, 0xd0, 0x01, 0x00, 0x00, 0x00];
const CDB_SAMSUNG_KEY = [0xff, 0x08, 0x05, 0x00, 0x05, 0x01, 0x03, 0x00, 0x04, 0x07, 0x00, 0x00];
const CDB_BENQ_KEY = [0xfd, 0x0e, 0x42, 0x45, 0x4e, 0x51];
const CDB_A8 = [0xa8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const CDB_BENQ = [0xfd, 0x0f, 0x42, 0x45, 0x4e, 0x51, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00];

/** ATA string: space padded to `chars`, the two characters of each word swapped (first char in the high byte). */
function ataString(target: Uint8Array, firstWord: number, chars: number, text: string): void {
  const padded = text.padEnd(chars, ' ').slice(0, chars);
  for (let i = 0; i < chars; i += 2) {
    target[firstWord * 2 + i] = padded.charCodeAt(i + 1);
    target[firstWord * 2 + i + 1] = padded.charCodeAt(i);
  }
}

export class SimDrive {
  readonly profile: DriveProfile;
  busyMs: number | Readonly<Record<number, number>>;
  /**
   * Vendor mode, the simple kind: the status the drive shows instead of its own, whatever it is sent (a test sets
   * it). The Lite-On phat's real vendor mode is `phat`, below.
   */
  vendorStatus: number | null;
  /** The Lite-On phat's vendor protocol, SPI flash and key challenge, or null for any other drive. */
  readonly phat: SimPhat | null;
  /**
   * The Lite-On slims' (DG-16D4S, DG-16D5S) unlock, secure channel and key challenge (slimsecure.ts), or null for
   * any other drive. Its `unlocked` flag is for the slim's vendor mode (SimPhat's slim model).
   */
  readonly slimSecure: SimSlimSecure | null;
  /** The Hitachi-LG GDR-3120L's firmware (hitachi.ts), or null for any other drive. */
  readonly hitachi: SimHitachi | null;
  /** How long BSY is held after power comes on. */
  powerUpMs: number;
  /** Drive power (a kit switches it: kits.ts). Off: the drive reads as absent and ignores everything. */
  private poweredOn = true;
  /** The tray's position, for tests to read. It only moves while powered. `opening` is when an open command began. */
  private trayPosition: HitachiTray = 'closed';
  private trayOpeningSince = 0;
  /** How long the tray takes to open fully, ms (default 0: at once). Cutting the power sooner leaves it half open. */
  trayOpenMs: number;
  /** The firmware has hung (an uploaded routine never ended its command): busy until the power is cycled. */
  private hung = false;

  private error = 0;
  private features = 0;
  private count = 0;
  private lbaLow = 0;
  private lbaMid = 0;
  private lbaHigh = 0;
  private device = 0;
  private status = 0x50;
  private busyUntil = 0;
  /** DEVICE RESET leaves status 0x00 until the next command completes (the sim's simplification). */
  private resetPending = false;

  private phase: Phase = 'idle';
  private cdb = new Uint8Array(12);
  private cdbFill = 0;
  /** The byte count limit the host set for PACKET (lbaMid, lbaHigh). */
  private limit = 0;
  // Data-in: the whole transfer, how much has been presented, and the DRQ block now open.
  private inData: Uint8Array = new Uint8Array(0);
  private inPos = 0;
  private inLimit = 0;
  private inPacket = false;
  // Data-out: the length the command wants, what has been collected, and its completion.
  private outTotal: Uint8Array = new Uint8Array(0);
  private outPos = 0;
  private outDone: ((data: Uint8Array) => void | Uint8Array | CheckResult) | null = null;
  private block: Uint8Array = new Uint8Array(0);
  private blockPos = 0;
  private sense = new Uint8Array(18);

  constructor(profile: DriveProfile, options: SimDriveOptions = {}) {
    this.profile = profile;
    this.busyMs = options.busyMs ?? 0;
    this.vendorStatus = options.vendorStatus ?? null;
    this.powerUpMs = options.powerUpMs ?? profile.hitachi?.powerUpMs ?? 0;
    this.trayOpenMs = options.trayOpenMs ?? 0;
    this.hitachi = profile.hitachi
      ? new SimHitachi(profile.hitachi, {
          tray: () => this.trayState,
          openTray: () => this.openTray(),
          closeTray: () => this.closeTray(),
        })
      : null;
    this.phat = profile.phat || options.phat ? new SimPhat({ ...profile.phat, ...options.phat }) : null;
    this.slimSecure = profile.slimSecure ? new SimSlimSecure(profile.slimSecure) : null;
    // A slim's two sides are one drive: a correct unlock password opens its vendor mode, and the vendor side's key
    // block holds the key the secure channel answers with (which a Slim2 key write changes).
    if (this.slimSecure && this.phat?.isSlim) {
      const phat = this.phat;
      const secure = this.slimSecure;
      secure.onUnlock = () => phat.unlock();
      phat.slimKey = () => secure.key;
      // The online dump (ReadFlashSlimOnline): area 0, sectors 16 to 31 read as the flash's sector 0x3E000, and the
      // 'PLDS' bank dump (SimSlimSecure.dumpCommand) answers from the flash too.
      // Sectors 0 to 15 of area 0 are the key sector SimSlimSecure's constructor registered (slimareas.ts: what
      // SlimKey's ExtractSlimKey reads).
      const keySector = secure.areas.get(0);
      secure.areas.set(0, (b, c) => {
        const at = 0x3e000 + (b - 16) * 0x100 + c;
        if (b < 16) return keySector?.(b, c) ?? new Uint8Array(16);
        return b > 31 ? new Uint8Array(16) : phat.flash.data.slice(at, at + 16);
      });
      secure.flashSource = () => phat.flash.data;
      // Area 2, sector 0xB4 (a DG-16D5S) or 0xB5 (a DG-16D4S), offsets 0x60 to 0x7F: the drive's serial, INQUIRY bytes
      // 96 to 115, then 0xFF. Key C/R's "Grabbing RAM data" copies the 20 bytes to 0x1FF00, where the LTU and LTU2
      // parsers read the Target's INQUIRY serial back (sim's choice, from the parser); the rest of area 2 is filler.
      const ramSector = phat.model === 'slim2' ? 0xb4 : 0xb5;
      const inquiry = profile.inquiry;
      secure.areas.set(2, (b, c) => {
        if (b !== ramSector || c < 0x60 || c >= 0x80 || !inquiry) return defaultBlock(2, b, c);
        const block = new Uint8Array(16).fill(0xff);
        for (let i = 0; i < 16 && c - 0x60 + i < 20; i++) block[i] = inquiry[96 + c - 0x60 + i] ?? 0xff;
        return block;
      });
    }
    this.setSignature();
    this.error = 0x01;
    this.clearSense();
  }

  /** What the drive sends on its serial line (the key exploit's frame): listeners, such as a kit's PL2303. */
  private readonly serialListeners: ((bytes: Uint8Array) => void)[] = [];

  /** Listen to the drive's serial line (a kit wires its PL2303 here: kits.ts). */
  onSerial(listener: (bytes: Uint8Array) => void): void {
    this.serialListeners.push(listener);
  }

  private sendSerial(bytes: Uint8Array): void {
    for (const listener of this.serialListeners) listener(bytes.slice());
  }

  /**
   * What the adapter's packets A8 and FD do (SendX360UsbCommand 9 and 10): the 12-byte ATAPI packet is put to the
   * drive as the host's register-level code would (the PACKET command, then the CDB), and the answer is not waited
   * for. The drive answers it whichever way it arrives (sim's choice: the host code's port > 0 branch does the
   * same thing by registers).
   */
  packetFromAdapter(cdb: Uint8Array): void {
    this.writeReg(REG_COMMAND, 0xa0);
    this.writeData(cdb);
  }

  /** The channel has no drive, or the drive is unpowered (the sim's choice: it reads as the `no-drive` profile). */
  private get absent(): boolean {
    return this.profile.kind === 'none' || !this.poweredOn;
  }

  get powered(): boolean {
    return this.poweredOn;
  }

  /** The tray's position now: an opening tray is half open until `trayOpenMs` has passed. */
  get trayState(): HitachiTray {
    if (
      this.trayPosition === 'open' &&
      this.trayOpenMs > 0 &&
      timeGetTime() - this.trayOpeningSince < this.trayOpenMs
    )
      return 'half';
    return this.trayPosition;
  }

  /** The tray is fully open (not closed and not half open). */
  get trayOpen(): boolean {
    return this.trayState === 'open';
  }

  /** Stop the tray half way, as a power cut during its move does (a test or a kit's half tray). */
  halfOpenTray(): void {
    if (!this.poweredOn) return;
    this.trayPosition = 'half';
    this.phat?.trayMoved(true);
    this.hitachi?.trayMoved('half');
  }

  /**
   * Switch the drive's power. Off: registers read 0xFF, commands are ignored. On (from off): a reset as after a
   * power cycle: out of vendor mode, any command in progress dropped, the signature and sense reset, busy for
   * `powerUpMs`. Setting the state it already has does nothing. The tray keeps its position.
   */
  setPowered(on: boolean): void {
    if (on === this.poweredOn) return;
    if (!on) this.trayPosition = this.trayState; // a tray still opening stays where it was
    this.poweredOn = on;
    if (!on) return;
    this.vendorStatus = null;
    this.hung = false;
    this.hitachi?.powerCycle(this.trayState);
    this.phat?.powerCycle(this.trayPosition !== 'closed');
    this.slimSecure?.powerCycle();
    this.resetPending = false;
    this.phase = 'idle';
    this.cdbFill = 0;
    this.inData = new Uint8Array(0);
    this.inPos = 0;
    this.outTotal = new Uint8Array(0);
    this.outPos = 0;
    this.outDone = null;
    this.block = new Uint8Array(0);
    this.blockPos = 0;
    this.device = 0;
    this.status = 0x50;
    this.setSignature();
    this.error = 0x01;
    this.clearSense();
    this.busyUntil = this.powerUpMs > 0 ? timeGetTime() + this.powerUpMs : 0;
  }

  /** Powered and not busy: what the adapter waits for before it passes on a command it is holding. */
  get readyForCommand(): boolean {
    return this.poweredOn && !this.isBusy();
  }

  /** Power off and on again at once: what a kit's power cycle does. */
  powerCycle(): void {
    this.setPowered(false);
    this.setPowered(true);
  }

  /** Open the tray; nothing happens while the drive is unpowered. */
  openTray(): void {
    if (!this.poweredOn) return;
    const was = this.trayPosition !== 'closed';
    this.trayPosition = 'open';
    this.trayOpeningSince = timeGetTime();
    if (!was) {
      this.phat?.trayMoved(true);
      this.hitachi?.trayMoved('open');
    }
  }

  closeTray(): void {
    if (!this.poweredOn) return;
    const was = this.trayPosition !== 'closed';
    this.trayPosition = 'closed';
    if (was) {
      this.phat?.trayMoved(false);
      this.hitachi?.trayMoved('closed');
    }
  }

  private get atapi(): boolean {
    return this.profile.kind === 'atapi';
  }

  /** Device 1 (device register bit 4) is absent on this channel. */
  private get slaveSelected(): boolean {
    return (this.device & 0x10) !== 0;
  }

  private isBusy(): boolean {
    return this.hung || timeGetTime() < this.busyUntil;
  }

  private busyFor(command: number): void {
    const ms = typeof this.busyMs === 'number' ? this.busyMs : (this.busyMs[command] ?? 0);
    this.busyUntil = ms > 0 ? timeGetTime() + ms : 0;
  }

  private setSignature(): void {
    this.count = 1;
    this.lbaLow = 1;
    this.lbaMid = this.atapi ? 0x14 : 0;
    this.lbaHigh = this.atapi ? 0xeb : 0;
  }

  private clearSense(): void {
    this.sense = new Uint8Array(18);
    this.sense[0] = 0x70;
    this.sense[7] = 10;
  }

  // ---- registers ----

  /** An 8-bit register read. Register 0 returns the low byte of a 16-bit data read (use readData). */
  readReg(reg: number): number {
    if (this.absent) return 0xff;
    if (reg === REG_DATA) return this.readData(2)[0] ?? 0;
    if (this.slaveSelected && reg !== REG_DEVICE) return 0x00;
    switch (reg) {
      case REG_ERROR:
        return this.error;
      case REG_COUNT:
        return this.count;
      case REG_LBA_LOW:
        return this.lbaLow;
      case REG_LBA_MID:
        return this.lbaMid;
      case REG_LBA_HIGH:
        return this.lbaHigh;
      case REG_DEVICE:
        return this.device;
      case REG_STATUS:
      case REG_CONTROL: // the alternate status
        return this.readStatus();
      default:
        return 0;
    }
  }

  /** The status register now. `consume: false` doesn't use up a one-time status (the adapter's own looks). */
  private readStatus(consume = true): number {
    if (this.vendorStatus !== null) return this.vendorStatus;
    const phatStatus = this.phat?.status(consume) ?? null;
    if (phatStatus !== null) return phatStatus;
    if (this.resetPending) return 0x00;
    if (this.isBusy()) return BSY | DRDY | DSC;
    return this.status;
  }

  /** An 8-bit register write; register 7 is the command. The device control register (8) is not modelled. */
  writeReg(reg: number, value: number): void {
    if (this.absent) return;
    const v = value & 0xff;
    if (reg === REG_DEVICE) {
      this.device = v;
      return;
    }
    if (this.slaveSelected) return;
    switch (reg) {
      case REG_FEATURES:
        this.features = v;
        break;
      case REG_COUNT:
        this.count = v;
        break;
      case REG_LBA_LOW:
        this.lbaLow = v;
        break;
      case REG_LBA_MID:
        this.lbaMid = v;
        break;
      case REG_LBA_HIGH:
        this.lbaHigh = v;
        break;
      case REG_COMMAND:
        this.writeCommand(v);
        break;
      default: // device control (8): accepted, no effect
        break;
    }
  }

  /** The status without consuming a one-time value: what the adapter's packets compare with the host's `ready`. */
  peekStatus(): number {
    if (this.absent) return 0xff;
    return this.readStatus(false);
  }

  /** Bytes the host reads from the data register (a read past the end of a DRQ block returns 0x00). */
  readData(length: number): Uint8Array {
    if (this.absent) return new Uint8Array(length).fill(0xff);
    if (this.phat?.inVendor && !this.slaveSelected) return this.phat.readWords(length);
    const out = new Uint8Array(length);
    if (
      this.slaveSelected ||
      this.vendorStatus !== null ||
      this.isBusy() ||
      this.phase !== 'in' ||
      length === 0
    )
      return out;
    const avail = Math.max(0, this.block.length - this.blockPos);
    out.set(this.block.subarray(this.blockPos, this.blockPos + Math.min(length, avail)));
    this.blockPos += length;
    if (this.blockPos >= this.block.length) {
      this.inPos += this.block.length;
      this.presentInBlock();
    }
    return out;
  }

  /** Bytes the host writes to the data register (the CDB, or a data-out block). */
  writeData(bytes: Uint8Array): void {
    if (this.absent || this.slaveSelected || this.vendorStatus !== null || this.isBusy()) return;
    if (this.phase === 'cdb') {
      const n = Math.min(bytes.length, 12 - this.cdbFill);
      this.cdb.set(bytes.subarray(0, n), this.cdbFill);
      this.cdbFill += n;
      if (this.cdbFill >= 12) this.executeCdb();
    } else if (this.phase === 'out') {
      const n = Math.min(bytes.length, this.block.length - this.blockPos);
      this.block.set(bytes.subarray(0, n), this.blockPos);
      this.blockPos += n;
      if (this.blockPos >= this.block.length) {
        this.outTotal.set(this.block, this.outPos);
        this.outPos += this.block.length;
        this.presentOutBlock();
      }
    }
  }

  // ---- commands ----

  private writeCommand(cmd: number): void {
    if (this.phat && !this.isBusy()) {
      const regs = {
        features: this.features,
        count: this.count,
        lbaLow: this.lbaLow,
        lbaMid: this.lbaMid,
        lbaHigh: this.lbaHigh,
        device: this.device,
      };
      const handled = this.phat.command(cmd, regs);
      this.lbaLow = regs.lbaLow;
      if (handled) return;
    }
    if (this.vendorStatus !== null || this.isBusy()) return; // vendor mode ignores commands
    this.resetPending = false;
    this.error = 0;
    this.phase = 'idle';
    this.status = DRDY | DSC;
    switch (cmd) {
      case 0xef: // SET FEATURES
        this.complete(false);
        break;
      case 0xec: // IDENTIFY DEVICE
        if (this.atapi) {
          this.setSignature();
          this.abort();
        } else this.startIn(this.identifyDevice(), 512, false);
        break;
      case 0xa1: // IDENTIFY PACKET DEVICE
        if (this.atapi) this.startIn(this.identifyPacketDevice(), 512, false);
        else this.abort();
        break;
      case 0x08: // DEVICE RESET
        this.hitachi?.hostReset();
        this.setSignature();
        this.error = 0x01;
        this.resetPending = true;
        break;
      case 0xa0: // PACKET
        if (this.atapi) {
          // A limit of 0 means no limit (the sim's choice; the host sets none for non-data commands).
          this.limit = this.lbaMid | (this.lbaHigh << 8) || 0xfffe;
          this.cdbFill = 0;
          this.phase = 'cdb';
          this.status = DRDY | DSC | DRQ;
          this.count = 1; // interrupt reason: C/D = 1, I/O = 0 (the host writes the CDB)
        } else this.abort();
        break;
      default: // NOP (0x00) and everything else
        this.abort();
        break;
    }
    this.busyFor(cmd);
  }

  private abort(): void {
    this.status = DRDY | DSC | ERR;
    this.error = 0x04;
    this.phase = 'idle';
  }

  private complete(setCount = true): void {
    this.status = DRDY | DSC;
    if (setCount && this.atapi) this.count = 3; // C/D = 1, I/O = 1: completion
    this.phase = 'idle';
  }

  private checkCondition(key: number, asc: number, ascq = 0): void {
    this.clearSense();
    this.sense[2] = key;
    this.sense[12] = asc;
    this.sense[13] = ascq;
    this.status = DRDY | DSC | ERR;
    this.error = (key << 4) | 0x04;
    this.count = 3;
    this.phase = 'idle';
  }

  /** Data-in: `data` in DRQ blocks of at most `limit` bytes; a packet command also reports each block's size. */
  private startIn(data: Uint8Array, limit: number, packet: boolean): void {
    this.inData = data;
    this.inPos = 0;
    this.inPacket = packet;
    this.inLimit = packet ? this.limit : limit;
    this.phase = 'in';
    this.presentInBlock();
  }

  private presentInBlock(): void {
    const remaining = this.inData.length - this.inPos;
    if (remaining <= 0) {
      this.block = new Uint8Array(0);
      this.blockPos = 0;
      this.complete();
      return;
    }
    const len = Math.min(this.inLimit, remaining);
    this.block = this.inData.subarray(this.inPos, this.inPos + len);
    this.blockPos = 0;
    this.status = DRDY | DSC | DRQ;
    if (this.inPacket) this.setByteCount(len, 2); // I/O = 1, C/D = 0: data to the host
  }

  private setByteCount(len: number, reason: number): void {
    this.count = reason;
    this.lbaMid = len & 0xff;
    this.lbaHigh = len >> 8;
  }

  private startOut(length: number, done: (data: Uint8Array) => void | Uint8Array | CheckResult): void {
    this.outTotal = new Uint8Array(length);
    this.outPos = 0;
    this.outDone = done;
    this.phase = 'out';
    this.presentOutBlock();
  }

  private presentOutBlock(): void {
    const remaining = this.outTotal.length - this.outPos;
    if (remaining <= 0) {
      this.block = new Uint8Array(0);
      this.blockPos = 0;
      const done = this.outDone;
      this.outDone = null;
      // Data `done` returns is what the drive sends next, a data-in phase straight after the data-out (the slim's
      // flash dump: slimsecure.ts).
      const follow = done?.(this.outTotal);
      if (follow && !(follow instanceof Uint8Array)) this.checkCondition(follow.key, follow.asc, follow.ascq);
      else if (follow && follow.length > 0) this.startIn(follow, 0, true);
      else this.complete();
      return;
    }
    const len = Math.min(this.limit, remaining);
    this.block = new Uint8Array(len);
    this.blockPos = 0;
    this.status = DRDY | DSC | DRQ;
    this.setByteCount(len, 0); // I/O = 0, C/D = 0: data from the host
  }

  private executeCdb(): void {
    // The Hitachi's firmware rebuilds its sense data at the end of every command from that command's error
    // (`atapi_send_status` calls `sense_clear` first), so a command that succeeds leaves no sense; REQUEST SENSE
    // reports the command before it. The other drives keep a failure's sense until a REQUEST SENSE reads it (the
    // sim's choice: their firmware isn't known).
    if (this.hitachi && this.cdb[0] !== 0x03) this.clearSense();
    const result = this.runCdb(this.cdb);
    this.block = new Uint8Array(0);
    this.blockPos = 0;
    switch (result.kind) {
      case 'none':
        this.complete();
        break;
      case 'in':
        if (result.data.length === 0) this.complete();
        else this.startIn(result.data, 0, true);
        break;
      case 'out':
        this.startOut(result.length, result.done);
        break;
      case 'check':
        this.checkCondition(result.key, result.asc, result.ascq);
        break;
      case 'hang':
        this.complete();
        this.hung = true;
        break;
    }
    this.busyFor(0xa0);
    if ((result.kind === 'none' || result.kind === 'in') && result.busyMs)
      this.busyUntil = timeGetTime() + result.busyMs;
  }

  private runCdb(cdb: Uint8Array): CdbResult {
    const p = this.profile;
    // The Hitachi's own firmware answers every command but REQUEST SENSE (hitachi.ts).
    if (this.hitachi) {
      const answer = this.hitachi.run(cdb);
      if (answer) return answer;
    }
    // The slims' own commands first: their MODE SELECT pages and the unlock, ahead of the phat's key challenge.
    if (this.slimSecure) {
      const handled = this.slimSecure.run(cdb, p.inquiry ?? new Uint8Array(INQUIRY_LENGTH), (data) =>
        this.phat?.modeSelect(data),
      );
      if (handled) return handled;
    }
    switch (cdb[0]) {
      case 0x00: // TEST UNIT READY
        return { kind: 'none' };
      case 0x03: {
        // REQUEST SENSE: returns the sense data (and clears it)
        const data = this.sense.slice(0, Math.min(cdb[4] ?? 0, this.sense.length));
        this.clearSense();
        return { kind: 'in', data };
      }
      case 0x12: // INQUIRY: whatever bytes 6 to 11 hold, but for iXtreme's key request
        // INQUIRY with 'IX' 01 in bytes 9 to 11 (CreateDummyFromIxtreme): a phat whose firmware takes the vendor
        // intro (iXtreme) answers the drive key, then 18 characters of its version. The version text and the
        // length (the INQUIRY's allocation length, zero-filled past the 34 bytes) are the sim's choice; a stock
        // phat answers the plain INQUIRY, which the host takes as "no iXtreme".
        if (this.phat?.firmwareAcceptsIntro && cdb[9] === 0x49 && cdb[10] === 0x58 && cdb[11] === 0x01) {
          const answer = new Uint8Array(INQUIRY_LENGTH);
          answer.set(this.phat.key ?? new Uint8Array(16));
          answer.set(
            Uint8Array.from(SIM_IXTREME_VERSION, (c) => c.charCodeAt(0)),
            16,
          );
          return { kind: 'in', data: answer.slice(0, Math.min(cdb[4] ?? 0, INQUIRY_LENGTH)) };
        }
        return {
          kind: 'in',
          data: (p.inquiry ?? new Uint8Array(INQUIRY_LENGTH)).slice(0, Math.min(cdb[4] ?? 0, INQUIRY_LENGTH)),
        };
      case 0xa8: {
        // The key exploit's A8 packet (DVDKey32, LO83info): the drive counts it (SimPhat's exploit); any other
        // drive answers it as it does an unknown command.
        const phat = this.phat;
        if (!phat?.exploitable || !matches(cdb, CDB_A8)) break;
        phat.a8Packet();
        return { kind: 'none' };
      }
      case 0xfd: {
        const phat = this.phat;
        if (phat?.exploitable && matches(cdb, CDB_BENQ_KEY)) {
          // FD 0E 'BENQ': the key frame goes out on the serial line, and the 112 bytes come back as data when the
          // exploit's state allows (SimPhat.benq); otherwise the packet fails.
          const reply = phat.benq(p.inquiry ?? new Uint8Array(INQUIRY_LENGTH));
          if (reply.frame) this.sendSerial(reply.frame);
          return reply.data
            ? { kind: 'in', data: reply.data }
            : { kind: 'check', key: SENSE_ILLEGAL_REQUEST, asc: ASC_INVALID_COMMAND };
        }
        // The Lite-On secret read (ReadAndSaveSerialBlock): FD 04 'BENQ', length at [8], offset at [10]
        if (!phat || phat.isSlim || !matches(cdb, [0xfd, 0x04, 0x42, 0x45, 0x4e, 0x51])) break;
        const offset = cdb[10] ?? 0;
        return { kind: 'in', data: phat.secretBlock().slice(offset, offset + (cdb[8] ?? 0)) };
      }
      case 0x55: {
        // MODE SELECT (10): the phat's key challenge, page 0x3B (VerifyPhatDriveKey)
        const phat = this.phat;
        if (!phat) break;
        return {
          kind: 'out',
          length: (cdb[7] ?? 0) * 256 + (cdb[8] ?? 0),
          done: (data) => phat.modeSelect(data),
        };
      }
      case 0x5a: {
        // MODE SENSE (10): the answer to it
        const phat = this.phat;
        // Page 0x25 (ReadKeyFromModePage25): the sim's choice, 26 bytes with the drive key (the flash's, all 0xFF
        // when it has none) at 10, as the host reads it; nothing is measured.
        if (phat && !phat.isSlim && ((cdb[2] ?? 0) & 0x3f) === 0x25) {
          const page = new Uint8Array(26);
          page.set(phat.key ?? new Uint8Array(16).fill(0xff), 10);
          return { kind: 'in', data: page.slice(0, Math.min((cdb[7] ?? 0) * 256 + (cdb[8] ?? 0), 26)) };
        }
        if (!phat || ((cdb[2] ?? 0) & 0x3f) !== 0x3b) break;
        return { kind: 'in', data: phat.modeSense((cdb[7] ?? 0) * 256 + (cdb[8] ?? 0)) };
      }
      default:
        break;
    }
    if (p.hitachiKey && matches(cdb, CDB_HITACHI_KEY)) return { kind: 'in', data: p.hitachiKey.slice() };
    if (p.modeB && matches(cdb, CDB_HITACHI_MODE_B)) return { kind: 'none' };
    // A Samsung with a running firmware reads its key from its flash (SimPhat.samsungKeyRead).
    if (this.phat?.model === 'samsung' && this.phat.runs && matches(cdb, CDB_SAMSUNG_KEY))
      return { kind: 'in', data: this.phat.samsungKeyRead() };
    if (p.samsungKey && matches(cdb, CDB_SAMSUNG_KEY)) return { kind: 'in', data: p.samsungKey.slice() };
    // A BenQ takes the 16 bytes as a block of its unlock (SimPhat.unlockBlock); a drive without its vendor mode
    // only accepts them.
    if (p.benq && matches(cdb, CDB_BENQ))
      return { kind: 'out', length: 16, done: (data) => this.phat?.unlockBlock(data) };
    return { kind: 'check', key: SENSE_ILLEGAL_REQUEST, asc: ASC_INVALID_COMMAND };
  }

  private identifyDevice(): Uint8Array {
    const hdd = this.profile.hdd ?? { model: '', serial: '', firmware: '' };
    const data = new Uint8Array(512);
    const view = new DataView(data.buffer);
    view.setUint16(0, 0x0040, true); // fixed disk
    ataString(data, 10, 20, hdd.serial);
    ataString(data, 23, 8, hdd.firmware);
    ataString(data, 27, 40, hdd.model);
    view.setUint16(49 * 2, 0x0200, true); // LBA supported
    view.setUint32(60 * 2, 1953525168, true); // sectors: about 1 TB
    view.setUint16(83 * 2, 0x4400, true); // 48-bit LBA
    return data;
  }

  private identifyPacketDevice(): Uint8Array {
    if (this.hitachi) return this.hitachi.identifyPacket();
    const identity = this.profile.identity ?? ' '.repeat(28);
    const data = new Uint8Array(512);
    const view = new DataView(data.buffer);
    view.setUint16(0, 0x85c0, true); // ATAPI, CD/DVD, removable, 12-byte packets
    // A slim's serial is its barcode, INQUIRY bytes 96 to 115 (as the user's DG-16D4S answers, 2026-12-13); other
    // drives have a synthetic one.
    const barcode = this.slimSecure ? this.profile.inquiry?.subarray(96, 116) : undefined;
    const serial =
      barcode && barcode.length === 20 && barcode.every((b) => b >= 0x20 && b < 0x7f)
        ? String.fromCharCode(...barcode)
        : 'SIM-ATAPI-000001';
    ataString(data, 10, 20, serial);
    ataString(data, 23, 8, identity.slice(24, 28));
    ataString(data, 27, 40, `${identity.slice(0, 8).trim()} ${identity.slice(8, 24).trim()}`);
    return data;
  }
}
