// The Lite-On slims' (DG-16D4S, DG-16D5S) side of what app/slimsecure.ts sends: the unlock password (FD 0F 'PLDS'),
// the secure channel (MODE SELECT / MODE SENSE of pages 0x21, 0x23, 0x24, whose blocks are AES-encrypted under
// JungleFlasher's own constant), the DG-16D5S's key challenge (page 0x28) and its key write (page 0xAB). It answers
// through the same routines the host uses (crypto/slim.ts), so a password or a challenge is checked, not accepted.
//
// EVERYTHING about how a real drive behaves that the host's code does not show is the simulator's choice, marked
// "sim's choice". The keys are obvious synthetic patterns, never a real key; the block data is filler.
//
// Sim's choices, in general: no command is refused for want of the unlock (the host's flows send them in an order
// that unlocks first, and a real drive's rules are not known); `unlocked` is only what a correct password sets, for
// the slim's vendor mode (SimPhat's slim model) to read. A power cycle locks the drive again.

import { AesDecryptCbcBlock, AesEncryptCbcBlock } from '../../crypto/aes';
import { getDigestFromBuffer } from '../../crypto/md5';
import {
  computeSlimAuthMac,
  deriveSlimSessionKey,
  SECURE_COMMADORE,
  SECURE_IV,
  SECURE_JUNGLE,
  SLIM_GENUINE,
  slim2UnlockPassword,
  slimUnlockPassword,
} from '../../crypto/slim';
import { registerSlimAreas } from './slimareas';
import { SIM_SLIM2_KEY, SIM_SLIM_KEY } from './slimimage';

// The DG-16D4S's drive key is the one slimimage.ts embeds in its images (SIM_SLIM_KEY, with SIM_OTHER_SLIM_KEY the
// key to be refused); the DG-16D5S's is another obvious pattern.
export { SIM_OTHER_SLIM_KEY, SIM_SLIM2_KEY, SIM_SLIM_KEY } from './slimimage';

export interface SlimSecureOptions {
  /** 'slim': the DG-16D4S (unlock packet byte 6 is 'w'); 'slim2': the DG-16D5S (byte 6 is 0). */
  readonly model: 'slim' | 'slim2';
  /** The drive key. Default: the model's pattern above. */
  readonly key?: Uint8Array;
  /** Unlocked from power-on (the profiles `-unlocked`). Default false. */
  readonly unlocked?: boolean;
  /**
   * The unlock packet is refused (CHECK CONDITION, ILLEGAL REQUEST) before its data, as the user's stock DG-16D4S
   * 0225 refuses it (2026-12-13: "Slim-Un-Lock command returned an Error" 45 ms after the packet, before
   * AtapiDataOut's 50 ms wait). Default false.
   */
  readonly refusesUnlock?: boolean;
  /**
   * The hashes page 0x23 answers, by index (what MatchSlimDriveHashes and ReadFlashSlimOnline compare with
   * JungleFlasher's tables of known firmware). An index without one answers hash()'s synthetic digest.
   */
  readonly hashes?: readonly Uint8Array[];
  /**
   * The stock DG-16D4S image (slimimage.ts) whose key sector and serial block the secure areas 0 and 3 answer
   * (slimareas.ts), so SlimKey's extraction verifies. Default: the synthetic 9504 for a DG-16D4S; a DG-16D5S has none.
   */
  readonly image?: Uint8Array;
}

/** What `run` answers (the drive's own CdbResult, structurally). */
export type SlimCdbResult =
  | { kind: 'none' }
  | { kind: 'in'; data: Uint8Array }
  | { kind: 'out'; length: number; done: (data: Uint8Array) => void | Uint8Array }
  | { kind: 'check'; key: number; asc: number; ascq?: number };

