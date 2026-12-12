// navigator.usb for the simulator (UsbBackend): which simulated devices are attached, which the user has
// allowed this page, the chooser, and connect/disconnect events (granted devices only, as in the browser).

import type { UsbBackend, UsbConnectionListener, UsbDeviceLike } from '../device';

/** A simulated USB device the backend can attach: the adapter (adapter.ts) and the kits (kits.ts). */
export interface SimDevice extends UsbDeviceLike {
  /** Plugged in: closed, nothing queued. */
  handleAttach(): void;
  /** Unplugged: pending transfers reject with NotFoundError. */
  handleDetach(): void;
}

function matchesFilter(device: UsbDeviceLike, filter: USBDeviceFilter): boolean {
  return (
    (filter.vendorId === undefined || filter.vendorId === device.vendorId) &&
    (filter.productId === undefined || filter.productId === device.productId)
  );
}

export class SimUsbBackend implements UsbBackend {
  private attachedDevices: SimDevice[] = [];
  private granted = new Set<SimDevice>();
  private listeners: Record<'connect' | 'disconnect', UsbConnectionListener[]> = {
    connect: [],
    disconnect: [],
  };

  /** Plug a device in. A granted one (the default) raises `connect`; an ungranted one waits for requestDevice. */
  attach(device: SimDevice, options: { granted?: boolean } = {}): void {
    const granted = options.granted ?? true;
    if (!this.attachedDevices.includes(device)) this.attachedDevices.push(device);
    device.handleAttach();
    if (granted) this.granted.add(device);
    else this.granted.delete(device);
    if (granted) this.emit('connect', device);
  }

  /** Unplug a device: its pending transfers reject with NotFoundError; a granted one raises `disconnect`. */
  detach(device: SimDevice): void {
    if (!this.attachedDevices.includes(device)) return;
    this.attachedDevices = this.attachedDevices.filter((d) => d !== device);
    device.handleDetach();
    if (this.granted.has(device)) this.emit('disconnect', device);
  }

  /** The device is allowed without the chooser (as if the user had picked it on an earlier visit). */
  grant(device: SimDevice): void {
    this.granted.add(device);
  }

  isGranted(device: SimDevice): boolean {
    return this.granted.has(device);
  }

  getDevices(): Promise<UsbDeviceLike[]> {
    return Promise.resolve(this.attachedDevices.filter((d) => this.granted.has(d)));
  }

  /** The chooser: grants and returns the first attached device matching the filters. */
  requestDevice(options: USBDeviceRequestOptions): Promise<UsbDeviceLike> {
    const filters = options.filters;
    const device = this.attachedDevices.find(
      (d) => filters.length === 0 || filters.some((f) => matchesFilter(d, f)),
    );
    if (!device) return Promise.reject(new DOMException('No device selected.', 'NotFoundError'));
    this.granted.add(device);
    return Promise.resolve(device);
  }

  addEventListener(type: 'connect' | 'disconnect', listener: UsbConnectionListener): void {
    this.listeners[type].push(listener);
  }

  private emit(type: 'connect' | 'disconnect', device: SimDevice): void {
    for (const listener of [...this.listeners[type]]) listener(device);
  }
}
