import { beforeEach, describe, expect, it, vi } from 'vitest';

// A controllable clock and an instant Sleep: each packet the fake adapter sees advances the clock by
// clock.step ms; sleeps are recorded.
const clock = vi.hoisted(() => ({ now: 1000, step: 1, sleeps: [] as number[] }));
vi.mock('../../src/time', () => ({
  sleep: (ms: number) => {
    clock.sleeps.push(ms);
    return Promise.resolve();
  },
  timeGetTime: () => clock.now,
}));

import {
  AtaCommand,
  AtaContext,
  AtaTaskFile,
  AtapiDataIn,
  AtapiDataOut,
  AtapiPacket,
  InitAtaContext,
  PioDataOut,
  UsbCommand,
  UsbOpenDevice,
  UsbReadReg16,
  UsbReadReg8,
  UsbWriteReg16,
  UsbWriteReg8,
  WaitReg,
  ataErrorMsg,
  usbState,
} from '../../src/ata/ata';
import { setUsbBackend, type UsbDeviceLike } from '../../src/usb/device';

/**
 * A fake X360USB PRO. It records every OUT packet and replies as the adapter does: a register read (0x20 +
 * reg) with [cmd, value, 0], a register write (0x10 + reg) and the single-byte commands with [cmd], a block
 * read (0x40, n) with n bytes, a block write (0x41, n, ...) with [0x41, n]. Register values come from a
 * script: regs[r] is a queue of values; the last one repeats.
 */
class FakeAdapter implements UsbDeviceLike {
  vendorId = 0x11d4;
  productId = 0x8333;
  opened = false;
  sent: Uint8Array[] = [];
  regs: Record<number, number[]> = {};
  blocks: Uint8Array[] = [];
  /** Overrides the reply to a packet, by its first byte. */
  replyFor: Record<number, Uint8Array> = {};
  private replies: Uint8Array[] = [];

  open(): Promise<void> {
    this.opened = true;
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.opened = false;
    return Promise.resolve();
  }
  selectConfiguration(): Promise<void> {
    return Promise.resolve();
  }
  claimInterface(): Promise<void> {
    return Promise.resolve();
  }
  releaseInterface(): Promise<void> {
    return Promise.resolve();
  }
  controlTransferIn(): Promise<USBInTransferResult> {
    return Promise.resolve({ status: 'stall' });
  }
  controlTransferOut(): Promise<USBOutTransferResult> {
    return Promise.resolve({ bytesWritten: 0, status: 'stall' });
  }

  private regValue(reg: number): number {
    const queue = this.regs[reg];
    if (!queue || queue.length === 0) return 0;
    return queue.length > 1 ? (queue.shift() ?? 0) : (queue[0] ?? 0);
  }

  transferOut(_ep: number, data: BufferSource): Promise<USBOutTransferResult> {
    const p = new Uint8Array(data as ArrayBuffer | Uint8Array);
    this.sent.push(p.slice());
    clock.now += clock.step;
    const cmd = p[0] ?? 0;
    let reply: Uint8Array;
    const override = this.replyFor[cmd];
    if (override) reply = override;
    else if (cmd >= 0x20 && cmd < 0x30) reply = new Uint8Array([cmd, this.regValue(cmd - 0x20), 0]);
    else if (cmd === 0x40) {
      const n = p[1] ?? 0;
      reply = new Uint8Array(n);
      reply.set((this.blocks.shift() ?? new Uint8Array(n)).subarray(0, n));
    } else if (cmd === 0x41) reply = new Uint8Array([0x41, p[1] ?? 0]);
    else reply = new Uint8Array([cmd]);
    this.replies.push(reply);
    return Promise.resolve({ status: 'ok', bytesWritten: p.byteLength });
  }

  transferIn(): Promise<USBInTransferResult> {
    const r = this.replies.shift() ?? new Uint8Array(0);
    return Promise.resolve({
      status: 'ok',
      data: new DataView(r.buffer, r.byteOffset, r.byteLength),
    });
  }

  /** The packets sent so far, as hex strings. */
  hex(): string[] {
    return this.sent.map((p) => [...p].map((b) => b.toString(16).padStart(2, '0')).join(' '));
  }
}

let adapter: FakeAdapter;
let ctx: AtaContext;

beforeEach(async () => {
  clock.now = 1000;
  clock.step = 1;
  clock.sleeps.length = 0;
  adapter = new FakeAdapter();
  setUsbBackend({
    getDevices: () => Promise.resolve([adapter]),
    requestDevice: () => Promise.resolve(adapter),
    addEventListener: () => {},
  });
  usbState.handle = null;
  usbState.altProduct = 0;
  ctx = new AtaContext();
  InitAtaContext(ctx, 0, 0, 1, 1000);
});

