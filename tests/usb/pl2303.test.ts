import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UsbDeviceLike } from '../../src/usb/device';
import {
  KIT_FILTERS,
  Pl2303,
  PortioQuery98,
  PortioWrite0C,
  PortioWrite54,
  PortioWrite5C,
} from '../../src/usb/pl2303';

interface Req {
  dir: 'in' | 'out';
  type: string;
  recipient: string;
  request: number;
  value: number;
  index: number;
  data: number[] | null;
  length?: number;
}

type Reply = { status: USBTransferStatus; bytes: number[] } | 'hang' | 'reject';

const view = (bytes: number[]): DataView => new DataView(new Uint8Array(bytes).buffer);

/** A scripted PL2303: records every request; control reads answer from `registers`/`controlIn`, bulk IN from a queue. */
class FakeKit implements UsbDeviceLike {
  vendorId = 0x11d4;
  productId = 0x8339;
  opened = false;
  log: string[] = [];
  controls: Req[] = [];
  bulkOut: number[][] = [];
  /** What a vendor read of `value` returns; default is one 0x00 byte. */
  controlIn = new Map<number, Reply>();
  /** Every control transfer hangs until the device closes. */
  hangControl = false;
  /** Every call rejects (NotFoundError), as after an unplug. */
  unplugged = false;
  hangBulkOut = false;
  inFlight = 0;
  maxInFlight = 0;
  transferInCalls = 0;
  /** A queue of bulk IN transfers: resolves when push() is called. */
  private inWaiters: Array<(r: USBInTransferResult) => void> = [];
  private pending: Array<(e: Error) => void> = [];

  open(): Promise<void> {
    this.log.push('open');
    this.opened = true;
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.log.push('close');
    this.opened = false;
    for (const reject of this.pending.splice(0)) reject(new Error('aborted'));
    return Promise.resolve();
  }
  selectConfiguration(n: number): Promise<void> {
    this.log.push(`config ${n}`);
    return Promise.resolve();
  }
  claimInterface(n: number): Promise<void> {
    this.log.push(`claim ${n}`);
    return Promise.resolve();
  }
  releaseInterface(n: number): Promise<void> {
    this.log.push(`release ${n}`);
    return Promise.resolve();
  }
  private hangUntilClosed<T>(): Promise<T> {
    return new Promise<T>((_, reject) => this.pending.push(reject));
  }
  controlTransferIn(setup: USBControlTransferParameters, length: number): Promise<USBInTransferResult> {
    this.controls.push({
      dir: 'in',
      type: setup.requestType,
      recipient: setup.recipient,
      request: setup.request,
      value: setup.value,
      index: setup.index,
      data: null,
      length,
    });
    if (this.unplugged) return Promise.reject(new Error('NotFoundError'));
    if (this.hangControl) return this.hangUntilClosed();
    const reply = this.controlIn.get(setup.value) ?? { status: 'ok', bytes: [0] };
    if (reply === 'hang') return this.hangUntilClosed();
    if (reply === 'reject') return Promise.reject(new Error('NetworkError'));
    return Promise.resolve({ status: reply.status, data: view(reply.bytes) } as USBInTransferResult);
  }
  controlTransferOut(
    setup: USBControlTransferParameters,
    data?: BufferSource,
  ): Promise<USBOutTransferResult> {
    const bytes = data ? [...new Uint8Array(data as ArrayBuffer)] : null;
    this.controls.push({
      dir: 'out',
      type: setup.requestType,
      recipient: setup.recipient,
      request: setup.request,
      value: setup.value,
      index: setup.index,
      data: bytes,
    });
    if (this.unplugged) return Promise.reject(new Error('NotFoundError'));
    if (this.hangControl) return this.hangUntilClosed();
    return Promise.resolve({ status: 'ok', bytesWritten: bytes?.length ?? 0 });
  }
  transferOut(endpoint: number, data: BufferSource): Promise<USBOutTransferResult> {
    expect(endpoint).toBe(2);
    if (this.unplugged) return Promise.reject(new Error('NotFoundError'));
    if (this.hangBulkOut) return this.hangUntilClosed();
    const bytes = [...new Uint8Array(data as ArrayBuffer)];
    this.bulkOut.push(bytes);
    return Promise.resolve({ status: 'ok', bytesWritten: bytes.length });
  }
  transferIn(endpoint: number, length: number): Promise<USBInTransferResult> {
    expect(endpoint).toBe(3);
    expect(length).toBe(64);
    this.transferInCalls++;
    if (this.unplugged) return Promise.reject(new Error('NotFoundError'));
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    return new Promise<USBInTransferResult>((resolve, reject) => {
      this.pending.push(reject);
      this.inWaiters.push((r) => {
        this.inFlight--;
        resolve(r);
      });
    });
  }
  /** Bytes arrive on the bulk IN endpoint (answers the outstanding transferIn, if any). */
  push(bytes: number[]): void {
    const waiter = this.inWaiters.shift();
    waiter?.({ status: 'ok', data: view(bytes) } as USBInTransferResult);
  }
}

