// JungleFlasher's drive access (decompilation: ata.cpp, <Module>::smethod_0 to 30), async, with the X360USB PRO
// branch only.
//
// The ATA layer (smethod_0 to 21): drive register access through the X360USB PRO, ATA and ATAPI PIO commands
// with timeouts, and their error report. The libusb device layer (smethod_22 to 30) for the Xecuter X360USB
// PRO: 64-byte bulk packets on endpoints 0x01/0x81 (usb/libusb.ts), the first byte of each packet the
// command, and the reply echoing it.
//
// Not ported, because nothing calls them: PrintAtaErrorCode (smethod_18) and PrintAtaResult (smethod_19),
// which print an AtaResult to a FILE; UsbReadBlock (smethod_24), the second copy of UsbReadBlock2;
// UsbWriteBlockEmpty (smethod_25), the write-block command that doesn't copy its data; and GetTime
// (smethod_6), timeGetTime as an int. `ataErrorMsg`, their texts, stays: it indexes AtaResult.code.
//
// Dropped from every function: the PC port I/O branches (InPortByte, OutPortWord, ...), because the web
// version has no PC ports (docs/PLAN.md, decision 5).

import { sleep, timeGetTime } from '../time';
import { X360USB_BAD_ASS_PRODUCT_ID, X360USB_PRO_PRODUCT_ID, X360USB_VENDOR_ID } from '../usb/device';
import {
  usb_bulk_read,
  usb_bulk_write,
  usb_claim_interface,
  usb_close,
  usb_get_devices,
  usb_open,
  usb_set_configuration,
  withUsbLock,
  type UsbHandle,
} from '../usb/libusb';

// structs.h

/** An ATA channel's registers (AtaRegisters): X360USB register numbers. */
export class AtaRegisters {
  data = 0;
  error = 0;
  features = 0;
  count = 0;
  lbaLow = 0;
  lbaMid = 0;
  lbaHigh = 0;
  device = 0;
  status = 0;
  command = 0;
  altStatus = 0;
}

/** An ATA command's result (AtaResult). */
export class AtaResult {
  /** 0 = the device reported an error, 1 = incomplete packet write, 2 = timed out (the index into ataErrorMsg). */
  code = 0;
  status = 0;
  error = 0;
}

/** An ATA channel and its last command (AtaContext). */
export class AtaContext {
  regs = new AtaRegisters();
  /** Data transfers: 0 = 32-bit memory reads, 1 = 16-bit (or the X360USB's block transfer when regs.data is 0). */
  mode = 0;
  result = new AtaResult();
  /** The registers read back after an error or a diagnostic/reset. */
  count = 0;
  lbaHigh = 0;
  lbaMid = 0;
  lbaLow = 0;
  device = 0;
  /** ms */
  timeout = 0;
}

/**
 * The task file values of a command (AtaTaskFile). flags: which registers, 1 features, 2 count, 4 lbaLow,
 * 8 lbaMid, 16 lbaHigh, 32 device; 0x80: 48-bit, high bytes first.
 */
export class AtaTaskFile {
  flags = 0;
  device = 0;
  features = 0;
  lbaHigh = 0;
  lbaMid = 0;
  lbaLow = 0;
  count = 0;
}

/** The X360USB PRO's libusb handles (UsbState). */
export interface UsbState {
  /** The device in use (UsbOpenDevice opens it). */
  handle: UsbHandle | null;
  /** Form1's OpenX360UsbPro opens it (product ID 0x8333). */
  proHandle: UsbHandle | null;
  /** OpenX360UsbBadAss's (product ID 0x8337). */
  badAssHandle: UsbHandle | null;
  proFound: number;
  badAssFound: number;
  /** 1 = product ID 0x8337, else 0x8333. */
  altProduct: number;
}

/** A pointer to an unsigned int the C function writes (an out parameter). */
export interface Ref {
  value: number;
}

/** The texts of AtaResult's codes (PrintAtaErrorCode's table). */
export const ataErrorMsg: string[] = [
  'ATA command error',
  'incomplete packet write',
  'timed out while polling device state',
];