const SENSE_ILLEGAL_REQUEST = 5;
const ASC_INVALID_FIELD_IN_CDB = 0x24;
const IV0 = new Uint8Array(16);

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export class SimSlimSecure {
  readonly model: 'slim' | 'slim2';
  /** The drive's key; the Slim2's key write (page 0xAB) replaces it. */
  key: Uint8Array;
  /** Set by a correct unlock password (and cleared by a wrong one or a power cycle): for the vendor mode to read. */
  unlocked = false;
  /** The unlock packet is refused (SlimSecureOptions.refusesUnlock). */
  readonly refusesUnlock: boolean;
  /** How many correct and how many refused passwords the drive has had (for tests). */
  passwordsAccepted = 0;
  passwordsRefused = 0;
  /**
   * The 16 bytes of the secure area the host asks for (a: area, b: sector, c: offset). Default: filler from the
   * address; the key sector's synthetic bytes can be plugged in here (sim's choice: the layout of the real areas
   * is not modelled).
   */
  blockSource: (a: number, b: number, c: number) => Uint8Array = (a, b, c) =>
    this.areas.get(a)?.(b, c) ?? defaultBlock(a, b, c);
  /** What blockSource reads for an area (a): the 16 bytes at sector b, offset c. An area with none gives filler. */
  readonly areas = new Map<number, (b: number, c: number) => Uint8Array>();
  /** The hashes page 0x23 answers by index (the profile's `hashes`; tests may set more). */
  readonly hashes = new Map<number, Uint8Array>();
  /** Called when a correct password unlocks the drive: its vendor side (SimPhat.unlock) takes the intro then. */
  onUnlock: (() => void) | null = null;
  /** The secure commands the drive has answered, for tests: the page and the three address bytes. */
  readonly secureLog: { page: number; a: number; b: number; c: number }[] = [];
  /** Page 0x24's command (SendSecurePage24Command) has been sent since the last power cycle (sim's choice: no effect). */
  page24Sent = false;

  /**
   * The drive's flash, for the DG-16D4S's bank dump (dumpCommand): the vendor side's SPI flash, which drive.ts plugs
   * in. Without one the dump is refused.
   */
  flashSource: (() => Uint8Array) | null = null;
  /** The dump commands answered, for tests: the flash offset each read. */
  readonly dumpLog: number[] = [];
  /** A copy of the flash's sector 0x3E000 as the first dump command found it (for tests: was the sector patched?). */
  sectorAtFirstDump: Uint8Array | null = null;

  /** The answer MODE SENSE gives for a page, set by the MODE SELECT before it. */
  private answers = new Map<number, Uint8Array>();

  constructor(options: SlimSecureOptions) {
    this.model = options.model;
    this.key = (options.key ?? (options.model === 'slim' ? SIM_SLIM_KEY : SIM_SLIM2_KEY)).slice();
    this.initiallyUnlocked = options.unlocked ?? false;
    this.refusesUnlock = options.refusesUnlock ?? false;
    options.hashes?.forEach((hash, index) => this.hashes.set(index, hash.slice(0, 16)));
    registerSlimAreas(this, options.image);
    this.unlocked = this.initiallyUnlocked;
  }

  private readonly initiallyUnlocked: boolean;

  /** Locked again; the secure channel forgets its answers. */
  powerCycle(): void {
    this.unlocked = this.initiallyUnlocked;
    this.page24Sent = false;
    this.answers.clear();
  }

  /** The password the drive wants, from its own INQUIRY data, as the host computes it. */
  expectedPassword(inquiry: Uint8Array): Uint8Array {
    const barcode = inquiry.subarray(96, 112);
    return this.model === 'slim' ? slimUnlockPassword(barcode) : slim2UnlockPassword(barcode);
  }

  /**
   * The drive's hash `index` (page 0x23, what MatchSlimDriveHashes compares): the MD5 of the key and the index
   * (sim's choice: the real ones are hashes of the drive's firmware areas).
   */
  hash(index: number): Uint8Array {
    const known = this.hashes.get(index & 0xff);
    if (known) return known.slice(0, 16);
    const data = new Uint8Array(17);
    data.set(this.key);
    data[16] = index & 0xff;
    return getDigestFromBuffer(data, 17);
  }

  /**
   * One command, or null when it is not the slim's own (the drive goes on with its other handlers). `inquiry` is
   * the drive's INQUIRY data (the unlock's password is computed from it); `otherSelect` takes the data of a
   * MODE SELECT whose page is not one of this module's (the phat's key challenge).
   */
  run(cdb: Uint8Array, inquiry: Uint8Array, otherSelect: (data: Uint8Array) => void): SlimCdbResult | null {
    switch (cdb[0]) {
      case 0xfd:
        if (cdb[1] === 0x0f && cdb[2] === 0x50 && cdb[3] === 0x4c && cdb[4] === 0x44 && cdb[5] === 0x53)
          return this.dumpCommand(cdb) ?? this.unlockPacket(cdb, inquiry);
        return null;
      case 0x55: {
        const length = (cdb[7] ?? 0) * 256 + (cdb[8] ?? 0);
        return {
          kind: 'out',
          length,
          done: (data) => {
            const page = (data[8] ?? 0) & 0x3f;
            if (page === 0x21 || page === 0x23 || page === 0x24) return this.secureSelect(page, data);
            if (page === 0x28) return this.keyChallenge(data);
            if (page === 0x3b && this.model === 'slim') return this.phatChallenge(data);
            if (page === 0x2b) return this.keyWrite(data);
            otherSelect(data);
          },
        };
      }
      case 0x5a: {
        const page = (cdb[2] ?? 0) & 0x3f;
        if (page === 0x25) return this.keyPage(cdb);
        if (page !== 0x21 && page !== 0x23 && page !== 0x28 && !(page === 0x3b && this.model === 'slim'))
          return null;
        // Sim's choice: a MODE SENSE of one of these pages without a MODE SENSE's MODE SELECT before it is refused.
        const answer = this.answers.get(page);
        if (!answer) return { kind: 'check', key: SENSE_ILLEGAL_REQUEST, asc: ASC_INVALID_FIELD_IN_CDB };
        return {
          kind: 'in',
          data: answer.slice(0, Math.min((cdb[7] ?? 0) * 256 + (cdb[8] ?? 0), answer.length)),
        };
      }
      default:
        return null;
    }
  }

  /**
   * MODE SENSE page 0x25 (ReadKeyFromModePage25): 26 bytes with the drive key at 10 (sim's choice, as the phat's in
   * drive.ts; nothing is measured).
   */
  private keyPage(cdb: Uint8Array): SlimCdbResult {
    const page = new Uint8Array(26);
    page.set(this.key, 10);
    return { kind: 'in', data: page.slice(0, Math.min((cdb[7] ?? 0) * 256 + (cdb[8] ?? 0), 26)) };
  }

  // ---- the unlock: FD 0F 'PLDS', byte 6 'w' (D4S) or 0 (D5S), 16 bytes of password out ----

  private unlockPacket(cdb: Uint8Array, inquiry: Uint8Array): SlimCdbResult {
    // Sim's choice: the other model's packet (byte 6) is an invalid command.
    const byte6 = this.model === 'slim' ? 0x77 : 0;
    if (this.refusesUnlock || cdb[6] !== byte6 || (cdb[8] ?? 0) !== 16)
      return { kind: 'check', key: SENSE_ILLEGAL_REQUEST, asc: ASC_INVALID_FIELD_IN_CDB };
    return {
      kind: 'out',
      length: 16,
      done: (data) => {
        if (same(data.slice(0, 16), this.expectedPassword(inquiry))) {
          this.unlocked = true;
          this.passwordsAccepted++;
          this.onUnlock?.();
          return;
        }
        // Sim's choice: a wrong password (the blank one of SendBlankSlimPassword included) locks the drive. The host
        // cannot see it: PioDataOut returns as soon as the last byte is sent, without reading the status, so the
        // command looks done (whatever a real drive's status says); the later vendor intro is what fails.
        this.unlocked = false;
        this.passwordsRefused++;
      },
    };
  }

  // ---- the DG-16D4S's bank dump (DumpSlimFlashBanks): FD 0F 'PLDS', byte 6 = bank * 16 + half * 8, 16 bytes out ----

  /**
   * DumpSlimFlashBanks' command: 16 zero bytes out, then 0x8000 bytes of flash in (8 blocks of 0x1000, from the flash
   * offset bank * 0x10000 + half * 0x8000). Byte 6 is never 'w' (the unlock's), which tells the two apart. Sim's
   * choices: the drive answers from the flash whatever its state (a real one does it only once the online-dump
   * patch is in sector 0x3E000: sectorAtFirstDump lets a test check what the sector held); a locked drive refuses it (which also
   * keeps the D5S's unlock packet, byte 6 = 0, refused by a D4S); the D5S has no such
   * command, and a byte 6 that is not a multiple of 8 below 64 is not one (null: the unlock's check refuses it).
   */
  private dumpCommand(cdb: Uint8Array): SlimCdbResult | null {
    const at = cdb[6] ?? 0;
    if (
      this.model !== 'slim' ||
      !this.unlocked ||
      at === 0x77 ||
      at >= 64 ||
      at % 8 !== 0 ||
      (cdb[8] ?? 0) !== 16
    )
      return null;
    const flash = this.flashSource?.();
    if (!flash) return { kind: 'check', key: SENSE_ILLEGAL_REQUEST, asc: ASC_INVALID_FIELD_IN_CDB };
    const offset = Math.floor(at / 16) * 0x10000 + ((at >> 3) & 1) * 0x8000;
    return {
      kind: 'out',
      length: 16,
      done: () => {
        this.dumpLog.push(offset);
        this.sectorAtFirstDump ??= flash.slice(0x3e000, 0x3f000);
        return flash.slice(offset, offset + 0x8000);
      },
    };
  }

  // ---- the secure channel ----

  /**
   * The host's 58-byte MODE SELECT (page in byte 8): block 1 must decrypt to JungleFlasher's constant and block 2 to
   * zeros, block 3 is the command. The answer to the MODE SENSE that follows is made here: page 0x21 for the
   * block read (command 4) and for page 0x24's command, page 0x23 for the hashes.
   */
  private secureSelect(page: number, data: Uint8Array): void {
    // A refused request leaves no answer: the MODE SENSE that follows fails (the host's "Stage 2 failed").
    this.answers.delete(page === 0x24 ? 0x21 : page);
    if (data.length < 58) return;
    const first = new Uint8Array(16);
    const second = new Uint8Array(16);
    const cmd = new Uint8Array(16);
    AesDecryptCbcBlock(SECURE_JUNGLE, SECURE_IV, data.subarray(10), first);
    AesDecryptCbcBlock(SECURE_JUNGLE, data.subarray(10), data.subarray(26), second);
    AesDecryptCbcBlock(SECURE_JUNGLE, data.subarray(26), data.subarray(42), cmd);
    if (!same(first, SECURE_JUNGLE) || !same(second, new Uint8Array(16))) return;
    let reply: Uint8Array;
    if (page === 0x21) {
      // ReadDriveBlockSecure: command 4, length 16 at 11; the area, sector and offset at 5, 6, 7.
      if (cmd[0] !== 4 || cmd[11] !== 16) return;
      this.secureLog.push({ page, a: cmd[5]!, b: cmd[6]!, c: cmd[7]! });
      reply = this.blockSource(cmd[5]!, cmd[6]!, cmd[7]!).slice(0, 16);
    } else if (page === 0x24) {
      // SendSecurePage24Command: length 16 at 13, 1 at 14; sim's choice: it only marks the channel, and its answer
      // (read from page 0x21) is 16 zero bytes.
      if (cmd[13] !== 16 || cmd[14] !== 1) return;
      this.secureLog.push({ page, a: cmd[5]!, b: cmd[6]!, c: cmd[7]! });
      this.page24Sent = true;
      reply = new Uint8Array(16);
      page = 0x21;
    } else {
      // ReadSecureModePage 0x23: 16 at 13 (b), the hash's index at 14 (c).
      if (cmd[13] !== 16) return;
      this.secureLog.push({ page, a: page, b: cmd[13]!, c: cmd[14]! });
      reply = this.hash(cmd[14]!);
    }
    this.answers.set(page, secureAnswer(page, reply));
  }

  // ---- the DG-16D5S's key challenge (page 0x28) and key write (page 0xAB) ----

  /**
   * VerifySlimDriveKey's MODE SELECT, 74 bytes: the IV at 42, two blocks encrypted with the session key (derived
   * from the drive's key and that IV) at 10 and 26, and at 58 the derived MAC. A drive that holds the key accepts
   * them and answers with JungleFlasher's constants under its own constant; otherwise (sim's choice) the MODE
   * SENSE answers zeros, which the host does not take.
   */
  private keyChallenge(data: Uint8Array): void {
    this.answers.delete(0x28);
    if (data.length < 74) return;
    const iv = data.slice(42, 58);
    const session = new Uint8Array(16);
    deriveSlimSessionKey(this.key, iv.slice(), session);
    const first = new Uint8Array(16);
    const second = new Uint8Array(16);
    AesDecryptCbcBlock(session, iv, data.subarray(10), first);
    AesDecryptCbcBlock(session, data.subarray(10), data.subarray(26), second);
    const mac = new Uint8Array(16);
    computeSlimAuthMac(SLIM_GENUINE, data.subarray(10), mac);
    const tail = new Uint8Array(16);
    deriveSlimSessionKey(session, mac, tail);
    const accepted =
      same(first, SECURE_JUNGLE) && same(second, SECURE_COMMADORE) && same(tail, data.slice(58, 74));
    const answer = new Uint8Array(58);
    if (accepted) {
      answer[1] = 56;
      answer[8] = 0x28;
      answer[9] = 48;
      AesEncryptCbcBlock(SECURE_JUNGLE, iv, new Uint8Array(16), answer.subarray(10));
      AesEncryptCbcBlock(SECURE_JUNGLE, answer.subarray(10), SECURE_COMMADORE, answer.subarray(26));
    }
    this.answers.set(0x28, answer);
  }

  /**
   * The DG-16D4S answers VerifyPhatDriveKey's challenge (page 0x3B, which VerifyDriveKey uses for every drive but a
   * DG-16D5S) as the phat does (sim's choice: SimPhat has no challenge for its slim model): two blocks under the drive
   * key and the IV at 42, answered with JungleFlasher's blocks if they decrypt to its constants, zeros otherwise.
   */
  private phatChallenge(data: Uint8Array): void {
    this.answers.delete(0x3b);
    if (data.length < 58) return;
    const iv = data.slice(42, 58);
    const first = new Uint8Array(16);
    const second = new Uint8Array(16);
    AesDecryptCbcBlock(this.key, iv, data.subarray(10), first);
    AesDecryptCbcBlock(this.key, data.subarray(10), data.subarray(26), second);
    const answer = new Uint8Array(58);
    answer[1] = 56;
    answer[8] = 0x3b;
    answer[9] = 48;
    if (same(first, SECURE_JUNGLE) && same(second, SECURE_COMMADORE)) {
      AesEncryptCbcBlock(SECURE_JUNGLE, iv, new Uint8Array(16), answer.subarray(10));
      AesEncryptCbcBlock(SECURE_JUNGLE, answer.subarray(10), SECURE_COMMADORE, answer.subarray(26));
      answer.set(iv, 42);
    }
    this.answers.set(0x3b, answer);
  }

  /**
   * WriteDriveKeySlim2's MODE SELECT: 26 bytes, page 0xAB (0x2B with the saved-pages bit) with length 0x10 at 9, the
   * key at 10. Sim's choice: the drive takes it and its key is the new one.
   */
  private keyWrite(data: Uint8Array): void {
    if (data.length !== 26 || data[9] !== 0x10) return;
    this.key = data.slice(10, 26);
  }
}

