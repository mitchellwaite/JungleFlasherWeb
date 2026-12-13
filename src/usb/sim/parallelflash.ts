// A simulated parallel flash chip, the SST39SF020 (256 KB) behind a Samsung TS-H943's vendor mode: the JEDEC
// software commands JungleFlasher sends through the drive's byte writes (AA at 5555 and 55 at 2AAA, then 90 the ID
// entry, F0 its exit, A0 a byte program, 80 AA 55 and 10 the chip erase or 30 a 4 KB sector erase), and the reads.
//
// The model is the data sheet's command set, not a measured chip. Sim's choices: an erase and a program are done at
// once (JungleFlasher doesn't poll the chip: it waits a fixed time); a write that is no command's cycle resets the
// command sequence and changes nothing; in ID mode the chip answers its two ID bytes at addresses 0 and 1 and its
// data elsewhere.

export interface ParallelFlashOptions {
  /** The manufacturer byte (0xBF, SST). */
  manufacturerId?: number;
  /** The device byte (0xB6, the SST39SF020: "SST(SST39SF020)" in IdentifyFlashChip's table). */
  deviceId?: number;
  /** Erases of these 4 KB sectors (by address >> 12) leave them as they were: a worn chip. */
  stuckSectors?: readonly number[];
}

export const PARALLEL_FLASH_SIZE = 0x40000;

export class SimParallelFlash {
  readonly data = new Uint8Array(PARALLEL_FLASH_SIZE).fill(0xff);
  readonly manufacturerId: number;
  readonly deviceId: number;
  stuckSectors: Set<number>;
  /** Commands the chip carried out ('id', 'exit', 'chip-erase', 'sector-erase@<addr>'), for tests. */
  readonly operations: string[] = [];
  /** Byte programs carried out, for tests. */
  programs = 0;

  /** The command sequence so far: 0 none, 1 after AA, 2 after AA 55, 3 after 80, 4 after 80 AA, 5 after 80 AA 55. */
  private cycle = 0;
  private programArmed = false;
  private idMode = false;

  constructor(options: ParallelFlashOptions = {}, image?: Uint8Array) {
    this.manufacturerId = options.manufacturerId ?? 0xbf;
    this.deviceId = options.deviceId ?? 0xb6;
    this.stuckSectors = new Set(options.stuckSectors ?? []);
    if (image) this.data.set(image.subarray(0, PARALLEL_FLASH_SIZE));
  }

  /** The power came on: no command in progress, out of ID mode. */
  powerUp(): void {
    this.cycle = 0;
    this.programArmed = false;
    this.idMode = false;
  }

  /** In the software ID mode. */
  get inIdMode(): boolean {
    return this.idMode;
  }

  read(addr: number): number {
    const a = addr % PARALLEL_FLASH_SIZE;
    if (this.idMode && a === 0) return this.manufacturerId;
    if (this.idMode && a === 1) return this.deviceId;
    return this.data[a] ?? 0xff;
  }

  /** A bus write: a cycle of a command, or the byte of an armed program. */
  write(addr: number, value: number): void {
    const a = addr % PARALLEL_FLASH_SIZE;
    const v = value & 0xff;
    if (this.programArmed) {
      this.programArmed = false;
      this.program(a, v);
      return;
    }
    if (v === 0xf0 && this.cycle !== 2) {
      // The one-cycle exit from ID mode.
      this.cycle = 0;
      if (this.idMode) this.operations.push('exit');
      this.idMode = false;
      return;
    }
    const low = a & 0x7fff;
    switch (this.cycle) {
      case 0:
      case 3:
        this.cycle = low === 0x5555 && v === 0xaa ? this.cycle + 1 : 0;
        return;
      case 1:
      case 4:
        this.cycle = low === 0x2aaa && v === 0x55 ? this.cycle + 1 : 0;
        return;
      case 2:
        this.cycle = 0;
        if (low !== 0x5555) return;
        if (v === 0x90) {
          this.idMode = true;
          this.operations.push('id');
        } else if (v === 0xf0) {
          if (this.idMode) this.operations.push('exit');
          this.idMode = false;
        } else if (v === 0xa0) this.programArmed = true;
        else if (v === 0x80) this.cycle = 3;
        return;
      case 5:
        this.cycle = 0;
        if (v === 0x10 && low === 0x5555) {
          this.operations.push('chip-erase');
          for (let s = 0; s < PARALLEL_FLASH_SIZE >> 12; s++)
            if (!this.stuckSectors.has(s)) this.eraseSector(s);
        } else if (v === 0x30) {
          this.operations.push('sector-erase@' + (a & ~0xfff).toString(16));
          if (!this.stuckSectors.has(a >> 12)) this.eraseSector(a >> 12);
        }
        return;
      default:
        this.cycle = 0;
    }
  }

  /** A byte program: bits go from 1 to 0 only (an unerased byte keeps its zeros). */
  program(addr: number, value: number): void {
    const a = addr % PARALLEL_FLASH_SIZE;
    this.data[a] = (this.data[a] ?? 0xff) & value;
    this.programs++;
  }

  private eraseSector(sector: number): void {
    this.data.fill(0xff, sector << 12, (sector + 1) << 12);
  }
}