/** AtaResult.status as a pointer, for WaitReg(&ctx->result.status, ...). */
function statusOf(result: AtaResult): Ref {
  return {
    get value() {
      return result.status;
    },
    set value(v: number) {
      result.status = v;
    },
  };
}

/** A C `char` (the packets are char arrays): the byte as signed, for comparisons with ints. */
function sc(byte: number | undefined): number {
  return ((byte ?? 0) << 24) >> 24;
}

// A drive register: below 10 an X360USB PRO register number (the PC port branch for the rest is gone).
export async function ReadReg8(reg: number): Promise<number> {
  // Reference: ReadReg8 (smethod_0)
  let value = 0;
  if (reg < 10) value = await UsbReadReg8(reg);
  return value;
}

export async function ReadReg16(reg: number): Promise<number> {
  // Reference: ReadReg16 (smethod_1)
  let value = 0;
  if (reg < 10) value = await UsbReadReg16(reg);
  return value;
}

export async function WriteReg8(reg: number, value: number): Promise<void> {
  // Reference: WriteReg8 (smethod_2)
  if (reg < 10) await UsbWriteReg8(reg, value & 0xff);
}

export async function WriteReg16(reg: number, value: number): Promise<void> {
  // Reference: WriteReg16 (smethod_3)
  if (reg < 10) await UsbWriteReg16(reg, value & 0xffff);
}

export async function UsbReadBlock2(data: Uint8Array, length: number): Promise<void> {
  // Reference: UsbReadBlock2 (smethod_4)
  const out = new Uint8Array(64);
  const inBuf = new Uint8Array(64);
  const outLen = 2;
  const inLen = length & 0xff;

  out[0] = 0x40;
  out[1] = length & 0xff;
  if ((await UsbTransfer(out, outLen, inBuf, inLen)) === 1) data.set(inBuf.subarray(0, inLen));
}

// The write-block command, the copy that does copy its data into the packet (smethod_5).
export async function UsbWriteBlock(data: Uint8Array, length: number): Promise<void> {
  // Reference: UsbWriteBlock (smethod_5)
  const out = new Uint8Array(64);
  const inBuf = new Uint8Array(64);
  const outLen = (length & 0xff) + 2;
  const inLen = 2;

  out[0] = 0x41;
  out[1] = length & 0xff;
  for (let j = 0; j < (length & 0xff); j++) out[2 + j] = data[j] ?? 0;
  // The C then tests `UsbTransfer(...) == 1 && inLen == 2` and sets a local `ok` nothing reads; only the
  // transfer matters.
  await UsbTransfer(out, outLen, inBuf, inLen);
}

// Polls register reg until (value & mask) == want; returns 1 (code 2) when ctx.timeout ms pass first. The
// last value read goes to status (null: not wanted).
export async function WaitReg(
  status: Ref | null,
  reg: number,
  mask: number,
  want: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: WaitReg (smethod_7)
  let value: number;

  const start = timeGetTime();
  while (((value = await ReadReg8(reg)) & mask) !== want) {
    // DWORD arithmetic
    if ((timeGetTime() - start) >>> 0 >= ctx.timeout) {
      if (status) status.value = value;
      ctx.result.code = 2;
      return 1;
    }
  }
  if (status) status.value = value;
  return 0;
}

