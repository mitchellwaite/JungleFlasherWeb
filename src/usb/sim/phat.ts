// The simulated Lite-On phat (DG-16D2S): what its firmware does with the vendor protocol JungleFlasher speaks on the
// task-file registers, an SPI flash chip behind it (spiflash.ts) holding the drive's firmware image (phatimage.ts),
// and the key challenge (MODE SELECT / MODE SENSE page 0x3B).
//
// None of this is measured on a real drive: it is built from what the host code (Form1.h) sends and expects. The
// simulator's own choices are marked "sim's choice"; the summary:
// - The vendor intro is command 0x80 with LBA low 0x2A. A stock drive answers it with status 0x52 (key mode: the
//   key can be read, the flash can't: SendPhatKeyVendorIntro, ReadPhatKeyFromDrive). A drive whose firmware accepts
//   the vendor intro (iXtreme: `firmwareAcceptsIntro`) answers 0x72 (SPI mode). Not LT-Plus: measured 2026-12-12,
//   a DG-16D2S with LT-Plus 3.0 answered the intro 0x51 (docs/PLAN.md, phase 4). A drive with blank flash
//   (after a Lite-On Erase and a power cycle) answers 0x72 whatever the firmware was.
// - The Lite-On Erase is command 0x80 with LBA low 0x2E on a running drive: it blanks the flash and the drive
//   hangs until its power is cycled.
// - In SPI mode (status 0x72) register 7 is the vendor command: 0 read a byte (address in LBA mid and high, the
//   byte comes back in LBA low), 1 write one (the byte in LBA low), 2 read a dword (two 16-bit data reads), 4 run
//   an SPI transaction, 5 end it, 0x81 leave vendor mode. The vendor address space is the chip's command and data
//   buffer at 0x8800; addresses below it alias it (the USB packets address it from 0: sim's choice).
// - An SPI transaction clocks out `features + count * 256` bytes from the buffer's start (the instruction first) and
//   clocks in `mid + high * 256` bytes, which land in the buffer right after the out bytes (the sim's reading of how
//   JungleFlasher reads the results: RDID at 0x8804 after four out bytes, a page at 0x8804, the status at 1).
//
// The same class is the simulated BenQ VAD6038 (`model: 'benq'`, phase 5), a MediaTek drive JungleFlasher drives
// with the phat's primitives. Its differences, all sim's choice from what UnlockBenqDrive and the *Spi73*
// methods send and expect:
// - The vendor intro (0x80, LBA low 0x2A) is taken only after the unlock: the 49 blocks of benqMagicKeys_tr,
//   each encrypted with JungleFlasher's Hitachi cipher, sent in order as the data of ATAPI FD 0F 'BENQ' (a block
//   that is not the next one starts the count again; the 16 bytes DetectBenqDrive sends are such a block). Until
//   the power is cycled the intro then answers 0x73 (SPI mode). A locked drive leaves the intro to its ATA layer,
//   which refuses it. A drive with blank flash takes the intro at once, as the phat's boot ROM does. 0x2E is not
//   the Lite-On Erase here.
// - Its vendor bytes are addressed from 0 (the same buffer), and its engine reads the four registers the other
//   way round: `count + features * 256` bytes out, `high + mid * 256` in (ReadSpi73FlashChip's 4 and 256, the
//   status read's 1 and 1, the page program's 260). RDID (0x90) gets features 1 and mid 3, which reads as 256 out
//   and 768 in; the chip answers after its instruction and three address bytes whatever the lengths, and the
//   engine keeps every byte clocked in, so the ID lands at 4 and 5, where ReadSpi73FlashId reads it.
// - No key mode, no key challenge, no key exploit.
//
// It is also the simulated Samsung TS-H943 (`model: 'samsung'`, phase 6), another MediaTek drive, whose flash is a
// parallel SST39SF020 (parallelflash.ts) instead of an SPI chip. All sim's choice, from what UnlockSamsungDrive,
// WriteDriveKeyDefault and the *ParallelFlash* methods send and expect:
// - Its key is the last of the key records in its flash (samsungimage.ts); FF 08 05 reads it (all 0xFF when there
//   is none). A MODE SELECT whose page starts FB 30 writes a key: one whose 16 bytes at 10 are 0xFF arms it, and the
//   next appends a record with its 16 bytes as the drive's key. That write also unlocks the drive: until the power
//   is cycled the vendor intro (0x80, LBA low 0x2A) then answers 0x70. A locked drive leaves the intro to its ATA
//   layer, which refuses it; a drive with blank flash takes it at once (the boot ROM).
// - In vendor mode (0x70) register 7 is the vendor command: 0 reads a byte of the flash, 1 writes one (the byte in
//   LBA low), the address in LBA mid, LBA high and the device register's low four bits (the bank), as
//   WriteParallelFlashByte and ReadParallelFlashByte put it; 0x81 leaves vendor mode. The flash decodes the JEDEC
//   command cycles itself.
// - It answers the key challenge (MODE SELECT page 0x3B) as the phat does, with its own key.
//
// And the simulated Lite-On slims, the DG-16D4S (`model: 'slim'`) and the DG-16D5S (`model: 'slim2'`), phase 11.
// MediaTek drives too, with an SPI flash behind the same engine. All sim's choice, from what SendSlimVendorIntro,
// SendSlim2VendorIntro, the *Slim*VendorByte and *Slim*SpiCommand primitives and the Usb*Slim* packets send and
// expect:
// - The vendor intro is command 0x89 with LBA low 0xD9 (the slim's; the D5S's own is 0x8D with LBA low 0x79, and
//   it takes the slim's too: SendIntroDeviceIdSlim2 sends SendSlimVendorIntro first). It is taken only when the
//   drive is unlocked (`unlocked` in the options, or unlock(): the unlock is an ATAPI password exchange that
//   another part of the simulator does, and it calls unlock()) or its flash is blank (the boot ROM takes it at
//   once). Until the power is cycled it then answers 0x72. A locked drive leaves the intro to its ATA layer, which
//   refuses it.
// - In vendor mode (0x72) register 7 is the vendor command, the registers as the phat's: the byte's address in LBA
//   mid and high, the byte in LBA low. The slim's commands: 0x68 write a byte, 0x91 read one, 0x1B run an SPI
//   transaction, 0xF0 leave vendor mode; the D5S's: 0x52, 0x1F, 0xC2 and 0xBE. The vendor address space and the
//   SPI engine are the phat's (the transaction's lengths too: features + count * 256 out, mid + high * 256 in).
//   The phat's own commands (0, 1, 4, 5, 0x81) are not understood.
// - The key block (the adapter's 0x94, ReadSlimDriveKey) is 256 bytes with the drive key XOR its index at 117.
//   The key is a synthetic pattern (SIM_SLIM_KEY, SIM_SLIM2_KEY), or, in a drive with the slim's ATAPI side
//   (slimsecure.ts), the key that side holds; a correct unlock password there calls unlock(). No key challenge here
//   (slimsecure.ts has the slims' own).
// - The flash starts with the image initialSlimImage() gives (a D4S's is a synthetic stock 9504) or the profile's.

