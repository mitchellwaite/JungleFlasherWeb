// The libusb-win32 calls ata.cpp and Form1.cpp make (usb_open, usb_set_configuration, usb_claim_interface,
// usb_bulk_write, usb_bulk_read, ...), over WebUSB (UsbBackend and UsbDeviceLike, usb/device.ts), so the
// ported code reads like the C. Each call returns 0 or a byte count, or a negative number on error, as
// libusb does; nothing throws out of this module.
//
// What WebUSB does differently, hidden here:
// - An endpoint is a number: 1 (OUT) and 0x81 (IN) are both endpoint 1.
// - A transferIn asks for a length that is a multiple of the endpoint's packet size (64).
// - A transfer has no timeout. Every transfer is raced against the caller's timeout; on expiry the device is
//   closed (which aborts the transfer, so its late reply is never read as the next one's) and reopened, with
//   the last configuration and every claimed interface restored. If that fails every handle on the device is dead.
// - Several handles on one device (libusb allows it) share the one USBDevice: it is opened by the first and
//   closed by the last, an interface is claimed by the first claim and released by the last release.

import { usbBackend, type UsbDeviceLike } from './device';

/** libusb-win32's ETIMEDOUT, returned (negated) by a transfer that ran out of time. */
export const USB_ETIMEDOUT = -116;
/** Other errors: any failure of the device or of the transfer (EIO). */
export const USB_EIO = -5;
/** A stall (EPIPE). */
export const USB_EPIPE = -32;
/** A babble (EOVERFLOW). */
export const USB_EOVERFLOW = -75;
/** An interface the handle never claimed (EINVAL). */
export const USB_EINVAL = -22;
/** A null, closed or dead handle (ENODEV). */
export const USB_ENODEV = -19;

/**
 * What several handles on one device share. libusb gives each usb_open its own handle, but WebUSB has one open
 * state, configuration and set of claimed interfaces per USBDevice, so the device is opened by the first
 * handle, closed by the last, and an interface is claimed by the first handle to claim it and released by the
 * last to release it.
 */
class DeviceState {
  readonly handles = new Set<UsbHandle>();
  /** The last configuration selected on the device, or null if none was. */
  configuration: number | null = null;
  /** The claimed interfaces, with how many handles hold each. */
  readonly claimed = new Map<number, number>();
  /** A reopen after a timeout failed: every handle on the device fails at once. */
  dead = false;
}

const deviceStates = new WeakMap<UsbDeviceLike, DeviceState>();

/** What usb_open returns (libusb's usb_dev_handle). */
export class UsbHandle {
  readonly device: UsbDeviceLike;
  /** The interfaces this handle has claimed and not released. */
  readonly interfaces = new Set<number>();
  /** usb_close was called. */
  closed = false;
  /** @internal */
  readonly state: DeviceState;

  constructor(device: UsbDeviceLike, state: DeviceState) {
    this.device = device;
    this.state = state;
  }

  /** A reopen after a timeout failed: every later call fails at once. */
  get dead(): boolean {
    return this.state.dead;
  }
}

// Reference: usb_init, usb_find_busses, usb_find_devices and usb_get_busses, with the loop over each bus's
// devices. WebUSB has no buses: the devices the page may use are the list. [] when there is no backend.
export async function usb_get_devices(): Promise<UsbDeviceLike[]> {
  const backend = usbBackend();
  if (!backend) return [];
  try {
    return await backend.getDevices();
  } catch {
    return [];
  }
}

// Reference: usb_open. null when the device can't be opened. A device already open through a live handle is
// shared, not opened again.
export async function usb_open(dev: UsbDeviceLike | null): Promise<UsbHandle | null> {
  if (!dev) return null;
  let state = deviceStates.get(dev);
  if (!state) {
    state = new DeviceState();
    deviceStates.set(dev, state);
  }
  if (state.handles.size > 0 && !dev.opened) {
    // The device was closed under its handles (unplugged; a device that comes back as the same object, as
    // the simulator's do, is closed): those handles are stale, and this one starts afresh.
    for (const old of state.handles) old.closed = true;
    state.handles.clear();
  }
  if (state.handles.size === 0) {
    try {
      if (!dev.opened) await dev.open();
    } catch {
      return null;
    }
    state.configuration = null;
    state.claimed.clear();
    state.dead = false;
  }
  const h = new UsbHandle(dev, state);
  state.handles.add(h);
  return h;
}

function usable(h: UsbHandle | null): h is UsbHandle {
  return h !== null && !h.closed && !h.dead;
}

// Reference: usb_set_configuration. Selecting the configuration the device already has is not repeated.
export async function usb_set_configuration(h: UsbHandle | null, n: number): Promise<number> {
  if (!usable(h)) return USB_ENODEV;
  if (h.state.configuration === n) return 0;
  try {
    await h.device.selectConfiguration(n);
  } catch {
    return USB_EIO;
  }
  h.state.configuration = n;
  return 0;
}