// Issues command cmd: waits for the device (BSY and DRQ clear, the ready bits set), selects device dev (0 or
// 16: master or slave; 1 = leave as is), writes the registers in names and waits until BSY clears. Returns 1
// if the device reports an error (and reads the registers back for IDENTIFY DEVICE and READ SECTORS) or on a
// timeout; else reads the registers out names. (`in` is a reserved word: in_.)
export async function AtaCommand(
  cmd: number,
  dev: number,
  in_: AtaTaskFile | null,
  out: AtaTaskFile | null,
  ready: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: AtaCommand (smethod_8)
  if (await WaitReg(null, ctx.regs.altStatus, ready | 0x88, ready, ctx)) {
    ctx.result.code = 2;
    return 1;
  }
  if (in_) {
    if (in_.flags & 1) {
      if (in_.flags & 0x80) await WriteReg8(ctx.regs.features, (in_.features >> 8) & 0xff);
      await WriteReg8(ctx.regs.features, in_.features & 0xff);
    }
    if (in_.flags & 2) {
      if (in_.flags & 0x80) await WriteReg8(ctx.regs.count, (in_.count >> 8) & 0xff);
      await WriteReg8(ctx.regs.count, in_.count & 0xff);
    }
    if (in_.flags & 4) {
      if (in_.flags & 0x80) await WriteReg8(ctx.regs.lbaLow, (in_.lbaLow >> 8) & 0xff);
      await WriteReg8(ctx.regs.lbaLow, in_.lbaLow & 0xff);
    }
    if (in_.flags & 8) {
      if (in_.flags & 0x80) await WriteReg8(ctx.regs.lbaMid, (in_.lbaMid >> 8) & 0xff);
      await WriteReg8(ctx.regs.lbaMid, in_.lbaMid & 0xff);
    }
    if (in_.flags & 0x10) {
      if (in_.flags & 0x80) await WriteReg8(ctx.regs.lbaHigh, (in_.lbaHigh >> 8) & 0xff);
      await WriteReg8(ctx.regs.lbaHigh, in_.lbaHigh & 0xff);
    }
  }
  if (in_ && in_.flags & 0x20) {
    if (in_.flags & 0x80) await WriteReg8(ctx.regs.device, (in_.device >> 8) & 0xff);
    if (dev === 0) await WriteReg8(ctx.regs.device, in_.device & ~0x10 & 0xff);
    else if (dev === 0x10) await WriteReg8(ctx.regs.device, (in_.device | 0x10) & 0xff);
    else await WriteReg8(ctx.regs.device, in_.device & 0xff);
    if (await WaitReg(null, ctx.regs.altStatus, ready | 0x88, ready, ctx)) return 1;
  } else if (dev !== 1 && ((await ReadReg8(ctx.regs.device)) & 0x10) !== dev) {
    if (in_ && in_.flags & 0x80) await WriteReg8(ctx.regs.device, 0);
    await WriteReg8(ctx.regs.device, dev);
    if (await WaitReg(null, ctx.regs.altStatus, ready | 0x88, ready, ctx)) return 1;
  }
  await WriteReg8(ctx.regs.command, cmd);
  if (cmd !== 0x90) await sleep(1);
  else await sleep(2);
  if (await WaitReg(statusOf(ctx.result), ctx.regs.altStatus, 0x80, 0, ctx)) return 1;
  if (ctx.result.status & 0x21) {
    ctx.result.error = await ReadReg8(ctx.regs.error);
    if (cmd === 0xec || cmd === 0x20) {
      ctx.device = await ReadReg8(ctx.regs.device);
      ctx.lbaHigh = await ReadReg8(ctx.regs.lbaHigh);
      ctx.lbaMid = await ReadReg8(ctx.regs.lbaMid);
      ctx.lbaLow = await ReadReg8(ctx.regs.lbaLow);
      ctx.count = await ReadReg8(ctx.regs.count);
    }
    ctx.result.code = 0;
    return 1;
  }
  if (cmd === 0x90 || cmd === 8) {
    ctx.result.error = await ReadReg8(ctx.regs.error);
    ctx.device = await ReadReg8(ctx.regs.device);
    ctx.lbaHigh = await ReadReg8(ctx.regs.lbaHigh);
    ctx.lbaMid = await ReadReg8(ctx.regs.lbaMid);
    ctx.lbaLow = await ReadReg8(ctx.regs.lbaLow);
    ctx.count = await ReadReg8(ctx.regs.count);
  }
  if (out) {
    if (out.flags & 0x20) out.device = await ReadReg8(ctx.regs.device);
    if (out.flags & 1) out.features = await ReadReg8(ctx.regs.features);
    if (out.flags & 0x10) out.lbaHigh = await ReadReg8(ctx.regs.lbaHigh);
    if (out.flags & 8) out.lbaMid = await ReadReg8(ctx.regs.lbaMid);
    if (out.flags & 4) out.lbaLow = await ReadReg8(ctx.regs.lbaLow);
    if (out.flags & 2) out.count = await ReadReg8(ctx.regs.count);
    if (out.flags & 0x80) {
      // The fields are unsigned short.
      if (out.flags & 0x20) out.device = (out.device | ((await ReadReg8(ctx.regs.device)) << 8)) & 0xffff;
      if (out.flags & 1) out.features = (out.features | ((await ReadReg8(ctx.regs.features)) << 8)) & 0xffff;
      if (out.flags & 0x10) out.lbaHigh = (out.lbaHigh | ((await ReadReg8(ctx.regs.lbaHigh)) << 8)) & 0xffff;
      if (out.flags & 8) out.lbaMid = (out.lbaMid | ((await ReadReg8(ctx.regs.lbaMid)) << 8)) & 0xffff;
      if (out.flags & 4) out.lbaLow = (out.lbaLow | ((await ReadReg8(ctx.regs.lbaLow)) << 8)) & 0xffff;
      if (out.flags & 2) out.count = (out.count | ((await ReadReg8(ctx.regs.count)) << 8)) & 0xffff;
    }
  }
  return 0;
}

