// @vitest-environment happy-dom
//
// Research probe, not a regression test: experiments on a stock DG-16D5S (the user's 1532 PCB), for the question
// "can it be put in vendor mode, or its firmware read out". It runs only when asked
// (JF_HW_D5S_PROBE=<experiments, comma separated>), with the X360USB PRO, the CK3i and the drive's PCB attached.
// docs/D5S-RESEARCH.md has what it found.
//
// Every run: Kit Functions on (the CK3i powers the drive), the drive identified as a DG-16D5S, the experiments, a
// CK3i power cycle, Kit Functions off (stop()).
//
// The experiments (each is read-only unless it says otherwise):
//   info     INQUIRY, INQUIRY page C0, IDENTIFY PACKET DEVICE, REQUEST SENSE, every MODE SENSE page.
//   opcodes  every packet opcode once with a zeroed command block (JF_HW_D5S_OPS=lo-hi): what the firmware knows.
//            JF_HW_D5S_OPS_AUTH=1 runs the key challenge before each one.
//   auth     the D5S's key challenge (MODE SELECT / SENSE page 28) with the console's key.
//   dram     page 21 command 4, the DRAM read, over JF_HW_D5S_DRAM=start-end (hex; default 0-40000), saved.
//   dramlen  what the DRAM read does with other lengths and with addresses around its bounds.
//   hash     page 23 (the drive's hashes): JungleFlasher's sixteen, then other parameters.
//   hashmap  page 23's parameters: which command bytes change the answer, which values are accepted.
//   p24      page 24 with JungleFlasher's parameters, and DRAM 1000-1FFF before and after it.
//   intro    the vendor intro as the console's updater sends it (DEVICE RESET, then 8D with LBA low 79). In the
//            vendor mode (status 72) it goes on to the buffer, RDID, RDSR and one READ of 256 bytes.
//   unlock   FD 0F 'PLDS' with a password, then the intro, for each candidate of JF_HW_D5S_UNLOCK_FILE (a JSON
//            list kept outside the repository), with a power cycle between candidates.
//   intros   8D and 89 with every LBA low value, then every other ATA command code with LBA low 79 and D9.
//   pairs    intros by name (JF_HW_D5S_PAIRS=cmd/lba,...), with the registers the Lizard's firmware sets.
//   early    the intro every few milliseconds from the moment the CK3i switches the drive on.
//   matrix   every ATA command code with every LBA low value (JF_HW_D5S_MATRIX=lo-hi). Not read-only by
//            construction (a hidden command need not be an intro): only when the user asks for it.
//   selbase  MODE SELECT's answers to things that change nothing (a page that does not exist, page 01 with its
//            own values, the DRAM read with the page code's top bit set): what a refusal of page 2B means.
//   setkey   WRITES (and only with JF_HW_D5S_WRITE=1, when the user asks for that run): MODE SELECT page 2B
//            with the board's own key, as JungleFlasher's WriteDriveKeySlim2 sends it; the key challenge,
//            pages 25 and 2B and the key store in DRAM before, after, and after a power cycle.
// JF_HW_D5S_QUICK=1 skips the long waits for a drive that does not answer. The run fails at once, saying so,
// while something else (the JungleFlasherWeb page in Chrome) holds the adapter.
//
// Results go to JF_HW_D5S_OUT (default tests/firmware/slim-d5s/probe, git-ignored) as probe-<time>.json and
// probe-progress.log, and what is read from the drive as .bin files there; the console gets lengths, counts and
// hashes, never the bytes (a serial, a key or a dump may be among them).

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Form1 } from '../../src/app/index';
import {
  AtaContext,
  AtapiPacket,
  InitAtaContext,
  PioDataIn,
  PioDataOut,
  ReadReg8,
  UsbReadBlock2,
  WriteReg8,
  type Ref,
} from '../../src/ata/ata';
import { AesDecryptCbcBlock, AesEncryptCbcBlock } from '../../src/crypto/aes';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { SECURE_IV, SECURE_JUNGLE, SLIM2_UNLOCK_KEY, SLIM_UNLOCK_KEY } from '../../src/crypto/slim';
import { PortioQuery98 } from '../../src/usb/pl2303';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  BRING_UP_MS,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  assertOpenable,
  bringDriveUp,
  delay,
  driveIdentified,
  driveLabels,
  selectCk3i,
  startHardwareForm,
  titleWithSkip,
  waitForDrive,
  type HardwareForm,
} from './support';

