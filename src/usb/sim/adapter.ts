// A simulated Xecuter X360USB PRO or Bad Ass at the WebUSB level (UsbDeviceLike), with an ATA channel and a
// drive behind it (drive.ts). The libusb shim, the ATA layer and Form1 run on it unchanged.
//
// The protocol is ata.cpp's (docs/PLAN.md, "The X360USB PRO's protocol"). The Lite-On phat's vendor packets
// (50, 51, 52, 'S', 'T', 'c', 'd', 93: handlePhat below), which a BenQ is sent too with its status 0x73 as the ready
// status, are answered from the drive's vendor mode, and so are the Lite-On slims' (70 to 74, 83 and 94 for the
// DG-16D4S, 80 to 82 and 85 to 87 for the DG-16D5S: the same shapes); no vendor packet is left unanswered. A8 and FD are echoed; on a drive the key exploit of DVDKey32 and LO83info works on
// they are also put to it as ATAPI packets (drive.packetFromAdapter; sim's choice: the other drives never see them, so
// their state is as before). The version (default 1.0) is the simulator's, not a real firmware version.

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

/**
 * What the adapter's A8 and FD commands put to the drive: the ATAPI packets the host's register-level code sends
 * (ReadDriveKeyViaComPort's `packet` and `benq`). Sim's choice, from the host code's port > 0 branch.
 */
/**
 * How long the adapter waits for a busy or unpowered drive before it gives up on an A8 or FD and echoes it anyway,
 * the drive never having had it: 617.5 ms, measured 2026-12-12 (tests/hardware/drive-off.hw.test.ts, docs/PLAN.md
 * bug 24). A real timer, not the app's sleep, so that tests see the time it takes.
 */