// Reads a command's data into buf, DRQ block by DRQ block, until done reaches total or the device stops
// asking (DRQ clear). len is the block size; 0 = the device's byte count (lbaHigh:lbaMid, ATAPI).
//
// ctx.mode is always 1 and ctx.regs.data always 0 here (every caller passes mode 1 and port 0: the X360USB
// PRO), so only that branch is ported: 64-byte block reads (the 32-bit memory mode, the 16-bit port reads and
// the 8-bit loop with its slips belong to PC ports).
export async function PioDataIn(
  buf: Uint8Array,
  done: Ref,
  total: number,
  len: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: PioDataIn (smethod_9)
  const block = new Uint8Array(64);

  done.value = 0;
  const byteCount = len === 0 ? 1 : 0;
  for (;;) {
    if (await WaitReg(statusOf(ctx.result), ctx.regs.altStatus, 0x80, 0, ctx)) return 1;
    if ((ctx.result.status & 8) === 0) {
      if (ctx.result.status & 0x21) {
        ctx.result.error = await ReadReg8(ctx.regs.error);
        ctx.result.code = 0;
        return 1;
      }
      return 0;
    }
    if (byteCount) {
      len = (((await ReadReg8(ctx.regs.lbaHigh)) << 8) | (await ReadReg8(ctx.regs.lbaMid))) >>> 0;
    }
    if ((total - done.value) >>> 0 < len) len = (total - done.value) >>> 0;
    const blocks = Math.floor(len / 64);
    const rem = len % 64;
    for (let i = 0; i < blocks; i++) {
      await UsbReadBlock2(block, 64);
      for (let j = 0; j < 64; j++) buf[j + i * 64] = block[j] ?? 0;
    }
    block.fill(0);
    if (rem) {
      await UsbReadBlock2(block, rem);
      for (let j = 0; j < rem; j++) buf[j + blocks * 64] = block[j] ?? 0;
    }
    done.value = (done.value + len) >>> 0;
    if (done.value >= total) return 0;
    buf = buf.subarray(len);
    await ReadReg8(ctx.regs.altStatus);
  }
}

// PioDataIn's counterpart: writes buf to the device; the X360USB (register 0) takes 56-byte blocks (the same
// branch only, as PioDataIn).
export async function PioDataOut(
  buf: Uint8Array,
  done: Ref,
  total: number,
  len: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: PioDataOut (smethod_10)
  const block = new Uint8Array(56);

  done.value = 0;
  const byteCount = len === 0 ? 1 : 0;
  for (;;) {
    if (await WaitReg(statusOf(ctx.result), ctx.regs.altStatus, 0x80, 0, ctx)) return 1;
    if ((ctx.result.status & 8) === 0) {
      if (ctx.result.status & 0x21) {
        ctx.result.error = await ReadReg8(ctx.regs.error);
        ctx.result.code = 0;
        return 1;
      }
      return 0;
    }
    if (byteCount) {
      len = (((await ReadReg8(ctx.regs.lbaHigh)) << 8) | (await ReadReg8(ctx.regs.lbaMid))) >>> 0;
    }
    if ((total - done.value) >>> 0 < len) len = (total - done.value) >>> 0;
    const blocks = Math.floor(len / 56);
    const rem = len % 56;
    for (let i = 0; i < blocks; i++) {
      for (let j = 0; j < 56; j++) block[j] = buf[j + i * 56] ?? 0;
      await UsbWriteBlock(block, 56);
    }
    block.fill(0);
    if (rem) {
      for (let j = 0; j < rem; j++) block[j] = buf[j + blocks * 56] ?? 0;
      await UsbWriteBlock(block, rem);
    }
    done.value = (done.value + len) >>> 0;
    if (done.value >= total) return 0;
    buf = buf.subarray(len);
    await ReadReg8(ctx.regs.altStatus);
  }
}