import { AesDecryptCbcBlock, AesEncryptCbcBlock } from '../../crypto/aes';
import { DecryptHitachiFirmware } from '../../crypto/hitachi';
import { benqMagicKeys_tr } from '../../generated/data/form1_data';
import { benqImageRuns, buildBenqImage, readBenqImageKey } from './benqimage';
import { SimParallelFlash, type ParallelFlashOptions } from './parallelflash';
import { buildPhatImage, PHAT_SERIAL_OFFSET, phatImageRuns, readPhatImageKey } from './phatimage';
import {
  buildSamsungImage,
  readSamsungImageKey,
  samsungFreeKeyRecord,
  samsungImageRuns,
  samsungKeyRecord,
} from './samsungimage';
import { SIM_SLIM2_KEY, SIM_SLIM_BARCODE, SIM_SLIM_KEY, slimImage } from './slimimage';
import { SimSpiFlash, type SpiFlashOptions } from './spiflash';
import { timeGetTime } from '../../time';

export interface PhatOptions {
  /**
   * A Lite-On phat (the default), a BenQ VAD6038, a Samsung TS-H943, or a Lite-On slim DG-16D4S ('slim') or
   * DG-16D5S ('slim2') (see the file's header).
   */
  model?: 'liteon' | 'benq' | 'samsung' | 'slim' | 'slim2';
  /** A slim: the unlock is done at power-on, so the vendor intro is taken (see the file's header). Default false. */
  unlocked?: boolean;
  /** The flash chip: its ID, timing and faults. */
  flash?: SpiFlashOptions;
  /** A Samsung's parallel flash chip: its ID and faults. */
  parallel?: ParallelFlashOptions;
  /**
   * The chip's contents at power-on: a 256 KB image (the default is buildPhatImage(), a synthetic stock 7485
   * image, for a BenQ buildBenqImage(), a stock 0442, for a Samsung buildSamsungImage(), a stock MS28) or 'blank'
   * (0xFF: a drive after the Lite-On Erase, or a new chip).
   */
  image?: Uint8Array | 'blank';
  /** The firmware answers the vendor intro with 0x72 (an iXtreme or LT-Plus drive). Default false (a stock drive: 0x52). */
  firmwareAcceptsIntro?: boolean;
  /**
   * A Lite-On phat whose firmware runs takes the vendor intro only this long (ms) after its power comes on; later
   * the firmware's ATA layer refuses it (status 0x51), as the user's LTU2 drive does (a phat-type controller,
   * 2026-12-13: the intro is taken only when it is being sent as the drive powers up). Default none: any time.
   */
  introWindowMs?: number;
  /** The first N vendor intros are ignored, as when it wasn't sent in the drive's window after power-on. Default 0. */
  introRefusals?: number;
  /** The first status read after the first intro from boot ROM after each power-up reads this (0xF2), then 0x72. Default none. */
  firstIntroStatus?: number;
  /**
   * The drive is a stock Lite-On 74850C / 83850C v1 that DVDKey32 and LO83info can get its key from (see "the key
   * exploit" below). Default false: such a drive answers the exploit's packets as any other drive does.
   */
  exploitable?: boolean;
}

