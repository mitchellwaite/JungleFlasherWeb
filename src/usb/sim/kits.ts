// The simulated Xecuter kits that switch the drive's power and tray: the CK3i (11D4:8339) and the CK3 Pro (a
// hub with two PL2303s: the LCD controller 11D4:832E and 11D4:832F), wired to a SimDrive (drive.ts).
//
// All three are Prolific PL2303 USB-serial chips (docs/PLAN.md, "Why WebUSB"). SimPl2303 is the chip: the state
// rules of a WebUSB device, the vendor register requests (bRequest 01) and the CDC-style class requests (line
// coding, control lines), the bulk endpoints. The CK3i adds what JungleFlasher's GPIO writes do to the drive;
// the CK3 Pro's LCD adds its 9600-baud serial protocol. What the real kits do is known only as far as
// docs/PLAN.md says; every guess is in one small function or comment marked "sim's choice" so it is easy to
// change once the hardware has been measured.

import { X360USB_VENDOR_ID } from '../device';
import type { SimDevice } from './backend';
import type { SimDrive } from './drive';

export const CK3I_PRODUCT_ID = 0x8339;
export const CK3PRO_LCD_PRODUCT_ID = 0x832e;
export const CK3PRO_PRODUCT_ID = 0x832f;

/** Endpoints, measured on the real CK3i: interrupt IN 1, bulk OUT 2 (64 bytes), bulk IN 3 (64 bytes). */
export const PL2303_INTERRUPT_IN = 1;
export const PL2303_BULK_OUT = 2;
export const PL2303_BULK_IN = 3;

/** The registers JungleFlasher's requests reach (value of the vendor write; the GPIOs are register 1). */
export const REG_GPIO = 0x01;
export const REG_BITS = 0x0d;
/** Register 1: GP0 and GP1 output enables and values. */
export const GPIO_GP0_ENABLE = 0x10;
export const GPIO_GP1_ENABLE = 0x20;
export const GPIO_GP0_VALUE = 0x40;
export const GPIO_GP1_VALUE = 0x80;

/** Writable register numbers (the value of a vendor write): 0, 1, 2, 0x0D and the flow-control ones. */
const WRITABLE = new Set([0x00, 0x01, 0x02, 0x0d, 0x0404, 0x0505, 0x0606]);

export interface ControlLogEntry {
  direction: 'in' | 'out';
  requestType: USBRequestType;
  recipient: USBRecipient;
  request: number;
  value: number;
  index: number;
  /** In: the bytes returned. Out: the bytes sent (empty for a register write). */
  data: Uint8Array;
  status: USBTransferStatus;
}

export interface LineCoding {
  baud: number;
  /** 0 = 1 stop bit, 1 = 1.5, 2 = 2. */
  stopBits: number;
  /** 0 none, 1 odd, 2 even, 3 mark, 4 space. */
  parity: number;
  dataBits: number;
}

interface Waiter {
  endpoint: number;
  length: number;
  resolve: (r: USBInTransferResult) => void;
  reject: (e: unknown) => void;
}

function domError(message: string, name: string): DOMException {
  return new DOMException(message, name);
}

function toBytes(data: BufferSource | undefined): Uint8Array {
  if (!data) return new Uint8Array(0);
  return ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
    : new Uint8Array(data.slice(0));
}

function inResult(bytes: Uint8Array): USBInTransferResult {
  const copy = bytes.slice();
  return { data: new DataView(copy.buffer), status: 'ok' };
}

/**
 * The PL2303 as WebUSB shows it: configuration 1, interface 0 (class 0xFF), the vendor register requests and
 * the line-coding class requests. Control transfers need the device open and the interface claimed (as
 * WinUSB, and node-usb on the real CK3i, require).
 */
export abstract class SimPl2303 implements SimDevice {
  readonly vendorId = X360USB_VENDOR_ID;
  abstract readonly productId: number;
  abstract readonly manufacturerName: string | null;
  abstract readonly productName: string | null;