const CDB_INQUIRY = [0x12, 0, 0, 0, 0x60, 0xc0, 0, 0, 0, 0, 0, 0];
const hexOf = (bytes: ArrayLike<number>) =>
  [...Array.from(bytes)].map((b) => b.toString(16).padStart(2, '0')).join(' ');

describe('device layer', () => {
  it('UsbOpenDevice opens the adapter by altProduct and sends command 2', async () => {
    expect(await UsbOpenDevice()).toBe(1);
    expect(usbState.handle).not.toBeNull();
    expect(usbState.proHandle).toBeNull();
    expect(adapter.hex()).toEqual(['02']);
  });

  it('UsbOpenDevice fails when no device has the product ID', async () => {
    usbState.altProduct = 1;
    expect(await UsbOpenDevice()).toBe(0);
    expect(usbState.handle).toBeNull();
    expect(adapter.sent).toHaveLength(0);
  });

  it('UsbTransfer opens the device first when there is no handle', async () => {
    adapter.regs[7] = [0x50];
    expect(await UsbReadReg8(7)).toBe(0x50);
    expect(adapter.hex()).toEqual(['02', '27']);
  });

  it('UsbReadReg8 sends 0x20 + reg and returns byte 1 of the echoed reply', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x58];
    expect(await UsbReadReg8(7)).toBe(0x58);
    expect(adapter.hex()).toEqual(['27']);
    // a reply that doesn't echo the command reads as 0
    adapter.replyFor[0x25] = new Uint8Array([0x99, 0x77, 0]);
    expect(await UsbReadReg8(5)).toBe(0);
  });

  it('UsbReadReg16 keeps the original sign extension of the signed char bytes', async () => {
    await UsbOpenDevice();
    adapter.replyFor[0x20] = new Uint8Array([0x20, 0x34, 0x12]);
    expect(await UsbReadReg16(0)).toBe(0x1234);
    adapter.replyFor[0x20] = new Uint8Array([0x20, 0x80, 0x00]);
    expect(await UsbReadReg16(0)).toBe(0xff80);
  });

  it('UsbWriteReg8 and UsbWriteReg16 send 0x10 + reg, low byte, high byte', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    await UsbWriteReg8(6, 0x10);
    await UsbWriteReg16(3, 0x1234);
    expect(adapter.hex()).toEqual(['16 10 00', '13 34 12']);
  });

  it('UsbCommand maps 9 to 0xA8 and 10 to 0xFD, and refuses others without sending', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    expect(await UsbCommand(9)).toBe(1);
    expect(await UsbCommand(10)).toBe(1);
    expect(await UsbCommand(1)).toBe(1);
    expect(await UsbCommand(3)).toBe(0);
    expect(await UsbCommand(0)).toBe(0);
    expect(adapter.hex()).toEqual(['a8', 'fd', '01']);
    adapter.replyFor[0x08] = new Uint8Array([0x07]);
    expect(await UsbCommand(8)).toBe(0);
  });
});