const wanted = (process.env['JF_HW_D5S_PROBE'] ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const exportsDir = join(process.cwd(), 'tests', 'firmware', 'slim-d5s');
const quick = process.env['JF_HW_D5S_QUICK'] === '1';
const outFolder = process.env['JF_HW_D5S_OUT'] ?? join(exportsDir, 'probe');
const keyFile = existsSync(exportsDir)
  ? readdirSync(exportsDir).find((f) => f.toLowerCase() === 'key.bin')
  : undefined;
const adapter = await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const skipReason =
  wanted.length === 0
    ? 'set JF_HW_D5S_PROBE to the experiments to run'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : !keyFile
          ? `Key.bin is not in ${exportsDir}`
          : null;

const hx = (n: number, digits = 2): string =>
  n < 0 ? '--' : n.toString(16).toUpperCase().padStart(digits, '0');
const hexs = (bytes: Iterable<number>): string => [...bytes].map((b) => hx(b)).join(' ');
const md5 = (bytes: Uint8Array): string => getHashFromBuffer(bytes, bytes.length);

/** What a block of drive data looks like, without its bytes. */
function describeBytes(bytes: Uint8Array): string {
  const zero = bytes.filter((b) => b === 0).length;
  const ff = bytes.filter((b) => b === 0xff).length;
  const kind = zero === bytes.length ? 'all 00' : ff === bytes.length ? 'all FF' : 'data';
  return `${bytes.length} bytes, ${kind} (00 x${zero}, FF x${ff}), md5 ${md5(bytes).slice(0, 8)}`;
}

interface PacketResult {
  /** The command completed without CHECK CONDITION. */
  ok: boolean;
  status: number;
  error: number;
  /** Data received (data-in commands). */
  data: Uint8Array;
  /** 'in', 'out' or '' (no data phase seen); 'out?' when the drive asked for data the caller had none for. */
  phase: string;
  /** Sense key / ASC / ASCQ after a CHECK CONDITION, as "k/aa/qq". */
  sense: string;
  timedOut: boolean;
}

describe.skipIf(skipReason !== null)(titleWithSkip('DG-16D5S probe', skipReason), () => {
  let hw: HardwareForm;
  let form: Form1;
  let port = 0;
  let drv = 0;
  let dev = 0;
  let key = new Uint8Array(16);
  const results: Record<string, unknown> = {};
  const lines: string[] = [];
  const note = (text: string): void => {
    lines.push(text);
    console.log('[d5s] ' + text);
    // Kept as it goes, so a run that hangs still leaves what it found.
    appendFileSync(join(outFolder, 'probe-progress.log'), text + '\n');
  };
  const save = (name: string, bytes: Uint8Array): void => {
    writeFileSync(join(outFolder, name), bytes);
  };

  const op = async <T>(fn: () => Promise<T>): Promise<T> => {
    let value!: T;
    await form.runOperation(async () => {
      value = await fn();
    });
    return value;
  };

  const ctx = new AtaContext();
  const taskFile = async (): Promise<string> =>
    `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(
      await ReadReg8(port + 2),
    )} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))} dev=${hx(
      await ReadReg8(port + 6),
    )}`;
  /** Waits until BSY is clear (at most ms); the status, or -1. */
  const waitNotBusy = async (ms: number): Promise<number> => {
    const start = performance.now();
    for (;;) {
      const st = await ReadReg8(port + 7);
      if ((st & 0x80) === 0) return st;
      if (performance.now() - start > ms) return -1;
    }
  };

  /**
   * One packet command, without the 50 ms JungleFlasher sleeps before each data phase: PACKET and the command
   * block, the data phase the drive asks for, the final status, and REQUEST SENSE after a CHECK CONDITION.
   */
  const packetRaw = async (
    cdb: ArrayLike<number>,
    opts: { in?: number; out?: Uint8Array; timeout?: number } = {},
  ): Promise<PacketResult> => {
    const r: PacketResult = {
      ok: false,
      status: 0,
      error: 0,
      data: new Uint8Array(0),
      phase: '',
      sense: '',
      timedOut: false,
    };
    const block = new Uint8Array(12);
    block.set(Array.from(cdb).slice(0, 12));
    InitAtaContext(ctx, port, 0, 1, opts.timeout ?? 5000);
    const done: Ref = { value: 0 };
    const failed = await AtapiPacket(block, 12, dev, 0x200, ctx);
    if (failed) {
      r.status = ctx.result.status;
      r.error = ctx.result.error;
      r.timedOut = ctx.result.code === 2;
      return r;
    }
    let st = ctx.result.status;
    if (st & 0x08) {
      const reason = await ReadReg8(port + 2);
      if (reason & 2) {
        r.phase = 'in';
        const want = opts.in ?? 0x10000;
        const buf = new Uint8Array(want + 0x400);
        await PioDataIn(buf, done, want, 0, ctx);
        r.data = buf.slice(0, done.value);
      } else if (opts.out) {
        r.phase = 'out';
        await PioDataOut(opts.out, done, opts.out.length, 0, ctx);
      } else {
        // The drive wants data and there is none to give: say so and let the caller reset it.
        r.phase = 'out?';
        r.status = st;
        return r;
      }
      st = await waitNotBusy(opts.timeout ?? 5000);
      // More data than was asked for: drained, so the next command starts clean.
      for (let n = 0; st >= 0 && st & 0x08 && n < 4096; n++) {
        await UsbReadBlock2(new Uint8Array(64), 2);
        st = await ReadReg8(port + 7);
      }
    }
    if (st < 0) {
      r.timedOut = true;
      return r;
    }
    r.status = st;
    r.error = st & 1 ? await ReadReg8(port + 1) : 0;
    r.ok = (st & 0x21) === 0;
    return r;
  };
  const requestSense = async (): Promise<string> => {
    const r = await packetRaw([0x03, 0, 0, 0, 18, 0], { in: 18 });
    if (r.data.length < 14) return `no sense data (st=${hx(r.status)})`;
    return `${hx(r.data[2]! & 0x0f, 1)}/${hx(r.data[12]!)}/${hx(r.data[13]!)}`;
  };
  const packet = async (
    cdb: ArrayLike<number>,
    opts: { in?: number; out?: Uint8Array; timeout?: number } = {},
  ): Promise<PacketResult> => {
    const r = await packetRaw(cdb, opts);
    if (!r.ok && !r.timedOut && r.phase !== 'out?') r.sense = await requestSense();
    return r;
  };
  const deviceReset = async (): Promise<string> => {
    await WriteReg8(port + 6, drv);
    await WriteReg8(port + 7, 0x08);
    await delay(50);
    await waitNotBusy(3000);
    return taskFile();
  };

  // ---------------------------------------------------------------------------------------------------
  // The secure channel, as JungleFlasher's secureExchange does it (app/slimsecure.ts), with the parts kept apart.

  interface SecureResult {
    /** '' or which step failed. */
    failed: string;
    /** The answer's 16 data bytes. */
    data: Uint8Array;
    /** The three decrypted blocks of the answer. */
    plain: Uint8Array;
  }
  const secure = async (page: number, cmd: ArrayLike<number>, readPage: number): Promise<SecureResult> => {
    const zero = new Uint8Array(16);
    const ff = new Uint8Array(16).fill(0xff);
    const req = new Uint8Array(58);
    req[1] = 56;
    req[8] = page;
    req[9] = 48;
    AesEncryptCbcBlock(SECURE_JUNGLE, SECURE_IV, SECURE_JUNGLE, req.subarray(10));
    AesEncryptCbcBlock(SECURE_JUNGLE, req.subarray(10), zero, req.subarray(26));
    AesEncryptCbcBlock(SECURE_JUNGLE, req.subarray(26), Uint8Array.from(cmd), req.subarray(42));
    const result: SecureResult = { failed: '', data: new Uint8Array(16), plain: new Uint8Array(48) };
    const sel = await packet([0x55, 0, 0, 0, 0, 0, 0, 0, 58, 0], { out: req });
    if (!sel.ok) {
      result.failed = `MODE SELECT ${hx(page)}: st=${hx(sel.status)} sense ${sel.sense}`;
      return result;
    }
    const sen = await packet([0x5a, 0, readPage, 0, 0, 0, 0, 0, 58, 0], { in: 58 });
    if (!sen.ok || sen.data.length < 58) {
      result.failed = `MODE SENSE ${hx(readPage)}: st=${hx(sen.status)} sense ${sen.sense} (${sen.data.length} bytes)`;
      return result;
    }
    const resp = sen.data;
    AesDecryptCbcBlock(SECURE_JUNGLE, SECURE_IV, resp.subarray(10), result.plain);
    AesDecryptCbcBlock(SECURE_JUNGLE, resp.subarray(10), resp.subarray(26), result.plain.subarray(16));
    AesDecryptCbcBlock(SECURE_JUNGLE, resp.subarray(26), resp.subarray(42), result.plain.subarray(32));
    const mid = new Uint8Array(16);
    AesDecryptCbcBlock(SECURE_JUNGLE, ff, result.plain.subarray(16), mid);
    AesDecryptCbcBlock(SECURE_JUNGLE, zero, mid, result.data);
    if (!result.plain.subarray(0, 16).every((b, i) => b === SECURE_JUNGLE[i])) {
      result.failed = 'the answer does not decrypt to the session constant';
    }
    return result;
  };
  const dramCmd = (addr: number, length = 16): number[] => [
    4,
    0,
    0,
    0,
    (addr >>> 24) & 0xff,
    (addr >>> 16) & 0xff,
    (addr >>> 8) & 0xff,
    addr & 0xff,
    0,
    0,
    0,
    length,
    0,
    0,
    0,
    0,
  ];
  const dramRead = (addr: number): Promise<SecureResult> => secure(0x21, dramCmd(addr), 0x21);
  const authenticate = async (): Promise<boolean> => {
    const ok = (await form.VerifySlimDriveKey(key)) === 1;
    return ok;
  };

  // ---------------------------------------------------------------------------------------------------
  // The vendor mode, as the console's own updater enters it (systemupdate2pre.xex, class Z2, parameter block
  // 8D BE 1F 52 91 C2 79): DEVICE RESET, then 8D with LBA low 79. The status is 72 in vendor mode (the "ready"
  // status of every later command) and 51 when the drive refuses. Everything here is read-only: the flash
  // commands sent are RDID (9F), REMS (90), RDSR (05) and READ (03).

  const READY = 0x72;
  /** Set once a vendor command does not come back to READY: nothing more is sent after that. */
  let vendorDead = '';
  /**
   * One vendor command on the registers, in JungleFlasher's order (WriteSlim2VendorByte, ReadSlim2VendorByte,
   * ExecSlim2SpiCommand), with a bounded wait for the ready status instead of its 0x50000 polls.
   */
  const vendorCmd = async (cmd: number, regs: [reg: number, value: number][]): Promise<boolean> => {
    if (vendorDead) return false;
    await WriteReg8(port + 6, drv);
    for (const [reg, value] of regs) await WriteReg8(port + reg, value & 0xff);
    await WriteReg8(port + 7, cmd);
    await WriteReg8(port + 6, drv);
    const start = performance.now();
    for (;;) {
      const st = await ReadReg8(port + 7);
      if (st === READY) return true;
      if (performance.now() - start > 1500) {
        vendorDead = `command ${hx(cmd)} left ${await taskFile()}`;
        note(`  vendor command timed out: ${vendorDead}`);
        return false;
      }
    }
  };
  const vendorWrite = (addr: number, value: number): Promise<boolean> =>
    vendorCmd(0x52, [
      [4, addr],
      [5, addr >> 8],
      [3, value],
    ]);
  const vendorRead = async (addr: number): Promise<number> =>
    (await vendorCmd(0x1f, [
      [4, addr],
      [5, addr >> 8],
    ]))
      ? await ReadReg8(port + 3)
      : -1;
  /** One flash command: `out` at buffer 0.., the SPI exec, `read` bytes back from the buffer after them. */
  const spi = async (out: number[], read: number): Promise<number[]> => {
    for (let i = 0; i < out.length; i++) {
      if (!(await vendorWrite(i, out[i]!))) return [];
    }
    const sent = await vendorCmd(0xc2, [
      [1, out.length],
      [2, out.length >> 8],
      [3, 0],
      [4, read],
      [5, read >> 8],
    ]);
    if (!sent) return [];
    const data: number[] = [];
    for (let i = 0; i < read; i++) {
      const b = await vendorRead(out.length + i);
      if (b < 0) return [];
      data.push(b);
    }
    return data;
  };
  const enterVendor = async (rec: (k: string, v: string) => void): Promise<boolean> => {
    rec('task file before', await taskFile());
    rec('DEVICE RESET', await deviceReset());
    await WriteReg8(port + 6, drv);
    await WriteReg8(port + 3, 0x79);
    await WriteReg8(port + 7, 0x8d);
    await delay(2);
    await WriteReg8(port + 6, drv);
    const st = await waitNotBusy(2000);
    rec('intro (8D, LBA low 79)', `st=${hx(st)} | ${await taskFile()}`);
    if (st !== READY) {
      rec('vendor mode', st === 0x51 ? 'refused (51)' : 'not entered');
      rec('REQUEST SENSE after it', await requestSense());
      const inq = await packet([0x12, 0, 0, 0, 36, 0], { in: 36 });
      rec('INQUIRY afterwards', inq.ok ? `ok, ${inq.data.length} bytes` : `failed ${inq.sense}`);
      return false;
    }
    rec('vendor mode', 'ENTERED (72)');
    vendorDead = '';
    // The buffer may hold the drive key (the D4S's does), so it is saved and described, never printed.
    const buffer = new Uint8Array(512);
    let bad = 0;
    for (let i = 0; i < 512 && !vendorDead; i++) {
      const b = await vendorRead(i);
      if (b < 0) bad++;
      buffer[i] = b & 0xff;
    }
    save('vendor-buffer.bin', buffer);
    rec('vendor buffer 000-1FF', `${describeBytes(buffer)}, ${bad} reads failed`);
    rec('RDID (9F)', hexs(await spi([0x9f], 3)) || 'failed');
    rec('REMS (90 00 00 00)', hexs(await spi([0x90, 0, 0, 0], 2)) || 'failed');
    rec('RDSR (05)', hexs(await spi([0x05], 1)) || 'failed');
    const page = await spi([0x03, 0, 0, 0], 256);
    if (page.length === 256) {
      const bytes = Uint8Array.from(page.map((b) => b & 0xff));
      save('flash-000000.bin', bytes);
      rec('READ 000000, 256 bytes', `${describeBytes(bytes)}; starts ${hexs(bytes.subarray(0, 16))}`);
    } else rec('READ 000000', 'failed');
    return true;
  };

  const experiments: Record<string, () => Promise<void>> = {
    async info() {
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const inq = await packet([0x12, 0, 0, 0, 36, 0], { in: 36 });
      const text = (b: Uint8Array, from: number, to: number): string =>
        String.fromCharCode(...b.subarray(from, to)).replace(/[^ -~]/g, '.');
      rec(
        'INQUIRY',
        inq.ok
          ? `"${text(inq.data, 8, 16)}" "${text(inq.data, 16, 32)}" "${text(inq.data, 32, 36)}" (bytes 0-7: ${hexs(
              inq.data.subarray(0, 8),
            )})`
          : `failed ${inq.sense}`,
      );
      const inqC0 = await packet([0x12, 0, 0, 0, 116, 0xc0], { in: 116 });
      if (inqC0.ok) {
        save('inquiry-c0.bin', inqC0.data);
        const tail = inqC0.data.subarray(36, 96);
        rec(
          'INQUIRY C0',
          `${inqC0.data.length} bytes; 36-95: "${text(tail, 0, tail.length)}"; 96-115 (the barcode): ${
            inqC0.data.subarray(96, 116).filter((b) => b !== 0x20).length
          } non-space bytes`,
        );
      } else rec('INQUIRY C0', `failed ${inqC0.sense}`);
      // IDENTIFY PACKET DEVICE, on the registers.
      await WriteReg8(port + 6, drv);
      await WriteReg8(port + 7, 0xa1);
      await delay(5);
      const st = await waitNotBusy(3000);
      if (st >= 0 && st & 0x08) {
        const id = new Uint8Array(512);
        for (let i = 0; i < 8; i++) {
          const block = new Uint8Array(64);
          await UsbReadBlock2(block, 64);
          id.set(block, i * 64);
        }
        save('identify.bin', id);
        const words = (from: number, to: number): string => {
          let s = '';
          for (let w = from; w <= to; w++) s += String.fromCharCode(id[w * 2 + 1]!, id[w * 2]!);
          return s.replace(/[^ -~]/g, '.');
        };
        rec(
          'IDENTIFY PACKET DEVICE',
          `word 0 ${hx(id[1]!)}${hx(id[0]!)}, firmware "${words(23, 26)}", model "${words(27, 46)}", words 49-50 ${hx(
            id[99]!,
          )}${hx(id[98]!)} ${hx(id[101]!)}${hx(id[100]!)}, md5 ${md5(id).slice(0, 8)}`,
        );
      } else rec('IDENTIFY PACKET DEVICE', `no data (${await taskFile()})`);
      rec('REQUEST SENSE', await requestSense());
      // Every mode page, current values, 255 bytes asked for.
      const pages: Record<string, string> = {};
      const all: number[] = [];
      for (let page = 0; page < 0x40; page++) {
        const m = await packet([0x5a, 0, page, 0, 0, 0, 0, 0, 0xff, 0], { in: 0xff });
        if (m.ok && m.data.length > 0) {
          pages[hx(page)] = describeBytes(m.data) + `; header ${hexs(m.data.subarray(0, 10))}`;
          all.push(page, m.data.length, ...m.data);
        } else pages[hx(page)] = `refused ${m.sense}${m.timedOut ? ' (timed out)' : ''}`;
      }
      save('mode-pages.bin', Uint8Array.from(all));
      const refusals = new Map<string, string[]>();
      for (const [p, v] of Object.entries(pages)) {
        if (v.startsWith('refused')) {
          const list = refusals.get(v) ?? [];
          list.push(p);
          refusals.set(v, list);
        } else note(`  MODE SENSE ${p}: ${v}`);
      }
      for (const [v, list] of refusals) note(`  MODE SENSE ${v}: pages ${list.join(' ')}`);
      results['info'] = { ...r, pages };
    },

    async opcodes() {
      const [lo, hi] = (process.env['JF_HW_D5S_OPS'] ?? '00-FF').split('-').map((x) => parseInt(x, 16)) as [
        number,
        number,
      ];
      const r: Record<string, string> = {};
      const groups = new Map<string, string[]>();
      // JF_HW_D5S_OPS_AUTH=1: the page 28 key challenge before every opcode, so each one meets a drive that has
      // just verified the console's key; after it, one DRAM read without a new challenge says whether the
      // secure session outlived that opcode.
      const withAuth = process.env['JF_HW_D5S_OPS_AUTH'] === '1';
      let authFailed = 0;
      let sessionKept = 0;
      let sessionLost = 0;
      for (let code = lo; code <= hi; code++) {
        // Left out: MODE SELECT (55, 15: nothing to send), and the packets with a meaning of their own here.
        if (code === 0x55 || code === 0x15) continue;
        if (withAuth && !(await authenticate())) authFailed++;
        const cdb = new Uint8Array(12);
        cdb[0] = code;
        const p = await packetRaw(cdb, { in: 0x800, timeout: 3000 });
        let what: string;
        if (p.timedOut) {
          what = `TIMED OUT (${await taskFile()})`;
          note(`  ${hx(code)}: ${what}; device reset -> ${await deviceReset()}`);
        } else if (p.phase === 'out?') {
          what = `wants data-out (${await taskFile()})`;
          note(`  ${hx(code)}: ${what}; device reset -> ${await deviceReset()}`);
        } else if (p.ok) {
          what = p.phase === 'in' ? `ok, ${p.data.length} bytes in` : 'ok, no data';
        } else {
          what = `refused ${await requestSense()}`;
        }
        r[hx(code)] = what;
        const list = groups.get(what) ?? [];
        list.push(hx(code));
        groups.set(what, list);
        if (withAuth) {
          if ((await dramRead(0x2b400)).failed) sessionLost++;
          else sessionKept++;
        }
      }
      for (const [what, list] of groups) note(`  ${what}: ${list.join(' ')}`);
      if (withAuth) {
        note(`  key challenge before each: ${authFailed} failed`);
        note(`  secure session after the opcode: kept ${sessionKept}, lost ${sessionLost}`);
      }
      results['opcodes'] = r;
    },

    async auth() {
      const start = performance.now();
      const ok = await authenticate();
      note(
        `  page 28 key challenge: ${ok ? 'the drive verified the key' : 'FAILED'} (${Math.round(performance.now() - start)} ms)`,
      );
      results['auth'] = ok;
      expect(ok, 'the drive verifies the console key').toBe(true);
    },

    async dram() {
      const [from, to] = (process.env['JF_HW_D5S_DRAM'] ?? '0-40000')
        .split('-')
        .map((x) => parseInt(x, 16)) as [number, number];
      const r: Record<string, unknown> = {};
      if (!(await authenticate())) {
        note('  the key challenge failed: no secure channel');
        return;
      }
      const image = new Uint8Array(to - from);
      const good = new Uint8Array((to - from) >> 4);
      let failures = 0;
      let consecutive = 0;
      let firstFailure = '';
      const start = performance.now();
      let lastNote = start;
      for (let addr = from; addr < to; addr += 16) {
        let res = await dramRead(addr);
        if (res.failed) {
          // Once more, after a new key challenge: a session may have been dropped.
          await authenticate();
          res = await dramRead(addr);
        }
        if (res.failed) {
          failures++;
          consecutive++;
          if (!firstFailure) firstFailure = `${hx(addr, 6)}: ${res.failed}`;
          if (consecutive === 1) note(`  read failed at ${hx(addr, 6)}: ${res.failed}`);
          if (consecutive >= 4) {
            note(`  four failures in a row: stopping at ${hx(addr, 6)}`);
            r['stoppedAt'] = hx(addr, 6);
            break;
          }
        } else {
          consecutive = 0;
          image.set(res.data, addr - from);
          good[(addr - from) >> 4] = 1;
        }
        if (performance.now() - lastNote > 30_000) {
          lastNote = performance.now();
          note(`  at ${hx(addr, 6)} after ${Math.round((lastNote - start) / 1000)} s, ${failures} failures`);
          save(`dram-${hx(from, 6)}-${hx(to, 6)}.partial.bin`, image);
        }
      }
      const ms = Math.round(performance.now() - start);
      const blocks = good.reduce((a, b) => a + b, 0);
      save(`dram-${hx(from, 6)}-${hx(to, 6)}.bin`, image);
      save(`dram-${hx(from, 6)}-${hx(to, 6)}.map.bin`, good);
      r['range'] = `${hx(from, 6)}-${hx(to, 6)}`;
      r['blocksRead'] = blocks;
      r['failures'] = failures;
      r['firstFailure'] = firstFailure;
      r['ms'] = ms;
      r['md5'] = md5(image);
      note(`  ${blocks} blocks read, ${failures} failed, ${ms} ms; ${describeBytes(image)}`);
      results['dram'] = r;
    },

    async dramlen() {
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      if (!(await authenticate())) {
        note('  the key challenge failed');
        return;
      }
      const ref = await dramRead(0x2b460);
      rec('reference 02B460 len 16', ref.failed || `ok, md5 ${md5(ref.data).slice(0, 8)}`);
      // How many of the 16 bytes equal the reference read, per length: what a length below or above 16 does.
      for (const len of [0, 1, 2, 4, 8, 15, 17, 32, 64, 128, 255]) {
        const res = await secure(0x21, dramCmd(0x2b460, len), 0x21);
        const same = res.data.filter((b, i) => b === ref.data[i]).length;
        rec(
          `02B460 len ${len}`,
          res.failed ||
            `ok, ${same} of 16 bytes as the reference, block 3 md5 ${md5(res.plain.subarray(32, 48)).slice(0, 8)}`,
        );
      }
      // Commands other than 4 at the same address.
      for (const c of [0, 1, 2, 3, 5, 6, 7, 8, 0x10, 0x80, 0xff]) {
        const cmd = dramCmd(0x2b460);
        cmd[0] = c;
        const res = await secure(0x21, cmd, 0x21);
        const same = res.data.filter((b, i) => b === ref.data[i]).length;
        rec(
          `command ${hx(c)} at 02B460`,
          res.failed || `ok, ${same} of 16 as the reference, ${describeBytes(res.data)}`,
        );
      }
      // Addresses around the D4S's bound and beyond.
      for (const addr of [
        0x31af0, 0x31b00, 0x32000, 0x3fff0, 0x40000, 0x7fff0, 0x80000, 0x100000, 0x1000000, 0x10000000,
        0x80000000, 0xfffffff0,
      ]) {
        const res = await dramRead(addr);
        rec(`address ${hx(addr, 8)}`, res.failed || `ok, ${describeBytes(res.data)}`);
      }
      results['dramlen'] = r;
    },

    async hash() {
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      if (!(await authenticate())) {
        note('  the key challenge failed');
        return;
      }
      const ask = async (cmd: number[]): Promise<SecureResult> => secure(0x23, cmd, 0x23);
      const all: number[] = [];
      // JungleFlasher's sixteen: command bytes 13 = 16, 14 = 0..15. The hashes are of the firmware, not of this
      // drive's data, so their first bytes are printed (JungleFlasher's tables hold the D4S's in full).
      for (let i = 0; i < 16; i++) {
        const cmd = new Array<number>(16).fill(0);
        cmd[13] = 16;
        cmd[14] = i;
        const res = await ask(cmd);
        if (res.failed) {
          rec(`hash 16/${i}`, res.failed);
          if (i === 0) break;
        } else {
          all.push(...res.data);
          rec(`hash 16/${i}`, hexs(res.data));
        }
      }
      save('hashes-16.bin', Uint8Array.from(all));
      // The same request twice: is the hash salted per request or per session?
      const again = new Array<number>(16).fill(0);
      again[13] = 16;
      const a1 = await ask(again);
      await authenticate();
      const a2 = await ask(again);
      rec(
        'hash 16/0 again, and after a new key challenge',
        `${a1.failed || hexs(a1.data)} | ${a2.failed || hexs(a2.data)}`,
      );
      results['hash'] = r;
    },

    async hashmap() {
      // Page 23's parameters, found by trying them: which command bytes change the answer, and which values of
      // bytes 13 and 14 are accepted. Answers are compared by their MD5's first bytes.
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      if (!(await authenticate())) {
        note('  the key challenge failed');
        return;
      }
      const ask = async (cmd: number[]): Promise<string> => {
        const res = await secure(0x23, cmd, 0x23);
        if (res.failed) return res.failed.includes('MODE SELECT') ? 'refused' : res.failed;
        return md5(res.data).slice(0, 8);
      };
      const base = (): number[] => {
        const cmd = new Array<number>(16).fill(0);
        cmd[13] = 16;
        return cmd;
      };
      const h0 = await ask(base());
      rec('baseline (13 = 16, 14 = 0)', h0);
      // Which other bytes matter.
      const byByte: string[] = [];
      for (let p = 0; p < 16; p++) {
        if (p === 13 || p === 14) continue;
        const one = base();
        one[p] = 1;
        const ff = base();
        ff[p] = 0xff;
        const a = await ask(one);
        const b = await ask(ff);
        byByte.push(`${p}: ${a === h0 ? 'same' : a} / ${b === h0 ? 'same' : b}`);
      }
      rec('each other byte set to 01 / FF', byByte.join('; '));
      // Byte 13 with byte 14 = 0, and byte 14 with byte 13 = 16: runs of equal answers are folded.
      const sweep = async (label: string, make: (v: number) => number[]): Promise<void> => {
        const out: string[] = [];
        let runStart = 0;
        let runValue = '';
        const distinct = new Set<string>();
        for (let v = 0; v <= 0x100; v++) {
          const a = v === 0x100 ? '\u0000end' : await ask(make(v));
          if (v < 0x100) distinct.add(a);
          if (a !== runValue) {
            if (v > 0)
              out.push(
                runStart === v - 1
                  ? `${hx(runStart)}=${runValue}`
                  : `${hx(runStart)}-${hx(v - 1)}=${runValue}`,
              );
            runStart = v;
            runValue = a;
          }
        }
        rec(label, `${distinct.size} distinct answers; ${out.join(' ')}`);
      };
      await sweep('byte 13 = 00..FF (14 = 0)', (v) => {
        const cmd = base();
        cmd[13] = v;
        return cmd;
      });
      await sweep('byte 14 = 00..FF (13 = 16)', (v) => {
        const cmd = base();
        cmd[14] = v;
        return cmd;
      });
      results['hashmap'] = r;
    },

    async p24() {
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      if (!(await authenticate())) {
        note('  the key challenge failed');
        return;
      }
      const sector = async (): Promise<Uint8Array | string> => {
        const out = new Uint8Array(0x1000);
        for (let a = 0; a < 0x1000; a += 16) {
          const res = await dramRead(0x1000 + a);
          if (res.failed) return `${hx(0x1000 + a, 6)}: ${res.failed}`;
          out.set(res.data, a);
        }
        return out;
      };
      const before = await sector();
      if (typeof before === 'string') rec('DRAM 1000-1FFF before', before);
      else {
        save('dram-1000-before-p24.bin', before);
        rec('DRAM 1000-1FFF before', describeBytes(before));
      }
      const cmd = new Array<number>(16).fill(0);
      cmd[13] = 16;
      cmd[14] = 1;
      const res = await secure(0x24, cmd, 0x21);
      rec('page 24 (13 = 16, 14 = 1), answer on page 21', res.failed || `ok, ${describeBytes(res.data)}`);
      const after = await sector();
      if (typeof after === 'string') rec('DRAM 1000-1FFF after', after);
      else {
        save('dram-1000-after-p24.bin', after);
        let differ = 0;
        if (typeof before !== 'string')
          for (let i = 0; i < after.length; i++) if (after[i] !== before[i]) differ++;
        rec('DRAM 1000-1FFF after', `${describeBytes(after)}; ${differ} bytes differ from before`);
      }
      results['p24'] = r;
    },

    async intro() {
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      await enterVendor(rec);
      results['intro'] = r;
    },

    async intros() {
      // From the firmware: is there any way into the vendor mode? As was done for the D4S (docs/D4S-0225-LOCK.md):
      // the two slims' intro commands (8D, 89) with every LBA low value, then every other command code with LBA
      // low 79 and with D9 (the ones the firmware handles, or that reset the drive, are left out). Whatever does
      // not answer like an unknown command (the first answer seen) is noted, and followed by a power cycle.
      const r: Record<string, string> = {};
      const back = async (): Promise<string> => {
        await form.PowerCycleViaComDevice();
        const start = performance.now();
        for (;;) {
          await delay(500);
          await form.ApplySelectedPort();
          if (driveIdentified(form) || performance.now() - start > 60_000) break;
        }
        return driveIdentified(form) ? 'identified again' : 'NOT identified';
      };
      const send = async (cmd: number, lbaLow: number): Promise<string> => {
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 1, 0);
        await WriteReg8(port + 2, 0);
        await WriteReg8(port + 3, lbaLow);
        await WriteReg8(port + 4, 0);
        await WriteReg8(port + 5, 0);
        await WriteReg8(port + 7, cmd);
        await delay(3);
        await WriteReg8(port + 6, drv);
        const st = await waitNotBusy(1500);
        return `st=${hx(st)} err=${hx(await ReadReg8(port + 1))}`;
      };
      let baseline = '';
      let odd = 0;
      let entered = false;
      const one = async (cmd: number, lbaLow: number): Promise<void> => {
        if (entered || odd > 24) return;
        const answer = await send(cmd, lbaLow);
        if (baseline === '') {
          baseline = answer;
          note(`  baseline (${hx(cmd)}, LBA low ${hx(lbaLow)}): ${answer}`);
          return;
        }
        if (answer === baseline) return;
        odd++;
        const key = `${hx(cmd)}/${hx(lbaLow)}`;
        r[key] = `${answer}; ${await taskFile()}`;
        note(`  ${key}: ${r[key]}`);
        if (answer.startsWith(`st=${hx(READY)}`)) {
          entered = true;
          note('    VENDOR MODE (72): left as it is');
          return;
        }
        note(`    after a power cycle: ${await back()}`);
      };
      for (const cmd of [0x8d, 0x89]) {
        for (let v = 0; v <= 0xff; v++) await one(cmd, v);
        note(`  ${hx(cmd)} with every LBA low value: ${odd} answers unlike the baseline so far`);
      }
      const skip = new Set([0x89, 0x8d, 0xa0, 0xa1, 0xec, 0xe0, 0xe1, 0xef, 0x08, 0x90]);
      for (const low of [0x79, 0xd9]) {
        for (let cmd = 0; cmd <= 0xff; cmd++) {
          if (skip.has(cmd)) continue;
          await one(cmd, low);
        }
        note(`  every other command code with LBA low ${hx(low)}: ${odd} answers unlike the baseline so far`);
      }
      r['baseline'] = baseline;
      r['entered'] = String(entered);
      results['intros'] = r;
    },

    async pairs() {
      // Intros by name, as the Lizard's firmware sends them (docs/D5S-RESEARCH.md): features 0, sector count 1, the
      // LBA low value, the command. JF_HW_D5S_PAIRS=cmd/lba,... (hex); the default is the phat Lite-On's intro
      // (80, LBA low 2A), which the Lizard tries first on a slim, then the two slims' own.
      const r: Record<string, string> = {};
      const list = (process.env['JF_HW_D5S_PAIRS'] ?? '80/2A,8D/79,89/D9').split(',');
      for (const item of list) {
        const [c, l] = item.split('/');
        const cmd = parseInt(c ?? '', 16);
        const lbaLow = parseInt(l ?? '', 16);
        if (!(cmd >= 0 && cmd <= 0xff && lbaLow >= 0 && lbaLow <= 0xff)) continue;
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 1, 0);
        await WriteReg8(port + 2, 1);
        await WriteReg8(port + 3, lbaLow);
        await WriteReg8(port + 7, cmd);
        await delay(3);
        await WriteReg8(port + 6, drv);
        const st = await waitNotBusy(1500);
        const key = `${hx(cmd)}/${hx(lbaLow)}`;
        r[key] = await taskFile();
        note(`  ${key}: ${r[key]}`);
        if (st === READY) {
          note('    VENDOR MODE (72): left as it is');
          break;
        }
      }
      results['pairs'] = r;
    },

    async matrix() {
      // Every ATA command code with every LBA low value, the other registers zero (JF_HW_D5S_MATRIX=lo-hi, the
      // command codes; default 00-FF). The three intros known are a command and an LBA low value (80/2A, 89/D9,
      // 8D/79), so a fourth would show here. NOT read-only by construction: a command this firmware hides need
      // not be an intro. Run only when the user asks for it.
      //
      // Left out: the commands the firmware is known to take or that reset it (08, 90, A0, A1, EC, E0, E1, EF).
      // E5 (CHECK POWER MODE) answers 50 and is counted apart. An aborted command leaves status 51, error 04 and the
      // signature's 14 in LBA mid, which was written as 00 just before: that proves the drive dealt with this
      // command and the answer is not a stale one. Anything else is noted with the task file and followed by a
      // power cycle; status 72 (the vendor mode) ends the sweep and is left as it is, and so does a drive that
      // does not come back, or 24 odd answers.
      const r: Record<string, string> = {};
      const [lo, hi] = (process.env['JF_HW_D5S_MATRIX'] ?? '00-FF')
        .split('-')
        .map((x) => parseInt(x, 16)) as [number, number];
      const skip = new Set([0x08, 0x90, 0xa0, 0xa1, 0xec, 0xe0, 0xe1, 0xef]);
      const send = async (cmd: number, low: number): Promise<{ st: number; err: number; answer: string }> => {
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 1, 0);
        await WriteReg8(port + 2, 0);
        await WriteReg8(port + 3, low);
        await WriteReg8(port + 4, 0);
        await WriteReg8(port + 5, 0);
        await WriteReg8(port + 7, cmd);
        const st = await waitNotBusy(1500);
        const err = await ReadReg8(port + 1);
        return { st, err, answer: `st=${hx(st)} err=${hx(err)} mid=${hx(await ReadReg8(port + 4))}` };
      };
      const back = async (): Promise<boolean> => {
        await form.PowerCycleViaComDevice();
        const start = performance.now();
        for (;;) {
          await delay(500);
          await form.ApplySelectedPort();
          if (driveIdentified(form) || performance.now() - start > 60_000) break;
        }
        return driveIdentified(form);
      };
      const BASE = `st=${hx(0x51)} err=${hx(0x04)} mid=${hx(0x14)}`;
      // The sweep can tell answers apart: CHECK POWER MODE is not aborted, an unknown command is.
      const power = await send(0xe5, 0);
      const first = await send(0x8d, 0x79);
      note(`  E5/00: ${power.answer}; 8D/79: ${first.answer} (the baseline is ${BASE})`);
      if (first.answer !== BASE || power.answer === BASE) {
        note('  stopped: the baseline is not what was measured before');
        results['matrix'] = r;
        return;
      }
      let sent = 0;
      let odd = 0;
      let ended = '';
      // Commands aborted the plain way (51/04 with the task file left as written, as ATA's NOP is), and
      // CHECK POWER MODE's rows: known answers, counted and not followed by a power cycle.
      const plain = new Map<number, number>();
      const start = performance.now();
      for (let cmd = lo; cmd <= hi && ended === ''; cmd++) {
        if (skip.has(cmd)) continue;
        for (let low = 0; low <= 0xff && ended === ''; low++) {
          let { st, err, answer } = await send(cmd, low);
          sent++;
          if (answer === BASE) continue;
          if (cmd === 0xe5 && st === 0x50 && err === 0) {
            plain.set(cmd, (plain.get(cmd) ?? 0) + 1);
            continue;
          }
          if (st === 0x51 && err === 0x04) {
            // Aborted, but nothing proves the answer is this command's: CHECK POWER MODE first (the status
            // becomes 50), then the command again. 51/04 after that is a fresh abort.
            const power2 = await send(0xe5, 0);
            ({ st, err, answer } = await send(cmd, low));
            sent += 2;
            if (power2.st === 0x50 && st === 0x51 && err === 0x04) {
              plain.set(cmd, (plain.get(cmd) ?? 0) + 1);
              continue;
            }
          }
          odd++;
          const pair = `${hx(cmd)}/${hx(low)}`;
          r[pair] = `${answer}; ${await taskFile()}`;
          note(`  ${pair}: ${r[pair]}`);
          if (st === READY) {
            ended = `VENDOR MODE (72) after ${pair}: left as it is`;
            break;
          }
          if (st < 0) note(`    still busy after 1.5 s; 10 s later: st=${hx(await waitNotBusy(10000))}`);
          const ok = await back();
          note(`    after a power cycle: ${ok ? 'identified again' : 'NOT identified'}`);
          if (!ok) ended = `the drive did not come back after ${pair}`;
          else if (odd >= 24) ended = '24 answers unlike the baseline';
        }
        if ((cmd & 0x0f) === 0x0f || cmd === hi)
          note(
            `  through ${hx(cmd)}: ${sent} sent, ${odd} unlike the baseline, ${Math.round((performance.now() - start) / 1000)} s`,
          );
      }
      r['sent'] = String(sent);
      r['unlike the baseline'] = String(odd);
      r['aborted with the task file left as written (E5: answered 50)'] = [...plain]
        .map(([c, n]) => `${hx(c)} x${n}`)
        .join(' ');
      note(
        `  aborted with the task file left as written (E5: answered 50): ${r['aborted with the task file left as written (E5: answered 50)'] || 'none'}`,
      );
      r['ended'] = ended || 'ran to the end';
      note(`  ${r['ended']}: ${sent} commands sent, ${odd} unlike the baseline`);
      if (!ended.startsWith('VENDOR') && !ended.startsWith('the drive')) {
        // The drive's state after it, in the same power session: the key, and page 25 (the key store's last row).
        const verified = await authenticate();
        const m = await packet([0x5a, 0, 0x25, 0, 0, 0, 0, 0, 0xff, 0], { in: 0xff });
        r['after'] =
          `key challenge ${verified ? 'verified' : 'FAILED'}; MODE SENSE 25 ${m.ok ? `md5 ${md5(m.data).slice(0, 8)}` : `refused ${m.sense}`}`;
        note(`  after the sweep: ${r['after']}`);
      }
      results['matrix'] = r;
    },

    async selbase() {
      // What MODE SELECT says to things that cannot change the drive, to read page 2B's refusal against: a page
      // that does not exist, page 01 with the values it already has, and the DRAM read (page 21) with the page
      // code's top bit set, which tells whether the firmware masks that bit (JungleFlasher's key write sends AB).
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const answer = (p: PacketResult): string =>
        p.ok
          ? `accepted (data phase ${p.phase || 'none'})`
          : `refused: st=${hx(p.status)} err=${hx(p.error)}, data phase ${p.phase || 'none'}, sense ${p.sense}`;
      const plain = async (page: number, body: Uint8Array): Promise<string> => {
        const data = new Uint8Array(10 + body.length);
        data[8] = page;
        data[9] = body.length;
        data.set(body, 10);
        return answer(await packet([0x55, 0, 0, 0, 0, 0, 0, 0, data.length, 0], { out: data }));
      };
      rec('key challenge', (await authenticate()) ? 'verified' : 'FAILED');
      const a = await secure(0x21, dramCmd(0x2b400), 0x21);
      rec('DRAM read, page 21', a.failed || 'ok');
      const b = await secure(0xa1, dramCmd(0x2b410), 0x21);
      rec(
        'DRAM read, page A1 (21 with the top bit)',
        b.failed ||
          (md5(b.data) === md5(a.data) ? 'ok, but the answer is the one before (not executed)' : 'ok'),
      );
      rec('MODE SELECT page 0E (not in this firmware), 14 zero bytes', await plain(0x0e, new Uint8Array(14)));
      rec('MODE SELECT page 8E (the same with the top bit)', await plain(0x8e, new Uint8Array(14)));
      const m = await packet([0x5a, 0, 0x01, 0, 0, 0, 0, 0, 0xff, 0], { in: 0xff });
      if (m.ok && m.data.length >= 12) {
        const body = m.data.slice(10, 10 + m.data[9]!);
        rec('MODE SELECT page 01 with its own values', await plain(0x01, body));
        rec('MODE SELECT page 81 with the same', await plain(0x81, body));
      } else rec('MODE SENSE 01', `refused ${m.sense}`);
      rec('key challenge at the end', (await authenticate()) ? 'verified' : 'FAILED');
      results['selbase'] = r;
    },

    async setkey() {
      // WRITES to the drive. MODE SELECT page 2B with the board's own key, as JungleFlasher's WriteDriveKeySlim2
      // sends it to an LTU board (26 bytes: page AB, length 10, the key in the clear at 10; no authentication).
      // Asked: does the stock firmware take it? The key sent is the one the drive already has, so a write that
      // works changes nothing. Before and after, and again after a power cycle: the key challenge with that key,
      // MODE SENSE pages 25 and 2B, and the key store as the firmware loaded it (DRAM 30930-3099F). At most two
      // writes: one on a drive that has not been authenticated, and, if that is refused, one right after the
      // key challenge. No write after a failed key challenge.
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      if (process.env['JF_HW_D5S_WRITE'] !== '1') {
        note(
          '  not run: this WRITES to the drive. JF_HW_D5S_WRITE=1, and only when the user asks for the run.',
        );
        return;
      }
      // JF_HW_D5S_SETKEY_PAGE: the page code sent, AB as JungleFlasher sends it (the default) or 2B.
      const setKeyPage = parseInt(process.env['JF_HW_D5S_SETKEY_PAGE'] ?? 'AB', 16);
      if (setKeyPage !== 0xab && setKeyPage !== 0x2b) {
        note('  not run: JF_HW_D5S_SETKEY_PAGE is AB or 2B');
        return;
      }
      note(`  page code sent: ${hx(setKeyPage)}`);
      const show = (v: Uint8Array | string): string =>
        typeof v === 'string' ? v : `${v.length} bytes, md5 ${md5(v).slice(0, 8)}`;
      const modePage = async (page: number): Promise<Uint8Array | string> => {
        const m = await packet([0x5a, 0, page, 0, 0, 0, 0, 0, 0xff, 0], { in: 0xff });
        return m.ok && m.data.length > 0 ? m.data : `refused ${m.sense}`;
      };
      const keyStore = async (): Promise<Uint8Array | string> => {
        const out = new Uint8Array(0x70);
        for (let a = 0; a < 0x70; a += 16) {
          const res = await dramRead(0x30930 + a);
          if (res.failed) return res.failed;
          out.set(res.data, a);
        }
        return out;
      };
      interface State {
        verified: boolean;
        page25: string;
        page2b: string;
        store: string;
      }
      const state = async (label: string): Promise<State> => {
        const verified = await authenticate();
        rec(`${label}: key challenge with the board's key`, verified ? 'verified' : 'FAILED');
        const page25 = show(await modePage(0x25));
        rec(`${label}: MODE SENSE 25`, page25);
        const page2b = show(await modePage(0x2b));
        rec(`${label}: MODE SENSE 2B`, page2b);
        const store = verified ? show(await keyStore()) : 'not read (no secure session)';
        rec(`${label}: DRAM 30930-3099F`, store);
        return { verified, page25, page2b, store };
      };
      const cycle = async (label: string): Promise<boolean> => {
        await form.PowerCycleViaComDevice();
        const start = performance.now();
        for (;;) {
          await delay(500);
          await form.ApplySelectedPort();
          if (driveIdentified(form) || performance.now() - start > 60_000) break;
        }
        const back = driveIdentified(form);
        rec(
          `${label}: power cycle`,
          back ? `identified again after ${Math.round(performance.now() - start)} ms` : 'NOT identified',
        );
        // The unit attention of a power on would hide the next command's own sense.
        for (let n = 0; back && n < 4; n++) {
          const t = await packet([0, 0, 0, 0, 0, 0]);
          if (t.ok || t.sense !== '6/29/00') break;
        }
        return back;
      };
      const write = async (label: string): Promise<boolean> => {
        const data = new Uint8Array(26);
        data[8] = setKeyPage;
        data[9] = 0x10;
        data.set(key, 10);
        const sel = await packet([0x55, 0, 0, 0, 0, 0, 0, 0, 26, 0], { out: data, timeout: 15000 });
        if (sel.timedOut) {
          // Never a reset here: the drive may be writing. Wait for it.
          const st = await waitNotBusy(30000);
          rec(`${label}: MODE SELECT 2B`, `TIMED OUT; after waiting: st=${hx(st)}; ${await taskFile()}`);
          return false;
        }
        rec(
          `${label}: MODE SELECT 2B`,
          sel.ok
            ? `ACCEPTED (st=${hx(sel.status)}, data phase ${sel.phase || 'none'})`
            : `refused: st=${hx(sel.status)} err=${hx(sel.error)}, data phase ${sel.phase || 'none'}, sense ${sel.sense}`,
        );
        return sel.ok;
      };

      const before = await state('before');
      if (!before.verified) {
        note('  stopped: the drive does not verify the key held here, so nothing was written');
        results['setkey'] = r;
        return;
      }
      let last = before;
      let accepted = false;
      if (await cycle('before the first write')) {
        accepted = await write('first write, no authentication');
        last = await state('after the first write');
        if (!accepted && last.verified) {
          accepted = await write('second write, right after the key challenge');
          last = await state('after the second write');
        }
      }
      const same = (a: State, b: State): string =>
        `key ${b.verified ? 'verifies' : 'DOES NOT VERIFY'}; page 25 ${a.page25 === b.page25 ? 'same' : 'CHANGED'}; page 2B ${
          a.page2b === b.page2b ? 'same' : 'CHANGED'
        }; key store ${a.store === b.store ? 'same' : 'CHANGED'}`;
      rec('in the same power session', same(before, last));
      if (await cycle('at the end'))
        rec('after a power cycle', same(before, await state('after a power cycle')));
      rec('page 2B', accepted ? 'a write was ACCEPTED' : 'every write was refused');
      results['setkey'] = r;
    },

    async early() {
      // The intro in the first moments after power on, before the firmware has finished starting: power off for
      // JF_HW_D5S_EARLY_OFF ms (2000), power on, then the intro every few milliseconds for JF_HW_D5S_EARLY_MS
      // (4000), with each new status noted against the time since power on. JF_HW_D5S_EARLY_RESET=1 sends the
      // DEVICE RESET before each intro, as the console does.
      const r: Record<string, string> = {};
      const offMs = Number(process.env['JF_HW_D5S_EARLY_OFF'] ?? '2000');
      const forMs = Number(process.env['JF_HW_D5S_EARLY_MS'] ?? '4000');
      const withReset = process.env['JF_HW_D5S_EARLY_RESET'] === '1';
      await form.PowerOffViaComDevice();
      await delay(offMs);
      note(`  off for ${offMs} ms: ${await taskFile()}`);
      await form.PowerOnViaComDevice();
      const start = performance.now();
      const seen: string[] = [];
      let last = '';
      let tries = 0;
      let entered = false;
      while (performance.now() - start < forMs) {
        if (withReset) {
          await WriteReg8(port + 6, drv);
          await WriteReg8(port + 7, 0x08);
        }
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 3, 0x79);
        await WriteReg8(port + 7, 0x8d);
        const st = await ReadReg8(port + 7);
        tries++;
        const now = hx(st);
        if (now !== last) {
          seen.push(`${Math.round(performance.now() - start)} ms: ${now}`);
          last = now;
        }
        if (st === READY) {
          entered = true;
          break;
        }
      }
      r['statuses'] = seen.join('; ');
      note(
        `  ${tries} intros in ${Math.round(performance.now() - start)} ms${withReset ? ' (each after a DEVICE RESET)' : ''}; statuses: ${r['statuses']}`,
      );
      note(`  ${entered ? 'VENDOR MODE (72)' : 'not entered'}; ${await taskFile()}`);
      r['entered'] = String(entered);
      results['early'] = r;
    },

    async unlock() {
      // FD 0F 'PLDS' with a 16-byte password, AES-CBC of INQUIRY C0's bytes 96 to 111, then the intro, for each
      // candidate, with a CK3i power cycle between candidates. JF_HW_D5S_UNLOCK_FILE names a JSON array of
      // candidates, kept outside the repository: { name, key, iv, cdb6, plain, sig }, where key is 32 hex digits
      // or "jf-d5s" / "jf-d4s" (JungleFlasher's two), iv the first byte of a counting IV in hex ("10":
      // JungleFlasher's, "20": the console's Z2 class), cdb6 the command block's byte 6 in hex (JungleFlasher: 00
      // for the D5S, 77 for the D4S), plain "inq" (bytes 96-111, all spaces taken as FF, as JungleFlasher does),
      // "inqraw" (as they are) or 32 hex digits, and sig the four letters after FD 0F (default PLDS). Without the
      // file: JungleFlasher's D5S method alone.
      // pre lists steps run before the password, after the unit attention is cleared: "auth" (the page 28 key
      // challenge), "wait:<ms>", "ready:<ms>" (TEST UNIT READY every 500 ms until it stops saying "becoming ready",
      // 2/04/01), "stop" (START STOP UNIT, stop), "standby" (ATA E0) and "op:<hex>" (that opcode with a zeroed
      // command block, for comparing a refusal's sense with an unassigned opcode's).
      const r: Record<string, string> = {};
      interface Candidate {
        name?: string;
        key?: string;
        iv?: string;
        cdb6?: string;
        plain?: string;
        sig?: string;
        pre?: string[];
      }
      const file = process.env['JF_HW_D5S_UNLOCK_FILE'] ?? '';
      const candidates: Candidate[] = file ? (JSON.parse(readFileSync(file, 'utf8')) as Candidate[]) : [{}];
      const fromHex = (text: string): Uint8Array =>
        Uint8Array.from(text.match(/../g)!.map((x) => parseInt(x, 16)));
      const senseOf = async (cdb: number[], opts: { in?: number } = {}): Promise<string> => {
        const res = await packet(cdb, opts);
        return res.ok ? 'ok' : res.timedOut ? 'timed out' : res.sense;
      };
      for (let n = 0; n < candidates.length; n++) {
        const c = candidates[n]!;
        const label = c.name ?? `candidate ${n + 1}`;
        const rec = (k: string, v: string): void => {
          r[`${label}: ${k}`] = v;
          note(`  [${label}] ${k}: ${v}`);
        };
        if (n > 0) {
          // A fresh drive for each candidate: whatever a refusal left is gone.
          await form.PowerCycleViaComDevice();
          const start = performance.now();
          for (;;) {
            await delay(500);
            await form.ApplySelectedPort();
            if (driveIdentified(form) || performance.now() - start > 60_000) break;
          }
          if (!driveIdentified(form)) {
            rec('power cycle', 'the drive did not come back; stopping');
            break;
          }
        }
        const keyName = c.key ?? 'jf-d5s';
        const unlockKey =
          keyName === 'jf-d5s' ? SLIM2_UNLOCK_KEY : keyName === 'jf-d4s' ? SLIM_UNLOCK_KEY : fromHex(keyName);
        const ivBase = parseInt(c.iv ?? '10', 16);
        const cdb6 = parseInt(c.cdb6 ?? '00', 16);
        const sig = [...(c.sig ?? 'PLDS')].map((ch) => ch.charCodeAt(0));
        const iv = Uint8Array.from({ length: 16 }, (_, i) => ivBase + i);
        rec(
          'candidate',
          `key ${/^jf-/.test(keyName) ? keyName : `md5 ${md5(unlockKey).slice(0, 8)}`}, IV ${hx(ivBase)}.., cdb[6] ${hx(cdb6)}, plain ${c.plain && c.plain.length === 32 ? 'given' : (c.plain ?? 'inq')}, sig ${c.sig ?? 'PLDS'}`,
        );
        // The first command after power on gets a unit attention (6/29/00), which would hide the unlock's own
        // answer: TEST UNIT READY until it is gone (no disc: 2/3A/00 from then on).
        const ready: string[] = [];
        for (let i = 0; i < 6; i++) {
          const s = await senseOf([0, 0, 0, 0, 0, 0]);
          ready.push(s);
          if (!s.startsWith('6/')) break;
        }
        rec('TEST UNIT READY', ready.join(', '));
        for (const step of c.pre ?? []) {
          const [what, arg = ''] = step.split(':');
          if (what === 'auth')
            rec('pre auth', (await authenticate()) ? 'the drive verified the key' : 'FAILED');
          else if (what === 'wait') await delay(Number(arg));
          else if (what === 'ready') {
            const start = performance.now();
            const seen: string[] = [];
            let last = '';
            for (;;) {
              const now = await senseOf([0, 0, 0, 0, 0, 0]);
              const ms = Math.round(performance.now() - start);
              if (now !== last) seen.push(`${ms} ms: ${now}`);
              last = now;
              if (now !== '2/04/01' || ms > Number(arg)) break;
              await delay(500);
            }
            rec(`pre ready (${arg} ms at most)`, seen.join('; '));
          } else if (what === 'stop') rec('pre START STOP UNIT (stop)', await senseOf([0x1b, 0, 0, 0, 0, 0]));
          else if (what === 'standby') {
            await WriteReg8(port + 6, drv);
            await WriteReg8(port + 7, 0xe0);
            await delay(20);
            await waitNotBusy(5000);
            rec('pre STANDBY IMMEDIATE (E0)', await taskFile());
          } else if (what === 'op') {
            const cdb = new Array<number>(12).fill(0);
            cdb[0] = parseInt(arg, 16);
            rec(`pre opcode ${arg} (zeroed)`, await senseOf(cdb, { in: 0x800 }));
          }
        }
        let inq = await packet([0x12, 0, 0, 0, 116, 0xc0], { in: 116 });
        if (!inq.ok) inq = await packet([0x12, 0, 0, 0, 116, 0xc0], { in: 116 });
        if (!inq.ok || inq.data.length < 112) {
          rec('INQUIRY C0', `failed: st=${hx(inq.status)} sense ${inq.sense}, ${inq.data.length} bytes`);
          continue;
        }
        let plain: Uint8Array = inq.data.slice(96, 112);
        if (c.plain && c.plain.length === 32) plain = fromHex(c.plain);
        else if (c.plain !== 'inqraw' && plain.every((b) => b === 32)) plain.fill(0xff);
        const password = new Uint8Array(16);
        AesEncryptCbcBlock(unlockKey, iv, plain, password);
        const sent = await packet([0xfd, 0x0f, sig[0]!, sig[1]!, sig[2]!, sig[3]!, cdb6, 0, 16, 0, 0, 0], {
          out: password,
        });
        rec(
          'FD 0F + password',
          sent.ok
            ? `ACCEPTED (st=${hx(sent.status)}, phase ${sent.phase || 'none'})`
            : `refused: st=${hx(sent.status)} err=${hx(sent.error)} phase ${sent.phase || 'none'} sense ${sent.sense}${sent.timedOut ? ' TIMED OUT' : ''}`,
        );
        if (!sent.ok) {
          rec(
            'after the refusal',
            `TEST UNIT READY ${await senseOf([0, 0, 0, 0, 0, 0])}, INQUIRY ${await senseOf([0x12, 0, 0, 0, 36, 0], { in: 36 })}`,
          );
        }
        if (await enterVendor(rec)) break;
      }
      results['unlock'] = r;
    },
  };

  beforeAll(async () => {
    mkdirSync(outFolder, { recursive: true });
    key = new Uint8Array(readFileSync(join(exportsDir, keyFile!)));
    // Fails here, at once, while the JungleFlasherWeb page in Chrome (or anything else) holds a device: without
    // this every register reads 00 and the run waits minutes for a drive it cannot see.
    if (adapter) await assertOpenable(adapter, 'The X360USB PRO (11D4:8333)');
    if (ck3i) await assertOpenable(ck3i, 'The Xecuter CK3i (11D4:8339)');
    hw = await startHardwareForm();
    form = hw.form;
    await selectCk3i(form);
    // JF_HW_D5S_QUICK=1: one short wait and no power cycles, for looking at why a drive does not answer.
    const ms = await bringDriveUp(form, 'd5sProbe.bringUp', quick ? { firstMs: 8000, cycles: 0 } : {});
    note(`== ${new Date().toISOString()} experiments: ${wanted.join(', ')}`);
    note(`drive identified after ${String(ms)} ms: ${driveLabels(form)}`);
  }, BRING_UP_MS + 30_000);

  afterAll(async () => {
    try {
      if (form) {
        // A CK3i power cycle: whatever the experiments left, the drive starts again.
        await op(() => form.PowerCycleViaComDevice());
        const ms = await waitForDrive(form, quick ? 10_000 : 90_000);
        note(`after the power cycle: identified after ${String(ms)} ms: ${driveLabels(form)}`);
        results['driveBackAfterPowerCycle'] = driveIdentified(form);
      }
    } finally {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      writeFileSync(
        join(outFolder, `probe-${stamp}.json`),
        JSON.stringify({ wanted, results, lines }, null, 2),
      );
      await hw?.stop();
    }
  }, 200_000);

  it(
    'runs the experiments',
    async () => {
      if (!driveIdentified(form)) {
        // No drive: what the window's log and the task file say, before the test fails.
        const ch = form.channelList[form.ioPortComboBox.SelectedIndex];
        note(
          `no drive. ports: ${form.ioPortComboBox.Items.Count}, selected ${form.ioPortComboBox.SelectedIndex}`,
        );
        if (ch) {
          port = ch.port;
          drv = ch.drive;
          note(`task file (port ${port}, drive ${hx(drv)}): ${await op(() => taskFile())}`);
        }
        for (const line of form.logTextBox.Text.split('\r\n').slice(-40)) note(`  log| ${line}`);
        // The kit: its status label and register 0x0D (bit 1 set = the drive is off), then the task file through
        // a power off and on (docs/PLAN.md, 3b.3: every register reads 80 with the drive off).
        // The boxes the app showed: a failed open of the adapter says so there ("error: claiming interface failed"),
        // which is what happens while the JungleFlasherWeb page in Chrome has it.
        note(
          `message boxes: ${hw.boxes.length ? hw.boxes.map((b) => `[${b.caption}] ${b.text}`).join(' / ') : 'none'}`,
        );
        const kitReg = (): Promise<string> =>
          op(async () => {
            const value: Ref = { value: -1 };
            if ((await form.OpenCk3iPort()) !== 1) return 'port did not open';
            await PortioQuery98(form.ck3iPortHandle, value);
            await form.CloseCk3iPort();
            return hx(value.value);
          });
        note(
          `kit: Kit Functions ${form.kitFunctionsCheckBox.Checked ? 'on' : 'off'}, COM list [${[...form.comPortComboBox.Items].map(String).join(', ')}], selected ${form.comPortComboBox.SelectedIndex}, type "${form.comPortTypeLabel.Text}", status "${form.comPortStatusLabel.Text}", register 0D = ${await kitReg()}`,
        );
        if (ch) {
          await op(() => form.PowerOffViaComDevice());
          await delay(1500);
          note(`power off: register 0D = ${await kitReg()}; ${await op(() => taskFile())}`);
          await op(() => form.PowerOnViaComDevice());
          note(`power on: register 0D = ${await kitReg()}`);
          for (const ms of [100, 500, 1000, 2000, 4000, 8000]) {
            await delay(ms === 100 ? 100 : ms / 2);
            note(`power on + ~${ms} ms: ${await op(() => taskFile())}`);
          }
        }
      }
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(form.keyDriveModelLabel.Text.startsWith('DG-16D5S'), 'a DG-16D5S').toBe(true);
      expect(key.length, 'Key.bin is 16 bytes').toBe(16);
      const channel = form.channelList[form.ioPortComboBox.SelectedIndex]!;
      port = channel.port;
      drv = channel.drive;
      dev = drv === 0xa0 ? 0 : 0x10;
      note(`channel: port ${port}, drive ${hx(drv)}`);
      for (const name of wanted) {
        const run = experiments[name];
        expect(run, `experiment "${name}" exists`).toBeDefined();
        note(`-- ${name}`);
        await op(() => run!());
      }
    },
    Number(process.env['JF_HW_D5S_TIMEOUT'] ?? '600000'),
  );
});
