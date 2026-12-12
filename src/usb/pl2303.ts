// The Prolific PL2303 driver's requests over WebUSB, for the Xecuter CK3i and CK3 Pro kits. Desktop JungleFlasher
// reached the kits through Prolific's Windows driver (private IOCTLs for the CK3i's GPIO pins, a serial line for
// the CK3 Pro); on WinUSB the app sends the USB requests that driver would have sent (docs/PLAN.md, phase 3).
//
// Rules this module keeps (CLAUDE.md "Timeouts"): every control transfer and bulk OUT is raced against a
// timeout, and a timeout breaks the port (it is closed, which aborts the transfer, and every later call fails
// at once; the caller opens a new Pl2303, as the original opens the CK3i for each operation). One request (or
// read-modify-write pair) at a time per device, under a lock of this module's own: libusb.ts's global
// withUsbLock would let a kit starve the adapter. Nothing throws: a rejected WebUSB promise is a failure.
// Opening and closing go through libusb.ts's reference-counted bookkeeping, so a kit opened twice shares one
// WebUSB open.

import type { Ref } from '../ata/ata';
import type { UsbDeviceLike } from './device';
import { usb_claim_interface, usb_close, usb_open, usb_set_configuration, type UsbHandle } from './libusb';

export const PROLIFIC_VENDOR_ID = 0x067b;
export const PL2303_PRODUCT_ID = 0x2303;
/** The CK3i (11D4:8339), JungleFlasher's COM port kind 9. */
export const CK3I_PRODUCT_ID = 0x8339;
/** The CK3 Pro's LCD controller (kind 7). */
export const CK3PRO_LCD_PRODUCT_ID = 0x832e;
/** The CK3 Pro's other PL2303 (kind 6). */
export const CK3PRO_CK3_PRODUCT_ID = 0x832f;
/** Kind 4 (as Prolific's 067B:2303). */
export const CK3PRO_HUB_PL2303_PRODUCT_ID = 0x832d;

const XECUTER_VENDOR_ID = 0x11d4;

/** The browser chooser's filters for the kits: 11D4:8339, 11D4:832E, 11D4:832F, 11D4:832D, 067B:2303. */
export const KIT_FILTERS: USBDeviceFilter[] = [
  { vendorId: XECUTER_VENDOR_ID, productId: CK3I_PRODUCT_ID },
  { vendorId: XECUTER_VENDOR_ID, productId: CK3PRO_LCD_PRODUCT_ID },
  { vendorId: XECUTER_VENDOR_ID, productId: CK3PRO_CK3_PRODUCT_ID },
  { vendorId: XECUTER_VENDOR_ID, productId: CK3PRO_HUB_PL2303_PRODUCT_ID },
  { vendorId: PROLIFIC_VENDOR_ID, productId: PL2303_PRODUCT_ID },
];

/** WebUSB endpoint numbers (bulk OUT 0x02, bulk IN 0x83). */
const EP_OUT = 2;
const EP_IN = 3;
const PACKET = 64;
const CONTROL_TIMEOUT_MS = 2000;
const BULK_OUT_TIMEOUT_MS = 2000;

const VENDOR_REQUEST = 0x01;
const SET_LINE_CODING = 0x20;
const SET_CONTROL_LINE_STATE = 0x22;

const TIMED_OUT = Symbol('timed out');