// Reference: usb_claim_interface.
export async function usb_claim_interface(h: UsbHandle | null, n: number): Promise<number> {
  if (!usable(h)) return USB_ENODEV;
  if (h.interfaces.has(n)) return 0;
  const count = h.state.claimed.get(n) ?? 0;
  if (count === 0) {
    try {
      await h.device.claimInterface(n);
    } catch {
      return USB_EIO;
    }
  }
  h.state.claimed.set(n, count + 1);
  h.interfaces.add(n);
  return 0;
}

/** Drops h's hold on interface n, releasing it on the device when no handle holds it any more. */
async function releaseHold(h: UsbHandle, n: number): Promise<number> {
  const count = (h.state.claimed.get(n) ?? 1) - 1;
  h.interfaces.delete(n);
  if (count > 0) {
    h.state.claimed.set(n, count);
    return 0;
  }
  h.state.claimed.delete(n);
  try {
    await h.device.releaseInterface(n);
  } catch {
    return USB_EIO;
  }
  return 0;
}

// Reference: usb_release_interface.
export async function usb_release_interface(h: UsbHandle | null, n: number): Promise<number> {
  if (!usable(h)) return USB_ENODEV;
  if (!h.interfaces.has(n)) return USB_EINVAL;
  return releaseHold(h, n);
}

// Reference: usb_close. The handle is unusable afterwards; the device closes with its last handle.
export async function usb_close(h: UsbHandle | null): Promise<number> {
  if (!h) return USB_ENODEV;
  if (h.closed) return USB_ENODEV;
  h.closed = true;
  const state = h.state;
  state.handles.delete(h);
  let result = 0;
  try {
    if (state.handles.size === 0) {
      state.claimed.clear();
      state.configuration = null;
      h.interfaces.clear();
      await h.device.close();
    } else {
      for (const n of [...h.interfaces]) if ((await releaseHold(h, n)) < 0) result = USB_EIO;
    }
  } catch {
    result = USB_EIO;
  }
  return result;
}

/** Closes and reopens the device after a timeout; false (every handle on it dead) if that fails. */
async function reopen(h: UsbHandle): Promise<boolean> {
  const state = h.state;
  try {
    await h.device.close();
  } catch {
    // Closing a device that is already gone is no reason to give up before trying to open it.
  }
  try {
    await h.device.open();
    if (state.configuration !== null) await h.device.selectConfiguration(state.configuration);
    for (const n of state.claimed.keys()) await h.device.claimInterface(n);
    return true;
  } catch {
    state.dead = true;
    return false;
  }
}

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

function statusError(status: USBTransferStatus): number {
  return status === 'stall' ? USB_EPIPE : status === 'babble' ? USB_EOVERFLOW : USB_EIO;
}

// Reference: usb_bulk_write. Endpoint 1 and 0x81 are both WebUSB's endpoint 1. Returns the bytes written.
export async function usb_bulk_write(
  h: UsbHandle | null,
  ep: number,
  data: Uint8Array,
  size: number,
  timeoutMs: number,
): Promise<number> {
  if (!usable(h)) return USB_ENODEV;
  let result: USBOutTransferResult | typeof TIMED_OUT;
  try {
    result = await race(h.device.transferOut(ep & 0x7f, data.slice(0, size)), timeoutMs);
  } catch {
    return USB_EIO;
  }
  if (result === TIMED_OUT) {
    await reopen(h);
    return USB_ETIMEDOUT;
  }
  if (result.status !== 'ok') return statusError(result.status);
  return result.bytesWritten;
}

// Reference: usb_bulk_read. Asks for size rounded up to a multiple of 64, copies what arrives into buf (at
// most what buf holds) and returns the length received, so a caller's "== size" check works as in C.
export async function usb_bulk_read(
  h: UsbHandle | null,
  ep: number,
  buf: Uint8Array,
  size: number,
  timeoutMs: number,
): Promise<number> {
  if (!usable(h)) return USB_ENODEV;
  const asked = Math.max(64, Math.ceil(size / 64) * 64);
  let result: USBInTransferResult | typeof TIMED_OUT;
  try {
    result = await race(h.device.transferIn(ep & 0x7f, asked), timeoutMs);
  } catch {
    return USB_EIO;
  }
  if (result === TIMED_OUT) {
    await reopen(h);
    return USB_ETIMEDOUT;
  }
  if (result.status !== 'ok') return statusError(result.status);
  const data = result.data;
  if (!data) return 0;
  const received = data.byteLength;
  const n = Math.min(received, buf.length);
  buf.set(new Uint8Array(data.buffer, data.byteOffset, n));
  return received;
}

let usbLock: Promise<unknown> = Promise.resolve();

/**
 * Runs fn after every earlier withUsbLock call has finished, and holds the lock until fn settles. Each
 * request/reply pair goes inside one, so two operations can't interleave their packets. Not re-entrant.
 */
export function withUsbLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = usbLock.then(fn, fn);
  usbLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