/**
 * How many A8 packets, sent while the exploit's window is open, put the drive in the state that answers FD 0E BENQ.
 * Sim's choice: nothing is measured; DVDKey32 and LO83info both send 0x300, this is a third of that.
 */
export const SIM_EXPLOIT_A8_PACKETS = 0x100;

/** The BenQ unlock's blocks: benqMagicKeys_tr's 784 bytes, 16 at a time. */
export const BENQ_UNLOCK_BLOCKS = 49;

/** The five AES keys LO83info reads: synthetic, obvious patterns (key k: 0x10 * (k + 1) + i). */
export const SIM_LO83_KEYS: readonly Uint8Array[] = [0, 1, 2, 3, 4].map((k) =>
  Uint8Array.from({ length: 16 }, (_, i) => 0x10 * (k + 1) + i),
);
/** The IV LO83info reads: C0 C1 ... CF. */
export const SIM_LO83_IV: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 0xc0 + i);

/** What the key exploit's FD 0E BENQ gives (see SimPhat.benq). */
export interface ExploitReply {
  /** The 24 bytes the drive sends on its serial line, once. */
  frame: Uint8Array | null;
  /** The 112 bytes an ATAPI data-in of the packet returns, or null: the packet fails. */
  data: Uint8Array | null;
}

const JUNGLE = Uint8Array.from('Jungle Flasher \0', (c) => c.charCodeAt(0));
const COMMADORE = Uint8Array.from('Commadore 4 ever', (c) => c.charCodeAt(0));

/** The registers a vendor command reads and writes (the drive keeps the real ones). */
export interface PhatRegs {
  features: number;
  count: number;
  lbaLow: number;
  lbaMid: number;
  lbaHigh: number;
  /** The device register (a Samsung's flash bank is in its low four bits). */
  device?: number;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * The key frame ReadDriveKeyViaComPort checks and decodes: 24 bytes, the key's 15 bytes in five groups of three,
 * each after a 0x83, then 0x83, the key's last byte and two 0x20.
 */
export function exploitKeyFrame(key: Uint8Array): Uint8Array {
  const frame = new Uint8Array(24);
  for (let g = 0; g < 5; g++) {
    frame[g * 4] = 0x83;
    frame.set(key.subarray(g * 3, g * 3 + 3), g * 4 + 1);
  }
  frame[20] = 0x83;
  frame[21] = key[15] ?? 0;
  frame[22] = 0x20;
  frame[23] = 0x20;
  return frame;
}

/**
 * The 112 bytes LO83info reads: the five keys, the IV, then the drive key encrypted as DecryptLo83InfoDriveKey
 * undoes it: AES-128 under key number `inquiry57 / 2 % 5` of (drive key XOR IV).
 */
export function exploitKeyData(key: Uint8Array, inquiry57: number): Uint8Array {
  const data = new Uint8Array(112);
  SIM_LO83_KEYS.forEach((k, i) => data.set(k, i * 16));
  data.set(SIM_LO83_IV, 80);
  const which = Math.trunc(inquiry57 / 2) % 5;
  const enc = new Uint8Array(16);
  AesEncryptCbcBlock(SIM_LO83_KEYS[which] ?? new Uint8Array(16), SIM_LO83_IV, key, enc);
  data.set(enc, 96);
  return data;
}

export { SIM_SLIM_KEY };

/** The slim's vendor commands (register 7 in vendor mode): write a byte, read a byte, run an SPI transaction, leave. */
const SLIM_COMMANDS = { write: 0x68, read: 0x91, exec: 0x1b, leave: 0xf0 } as const;
const SLIM2_COMMANDS = { write: 0x52, read: 0x1f, exec: 0xc2, leave: 0xbe } as const;

/**
 * The flash image a simulated slim starts with, never a real image: a DG-16D4S's is slimimage.ts's synthetic stock
 * 9504 with the drive's key and barcode. A stock DG-16D5S's firmware is not one JungleFlasher parses (it knows the
 * D5S only as LTU and LTU2), so its flash is a placeholder: a marker, then filler. A profile can give its own
 * image (PhatOptions.image), as `liteon-slim2-ltu2` does.
 */
export function initialSlimImage(model: 'slim' | 'slim2'): Uint8Array {
  if (model === 'slim') return slimImage({ kind: 'stock9504', key: SIM_SLIM_KEY, serial: SIM_SLIM_BARCODE });
  const image = Uint8Array.from({ length: 0x40000 }, (_, i) => (i * 7 + (i >> 8) + 3) & 0xff);
  const marker = 'SIM DG-16D5S PLACEHOLDER';
  for (let i = 0; i < marker.length; i++) image[i] = marker.charCodeAt(i);
  return image;
}

/** A slim's firmware runs when its flash isn't blank (its first bytes aren't all 0xFF). */
export function slimImageRuns(data: Uint8Array): boolean {
  return data.subarray(0, 64).some((b) => b !== 0xff);
}

/** The packet families the adapter speaks (adapter.ts): the phat's (also the BenQ's and Samsung's), the slim's, the D5S's. */
export type PacketFamily = 'phat' | 'slim' | 'slim2';

export class SimPhat {
  readonly model: 'liteon' | 'benq' | 'samsung' | 'slim' | 'slim2';
  /** The status of the flash's vendor mode: SPI mode's 0x72, a BenQ's 0x73, a Samsung's parallel 0x70. */
  readonly spiStatus: number;
  /** The SPI flash chip (a Samsung has one too, blank and unused: its flash is `parallel`). */
  readonly flash: SimSpiFlash;
  /** A Samsung's parallel flash chip, else null. */
  readonly parallel: SimParallelFlash | null;
  /** The vendor address space: the chip's command and data buffer (0x8800 and, aliased, 0). */
  readonly buffer = new Uint8Array(0x400);
  firmwareAcceptsIntro: boolean;
  introRefusals: number;
  firstIntroStatus: number | undefined;
  /** Every vendor command the drive has received in vendor mode (register 7's value), for tests. */
  readonly commands: number[] = [];
  /** Vendor intros the drive accepted, by LBA low, for tests. */
  readonly intros: number[] = [];

