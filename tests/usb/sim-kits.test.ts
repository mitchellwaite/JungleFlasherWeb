import { describe, expect, it } from 'vitest';
import {
  CK3I_PRODUCT_ID,
  CK3PRO_LCD_PRODUCT_ID,
  CK3PRO_PRODUCT_ID,
  createMockBackend,
  getProfile,
  SimCk3i,
  SimCk3Pro,
  SimCk3ProLcd,
  SimDrive,
  SimUsbBackend,
  SimX360Device,
  ck3iDrivePowered,
  ck3iTrayCommand,
  type SimPl2303,
} from '../../src/usb/sim';

const VENDOR_READ = { requestType: 'vendor', recipient: 'device', request: 1, index: 0 } as const;

async function open(dev: SimPl2303): Promise<void> {
  await dev.open();
  await dev.selectConfiguration(1);
  await dev.claimInterface(0);
}

async function readReg(dev: SimPl2303, value: number, length = 1): Promise<number[] | 'stall'> {
  const r = await dev.controlTransferIn({ ...VENDOR_READ, value }, length);
  if (r.status !== 'ok') return 'stall';
  return [...new Uint8Array(r.data!.buffer, r.data!.byteOffset, r.data!.byteLength)];
}

async function writeReg(dev: SimPl2303, reg: number, v: number): Promise<USBTransferStatus> {
  const r = await dev.controlTransferOut({ ...VENDOR_READ, value: reg, index: v });
  return r.status;
}

/** JungleFlasher's read-modify-write of register 1 (PortioWrite54 / 5C). */
async function modifyGpio(dev: SimPl2303, mask: number, on: boolean): Promise<void> {
  const [v] = (await readReg(dev, 0x0081)) as number[];
  await writeReg(dev, 1, on ? (v ?? 0) | mask : (v ?? 0) & ~mask);
}

/** PortioQuery98 + PortioWrite0C. */
async function modifyBits(dev: SimPl2303, mask: number, on: boolean): Promise<void> {
  const [v] = (await readReg(dev, 0x8d8d, 2)) as number[];
  await writeReg(dev, 0x0d, on ? (v ?? 0) | mask : (v ?? 0) & ~mask);
}

/** A register read through the X360USB PRO's protocol: packet 0x20+reg -> [cmd, lo, hi]. */
async function adapterReg(adapter: SimX360Device, reg: number): Promise<number> {
  await adapter.transferOut(1, Uint8Array.of(0x20 + reg));
  const r = await adapter.transferIn(1, 64);
  return r.data!.getUint8(1);
}

async function adapterWrite(adapter: SimX360Device, reg: number, v: number): Promise<void> {
  await adapter.transferOut(1, Uint8Array.of(0x10 + reg, v, 0));
  await adapter.transferIn(1, 64);
}

async function setup(profile = 'liteon-phat') {
  const drive = new SimDrive(getProfile(profile));
  const adapter = new SimX360Device({ drive });
  await adapter.open();
  await adapter.selectConfiguration(1);
  await adapter.claimInterface(0);
  return { drive, adapter };
}

async function ck3iSetup() {
  const s = await setup();
  const kit = new SimCk3i({ drive: s.drive });
  await open(kit);
  return { ...s, kit };
}

