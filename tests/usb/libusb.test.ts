import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setUsbBackend, type UsbDeviceLike } from '../../src/usb/device';
import {
  USB_ETIMEDOUT,
  usb_bulk_read,
  usb_bulk_write,
  usb_claim_interface,
  usb_close,
  usb_get_devices,
  usb_open,
  usb_release_interface,
  usb_set_configuration,
  withUsbLock,
  type UsbHandle,
} from '../../src/usb/libusb';

/** A scripted USBDevice: records every call; a transfer answers from a handler, or hangs until close(). */
class FakeDevice implements UsbDeviceLike {
  vendorId = 0x11d4;
  productId = 0x8333;
  opened = false;
  log: string[] = [];
  failOpen = false;
  hang = false;
  inStatus: USBTransferStatus = 'ok';
  inData: () => Uint8Array = () => new Uint8Array(0);
  private pending: Array<(e: Error) => void> = [];

  open(): Promise<void> {
    this.log.push('open');
    if (this.failOpen) return Promise.reject(new Error('NetworkError'));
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
    this.log.push(`selectConfiguration ${n}`);
    return Promise.resolve();
  }
  claimInterface(n: number): Promise<void> {
    this.log.push(`claimInterface ${n}`);
    return Promise.resolve();
  }
  releaseInterface(n: number): Promise<void> {
    this.log.push(`releaseInterface ${n}`);
    return Promise.resolve();
  }
  private hung<T>(): Promise<T> {
    return new Promise<T>((_resolve, reject) => this.pending.push(reject));
  }
  transferOut(ep: number, data: BufferSource): Promise<USBOutTransferResult> {
    this.log.push(`out ${ep} ${data.byteLength}`);
    if (this.hang) return this.hung();
    return Promise.resolve({ status: 'ok', bytesWritten: data.byteLength });
  }
  controlTransferIn(): Promise<USBInTransferResult> {
    return Promise.resolve({ status: 'stall' });
  }
  controlTransferOut(): Promise<USBOutTransferResult> {
    return Promise.resolve({ bytesWritten: 0, status: 'stall' });
  }
  transferIn(ep: number, length: number): Promise<USBInTransferResult> {
    this.log.push(`in ${ep} ${length}`);
    if (this.hang) return this.hung();
    const bytes = this.inData();
    return Promise.resolve({
      status: this.inStatus,
      data: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    });
  }
}

async function openConfigured(dev: FakeDevice): Promise<UsbHandle> {
  const h = await usb_open(dev);
  if (!h) throw new Error('open failed');
  expect(await usb_set_configuration(h, 1)).toBe(0);
  expect(await usb_claim_interface(h, 0)).toBe(0);
  return h;
}