  /** 0x72 or 0x52 while in vendor mode, else null. */
  private vendorStatus: number | null = null;
  /** The next status read returns this instead (once). */
  private statusOnce: number | null = null;
  /** After the Lite-On Erase: dead until the power is cycled. */
  private hung = false;
  private words: number[] = [];
  private keyBlockData: Uint8Array = new Uint8Array(256);
  private firstIntroPending = true;
  /** PhatOptions.introWindowMs, and when the power last came on (timeGetTime). */
  private readonly introWindowMs: number | undefined;
  private poweredAt = timeGetTime();
  /** The last MODE SELECT page 0x3B request authenticated, and its IV. */
  private authenticated = false;
  private challengeIv = new Uint8Array(16);
  /** A BenQ: the unlock's blocks received in order so far, and whether all were (until the power is cycled). */
  private unlockProgress = 0;
  private unlocked = false;
  /** A slim's `unlocked` option: what a power cycle leaves `unlocked` at. */
  private readonly unlockedAtPowerOn: boolean;
  /** A Samsung: a MODE SELECT FB 30 with a blank key came, so the next one writes its key. */
  private keyWriteArmed = false;

  // The key exploit (below).
  readonly exploitable: boolean;
  private exploitWindow = false;
  private a8Packets = 0;
  private exploitArmed = false;
  private trayClosedSinceArmed = false;
  private exploitDataReady = false;
  private frameSent = false;

  constructor(options: PhatOptions = {}) {
    this.model = options.model ?? 'liteon';
    this.spiStatus = this.model === 'benq' ? 0x73 : this.model === 'samsung' ? 0x70 : 0x72;
    const built = (): Uint8Array =>
      this.model === 'benq'
        ? buildBenqImage()
        : this.model === 'samsung'
          ? buildSamsungImage()
          : this.model === 'slim' || this.model === 'slim2'
            ? initialSlimImage(this.model)
            : buildPhatImage();
    const image = options.image === 'blank' ? undefined : (options.image ?? built());
    if (this.model === 'samsung') {
      this.parallel = new SimParallelFlash(options.parallel, image);
      this.flash = new SimSpiFlash(options.flash);
    } else {
      this.parallel = null;
      this.flash = new SimSpiFlash(options.flash, image);
    }
    this.firmwareAcceptsIntro = options.firmwareAcceptsIntro ?? false;
    this.introWindowMs = options.introWindowMs;
    this.introRefusals = options.introRefusals ?? 0;
    this.firstIntroStatus = options.firstIntroStatus;
    this.exploitable = options.exploitable ?? false;
    this.unlockedAtPowerOn = this.isSlim && (options.unlocked ?? false);
    this.unlocked = this.unlockedAtPowerOn;
  }

  /**
   * A slim's drive key (the key block, `key`): the model's synthetic pattern, or, in a drive with the slim's ATAPI
   * side (drive.ts), the key that side holds, which a Slim2 key write changes.
   */
  slimKey: () => Uint8Array = () => (this.model === 'slim2' ? SIM_SLIM2_KEY : SIM_SLIM_KEY);

  /** A DG-16D4S or a DG-16D5S. */
  get isSlim(): boolean {
    return this.model === 'slim' || this.model === 'slim2';
  }

  /** Whether the drive answers the adapter's packets of this family (a vendor command of another family means nothing to it). */
  speaks(family: PacketFamily): boolean {
    if (this.model === 'slim') return family === 'slim';
    if (this.model === 'slim2') return family === 'slim2';
    return family === 'phat';
  }

  /**
   * A slim: the unlock's password exchange was accepted, so the vendor intro is taken until the power is cycled. The
   * simulated ATAPI unlock calls this.
   */
  unlock(): void {
    if (this.isSlim) this.unlocked = true;
  }

  /** The drive is in vendor mode (status 0x72, 0x73, 0x70 or 0x52). */
  get inVendor(): boolean {
    return this.vendorStatus !== null;
  }