  /** The control requests received, oldest first. */
  readonly requestLog: ControlLogEntry[] = [];
  /** The bulk OUT writes received (endpoint 2), oldest first, as the host sent them. */
  readonly bulkOutLog: Uint8Array[] = [];
  lineCoding: LineCoding = { baud: 9600, stopBits: 0, parity: 0, dataBits: 8 };
  /** SET_CONTROL_LINE_STATE: value bit 0 DTR, bit 1 RTS. */
  dtr = false;
  rts = false;

  /** Registers by number. At rest (MEASURED on the real CK3i): register 1 = 0x00, register 0x0D = 0x03. */
  protected registers = new Map<number, number>();

  private isOpen = false;
  private configured = false;
  private claimed = false;
  private attached = true;
  private inQueue: Uint8Array[] = [];
  private waiters: Waiter[] = [];

  constructor() {
    this.resetRegisters();
  }

  get opened(): boolean {
    return this.isOpen;
  }

  /** The port is open and its interface claimed: what a serial line needs to be heard (the key exploit's frame). */
  get portOpen(): boolean {
    return this.isOpen && this.claimed;
  }

  /** The register's value (0 if never written). */
  register(reg: number): number {
    return this.registers.get(reg) ?? 0;
  }

  clearLog(): void {
    this.requestLog.length = 0;
    this.bulkOutLog.length = 0;
  }

  /** A write to the register changed it (after the value is stored). The CK3i acts on the drive here. */
  protected onRegisterWrite(_reg: number): void {}

  /** The bytes of a bulk OUT write (endpoint 2). The CK3 Pro's LCD parses them. */
  protected onBulkOut(_data: Uint8Array): void {}

  /** Put data on bulk IN: to a pending transferIn on endpoint 3, else queued for the next. */
  protected sendBulkIn(data: Uint8Array): void {
    const index = this.waiters.findIndex((w) => w.endpoint === PL2303_BULK_IN);
    const waiter = index >= 0 ? this.waiters[index] : undefined;
    if (waiter) {
      this.waiters.splice(index, 1);
      this.respond(waiter, data);
    } else this.inQueue.push(data.slice());
  }

  /** Something to give a transferIn on endpoint 3 when the queue is empty (the CK3 Pro's pending button). */
  protected idleBulkIn(): Uint8Array | null {
    return null;
  }

  private respond(waiter: Waiter, data: Uint8Array): void {
    // A bulk IN transfer longer than the host asked for would babble; the sim splits it and keeps the rest.
    const head = data.slice(0, waiter.length);
    if (data.length > waiter.length) this.inQueue.unshift(data.slice(waiter.length));
    waiter.resolve(inResult(head));
  }

  protected resetRegisters(): void {
    this.registers = new Map([
      [0x00, 0x00],
      [REG_GPIO, 0x00],
      [0x02, 0x00],
      [REG_BITS, 0x03],
    ]);
    this.lineCoding = { baud: 9600, stopBits: 0, parity: 0, dataBits: 8 };
    this.dtr = false;
    this.rts = false;
  }

  /** The chip resets when plugged in. */
  handleAttach(): void {
    this.attached = true;
    this.isOpen = false;
    this.configured = false;
    this.claimed = false;
    this.inQueue = [];
    this.flush();
    this.resetRegisters();
    this.onRegisterWrite(REG_BITS);
    this.onRegisterWrite(REG_GPIO);
  }

  handleDetach(): void {
    this.attached = false;
    this.isOpen = false;
    this.configured = false;
    this.claimed = false;
    this.inQueue = [];
    this.flush(domError('The device was disconnected.', 'NotFoundError'));
  }

  // ---- WebUSB ----

  open(): Promise<void> {
    if (!this.attached) return Promise.reject(domError('The device was disconnected.', 'NotFoundError'));
    this.isOpen = true;
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.isOpen = false;
    this.claimed = false;
    this.inQueue = [];
    this.flush(domError('The transfer was aborted: the device was closed.', 'AbortError'));
    return Promise.resolve();
  }

  selectConfiguration(configurationValue: number): Promise<void> {
    if (!this.isOpen)
      return Promise.reject(domError('The device must be opened first.', 'InvalidStateError'));
    if (configurationValue !== 1)
      return Promise.reject(domError('The configuration index is invalid.', 'NotFoundError'));
    this.configured = true;
    return Promise.resolve();
  }

