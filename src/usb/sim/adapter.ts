// A simulated Xecuter X360USB PRO or Bad Ass at the WebUSB level (UsbDeviceLike), with an ATA channel and a
// drive behind it (drive.ts). The libusb shim, the ATA layer and Form1 run on it unchanged.
//
// The protocol is ata.cpp's (docs/PLAN.md, "The X360USB PRO's protocol"). The vendor packets 51 to 56, 71 to
// 74, 81 to 87, 93 and 94 come in later phases; until then they are recorded as unrecognised and get no
// reply. The version (default 1.0) is the simulator's, not a real firmware version.

import {
  type UsbDeviceLike,
  X360USB_BAD_ASS_PRODUCT_ID,
  X360USB_PRO_PRODUCT_ID,
  X360USB_VENDOR_ID,
} from '../device';
import { sleep } from '../../time';
import { SimDrive } from './drive';

/** The most one bulk OUT packet carries. */
export const MAX_PACKET = 64;

/** Commands with a one-byte echo as their reply (SendX360UsbCommand). */
const ECHO_COMMANDS = new Set([0x01, 0x02, 0x05, 0x06, 0x07, 0x08, 0x09, 0xa8, 0xfd, 0xfe]);

/** The vendor page writes are longer than 64 bytes (a WebUSB transfer may be: the host splits it). Later phases. */
const LONG_OUT_COMMANDS = new Set([0x54, 0x74, 0x87]);

export type FaultKind = 'no-reply' | 'short-reply' | 'stall';

export interface Fault {
  kind: FaultKind;
  /** How many of the next replies it applies to. */
  count: number;
}

export interface PacketLogEntry {
  /** performance.now() when it was seen. */
  time: number;
  /** 'out' a packet received; 'in' a reply queued (after any fault is applied); 'unrecognized' an out packet with no reply. */
  direction: 'out' | 'in' | 'unrecognized';
  data: Uint8Array;
  /** The fault applied to this reply, if any. */
  fault?: FaultKind;
}

export interface SimX360Options {
  /** 0x8333 (PRO, the default) or 0x8337 (Bad Ass). */
  productId?: number;
  /** The drive behind the adapter (a `no-drive` profile for an empty channel). */
  drive: SimDrive;
  /** The version the `00` packet reports. Default 1.0. */
  version?: { major: number; minor: number };
  /** Milliseconds before each reply is queued. Default 0 (queued at once). */
  latencyMs?: number;
}

interface Reply {
  data: Uint8Array;
  status: USBTransferStatus;
}

interface Waiter {
  length: number;
  resolve: (r: USBInTransferResult) => void;
  reject: (e: unknown) => void;
}

function domError(message: string, name: string): DOMException {
  return new DOMException(message, name);
}

function result(reply: Reply, length: number): USBInTransferResult {
  const babble = reply.data.length > length;
  const cut = babble ? reply.data.slice(0, length) : reply.data;
  const status: USBTransferStatus = babble && reply.status === 'ok' ? 'babble' : reply.status;
  return { data: new DataView(cut.buffer, cut.byteOffset, cut.byteLength), status };
}

export class SimX360Device implements UsbDeviceLike {
  readonly vendorId = X360USB_VENDOR_ID;
  readonly productId: number;
  readonly drive: SimDrive;
  version: { major: number; minor: number };
  latencyMs: number;

  /** Every packet received and reply queued, oldest first. */
  readonly log: PacketLogEntry[] = [];
  /** The out packets the simulator has no command for (the vendor packets of later phases). */
  readonly unrecognized: Uint8Array[] = [];
  /** The last command (01, 02, 05 ...) received, or null. */
  lastCommand: number | null = null;
  /**
   * `01` marks the drive released to the PC, `02` taken. Register access works either way: that is the sim's
   * choice (what the real adapter does with registers while released is not known).
   */
  released = false;

  private isOpen = false;
  private configured = false;
  private claimed = false;
  private attached = true;
  /** Bumped by close and detach: replies still waiting out their latency are dropped. */
  private epoch = 0;
  private replies: Reply[] = [];
  private waiters: Waiter[] = [];
  private faults: Fault[] = [];

  constructor(options: SimX360Options) {
    this.productId = options.productId ?? X360USB_PRO_PRODUCT_ID;
    this.drive = options.drive;
    this.version = options.version ?? { major: 1, minor: 0 };
    this.latencyMs = options.latencyMs ?? 0;
  }

  get opened(): boolean {
    return this.isOpen;
  }

  get isBadAss(): boolean {
    return this.productId === X360USB_BAD_ASS_PRODUCT_ID;
  }

  /** The next `count` replies suffer `kind` (see FaultKind). */
  inject(fault: Fault): void {
    this.faults.push({ ...fault });
  }

  clearFaults(): void {
    this.faults = [];
  }

  clearLog(): void {
    this.log.length = 0;
    this.unrecognized.length = 0;
  }

  /** Called by the backend when the device is plugged in again: closed, nothing queued. */
  handleAttach(): void {
    this.attached = true;
    this.isOpen = false;
    this.configured = false;
    this.claimed = false;
    this.flush();
  }