  /** The drive's firmware runs: its flash isn't blank (otherwise only the boot ROM answers, and only the vendor intro). */
  get runs(): boolean {
    if (this.parallel) return samsungImageRuns(this.parallel.data);
    if (this.isSlim) return slimImageRuns(this.flash.data);
    return this.model === 'benq' ? benqImageRuns(this.flash.data) : phatImageRuns(this.flash.data);
  }

  /** A BenQ has been sent the whole unlock, a Samsung a key, or a slim its password, since its power came on. */
  get isUnlocked(): boolean {
    return this.unlocked;
  }

  /** The drive key in the flash, as ParseFirmwareImage reads it from an image, or null if there is none. */
  get key(): Uint8Array | null {
    if (this.parallel) return readSamsungImageKey(this.parallel.data);
    if (this.isSlim) return this.slimKey();
    return this.model === 'benq' ? readBenqImageKey(this.flash.data) : readPhatImageKey(this.flash.data);
  }

  /**
   * The status register while the phat has something to say: the vendor status, or 0x00 for a drive that has no
   * running firmware (or hangs after the Lite-On Erase: the sim's choice). null: the ATA state shows as usual.
   * `consume`: a first-intro status (0xF2) is given once.
   */
  status(consume = true): number | null {
    if (this.vendorStatus !== null) {
      if (this.statusOnce !== null) {
        const s = this.statusOnce;
        if (consume) this.statusOnce = null;
        return s;
      }
      return this.vendorStatus;
    }
    if (this.hung || !this.runs) return 0x00;
    return null;
  }

  /**
   * Power was cycled: out of vendor mode, a hung drive boots again (from the flash as it is now). `trayOpen`: the tray
   * was open when the power came on, which opens the key exploit's window.
   */
  powerCycle(trayOpen = false): void {
    this.poweredAt = timeGetTime();
    this.exploitWindow = this.exploitable && trayOpen;
    this.a8Packets = 0;
    this.exploitArmed = false;
    this.trayClosedSinceArmed = false;
    this.exploitDataReady = false;
    this.frameSent = false;
    this.vendorStatus = null;
    this.statusOnce = null;
    this.hung = false;
    this.words = [];
    this.authenticated = false;
    this.firstIntroPending = true;
    this.unlockProgress = 0;
    // A slim unlocked from power-on (`unlocked` in the options) stays so, as its ATAPI side does (slimsecure.ts).
    this.unlocked = this.unlockedAtPowerOn;
    this.keyWriteArmed = false;
    this.flash.powerUp();
    this.parallel?.powerUp();
  }

  // ---- the ATA command register ----

  /**
   * A write to the command register. Returns true if the phat handled it (vendor mode, a hung or blank drive, the
   * vendor intro), false if it is an ordinary ATA command for the drive's normal state. `regs.lbaLow` may change.
   */
  command(cmd: number, regs: PhatRegs): boolean {
    if (this.vendorStatus !== null) {
      this.vendorCommand(cmd, regs);
      return true;
    }
    if (this.hung) return true;
    if (this.isSlim) return this.slimIntro(cmd, regs.lbaLow);
    if (cmd === 0x80) {
      if (this.model === 'benq' || this.model === 'samsung') return this.unlockedIntro(regs.lbaLow);
      // Past its window (introWindowMs) the firmware's ATA layer refuses the intro.
      if (
        this.runs &&
        this.introWindowMs !== undefined &&
        timeGetTime() - this.poweredAt > this.introWindowMs
      )
        return false;
      this.intro(regs.lbaLow);
      return true;
    }
    return !this.runs; // no firmware: nothing else is answered
  }

  private enterVendor(status: number): void {
    this.vendorStatus = status;
    this.words = [];
    if (status === 0x52) this.keyBlockData = this.makeKeyBlock();
  }

  private intro(lbaLow: number): void {
    if (lbaLow !== 0x2a && lbaLow !== 0x2e) return;
    if (this.introRefusals > 0) {
      this.introRefusals--;
      return;
    }
    if (!this.runs) {
      // The boot ROM takes either as the vendor intro (sim's choice).
      this.intros.push(lbaLow);
      this.enterVendor(0x72);
      if (this.firstIntroPending && this.firstIntroStatus !== undefined)
        this.statusOnce = this.firstIntroStatus;
      this.firstIntroPending = false;
      return;
    }
    if (lbaLow === 0x2e) {
      // The Lite-On Erase: the firmware erases itself and hangs; the power cycle brings the boot ROM up.
      this.flash.eraseNow();
      this.hung = true;
      return;
    }
    this.intros.push(lbaLow);
    this.enterVendor(this.firmwareAcceptsIntro ? 0x72 : 0x52);
  }

  /**
   * A BenQ's or a Samsung's vendor intro: taken from the boot ROM, or after the unlock (the BenQ's blocks, the
   * Samsung's key write). False: the ATA layer refuses it.
   */
  private unlockedIntro(lbaLow: number): boolean {
    if (this.runs && (lbaLow !== 0x2a || !this.unlocked)) return false;
    if (this.introRefusals > 0) {
      this.introRefusals--;
      return true;
    }
    this.intros.push(lbaLow);
    this.enterVendor(this.spiStatus);
    return true;
  }