  claimInterface(interfaceNumber: number): Promise<void> {
    if (!this.isOpen || !this.configured)
      return Promise.reject(domError('The device must be opened and configured first.', 'InvalidStateError'));
    if (interfaceNumber !== 0)
      return Promise.reject(domError('The interface number is invalid.', 'NotFoundError'));
    this.claimed = true;
    return Promise.resolve();
  }

  releaseInterface(interfaceNumber: number): Promise<void> {
    if (!this.isOpen)
      return Promise.reject(domError('The device must be opened first.', 'InvalidStateError'));
    if (interfaceNumber !== 0)
      return Promise.reject(domError('The interface number is invalid.', 'NotFoundError'));
    this.claimed = false;
    return Promise.resolve();
  }

  private checkReady(): DOMException | null {
    if (!this.attached) return domError('The device was disconnected.', 'NotFoundError');
    if (!this.isOpen || !this.configured || !this.claimed)
      return domError(
        'The device must be opened, configured and its interface claimed.',
        'InvalidStateError',
      );
    return null;
  }

  transferOut(endpointNumber: number, data: BufferSource): Promise<USBOutTransferResult> {
    const error = this.checkReady();
    if (error) return Promise.reject(error);
    if (endpointNumber !== PL2303_BULK_OUT)
      return Promise.reject(domError('The endpoint number is invalid.', 'NotFoundError'));
    const bytes = toBytes(data);
    this.bulkOutLog.push(bytes);
    this.onBulkOut(bytes);
    return Promise.resolve({ bytesWritten: bytes.length, status: 'ok' });
  }