/**
 * The 58-byte MODE SENSE answer carrying `reply`, built backwards from how the host decrypts it
 * (ReadDriveBlockSecure): block 1 is the constant, and blocks 2 and 3 chain so that the plain block 5 is `reply`.
 */
function secureAnswer(page: number, reply: Uint8Array): Uint8Array {
  const answer = new Uint8Array(58);
  const ff = new Uint8Array(16).fill(0xff);
  answer[1] = 56;
  answer[8] = page;
  answer[9] = 48;
  const plain48 = new Uint8Array(16);
  AesEncryptCbcBlock(SECURE_JUNGLE, IV0, reply, plain48); // host: plain64 = Dec(plain48) = reply
  const mixed = plain48.map((b, i) => b ^ ff[i]!);
  const plain16 = new Uint8Array(16);
  AesEncryptCbcBlock(SECURE_JUNGLE, IV0, mixed, plain16); // host: plain48 = Dec(plain16) ^ ff
  AesEncryptCbcBlock(SECURE_JUNGLE, SECURE_IV, SECURE_JUNGLE, answer.subarray(10));
  AesEncryptCbcBlock(SECURE_JUNGLE, answer.subarray(10), plain16, answer.subarray(26));
  // Block 3: plain32 is zeros (sim's choice; the host does not use it).
  AesEncryptCbcBlock(SECURE_JUNGLE, answer.subarray(26), new Uint8Array(16), answer.subarray(42));
  return answer;
}

/** The filler an area without its own source answers (sim's choice): drive.ts falls back to it too. */
export function defaultBlock(a: number, b: number, c: number): Uint8Array {
  const block = new Uint8Array(16);
  for (let i = 0; i < 16; i++) block[i] = (a * 0x40 + b * 0x11 + c + i) & 0xff;
  return block;
}