  /**
   * A slim's vendor intro (see the file's header): 0x89 with LBA low 0xD9, or a D5S's own 0x8D with 0x79. True when
   * the drive handled the command (took the intro, or has no firmware to answer anything else).
   */
  private slimIntro(cmd: number, lbaLow: number): boolean {
    const intro =
      (cmd === 0x89 && lbaLow === 0xd9) || (this.model === 'slim2' && cmd === 0x8d && lbaLow === 0x79);
    if (!intro) return !this.runs; // no firmware: nothing else is answered
    if (this.runs && !this.unlocked) return false; // the ATA layer refuses it
    if (this.introRefusals > 0) {
      this.introRefusals--;
      return true;
    }
    this.intros.push(lbaLow);
    this.enterVendor(0x72);
    return true;
  }

  /** A BenQ: the 16 bytes of an ATAPI FD 0F 'BENQ' data-out (UnlockBenqDrive's blocks, DetectBenqDrive's probe). */
  unlockBlock(data: Uint8Array): void {
    if (this.model !== 'benq') return;
    const plain = new Uint8Array(16);
    DecryptHitachiFirmware(data, plain, 16);
    const block = (k: number): Uint8Array => benqMagicKeys_tr.slice(k * 16, k * 16 + 16);
    if (same(plain, block(this.unlockProgress))) this.unlockProgress++;
    else this.unlockProgress = same(plain, block(0)) ? 1 : 0;
    if (this.unlockProgress === BENQ_UNLOCK_BLOCKS) {
      this.unlocked = true;
      this.unlockProgress = 0;
      // Measured on the user's VAD6038 0442 (2026-12-12): the intro sent at once after the last block is refused
      // (status 0xD0, busy); the next, 250 ms later, gives 0x73. So UnlockBenqDrive's first intro fails here too.
      this.introRefusals = Math.max(this.introRefusals, 1);
    }
  }

  private vendorCommand(cmd: number, regs: PhatRegs): void {
    this.commands.push(cmd);
    const addr = regs.lbaMid | (regs.lbaHigh << 8);
    if (this.isSlim) {
      const set = this.model === 'slim' ? SLIM_COMMANDS : SLIM2_COMMANDS;
      if (cmd === set.write) this.vendorWrite(addr, regs.lbaLow);
      else if (cmd === set.read) regs.lbaLow = this.vendorRead(addr);
      else if (cmd === set.exec) this.spiExec(regs.features, regs.count, regs.lbaMid, regs.lbaHigh);
      // A D5S leaves on the slim's command too (sim's choice): UnlockSlim2Drive checks the Slim radio button, so the
      // outro the host sends it after the Slim Unlock button is the slim's, as its intro was.
      else if (cmd === set.leave || (this.model === 'slim2' && cmd === SLIM_COMMANDS.leave)) {
        this.vendorStatus = null;
        this.statusOnce = null;
      }
      return;
    }
    if (this.parallel && (cmd === 0 || cmd === 1)) {
      // A Samsung: a byte of the flash, the bank in the device register's low bits.
      const flashAddr = addr | (((regs.device ?? 0) & 0x0f) << 16);
      if (cmd === 0) regs.lbaLow = this.parallel.read(flashAddr);
      else this.parallel.write(flashAddr, regs.lbaLow);
      return;
    }
    switch (cmd) {
      case 0:
        regs.lbaLow = this.vendorRead(addr);
        break;
      case 1:
        this.vendorWrite(addr, regs.lbaLow);
        break;
      case 2:
        this.words = [
          this.vendorRead(addr) | (this.vendorRead(addr + 1) << 8),
          this.vendorRead(addr + 2) | (this.vendorRead(addr + 3) << 8),
        ];
        break;
      case 4:
        this.spiExec(regs.features, regs.count, regs.lbaMid, regs.lbaHigh);
        break;
      case 5: // the transaction is complete when it was run: nothing to do
        break;
      case 0x81:
        this.vendorStatus = null;
        this.statusOnce = null;
        break;
      default:
        break;
    }
  }

  /** The next `length` bytes of the data register (the words command 2 queued), little endian; 0 when there are none. */
  readWords(length: number): Uint8Array {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i += 2) {
      const word = this.words.shift() ?? 0;
      out[i] = word & 0xff;
      if (i + 1 < length) out[i + 1] = word >> 8;
    }
    return out;
  }

  // ---- the vendor address space and the SPI engine (also the adapter's packets) ----

  private index(addr: number): number | null {
    const i = addr >= 0x8800 ? addr - 0x8800 : addr;
    return i < this.buffer.length ? i : null;
  }

  vendorRead(addr: number): number {
    if (this.vendorStatus === 0x52) return addr < 256 ? (this.keyBlockData[addr] ?? 0) : 0;
    const i = this.index(addr);
    return i === null ? 0 : (this.buffer[i] ?? 0);
  }

  vendorWrite(addr: number, value: number): void {
    if (this.vendorStatus !== this.spiStatus) return;
    const i = this.index(addr);
    if (i !== null) this.buffer[i] = value & 0xff;
  }