describe('libusb shim', () => {
  let dev: FakeDevice;
  beforeEach(() => {
    dev = new FakeDevice();
  });
  afterEach(() => {
    vi.useRealTimers();
    setUsbBackend(null);
  });

  it('lists the backend devices, and none without a backend', async () => {
    // no WebUSB under Node: the default backend is null
    expect(await usb_get_devices()).toEqual([]);
    setUsbBackend({
      getDevices: () => Promise.resolve([dev]),
      requestDevice: () => Promise.resolve(dev),
      addEventListener: () => {},
    });
    expect(await usb_get_devices()).toEqual([dev]);
  });

  it('null handles fail at once', async () => {
    expect(await usb_bulk_write(null, 1, new Uint8Array(1), 1, 100)).toBeLessThan(0);
    expect(await usb_bulk_read(null, 0x81, new Uint8Array(1), 1, 100)).toBeLessThan(0);
    expect(await usb_set_configuration(null, 1)).toBeLessThan(0);
    expect(await usb_claim_interface(null, 0)).toBeLessThan(0);
    expect(await usb_release_interface(null, 0)).toBeLessThan(0);
    expect(await usb_close(null)).toBeLessThan(0);
    expect(await usb_open(null)).toBeNull();
  });

  it('writes to endpoint 1 and reports the bytes written', async () => {
    const h = await openConfigured(dev);
    expect(await usb_bulk_write(h, 1, new Uint8Array([1, 2, 3, 4]), 3, 100)).toBe(3);
    expect(dev.log).toContain('out 1 3');
  });

  it('rounds an IN length up to 64, copies what arrives and returns its length', async () => {
    const h = await openConfigured(dev);
    dev.inData = () => new Uint8Array([9, 8, 7]);
    const buf = new Uint8Array(3);
    expect(await usb_bulk_read(h, 0x81, buf, 3, 100)).toBe(3);
    expect([...buf]).toEqual([9, 8, 7]);
    expect(dev.log).toContain('in 1 64');

    await usb_bulk_read(h, 0x81, new Uint8Array(65), 65, 100);
    expect(dev.log).toContain('in 1 128');
  });

  it('returns the received length on a mismatch, and copies no more than buf holds', async () => {
    const h = await openConfigured(dev);
    dev.inData = () => new Uint8Array([1, 2]);
    const buf = new Uint8Array([0xee, 0xee, 0xee]);
    expect(await usb_bulk_read(h, 0x81, buf, 3, 100)).toBe(2);
    expect([...buf]).toEqual([1, 2, 0xee]);

    dev.inData = () => new Uint8Array(64).fill(5);
    const small = new Uint8Array(4);
    expect(await usb_bulk_read(h, 0x81, small, 4, 100)).toBe(64);
    expect([...small]).toEqual([5, 5, 5, 5]);
  });

  it('turns a stall, a babble and a thrown transfer into negative numbers', async () => {
    const h = await openConfigured(dev);
    dev.inStatus = 'stall';
    expect(await usb_bulk_read(h, 0x81, new Uint8Array(1), 1, 100)).toBeLessThan(0);
    dev.inStatus = 'babble';
    expect(await usb_bulk_read(h, 0x81, new Uint8Array(1), 1, 100)).toBeLessThan(0);
    dev.transferOut = () => Promise.reject(new Error('NotFoundError'));
    expect(await usb_bulk_write(h, 1, new Uint8Array(1), 1, 100)).toBeLessThan(0);
    dev.transferIn = () => {
      throw new Error('disconnected');
    };
    expect(await usb_bulk_read(h, 0x81, new Uint8Array(1), 1, 100)).toBeLessThan(0);
  });

  it('on a timeout returns ETIMEDOUT, closes and reopens, and restores configuration and interface', async () => {
    vi.useFakeTimers();
    const h = await openConfigured(dev);
    dev.log.length = 0;
    dev.hang = true;
    const read = usb_bulk_read(h, 0x81, new Uint8Array(3), 3, 15000);
    await vi.advanceTimersByTimeAsync(14999);
    expect(dev.log).toEqual(['in 1 64']);
    await vi.advanceTimersByTimeAsync(1);
    expect(await read).toBe(USB_ETIMEDOUT);
    expect(dev.log).toEqual(['in 1 64', 'close', 'open', 'selectConfiguration 1', 'claimInterface 0']);
    expect(dev.opened).toBe(true);

    // alive again
    dev.hang = false;
    dev.inData = () => new Uint8Array([1, 2, 3]);
    expect(await usb_bulk_read(h, 0x81, new Uint8Array(3), 3, 15000)).toBe(3);

    // a write times out the same way
    dev.hang = true;
    const write = usb_bulk_write(h, 1, new Uint8Array(2), 2, 2000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await write).toBe(USB_ETIMEDOUT);
  });

  it('is dead after a failed reopen: every later call fails without touching the device', async () => {
    vi.useFakeTimers();
    const h = await openConfigured(dev);
    dev.hang = true;
    dev.failOpen = true;
    const read = usb_bulk_read(h, 0x81, new Uint8Array(3), 3, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await read).toBeLessThan(0);
    dev.log.length = 0;
    dev.hang = false;
    dev.failOpen = false;
    expect(await usb_bulk_write(h, 1, new Uint8Array(1), 1, 1000)).toBeLessThan(0);
    expect(await usb_bulk_read(h, 0x81, new Uint8Array(1), 1, 1000)).toBeLessThan(0);
    expect(await usb_claim_interface(h, 0)).toBeLessThan(0);
    expect(dev.log).toEqual([]);
  });

  it('keeps two concurrent request/reply pairs from interleaving under withUsbLock', async () => {
    const h = await openConfigured(dev);
    dev.log.length = 0;
    const pair = (tag: number) =>
      withUsbLock(async () => {
        await usb_bulk_write(h, 1, new Uint8Array(tag), tag, 100);
        await new Promise((r) => setTimeout(r, 5));
        await usb_bulk_read(h, 0x81, new Uint8Array(1), 1, 100);
      });
    await Promise.all([pair(1), pair(2), pair(3)]);
    expect(dev.log).toEqual(['out 1 1', 'in 1 64', 'out 1 2', 'in 1 64', 'out 1 3', 'in 1 64']);
  });

  it('releases the lock when a task throws', async () => {
    await expect(withUsbLock(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await withUsbLock(() => Promise.resolve(7))).toBe(7);
  });

  describe('two handles on one device', () => {
    it('shares the open device; closing one leaves the other transferring', async () => {
      const a = await openConfigured(dev);
      const b = await usb_open(dev);
      expect(b).not.toBeNull();
      if (!b) return;
      expect(dev.log.filter((l) => l === 'open')).toHaveLength(1);
      expect(await usb_set_configuration(b, 1)).toBe(0);
      expect(await usb_claim_interface(b, 0)).toBe(0);
      expect(dev.log.filter((l) => l.startsWith('claimInterface'))).toHaveLength(1);

      expect(await usb_close(a)).toBe(0);
      expect(dev.log).not.toContain('close');
      expect(dev.log).not.toContain('releaseInterface 0');
      dev.inData = () => new Uint8Array([4, 5, 6]);
      expect(await usb_bulk_write(b, 1, new Uint8Array(2), 2, 100)).toBe(2);
      expect(await usb_bulk_read(b, 0x81, new Uint8Array(3), 3, 100)).toBe(3);
      // the closed one fails
      expect(await usb_bulk_write(a, 1, new Uint8Array(2), 2, 100)).toBeLessThan(0);

      expect(await usb_close(b)).toBe(0);
      expect(dev.log.filter((l) => l === 'close')).toHaveLength(1);
      expect(dev.opened).toBe(false);
    });

    it('releases an interface when the last handle holding it releases it', async () => {
      const a = await openConfigured(dev);
      const b = await openConfigured(dev);
      expect(await usb_release_interface(a, 0)).toBe(0);
      expect(dev.log).not.toContain('releaseInterface 0');
      expect(await usb_release_interface(b, 0)).toBe(0);
      expect(dev.log).toContain('releaseInterface 0');
    });

    it('reopens for both on a timeout, and both survive', async () => {
      vi.useFakeTimers();
      const a = await openConfigured(dev);
      const b = await openConfigured(dev);
      dev.hang = true;
      const read = usb_bulk_read(a, 0x81, new Uint8Array(3), 3, 500);
      await vi.advanceTimersByTimeAsync(500);
      expect(await read).toBe(USB_ETIMEDOUT);
      dev.hang = false;
      dev.inData = () => new Uint8Array([1, 2, 3]);
      expect(await usb_bulk_read(b, 0x81, new Uint8Array(3), 3, 500)).toBe(3);
      expect(await usb_bulk_read(a, 0x81, new Uint8Array(3), 3, 500)).toBe(3);
    });

    it('starts afresh on a device closed under its handles (unplugged and back as the same object)', async () => {
      const stale = await openConfigured(dev);
      await dev.close(); // what an unplug does to the device
      dev.log.length = 0;
      const fresh = await openConfigured(dev);
      expect(dev.log).toEqual(['open', 'selectConfiguration 1', 'claimInterface 0']);
      expect(await usb_bulk_write(fresh, 1, new Uint8Array(1), 1, 100)).toBe(1);
      expect(await usb_bulk_write(stale, 1, new Uint8Array(1), 1, 100)).toBeLessThan(0);
    });

    it('kills both when the reopen fails', async () => {
      vi.useFakeTimers();
      const a = await openConfigured(dev);
      const b = await openConfigured(dev);
      dev.hang = true;
      dev.failOpen = true;
      const read = usb_bulk_read(a, 0x81, new Uint8Array(3), 3, 500);
      await vi.advanceTimersByTimeAsync(500);
      await read;
      dev.hang = false;
      expect(await usb_bulk_write(b, 1, new Uint8Array(1), 1, 500)).toBeLessThan(0);
    });
  });
});