describe('the CK3i', () => {
  it('has the measured descriptors', () => {
    const kit = new SimCk3i({ drive: new SimDrive(getProfile('liteon-phat')) });
    expect(kit.vendorId).toBe(0x11d4);
    expect(kit.productId).toBe(0x8339);
    expect(CK3I_PRODUCT_ID).toBe(0x8339);
    expect(kit.manufacturerName).toBe('Prolific Technology Inc. ');
    expect(kit.productName).toBe('XECUTER CK3i');
    expect('serialNumber' in kit).toBe(false);
  });

  it('follows the WebUSB state rules', async () => {
    const kit = new SimCk3i({ drive: new SimDrive(getProfile('liteon-phat')) });
    const setup = { ...VENDOR_READ, value: 0x0081 };
    await expect(kit.selectConfiguration(1)).rejects.toMatchObject({ name: 'InvalidStateError' });
    await expect(kit.controlTransferIn(setup, 1)).rejects.toMatchObject({ name: 'InvalidStateError' });
    await kit.open();
    expect(kit.opened).toBe(true);
    await expect(kit.claimInterface(0)).rejects.toMatchObject({ name: 'InvalidStateError' });
    await kit.selectConfiguration(1);
    await expect(kit.selectConfiguration(2)).rejects.toMatchObject({ name: 'NotFoundError' });
    // Open and configured, not claimed: a control transfer is refused (WinUSB).
    await expect(kit.controlTransferIn(setup, 1)).rejects.toMatchObject({ name: 'InvalidStateError' });
    await expect(kit.transferIn(3, 64)).rejects.toMatchObject({ name: 'InvalidStateError' });
    await kit.claimInterface(0);
    await expect(kit.claimInterface(1)).rejects.toMatchObject({ name: 'NotFoundError' });
    expect((await kit.controlTransferIn(setup, 1)).status).toBe('ok');
    await expect(kit.transferIn(7, 64)).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(kit.transferOut(3, Uint8Array.of(1))).rejects.toMatchObject({ name: 'NotFoundError' });
    await kit.releaseInterface(0);
    await expect(kit.controlTransferIn(setup, 1)).rejects.toMatchObject({ name: 'InvalidStateError' });
  });

  it('rejects pending transfers on close and on detach', async () => {
    const backend = new SimUsbBackend();
    const kit = new SimCk3i({ drive: new SimDrive(getProfile('liteon-phat')) });
    backend.attach(kit);
    await open(kit);
    const onClose = kit.transferIn(3, 64);
    const caught = onClose.catch((e: unknown) => e);
    await kit.close();
    expect(await caught).toMatchObject({ name: 'AbortError' });
    await open(kit);
    const interrupt = kit.transferIn(1, 8).catch((e: unknown) => e);
    backend.detach(kit);
    expect(await interrupt).toMatchObject({ name: 'NotFoundError' });
    await expect(kit.open()).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(kit.controlTransferIn({ ...VENDOR_READ, value: 0x0081 }, 1)).rejects.toMatchObject({
      name: 'NotFoundError',
    });
    backend.attach(kit);
    expect(kit.opened).toBe(false);
  });

  it('reads the resting registers, 0x8D8D as one byte', async () => {
    const { kit } = await ck3iSetup();
    expect(await readReg(kit, 0x0081)).toEqual([0x00]);
    expect(await readReg(kit, 0x8d8d, 2)).toEqual([0x03]);
    expect(await readReg(kit, 0x8d8d, 1)).toEqual([0x03]);
    expect(await readReg(kit, 0x8484)).toEqual([0x02]);
    expect(await readReg(kit, 0x8383)).toEqual([0x00]);
    expect(await readReg(kit, 0x1234)).toBe('stall');
    const stalled = await kit.controlTransferIn({ ...VENDOR_READ, request: 9, value: 0x0081 }, 1);
    expect(stalled.status).toBe('stall');
  });

  it('accepts the register writes and stalls the others', async () => {
    const { kit } = await ck3iSetup();
    for (const reg of [0, 2, 0x0404, 0x0505, 0x0606]) expect(await writeReg(kit, reg, 0x44)).toBe('ok');
    expect(kit.register(2)).toBe(0x44);
    expect(kit.register(0x0404)).toBe(0x44);
    expect(await writeReg(kit, 7, 1)).toBe('stall');
    const withData = await kit.controlTransferOut({ ...VENDOR_READ, value: 1, index: 0 }, Uint8Array.of(1));
    expect(withData.status).toBe('stall');
    expect(kit.register(1)).toBe(0);
  });

  it('keeps line coding and control lines', async () => {
    const { kit } = await ck3iSetup();
    const coding = new Uint8Array(7);
    new DataView(coding.buffer).setUint32(0, 9600, true);
    coding[6] = 8;
    const out = { requestType: 'class', recipient: 'interface', index: 0 } as const;
    expect((await kit.controlTransferOut({ ...out, request: 0x20, value: 0 }, coding)).status).toBe('ok');
    expect(kit.lineCoding).toEqual({ baud: 9600, stopBits: 0, parity: 0, dataBits: 8 });
    const back = await kit.controlTransferIn({ ...out, request: 0x21, value: 0 }, 7);
    expect([...new Uint8Array(back.data!.buffer)]).toEqual([...coding]);
    expect((await kit.controlTransferOut({ ...out, request: 0x20, value: 0 }, Uint8Array.of(1))).status).toBe(
      'stall',
    );
    await kit.controlTransferOut({ ...out, request: 0x22, value: 3 });
    expect([kit.dtr, kit.rts]).toEqual([true, true]);
    await kit.controlTransferOut({ ...out, request: 0x22, value: 1 });
    expect([kit.dtr, kit.rts]).toEqual([true, false]);
  });

  it('logs the requests exactly', async () => {
    const { kit } = await ck3iSetup();
    await readReg(kit, 0x0081);
    await writeReg(kit, 1, 0x20);
    await readReg(kit, 0x8d8d, 2);
    expect(
      kit.requestLog.map((e) => [e.direction, e.request, e.value, e.index, [...e.data], e.status]),
    ).toEqual([
      ['in', 1, 0x0081, 0, [0], 'ok'],
      ['out', 1, 1, 0x20, [], 'ok'],
      ['in', 1, 0x8d8d, 0, [3], 'ok'],
    ]);
  });

  it('models power and tray in two small functions', () => {
    // Measured on the real CK3i: bit 1 is power off, whatever bit 0 says.
    expect([0x03, 0x01, 0x00, 0x02].map(ck3iDrivePowered)).toEqual([false, true, true, false]);
    expect([0x00, 0x80, 0x20, 0xa0].map(ck3iTrayCommand)).toEqual([null, null, 'close', 'open']);
  });

  it("runs JungleFlasher's EnableCk3i, power cycle and DisableCk3i against the drive", async () => {
    const { kit, drive, adapter } = await ck3iSetup();
    expect(drive.powered).toBe(false); // 0x03 at rest: the drive is off
    await modifyGpio(kit, 0x20, true); // PortioWrite54(1)
    expect(kit.register(1)).toBe(0x20);
    expect(drive.trayOpen).toBe(false);
    await modifyBits(kit, 0x02, false); // PowerOnViaCk3i
    expect(kit.register(0x0d)).toBe(0x01);
    await modifyBits(kit, 0x01, false); // ClearCk3iGpio0: the CK3i takes control, drive on
    expect(kit.register(0x0d)).toBe(0x00);
    expect(drive.powered).toBe(true);
    expect(await adapterReg(adapter, 7)).toBe(0x50);

    await modifyBits(kit, 0x02, true); // PowerOffViaCk3i
    expect(drive.powered).toBe(false);
    expect(await adapterReg(adapter, 7)).toBe(0xff);
    await modifyBits(kit, 0x02, false); // PowerOnViaCk3i
    expect(drive.powered).toBe(true);
    expect(await adapterReg(adapter, 7)).toBe(0x50);

    await modifyGpio(kit, 0x80, true); // OpenTrayViaCk3i
    expect(drive.trayOpen).toBe(true);
    await modifyGpio(kit, 0x80, false); // CloseTrayViaCk3i
    expect(drive.trayOpen).toBe(false);

    await modifyGpio(kit, 0x20, false); // DisableCk3i: GP1's output off, PowerOffViaCk3i, SetCk3iGpio0
    await modifyBits(kit, 0x02, true);
    await modifyBits(kit, 0x01, true);
    expect(kit.register(0x0d)).toBe(0x03);
    expect(drive.powered).toBe(false);
  });

  it('does not move the tray while GP1 is disabled, and it stays put without power', async () => {
    const { kit, drive } = await ck3iSetup();
    await modifyBits(kit, 0x02, false); // the drive on (0x01)
    await writeReg(kit, 1, 0x80); // value set, output disabled
    expect(drive.trayOpen).toBe(false);
    await writeReg(kit, 1, 0xa0);
    expect(drive.trayOpen).toBe(true);
    await modifyBits(kit, 0x01, false);
    await modifyBits(kit, 0x02, true); // power off
    await writeReg(kit, 1, 0x20); // close request: the unpowered drive doesn't move
    expect(drive.trayOpen).toBe(true);
  });

  it('drops the drive out of vendor mode and into a reset on power on', async () => {
    const { kit, drive, adapter } = await ck3iSetup();
    await modifyBits(kit, 0x02, false); // the drive on (0x01)
    drive.vendorStatus = 0x72;
    drive.powerUpMs = 10_000;
    expect(await adapterReg(adapter, 7)).toBe(0x72);
    await modifyBits(kit, 0x01, false);
    await modifyBits(kit, 0x02, true);
    await adapterWrite(adapter, 6, 0x10); // ignored by the unpowered drive
    await modifyBits(kit, 0x02, false);
    expect(drive.vendorStatus).toBeNull();
    expect(await adapterReg(adapter, 7)).toBe(0xd0); // busy after the power cycle
    drive.powerUpMs = 0;
    drive.setPowered(false);
    drive.setPowered(true);
    expect(await adapterReg(adapter, 7)).toBe(0x50);
    expect(await adapterReg(adapter, 6)).toBe(0x00); // the device register reset too
  });

  it('resets to rest when plugged in again', async () => {
    const { kit, drive } = await ck3iSetup();
    const backend = new SimUsbBackend();
    backend.attach(kit);
    await open(kit);
    await modifyBits(kit, 0x03, false);
    expect(drive.powered).toBe(true);
    await modifyBits(kit, 0x02, true);
    expect(drive.powered).toBe(false);
    backend.detach(kit);
    backend.attach(kit);
    expect(kit.register(0x0d)).toBe(0x03);
    expect(drive.powered).toBe(false);
  });
});

