// A simulated serial (SPI) flash chip, the 256 KB part behind a Lite-On phat's vendor mode: the instructions
// JungleFlasher sends (RDID 90, READ 03, page program 02, WREN 06, WRDI 04, RDSR 05, WRSR 01, EWSR 50, chip
// erase C7 / 60 / 62, and the slims' 4 KB sector erase 20), the status register's WIP, WEL and protect bits, and the time an erase or program takes.
//
// The model is the usual 25-series SPI flash (SST25VF020's, whose status 0x8C the original locks with), not a
// measured chip. Choices where the real part isn't known are marked "sim's choice".

import { timeGetTime } from '../../time';

export const SPI_WIP = 0x01;
export const SPI_WEL = 0x02;
export const SPI_BP0 = 0x04;
export const SPI_BP1 = 0x08;
export const SPI_BPL = 0x80;

export interface SpiFlashOptions {
  /** The manufacturer byte RDID returns first (IdentifyFlashChip's table: 0xBF SST, 0xEF Winbond, ...). Default 0xBF. */
  manufacturerId?: number;
  /** The device byte. Default 0x43 (SST25LF020/25VF020: "SST(25LF020/25VF020)", 262144 bytes). */
  deviceId?: number;
  /** The size in bytes. Default 0x40000. */
  size?: number;
  /** How long WIP stays set after a chip erase, in ms. Default 0 (done when the next command arrives). */
  eraseMs?: number;
  /** After a page program. Default 0. */
  programMs?: number;
  /** After a write of the status register. Default 0. */
  statusWriteMs?: number;
  /** A chip erase never finishes: WIP stays set (the erase has no effect). */
  eraseNeverFinishes?: boolean;
  /** Page programs of these absolute pages (bank * 256 + page) never finish: WIP stays set, the page is unchanged. */
  stuckPages?: readonly number[];
  /** The status register's stored bits at the start (BPL and the block protect bits), e.g. 0x8C for an SST part
   * locked as stock slims are. Default 0. */
  status?: number;
}

/** The chip-erase instruction(s) a maker's parts answer (sim's choice, from the makers' data sheets). */
function eraseOpcodes(manufacturerId: number): readonly number[] {
  if (manufacturerId === 0xbf) return [0x60, 0xc7]; // SST
  if (manufacturerId === 0x1f) return [0x62]; // Atmel
  return [0xc7];
}

export class SimSpiFlash {
  readonly data: Uint8Array;
  readonly manufacturerId: number;
  readonly deviceId: number;
  eraseMs: number;
  programMs: number;
  statusWriteMs: number;
  eraseNeverFinishes: boolean;
  stuckPages: Set<number>;

  /** The writable status bits as stored: BPL (0x80) and the block protect bits. */
  private storedStatus = 0;
  private wel = false;
  /** EWSR was sent: the next WRSR is accepted without WREN. */
  private ewsr = false;
  private busyUntil = 0;
  /** WIP stays set for good (until the chip is powered again). */
  private stuck = false;
  /** Every instruction received, with its out bytes, for tests. */
  readonly instructions: number[] = [];

  constructor(options: SpiFlashOptions = {}, initial?: Uint8Array) {
    const size = options.size ?? 0x40000;
    this.data = new Uint8Array(size).fill(0xff);
    if (initial) this.data.set(initial.subarray(0, size));
    this.manufacturerId = options.manufacturerId ?? 0xbf;
    this.deviceId = options.deviceId ?? 0x43;
    this.eraseMs = options.eraseMs ?? 0;
    this.programMs = options.programMs ?? 0;
    this.statusWriteMs = options.statusWriteMs ?? 0;
    this.eraseNeverFinishes = options.eraseNeverFinishes ?? false;
    this.stuckPages = new Set(options.stuckPages ?? []);
    this.storedStatus = (options.status ?? 0) & 0x9c;
  }

  /** The chip's power comes on again: WEL clear, nothing in progress (a stuck operation is forgotten); the status
   * register's protect bits are non-volatile on the real parts and stay (sim's choice). */
  powerUp(): void {
    this.wel = false;
    this.ewsr = false;
    this.busyUntil = 0;
    this.stuck = false;
  }

  get busy(): boolean {
    return this.stuck || timeGetTime() < this.busyUntil;
  }

  /** The status register as RDSR reads it. */
  get status(): number {
    return this.storedStatus | (this.wel ? SPI_WEL : 0) | (this.busy ? SPI_WIP : 0);
  }

  /** The stored protect bits as a number 0 to 3 (BP1, BP0): 0 none, 1 the upper quarter, 2 the upper half, 3 all. */
  private get protectLevel(): number {
    return (this.storedStatus >> 2) & 3;
  }

  /** Whether the block protect bits cover address `addr`. */
  private protectedAddress(addr: number): boolean {
    const start = [this.data.length, this.data.length * 0.75, this.data.length * 0.5, 0][this.protectLevel];
    return start !== undefined && addr >= start;
  }