  /**
   * Endpoint 3 (bulk IN): data when there is some, else pending until there is or the device closes.
   * Endpoint 1 (interrupt IN, the modem status): pending forever (the sim never raises one).
   */
  transferIn(endpointNumber: number, length: number): Promise<USBInTransferResult> {
    const error = this.checkReady();
    if (error) return Promise.reject(error);
    if (endpointNumber !== PL2303_BULK_IN && endpointNumber !== PL2303_INTERRUPT_IN)
      return Promise.reject(domError('The endpoint number is invalid.', 'NotFoundError'));
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { endpoint: endpointNumber, length, resolve, reject };
      if (endpointNumber === PL2303_BULK_IN) {
        const queued = this.inQueue.shift() ?? this.idleBulkIn();
        if (queued) {
          this.respond(waiter, queued);
          return;
        }
      }
      this.waiters.push(waiter);
    });
  }

  private flush(rejectWith?: unknown): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters)
      waiter.reject(rejectWith ?? domError('The transfer was aborted.', 'AbortError'));
  }

  /** Transfers waiting and bytes queued on bulk IN: for tests. */
  get pending(): { queued: number; waiters: number } {
    return { queued: this.inQueue.length, waiters: this.waiters.length };
  }

  // ---- control transfers ----

  private logControl(entry: ControlLogEntry): void {
    this.requestLog.push({ ...entry, data: entry.data.slice() });
  }

  controlTransferIn(setup: USBControlTransferParameters, length: number): Promise<USBInTransferResult> {
    const error = this.checkControl();
    if (error) return Promise.reject(error);
    const base = {
      direction: 'in' as const,
      requestType: setup.requestType,
      recipient: setup.recipient,
      request: setup.request,
      value: setup.value,
      index: setup.index,
    };
    let data: Uint8Array | null = null;
    if (setup.requestType === 'vendor' && setup.recipient === 'device' && setup.request === 0x01)
      data = this.readRegister(setup.value);
    else if (setup.requestType === 'class' && setup.recipient === 'interface' && setup.request === 0x21)
      data = this.getLineCoding();
    if (!data) {
      this.logControl({ ...base, data: new Uint8Array(0), status: 'stall' });
      return Promise.resolve({ status: 'stall' });
    }
    const cut = data.slice(0, length);
    this.logControl({ ...base, data: cut, status: 'ok' });
    return Promise.resolve(inResult(cut));
  }

  controlTransferOut(
    setup: USBControlTransferParameters,
    data?: BufferSource,
  ): Promise<USBOutTransferResult> {
    const error = this.checkControl();
    if (error) return Promise.reject(error);
    const bytes = toBytes(data);
    const base = {
      direction: 'out' as const,
      requestType: setup.requestType,
      recipient: setup.recipient,
      request: setup.request,
      value: setup.value,
      index: setup.index,
      data: bytes,
    };
    let ok = false;
    if (setup.requestType === 'vendor' && setup.recipient === 'device' && setup.request === 0x01)
      ok = bytes.length === 0 && this.writeRegister(setup.value, setup.index);
    else if (setup.requestType === 'class' && setup.recipient === 'interface') {
      if (setup.request === 0x20) ok = this.setLineCoding(bytes);
      else if (setup.request === 0x22) {
        this.dtr = (setup.value & 1) !== 0;
        this.rts = (setup.value & 2) !== 0;
        ok = true;
      }
    }
    this.logControl({ ...base, status: ok ? 'ok' : 'stall' });
    return Promise.resolve({ bytesWritten: ok ? bytes.length : 0, status: ok ? 'ok' : 'stall' });
  }

  /** Control transfers need the device open (WebUSB) and, as WinUSB requires, the interface claimed. */
  private checkControl(): DOMException | null {
    if (!this.attached) return domError('The device was disconnected.', 'NotFoundError');
    if (!this.isOpen) return domError('The device must be opened first.', 'InvalidStateError');
    if (!this.claimed) return domError('The interface must be claimed first.', 'InvalidStateError');
    return null;
  }

  /**
   * A vendor read, by wValue. 0x0081 is register 1; 0x8D8D is register 0x0D's value and ONE byte only, even if
   * two are asked for (MEASURED on the real CK3i); 0x8484 and 0x8383 are the standard PL2303 init reads (fixed
   * values: the sim's choice). Anything else: null (stall).
   */
  private readRegister(value: number): Uint8Array | null {
    switch (value) {
      case 0x0081:
        return Uint8Array.of(this.register(REG_GPIO));
      case 0x8d8d:
        return Uint8Array.of(this.register(REG_BITS));
      case 0x8484:
        return Uint8Array.of(0x02);
      case 0x8383:
        return Uint8Array.of(0x00);
      default:
        return null;
    }
  }

  private writeRegister(reg: number, value: number): boolean {
    if (!WRITABLE.has(reg)) return false;
    this.registers.set(reg, reg < 0x100 ? value & 0xff : value & 0xffff);
    this.onRegisterWrite(reg);
    return true;
  }

  private getLineCoding(): Uint8Array {
    const out = new Uint8Array(7);
    new DataView(out.buffer).setUint32(0, this.lineCoding.baud, true);
    out[4] = this.lineCoding.stopBits;
    out[5] = this.lineCoding.parity;
    out[6] = this.lineCoding.dataBits;
    return out;
  }

  private setLineCoding(bytes: Uint8Array): boolean {
    if (bytes.length !== 7) return false;
    this.lineCoding = {
      baud: new DataView(bytes.buffer, bytes.byteOffset, 7).getUint32(0, true),
      stopBits: bytes[4] ?? 0,
      parity: bytes[5] ?? 0,
      dataBits: bytes[6] ?? 8,
    };
    return true;
  }
}

// ---- the CK3i ----

/**
 * The CK3i's power model, MEASURED on the real CK3i with a drive behind an X360USB PRO (2026-12-12, the
 * hardware tests): register 0x0D bit 1 set = the drive is off, whatever bit 0 says (2 and 3 are off, 0 and 1
 * on). So the resting state, 0x03 (what JungleFlasher's DisableCk3i leaves), has the drive off, and EnableCk3i
 * (PowerOnViaCk3i, ClearCk3iGpio0: 0x00) switches it on. Bit 0 (gpio0) showed no effect on the drive.
 */
export function ck3iDrivePowered(bits: number): boolean {
  return (bits & 0x02) === 0;
}

/**
 * The CK3i's tray model. While GP1's output is enabled (register 1 bit 0x20), value bit 0x80 set opens the tray
 * and clear closes it: as measured (2026-12-12) through the drive's sense data, which after a close shows the
 * disc check ("becoming ready") that follows a tray closing. With the output disabled it does nothing (null):
 * the sim's choice, not measured.
 */