const hex = (r: Req): string =>
  `${r.dir === 'in' ? 'C0' : '40'} ${r.request.toString(16).padStart(2, '0')} ${r.value
    .toString(16)
    .padStart(4, '0')} ${r.index.toString(16).padStart(4, '0')}`;

async function openKit(kit: FakeKit): Promise<Pl2303> {
  const p = await Pl2303.open(kit);
  if (!p) throw new Error('open failed');
  return p;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('open and close', () => {
  it('selects configuration 1, claims interface 0 and closes through the shared bookkeeping', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    expect(kit.log).toEqual(['open', 'config 1', 'claim 0']);
    expect(p.closed).toBe(false);
    await p.close();
    await p.close();
    expect(p.closed).toBe(true);
    // The last handle closes the device, which releases the interface itself.
    expect(kit.log).toEqual(['open', 'config 1', 'claim 0', 'close']);
  });

  it('two Pl2303 on one device share one open; closing one keeps the other working', async () => {
    const kit = new FakeKit();
    const a = await openKit(kit);
    const b = await openKit(kit);
    expect(kit.log.filter((l) => l === 'open')).toHaveLength(1);
    await a.close();
    expect(kit.opened).toBe(true);
    expect(kit.log).not.toContain('close');
    expect(await PortioWrite0C(b, 5)).toBe(1);
    await b.close();
    expect(kit.log).toContain('close');
  });

  it('has the chooser filters for the kits', () => {
    expect(KIT_FILTERS.map((f) => `${f.vendorId?.toString(16)}:${f.productId?.toString(16)}`)).toEqual([
      '11d4:8339',
      '11d4:832e',
      '11d4:832f',
      '11d4:832d',
      '67b:2303',
    ]);
  });
});