// An ATA command without data (the second-last parameter is unused).
export async function AtaNonData(
  cmd: number,
  dev: number,
  in_: AtaTaskFile | null,
  out: AtaTaskFile | null,
  ready: number,
  _unused: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: AtaNonData (smethod_11)
  const result = await AtaCommand(cmd, dev, in_, out, ready, ctx);
  return result;
}

// An ATA command that reads data (the second-last parameter is unused).
export async function AtaDataIn(
  cmd: number,
  dev: number,
  in_: AtaTaskFile | null,
  out: AtaTaskFile | null,
  ready: number,
  buf: Uint8Array,
  done: Ref,
  total: number,
  len: number,
  _unused: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: AtaDataIn (smethod_12)
  let result = await AtaCommand(cmd, dev, in_, out, ready, ctx);
  if (result === 0) result = await PioDataIn(buf, done, total, len, ctx);
  return result;
}

// An ATA command that writes data (the second-last parameter is unused).
export async function AtaDataOut(
  cmd: number,
  dev: number,
  in_: AtaTaskFile | null,
  out: AtaTaskFile | null,
  ready: number,
  buf: Uint8Array,
  done: Ref,
  total: number,
  len: number,
  _unused: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: AtaDataOut (smethod_13)
  let result = await AtaCommand(cmd, dev, in_, out, ready, ctx);
  if (result === 0) result = await PioDataOut(buf, done, total, len, ctx);
  return result;
}

// Sends an ATAPI command: PACKET (0xA0) with the byte count limit byteCount (0 = none given), then the
// cdbLen-byte CDB; waits until BSY clears. Returns 1 on an error (code 1: the CDB wasn't all taken).
export async function AtapiPacket(
  cdb: Uint8Array,
  cdbLen: number,
  dev: number,
  byteCount: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: AtapiPacket (smethod_14)
  const done: Ref = { value: 0 };
  const regs = new AtaTaskFile();

  regs.flags = 3;
  regs.features = 0;
  regs.count = 0;
  if (byteCount) {
    regs.flags = regs.flags | 0x18;
    regs.lbaMid = byteCount & 0xff;
    regs.lbaHigh = (byteCount & 0xffff) >> 8;
  }
  if (await AtaCommand(0xa0, dev, regs, null, 0, ctx)) {
    ctx.result.code = 0;
    return 1;
  }
  if (await PioDataOut(cdb, done, cdbLen, 0x200, ctx)) {
    ctx.result.code = 0;
    return 1;
  }
  if (done.value !== cdbLen) {
    ctx.result.code = 1;
    return 1;
  }
  await ReadReg8(ctx.regs.altStatus);
  if (await WaitReg(statusOf(ctx.result), ctx.regs.altStatus, 0x80, 0, ctx)) return 1;
  if (ctx.result.status & 0x21) {
    ctx.result.error = await ReadReg8(ctx.regs.error);
    ctx.result.code = 0;
    return 1;
  }
  return 0;
}

// An ATAPI command without data (the fourth parameter is unused).
export async function AtapiNonData(
  cdb: Uint8Array,
  cdbLen: number,
  dev: number,
  _unused: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: AtapiNonData (smethod_15)
  const result = await AtapiPacket(cdb, cdbLen, dev, 0, ctx);
  return result;
}