export function ck3iTrayCommand(gpio: number): 'open' | 'close' | null {
  if ((gpio & GPIO_GP1_ENABLE) === 0) return null;
  return (gpio & GPIO_GP1_VALUE) !== 0 ? 'open' : 'close';
}

export interface SimKitOptions {
  /** The drive the kit switches. */
  drive: SimDrive;
}

/**
 * The simulated CK3i: 11D4:8339, strings MEASURED on the real one (manufacturer with its trailing space, no
 * serial number). Writes of register 0x0D and register 1 change the drive's power and tray when they are made.
 */
export class SimCk3i extends SimPl2303 {
  readonly productId = CK3I_PRODUCT_ID;
  readonly manufacturerName = 'Prolific Technology Inc. ';
  readonly productName = 'XECUTER CK3i';
  readonly drive: SimDrive;

  constructor(options: SimKitOptions) {
    super();
    this.drive = options.drive;
    // The kit's register state holds from the moment it is wired to the drive: at rest, the drive is off.
    this.onRegisterWrite(REG_BITS);
    // The drive's serial line is wired to this PL2303 (the key exploit's frame, DVDKey32): sim's choice.
    this.drive.onSerial((bytes) => this.fromDriveSerial(bytes));
  }

  /**
   * What the drive sends on its serial line lands on bulk IN, only while the port is open and the line is set as
   * ReadDriveKeyViaComPort sets it: 115200 baud, 8 data bits, no parity, one stop bit. At any other setting the
   * receiver would see garbage, which the sim doesn't produce: nothing arrives (sim's choice).
   */
  private fromDriveSerial(bytes: Uint8Array): void {
    const line = this.lineCoding;
    if (!this.portOpen) return;
    if (line.baud !== 115200 || line.dataBits !== 8 || line.parity !== 0 || line.stopBits !== 0) return;
    this.sendBulkIn(bytes);
  }

  protected override onRegisterWrite(reg: number): void {
    if (reg === REG_BITS) this.drive.setPowered(ck3iDrivePowered(this.register(REG_BITS)));
    else if (reg === REG_GPIO) {
      const tray = ck3iTrayCommand(this.register(REG_GPIO));
      if (tray === 'open') this.drive.openTray();
      else if (tray === 'close') this.drive.closeTray();
    }
  }
}

// ---- the CK3 Pro ----

/**
 * The CK3 Pro's second PL2303 (11D4:832F). JungleFlasher only checks that it is there. The strings are NOT
 * known (no CK3 Pro has been seen): invented.
 */
export class SimCk3Pro extends SimPl2303 {
  readonly productId = CK3PRO_PRODUCT_ID;
  readonly manufacturerName = 'Prolific Technology Inc. ';
  readonly productName = 'XECUTER CK3 PRO';
}

/** The firmware version FE 05 reports: invented (at most 10 bytes). */
export const CK3PRO_VERSION = 'CK3CP 1.00';

export type Ck3ProMode = 'software' | 'manual';

/**
 * The CK3 Pro's LCD controller (11D4:832E): JungleFlasher opens it at 9600 8N1 and sends everything as serial
 * data on bulk OUT 2, with replies on bulk IN 3. The strings are invented (see SimCk3Pro). The protocol is
 * Form1.h's (WriteCk3cpLcdText ... SendCk3cpDriveCommand). The input is a byte stream: a command may arrive
 * split across transferOut calls, and bytes outside a command (not after FE) are ignored.
 *
 * Buttons (sim's choice): `pressButton(bits)` reports the buttons held (bit 1, 2, 4 or 8; JungleFlasher maps
 * 1 to its button 3, 2 to 4, 4 to 1, 8 to 2) as a 1-byte report to a pending read, or the next one. Until
 * FE 0A acknowledges, every read with nothing else to deliver reports the same buttons again, so one is not
 * lost; a further press before the acknowledge adds its bit. Replies to FE 03/04/05 go first.
 */