describe('the Portio functions', () => {
  it('a null handle fails at once', async () => {
    expect(await PortioWrite54(null, 1)).toBe(0);
    expect(await PortioWrite5C(null, 1)).toBe(0);
    expect(await PortioWrite0C(null, 1)).toBe(0);
    expect(await PortioQuery98(null, { value: 7 })).toBe(0);
  });

  it('PortioWrite54 reads register 1 then writes it with bit 0x20 set, keeping the other bits', async () => {
    const kit = new FakeKit();
    kit.controlIn.set(0x81, { status: 'ok', bytes: [0x41] });
    const p = await openKit(kit);
    expect(await PortioWrite54(p, 1)).toBe(1);
    expect(kit.controls.map(hex)).toEqual(['C0 01 0081 0000', '40 01 0001 0061']);
    expect(kit.controls[0]).toMatchObject({ type: 'vendor', recipient: 'device', length: 1 });
    expect(kit.controls[1]).toMatchObject({ type: 'vendor', recipient: 'device', data: null });
  });

  it('PortioWrite54 clears bit 0x20 for zero', async () => {
    const kit = new FakeKit();
    kit.controlIn.set(0x81, { status: 'ok', bytes: [0xff] });
    const p = await openKit(kit);
    expect(await PortioWrite54(p, 0)).toBe(1);
    expect(kit.controls.map(hex)).toEqual(['C0 01 0081 0000', '40 01 0001 00df']);
  });

  it('PortioWrite5C uses bit 0x80', async () => {
    const kit = new FakeKit();
    kit.controlIn.set(0x81, { status: 'ok', bytes: [0x20] });
    const p = await openKit(kit);
    expect(await PortioWrite5C(p, 1)).toBe(1);
    expect(await PortioWrite5C(p, 0)).toBe(1);
    expect(kit.controls.map(hex)).toEqual([
      'C0 01 0081 0000',
      '40 01 0001 00a0',
      'C0 01 0081 0000',
      '40 01 0001 0020',
    ]);
  });

  it('the read-modify-write pair is atomic against other requests', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    const results = await Promise.all([PortioWrite54(p, 1), PortioWrite0C(p, 3), PortioWrite5C(p, 1)]);
    expect(results).toEqual([1, 1, 1]);
    expect(kit.controls.map(hex)).toEqual([
      'C0 01 0081 0000',
      '40 01 0001 0020',
      '40 01 000d 0003',
      'C0 01 0081 0000',
      '40 01 0001 0080',
    ]);
  });

  it('PortioWrite5C fails when the register read stalls, and writes nothing', async () => {
    const kit = new FakeKit();
    kit.controlIn.set(0x81, { status: 'stall', bytes: [] });
    const p = await openKit(kit);
    expect(await PortioWrite5C(p, 1)).toBe(0);
    expect(kit.controls).toHaveLength(1);
  });

  it('PortioWrite0C writes register 0x0D', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    expect(await PortioWrite0C(p, 0x02)).toBe(1);
    expect(kit.controls.map(hex)).toEqual(['40 01 000d 0002']);
  });

  describe('PortioQuery98', () => {
    it('a one-byte reply is success', async () => {
      const kit = new FakeKit();
      kit.controlIn.set(0x8d8d, { status: 'ok', bytes: [0x03] });
      const p = await openKit(kit);
      const data = { value: 0xaa };
      expect(await PortioQuery98(p, data)).toBe(1);
      expect(data.value).toBe(3);
      expect(kit.controls.map(hex)).toEqual(['C0 01 8d8d 0000']);
      expect(kit.controls[0]?.length).toBe(2);
    });

    it('a two-byte reply keeps byte 0', async () => {
      const kit = new FakeKit();
      kit.controlIn.set(0x8d8d, { status: 'ok', bytes: [0x05, 0x09] });
      const p = await openKit(kit);
      const data = { value: 0 };
      expect(await PortioQuery98(p, data)).toBe(1);
      expect(data.value).toBe(5);
    });

    it('a zero-byte reply or a stall fails and leaves data alone', async () => {
      const kit = new FakeKit();
      const p = await openKit(kit);
      const data = { value: 0x77 };
      kit.controlIn.set(0x8d8d, { status: 'ok', bytes: [] });
      expect(await PortioQuery98(p, data)).toBe(0);
      kit.controlIn.set(0x8d8d, { status: 'stall', bytes: [] });
      expect(await PortioQuery98(p, data)).toBe(0);
      expect(data.value).toBe(0x77);
      expect(p.closed).toBe(false);
    });
  });
});

describe('chip init and the serial line requests', () => {
  it('initChip writes registers 0, 1 and 2 in order', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    expect(await p.initChip()).toBe(true);
    expect(kit.controls.map(hex)).toEqual(['40 01 0000 0001', '40 01 0001 0000', '40 01 0002 0044']);
  });

  it('setLineCoding sends the 7-byte class request to the interface', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    expect(await p.setLineCoding(9600, 8, 0, 0)).toBe(true);
    expect(kit.controls[0]).toMatchObject({
      dir: 'out',
      type: 'class',
      recipient: 'interface',
      request: 0x20,
      value: 0,
      index: 0,
      data: [0x80, 0x25, 0x00, 0x00, 0, 0, 8],
    });
    expect(await p.setLineCoding(115200, 7, 2, 2)).toBe(true);
    expect(kit.controls[1]?.data).toEqual([0x00, 0xc2, 0x01, 0x00, 2, 2, 7]);
  });

  it('setControlLines sends request 0x22 with DTR in bit 0 and RTS in bit 1', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    expect(await p.setControlLines(true, false)).toBe(true);
    expect(await p.setControlLines(false, true)).toBe(true);
    expect(await p.setControlLines(true, true)).toBe(true);
    expect(await p.setControlLines(false, false)).toBe(true);
    expect(kit.controls.map((c) => [c.type, c.recipient, c.request, c.value, c.data])).toEqual([
      ['class', 'interface', 0x22, 1, null],
      ['class', 'interface', 0x22, 2, null],
      ['class', 'interface', 0x22, 3, null],
      ['class', 'interface', 0x22, 0, null],
    ]);
  });
});

