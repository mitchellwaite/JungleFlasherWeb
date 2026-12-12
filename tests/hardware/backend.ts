// A UsbBackend (src/usb/device.ts) over the `usb` npm package (node-usb 3, a rewrite on nusb) whose `usb` export
// is WebUSB-shaped: getDevices() lists every attached device with no chooser, and its devices are WebUSB
// USBDevice objects (its UsbDevice interface extends USBDevice, so they satisfy UsbDeviceLike as they are).
// This is how `npm run test:hw` runs the app's own code against real hardware from Node.
//
// Facts measured on Windows with this package (2026-12-12): a control transfer fails with "invalid state"
// until the interface is claimed (the app's Pl2303.open and UsbOpenDevice claim before they transfer, and the
// descriptor test claims too). Because WinUSB may refuse to set a configuration again, selectConfiguration(n)
// is made a no-op here when the open device already has configuration n (Chrome's WebUSB allows it, and the
// app selects configuration 1 at every open).
//
// JF_HW_NO_DEVICES=1 is the self-check: the backend then reports no devices at all and the `usb` package is
// never loaded, so a run touches no hardware and every test file must skip.

import type { UsbBackend, UsbConnectionListener, UsbDeviceLike } from '../../src/usb/device';

/** True when JF_HW_NO_DEVICES is set (not empty or 0): the backend reports nothing and loads nothing. */
export function noDevices(): boolean {
  const v = process.env['JF_HW_NO_DEVICES'];
  return v !== undefined && v !== '' && v !== '0';
}

let nativeUsb: Promise<USB> | null = null;

/** The `usb` package's WebUSB object, loaded on first use. */
function native(): Promise<USB> {
  nativeUsb ??= import('usb').then((m) => m.usb);
  return nativeUsb;
}

const patched = new WeakSet<object>();

/** selectConfiguration(n) does nothing when the device already has configuration n (see the header). */
function patchDevice<T extends USBDevice>(device: T): T {
  if (patched.has(device)) return device;
  patched.add(device);
  const original = device.selectConfiguration.bind(device);
  try {
    device.selectConfiguration = async (configurationValue: number) => {
      if (device.opened && device.configuration?.configurationValue === configurationValue) return;
      await original(configurationValue);
    };
  } catch {
    // A device object that can't be patched is used as it is.
  }
  return device;
}

function matches(device: USBDevice, filter: USBDeviceFilter): boolean {
  if (filter.vendorId !== undefined && device.vendorId !== filter.vendorId) return false;
  if (filter.productId !== undefined && device.productId !== filter.productId) return false;
  if (filter.serialNumber !== undefined && device.serialNumber !== filter.serialNumber) return false;
  if (filter.classCode !== undefined && device.deviceClass !== filter.classCode) return false;
  if (filter.subclassCode !== undefined && device.deviceSubclass !== filter.subclassCode) return false;
  if (filter.protocolCode !== undefined && device.deviceProtocol !== filter.protocolCode) return false;
  return true;
}

export interface HardwareBackend extends UsbBackend {
  /** Removes the connect and disconnect listeners the app added, so the process can end. */
  dispose(): Promise<void>;
}

/** Every attached device, or none under JF_HW_NO_DEVICES. */
export async function attachedDevices(): Promise<UsbDeviceLike[]> {
  if (noDevices()) return [];
  const devices = await (await native()).getDevices();
  return devices.map(patchDevice);
}

/** The first attached device with this vendor and product ID, or undefined. */
export async function findAttached(vendorId: number, productId: number): Promise<UsbDeviceLike | undefined> {
  return (await attachedDevices()).find((d) => d.vendorId === vendorId && d.productId === productId);
}

export function hardwareBackend(): HardwareBackend {
  const added: { type: 'connect' | 'disconnect'; handler: (e: USBConnectionEvent) => void }[] = [];
  let disposed = false;
  return {
    getDevices: attachedDevices,
    async requestDevice(options) {
      const filters = options.filters ?? [{}];
      const found = (await attachedDevices()).find((d) => filters.some((f) => matches(d as USBDevice, f)));
      if (!found) throw new DOMException('No device selected.', 'NotFoundError');
      return found;
    },
    addEventListener(type, listener: UsbConnectionListener) {
      if (noDevices()) return;
      const handler = (e: USBConnectionEvent) => listener(patchDevice(e.device));
      added.push({ type, handler });
      void native().then((usb) => {
        if (!disposed) usb.addEventListener(type, handler);
      });
    },
    async dispose() {
      disposed = true;
      if (noDevices() || added.length === 0) return;
      const usb = await native();
      for (const { type, handler } of added) usb.removeEventListener(type, handler);
      added.length = 0;
    },
  };
}