export class SimCk3ProLcd extends SimPl2303 {
  readonly productId = CK3PRO_LCD_PRODUCT_ID;
  readonly manufacturerName = 'Prolific Technology Inc. ';
  readonly productName = 'XECUTER CK3 PRO LCD';
  readonly drive: SimDrive;

  /** The 16 characters last shown on each line (WriteCk3cpLcdText). */
  line1 = '';
  line2 = '';
  contrast = 0;
  backlight = 0;
  /** FE 0B software mode, FE 0C manual mode. Drive commands act in either (sim's choice). Default manual. */
  mode: Ck3ProMode = 'manual';
  /** The buttons waiting for FE 0A (0 = none). */
  buttons = 0;
  /** The command bytes received, each as a complete command (FE ...), for tests. */
  readonly commands: Uint8Array[] = [];

  private buffer: number[] = [];

  constructor(options: SimKitOptions) {
    super();
    this.drive = options.drive;
  }

  /** The user presses button(s) `bits` (1, 2, 4 or 8). */
  pressButton(bits: number): void {
    this.buttons |= bits & 0x0f;
    if (this.buttons === 0) return;
    // To a pending read now; otherwise idleBulkIn gives it to the next one.
    if (this.pending.waiters > 0) this.sendBulkIn(Uint8Array.of(this.buttons));
  }

  protected override idleBulkIn(): Uint8Array | null {
    return this.buttons !== 0 ? Uint8Array.of(this.buttons) : null;
  }

  override handleAttach(): void {
    this.buffer = [];
    this.buttons = 0;
    super.handleAttach();
  }

  /** The bytes a command with this opcode still needs after FE and the opcode, or -1 for an unknown opcode. */
  private static argLength(opcode: number): number {
    switch (opcode) {
      case 0x00:
        return 34; // 16 + FF C0 + 16
      case 0x01:
      case 0x02:
      case 0x06:
      case 0x07:
        return 1;
      case 0x03:
      case 0x04:
      case 0x05:
      case 0x0a:
      case 0x0b:
      case 0x0c:
        return 0;
      default:
        return -1;
    }
  }

  protected override onBulkOut(data: Uint8Array): void {
    for (const byte of data) {
      if (this.buffer.length === 0) {
        if (byte === 0xfe) this.buffer.push(byte);
        continue;
      }
      this.buffer.push(byte);
      if (this.buffer.length < 2) continue;
      const need = SimCk3ProLcd.argLength(this.buffer[1] ?? 0);
      if (need < 0) {
        // Unknown opcode: drop it; a byte that is itself FE starts a new command.
        this.buffer = byte === 0xfe ? [0xfe] : [];
      } else if (this.buffer.length === 2 + need) {
        const command = Uint8Array.from(this.buffer);
        this.buffer = [];
        this.execute(command);
      }
    }
  }

  private execute(command: Uint8Array): void {
    this.commands.push(command);
    const opcode = command[1] ?? 0;
    const arg = command[2] ?? 0;
    switch (opcode) {
      case 0x00:
        this.line1 = String.fromCharCode(...command.subarray(2, 18));
        this.line2 = String.fromCharCode(...command.subarray(20, 36));
        break;
      case 0x01:
        this.contrast = arg;
        break;
      case 0x02:
        this.backlight = arg;
        break;
      case 0x03:
        this.sendBulkIn(Uint8Array.of(this.contrast));
        break;
      case 0x04:
        this.sendBulkIn(Uint8Array.of(this.backlight));
        break;
      case 0x05:
        this.sendBulkIn(Uint8Array.from(CK3PRO_VERSION.slice(0, 10), (c) => c.charCodeAt(0)));
        break;
      case 0x06: // 03 power off, 04 close tray
        if (arg === 0x03) this.drive.setPowered(false);
        else if (arg === 0x04) this.drive.closeTray();
        break;
      case 0x07: // 03 power on, 04 open tray
        if (arg === 0x03) this.drive.setPowered(true);
        else if (arg === 0x04) this.drive.openTray();
        break;
      case 0x0a:
        this.buttons = 0;
        break;
      case 0x0b:
        this.mode = 'software';
        break;
      case 0x0c:
        this.mode = 'manual';
        break;
      default:
        break;
    }
  }
}