// An ATAPI command that reads data (the second-last parameter is unused).
export async function AtapiDataIn(
  cdb: Uint8Array,
  cdbLen: number,
  dev: number,
  byteCount: number,
  buf: Uint8Array,
  done: Ref,
  total: number,
  _unused: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: AtapiDataIn (smethod_16)
  let result = await AtapiPacket(cdb, cdbLen, dev, byteCount, ctx);
  if (result === 0) {
    await sleep(50);
    result = await PioDataIn(buf, done, total, 0, ctx);
  }
  return result;
}

// An ATAPI command that writes data (the second-last parameter is unused).
export async function AtapiDataOut(
  cdb: Uint8Array,
  cdbLen: number,
  dev: number,
  byteCount: number,
  buf: Uint8Array,
  done: Ref,
  total: number,
  _unused: number,
  ctx: AtaContext,
): Promise<number> {
  // Reference: AtapiDataOut (smethod_17)
  let result = await AtapiPacket(cdb, cdbLen, dev, byteCount, ctx);
  if (result === 0) {
    await sleep(50);
    result = await PioDataOut(buf, done, total, 0, ctx);
  }
  return result;
}

// The registers of the channel at port base (the control block's port is unused: altStatus is base + 7).
export function SetAtaRegs(regs: AtaRegisters, base: number, _control: number): void {
  // Reference: SetAtaRegs (smethod_20)
  regs.altStatus = (base + 7) & 0xffff;
  regs.command = (base + 7) & 0xffff;
  regs.data = base & 0xffff;
  regs.device = (base + 6) & 0xffff;
  regs.error = (base + 1) & 0xffff;
  regs.features = (base + 1) & 0xffff;
  regs.lbaHigh = (base + 5) & 0xffff;
  regs.lbaLow = (base + 3) & 0xffff;
  regs.lbaMid = (base + 4) & 0xffff;
  regs.count = (base + 2) & 0xffff;
  regs.status = (base + 7) & 0xffff;
}

export function InitAtaContext(
  ctx: AtaContext,
  base: number,
  control: number,
  mode: number,
  timeout: number,
): void {
  // Reference: InitAtaContext (smethod_21)
  SetAtaRegs(ctx.regs, base, control);
  ctx.mode = mode & 0xff;
  ctx.result = new AtaResult();
  // memset(&ctx->count, 0, 5): count, lbaHigh, lbaMid, lbaLow, device
  ctx.count = 0;
  ctx.lbaHigh = 0;
  ctx.lbaMid = 0;
  ctx.lbaLow = 0;
  ctx.device = 0;
  ctx.timeout = timeout >>> 0;
}

export const usbState: UsbState = {
  handle: null,
  proHandle: null,
  badAssHandle: null,
  proFound: 0,
  badAssFound: 0,
  altProduct: 0,
};

export async function UsbReadReg8(reg: number): Promise<number> {
  // Reference: UsbReadReg8 (smethod_22)
  let value = 0;
  const out = new Uint8Array(64);
  const inBuf = new Uint8Array(64);
  const outLen = 1;
  const inLen = 3;

  out[0] = (reg + 32) & 0xff;
  if ((await UsbTransfer(out, outLen, inBuf, inLen)) === 1) {
    // `in` is a char array: in[0] is compared as a signed char against an int.
    if (inLen === 3 && sc(inBuf[0]) === reg + 32) value = inBuf[1] ?? 0;
    else value = 0;
  }
  return value;
}

export async function UsbReadReg16(reg: number): Promise<number> {
  // Reference: UsbReadReg16 (smethod_23)
  let value = 0;
  const out = new Uint8Array(64);
  const inBuf = new Uint8Array(64);
  const outLen = 1;
  const inLen = 3;

  out[0] = (reg + 32) & 0xff;
  if ((await UsbTransfer(out, outLen, inBuf, inLen)) === 1) {
    if (inLen === 3 && sc(inBuf[0]) === reg + 32) {
      // `lo = in[1]; hi = in[2] << 8;` from signed chars: a byte of 0x80 or more sign-extends (the original's
      // arithmetic, kept), then `value = lo + hi` in an unsigned short.
      const lo = sc(inBuf[1]) & 0xffff;
      const hi = (sc(inBuf[2]) << 8) & 0xffff;
      value = (lo + hi) & 0xffff;
    } else value = 0;
  }
  return value;
}

