// Hardware test, READ-ONLY (docs/PLAN.md 3b.1): the Xecuter CK3i (11D4:8339, a Prolific PL2303 on WinUSB).
// It reads the standard device and string descriptors (GET_DESCRIPTOR) and then, through src/usb/pl2303.ts,
// the chip's register 1 (C0 01 0081 0000, 1 byte) and the driver's query (PortioQuery98: C0 01 8D8D, 2 bytes
// asked). Nothing is written: no GPIO, no power, no tray.
//
// Skipped when the CK3i isn't attached. Fails (not skips) when it is attached but can't be opened.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ref } from '../../src/ata/ata';
import type { UsbDeviceLike } from '../../src/usb/device';
import { PortioQuery98, Pl2303 } from '../../src/usb/pl2303';
import { findAttached } from './backend';
import {
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  assertOpenable,
  hex,
  recordTiming,
  titleWithSkip,
  writeLog,
} from './support';

const ck3i = await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const title = titleWithSkip(
  'Xecuter CK3i (read-only)',
  ck3i ? null : 'the CK3i (11D4:8339) is not attached, or JF_HW_NO_DEVICES is set',
);

const GET_DESCRIPTOR = 6;
const DEVICE_DESCRIPTOR = 1;
const STRING_DESCRIPTOR = 3;

async function getDescriptor(
  device: UsbDeviceLike,
  type: number,
  index: number,
  langId: number,
  length: number,
): Promise<Uint8Array> {
  const result = await device.controlTransferIn(
    {
      requestType: 'standard',
      recipient: 'device',
      request: GET_DESCRIPTOR,
      value: (type << 8) | index,
      index: langId,
    },
    length,
  );
  expect(result.status).toBe('ok');
  const d = result.data;
  if (!d) throw new Error(`GET_DESCRIPTOR ${type}/${index} returned no data`);
  return new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice();
}

/**
 * A string descriptor: its raw bytes and its text (UTF-16LE after the two-byte header, up to the first NUL: the
 * CK3i pads its product string with NULs to 30 characters, measured 2026-12-12).
 */
async function getString(device: UsbDeviceLike, index: number, langId: number) {
  const raw = await getDescriptor(device, STRING_DESCRIPTOR, index, langId, 255);
  const end = Math.min(raw[0] ?? raw.length, raw.length);
  const text = new TextDecoder('utf-16le').decode(raw.subarray(2, end)).replace(/\0.*$/s, '');
  return { raw, text };
}

describe.skipIf(!ck3i)(title, () => {
  beforeAll(async () => {
    if (ck3i) await assertOpenable(ck3i, 'The Xecuter CK3i (11D4:8339)');
  });

  const report: string[] = [];
  afterAll(() => {
    writeLog('ck3i', report.join('\r\n') + '\r\n');
  });

  it('has the descriptors the Prolific driver looks for (64-byte endpoint 0, bcdDevice 0400, strings)', async () => {
    if (!ck3i) return;
    // A control transfer needs the interface claimed first on Windows.
    await ck3i.open();
    try {
      await ck3i.selectConfiguration(1);
      await ck3i.claimInterface(0);
      try {
        const device = await getDescriptor(ck3i, DEVICE_DESCRIPTOR, 0, 0, 18);
        const bMaxPacketSize0 = device[7] ?? 0;
        const bcdDevice = (device[12] ?? 0) | ((device[13] ?? 0) << 8);
        const iManufacturer = device[14] ?? 0;
        const iProduct = device[15] ?? 0;
        report.push(
          `device descriptor: bMaxPacketSize0 ${bMaxPacketSize0}, bcdDevice ${hex(bcdDevice)}, iManufacturer ${iManufacturer}, iProduct ${iProduct}`,
        );

        const langs = await getDescriptor(ck3i, STRING_DESCRIPTOR, 0, 0, 255);
        const langId = (langs[2] ?? 9) | ((langs[3] ?? 4) << 8);
        const manufacturer = await getString(ck3i, iManufacturer, langId);
        const product = await getString(ck3i, iProduct, langId);
        report.push(
          `manufacturer ${JSON.stringify(manufacturer.text)} (${manufacturer.raw.length} bytes, byte 50 = ${manufacturer.raw[50]})`,
          `product ${JSON.stringify(product.text)} (${product.raw.length} bytes, byte 46 = ${product.raw[46]})`,
        );
        recordTiming('ck3iDescriptors', {
          bMaxPacketSize0,
          bcdDevice: hex(bcdDevice),
          manufacturer: manufacturer.text,
          manufacturerByte50: manufacturer.raw[50] ?? null,
          product: product.text,
          productByte46: product.raw[46] ?? null,
        });

        expect(bMaxPacketSize0).toBe(64);
        expect(bcdDevice).toBe(0x0400);
        expect(manufacturer.text).toBe('Prolific Technology Inc. ');
        expect(manufacturer.raw[50]).toBe(0x20);
        expect(product.text).toBe('XECUTER CK3i');
      } finally {
        await ck3i.releaseInterface(0);
      }
    } finally {
      await ck3i.close();
    }
  });

  it('answers the vendor read of register 1 and the driver query (values are printed, not checked)', async () => {
    if (!ck3i) return;
    const port = await Pl2303.open(ck3i);
    if (!port) throw new Error("The CK3i opened a moment ago but Pl2303.open can't open it now.");
    try {
      const register1 = await port.vendorRead(0x0081, 1);
      expect(register1, 'vendorRead(0x0081, 1)').not.toBeNull();
      const value = register1?.[0] ?? -1;
      expect(register1?.length).toBeGreaterThanOrEqual(1);

      const ref: Ref = { value: -1 };
      const ok = await PortioQuery98(port, ref);
      expect(ok, 'PortioQuery98').toBe(1);

      const line = `register 1 = ${hex(value, 2)}; PortioQuery98 -> ${hex(ref.value, 2)}`;
      console.log(`[hardware] CK3i: ${line}`);
      report.push(line);
      recordTiming('ck3iRegisters', { register1: hex(value, 2), portioQuery98: hex(ref.value, 2) });
    } finally {
      await port.close();
    }
  });
});
