// @vitest-environment happy-dom
//
// Research probe, not a regression test: experiments on a locked stock DG-16D4S (0225) in vendor mode, for the
// question "can its SPI status register (0x8C) be cleared by software alone". It runs only when asked
// (JF_HW_D4S_PROBE=<experiments, comma separated>), with the X360USB PRO, the CK3i and the drive's PCB attached.
//
// Every run: Kit Functions on (the CK3i powers the drive), the drive identified, Slim selected, the vendor intro
// (status 0x72), the experiments, the outro, a CK3i power cycle, Kit Functions off (stop()).
//
// The experiments:
//   ids     RDSR, the flash's ID commands (9F, 90, AB, 4B, 5A, 35): reads only.
//   mirror  where the vendor byte commands' address goes: a pattern written to the SPI buffer (0x8800), read back
//           at other addresses.
//   xdata   vendor byte reads at the controller's register addresses the firmware uses (0x4AC0.., 0x4880..).
//   wel     WREN, RDSR, WRDI, RDSR (the write enable latch is volatile).
//   unlock  JungleFlasher's own unlock (WREN, WRSR 00, RDSR) and its variants: writes the flash's status register
//           if the flash lets it, nothing else.
//   dump    the whole flash read twice (ReadSlimSpiFlashChip) and compared; saved in the output folder.
//   reads   opcodes 03, 0B and 3B at several addresses, summarised.
//   srtest  what the write enable latch and the status register do after status writes (8C, 00, AC) and after a
//           page program of one FF byte (which changes nothing even where the flash allows it).
//   survey  the flash against the stock images through opcode 3B (JF_HW_D4S_FW: s0225.bin and u0225.bin).
//   scan    every command code sent once in the vendor mode; intros the same from the firmware.
//   codes, mode31, exec, exits, hang, pio06, flags
//           what the codes the scan found do (06, 54, D6) and what the SPI exec's other parameters do.
//   oob     D6 asked for more than the buffer's 512 bytes: what follows them.
//   alive   after F0 and before any DEVICE RESET: does the firmware answer E5, an unknown command, A1 and
//           REQUEST SENSE, and does a seeded page (JF_HW_D4S_ALIVE_SEED=pattern|zero|ff) change the answers.
//           JF_HW_D4S_ALIVE_FLAG=read|clear: the firmware's locked flag (offset 2D) noted, or cleared, in the
//           vendor mode, and MODE SENSE page 26 after the exit to see whether the change carried over.
//   xregs   the adapter's registers 8 to 15, read once each (is one the alternate status / device control?).
//   srst    a soft reset through the adapter's register 8 (JF_HW_D4S_SRST=fw: with the firmware running;
//           =vendor: from the vendor mode, with the locked flag cleared as a marker). JF_HW_D4S_RESET=take sends
//           the adapter's command 02 in the reset's place.
//   keyram  the drive's key in the variable page (offset 7F-8E) against JF_HW_D4S_REF's Key.bin: counts only.
//   warm    the buffer is the firmware's own variable page (XDATA 0x8000-0x81FF): what written there does to the
//           firmware after F0 (JF_HW_D4S_WARM_RESET=1 adds the DEVICE RESET, JF_HW_D4S_WARM_SEED=1 fills the
//           page with a pattern first and tries the intro again afterwards).
//
// No erase command is sent, and the only page program is srtest's one FF byte. Results go to JF_HW_D4S_OUT (a
// folder outside the repository) as probe-<time>.json and probe-progress.log; what is read from the drive is
// described (lengths, counts, hashes, where it is found in the stock images), never printed.
//
// What it found on the drive it was written for (2026-12-13): the flash is a W25X20 with status 8C and no
// status write changes it; the vendor mode's commands are 68 and 91 (a buffer byte), 54 and D6 (the buffer in
// bulk, PIO out and in, features + 256 x count bytes), 1B (the SPI transfer), 06 (a data phase on the ATA FIFO)
// and F0 (out); 03 and 0B read zeros, 3B reads bits 7, 5, 3 and 1 of each byte. 54 and D6 wrap at 512 bytes like
// the byte commands (65,280 bytes read: the buffer again and again), so nothing reaches the controller's memory.
// The buffer is the firmware's variable page (its last CDB is at 0x68, its locked flag at 0x2D bit 0), but nothing
// written there carries over: F0 restarts the firmware, which answers again about 300 ms later (a command sent
// within milliseconds of F0 leaves BSY set until a power cycle), reports 06/29 and works the same whatever the
// page held (its reset entry clears the page; the locked flag cleared here is set again by then), and it refuses
// the intro until a power cycle. ReadReg16 on the data register sign-extends its low byte as the original does:
// read data with UsbReadBlock2.

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Form1 } from '../../src/app/index';
import {
  AtaContext,
  AtapiDataIn,
  InitAtaContext,
  ReadReg16,
  ReadReg8,
  UsbReadBlock2,
  WriteReg16,
  WriteReg8,
  usbState,
  type Ref,
} from '../../src/ata/ata';
import { usb_bulk_read, usb_bulk_write, withUsbLock } from '../../src/usb/libusb';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  delay,
  driveIdentified,
  driveLabels,
  selectCk3i,
  startHardwareForm,
  titleWithSkip,
  waitForDrive,
  type HardwareForm,
} from './support';