async function lcdSetup() {
  const s = await setup();
  const lcd = new SimCk3ProLcd({ drive: s.drive });
  await open(lcd);
  return { ...s, lcd };
}

async function readBulk(dev: SimPl2303, length = 10): Promise<number[]> {
  const r = await dev.transferIn(3, length);
  return [...new Uint8Array(r.data!.buffer, r.data!.byteOffset, r.data!.byteLength)];
}

function lcdText(a: string, b: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(36).fill(0x20);
  out[0] = 0xfe;
  out[1] = 0;
  out[18] = 0xff;
  out[19] = 0xc0;
  for (let i = 0; i < a.length; i++) out[2 + i] = a.charCodeAt(i);
  for (let i = 0; i < b.length; i++) out[20 + i] = b.charCodeAt(i);
  return out;
}

describe('the CK3 Pro', () => {
  it('has two devices with the IDs and invented strings', () => {
    const drive = new SimDrive(getProfile('liteon-phat'));
    const lcd = new SimCk3ProLcd({ drive });
    const second = new SimCk3Pro();
    expect([lcd.vendorId, lcd.productId]).toEqual([0x11d4, 0x832e]);
    expect([second.vendorId, second.productId]).toEqual([0x11d4, 0x832f]);
    expect(CK3PRO_LCD_PRODUCT_ID).toBe(0x832e);
    expect(CK3PRO_PRODUCT_ID).toBe(0x832f);
    expect(lcd.productName).toBe('XECUTER CK3 PRO LCD');
    expect(second.productName).toBe('XECUTER CK3 PRO');
    expect(lcd.manufacturerName).toBe('Prolific Technology Inc. ');
  });

  it('answers the register requests on both chips', async () => {
    const { lcd } = await lcdSetup();
    expect(await readReg(lcd, 0x8d8d, 2)).toEqual([0x03]);
    const second = new SimCk3Pro();
    await open(second);
    expect(await readReg(second, 0x0081)).toEqual([0x00]);
  });

  it('shows the LCD text, also written in pieces', async () => {
    const { lcd } = await lcdSetup();
    const text = lcdText(' XECUTER CK3-CP ', 'JungleFlasherEx');
    await lcd.transferOut(2, text);
    expect([lcd.line1, lcd.line2]).toEqual([' XECUTER CK3-CP ', 'JungleFlasherEx ']);
    await lcd.transferOut(2, lcdText('A', 'B').subarray(0, 1));
    await lcd.transferOut(2, lcdText('A', 'B').subarray(1, 19));
    expect(lcd.line1).toBe(' XECUTER CK3-CP ');
    await lcd.transferOut(2, lcdText('A', 'B').subarray(19));
    expect(lcd.line1.trimEnd()).toBe('A');
    expect(lcd.line2.trimEnd()).toBe('B');
    expect(lcd.commands).toHaveLength(2);
  });

  it('sets and reads contrast and backlight, and reports the version', async () => {
    const { lcd } = await lcdSetup();
    await lcd.transferOut(2, Uint8Array.of(0xfe, 1, 0x30, 0xfe, 2, 0x70));
    expect([lcd.contrast, lcd.backlight]).toEqual([0x30, 0x70]);
    // JungleFlasher reads first, then writes the request: the read stays pending until the reply.
    const contrast = readBulk(lcd);
    await lcd.transferOut(2, Uint8Array.of(0xfe, 3));
    expect(await contrast).toEqual([0x30]);
    await lcd.transferOut(2, Uint8Array.of(0xfe, 4));
    expect(await readBulk(lcd)).toEqual([0x70]); // reply queued before the read
    await lcd.transferOut(2, Uint8Array.of(0xfe, 5));
    const version = await readBulk(lcd);
    expect(version.length).toBeLessThanOrEqual(10);
    expect(String.fromCharCode(...version)).toBe('CK3CP 1.00');
  });

  it('runs the drive commands and the modes', async () => {
    const { lcd, drive, adapter } = await lcdSetup();
    await lcd.transferOut(2, Uint8Array.of(0xfe, 0x07, 0x04));
    expect(drive.trayOpen).toBe(true);
    await lcd.transferOut(2, Uint8Array.of(0xfe, 0x06, 0x04));
    expect(drive.trayOpen).toBe(false);
    await lcd.transferOut(2, Uint8Array.of(0xfe, 0x06, 0x03));
    expect(drive.powered).toBe(false);
    expect(await adapterReg(adapter, 7)).toBe(0xff);
    await lcd.transferOut(2, Uint8Array.of(0xfe, 0x07, 0x03));
    expect(drive.powered).toBe(true);
    expect(await adapterReg(adapter, 7)).toBe(0x50);
    expect(lcd.mode).toBe('manual');
    await lcd.transferOut(2, Uint8Array.of(0xfe, 0x0b));
    expect(lcd.mode).toBe('software');
    await lcd.transferOut(2, Uint8Array.of(0xfe, 0x07, 0x04));
    expect(drive.trayOpen).toBe(true);
    await lcd.transferOut(2, Uint8Array.of(0xfe, 0x0c));
    expect(lcd.mode).toBe('manual');
  });

  it('ignores stray bytes and unknown opcodes', async () => {
    const { lcd, drive } = await lcdSetup();
    await lcd.transferOut(2, Uint8Array.of(0x01, 0x02, 0xfe, 0x7f, 0xfe, 0x07, 0x04));
    expect(drive.trayOpen).toBe(true);
    expect(lcd.commands).toHaveLength(1);
  });

  it('reports a button to a pending read, repeats it until acknowledged', async () => {
    const { lcd } = await lcdSetup();
    const pending = readBulk(lcd);
    expect(lcd.pending.waiters).toBe(1);
    lcd.pressButton(4);
    expect(await pending).toEqual([4]);
    expect(await readBulk(lcd)).toEqual([4]); // not acknowledged: reported again
    await lcd.transferOut(2, Uint8Array.of(0xfe, 0x0a));
    expect(lcd.buttons).toBe(0);
    const next = readBulk(lcd);
    expect(lcd.pending.waiters).toBe(1); // nothing to report: pending
    lcd.pressButton(1);
    expect(await next).toEqual([1]);
    // A press with no read waiting is delivered to the next read.
    await lcd.transferOut(2, Uint8Array.of(0xfe, 0x0a));
    lcd.pressButton(8);
    expect(await readBulk(lcd)).toEqual([8]);
  });

  it('closing aborts a pending read', async () => {
    const { lcd } = await lcdSetup();
    const read = readBulk(lcd).catch((e: unknown) => e);
    await lcd.close();
    expect(await read).toMatchObject({ name: 'AbortError' });
  });
});