  /**
   * Waits for the chip to be idle, as the adapter's own wait does (the simulated adapter has no polling loop of its
   * own): within `maxMs` the chip is taken to finish (its clock jumps) and the time it took is returned; past it
   * (or stuck) it isn't finished and `ok` is false.
   */
  waitIdle(maxMs: number): { ok: boolean; waitedMs: number } {
    if (this.stuck) return { ok: false, waitedMs: maxMs };
    const remaining = this.busyUntil - timeGetTime();
    if (remaining <= 0) return { ok: true, waitedMs: 0 };
    if (remaining > maxMs) return { ok: false, waitedMs: maxMs };
    this.busyUntil = 0;
    return { ok: true, waitedMs: remaining };
  }

  private startBusy(ms: number): void {
    this.busyUntil = ms > 0 ? timeGetTime() + ms : 0;
  }

  /**
   * One SPI transaction: `out` is the bytes the host clocks out (the instruction first), `inLength` the bytes it
   * clocks in after them. Returns the bytes clocked in (0xFF where the chip has nothing to say). While the chip
   * is busy it answers only RDSR (the usual behaviour; sim's choice for READ, which some parts allow).
   */
  transact(out: Uint8Array, inLength: number): Uint8Array {
    const reply = new Uint8Array(inLength).fill(0xff);
    const op = out[0] ?? 0;
    this.instructions.push(op);
    if (op === 0x05) {
      reply.fill(this.status);
      return reply;
    }
    if (this.busy) return reply;
    switch (op) {
      case 0x06: // WREN
        this.wel = true;
        break;
      case 0x04: // WRDI
        this.wel = false;
        break;
      case 0x50: // EWSR (SST)
        this.ewsr = true;
        return reply;
      case 0x01: // WRSR: after WREN or EWSR
        if (this.wel || this.ewsr) {
          const mask = this.manufacturerId === 0xbf ? 0x8c : 0x9c;
          this.storedStatus = (out[1] ?? 0) & mask;
          this.startBusy(this.statusWriteMs);
        }
        this.wel = false;
        break;
      case 0x90: // RDID: manufacturer, then device
        if (inLength > 0) reply[0] = this.manufacturerId;
        if (inLength > 1) reply[1] = this.deviceId;
        break;
      case 0x03: {
        // READ
        const addr = ((out[1] ?? 0) << 16) | ((out[2] ?? 0) << 8) | (out[3] ?? 0);
        for (let i = 0; i < inLength; i++) reply[i] = this.data[(addr + i) % this.data.length] ?? 0xff;
        break;
      }
      case 0x02:
        this.pageProgram(out);
        break;
      case 0x20: // sector erase (4 KB), EraseSlimSpiSector3E000's
        this.sectorErase(out);
        break;
      default:
        if (eraseOpcodes(this.manufacturerId).includes(op)) this.chipErase();
        break;
    }
    if (op !== 0x50) this.ewsr = false;
    return reply;
  }

  private pageProgram(out: Uint8Array): void {
    if (!this.wel) return;
    this.wel = false;
    const addr = ((out[1] ?? 0) << 16) | ((out[2] ?? 0) << 8) | (out[3] ?? 0);
    if (this.protectedAddress(addr)) return; // ignored, no WIP
    if (this.stuckPages.has(Math.floor(addr / 256))) {
      this.stuck = true;
      return;
    }
    // Bytes beyond the end of the page wrap to its start.
    const pageStart = addr - (addr % 256);
    for (let i = 4; i < out.length; i++) {
      const at = pageStart + ((addr + i - 4) % 256);
      this.data[at] = (this.data[at] ?? 0xff) & (out[i] ?? 0xff);
    }
    this.startBusy(this.programMs);
  }

  /** A 4 KB sector erase (sim's choice of what the slims' 0x3E000 erase sends: 20, then the address in three bytes). */
  private sectorErase(out: Uint8Array): void {
    if (!this.wel) return;
    this.wel = false;
    const addr = ((out[1] ?? 0) << 16) | ((out[2] ?? 0) << 8) | (out[3] ?? 0);
    if (this.protectedAddress(addr)) return; // ignored, no WIP
    if (this.eraseNeverFinishes) {
      this.stuck = true;
      return;
    }
    const start = addr - (addr % 0x1000);
    this.data.fill(0xff, start, Math.min(start + 0x1000, this.data.length));
    this.startBusy(this.eraseMs);
  }

  private chipErase(): void {
    if (!this.wel) return;
    this.wel = false;
    if (this.protectLevel !== 0) return; // ignored while any block is protected
    if (this.eraseNeverFinishes) {
      this.stuck = true;
      return;
    }
    this.data.fill(0xff);
    this.startBusy(this.eraseMs);
  }

  /** Blanks the chip at once, as the drive's own Lite-On Erase does (not an SPI instruction). */
  eraseNow(): void {
    this.data.fill(0xff);
  }
}