describe('timeouts and failures', () => {
  it('a control timeout fails the call, closes the device, and every later call fails at once', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    kit.hangControl = true;
    const result = PortioWrite0C(p, 1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toBe(0);
    expect(p.closed).toBe(true);
    expect(kit.opened).toBe(false);
    const calls = kit.controls.length;
    expect(await PortioWrite54(p, 1)).toBe(0);
    expect(await p.setControlLines(true, true)).toBe(false);
    expect(await p.write(new Uint8Array([1]))).toBe(-1);
    expect(await p.vendorRead(0x81, 1)).toBeNull();
    expect(kit.controls).toHaveLength(calls);
  });

  it('a bulk OUT timeout returns -1 and breaks the port', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    kit.hangBulkOut = true;
    const result = p.write(new Uint8Array([0xfe, 7, 3]));
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toBe(-1);
    expect(p.closed).toBe(true);
    expect(kit.opened).toBe(false);
  });

  it('bulk write sends one transfer on endpoint 2 and returns the length', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    const data = new Uint8Array(100).fill(0x5a);
    expect(await p.write(data)).toBe(100);
    expect(kit.bulkOut).toHaveLength(1);
    expect(kit.bulkOut[0]).toHaveLength(100);
  });

  it('an unplugged device turns rejections into failures', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    kit.unplugged = true;
    expect(await PortioWrite54(p, 1)).toBe(0);
    expect(await PortioWrite0C(p, 1)).toBe(0);
    expect(await PortioQuery98(p, { value: 0 })).toBe(0);
    expect(await p.initChip()).toBe(false);
    expect(await p.setLineCoding(9600, 8, 0, 0)).toBe(false);
    expect(await p.write(new Uint8Array([1]))).toBe(-1);
    expect(await p.read(8, 100)).toEqual(new Uint8Array(0));
  });

  it('open fails (null) when the device does not open', async () => {
    const kit = new FakeKit();
    kit.open = () => Promise.reject(new Error('NetworkError'));
    expect(await Pl2303.open(kit)).toBeNull();
  });
});

describe('the read pump', () => {
  it('returns bytes that arrive, up to the length asked', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    const r = p.read(2, 1000);
    await vi.advanceTimersByTimeAsync(10);
    kit.push([1, 2, 3]);
    expect(await r).toEqual(new Uint8Array([1, 2]));
    // The rest stays buffered, with no new transfer.
    expect(await p.read(8, 1000)).toEqual(new Uint8Array([3]));
    expect(kit.transferInCalls).toBe(1);
  });

  it('keeps one transferIn outstanding across timed-out reads, and the next read gets late data', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    for (let i = 0; i < 3; i++) {
      const r = p.read(8, 20);
      await vi.advanceTimersByTimeAsync(20);
      expect(await r).toEqual(new Uint8Array(0));
    }
    expect(kit.transferInCalls).toBe(1);
    expect(kit.maxInFlight).toBe(1);
    kit.push([0xaa, 0xbb]);
    await vi.advanceTimersByTimeAsync(0);
    expect(await p.read(8, 20)).toEqual(new Uint8Array([0xaa, 0xbb]));
    expect(kit.maxInFlight).toBe(1);
  });

  it('two reads at once share the one transfer', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    const a = p.read(8, 50);
    const b = p.read(8, 50);
    await vi.advanceTimersByTimeAsync(5);
    kit.push([9]);
    await vi.advanceTimersByTimeAsync(50);
    const results = await Promise.all([a, b]);
    expect(results.map((r) => r.length).sort()).toEqual([0, 1]);
    expect(kit.maxInFlight).toBe(1);
  });

  it('a write goes through while a read waits', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    const r = p.read(8, 500);
    await vi.advanceTimersByTimeAsync(5);
    expect(await p.write(new Uint8Array([0xfe, 0x07, 0x03]))).toBe(3);
    expect(await PortioWrite0C(p, 1)).toBe(1);
    expect(kit.bulkOut).toEqual([[0xfe, 0x07, 0x03]]);
    kit.push([0x55]);
    expect(await r).toEqual(new Uint8Array([0x55]));
  });

  it('close releases a waiting read with what is buffered (here nothing)', async () => {
    const kit = new FakeKit();
    const p = await openKit(kit);
    const r = p.read(8, 10_000);
    await vi.advanceTimersByTimeAsync(5);
    await p.close();
    expect(await r).toEqual(new Uint8Array(0));
    expect(await p.read(8, 100)).toEqual(new Uint8Array(0));
  });
});