describe('createMockBackend kits', () => {
  it('attaches none by default', async () => {
    const mock = createMockBackend(new URLSearchParams('mock=liteon-phat'));
    expect(mock.kits).toEqual({});
    expect(await mock.backend.getDevices()).toHaveLength(1);
  });

  it('attaches the CK3i wired to the first adapter, granted', async () => {
    const mock = createMockBackend(new URLSearchParams('mock=liteon-phat&kit=ck3i'));
    expect(mock.kits.ck3i).toBeInstanceOf(SimCk3i);
    expect(mock.kits.ck3proLcd).toBeUndefined();
    const devices = await mock.backend.getDevices();
    expect(devices.map((d) => d.productId)).toEqual([0x8333, 0x8339]);
    const kit = mock.kits.ck3i!;
    await open(kit);
    await writeReg(kit, 0x0d, 0x02); // enabled, off
    expect(mock.adapters[0]!.drive.powered).toBe(false);
  });

  it('attaches the CK3 Pro pair, and both', async () => {
    const pro = createMockBackend(new URLSearchParams('mock=liteon-phat&kit=ck3pro'));
    expect(pro.kits.ck3i).toBeUndefined();
    expect((await pro.backend.getDevices()).map((d) => d.productId)).toEqual([0x8333, 0x832e, 0x832f]);
    const both = createMockBackend(new URLSearchParams('mock=liteon-phat&kit=both&adapter=both'));
    expect(Object.keys(both.kits).sort()).toEqual(['ck3i', 'ck3pro', 'ck3proLcd']);
    expect(both.kits.ck3i!.drive).toBe(both.adapters[0]!.drive);
    expect(both.kits.ck3proLcd!.drive).toBe(both.adapters[0]!.drive);
  });

  it('kitgranted=0 leaves the kits for the chooser', async () => {
    const mock = createMockBackend(new URLSearchParams('mock=liteon-phat&kit=ck3i&kitgranted=0'));
    expect((await mock.backend.getDevices()).map((d) => d.productId)).toEqual([0x8333]);
    const picked = await mock.backend.requestDevice({
      filters: [{ vendorId: 0x11d4, productId: 0x8339 }],
    });
    expect(picked).toBe(mock.kits.ck3i);
    expect(await mock.backend.getDevices()).toHaveLength(2);
    await expect(
      mock.backend.requestDevice({ filters: [{ vendorId: 0x11d4, productId: 0x832e }] }),
    ).rejects.toMatchObject({ name: 'NotFoundError' });
  });

  it('rejects an unknown kit', () => {
    expect(() => createMockBackend(new URLSearchParams('mock=liteon-phat&kit=ck4'))).toThrow(
      /Unknown mock kit "ck4"\. Valid: ck3i, ck3pro, both/,
    );
  });

  it('raises connect and disconnect for granted kits', () => {
    const backend = new SimUsbBackend();
    const events: string[] = [];
    backend.addEventListener('connect', (d) => events.push(`c${d.productId.toString(16)}`));
    backend.addEventListener('disconnect', (d) => events.push(`d${d.productId.toString(16)}`));
    const kit = new SimCk3i({ drive: new SimDrive(getProfile('liteon-phat')) });
    backend.attach(kit);
    backend.detach(kit);
    expect(events).toEqual(['c8339', 'd8339']);
  });
});