/** Races a transfer against timeoutMs: its outcome, or TIMED_OUT (the late outcome is dropped). */
async function race<T>(transfer: Promise<T>, timeoutMs: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
  });
  transfer.catch(() => {
    // A transfer that loses the race fails when the device is closed under it; that is expected.
  });
  try {
    return await Promise.race([transfer, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const deviceLocks = new WeakMap<UsbDeviceLike, Promise<unknown>>();

/** Runs fn after every earlier call on this device has finished. Not re-entrant. */
function withDeviceLock<T>(device: UsbDeviceLike, fn: () => Promise<T>): Promise<T> {
  const previous = deviceLocks.get(device) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  deviceLocks.set(
    device,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

/** An open PL2303: the vendor registers, and a serial line on its bulk endpoints. */
export class Pl2303 {
  readonly device: UsbDeviceLike;
  private readonly handle: UsbHandle;
  private isClosed = false;
  private closing: Promise<void> | null = null;
  /** The read pump: the one transferIn outstanding, if any. */
  private pump: Promise<void> | null = null;
  private pumpFailed = false;
  private received: Uint8Array = new Uint8Array(0);
  /** Wakes the reads waiting for data when the port closes. */
  private readonly waiters = new Set<() => void>();

  private constructor(device: UsbDeviceLike, handle: UsbHandle) {
    this.device = device;
    this.handle = handle;
  }

  /** Opens the device (configuration 1, interface 0) through libusb.ts's shared bookkeeping; null on failure. */
  static async open(device: UsbDeviceLike): Promise<Pl2303 | null> {
    const handle = await usb_open(device);
    if (!handle) return null;
    if ((await usb_set_configuration(handle, 1)) < 0 || (await usb_claim_interface(handle, 0)) < 0) {
      await usb_close(handle);
      return null;
    }
    return new Pl2303(device, handle);
  }

  /** True once closed or broken by a timeout. */
  get closed(): boolean {
    return this.isClosed;
  }

  /** Releases the interface and closes, through libusb.ts; idempotent. */
  close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    this.isClosed = true;
    for (const wake of [...this.waiters]) wake();
    // usb_close releases this handle's interface itself, or closes the device with the last handle, which
    // releases everything and aborts what is outstanding. No separate release first: after a timeout it could
    // wait on the hung transfer, and the close that aborts it would never come.
    await usb_close(this.handle);
  }

  /** A timeout: the port is broken. Closing aborts the transfer left outstanding. */
  private breakPort(): void {
    void this.close();
  }

  /** One control transfer's outcome under the timeout; null on a timeout (the port breaks) or a rejection. */
  private async control<T>(transfer: Promise<T>): Promise<T | null> {
    let result: T | typeof TIMED_OUT;
    try {
      result = await race(transfer, CONTROL_TIMEOUT_MS);
    } catch {
      return null;
    }
    if (result === TIMED_OUT) {
      this.breakPort();
      return null;
    }
    return result;
  }

  private async readRegister(value: number, length: number): Promise<Uint8Array | null> {
    if (this.isClosed) return null;
    let transfer: Promise<USBInTransferResult>;
    try {
      transfer = this.device.controlTransferIn(
        { requestType: 'vendor', recipient: 'device', request: VENDOR_REQUEST, value, index: 0 },
        length,
      );
    } catch {
      return null;
    }
    const result = await this.control(transfer);
    if (!result || result.status !== 'ok' || !result.data) return null;
    const d = result.data;
    return new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice();
  }

  private async writeRegister(value: number, index: number): Promise<boolean> {
    if (this.isClosed) return false;
    let transfer: Promise<USBOutTransferResult>;
    try {
      transfer = this.device.controlTransferOut({
        requestType: 'vendor',
        recipient: 'device',
        request: VENDOR_REQUEST,
        value,
        index,
      });
    } catch {
      return false;
    }
    const result = await this.control(transfer);
    return result !== null && result.status === 'ok';
  }

  /** A vendor read (C0 01 value 0000); null on failure. May be shorter than length. */
  vendorRead(value: number, length: number): Promise<Uint8Array | null> {
    return withDeviceLock(this.device, () => this.readRegister(value, length));
  }

  /** A vendor write (40 01 value index), no data. */
  vendorWrite(value: number, index: number): Promise<boolean> {
    return withDeviceLock(this.device, () => this.writeRegister(value, index));
  }

  /**
   * Reads register 1 and writes it back with bit `mask` set or cleared, the two requests under one lock (the
   * driver's read-modify-write of the GPIO register). False on failure.
   * @internal
   */
  setRegister1Bit(mask: number, on: boolean): Promise<boolean> {
    return withDeviceLock(this.device, async () => {
      const r = await this.readRegister(0x0081, 1);
      if (!r || r.length < 1) return false;
      const b = r[0] ?? 0;
      return this.writeRegister(0x0001, on ? b | mask : b & ~mask & 0xff);
    });
  }

  /** The driver's chip init (initChip): register 0 = 1, register 1 = 0, register 2 = 0x44. */
  initChip(): Promise<boolean> {
    return withDeviceLock(this.device, async () => {
      if (!(await this.writeRegister(0x0000, 0x0001))) return false;
      if (!(await this.writeRegister(0x0001, 0x0000))) return false;
      return this.writeRegister(0x0002, 0x0044);
    });
  }

  /**
   * SET_LINE_CODING (class request 0x20 to the interface): dwDTERate, bCharFormat (0 = 1 stop bit, 1 = 1.5,
   * 2 = 2), bParityType (0 none, 1 odd, 2 even, 3 mark, 4 space), bDataBits.
   */
  setLineCoding(baud: number, dataBits: number, parity: number, stopBits: number): Promise<boolean> {
    const data = new Uint8Array(7);
    new DataView(data.buffer).setUint32(0, baud >>> 0, true);
    data[4] = stopBits;
    data[5] = parity;
    data[6] = dataBits;
    return this.classRequest(SET_LINE_CODING, 0, data);
  }

  /** SET_CONTROL_LINE_STATE (class request 0x22): bit 0 DTR, bit 1 RTS. */
  setControlLines(dtr: boolean, rts: boolean): Promise<boolean> {
    return this.classRequest(SET_CONTROL_LINE_STATE, (dtr ? 1 : 0) | (rts ? 2 : 0));
  }

  private classRequest(request: number, value: number, data?: Uint8Array<ArrayBuffer>): Promise<boolean> {
    return withDeviceLock(this.device, async () => {
      if (this.isClosed) return false;
      let transfer: Promise<USBOutTransferResult>;
      try {
        transfer = this.device.controlTransferOut(
          { requestType: 'class', recipient: 'interface', request, value, index: 0 },
          data,
        );
      } catch {
        return false;
      }
      const result = await this.control(transfer);
      return result !== null && result.status === 'ok';
    });
  }

  /** Bulk OUT on endpoint 2: the bytes written, or -1 on failure or timeout (which breaks the port). */
  write(data: Uint8Array): Promise<number> {
    return withDeviceLock(this.device, async () => {
      if (this.isClosed) return -1;
      let result: USBOutTransferResult | typeof TIMED_OUT;
      try {
        result = await race(this.device.transferOut(EP_OUT, data.slice()), BULK_OUT_TIMEOUT_MS);
      } catch {
        return -1;
      }
      if (result === TIMED_OUT) {
        this.breakPort();
        return -1;
      }
      return result.status === 'ok' ? result.bytesWritten : -1;
    });
  }

  /** Starts the one outstanding transferIn if there is none. Its data lands in the receive buffer. */
  private startPump(): Promise<void> {
    if (this.pump) return this.pump;
    this.pumpFailed = false;
    let transfer: Promise<USBInTransferResult>;
    try {
      transfer = this.device.transferIn(EP_IN, PACKET);
    } catch {
      this.pumpFailed = true;
      return Promise.resolve();
    }
    const pump: Promise<void> = transfer.then(
      (result) => {
        if (this.pump === pump) this.pump = null;
        if (result.status !== 'ok') {
          this.pumpFailed = true;
          return;
        }
        const d = result.data;
        if (d && d.byteLength > 0) {
          const more = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
          const joined = new Uint8Array(this.received.length + more.length);
          joined.set(this.received);
          joined.set(more, this.received.length);
          this.received = joined;
        }
      },
      () => {
        // The device went away, or the port closed under the transfer.
        if (this.pump === pump) this.pump = null;
        this.pumpFailed = true;
      },
    );
    this.pump = pump;
    return pump;
  }

  private take(length: number): Uint8Array {
    const n = Math.min(length, this.received.length);
    const out = this.received.slice(0, n);
    this.received = this.received.slice(n);
    return out;
  }

  /**
   * What arrived, up to length bytes, or an empty array when nothing arrived within timeoutMs (not an error).
   * Never more than one transferIn is outstanding: a transfer still pending when the time runs out is left for
   * the next read. A failed transfer (unplugged) ends the read at once with what is buffered.
   */
  async read(length: number, timeoutMs: number): Promise<Uint8Array> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    let wake: (() => void) | undefined;
    const signal = new Promise<void>((resolve) => {
      wake = resolve;
      this.waiters.add(resolve);
      timer = setTimeout(() => {
        expired = true;
        resolve();
      }, timeoutMs);
    });
    try {
      for (;;) {
        if (this.received.length > 0) return this.take(length);
        if (this.isClosed || expired) return new Uint8Array(0);
        const pump = this.startPump();
        if (this.pumpFailed && !this.pump) return new Uint8Array(0);
        await Promise.race([pump, signal]);
        if (this.pumpFailed && this.received.length === 0) return new Uint8Array(0);
      }
    } finally {
      clearTimeout(timer);
      if (wake) this.waiters.delete(wake);
    }
  }
}

// PortioWrite54 (devinst.cpp): IOCTL 0x222054, GP1 output enable (EnableCk3i 1, DisableCk3i 0). Becomes
// C0 01 0081 0000 (1 byte, register 1) then 40 01 0001 r, r = that byte with bit 0x20 set if value is nonzero,
// cleared if 0; the pair is atomic. 1 = success, 0 = failure, as DeviceIoControl.
export async function PortioWrite54(h: Pl2303 | null, value: number): Promise<number> {
  if (!h) return 0;
  return (await h.setRegister1Bit(0x20, value !== 0)) ? 1 : 0;
}

// PortioWrite5C (devinst.cpp): IOCTL 0x22205C, GP1 value (OpenTrayViaCk3i 1, CloseTrayViaCk3i 0). The same
// read-modify-write of register 1 as PortioWrite54, with bit 0x80.
export async function PortioWrite5C(h: Pl2303 | null, value: number): Promise<number> {
  if (!h) return 0;
  return (await h.setRegister1Bit(0x80, value !== 0)) ? 1 : 0;
}

// PortioWrite0C (devinst.cpp): IOCTL 0x22200C. Becomes 40 01 000D v (register 0x0D, value v).
export async function PortioWrite0C(h: Pl2303 | null, value: number): Promise<number> {
  if (!h) return 0;
  return (await h.vendorWrite(0x000d, value & 0xff)) ? 1 : 0;
}

// PortioQuery98 (devinst.cpp): IOCTL 0x222098. Becomes C0 01 8D8D 0000, 2 bytes asked. Byte 0 of the reply goes
// to data.value; the real CK3i answers with one byte, so a short reply is success. No bytes or a stall is
// failure, and data.value is left alone (the original then used an uninitialised byte).
export async function PortioQuery98(h: Pl2303 | null, data: Ref): Promise<number> {
  if (!h) return 0;
  const r = await h.vendorRead(0x8d8d, 2);
  if (!r || r.length < 1) return 0;
  data.value = r[0] ?? 0;
  return 1;
}