  /** Command 4: one SPI transaction (see the file's header). Only in SPI mode. */
  spiExec(features: number, count: number, mid: number, high: number): void {
    if (this.vendorStatus !== this.spiStatus) return;
    if (this.model === 'benq') {
      this.benqSpiExec(features, count, mid, high);
      return;
    }
    const outLength = Math.min(features + count * 256, this.buffer.length);
    const inLength = mid | (high << 8);
    const reply = this.flash.transact(this.buffer.slice(0, outLength), inLength);
    this.buffer.set(reply.subarray(0, Math.max(0, this.buffer.length - outLength)), outLength);
  }

  /** A BenQ's command 4 (see the file's header). */
  private benqSpiExec(features: number, count: number, mid: number, high: number): void {
    const outLength = Math.min(count + features * 256, this.buffer.length);
    const inLength = high + mid * 256;
    const op = this.buffer[0] ?? 0;
    // RDID: the chip answers after its instruction and three address bytes, and the engine keeps what it clocks in.
    const header = op === 0x90 ? Math.min(4, outLength) : outLength;
    const total = op === 0x90 ? outLength + inLength - header : inLength;
    const reply = this.flash.transact(this.buffer.slice(0, header), total);
    this.buffer.set(reply.subarray(0, Math.max(0, this.buffer.length - header)), header);
  }

  // ---- a Samsung's flash through the adapter's packets, and its key ----

  /** The adapter's 0x55: `length` bytes of the flash at bank, page and offset (in vendor mode 0x70 only). */
  parallelRead(bank: number, page: number, offset: number, length: number): Uint8Array {
    const out = new Uint8Array(length);
    if (!this.parallel || this.vendorStatus !== 0x70) return out;
    for (let i = 0; i < length; i++) out[i] = this.parallel.read((bank << 16) | (page << 8) | (offset + i));
    return out;
  }

  /** The adapter's 0x56: it programs each byte (AA 55 A0 and the byte, sim's guess). False when not in vendor mode. */
  parallelProgram(bank: number, page: number, offset: number, data: Uint8Array): boolean {
    if (!this.parallel || this.vendorStatus !== 0x70) return false;
    for (let i = 0; i < data.length; i++) {
      this.parallel.write(0x5555, 0xaa);
      this.parallel.write(0x2aaa, 0x55);
      this.parallel.write(0x5555, 0xa0);
      this.parallel.write((bank << 16) | (page << 8) | (offset + i), data[i] ?? 0xff);
    }
    return true;
  }

  /** FF 08 05: a Samsung's key, all 0xFF when its flash holds none. */
  samsungKeyRead(): Uint8Array {
    return this.key ?? new Uint8Array(16).fill(0xff);
  }

  /** A Samsung's MODE SELECT with the FB 30 page (see the file's header). */
  private samsungKeyWrite(key: Uint8Array): void {
    if (!this.parallel || !this.runs) return;
    if (key.every((b) => b === 0xff)) {
      this.keyWriteArmed = true;
      return;
    }
    if (!this.keyWriteArmed) return;
    this.keyWriteArmed = false;
    const free = samsungFreeKeyRecord(this.parallel.data);
    if (free !== null) this.parallel.data.set(samsungKeyRecord(key), free);
    this.unlocked = true;
  }

  /**
   * The adapter's page write ('T' and 'd'): WREN, then the page program with `block` (02, bank, page, 00 and 256
   * data bytes) as the out bytes, then a wait for the chip (up to `maxWaitMs`). `waitedMs` is the time that took.
   */
  programPage(block: Uint8Array, maxWaitMs: number): { ok: boolean; waitedMs: number } {
    const first = this.flash.waitIdle(maxWaitMs);
    if (!first.ok) return first;
    this.buffer.set(block.subarray(0, Math.min(block.length, this.buffer.length)));
    this.flash.transact(Uint8Array.of(0x06), 0);
    this.flash.transact(block, 0);
    const second = this.flash.waitIdle(maxWaitMs - first.waitedMs);
    return { ok: second.ok, waitedMs: first.waitedMs + second.waitedMs };
  }

  /** What 0x93 and key-mode byte reads return: 256 bytes with the key at 97 (ReadPhatKeyFromDrive reads it there). */
  private makeKeyBlock(): Uint8Array {
    const block = Uint8Array.from({ length: 256 }, (_, i) => (i * 7 + 3) & 0xff);
    const key = this.key;
    if (key) block.set(key, 97);
    return block;
  }

  /**
   * What the Lite-On secret read (FD 04 'BENQ', offset in CDB byte 10) returns: 22 bytes, read at byte offsets by
   * ReadAndSaveSerialBlock as 0 (16 bytes), 2 (20), 18 (2) and 20 (2): two synthetic bytes then the image's
   * 20-byte serial block. Sim's choice of layout: the real layout is unknown.
   */
  secretBlock(): Uint8Array {
    const block = new Uint8Array(24);
    block[0] = 0x11;
    block[1] = 0x22;
    block.set(this.flash.data.subarray(PHAT_SERIAL_OFFSET, PHAT_SERIAL_OFFSET + 20), 2);
    return block;
  }