  /** Called by the backend when the device is unplugged: pending transferIns reject with NotFoundError. */
  handleDetach(): void {
    this.attached = false;
    this.isOpen = false;
    this.configured = false;
    this.claimed = false;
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
    this.claimed = false; // the configuration stays selected, as on a real device
    // Pending reads abort. Queued replies are dropped: reopening starts clean (the sim's choice).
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

  private checkReady(endpointNumber: number): DOMException | null {
    if (!this.attached) return domError('The device was disconnected.', 'NotFoundError');
    if (!this.isOpen || !this.configured || !this.claimed)
      return domError(
        'The device must be opened, configured and its interface claimed.',
        'InvalidStateError',
      );
    if (endpointNumber !== 1) return domError('The endpoint number is invalid.', 'NotFoundError');
    return null;
  }

  transferOut(endpointNumber: number, data: BufferSource): Promise<USBOutTransferResult> {
    const error = this.checkReady(endpointNumber);
    if (error) return Promise.reject(error);
    const packet = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
      : new Uint8Array(data.slice(0));
    if (packet.length > MAX_PACKET && !LONG_OUT_COMMANDS.has(packet[0] ?? 0))
      return Promise.reject(domError(`A packet is at most ${MAX_PACKET} bytes.`, 'DataError'));
    this.receive(packet);
    return Promise.resolve({ bytesWritten: packet.length, status: 'ok' });
  }

  transferIn(endpointNumber: number, length: number): Promise<USBInTransferResult> {
    const error = this.checkReady(endpointNumber);
    if (error) return Promise.reject(error);
    const reply = this.replies.shift();
    if (reply) return Promise.resolve(result(reply, length));
    return new Promise((resolve, reject) => this.waiters.push({ length, resolve, reject }));
  }

  /** The adapter has no vendor control requests JungleFlasher uses: every one stalls. */
  controlTransferIn(_setup: USBControlTransferParameters, _length: number): Promise<USBInTransferResult> {
    if (!this.attached) return Promise.reject(domError('The device was disconnected.', 'NotFoundError'));
    if (!this.isOpen)
      return Promise.reject(domError('The device must be opened first.', 'InvalidStateError'));
    return Promise.resolve({ status: 'stall' });
  }

  controlTransferOut(
    _setup: USBControlTransferParameters,
    _data?: BufferSource,
  ): Promise<USBOutTransferResult> {
    if (!this.attached) return Promise.reject(domError('The device was disconnected.', 'NotFoundError'));
    if (!this.isOpen)
      return Promise.reject(domError('The device must be opened first.', 'InvalidStateError'));
    return Promise.resolve({ bytesWritten: 0, status: 'stall' });
  }

  // ---- the protocol ----

  private record(direction: PacketLogEntry['direction'], data: Uint8Array, fault?: FaultKind): void {
    const entry: PacketLogEntry = { time: performance.now(), direction, data: data.slice() };
    if (fault) entry.fault = fault;
    this.log.push(entry);
  }

  private receive(packet: Uint8Array): void {
    this.record('out', packet);
    const command = packet[0] ?? 0;
    const reply = this.handle(command, packet);
    if (reply === null) {
      this.unrecognized.push(packet);
      this.record('unrecognized', packet);
      return;
    }
    this.queueReply(reply);
  }

  /** The reply to a packet, or null if there is none to give (an unknown command). */
  private handle(command: number, packet: Uint8Array): Uint8Array | null {
    if (command === 0x00) return Uint8Array.of(0x00, 0x00, this.version.major, this.version.minor);
    if (ECHO_COMMANDS.has(command)) {
      this.lastCommand = command;
      if (command === 0x01) this.released = true;
      else if (command === 0x02) this.released = false;
      return Uint8Array.of(command);
    }
    if (command >= 0x10 && command <= 0x18) {
      const reg = command - 0x10;
      const lo = packet[1] ?? 0;
      const hi = packet[2] ?? 0;
      if (reg === 0) this.drive.writeData(Uint8Array.of(lo, hi));
      else this.drive.writeReg(reg, lo);
      return Uint8Array.of(command);
    }
    if (command >= 0x20 && command <= 0x28) {
      const reg = command - 0x20;
      if (reg === 0) {
        const word = this.drive.readData(2);
        return Uint8Array.of(command, word[0] ?? 0, word[1] ?? 0);
      }
      return Uint8Array.of(command, this.drive.readReg(reg), 0);
    }
    if (command === 0x40) return this.drive.readData(packet[1] ?? 0);
    if (command === 0x41) {
      const len = packet[1] ?? 0;
      this.drive.writeData(packet.subarray(2, 2 + len));
      return Uint8Array.of(0x41, len);
    }
    return null;
  }

  private takeFault(): FaultKind | undefined {
    const fault = this.faults[0];
    if (!fault) return undefined;
    if (--fault.count <= 0) this.faults.shift();
    return fault.kind;
  }

  private queueReply(data: Uint8Array): void {
    const fault = this.takeFault();
    // A faulted packet still had its effect on the drive; only the reply is lost or damaged.
    if (fault === 'no-reply') {
      this.record('in', new Uint8Array(0), fault);
      return;
    }
    const reply: Reply =
      fault === 'stall'
        ? { data: new Uint8Array(0), status: 'stall' }
        : {
            data: fault === 'short-reply' ? data.slice(0, Math.max(0, data.length - 1)) : data,
            status: 'ok',
          };
    this.record('in', reply.data, fault);
    if (this.latencyMs <= 0) {
      this.deliver(reply);
      return;
    }
    const epoch = this.epoch;
    void sleep(this.latencyMs).then(() => {
      if (epoch === this.epoch) this.deliver(reply);
    });
  }

  private deliver(reply: Reply): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(result(reply, waiter.length));
    else this.replies.push(reply);
  }

  private flush(rejectWith?: unknown): void {
    this.epoch++;
    this.replies = [];
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters)
      waiter.reject(rejectWith ?? domError('The transfer was aborted.', 'AbortError'));
  }

  /** Replies queued and not yet read, and transferIns waiting: for tests. */
  get pending(): { replies: number; waiters: number } {
    return { replies: this.replies.length, waiters: this.waiters.length };
  }
}