export const ADAPTER_GIVE_UP_MS = 617;
const PACKET_A8 = Uint8Array.of(0xa8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
const PACKET_FD_BENQ = Uint8Array.of(0xfd, 0x0e, 0x42, 0x45, 0x4e, 0x51, 0, 0, 0, 0, 0, 0);

/** The vendor page writes are longer than 64 bytes (a WebUSB transfer may be: the host splits it). */
const LONG_OUT_COMMANDS = new Set([0x54, 0x64, 0x74, 0x87]);

/**
 * The slims' vendor packets (Usb*Slim*, Usb*Slim2*) and the phat's packet each has the shape of: the DG-16D4S's
 * 70 (read bytes), 71 (write bytes), 72 (SPI exec), 's' (page read), 83 (page read, alt), 't' (page write) and 94
 * (key block); the DG-16D5S's 80, 81, 82, 85, 86 and 87.
 */
const SLIM_PACKETS = new Map<number, { family: 'slim' | 'slim2'; base: number }>([
  [0x70, { family: 'slim', base: 0x50 }],
  [0x71, { family: 'slim', base: 0x51 }],
  [0x72, { family: 'slim', base: 0x52 }],
  [0x73, { family: 'slim', base: 0x53 }],
  [0x83, { family: 'slim', base: 0x63 }],
  [0x74, { family: 'slim', base: 0x54 }],
  [0x94, { family: 'slim', base: 0x93 }],
  [0x80, { family: 'slim2', base: 0x50 }],
  [0x81, { family: 'slim2', base: 0x51 }],
  [0x82, { family: 'slim2', base: 0x52 }],
  [0x85, { family: 'slim2', base: 0x53 }],
  [0x86, { family: 'slim2', base: 0x63 }],
  [0x87, { family: 'slim2', base: 0x54 }],
]);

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
  /**
   * How long the adapter waits for the SPI chip to finish a page program before it gives up and answers 'T' or 'd'
   * with a failure, in ms. Default 500. (The real adapter's wait is not known: the sim's choice; it is below the
   * host's 1 s timeout for 'T'.)
   */
  spiWaitMs?: number;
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
  spiWaitMs: number;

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
  /** Time the packet being handled took inside the adapter (a wait for the chip), added to its reply's latency. */
  private extraDelayMs = 0;

  constructor(options: SimX360Options) {
    this.productId = options.productId ?? X360USB_PRO_PRODUCT_ID;
    this.drive = options.drive;
    this.version = options.version ?? { major: 1, minor: 0 };
    this.latencyMs = options.latencyMs ?? 0;
    this.spiWaitMs = options.spiWaitMs ?? 500;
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
    this.process(packet);
  }

  private process(packet: Uint8Array): void {
    const command = packet[0] ?? 0;
    if ((command === 0xa8 || command === 0xfd) && !this.drive.readyForCommand) {
      // A busy or unpowered drive: the adapter waits ADAPTER_GIVE_UP_MS, gives up and echoes the command.
      this.lastCommand = command;
      const reply = Uint8Array.of(command);
      this.record('in', reply);
      const epoch = this.epoch;
      setTimeout(() => {
        if (epoch === this.epoch) this.deliver({ data: reply, status: 'ok' });
      }, ADAPTER_GIVE_UP_MS);
      return;
    }
    this.extraDelayMs = 0;
    const reply = this.handle(command, packet);
    if (reply === null) {
      this.unrecognized.push(packet);
      this.record('unrecognized', packet);
      return;
    }
    this.queueReply(reply, this.extraDelayMs);
  }

  /** The reply to a packet, or null if there is none to give (an unknown command). */
  private handle(command: number, packet: Uint8Array): Uint8Array | null {
    if (command === 0x00) return Uint8Array.of(0x00, 0x00, this.version.major, this.version.minor);
    if (ECHO_COMMANDS.has(command)) {
      this.lastCommand = command;
      if (command === 0x01) this.released = true;
      else if (command === 0x02) this.released = false;
      else if (command === 0xa8 && this.drive.phat?.exploitable) this.drive.packetFromAdapter(PACKET_A8);
      else if (command === 0xfd && this.drive.phat?.exploitable) this.drive.packetFromAdapter(PACKET_FD_BENQ);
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
    return this.handlePhat(command, packet);
  }

  /**
   * The Lite-On phat's packets: the adapter does the register work itself (the vendor command, the wait for the
   * drive's status to equal `ready`) and answers with the status it saw at [2], so the host's check
   * `reply[2] == ready` fails exactly when the drive isn't in the vendor mode the host expects. Where the real
   * adapter firmware is unknown the sim guesses (marked "sim's guess"):
   * - 50 read vendor bytes: [50, ready, 0, length, addr lo, hi] -> [50, 0, status, length, addr lo, hi, data...].
   * - 51 write vendor bytes: [51, ready, 0, length, addr lo, hi, data...] -> 6 bytes as the above, no data.
   * - 52 SPI exec: [52, ready, 0, features, count, mid, high] -> 7 bytes [52, 0, status, features, count, mid, high].
   * - 'S' (53) and 'c' (63), 93: the 256 bytes the SPI chip clocked in after the four out bytes (the buffer from
   *   offset 4), for 93 the key block (key mode): five 64-byte packets, each a 6-byte header [command, index,
   *   status, 0, 0, 0] and 58 data bytes ('c': 56) except the last (24; 'c' 32): 286 bytes ('c': 294). Sim's guess:
   *   the headers' other bytes.
   * - 'T' (54): [54, ready, block (260: 02, bank, page, 00, 256 data)] -> [54, status]: the adapter sends WREN,
   *   the page program with the block as its out bytes, and waits for the chip (up to `spiWaitMs`); on a failure
   *   (the chip didn't finish, or the drive isn't in SPI mode) it answers [54, 0xFF], and 'd' (64) the same with
   *   the block at 4 and the reply [64, 'X', 0, 0, 0, 0] (a failure [64, 0, ...]).
   * The slims' packets (SLIM_PACKETS) are the same shapes under their own command bytes, answered only by a drive
   * of that family (SimPhat.speaks); the slim's 94 is 93's key block (SimPhat.keyBlock).
   */
  private handlePhat(wire: number, packet: Uint8Array): Uint8Array | null {
    const drive = this.drive;
    const slimPacket = SLIM_PACKETS.get(wire);
    const family = slimPacket?.family ?? 'phat';
    // `command` is the phat packet that has this one's shape; the replies carry the packet's own byte (`wire`).
    const command = slimPacket?.base ?? wire;
    const phat = drive.phat?.speaks(family) ? drive.phat : null;
    const ready = packet[1] ?? 0;
    const status = drive.peekStatus();
    const header = (length: number): Uint8Array => {
      const reply = new Uint8Array(length);
      reply[0] = wire;
      reply[2] = status;
      return reply;
    };
    switch (command) {
      case 0x50: {
        const length = packet[3] ?? 0;
        const addr = (packet[4] ?? 0) | ((packet[5] ?? 0) << 8);
        const reply = header(length + 6);
        reply[3] = length;
        reply[4] = packet[4] ?? 0;
        reply[5] = packet[5] ?? 0;
        if (phat && status === ready)
          for (let i = 0; i < length; i++) reply[6 + i] = phat.vendorRead(addr + i);
        return reply;
      }
      case 0x51: {
        const length = packet[3] ?? 0;
        const addr = (packet[4] ?? 0) | ((packet[5] ?? 0) << 8);
        const reply = header(6);
        reply[3] = length;
        reply[4] = packet[4] ?? 0;
        reply[5] = packet[5] ?? 0;
        if (phat && status === ready)
          for (let i = 0; i < length; i++) phat.vendorWrite(addr + i, packet[6 + i] ?? 0);
        return reply;
      }
      case 0x52: {
        const reply = header(7);
        reply.set(packet.subarray(3, 7), 3);
        if (phat && status === ready)
          phat.spiExec(packet[3] ?? 0, packet[4] ?? 0, packet[5] ?? 0, packet[6] ?? 0);
        return reply;
      }
      case 0x53:
      case 0x63:
      case 0x93: {
        const chunk = command === 0x63 ? 56 : 58;
        const last = 256 - 4 * chunk; // 24, or 32 for 'c'
        const reply = new Uint8Array(4 * 64 + 6 + last);
        const data = new Uint8Array(256);
        if (phat && status === ready) {
          if (command === 0x93) data.set(phat.keyBlock());
          else for (let i = 0; i < 256; i++) data[i] = phat.vendorRead(0x8804 + i);
        }
        for (let k = 0; k < 5; k++) {
          const base = k * 64;
          reply[base] = wire;
          reply[base + 1] = k;
          reply[base + 2] = status;
          const size = k < 4 ? chunk : last;
          reply.set(data.subarray(k * chunk, k * chunk + size), base + 6);
        }
        return reply;
      }
      case 0x55: {
        // A Samsung's parallel read: [55, 0, length, offset, page, bank] -> [55, status, 0, length, offset, page,
        // data...] (the data at 6; sim's guess: bytes 2 to 5).
        const length = packet[2] ?? 0;
        const reply = new Uint8Array(length + 6);
        reply[0] = 0x55;
        reply[1] = status;
        reply.set(packet.subarray(2, 5), 3);
        if (phat) reply.set(phat.parallelRead(packet[5] ?? 0, packet[4] ?? 0, packet[3] ?? 0, length), 6);
        return reply;
      }
      case 0x56: {
        // A Samsung's parallel write: [56, 0, length, offset, page, bank, data...] -> [56, status, 0, 0, 0, 0]; the
        // adapter programs the bytes (SimPhat.parallelProgram). Out of vendor mode the status says so and nothing
        // is written.
        const length = packet[2] ?? 0;
        if (phat)
          phat.parallelProgram(packet[5] ?? 0, packet[4] ?? 0, packet[3] ?? 0, packet.slice(6, 6 + length));
        return Uint8Array.of(0x56, status, 0, 0, 0, 0);
      }
      case 0x54:
      case 0x64: {
        const long = command === 0x64;
        const block = packet.slice(long ? 4 : 2, long ? 264 : 262);
        let success = false;
        if (phat && status === ready && status === phat.spiStatus) {
          const result = phat.programPage(block, this.spiWaitMs);
          success = result.ok;
          this.extraDelayMs = result.waitedMs;
        }
        if (long) return Uint8Array.of(0x64, success ? 0x58 : 0, 0, 0, 0, 0);
        return Uint8Array.of(wire, success ? status : 0xff);
      }
      default:
        return null;
    }
  }

  private takeFault(): FaultKind | undefined {
    const fault = this.faults[0];
    if (!fault) return undefined;
    if (--fault.count <= 0) this.faults.shift();
    return fault.kind;
  }

  private queueReply(data: Uint8Array, extraDelayMs = 0): void {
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
    const delayMs = this.latencyMs + extraDelayMs;
    if (delayMs <= 0) {
      this.deliver(reply);
      return;
    }
    const epoch = this.epoch;
    void sleep(delayMs).then(() => {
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