const wanted = (process.env['JF_HW_D4S_PROBE'] ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const outFolder = process.env['JF_HW_D4S_OUT'] ?? '';
const adapter = await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const skipReason =
  wanted.length === 0
    ? 'set JF_HW_D4S_PROBE to the experiments to run'
    : outFolder === ''
      ? 'set JF_HW_D4S_OUT to the folder for the results'
      : !adapter
        ? 'the X360USB PRO (11D4:8333) is not attached'
        : !ck3i
          ? 'the CK3i (11D4:8339) is not attached'
          : null;

const hx = (n: number, digits = 2): string =>
  n < 0 ? '--' : n.toString(16).toUpperCase().padStart(digits, '0');
const hexs = (bytes: number[]): string => bytes.map((b) => hx(b)).join(' ');

describe.skipIf(skipReason !== null)(titleWithSkip('DG-16D4S 0225 unlock probe', skipReason), () => {
  let hw: HardwareForm;
  let form: Form1;
  let port = 0;
  let drv = 0;
  const results: Record<string, unknown> = {};
  const lines: string[] = [];
  const note = (text: string): void => {
    lines.push(text);
    console.log('[probe] ' + text);
    // Kept as it goes, so a run that hangs still leaves what it found.
    if (outFolder !== '') appendFileSync(join(outFolder, 'probe-progress.log'), text + '\n');
  };

  const op = async <T>(fn: () => Promise<T>): Promise<T> => {
    let value!: T;
    await form.runOperation(async () => {
      value = await fn();
    });
    return value;
  };
  const wr = (addr: number, data: number): Promise<number> =>
    form.WriteSlimVendorByte(port, drv, 0x72, addr, data);
  const rd = async (addr: number): Promise<number> => {
    const ref = { value: 0 };
    const ok = await form.ReadSlimVendorByte(port, drv, 0x72, addr, ref);
    return ok === 1 ? ref.value : -1;
  };
  const rdn = async (addr: number, n: number): Promise<number[]> => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(await rd(addr + i));
    return out;
  };
  const regs = async (): Promise<string> => `st=${hx(await ReadReg8(7))} err=${hx(await ReadReg8(1))}`;
  /** One SPI transaction through the vendor mode: tx bytes at 0x8800.., `rx` bytes read back after them. */
  const spi = async (tx: number[], rx: number, flag = 0, settleMs = 5): Promise<number[]> => {
    for (let i = 0; i < tx.length; i++) await wr(0x8800 + i, tx[i]!);
    const failed = await form.ExecSlimSpiCommand(port, drv, 0x72, tx.length, flag, rx & 0xff, rx >> 8);
    if (failed) note(`  exec of ${hexs(tx)} did not return to 0x72 (${await regs()})`);
    await delay(settleMs);
    return rdn(0x8800 + tx.length, rx);
  };
  const rdsr = async (): Promise<number> => (await spi([0x05], 1))[0]!;
  /**
   * One raw request to the adapter and its reply: the bytes sent, how many to ask for, and what came back (n is
   * the count received, or libusb's negative error: a timeout reopens the device).
   */
  const raw = (out: number[], want: number, timeoutMs = 3000): Promise<{ n: number; data: number[] }> =>
    withUsbLock(async () => {
      const packet = new Uint8Array(64);
      packet.set(out);
      const sent = await usb_bulk_write(usbState.handle, 1, packet, out.length, 3000);
      if (sent !== out.length) return { n: -1000 + sent, data: [] };
      const reply = new Uint8Array(64);
      const n = await usb_bulk_read(usbState.handle, 0x81, reply, want, timeoutMs);
      return { n, data: [...reply.subarray(0, Math.max(0, Math.min(n, 8)))] };
    });

  const experiments: Record<string, () => Promise<void>> = {
    async ids() {
      const r: Record<string, string> = {};
      r['RDSR 05'] = hexs(await spi([0x05], 2));
      r['JEDEC 9F'] = hexs(await spi([0x9f], 4));
      r['MFR/DEV 90'] = hexs(await spi([0x90, 0, 0, 0], 4));
      r['RES AB'] = hexs(await spi([0xab, 0, 0, 0], 2));
      r['UID 4B'] = hexs(await spi([0x4b, 0, 0, 0, 0], 8));
      r['SFDP 5A'] = hexs(await spi([0x5a, 0, 0, 0, 0], 16));
      r['RDSR2 35'] = hexs(await spi([0x35], 2));
      r['RDSR again'] = hexs(await spi([0x05], 2));
      for (const [k, v] of Object.entries(r)) note(`  ${k}: ${v}`);
      results['ids'] = r;
    },

    async mirror() {
      const r: Record<string, string> = {};
      const pattern = [0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, 0x17, 0x28];
      for (let i = 0; i < pattern.length; i++) await wr(0x8800 + i, pattern[i]!);
      for (const base of [
        0x8800, 0x0000, 0x8000, 0x8200, 0x8400, 0x8a00, 0x8c00, 0x0200, 0x0800, 0x4000, 0xc000, 0x9800,
        0x8900, 0x8880,
      ]) {
        r[hx(base, 4)] = hexs(await rdn(base, 8));
      }
      for (const [k, v] of Object.entries(r)) note(`  [${k}] ${v}`);
      results['mirror'] = r;
    },

    async xdata() {
      const r: Record<string, string> = {};
      for (const [base, n] of [
        [0x4ac0, 16],
        [0x4880, 32],
        [0x4000, 16],
        [0x4040, 32],
        [0x8060, 16],
        [0x1d00, 16],
        [0xff00, 16],
      ] as const) {
        r[hx(base, 4)] = hexs(await rdn(base, n));
      }
      for (const [k, v] of Object.entries(r)) note(`  [${k}] ${v}`);
      results['xdata'] = r;
    },

    async reads() {
      // Flash reads through the vendor mode, summarised (never the bytes: the key sector is in there).
      const r: Record<string, string> = {};
      const sum = (bytes: number[]): string => {
        const zero = bytes.filter((b) => b === 0).length;
        const ff = bytes.filter((b) => b === 0xff).length;
        const kind = zero === bytes.length ? 'all 00' : ff === bytes.length ? 'all FF' : 'mixed';
        return `${kind} (00 x${zero}, FF x${ff}, md5 ${getHashFromBuffer(Uint8Array.from(bytes), bytes.length).slice(0, 8)})`;
      };
      for (const addr of [
        0x000000, 0x000100, 0x002000, 0x014020, 0x01f000, 0x02a000, 0x03d000, 0x03e800, 0x03f000,
      ]) {
        const a = [(addr >> 16) & 0xff, (addr >> 8) & 0xff, addr & 0xff];
        r[`03 @${hx(addr, 6)}`] = sum(await spi([0x03, ...a], 32));
        r[`0B @${hx(addr, 6)}`] = sum(await spi([0x0b, ...a, 0], 32));
      }
      r['03 @000000 rx 256'] = sum(await spi([0x03, 0, 0, 0], 256));
      r['3B @000000'] = sum(await spi([0x3b, 0, 0, 0, 0], 32));
      for (const [k, v] of Object.entries(r)) note(`  ${k}: ${v}`);
      results['reads'] = r;
    },

    async srtest() {
      // Does the flash run a status write cycle at all (BUSY right after WRSR), and does a status write that keeps
      // the lock bits (0xAC: the unused-with-BP=11 TB bit added) go through? Fast path: the adapter's own packets.
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const packets = process.env['JF_HW_D4S_FAST'] === '1';
      note(`  path: ${packets ? "the adapter's packets (0x71, 0x72)" : 'the registers'}`);
      const fast = async (tx: number[], rx: number, flag = 0): Promise<void> => {
        if (packets) {
          const w = await form.UsbWriteSlimVendorBytes(0x72, 0, tx.length, Uint8Array.from(tx));
          if (w === 0) throw new Error(`packet 0x71 failed (tx ${hexs(tx)})`);
          const e = await form.UsbExecSlimSpiCommand(0x72, tx.length, flag, rx & 0xff, rx >> 8);
          if (e === 0) throw new Error(`packet 0x72 failed (tx ${hexs(tx)})`);
          return;
        }
        for (let i = 0; i < tx.length; i++) await wr(0x8800 + i, tx[i]!);
        await form.ExecSlimSpiCommand(port, drv, 0x72, tx.length, flag, rx & 0xff, rx >> 8);
      };
      // RDSR through the fast packets (so it follows the command before it within a few ms); its four status
      // bytes are then read from the buffer on the registers (the adapter's read packet is not used here).
      const fastRdsr = async (): Promise<string> => {
        const t = performance.now();
        await fast([0x05], 4);
        const ms = performance.now() - t;
        return `${hexs(await rdn(0x8801, 4))} (${ms.toFixed(1)} ms)`;
      };
      const burst = async (n: number): Promise<string> => {
        const got: string[] = [];
        for (let i = 0; i < n; i++) got.push(await fastRdsr());
        return got.join(' | ');
      };
      rec('start', await burst(1));
      await fast([0x06], 0);
      rec('WREN', await burst(1));
      await fast([0x9f], 3);
      rec('WREN, RDID', await burst(1));
      await fast([0x06], 0);
      await fast([0x03, 0x00, 0x00, 0x00], 4);
      rec('WREN, READ 03 (blocked)', await burst(1));
      await fast([0x06], 0);
      await fast([0x3b, 0x00, 0x00, 0x00, 0x00], 4);
      rec('WREN, READ 3B', await burst(1));
      await fast([0x04], 0);
      rec('WRDI', await burst(1));
      await fast([0x06], 0);
      await fast([0x01, 0x8c], 0);
      rec('WREN, WRSR 8C', await burst(4));
      await fast([0x06], 0);
      await fast([0x01, 0x00], 0);
      rec('WREN, WRSR 00', await burst(4));
      await fast([0x06], 0);
      await fast([0x02, 0x02, 0xa0, 0x00, 0xff], 0);
      rec('WREN, PP FF @02A000', await burst(4));
      await fast([0x04], 0);
      await fast([0x06], 0);
      await fast([0x01, 0xac], 0);
      rec('WREN, WRSR AC', await burst(4));
      await delay(300);
      const after = await rdsr();
      rec('RDSR 300 ms later', hx(after));
      if (after !== 0x8c) {
        await fast([0x06], 0);
        await fast([0x01, 0x8c], 0);
        await delay(300);
        rec('restored', hx(await rdsr()));
      }
      await fast([0x04], 0);
      rec('end', hx(await rdsr()));
      results['srtest'] = r;
    },

    async scan() {
      // Which command codes the vendor mode answers at all: each code in JF_HW_D4S_SCAN (default 00-FF) sent once
      // with every other register 0, then the task file, the SPI status register and the buffer's first bytes.
      // The known ones (the vendor byte commands, the SPI exec, the outro's F0 and 08, the intro's 89) are left
      // out. A code that takes the drive out of vendor mode is followed by a CK3i power cycle and the intro.
      const [lo, hi] = (process.env['JF_HW_D4S_SCAN'] ?? '00-FF').split('-').map((x) => parseInt(x, 16)) as [
        number,
        number,
      ];
      const known = new Set([0x68, 0x91, 0x1b, 0xf0, 0x08, 0x89]);
      const r: Record<string, string> = {};
      const taskFile = async (): Promise<string> =>
        `st=${hx(await ReadReg8(7))} err=${hx(await ReadReg8(1))} cnt=${hx(await ReadReg8(2))} lba=${hx(
          await ReadReg8(3),
        )} ${hx(await ReadReg8(4))} ${hx(await ReadReg8(5))}`;
      const reenter = async (): Promise<boolean> => {
        for (let attempt = 0; attempt < 5; attempt++) {
          await form.PowerCycleViaComDevice();
          await delay(1500 + attempt * 1000);
          if ((await form.SendSlimVendorIntro()) === 0x72) return true;
        }
        return false;
      };
      const marker = [0x5a, 0xa5, 0x3c, 0xc3];
      let baseline = '';
      for (let code = lo; code <= hi; code++) {
        if (known.has(code)) continue;
        for (let i = 0; i < marker.length; i++) await wr(0x8800 + i, marker[i]!);
        await WriteReg8(6, drv);
        for (const reg of [1, 2, 3, 4, 5]) await WriteReg8(reg, 0);
        await WriteReg8(7, code);
        await delay(5);
        let tf = await taskFile();
        let st = await ReadReg8(7);
        for (let waited = 0; st !== 0x72 && st !== 0x73 && waited < 600; waited += 50) {
          await delay(50);
          st = await ReadReg8(7);
        }
        let line = tf;
        if (st !== 0x72 && st !== 0x73) {
          tf = await taskFile();
          line += ` -> later ${tf}; LEFT VENDOR MODE`;
          const back = await reenter();
          line += back ? ', back after a power cycle' : ', NOT back';
          rec2(code, line);
          if (!back) throw new Error(`vendor mode not regained after command ${hx(code)}`);
          continue;
        }
        const buf = hexs(await rdn(0x8800, 4));
        const sr = hx(await rdsr());
        line += ` buf=${buf} sr=${sr}`;
        if (baseline === '') baseline = line;
        if (line !== baseline || code === lo) rec2(code, line);
      }
      note(`  every other code answered: ${baseline}`);
      results['scan'] = r;
      function rec2(code: number, line: string): void {
        r[hx(code)] = line;
        note(`  ${hx(code)}: ${line}`);
      }
    },

    async survey() {
      // Opcode 3B (dual output read) is not blocked, but only the flash's DO line (IO1) is captured: bits 7, 5, 3
      // and 1 of each byte, two flash bytes to a captured byte. Compared here with the same bits of the stock
      // images in JF_HW_D4S_FW (s0225.bin scrambled, u0225.bin unscrambled); only counts are noted, never bytes.
      const folder = process.env['JF_HW_D4S_FW'] ?? '';
      const images: Record<string, Uint8Array> = {};
      for (const name of ['s0225.bin', 'u0225.bin'])
        images[name] = new Uint8Array(readFileSync(join(folder, name)));
      const half = (image: Uint8Array, addr: number, n: number, even: boolean): number[] => {
        const out: number[] = [];
        const pick = (b: number): number => {
          const v = even ? b << 1 : b;
          return (((v >> 7) & 1) << 3) | (((v >> 5) & 1) << 2) | (((v >> 3) & 1) << 1) | ((v >> 1) & 1);
        };
        for (let j = 0; j < n; j++)
          out.push((pick(image[addr + 2 * j]!) << 4) | pick(image[addr + 2 * j + 1]!));
        return out;
      };
      const r: Record<string, string> = {};
      const want = process.env['JF_HW_D4S_SURVEY'] ?? '';
      const addrs: number[] = [];
      if (want === 'all') for (let a = 0; a < 0x40000; a += 0x1000) addrs.push(a, a + 0x800);
      else
        addrs.push(
          0x000000,
          0x000800,
          0x010000,
          0x020000,
          0x030000,
          0x01f000,
          0x01ff00,
          0x03d000,
          0x03e000,
          0x03e800,
          0x03f000,
        );
      const n = 32;
      for (const addr of addrs) {
        const got = await spi([0x3b, (addr >> 16) & 0xff, (addr >> 8) & 0xff, addr & 0xff, 0], n);
        const ff = got.filter((b) => b === 0xff).length;
        const zero = got.filter((b) => b === 0).length;
        const parts: string[] = [
          ff === n ? 'blank (FF)' : zero === n ? 'all 00' : `data (FF x${ff}, 00 x${zero})`,
        ];
        for (const [name, image] of Object.entries(images)) {
          for (const even of [false, true]) {
            const exp = half(image, addr, n, even);
            const same = exp.filter((b, i) => b === got[i]).length;
            if (same >= n / 2) parts.push(`${name} ${even ? 'even' : 'odd'} bits ${same}/${n}`);
          }
        }
        r[hx(addr, 6)] = parts.join(', ');
        note(`  ${hx(addr, 6)}: ${r[hx(addr, 6)]!}`);
      }
      results['survey'] = r;
    },

    async intros() {
      // From the firmware, not the vendor mode: is 0x89 with LBA low 0xD9 the only way in? After the outro and a
      // CK3i power cycle: the intro commands of the two slims (0x89, 0x8D) with every LBA low value, then every
      // command code with LBA low 0xD9 (the ones the firmware handles or that reset the drive are left out).
      // Whatever does not answer like an unknown command (the first answer seen) is noted; the real intro last,
      // as the control. A try that changes the drive's state is followed by the outro and a power cycle.
      const r: Record<string, string> = {};
      const toFirmware = async (): Promise<string> => {
        await form.SendSlimVendorOutro();
        await form.PowerCycleViaComDevice();
        await delay(2500);
        return `${hx(await ReadReg8(port + 7))}`;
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
        return `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))}`;
      };
      note(`  status after the outro and a power cycle: ${await toFirmware()}`);
      let baseline = '';
      let odd = 0;
      const one = async (cmd: number, lbaLow: number): Promise<void> => {
        const answer = await send(cmd, lbaLow);
        if (baseline === '') {
          baseline = answer;
          note(`  baseline (${hx(cmd)}, LBA low ${hx(lbaLow)}): ${answer}`);
          return;
        }
        if (answer === baseline) return;
        odd++;
        const key = `${hx(cmd)}/${hx(lbaLow)}`;
        r[key] = answer;
        note(`  ${key}: ${answer}`);
        if (odd <= 12) note(`    back in the firmware: ${await toFirmware()}`);
      };
      for (const cmd of [0x89, 0x8d]) {
        for (let v = 0; v <= 0xff; v++) {
          if (cmd === 0x89 && v === 0xd9) continue;
          await one(cmd, v);
          if (odd > 12) break;
        }
      }
      note(`  0x89 and 0x8D with every LBA low value: ${odd} answers unlike the baseline`);
      const skip = new Set([0x89, 0x8d, 0xa0, 0xa1, 0xec, 0xe0, 0xe1, 0xef, 0x08, 0x90]);
      const before = odd;
      for (let cmd = 0; cmd <= 0xff && odd <= 24; cmd++) {
        if (skip.has(cmd)) continue;
        await one(cmd, 0xd9);
      }
      note(`  every other command code with LBA low D9: ${odd - before} answers unlike the baseline`);
      r['baseline'] = baseline;
      const st = await form.SendSlimVendorIntro();
      r['control: the real intro'] = hx(st);
      note(`  control, the real intro: status ${hx(st)}`);
      results['intros'] = r;
    },

    async codes() {
      // What the command codes the scan found (06, 54, D6: JF_HW_D4S_CODES) do, watched for JF_HW_D4S_WATCH ms
      // (6 s): the buffer filled with a pattern, the code sent with JF_HW_D4S_PARAMS (features, count, LBA low,
      // mid, high; all 0), every change of the task file noted, then what is left: the status, whether the
      // vendor byte read still answers, how much of the pattern is left (counts and a hash, never the bytes),
      // the flash's status register, and whether the intro is accepted again. A CK3i power cycle after each.
      const list = (process.env['JF_HW_D4S_CODES'] ?? '06,54,D6').split(',').map((x) => parseInt(x, 16));
      const params = (process.env['JF_HW_D4S_PARAMS'] ?? '00 00 00 00 00')
        .split(' ')
        .map((x) => parseInt(x, 16));
      const watchMs = Number(process.env['JF_HW_D4S_WATCH'] ?? '6000');
      const fill = process.env['JF_HW_D4S_FILL'] !== '0';
      const r: Record<string, string[]> = {};
      const pat = (i: number): number => (i * 7 + 3) & 0xff;
      const taskFile = async (): Promise<string> =>
        `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(
          await ReadReg8(port + 2),
        )} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))}`;
      const summary = (bytes: number[]): string => {
        const zero = bytes.filter((b) => b === 0).length;
        const ff = bytes.filter((b) => b === 0xff).length;
        return `${bytes.length} bytes, 00 x${zero}, FF x${ff}, md5 ${getHashFromBuffer(Uint8Array.from(bytes), bytes.length).slice(0, 8)}`;
      };
      const pattern = async (): Promise<string> => {
        const got = await rdn(0x8800, 512);
        if (got.some((b) => b < 0)) return 'the vendor byte read failed';
        const changed: number[] = [];
        for (let i = 0; i < 512; i++) if (got[i] !== pat(i)) changed.push(i);
        if (changed.length === 0) return 'the pattern is whole';
        return `${changed.length} of 512 bytes changed, offsets ${hx(changed[0]!, 3)}-${hx(changed[changed.length - 1]!, 3)} (${summary(changed.map((i) => got[i]!))})`;
      };
      const reenter = async (): Promise<boolean> => {
        for (let attempt = 0; attempt < 5; attempt++) {
          await form.SendSlimVendorOutro();
          await form.PowerCycleViaComDevice();
          await delay(1500 + attempt * 1000);
          if ((await form.SendSlimVendorIntro()) === 0x72) return true;
        }
        return false;
      };
      for (const code of list) {
        const out: string[] = [];
        const say = (text: string): void => {
          out.push(text);
          note(`    ${text}`);
        };
        note(`  == ${hx(code)}, parameters ${hexs(params)}`);
        if (fill) for (let i = 0; i < 512; i++) await wr(0x8800 + i, pat(i));
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 1, params[0] ?? 0);
        await WriteReg8(port + 2, params[1] ?? 0);
        await WriteReg8(port + 3, params[2] ?? 0);
        await WriteReg8(port + 4, params[3] ?? 0);
        await WriteReg8(port + 5, params[4] ?? 0);
        await WriteReg8(port + 7, code);
        const t0 = performance.now();
        let last = '';
        let drq = false;
        while (performance.now() - t0 < watchMs) {
          const now = await taskFile();
          const at = performance.now() - t0;
          if (now !== last) {
            say(`+${at.toFixed(0)} ms: ${now}`);
            last = now;
          }
          const st = parseInt(now.slice(3, 5), 16);
          if ((st & 0x08) !== 0 && (st & 0x80) === 0) {
            drq = true;
            break;
          }
          await delay(at < 600 ? 5 : 100);
        }
        if (drq) {
          // A PIO data phase: up to 256 words taken while DRQ stays set, summarised only.
          const bytes: number[] = [];
          for (let i = 0; i < 256 && ((await ReadReg8(port + 7)) & 0x08) !== 0; i++) {
            const word = await ReadReg16(port);
            bytes.push(word & 0xff, word >> 8);
          }
          say(`DRQ: read ${summary(bytes)}; then ${await taskFile()}`);
        }
        const st = await ReadReg8(port + 7);
        if (st === 0x72) {
          say(`still in the vendor mode: ${await pattern()}; flash status ${hx(await rdsr())}`);
        } else {
          const first = await rd(0x8800);
          say(
            `not ready (st=${hx(st)}): vendor byte read ${first < 0 ? 'fails' : first === pat(0) ? 'gives the pattern' : 'gives another byte'}`,
          );
          const intro = await form.SendSlimVendorIntro();
          say(`the intro again -> status ${hx(intro)}`);
          if (intro === 0x72) say(`after it: ${await pattern()}; flash status ${hx(await rdsr())}`);
        }
        r[`${hx(code)} ${hexs(params)}`] = out;
        const back = await reenter();
        say(back ? 'vendor mode again after a power cycle' : 'NOT back in the vendor mode');
        if (!back) throw new Error(`vendor mode not regained after command ${hx(code)}`);
      }
      results['codes'] = r;
    },

    async mode31() {
      // Command 06 takes the vendor mode's status from 0x72 to 0x31 and the byte commands still answer. What is
      // different there? The same steps in both states, with raw commands (no wait for a "ready" value): the
      // buffer, RDSR, the JEDEC ID, a read of the first 32 bytes (03, compared with the stock image: counts
      // only), WREN, and JungleFlasher's unlock (WREN, WRSR 00). JF_HW_D4S_MODE31=scan adds every command code
      // sent once in the 0x31 state.
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const folder = process.env['JF_HW_D4S_FW'] ?? '';
      const stock = new Uint8Array(readFileSync(join(folder, 's0225.bin')));
      const raw = async (cmd: number, p: number[]): Promise<{ st: number; low: number }> => {
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 1, p[0] ?? 0);
        await WriteReg8(port + 2, p[1] ?? 0);
        await WriteReg8(port + 3, p[2] ?? 0);
        await WriteReg8(port + 4, p[3] ?? 0);
        await WriteReg8(port + 5, p[4] ?? 0);
        await WriteReg8(port + 7, cmd);
        await WriteReg8(port + 6, drv);
        let st = await ReadReg8(port + 7);
        for (let i = 0; i < 100 && (st & 0x80) !== 0; i++) {
          await delay(2);
          st = await ReadReg8(port + 7);
        }
        return { st, low: await ReadReg8(port + 3) };
      };
      const seen = new Set<number>();
      const w = async (off: number, data: number): Promise<void> => {
        seen.add((await raw(0x68, [0, 0, data, off & 0xff, off >> 8])).st);
      };
      const g = async (off: number): Promise<number> => {
        const a = await raw(0x91, [0, 0, 0, off & 0xff, off >> 8]);
        seen.add(a.st);
        return a.low;
      };
      const x = async (tx: number[], rx: number, flag = 0): Promise<number[]> => {
        for (let i = 0; i < tx.length; i++) await w(i, tx[i]!);
        seen.add((await raw(0x1b, [tx.length, flag, 0, rx & 0xff, rx >> 8])).st);
        await delay(3);
        const out: number[] = [];
        for (let i = 0; i < rx; i++) out.push(await g(tx.length + i));
        return out;
      };
      const steps = async (label: string): Promise<void> => {
        seen.clear();
        await w(0x40, 0xa7);
        rec(`${label} buffer byte`, hx(await g(0x40)));
        rec(`${label} RDSR`, hexs(await x([0x05], 2)));
        rec(`${label} JEDEC`, hexs(await x([0x9f], 3)));
        const got = await x([0x03, 0, 0, 0], 32);
        const same = got.filter((b, i) => b === stock[i]).length;
        const zero = got.filter((b) => b === 0).length;
        rec(`${label} READ 03 @000000`, `${same}/32 bytes as the stock image, 00 x${zero}`);
        await x([0x06], 0);
        rec(`${label} WREN`, hexs(await x([0x05], 1)));
        await x([0x06], 0);
        await x([0x01, 0x00], 0);
        const a = hexs(await x([0x05], 1));
        await delay(100);
        rec(`${label} WREN, WRSR 00`, `${a}, 100 ms later ${hexs(await x([0x05], 1))}`);
        await x([0x04], 0);
        rec(`${label} WRDI`, hexs(await x([0x05], 1)));
        rec(`${label} statuses seen`, [...seen].map((v) => hx(v)).join(' '));
      };
      await steps('0x72:');
      const a = await raw(0x06, []);
      rec('command 06', `status ${hx(a.st)}`);
      await steps('0x31:');
      const again = await raw(0x06, []);
      rec('command 06 again', `status ${hx(again.st)}`);
      if (process.env['JF_HW_D4S_MODE31'] === 'scan') {
        const known = new Set([0x68, 0x91, 0x1b, 0xf0, 0x08, 0x89, 0x54, 0xd6, 0x90]);
        let base = -1;
        for (let code = 0; code <= 0xff; code++) {
          if (known.has(code)) continue;
          const st = (await raw(code, [])).st;
          if (base < 0) base = st;
          if (st !== base) {
            rec(`in that state, command ${hx(code)}`, `status ${hx(st)}`);
            if ((st & 0x80) !== 0) break;
            base = st;
          }
        }
        rec('in that state, every other command', `status ${hx(base)}`);
      }
      const intro = await form.SendSlimVendorIntro();
      rec('the intro', `status ${hx(intro)}`);
      rec('RDSR at the end', hx(await rdsr()));
      results['mode31'] = r;
    },

    async exec() {
      // Command 06 answers status 0x31 at once (the next command gives 0x72 again); 54 and D6 leave the drive
      // busy (0xB2) until a power cycle. Two questions:
      //   sweep  does any parameter change 06's answer? Each of features, count and the three LBA bytes through
      //          every value on its own, then all five together.
      //   call   do 54 and D6 run the 512-byte buffer as code? The buffer filled with RET (0x22): a call into it
      //          comes straight back. Then with NOPs and LJMP 0 at its end: a jump into it restarts the controller.
      // JF_HW_D4S_EXEC picks the parts (default both).
      const parts = (process.env['JF_HW_D4S_EXEC'] ?? 'sweep,call').split(',');
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const send = async (cmd: number, p: number[]): Promise<void> => {
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 1, p[0] ?? 0);
        await WriteReg8(port + 2, p[1] ?? 0);
        await WriteReg8(port + 3, p[2] ?? 0);
        await WriteReg8(port + 4, p[3] ?? 0);
        await WriteReg8(port + 5, p[4] ?? 0);
        await WriteReg8(port + 7, cmd);
        await WriteReg8(port + 6, drv);
      };
      const taskFile = async (): Promise<string> =>
        `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(
          await ReadReg8(port + 2),
        )} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))}`;
      const reenter = async (): Promise<boolean> => {
        for (let attempt = 0; attempt < 5; attempt++) {
          await form.SendSlimVendorOutro();
          await form.PowerCycleViaComDevice();
          await delay(1500 + attempt * 1000);
          if ((await form.SendSlimVendorIntro()) === 0x72) return true;
        }
        return false;
      };
      if (parts.includes('sweep')) {
        const names = ['features', 'count', 'LBA low', 'LBA mid', 'LBA high', 'all five'];
        let odd = 0;
        for (let which = 0; which < 6 && odd < 20; which++) {
          for (let v = 1; v <= 0xff && odd < 20; v++) {
            const pr = which === 5 ? [v, v, v, v, v] : [0, 0, 0, 0, 0].map((z, i) => (i === which ? v : z));
            await send(0x06, pr);
            let st = await ReadReg8(port + 7);
            for (let i = 0; i < 50 && (st & 0x80) !== 0; i++) {
              await delay(2);
              st = await ReadReg8(port + 7);
            }
            const tf = await taskFile();
            const expect31 = `st=31 err=${hx(pr[0]!)} cnt=${hx(pr[1]!)} lba=${hx(pr[2]!)} ${hx(pr[3]!)} ${hx(pr[4]!)}`;
            if (tf !== expect31) {
              odd++;
              rec(`06 with ${names[which]!} ${hx(v)}`, tf);
              if ((st & 0x80) !== 0) {
                const back = await reenter();
                note(`    busy: ${back ? 'vendor mode again after a power cycle' : 'NOT back'}`);
                if (!back) throw new Error('vendor mode not regained');
              }
            }
            // The next command gives 0x72 again: a buffer read, which changes nothing.
            await send(0x91, [0, 0, 0, 0, 0]);
          }
        }
        rec('06 sweep', `${odd} answers unlike status 31 with the registers as written`);
      }
      if (parts.includes('call')) {
        const trial = async (
          label: string,
          code: number,
          fill: (i: number) => number,
          watchMs: number,
        ): Promise<void> => {
          for (let i = 0; i < 512; i++) await wr(0x8800 + i, fill(i));
          await send(code, []);
          const t0 = performance.now();
          let last = '';
          const seen: string[] = [];
          while (performance.now() - t0 < watchMs) {
            const now = await taskFile();
            const at = performance.now() - t0;
            if (now !== last) {
              seen.push(`+${at.toFixed(0)} ms ${now}`);
              last = now;
            }
            if (now.startsWith('st=72')) break;
            await delay(at < 300 ? 2 : 50);
          }
          let tail: string;
          if (last.startsWith('st=72')) {
            const got = await rdn(0x8800, 512);
            const changed = got.filter((b, i) => b !== fill(i)).length;
            tail = `; back at 0x72, ${changed} buffer bytes changed, flash status ${hx(await rdsr())}`;
          } else {
            const intro = await form.SendSlimVendorIntro();
            tail = `; the intro then -> ${hx(intro)}`;
            if (intro === 0x72) {
              const got = await rdn(0x8800, 512);
              tail += `, ${got.filter((b, i) => b !== fill(i)).length} buffer bytes changed`;
            }
            const back = await reenter();
            tail += back ? '; vendor mode again after a power cycle' : '; NOT back';
            if (!back) throw new Error('vendor mode not regained');
          }
          rec(label, seen.join(' | ') + tail);
        };
        const sled = (i: number): number => (i === 509 ? 0x02 : 0x00);
        for (const code of [0x54, 0xd6]) {
          await trial(`${hx(code)}, buffer all RET`, code, () => 0x22, 1500);
          await trial(`${hx(code)}, buffer NOPs then LJMP 0`, code, sled, 4000);
        }
      }
      results['exec'] = r;
    },

    async pio06() {
      // Command 06 with LBA low not 0 raises DRQ (status 0x39): a PIO data phase. Which way, how long, and what
      // data? Each trial in JF_HW_D4S_PIO ("low mid high" triples, separated by commas; default "01 00 00"): the
      // buffer filled with a pattern, the command, then words read from the data register while DRQ stays set
      // (up to 4096). What was read is only described: its length, where it is found in the stock images or in
      // the pattern, a hash. If DRQ does not move for reads, JF_HW_D4S_PIO_OUT=1 writes 256 words of a second
      // pattern instead and looks at the buffer. A power cycle after a trial that does not come back to 0x72.
      const folder = process.env['JF_HW_D4S_FW'] ?? '';
      const stock: Record<string, Buffer> = {
        's0225.bin': readFileSync(join(folder, 's0225.bin')),
        'u0225.bin': readFileSync(join(folder, 'u0225.bin')),
      };
      const trials = (process.env['JF_HW_D4S_PIO'] ?? '01 00 00').split(',').map((t) =>
        t
          .trim()
          .split(' ')
          .map((x) => parseInt(x, 16)),
      );
      const out = process.env['JF_HW_D4S_PIO_OUT'] === '1';
      const pioTx = (process.env['JF_HW_D4S_PIO_TX'] ?? '')
        .split(' ')
        .filter(Boolean)
        .map((x) => parseInt(x, 16));
      const pioData = (process.env['JF_HW_D4S_PIO_DATA'] ?? '')
        .split(' ')
        .filter(Boolean)
        .map((x) => parseInt(x, 16));
      const pioFill = process.env['JF_HW_D4S_PIO_FILL'];
      const outByte = (i: number): number =>
        i < pioData.length ? pioData[i]! : pioFill !== undefined ? parseInt(pioFill, 16) : pat2(i);
      const pioCmd = parseInt(process.env['JF_HW_D4S_PIO_CMD'] ?? '06', 16);
      const writeMax = Number(process.env['JF_HW_D4S_PIO_WRITE'] ?? '4096');
      const readMax = Number(process.env['JF_HW_D4S_PIO_READ'] ?? '8192');
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const pat = (i: number): number => (i * 7 + 3) & 0xff;
      const pat2 = (i: number): number => (i * 13 + 0x51) & 0xff;
      const taskFile = async (): Promise<string> =>
        `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(
          await ReadReg8(port + 2),
        )} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))}`;
      const describe = (bytes: number[]): string => {
        if (bytes.length === 0) return 'nothing';
        const b = Buffer.from(bytes);
        const zero = bytes.filter((v) => v === 0).length;
        const ff = bytes.filter((v) => v === 0xff).length;
        const parts = [
          `${bytes.length} bytes`,
          `00 x${zero}`,
          `FF x${ff}`,
          `md5 ${getHashFromBuffer(Uint8Array.from(bytes), bytes.length).slice(0, 8)}`,
        ];
        const head = b.subarray(0, Math.min(64, b.length));
        for (const [name, image] of Object.entries(stock)) {
          const whole = image.indexOf(b);
          if (whole >= 0) parts.push(`all of it is ${name} at ${hx(whole, 6)}`);
          else {
            const at = image.indexOf(head);
            if (at >= 0 && zero + ff < bytes.length) {
              let same = 0;
              while (same < b.length && at + same < image.length && image[at + same] === b[same]) same++;
              parts.push(`its first ${same} bytes are ${name} at ${hx(at, 6)}`);
            }
          }
        }
        const asPattern = bytes.filter((v, i) => v === pat(i % 512)).length;
        if (asPattern > bytes.length / 2) parts.push(`${asPattern} bytes are the buffer's pattern`);
        return parts.join(', ');
      };
      const reenter = async (): Promise<boolean> => {
        for (let attempt = 0; attempt < 5; attempt++) {
          await form.SendSlimVendorOutro();
          await form.PowerCycleViaComDevice();
          await delay(1500 + attempt * 1000);
          if ((await form.SendSlimVendorIntro()) === 0x72) return true;
        }
        return false;
      };
      for (const t3 of trials) {
        const t = t3.length >= 5 ? t3.slice(2) : t3;
        const feat = t3.length >= 5 ? t3[0]! : 0;
        const cnt = t3.length >= 5 ? t3[1]! : 0;
        const label = `${hx(pioCmd)} with features ${hx(feat)}, count ${hx(cnt)}, LBA ${hexs(t)}`;
        for (let i = 0; i < 512; i++) await wr(0x8800 + i, pat(i));
        for (let i = 0; i < pioTx.length; i++) await wr(0x8800 + i, pioTx[i]!);
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 1, feat);
        await WriteReg8(port + 2, cnt);
        await WriteReg8(port + 3, t[0] ?? 0);
        await WriteReg8(port + 4, t[1] ?? 0);
        await WriteReg8(port + 5, t[2] ?? 0);
        await WriteReg8(port + 7, pioCmd);
        await WriteReg8(port + 6, drv);
        await delay(3);
        const first = await taskFile();
        const bytes: number[] = [];
        let st = await ReadReg8(port + 7);
        const changes: string[] = [];
        let lastSt = st;
        while (bytes.length < readMax && (st & 0x88) === 0x08) {
          const word = await ReadReg16(port);
          bytes.push(word & 0xff, word >> 8);
          if (bytes.length % 32 === 0 || bytes.length < 16) {
            st = await ReadReg8(port + 7);
            if (st !== lastSt) {
              changes.push(`after ${bytes.length} bytes st=${hx(st)}`);
              lastSt = st;
            }
            for (let i = 0; i < 100 && (st & 0x80) !== 0; i++) {
              await delay(2);
              st = await ReadReg8(port + 7);
            }
          }
        }
        if (bytes.length > 0)
          writeFileSync(
            join(outFolder, `pio${hx(pioCmd)}-${t3.map((v) => hx(v)).join('')}.bin`),
            Uint8Array.from(bytes),
          );
        let line = `${first}; read ${describe(bytes)}; ${changes.join(', ') || 'no status change'}; then ${await taskFile()}`;
        st = await ReadReg8(port + 7);
        if (out && (st & 0x88) === 0x08) {
          let written = 0;
          while (written < writeMax && ((await ReadReg8(port + 7)) & 0x88) === 0x08) {
            await WriteReg16(port, outByte(written) | (outByte(written + 1) << 8));
            written += 2;
          }
          line += `; wrote ${written} bytes, then ${await taskFile()}`;
          for (let i = 0; i < 30 && (await ReadReg8(port + 7)) !== 0x72; i++) await delay(50);
          line += `, 1.5 s at most later ${await taskFile()}`;
        }
        // Back to a known state: a buffer read (0x72 if the vendor mode still answers).
        const probe = await rd(0x8800);
        st = await ReadReg8(port + 7);
        if (st === 0x72) {
          const got = await rdn(0x8800, 512);
          const asPat = got.filter((b, i) => b === pat(i)).length;
          const asPat2 = got.filter((b, i) => b === outByte(i)).length;
          const id = Buffer.from(got).indexOf(Buffer.from([0xef, 0x30, 0x12]));
          line += `; the JEDEC ID ${id < 0 ? 'is not in the buffer' : 'is in the buffer at ' + hx(id, 3)}`;
          line += `; vendor mode answers (first byte ${probe === pat(0) ? 'the pattern' : 'changed'}), buffer: ${asPat} bytes the pattern, ${asPat2} what was sent`;
        } else {
          const back = await reenter();
          line += `; status ${hx(st)}, ${back ? 'vendor mode again after a power cycle' : 'NOT back'}`;
          if (!back) throw new Error('vendor mode not regained');
        }
        rec(label, line);
      }
      results['pio06'] = r;
    },

    async exits() {
      // Are 54 and D6 ways out of the vendor mode, like the outro's F0? Each of F0, 54 and D6 (JF_HW_D4S_CODES)
      // sent with every register 0 and watched for 1.5 s, then DEVICE RESET (08) and watched for 3 s, then
      // whether the firmware answers (the intro). A CK3i power cycle after each.
      const list = (process.env['JF_HW_D4S_CODES'] ?? 'F0,54,D6').split(',').map((x) => parseInt(x, 16));
      const r: Record<string, string> = {};
      const taskFile = async (): Promise<string> =>
        `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(
          await ReadReg8(port + 2),
        )} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))}`;
      const watch = async (ms: number): Promise<string> => {
        const t0 = performance.now();
        let last = '';
        const seen: string[] = [];
        while (performance.now() - t0 < ms) {
          const now = await taskFile();
          const at = performance.now() - t0;
          if (now !== last) {
            seen.push(`+${at.toFixed(0)} ms ${now}`);
            last = now;
          }
          await delay(at < 300 ? 2 : 50);
        }
        return seen.join(' | ');
      };
      const command = async (cmd: number): Promise<void> => {
        await WriteReg8(port + 6, drv);
        for (const reg of [1, 2, 3, 4, 5]) await WriteReg8(port + reg, 0);
        await WriteReg8(port + 7, cmd);
      };
      const reenter = async (): Promise<boolean> => {
        for (let attempt = 0; attempt < 5; attempt++) {
          await form.SendSlimVendorOutro();
          await form.PowerCycleViaComDevice();
          await delay(1500 + attempt * 1000);
          if ((await form.SendSlimVendorIntro()) === 0x72) return true;
        }
        return false;
      };
      for (const code of list) {
        await command(code);
        const a = await watch(1500);
        await command(0x08);
        const b = await watch(3000);
        const intro = await form.SendSlimVendorIntro();
        const line = `${a}; then 08: ${b}; then the intro -> ${hx(intro)}`;
        r[hx(code)] = line;
        note(`  ${hx(code)}: ${line}`);
        const back = await reenter();
        note(`    ${back ? 'vendor mode again after a power cycle' : 'NOT back'}`);
        if (!back) throw new Error('vendor mode not regained');
      }
      results['exits'] = r;
    },

    async hang() {
      // 54 and D6 leave the drive busy (0xB2) whatever follows, DEVICE RESET included. Do any parameters change
      // that? A few values of features, count and the LBA bytes for each, watched for 1.2 s; a power cycle after
      // each trial that does not come back to 0x72.
      const r: Record<string, string> = {};
      const taskFile = async (): Promise<string> =>
        `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(
          await ReadReg8(port + 2),
        )} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))}`;
      const reenter = async (): Promise<boolean> => {
        for (let attempt = 0; attempt < 5; attempt++) {
          await form.SendSlimVendorOutro();
          await form.PowerCycleViaComDevice();
          await delay(1500 + attempt * 1000);
          if ((await form.SendSlimVendorIntro()) === 0x72) return true;
        }
        return false;
      };
      const sets: number[][] = [
        [1, 0, 0, 0, 0],
        [0, 1, 0, 0, 0],
        [0, 0, 1, 0, 0],
        [0, 0, 0, 1, 0],
        [0, 0, 0, 0, 1],
        [1, 1, 1, 1, 1],
        [0xff, 0xff, 0xff, 0xff, 0xff],
        [0, 0, 0xd9, 0, 0],
        [0, 0, 0, 0, 0x80],
        [0, 0, 0, 0, 0x88],
      ];
      let same = 0;
      for (const code of [0x54, 0xd6]) {
        for (const pr of sets) {
          await WriteReg8(port + 6, drv);
          for (let i = 0; i < 5; i++) await WriteReg8(port + 1 + i, pr[i]!);
          await WriteReg8(port + 7, code);
          const t0 = performance.now();
          let last = '';
          const seen: string[] = [];
          while (performance.now() - t0 < 1200) {
            const now = await taskFile();
            const at = performance.now() - t0;
            if (now !== last) {
              seen.push(`+${at.toFixed(0)} ms ${now}`);
              last = now;
            }
            if (now.startsWith('st=72')) break;
            await delay(at < 300 ? 2 : 50);
          }
          const expected = `st=B2 err=${hx(pr[0]!)} cnt=${hx(pr[1]!)} lba=${hx(pr[2]!)} ${hx(pr[3]!)} ${hx(pr[4]!)}`;
          const key = `${hx(code)} with ${hexs(pr)}`;
          if (seen.length === 1 && last === expected) same++;
          else {
            r[key] = seen.join(' | ');
            note(`  ${key}: ${r[key]!}`);
          }
          if (!last.startsWith('st=72')) {
            const back = await reenter();
            if (!back) throw new Error('vendor mode not regained');
          } else {
            note(`    came back: flash status ${hx(await rdsr())}`);
          }
        }
      }
      r['busy at once and for 1.2 s, registers as written'] = `${same} of ${2 * sets.length} trials`;
      note(`  busy at once and for 1.2 s, the registers as written: ${same} of ${2 * sets.length} trials`);
      results['hang'] = r;
    },

    async flags() {
      // The SPI exec command (1B) takes a flag in the count register (JungleFlasher uses 0, and 1 for a page
      // program's data) and leaves LBA low 0. Does any other value of either change what a status write does?
      // For each: WREN (as usual), then WRSR AC (the lock bits kept, one unused bit added) sent with that value,
      // then RDSR (as usual). Anything but 8C is noted and 8C written back the same way. A value that leaves
      // the drive busy is followed by a power cycle.
      const r: Record<string, string> = {};
      const reenter = async (): Promise<boolean> => {
        for (let attempt = 0; attempt < 5; attempt++) {
          await form.SendSlimVendorOutro();
          await form.PowerCycleViaComDevice();
          await delay(1500 + attempt * 1000);
          if ((await form.SendSlimVendorIntro()) === 0x72) return true;
        }
        return false;
      };
      const execWith = async (tx: number[], flag: number, low: number): Promise<number> => {
        for (let i = 0; i < tx.length; i++) await wr(0x8800 + i, tx[i]!);
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 1, tx.length);
        await WriteReg8(port + 2, flag);
        await WriteReg8(port + 3, low);
        await WriteReg8(port + 4, 0);
        await WriteReg8(port + 5, 0);
        await WriteReg8(port + 7, 0x1b);
        await WriteReg8(port + 6, drv);
        let st = await ReadReg8(port + 7);
        for (let i = 0; i < 150 && st !== 0x72; i++) {
          await delay(2);
          st = await ReadReg8(port + 7);
        }
        return st;
      };
      let plain = 0;
      let stuck = 0;
      const one = async (flag: number, low: number): Promise<void> => {
        const key = `flag ${hx(flag)}, LBA low ${hx(low)}`;
        await spi([0x06], 0);
        const st = await execWith([0x01, 0xac], flag, low);
        if (st !== 0x72) {
          stuck++;
          const back = await reenter();
          r[key] = `status ${hx(st)}, ${back ? 'back after a power cycle' : 'NOT back'}`;
          note(`  ${key}: ${r[key]!}`);
          if (!back) throw new Error('vendor mode not regained');
          return;
        }
        await delay(20);
        const sr = await rdsr();
        if (sr === 0x8c) {
          plain++;
          return;
        }
        r[key] = `RDSR ${hx(sr)}`;
        note(`  ${key}: RDSR ${hx(sr)}`);
        if (sr !== 0x8e) {
          await spi([0x06], 0);
          await execWith([0x01, 0x8c], flag, low);
          await delay(50);
          note(`    8C written back the same way: RDSR ${hx(await rdsr())}`);
        } else {
          await spi([0x04], 0);
        }
      };
      for (let flag = 0; flag <= 0xff && stuck < 12; flag++) await one(flag, 0);
      for (let low = 1; low <= 0xff && stuck < 12; low++) await one(0, low);
      r['status register still 8C after'] = `${plain} of 511 values`;
      note(`  the status register stayed 8C for ${plain} of 511 values; ${stuck} left the drive busy`);
      note(`  RDSR at the end: ${hx(await rdsr())}`);
      results['flags'] = r;
    },

    async oob() {
      // D6 reads the buffer in bulk, 256 bytes for each unit of the count register. The buffer is 512 bytes: what
      // comes after them? The buffer filled with a pattern (its two halves different), D6 with JF_HW_D4S_OOB_COUNT
      // (hex, default 20: 8192 bytes), read with the adapter's block packet, saved in the output folder as
      // oobD6-<count>.bin and only described here: which 512-byte blocks are the pattern again (the address
      // wrapping) and what the rest looks like (counts, a hash).
      const count = parseInt(process.env['JF_HW_D4S_OOB_COUNT'] ?? '20', 16);
      const lba = (process.env['JF_HW_D4S_OOB_LBA'] ?? '00 00 00').split(' ').map((x) => parseInt(x, 16));
      const feat = parseInt(process.env['JF_HW_D4S_OOB_FEAT'] ?? '00', 16);
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const pat = (i: number): number => (i < 256 ? i * 7 + 3 : i * 11 + 5) & 0xff;
      const taskFile = async (): Promise<string> =>
        `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(
          await ReadReg8(port + 2),
        )} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))}`;
      if (process.env['JF_HW_D4S_OOB_FILL'] !== '0')
        for (let i = 0; i < 512; i++) await wr(0x8800 + i, pat(i));
      await WriteReg8(port + 6, drv);
      await WriteReg8(port + 1, feat);
      await WriteReg8(port + 2, count);
      await WriteReg8(port + 3, lba[0] ?? 0);
      await WriteReg8(port + 4, lba[1] ?? 0);
      await WriteReg8(port + 5, lba[2] ?? 0);
      await WriteReg8(port + 7, 0xd6);
      await WriteReg8(port + 6, drv);
      await delay(3);
      rec('after the command', await taskFile());
      const want = (count === 0 ? 0 : count * 256) + feat;
      const bytes: number[] = [];
      const block = new Uint8Array(64);
      const changes: string[] = [];
      let st = await ReadReg8(port + 7);
      let lastSt = st;
      while (bytes.length < want + 4096) {
        for (let i = 0; i < 200 && (st & 0x80) !== 0; i++) {
          await delay(2);
          st = await ReadReg8(port + 7);
        }
        if (st !== lastSt) {
          changes.push(`at ${bytes.length} bytes st=${hx(st)} (${await taskFile()})`);
          lastSt = st;
        }
        if ((st & 0x88) !== 0x08) break;
        const n = Math.min(64, Math.max(2, want - bytes.length));
        await UsbReadBlock2(block, n);
        for (let i = 0; i < n; i++) bytes.push(block[i]!);
        st = await ReadReg8(port + 7);
      }
      rec('status changes', changes.join(' | ') || 'none');
      rec('read', `${bytes.length} bytes of ${want}; then ${await taskFile()}`);
      writeFileSync(
        join(outFolder, `oobD6-${hx(count)}-${lba.map((v) => hx(v)).join('')}-${hx(feat)}.bin`),
        Uint8Array.from(bytes),
      );
      const kinds: string[] = [];
      for (let off = 0; off + 512 <= bytes.length; off += 512) {
        const chunk = bytes.slice(off, off + 512);
        const asPat = chunk.filter((b, i) => b === pat(i)).length;
        const zero = chunk.filter((b) => b === 0).length;
        const ff = chunk.filter((b) => b === 0xff).length;
        kinds.push(asPat === 512 ? 'P' : asPat > 400 ? 'p' : zero === 512 ? '0' : ff === 512 ? 'F' : 'x');
      }
      rec('512-byte blocks (P the pattern, p nearly, 0 zeros, F FF, x other)', kinds.join(''));
      const probe = await rd(0x8800);
      st = await ReadReg8(port + 7);
      rec(
        'afterwards',
        `status ${hx(st)}, the first buffer byte ${probe === pat(0) ? 'is the pattern' : 'is not the pattern'}`,
      );
      results['oob'] = r;
    },

    async warm() {
      // The vendor mode's 512-byte buffer is the firmware's own XDATA 0x8000-0x81FF (its CDB at 0x8068, its
      // sense at 0x808F, 0x803F and 0x8066). Does what is written there survive F0, the way back to the
      // firmware? The sense bytes set to a marker in the vendor mode, F0 (without the outro's DEVICE RESET),
      // then REQUEST SENSE twice and an INQUIRY from the firmware.
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const marker = (process.env['JF_HW_D4S_WARM'] ?? '0E 5A A5').split(' ').map((x) => parseInt(x, 16));
      rec('in the vendor mode: the CDB area (0x68..0x73)', hexs(await rdn(0x8868, 12)));
      rec(
        'in the vendor mode: sense key, ASC, ASCQ',
        `${hx(await rd(0x888f))} ${hx(await rd(0x883f))} ${hx(await rd(0x8866))}`,
      );
      await wr(0x888f, marker[0]!);
      await wr(0x883f, marker[1]!);
      await wr(0x8866, marker[2]!);
      rec('written', `${hx(await rd(0x888f))} ${hx(await rd(0x883f))} ${hx(await rd(0x8866))}`);
      // JF_HW_D4S_WARM_SEED=1: the whole page filled with a pattern first, to see after the exit which of its
      // bytes the firmware's restart left alone (only counts and ranges are logged, never the bytes).
      const seed = process.env['JF_HW_D4S_WARM_SEED'] === '1';
      const pattern = (i: number): number => ((i * 37 + 11) ^ (i >> 8)) & 0xff;
      if (seed) {
        for (let i = 0; i < 512; i++) await wr(0x8800 + i, pattern(i));
        const back = await rdn(0x8800, 512);
        rec('seeded', `${back.filter((b, i) => b === pattern(i)).length} of 512 bytes read back as written`);
      }
      await WriteReg8(port + 6, drv);
      await WriteReg8(port + 7, 0xf0);
      await delay(20);
      rec(
        'after F0',
        `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(await ReadReg8(port + 2))} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))}`,
      );
      const dev = drv === 0xa0 ? 0 : 0x10;
      const sense = async (): Promise<string> => {
        const ctx = new AtaContext();
        InitAtaContext(ctx, port, 0, 1, 3000);
        const cdb = new Uint8Array(12);
        cdb[0] = 0x03;
        cdb[4] = 18;
        const data = new Uint8Array(18);
        const done: Ref = { value: 0 };
        const result = await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 18, 1, ctx);
        return `result ${result}, ${done.value} bytes, key ${hx(data[2]! & 0x0f)} ASC ${hx(data[12]!)} ASCQ ${hx(data[13]!)}`;
      };
      if (process.env['JF_HW_D4S_WARM_RESET'] === '1') {
        await delay(280);
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 7, 0x08);
        await delay(20);
        rec('after DEVICE RESET', `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))}`);
      }
      const inquiry = async (): Promise<string> => {
        const ctx = new AtaContext();
        InitAtaContext(ctx, port, 0, 1, 1500);
        const cdb = new Uint8Array(12);
        cdb[0] = 0x12;
        cdb[4] = 36;
        const data = new Uint8Array(36);
        const done: Ref = { value: 0 };
        const result = await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 36, 1, ctx);
        const text = String.fromCharCode(...data.subarray(8, 36)).replace(/[^\x20-\x7e]/g, '.');
        return `result ${result}, ${done.value} bytes, "${text}", status ${hx(await ReadReg8(port + 7))}`;
      };
      const t0 = performance.now();
      let last = '';
      let alive = false;
      while (performance.now() - t0 < 12000) {
        const first = await sense();
        const at = performance.now() - t0;
        if (first !== last) {
          note(`    +${at.toFixed(0)} ms REQUEST SENSE: ${first}`);
          last = first;
        }
        if (first.startsWith('result 0')) {
          alive = true;
          break;
        }
        await delay(400);
      }
      rec('the firmware answered', alive ? `yes, ${last}` : 'no, not in 12 s');
      if (alive) {
        rec('REQUEST SENSE again', await sense());
        rec('INQUIRY', await inquiry());
        rec('REQUEST SENSE after it', await sense());
      }
      if (seed && alive) {
        const intro = await form.SendSlimVendorIntro();
        rec('the intro after the exit', `status ${hx(intro)}`);
        if (intro === 0x72) {
          const now = await rdn(0x8800, 512);
          const kept: string[] = [];
          let from = -1;
          let count = 0;
          for (let i = 0; i <= 512; i++) {
            const same = i < 512 && now[i] === pattern(i);
            if (same) count++;
            if (same && from < 0) from = i;
            if (!same && from >= 0) {
              kept.push(from === i - 1 ? hx(from, 3) : `${hx(from, 3)}-${hx(i - 1, 3)}`);
              from = -1;
            }
          }
          rec('pattern bytes still there', `${count} of 512`);
          rec('zero bytes', `${now.filter((b) => b === 0).length} of 512`);
          if (count > 0) rec('where', kept.slice(0, 60).join(' '));
        }
      }
      results['warm'] = r;
    },

    async alive() {
      // Between F0 and the DEVICE RESET that JungleFlasher's outro always sends: is the firmware running, and
      // with its variable page as the vendor mode left it? The page left alone or filled first
      // (JF_HW_D4S_ALIVE_SEED: pattern, zero or ff), F0, a wait (JF_HW_D4S_ALIVE_WAIT ms, default 300), then
      // commands the firmware answers itself: CHECK POWER MODE (E5), an unknown one (EC), IDENTIFY PACKET DEVICE
      // (A1, its 512 bytes compared with JF_HW_D4S_REF's Identify.bin: counts only), and REQUEST SENSE. If the
      // answers change with the seed, the firmware is running on the page as written.
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const seed = process.env['JF_HW_D4S_ALIVE_SEED'] ?? '';
      const wait = Number(process.env['JF_HW_D4S_ALIVE_WAIT'] ?? '300');
      const taskFile = async (): Promise<string> =>
        `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(
          await ReadReg8(port + 2),
        )} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))}`;
      const fill = (i: number): number =>
        seed === 'zero' ? 0 : seed === 'ff' ? 0xff : ((i * 37 + 11) ^ (i >> 8)) & 0xff;
      if (seed) {
        for (let i = 0; i < 512; i++) await wr(0x8800 + i, fill(i));
        const back = await rdn(0x8800, 512);
        rec(
          'seeded',
          `${seed}: ${back.filter((b, i) => b === fill(i)).length} of 512 bytes read back as written`,
        );
      } else rec('seeded', 'no: the page as the firmware left it');
      // The firmware's locked flag is bit 0 of XDATA 0x802D, offset 0x2D of this page, and MODE SENSE page 26
      // reports it. JF_HW_D4S_ALIVE_FLAG=read notes the byte; =clear also writes it back with bit 0 clear. The
      // page 26 read after the exit then shows whether a change made here reaches the running firmware.
      const flagTest = process.env['JF_HW_D4S_ALIVE_FLAG'] ?? '';
      if (flagTest) {
        const before = await rd(0x882d);
        rec('offset 2D in the vendor mode', hx(before));
        if (flagTest === 'clear') {
          await wr(0x882d, before & 0xfe);
          rec('offset 2D after writing it with bit 0 clear', hx(await rd(0x882d)));
        }
      }
      await WriteReg8(port + 6, drv);
      await WriteReg8(port + 7, 0xf0);
      await delay(20);
      rec('after F0', await taskFile());
      await delay(wait);
      rec(`${wait} ms later`, await taskFile());
      const command = async (code: number, limit = 1500): Promise<string> => {
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 1, 0);
        await WriteReg8(port + 2, 0);
        await WriteReg8(port + 3, 0);
        await WriteReg8(port + 4, 0);
        await WriteReg8(port + 5, 0);
        await WriteReg8(port + 7, code);
        const t0 = performance.now();
        await delay(2);
        let st = await ReadReg8(port + 7);
        while ((st & 0x80) !== 0 && performance.now() - t0 < limit) {
          await delay(2);
          st = await ReadReg8(port + 7);
        }
        return `${await taskFile()} after ${(performance.now() - t0).toFixed(0)} ms`;
      };
      rec('E5 (check power mode)', await command(0xe5));
      rec('EC (not a command of this drive)', await command(0xec));
      {
        const answer = await command(0xa1);
        const bytes: number[] = [];
        const block = new Uint8Array(64);
        let st = await ReadReg8(port + 7);
        while ((st & 0x88) === 0x08 && bytes.length < 1024) {
          await UsbReadBlock2(block, 64);
          for (let i = 0; i < 64; i++) bytes.push(block[i]!);
          st = await ReadReg8(port + 7);
        }
        let match = 'no reference';
        const folder = process.env['JF_HW_D4S_REF'] ?? '';
        if (folder && bytes.length >= 512) {
          const ref = readFileSync(join(folder, 'Identify.bin'));
          let same = 0;
          let swapped = 0;
          for (let i = 0; i < 512 && i < ref.length; i++) {
            if (bytes[i] === ref[i]) same++;
            if (bytes[i] === ref[i ^ 1]) swapped++;
          }
          match = `${same} of 512 bytes as Identify.bin (${swapped} with the bytes of each word swapped)`;
        }
        rec(
          'A1 (identify packet device)',
          `${answer}; ${bytes.length} bytes read, ${match}; then ${await taskFile()}`,
        );
      }
      const dev = drv === 0xa0 ? 0 : 0x10;
      {
        const ctx = new AtaContext();
        InitAtaContext(ctx, port, 0, 1, 2000);
        const cdb = new Uint8Array(12);
        cdb[0] = 0x03;
        cdb[4] = 18;
        const data = new Uint8Array(18);
        const done: Ref = { value: 0 };
        const t0 = performance.now();
        const result = await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 18, 1, ctx);
        rec(
          'REQUEST SENSE',
          `result ${result}, ${done.value} bytes, key ${hx(data[2]! & 0x0f)} ASC ${hx(data[12]!)} ASCQ ${hx(
            data[13]!,
          )} after ${(performance.now() - t0).toFixed(0)} ms; ${await taskFile()}`,
        );
      }
      if (flagTest) {
        const ctx = new AtaContext();
        InitAtaContext(ctx, port, 0, 1, 2000);
        const cdb = new Uint8Array(12);
        cdb[0] = 0x5a;
        cdb[2] = 0x26;
        cdb[8] = 11;
        const data = new Uint8Array(11);
        const done: Ref = { value: 0 };
        const result = await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 11, 1, ctx);
        rec(
          'MODE SENSE page 26',
          `result ${result}, ${done.value} bytes, page ${hx(data[8]!)} length ${hx(data[9]!)} locked flag ${hx(
            data[10]!,
          )}; ${await taskFile()}`,
        );
      }
      rec('E5 again', await command(0xe5));
      results['alive'] = r;
    },

    async keyram() {
      // The firmware keeps the drive's key in its variable page: XDATA 0x807F-0x808E, loaded at start-up from the
      // flash sector at 0x2A000 (read in the disassembly). Read-only: the 16 bytes at offset 0x7F compared with
      // JF_HW_D4S_REF's Key.bin, as they are and with each byte XORed with its index (the firmware keeps one form
      // and uses the other). Only counts are noted, never the bytes.
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const got = await rdn(0x887f, 16);
      rec(
        'offset 7F-8E',
        `${got.filter((b) => b === 0xff).length} bytes FF, ${got.filter((b) => b === 0).length} bytes 00, ${
          new Set(got).size
        } different values`,
      );
      const folder = process.env['JF_HW_D4S_REF'] ?? '';
      if (folder) {
        const ref = readFileSync(join(folder, 'Key.bin'));
        rec('Key.bin', `${ref.length} bytes`);
        rec('as they are', `${got.filter((b, i) => b === ref[i]).length} of 16 bytes equal Key.bin`);
        rec(
          'XORed with the index',
          `${got.filter((b, i) => (b ^ i) === ref[i]).length} of 16 bytes equal Key.bin`,
        );
        // Where they differ, by position and by how many bits: not the values.
        const bits = (v: number): number => v.toString(2).replace(/0/g, '').length;
        const diffs = got
          .map((b, i) => ({ i, d: (b ^ i ^ ref[i]!) & 0xff }))
          .filter((x) => x.d !== 0)
          .map((x) => `index ${x.i} (${bits(x.d)} bits)`);
        rec('differences', diffs.join(', ') || 'none');
        // Is the range stable? Eight more reads: the positions whose value changed between reads, and for each
        // read how many bytes equal Key.bin (XORed with the index).
        const seen = got.map((v) => new Set([v]));
        const matches: number[] = [];
        for (let n = 0; n < 8; n++) {
          const again = await rdn(0x887f, 16);
          again.forEach((v, i) => seen[i]!.add(v));
          matches.push(again.filter((v, i) => (v ^ i) === ref[i]).length);
        }
        const unstable = seen
          .map((set, i) => (set.size > 1 ? `index ${i} (${set.size} values)` : ''))
          .filter(Boolean);
        rec(
          'eight more reads',
          `equal to Key.bin: ${matches.join(' ')}; changed between reads: ${unstable.join(', ') || 'none'}`,
        );
      } else rec('Key.bin', 'no JF_HW_D4S_REF');
      rec('offset 2D (flags)', hx(await rd(0x882d)));
      results['keyram'] = r;
    },

    async xregs() {
      // JungleFlasher uses the adapter's registers 0 to 7 (request 0x20 + n reads one, 0x10 + n writes one). Does
      // the adapter answer for 8 to 15, and is one of them the alternate status (the device control register when
      // written)? Read-only: each of 1 to 15 read once, raw; the status here is the vendor mode's 0x72. Stops at
      // the first request the adapter does not answer.
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      await WriteReg8(port + 2, 0x44);
      await WriteReg8(port + 3, 0x11);
      await WriteReg8(port + 4, 0x22);
      await WriteReg8(port + 5, 0x33);
      for (let reg = 1; reg < 16; reg++) {
        const t0 = performance.now();
        const got = await raw([0x20 + reg], 3);
        rec(
          `register ${reg} (request ${hx(0x20 + reg)})`,
          `${got.n} bytes: ${hexs(got.data)} after ${(performance.now() - t0).toFixed(0)} ms`,
        );
        if (got.n < 0) {
          rec(
            'stopped',
            `the adapter did not answer; registers 1 to 7 now: st=${hx(await ReadReg8(port + 7))}`,
          );
          break;
        }
      }
      rec('status at the end', hx(await ReadReg8(port + 7)));
      results['xregs'] = r;
    },

    async srst() {
      // A soft reset (SRST in the device control register) instead of F0. The adapter's register 8 reads as the
      // alternate status (xregs), so writing it should be the device control register. JF_HW_D4S_SRST=fw: leave
      // the vendor mode with F0 first, let the firmware start, and reset it: does the reset reach the drive (the
      // signature in the task file), and does the firmware start again (sense 06/29)? JF_HW_D4S_SRST=vendor: in
      // the vendor mode, the firmware's locked flag (offset 2D bit 0) cleared as a marker, then the reset: is the
      // drive still in the vendor mode, and if the firmware is back, does MODE SENSE page 26 still say locked?
      const mode = process.env['JF_HW_D4S_SRST'] ?? 'fw';
      const kind = process.env['JF_HW_D4S_RESET'] ?? 'srst';
      const r: Record<string, string> = {};
      const rec = (k: string, v: string): void => {
        r[k] = v;
        note(`  ${k}: ${v}`);
      };
      const dev = drv === 0xa0 ? 0 : 0x10;
      const taskFile = async (): Promise<string> =>
        `st=${hx(await ReadReg8(port + 7))} err=${hx(await ReadReg8(port + 1))} cnt=${hx(
          await ReadReg8(port + 2),
        )} lba=${hx(await ReadReg8(port + 3))} ${hx(await ReadReg8(port + 4))} ${hx(await ReadReg8(port + 5))}`;
      const sense = async (): Promise<string> => {
        const ctx = new AtaContext();
        InitAtaContext(ctx, port, 0, 1, 2000);
        const cdb = new Uint8Array(12);
        cdb[0] = 0x03;
        cdb[4] = 18;
        const data = new Uint8Array(18);
        const done: Ref = { value: 0 };
        const result = await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 18, 1, ctx);
        return `result ${result}, ${done.value} bytes, key ${hx(data[2]! & 0x0f)} ASC ${hx(data[12]!)} ASCQ ${hx(data[13]!)}`;
      };
      const page26 = async (): Promise<string> => {
        const ctx = new AtaContext();
        InitAtaContext(ctx, port, 0, 1, 2000);
        const cdb = new Uint8Array(12);
        cdb[0] = 0x5a;
        cdb[2] = 0x26;
        cdb[8] = 11;
        const data = new Uint8Array(11);
        const done: Ref = { value: 0 };
        const result = await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 11, 1, ctx);
        return `result ${result}, ${done.value} bytes, page ${hx(data[8]!)} length ${hx(data[9]!)} locked flag ${hx(data[10]!)}`;
      };
      const identify = async (): Promise<string> => {
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 7, 0xa1);
        await delay(20);
        const bytes: number[] = [];
        const block = new Uint8Array(64);
        let st = await ReadReg8(port + 7);
        while ((st & 0x88) === 0x08 && bytes.length < 1024) {
          await UsbReadBlock2(block, 64);
          for (let i = 0; i < 64; i++) bytes.push(block[i]!);
          st = await ReadReg8(port + 7);
        }
        const folder = process.env['JF_HW_D4S_REF'] ?? '';
        if (!folder || bytes.length < 512) return `${bytes.length} bytes read; ${await taskFile()}`;
        const ref = readFileSync(join(folder, 'Identify.bin'));
        return `${bytes.length} bytes read, ${bytes.filter((b, i) => i < 512 && b === ref[i]).length} of 512 as Identify.bin`;
      };
      const softReset = async (): Promise<void> => {
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 2, 0x44);
        await WriteReg8(port + 3, 0x11);
        await WriteReg8(port + 4, 0x22);
        await WriteReg8(port + 5, 0x33);
        rec('before the reset', await taskFile());
        const t0 = performance.now();
        if (kind === 'take') {
          // The adapter's own command 02 (take the drive: JungleFlasher sends it whenever it opens the adapter and
          // around DVDKey 32). Does it reset the link to the drive?
          const reply = await raw([0x02], 1);
          rec('adapter command 02', `reply ${reply.n}: ${hexs(reply.data)}`);
        } else {
          const set = await raw([0x18, 0x04, 0], 1);
          await delay(5);
          const during = `st=${hx(await ReadReg8(port + 7))} alt=${hexs((await raw([0x28], 3)).data)}`;
          const clear = await raw([0x18, 0x00, 0], 1);
          rec(
            'device control 04, then 00',
            `replies ${set.n}: ${hexs(set.data)} and ${clear.n}: ${hexs(clear.data)}; with SRST set ${during}`,
          );
        }
        const seen: string[] = [];
        let last = '';
        while (performance.now() - t0 < 2500) {
          const now = await taskFile();
          if (now !== last) {
            seen.push(`+${(performance.now() - t0).toFixed(0)} ms ${now}`);
            last = now;
          }
          await delay(10);
        }
        rec('after the reset', seen.join(' | '));
      };

      if (mode === 'fw') {
        await WriteReg8(port + 6, drv);
        await WriteReg8(port + 7, 0xf0);
        await delay(400);
        rec('after F0 and 400 ms', await taskFile());
        rec('REQUEST SENSE', await sense());
        rec('REQUEST SENSE again', await sense());
        await softReset();
        rec('REQUEST SENSE after the reset', await sense());
        rec('REQUEST SENSE again', await sense());
        rec('IDENTIFY PACKET DEVICE', await identify());
        rec('MODE SENSE page 26', await page26());
      } else {
        const before = await rd(0x882d);
        await wr(0x882d, before & 0xfe);
        rec('offset 2D', `${hx(before)}, written as ${hx(before & 0xfe)}, reads ${hx(await rd(0x882d))}`);
        await softReset();
        const still = await rd(0x882d);
        rec(
          'a vendor read of offset 2D after the reset',
          still < 0 ? 'refused: not in the vendor mode' : hx(still),
        );
        if (still < 0) {
          await delay(400);
          rec('400 ms later', await taskFile());
          rec('REQUEST SENSE', await sense());
          rec('REQUEST SENSE again', await sense());
          rec('IDENTIFY PACKET DEVICE', await identify());
          rec('MODE SENSE page 26', await page26());
        } else rec('vendor mode', `still in it; ${await taskFile()}`);
      }
      results['srst'] = r;
    },

    async wel() {
      const r: Record<string, string> = {};
      r['before'] = hx(await rdsr());
      await spi([0x06], 0);
      r['after WREN'] = hx(await rdsr());
      await spi([0x04], 0);
      r['after WRDI'] = hx(await rdsr());
      for (const [k, v] of Object.entries(r)) note(`  ${k}: ${v}`);
      results['wel'] = r;
    },

    async unlock() {
      const r: Record<string, string> = {};
      const attempt = async (name: string, steps: number[][], waitMs = 100): Promise<void> => {
        for (const tx of steps) await spi(tx, 0);
        await delay(waitMs);
        const first = await rdsr();
        await delay(400);
        const later = await rdsr();
        r[name] = `${hx(first)} then ${hx(later)}`;
        note(`  ${name}: ${r[name]}`);
        await spi([0x04], 0);
      };
      r['before'] = hx(await rdsr());
      note(`  before: ${r['before']}`);
      await attempt('WREN, WRSR 00 (JungleFlasher)', [[0x06], [0x01, 0x00]]);
      await attempt('WREN, WRSR 00 00', [[0x06], [0x01, 0x00, 0x00]]);
      await attempt('EWSR 50, WRSR 00', [[0x50], [0x01, 0x00]]);
      await attempt('WREN, WRSR 0C (SRP off, BP kept)', [[0x06], [0x01, 0x0c]]);
      await attempt('WREN, WRSR 80 (BP off, SRP kept)', [[0x06], [0x01, 0x80]]);
      r['after'] = hx(await rdsr());
      note(`  after: ${r['after']}`);
      results['unlock'] = r;
    },

    async dump() {
      const r: Record<string, unknown> = {};
      const read = async (): Promise<Uint8Array> => {
        const start = performance.now();
        const result = await form.ReadSlimSpiFlashChip();
        note(`  read -> ${result} in ${Math.round(performance.now() - start)} ms`);
        expect(result, 'the read completed').toBe(0);
        return form.slotData[2]!.image.slice(0, 0x40000);
      };
      const first = await read();
      writeFileSync(join(outFolder, 'D4S-0225-RAW.bin'), first);
      const second = await read();
      let differ = 0;
      for (let i = 0; i < first.length; i++) if (first[i] !== second[i]) differ++;
      r['md5'] = getHashFromBuffer(first, first.length);
      r['differingBytes'] = differ;
      r['blank'] = first.every((b) => b === 0xff);
      note(`  md5 ${String(r['md5'])}, ${differ} bytes differ between the two reads`);
      results['dump'] = r;
    },
  };

  beforeAll(async () => {
    mkdirSync(outFolder, { recursive: true });
    hw = await startHardwareForm();
    form = hw.form;
    await selectCk3i(form);
    const ms = await waitForDrive(form, 90_000);
    note(`drive identified after ${String(ms)} ms: ${driveLabels(form)}`);
  }, 150_000);

  afterAll(async () => {
    try {
      if (form) {
        // The outro, then a CK3i power cycle: whatever the experiments left, the drive starts again.
        const st = await op(() => form.SendSlimVendorOutro());
        note(`outro -> status ${hx(st)}`);
        await op(() => form.PowerCycleViaComDevice());
        const ms = await waitForDrive(form, 60_000);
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
    'runs the experiments in vendor mode',
    async () => {
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(form.keyDriveModelLabel.Text.startsWith('DG-16D4S'), 'a DG-16D4S').toBe(true);
      form.slimCommandsRadioButton.Checked = true;
      await op(async () => {});
      const channel = form.channelList[form.ioPortComboBox.SelectedIndex]!;
      port = channel.port;
      drv = channel.drive;
      note(`channel: port ${port}, drive ${hx(drv)}`);
      let st = await op(() => form.SendSlimVendorIntro());
      note(`vendor intro -> status ${hx(st)}`);
      if (st !== 0x72) {
        await op(() => form.PowerCycleViaComDevice());
        await waitForDrive(form, 60_000);
        st = await op(() => form.SendSlimVendorIntro());
        note(`vendor intro after a power cycle -> status ${hx(st)}`);
      }
      results['introStatus'] = hx(st);
      expect(st, 'status 0x72 (vendor mode)').toBe(0x72);
      for (const name of wanted) {
        const run = experiments[name];
        expect(run, `experiment "${name}" exists`).toBeDefined();
        note(`-- ${name}`);
        await op(() => run!());
      }
    },
    Number(process.env['JF_HW_D4S_TIMEOUT'] ?? '300000'),
  );
});
