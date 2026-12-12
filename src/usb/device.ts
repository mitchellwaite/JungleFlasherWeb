// The part of WebUSB the app uses: navigator.usb (UsbBackend) and USBDevice (UsbDeviceLike). The browser's
// WebUSB and the simulator (usb/sim) both implement it, so everything above runs the same on either.

/** The Xecuter X360USB PRO and Bad Ass: vendor 0x11D4, products 0x8333 and 0x8337 (ata.cpp, Form1.cpp). */
export const X360USB_VENDOR_ID = 0x11d4;
export const X360USB_PRO_PRODUCT_ID = 0x8333;
export const X360USB_BAD_ASS_PRODUCT_ID = 0x8337;

/** The browser's device chooser offers these (USB.requestDevice). */
export const X360USB_FILTERS: USBDeviceFilter[] = [
  { vendorId: X360USB_VENDOR_ID, productId: X360USB_PRO_PRODUCT_ID },
  { vendorId: X360USB_VENDOR_ID, productId: X360USB_BAD_ASS_PRODUCT_ID },
];

/** The members of USBDevice the app uses, with WebUSB's semantics (a transfer has no timeout). */
export interface UsbDeviceLike {
  readonly vendorId: number;
  readonly productId: number;
  /** The string descriptors, when the device has them (WebUSB reads them without opening the device). */
  readonly manufacturerName?: string | null | undefined;
  readonly productName?: string | null | undefined;
  readonly opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<USBOutTransferResult>;
  transferIn(endpointNumber: number, length: number): Promise<USBInTransferResult>;
  /** Control transfers on endpoint 0 (the PL2303's vendor requests: usb/pl2303.ts). */
  controlTransferIn(setup: USBControlTransferParameters, length: number): Promise<USBInTransferResult>;
  controlTransferOut(setup: USBControlTransferParameters, data?: BufferSource): Promise<USBOutTransferResult>;
}

export type UsbConnectionListener = (device: UsbDeviceLike) => void;

/** navigator.usb's part: the devices the page may use, the chooser, attach and detach. */
export interface UsbBackend {
  /** The attached devices the user has allowed this page (in the chooser, now or earlier). */
  getDevices(): Promise<UsbDeviceLike[]>;
  /** The browser's chooser; needs a user gesture. Rejects (NotFoundError) when the user cancels. */
  requestDevice(options: USBDeviceRequestOptions): Promise<UsbDeviceLike>;
  /** An allowed device attached or detached. */
  addEventListener(type: 'connect' | 'disconnect', listener: UsbConnectionListener): void;
}

/** navigator.usb as a UsbBackend, or null when the browser has no WebUSB. */
export function webUsbBackend(): UsbBackend | null {
  if (!('usb' in navigator)) return null;
  const usb = navigator.usb;
  return {
    getDevices: () => usb.getDevices(),
    requestDevice: (options) => usb.requestDevice(options),
    addEventListener: (type, listener) =>
      usb.addEventListener(type, (e: USBConnectionEvent) => listener(e.device)),
  };
}

let backend: UsbBackend | null = null;

/** The backend in use: the simulator's when main.ts (?mock=) or a test set one, else WebUSB's. */
export function usbBackend(): UsbBackend | null {
  backend ??= webUsbBackend();
  return backend;
}

export function setUsbBackend(next: UsbBackend | null): void {
  backend = next;
}
