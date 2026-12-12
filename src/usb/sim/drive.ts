// A simulated ATA channel with one device (the master): the task-file registers and PIO data transfers of
// ata.cpp's view of a drive, with an ATAPI drive (PACKET commands) or an ATA hard disk behind them. The
// adapter (adapter.ts) maps its register packets onto readReg/writeReg/readData/writeData.
//
// The simulator models the hardware as documented by ATA/ATAPI, not JungleFlasher's code. Choices made where
// the real drive's behaviour is not known are marked "sim's choice".

import { timeGetTime } from '../../time';
import { type DriveProfile, INQUIRY_LENGTH } from './profiles';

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
}

type CdbResult =
  | { kind: 'none' }
  | { kind: 'in'; data: Uint8Array }
  | { kind: 'out'; length: number; done: (data: Uint8Array) => void }
  | { kind: 'check'; key: number; asc: number; ascq?: number };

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
  /** Vendor mode: the status the drive shows instead of its own (phase 4 adds the vendor protocol). */
  vendorStatus: number | null;
  /** How long BSY is held after power comes on. */
  powerUpMs: number;
  /** Drive power (a kit switches it: kits.ts). Off: the drive reads as absent and ignores everything. */
  private poweredOn = true;
  /** The tray state, for tests to read (no ATAPI answer reports it). It only moves while powered. */
  private trayIsOpen = false;

  private error = 0;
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
  private outDone: ((data: Uint8Array) => void) | null = null;
  private block: Uint8Array = new Uint8Array(0);
  private blockPos = 0;
  private sense = new Uint8Array(18);

  constructor(profile: DriveProfile, options: SimDriveOptions = {}) {
    this.profile = profile;
    this.busyMs = options.busyMs ?? 0;
    this.vendorStatus = options.vendorStatus ?? null;
    this.powerUpMs = options.powerUpMs ?? 0;
    this.setSignature();
    this.error = 0x01;
    this.clearSense();
  }

  /** The channel has no drive, or the drive is unpowered (the sim's choice: it reads as the `no-drive` profile). */
  private get absent(): boolean {
    return this.profile.kind === 'none' || !this.poweredOn;
  }

  get powered(): boolean {
    return this.poweredOn;
  }

  get trayOpen(): boolean {
    return this.trayIsOpen;
  }

  /**
   * Switch the drive's power. Off: registers read 0xFF, commands are ignored. On (from off): a reset as after a
   * power cycle: out of vendor mode, any command in progress dropped, the signature and sense reset, busy for
   * `powerUpMs`. Setting the state it already has does nothing. The tray keeps its position.
   */
  setPowered(on: boolean): void {
    if (on === this.poweredOn) return;
    this.poweredOn = on;
    if (!on) return;
    this.vendorStatus = null;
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

  /** Open the tray; nothing happens while the drive is unpowered. */
  openTray(): void {
    if (this.poweredOn) this.trayIsOpen = true;
  }

  closeTray(): void {
    if (this.poweredOn) this.trayIsOpen = false;
  }

  private get atapi(): boolean {
    return this.profile.kind === 'atapi';
  }

  /** Device 1 (device register bit 4) is absent on this channel. */
  private get slaveSelected(): boolean {
    return (this.device & 0x10) !== 0;
  }

  private isBusy(): boolean {
    return timeGetTime() < this.busyUntil;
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

  private readStatus(): number {
    if (this.vendorStatus !== null) return this.vendorStatus;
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
      default: // features (1) and device control (8): accepted, no effect
        break;
    }
  }

  /** Bytes the host reads from the data register (a read past the end of a DRQ block returns 0x00). */
  readData(length: number): Uint8Array {
    if (this.absent) return new Uint8Array(length).fill(0xff);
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

  private startOut(length: number, done: (data: Uint8Array) => void): void {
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
      done?.(this.outTotal);
      this.complete();
      return;
    }
    const len = Math.min(this.limit, remaining);
    this.block = new Uint8Array(len);
    this.blockPos = 0;
    this.status = DRDY | DSC | DRQ;
    this.setByteCount(len, 0); // I/O = 0, C/D = 0: data from the host
  }

  private executeCdb(): void {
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
    }
    this.busyFor(0xa0);
  }

  private runCdb(cdb: Uint8Array): CdbResult {
    const p = this.profile;
    switch (cdb[0]) {
      case 0x00: // TEST UNIT READY
        return { kind: 'none' };
      case 0x03: {
        // REQUEST SENSE: returns the sense data (and clears it)
        const data = this.sense.slice(0, Math.min(cdb[4] ?? 0, this.sense.length));
        this.clearSense();
        return { kind: 'in', data };
      }
      case 0x12: // INQUIRY: whatever bytes 6 to 11 hold
        return {
          kind: 'in',
          data: (p.inquiry ?? new Uint8Array(INQUIRY_LENGTH)).slice(0, Math.min(cdb[4] ?? 0, INQUIRY_LENGTH)),
        };
      default:
        break;
    }
    if (p.hitachiKey && matches(cdb, CDB_HITACHI_KEY)) return { kind: 'in', data: p.hitachiKey.slice() };
    if (p.modeB && matches(cdb, CDB_HITACHI_MODE_B)) return { kind: 'none' };
    if (p.samsungKey && matches(cdb, CDB_SAMSUNG_KEY)) return { kind: 'in', data: p.samsungKey.slice() };
    if (p.benq && matches(cdb, CDB_BENQ)) return { kind: 'out', length: 16, done: () => undefined };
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
    const identity = this.profile.identity ?? ' '.repeat(28);
    const data = new Uint8Array(512);
    const view = new DataView(data.buffer);
    view.setUint16(0, 0x85c0, true); // ATAPI, CD/DVD, removable, 12-byte packets
    ataString(data, 10, 20, 'SIM-ATAPI-000001'); // synthetic serial
    ataString(data, 23, 8, identity.slice(24, 28));
    ataString(data, 27, 40, `${identity.slice(0, 8).trim()} ${identity.slice(8, 24).trim()}`);
    return data;
  }
}