export async function UsbWriteReg8(reg: number, value: number): Promise<void> {
  // Reference: UsbWriteReg8 (smethod_26)
  const out = new Uint8Array(64);
  const inBuf = new Uint8Array(64);
  const outLen = 3;
  const inLen = 1;

  out[0] = (reg + 16) & 0xff;
  out[2] = 0;
  out[1] = value & 0xff;
  await UsbTransfer(out, outLen, inBuf, inLen);
}

export async function UsbWriteReg16(reg: number, value: number): Promise<void> {
  // Reference: UsbWriteReg16 (smethod_27)
  const out = new Uint8Array(64);
  const inBuf = new Uint8Array(64);
  const outLen = 3;
  const inLen = 1;

  out[0] = (reg + 16) & 0xff;
  out[1] = value & 0xff;
  out[2] = (value & 0xff00) >> 8;
  await UsbTransfer(out, outLen, inBuf, inLen);
}

export async function UsbCommand(command: number): Promise<number> {
  // Reference: UsbCommand (smethod_28)
  const out = new Uint8Array(64);
  const inBuf = new Uint8Array(64);
  const outLen = 1;
  const inLen = 1;

  if (command === 1) out[0] = 1;
  else if (command === 2) out[0] = 2;
  else if (command === 5) out[0] = 5;
  else if (command === 6) out[0] = 6;
  else if (command === 7) out[0] = 7;
  else if (command === 8) out[0] = 8;
  else if (command === 9) out[0] = 0xa8;
  else if (command === 10) out[0] = 0xfd;
  else return 0;
  if ((await UsbTransfer(out, outLen, inBuf, inLen)) === 1) {
    if (inLen === 1 && inBuf[0] === out[0]) return 1;
    else return 0;
  }
  return 0;
}

// Opens the adapter (product ID by usbState.altProduct) into usbState.handle only, never proHandle. Of
// several matching devices the last wins, as in the original's loop.
export async function UsbOpenDevice(): Promise<number> {
  // Reference: UsbOpenDevice (smethod_29)
  // usb_init, usb_find_busses, usb_find_devices, usb_get_busses and usb_set_debug(4) are usb_get_devices.
  const product = usbState.altProduct === 1 ? X360USB_BAD_ASS_PRODUCT_ID : X360USB_PRO_PRODUCT_ID;

  const devices = await usb_get_devices();
  usbState.handle = null;
  for (const dev of devices) {
    if (dev.vendorId === X360USB_VENDOR_ID && dev.productId === product)
      usbState.handle = await usb_open(dev);
  }
  if (!usbState.handle) return 0;
  if ((await usb_set_configuration(usbState.handle, 1)) < 0) {
    await usb_close(usbState.handle);
    return 0;
  }
  if ((await usb_claim_interface(usbState.handle, 0)) < 0) {
    await usb_close(usbState.handle);
    return 0;
  }
  await UsbCommand(2);
  return 1;
}

// One request/reply pair on usbState.handle (opened first if there is none): 1 if the OUT packet went whole
// and the reply is inLen bytes (or none is wanted), else 0. The pair is held under the USB lock.
export async function UsbTransfer(
  out: Uint8Array,
  outLen: number,
  inBuf: Uint8Array,
  inLen: number,
): Promise<number> {
  // Reference: UsbTransfer (smethod_30)
  // The C's `reply[64]` and the memcpy into it when inLen > 4 are dead (nothing reads reply): dropped.
  if (!usbState.handle) await UsbOpenDevice();
  return withUsbLock(async () => {
    if ((await usb_bulk_write(usbState.handle, 1, out, outLen, 15000)) === outLen) {
      if (inLen) {
        if ((await usb_bulk_read(usbState.handle, 0x81, inBuf, inLen, 15000)) === inLen) return 1;
        else return 0;
      } else return 1;
    } else return 0;
  });
}
