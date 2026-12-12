// structs.h's AtaChannelInfo, in its own module so Form1 (form1.ts) can hold the channel list without
// importing ports.ts, which extends Form1. ports.ts re-exports it. CommPortInfo is here for the same reason (kits.ts).

import type { UsbDeviceLike } from '../usb/device';
import { KIT_FILTERS } from '../usb/pl2303';

/** An ATA channel found (AtaChannelInfo, 72 bytes): here always an X360USB adapter. */
export class AtaChannelInfo {
  /** The command block's base port (0x1F0, 0x170, a BAR): 0 for an adapter. */
  port = 0;
  /** 1 = SATA, 2 = USB, else IDE. */
  portType = 0;
  /** 1 for the secondary channel: an adapter's is 0 for the PRO and 1 for the Bad Ass. */
  secondary = 0;
  /** 0xA0 (master) or 0xB0 (slave). */
  drive = 0;
  /** The controller's description (char[63]); an adapter's is "TX-360USB-Pro" or "TX-360USB-Bad-Ass". */
  description = '';
  /** The controller's CM problem number. */
  problem = 0;
}

/**
 * structs.h's CommPortInfo (devinst.cpp's usbDeviceList entries): a kit found. portName is the short name
 * kits.ts gives it (there are no COM ports: docs/PLAN.md, phase 3c).
 */
export class CommPortInfo {
  portName = '';
  /** The kind: 4 = PL2303 (067B:2303, 11D4:832D), 5 = CK3 Pro Rev D, 6 = CK3 Pro's CK3 (11D4:832F), 7 = its LCD (11D4:832E), 9 = CK3i (11D4:8339); 0 other USB. */
  type = 0;
  description = '';
  available = 0;
  manufacturer = '';
  product = '';
  serial = '';
  parent = 0;
  port = 0;
  /** Not in the original: the WebUSB device behind this entry, which the original reaches through the COM port's name. */
  device: UsbDeviceLike | null = null;
}

/** True for a device the kit chooser offers (11D4:8339, 832E, 832F, 832D and 067B:2303: KIT_FILTERS). */
export function isKitDevice(device: UsbDeviceLike): boolean {
  return KIT_FILTERS.some((f) => f.vendorId === device.vendorId && f.productId === device.productId);
}