describe('ATA layer', () => {
  it('WaitReg polls until the masked value matches, and gives the last value', async () => {
    adapter.regs[7] = [0x80, 0x80, 0x50];
    const status = { value: 0 };
    expect(await WaitReg(status, 7, 0x80, 0, ctx)).toBe(0);
    expect(status.value).toBe(0x50);
    expect(adapter.hex()).toEqual(['02', '27', '27', '27']);
  });

  it('WaitReg times out with code 2 after ctx.timeout ms', async () => {
    adapter.regs[7] = [0x80];
    clock.step = 10;
    ctx.timeout = 100;
    const status = { value: 0 };
    expect(await WaitReg(status, 7, 0x80, 0, ctx)).toBe(1);
    expect(ctx.result.code).toBe(2);
    expect(ataErrorMsg[ctx.result.code]).toBe('timed out while polling device state');
    expect(status.value).toBe(0x80);
    // opening the adapter (its command 02) takes the first 10 ms of the 100
    expect(adapter.hex().filter((p) => p === '27')).toHaveLength(9);
  });

  it('AtaCommand selects the device and waits on BSY', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x50];
    adapter.regs[6] = [0xa0];
    expect(await AtaCommand(0xe7, 0x10, null, null, 0x40, ctx)).toBe(0);
    expect(adapter.hex()).toEqual([
      '27', // wait: (status & 0xC8) == 0x40
      '26', // read the device register: (0xA0 & 0x10) != 0x10
      '16 10 00', // select
      '27', // wait again
      '17 e7 00', // the command
      '27', // wait for BSY to clear
    ]);
    expect(clock.sleeps).toEqual([1]);
    expect(ctx.result.status).toBe(0x50);
  });

  it('AtaCommand does not select when the device bit already matches, or dev is 1', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x50];
    adapter.regs[6] = [0xb0];
    expect(await AtaCommand(0xe7, 0x10, null, null, 0x40, ctx)).toBe(0);
    expect(await AtaCommand(0xe7, 1, null, null, 0x40, ctx)).toBe(0);
    expect(adapter.hex()).toEqual(['27', '26', '17 e7 00', '27', '27', '17 e7 00', '27']);
  });

  it('AtaCommand writes the task file, high bytes first when 0x80 is set', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x50];
    const tf = new AtaTaskFile();
    tf.flags = 0x80 | 2 | 0x20;
    tf.count = 0x0102;
    tf.device = 0x40;
    expect(await AtaCommand(0x25, 0, tf, null, 0, ctx)).toBe(0);
    expect(adapter.hex()).toEqual([
      '27',
      '12 01 00',
      '12 02 00',
      '16 00 00', // device >> 8
      '16 40 00', // dev 0: device & ~0x10
      '27',
      '17 25 00',
      '27',
    ]);
  });

  it('AtaCommand reads the out task file after success', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x50];
    adapter.regs[4] = [0x14];
    adapter.regs[5] = [0xeb];
    const out = new AtaTaskFile();
    out.flags = 8 | 0x10;
    expect(await AtaCommand(0x90, 1, null, out, 0, ctx)).toBe(0);
    expect(out.lbaMid).toBe(0x14);
    expect(out.lbaHigh).toBe(0xeb);
    expect(clock.sleeps).toEqual([2]);
    // EXECUTE DEVICE DIAGNOSTIC reads everything back into the context
    expect(ctx.lbaMid).toBe(0x14);
    expect(ctx.lbaHigh).toBe(0xeb);
  });

  it('a device error (status 0x51) gives code 0 and reads the error register', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x50, 0x51];
    adapter.regs[1] = [0x04];
    adapter.regs[6] = [0xa0];
    adapter.regs[5] = [0xeb];
    adapter.regs[4] = [0x14];
    adapter.regs[3] = [0x01];
    adapter.regs[2] = [0x02];
    ctx.result.code = 7;
    expect(await AtaCommand(0xec, 1, null, null, 0, ctx)).toBe(1);
    expect(adapter.hex()).toEqual([
      '27',
      '17 ec 00',
      '27',
      '21', // the error register
      '26',
      '25',
      '24',
      '23',
      '22', // IDENTIFY DEVICE reads device, lbaHigh, lbaMid, lbaLow, count back
    ]);
    expect(ctx.result.code).toBe(0);
    expect(ctx.result.status).toBe(0x51);
    expect(ctx.result.error).toBe(0x04);
    expect([ctx.device, ctx.lbaHigh, ctx.lbaMid, ctx.lbaLow, ctx.count]).toEqual([
      0xa0, 0xeb, 0x14, 0x01, 0x02,
    ]);
  });

  it('AtaCommand times out with code 2 when the device stays busy', async () => {
    await UsbOpenDevice();
    adapter.regs[7] = [0x80];
    clock.step = 100;
    ctx.timeout = 1000;
    ctx.result.code = 0;
    expect(await AtaCommand(0xec, 1, null, null, 0, ctx)).toBe(1);
    expect(ctx.result.code).toBe(2);
  });
});