  // ---- the key exploit (DVDKey32 and LO83info) ----
  //
  // Nothing about it is measured: it is built from what the host code sends and expects (ReadDriveKeyViaComPort,
  // ReadLo83InfoKeys). All of it is sim's choice:
  // - The drive powered on while its tray is open opens a window (powerCycle(true)).
  // - In the window, SIM_EXPLOIT_A8_PACKETS packets A8 00 ... put it in the armed state.
  // - Armed, FD 0E 'BENQ' makes the drive send the 24-byte key frame on its serial line, once (the frame).
  // - Armed, after the tray has been closed and opened again, FD 0E 'BENQ' read as data returns the 112 bytes
  //   (five keys, an IV and the encrypted drive key). Without that cycle, or outside the window, it fails.

  /** The state, for tests. */
  get exploit(): { window: boolean; armed: boolean; dataReady: boolean; frameSent: boolean; a8: number } {
    return {
      window: this.exploitWindow,
      armed: this.exploitArmed,
      dataReady: this.exploitDataReady,
      frameSent: this.frameSent,
      a8: this.a8Packets,
    };
  }

  /** A packet A8 00 ... reached the drive. */
  a8Packet(): void {
    if (!this.exploitWindow) return;
    if (++this.a8Packets >= SIM_EXPLOIT_A8_PACKETS) this.exploitArmed = true;
  }

  /** The tray moved: once armed, a close and then an open make the 112 bytes available. */
  trayMoved(open: boolean): void {
    if (!this.exploitArmed) return;
    if (!open) this.trayClosedSinceArmed = true;
    else if (this.trayClosedSinceArmed) this.exploitDataReady = true;
  }

  /**
   * An FD 0E 'BENQ' packet. `inquiry`: the drive's INQUIRY, whose byte 57 picks the key the 112 bytes' drive key is
   * encrypted under (DecryptLo83InfoDriveKey: byte 57 / 2 % 5).
   */
  benq(inquiry: Uint8Array): ExploitReply {
    const key = this.key;
    if (!this.exploitArmed || !key) return { frame: null, data: null };
    let frame: Uint8Array | null = null;
    if (!this.frameSent) {
      this.frameSent = true;
      frame = exploitKeyFrame(key);
    }
    return { frame, data: this.exploitDataReady ? exploitKeyData(key, inquiry[57] ?? 0) : null };
  }

  /**
   * The key block as the drive shows it in key mode (status 0x52), or a slim's (the adapter's 0x94): filler with the
   * key XOR its index at 117, as ReadSlimDriveKey takes it.
   */
  keyBlock(): Uint8Array {
    if (this.isSlim) {
      const block = Uint8Array.from({ length: 256 }, (_, i) => (i * 5 + 1) & 0xff);
      const key = this.slimKey();
      for (let i = 0; i < 16; i++) block[117 + i] = (key[i] ?? 0) ^ i;
      return block;
    }
    return this.keyBlockData.slice();
  }

  // ---- MODE SELECT / MODE SENSE page 0x3B: the key challenge VerifyPhatDriveKey answers ----

  /**
   * MODE SELECT with page 0x3B: the 58-byte request holds, from byte 10, the block `Enc(key, iv, X)` and the block
   * `Enc(key, first, Y)`, and the iv at 42. The drive decrypts them with its own key (the one in its flash) and
   * accepts the host if X and Y are JungleFlasher's two plain blocks.
   */
  modeSelect(request: Uint8Array): void {
    if (this.model === 'samsung' && request[8] === 0xfb && request[9] === 0x30) {
      this.samsungKeyWrite(request.slice(10, 26));
      return;
    }
    this.authenticated = false;
    const key = this.key;
    if (this.model === 'benq' || this.isSlim || !key || !this.runs || request[8] !== 0x3b) return;
    this.challengeIv = request.slice(42, 58);
    const first = request.slice(10, 26);
    const second = request.slice(26, 42);
    const plain1 = new Uint8Array(16);
    const plain2 = new Uint8Array(16);
    AesDecryptCbcBlock(key, this.challengeIv, first, plain1);
    AesDecryptCbcBlock(key, first, second, plain2);
    this.authenticated = same(plain1, JUNGLE) && same(plain2, COMMADORE);
  }

  /**
   * MODE SENSE with page 0x3B: after an accepted challenge the drive answers with zero and then the second plain
   * block, encrypted under the first block's key (what VerifyPhatDriveKey decrypts); otherwise (no challenge, a
   * wrong key) the page's body is zero, which doesn't decrypt to those blocks (sim's choice).
   */
  modeSense(length: number): Uint8Array {
    const response = new Uint8Array(58);
    response[1] = 56;
    response[8] = 0x3b;
    response[9] = 48;
    if (this.authenticated) {
      const first = new Uint8Array(16);
      const second = new Uint8Array(16);
      AesEncryptCbcBlock(JUNGLE, this.challengeIv, new Uint8Array(16), first);
      AesEncryptCbcBlock(JUNGLE, first, COMMADORE, second);
      response.set(first, 10);
      response.set(second, 26);
      response.set(this.challengeIv, 42);
    }
    return response.slice(0, Math.min(length, response.length));
  }
}