describe('ATAPI', () => {
  it('AtapiDataIn INQUIRY: PACKET, the CDB in one 0x41 block, the byte count from registers 5 and 4, 64-byte blocks and the remainder', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x50, 0x58]; // the first wait sees ready, then DRQ with BSY clear
    adapter.regs[6] = [0xa0];
    adapter.regs[5] = [0x00];
    adapter.regs[4] = [0x60];
    const first = new Uint8Array(64).map((_, i) => i);
    const second = new Uint8Array(32).map((_, i) => 64 + i);
    adapter.blocks = [first, second];

    const data = new Uint8Array(96);
    const done = { value: 0 };
    expect(await AtapiDataIn(new Uint8Array(CDB_INQUIRY), 12, 0, 0x200, data, done, 96, 1, ctx)).toBe(0);

    expect(adapter.hex()).toEqual([
      '27', // AtaCommand: wait ready
      '11 00 00', // features
      '12 00 00', // count
      '14 00 00', // byte count limit 0x200: lbaMid
      '15 02 00', // lbaHigh
      '26', // device select check: (0xA0 & 0x10) == 0
      '17 a0 00', // PACKET
      '27', // BSY clear
      '27', // PioDataOut: DRQ
      '41 0c ' + hexOf(CDB_INQUIRY), // the 12 CDB bytes in one block
      '27', // AtapiPacket: ReadReg8(altStatus)
      '27', // and the wait
      '27', // PioDataIn: DRQ
      '25', // byte count high
      '24', // byte count low
      '40 40', // 64 bytes
      '40 20', // the remaining 32
    ]);
    expect(clock.sleeps).toEqual([1, 50]);
    expect(done.value).toBe(96);
    expect(Array.from(data)).toEqual([...first, ...second]);
  });

  it('AtapiDataIn splits a larger read into 64-byte blocks', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x50, 0x58];
    adapter.regs[6] = [0xa0];
    adapter.regs[5] = [0x00];
    adapter.regs[4] = [0xa0]; // 160 bytes per DRQ
    const data = new Uint8Array(160);
    const done = { value: 0 };
    expect(await AtapiDataIn(new Uint8Array(CDB_INQUIRY), 12, 0, 0, data, done, 160, 1, ctx)).toBe(0);
    expect(adapter.hex().slice(-3)).toEqual(['40 40', '40 40', '40 20']);
    // byteCount 0: no byte count limit is written
    expect(adapter.hex()).not.toContain('14 00 00');
    expect(done.value).toBe(160);
  });

  it('AtapiDataOut of 16 bytes: the CDB, then one 0x41 block of 16', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x50, 0x58];
    adapter.regs[6] = [0xa0];
    adapter.regs[5] = [0x00];
    adapter.regs[4] = [0x10];
    const cdb = [0x3b, 0x05, 0, 0, 0, 0, 0, 0, 0x10, 0, 0, 0];
    const payload = Uint8Array.from({ length: 16 }, (_, i) => 0xf0 + i);
    const done = { value: 0 };
    expect(await AtapiDataOut(new Uint8Array(cdb), 12, 0, 0x10, payload, done, 16, 1, ctx)).toBe(0);
    expect(adapter.hex()).toEqual([
      '27',
      '11 00 00',
      '12 00 00',
      '14 10 00',
      '15 00 00',
      '26',
      '17 a0 00',
      '27',
      '27',
      '41 0c ' + hexOf(cdb),
      '27',
      '27',
      '27', // PioDataOut: DRQ
      '25',
      '24',
      '41 10 ' + hexOf(payload),
    ]);
    expect(clock.sleeps).toEqual([1, 50]);
    expect(done.value).toBe(16);
  });

  it('PioDataOut writes 56-byte blocks and the remainder', async () => {
    await UsbOpenDevice();
    adapter.sent.length = 0;
    adapter.regs[7] = [0x58];
    const payload = Uint8Array.from({ length: 120 }, (_, i) => i);
    const done = { value: 0 };
    expect(await PioDataOut(payload, done, 120, 0x200, ctx)).toBe(0);
    expect(adapter.hex()).toEqual([
      '27',
      '41 38 ' + hexOf(payload.subarray(0, 56)),
      '41 38 ' + hexOf(payload.subarray(56, 112)),
      '41 08 ' + hexOf(payload.subarray(112, 120)),
    ]);
    expect(done.value).toBe(120);
  });

  it('AtapiPacket gives code 1 when the device takes none of the CDB', async () => {
    await UsbOpenDevice();
    adapter.regs[7] = [0x50]; // DRQ never set
    expect(await AtapiPacket(new Uint8Array(CDB_INQUIRY), 12, 0, 0, ctx)).toBe(1);
    expect(ctx.result.code).toBe(1);
    expect(ataErrorMsg[1]).toBe('incomplete packet write');
  });

  it('AtapiPacket reports a device error from the PACKET command as code 0 with the error register', async () => {
    await UsbOpenDevice();
    adapter.regs[7] = [0x50, 0x51];
    adapter.regs[1] = [0x20];
    ctx.result.code = 2;
    expect(await AtapiPacket(new Uint8Array(CDB_INQUIRY), 12, 0, 0, ctx)).toBe(1);
    expect(ctx.result.code).toBe(0);
    expect(ctx.result.error).toBe(0x20);
  });

  it('InitAtaContext sets the registers from the base and clears the rest', () => {
    const c = new AtaContext();
    c.result.code = 9;
    c.lbaMid = 5;
    InitAtaContext(c, 0, 0, 1, 15000);
    expect(c.regs.data).toBe(0);
    expect(c.regs.error).toBe(1);
    expect(c.regs.features).toBe(1);
    expect(c.regs.count).toBe(2);
    expect(c.regs.lbaLow).toBe(3);
    expect(c.regs.lbaMid).toBe(4);
    expect(c.regs.lbaHigh).toBe(5);
    expect(c.regs.device).toBe(6);
    expect([c.regs.status, c.regs.command, c.regs.altStatus]).toEqual([7, 7, 7]);
    expect(c.mode).toBe(1);
    expect(c.timeout).toBe(15000);
    expect(c.result.code).toBe(0);
    expect(c.lbaMid).toBe(0);
  });
});
