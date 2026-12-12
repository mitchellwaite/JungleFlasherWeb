// The simulated drive's key exploit (DVDKey32 and LO83info): the window, the A8 packets, the serial frame the
// drive sends and the 112 bytes it returns, over the adapter's packets and the CK3i's PL2303. All of it is
// the simulator's own (phat.ts, "the key exploit"); the key is the synthetic one every simulated phat has.

import { describe, expect, it } from 'vitest';
import { AesDecryptCbcBlock } from '../../src/crypto/aes';
import {
  ERR,
  exploitKeyData,
  exploitKeyFrame,
  getProfile,
  PL2303_BULK_IN,
  REG_COMMAND,
  REG_LBA_HIGH,
  REG_LBA_MID,
  REG_STATUS,
  SIM_EXPLOIT_A8_PACKETS,
  SIM_LO83_IV,
  SIM_LO83_KEYS,
  SIM_PHAT_KEY,
  SimCk3i,
  SimDrive,
  SimX360Device,
  type SimPl2303,
} from '../../src/usb/sim';

const A8 = Uint8Array.of(0xa8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
const FD_BENQ = Uint8Array.of(0xfd, 0x0e, 0x42, 0x45, 0x4e, 0x51, 0, 0, 0, 0, 0, 0);

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** A drive that has been powered on with its tray open (the window), and what it sent on its serial line. */
function windowDrive(profile = 'liteon-phat-83850c'): { drive: SimDrive; serial: Uint8Array[] } {
  const drive = new SimDrive(getProfile(profile));
  const serial: Uint8Array[] = [];
  drive.onSerial((bytes) => serial.push(bytes));
  drive.openTray();
  drive.powerCycle();
  return { drive, serial };
}

function sendA8(drive: SimDrive, count: number): void {
  for (let i = 0; i < count; i++) drive.packetFromAdapter(A8);
}

/** ATAPI FD 0E 'BENQ' as the host's AtapiDataIn sends it: the bytes it returns, or null on a check condition. */
function benqData(drive: SimDrive): Uint8Array | null {
  drive.writeReg(REG_COMMAND, 0xa0);
  drive.writeData(FD_BENQ);
  if ((drive.readReg(REG_STATUS) & ERR) !== 0) return null;
  const length = drive.readReg(REG_LBA_MID) | (drive.readReg(REG_LBA_HIGH) << 8);
  return drive.readData(length);
}

describe('the key exploit', () => {
  it('has the profiles the host code looks for', () => {
    for (const [name, version] of [
      ['liteon-phat-74850c', '74850C'],
      ['liteon-phat-83850c', '83850C'],
    ] as const) {
      const profile = getProfile(name);
      expect(String.fromCharCode(...profile.inquiry!.slice(32, 38))).toBe(version);
      expect(profile.phat?.exploitable).toBe(true);
    }
    expect(getProfile('liteon-phat').phat?.exploitable).toBeUndefined();
  });

  it('opens its window when powered on with the tray open, and not otherwise', () => {
    const { drive } = windowDrive();
    expect(drive.phat!.exploit.window).toBe(true);
    drive.closeTray();
    drive.powerCycle();
    expect(drive.phat!.exploit.window).toBe(false);
    sendA8(drive, SIM_EXPLOIT_A8_PACKETS);
    expect(drive.phat!.exploit).toMatchObject({ armed: false, a8: 0 });
  });

  it('is armed by enough A8 packets inside the window, and not by one fewer', () => {
    const { drive } = windowDrive();
    sendA8(drive, SIM_EXPLOIT_A8_PACKETS - 1);
    expect(drive.phat!.exploit.armed).toBe(false);
    sendA8(drive, 1);
    expect(drive.phat!.exploit.armed).toBe(true);
    // A new power cycle (even with the tray open) starts again.
    drive.powerCycle();
    expect(drive.phat!.exploit).toMatchObject({ window: true, armed: false, a8: 0 });
  });

  it('answers FD 0E BENQ with the key frame on the serial line once armed, once only', () => {
    const { drive, serial } = windowDrive();
    sendA8(drive, SIM_EXPLOIT_A8_PACKETS - 1);
    drive.packetFromAdapter(FD_BENQ);
    expect(serial).toHaveLength(0);
    sendA8(drive, 1);
    drive.packetFromAdapter(FD_BENQ);
    drive.packetFromAdapter(FD_BENQ);
    expect(serial).toHaveLength(1);
    expect(same(serial[0]!, exploitKeyFrame(SIM_PHAT_KEY))).toBe(true);
    const frame = serial[0]!;
    const marked = [0, 4, 8, 12, 16, 20].every((i) => frame[i] === 0x83);
    expect(marked && frame[22] === 0x20 && frame[23] === 0x20).toBe(true);
  });

  it('gives the 112 bytes only after the tray is closed and opened again', () => {
    const { drive } = windowDrive();
    sendA8(drive, SIM_EXPLOIT_A8_PACKETS);
    expect(benqData(drive)).toBeNull();
    drive.closeTray();
    expect(benqData(drive)).toBeNull();
    drive.openTray();
    const data = benqData(drive)!;
    expect(data).toHaveLength(112);
    const inquiry57 = getProfile('liteon-phat-83850c').inquiry![57]!;
    expect(same(data, exploitKeyData(SIM_PHAT_KEY, inquiry57))).toBe(true);
    // As DecryptLo83InfoDriveKey undoes it: the key picked by inquiry[57] / 2 % 5, then the IV.
    const which = Math.trunc(inquiry57 / 2) % 5;
    expect(same(data.slice(which * 16, which * 16 + 16), SIM_LO83_KEYS[which]!)).toBe(true);
    expect(same(data.slice(80, 96), SIM_LO83_IV)).toBe(true);
    const out = new Uint8Array(16);
    AesDecryptCbcBlock(SIM_LO83_KEYS[which]!, SIM_LO83_IV, data.slice(96, 112), out);
    // AesDecryptCbcBlock is decrypt then XOR with the IV, the original's order.
    expect(same(out, SIM_PHAT_KEY)).toBe(true);
    expect(data.slice(0, 8).some((b) => b !== 0)).toBe(true);
  });

  it('fails FD 0E BENQ outside the window, and does nothing on a drive that is not exploitable', () => {
    const outside = new SimDrive(getProfile('liteon-phat-83850c'));
    sendA8(outside, 2 * SIM_EXPLOIT_A8_PACKETS);
    outside.closeTray();
    outside.openTray();
    expect(benqData(outside)).toBeNull();

    const { drive, serial } = windowDrive('liteon-phat');
    sendA8(drive, 2 * SIM_EXPLOIT_A8_PACKETS);
    drive.closeTray();
    drive.openTray();
    drive.packetFromAdapter(FD_BENQ);
    expect(benqData(drive)).toBeNull();
    expect(serial).toHaveLength(0);
    expect(drive.phat!.exploit.armed).toBe(false);
  });

  it('is reached by the adapter commands A8 and FD, which are still echoed', async () => {
    const drive = new SimDrive(getProfile('liteon-phat-83850c'));
    const adapter = new SimX360Device({ drive });
    await adapter.open();
    await adapter.selectConfiguration(1);
    await adapter.claimInterface(0);
    drive.openTray();
    drive.powerCycle();
    const serial: Uint8Array[] = [];
    drive.onSerial((bytes) => serial.push(bytes));
    for (let i = 0; i < SIM_EXPLOIT_A8_PACKETS; i++) {
      await adapter.transferOut(1, Uint8Array.of(0xa8));
      const reply = await adapter.transferIn(1, 64);
      expect(reply.data!.getUint8(0)).toBe(0xa8);
    }
    expect(drive.phat!.exploit.armed).toBe(true);
    await adapter.transferOut(1, Uint8Array.of(0xfd));
    expect((await adapter.transferIn(1, 64)).data!.getUint8(0)).toBe(0xfd);
    expect(serial).toHaveLength(1);
    expect(adapter.unrecognized).toHaveLength(0);
  });
});

describe("the CK3i's serial line", () => {
  async function open(dev: SimPl2303): Promise<void> {
    await dev.open();
    await dev.selectConfiguration(1);
    await dev.claimInterface(0);
  }

  function setLine(dev: SimPl2303, baud: number, dataBits = 8, parity = 0, stopBits = 0): Promise<unknown> {
    const data = new Uint8Array(7);
    new DataView(data.buffer).setUint32(0, baud, true);
    data[4] = stopBits;
    data[5] = parity;
    data[6] = dataBits;
    return dev.controlTransferOut(
      { requestType: 'class', recipient: 'interface', request: 0x20, value: 0, index: 0 },
      data,
    );
  }

  /** An armed drive wired to a CK3i. */
  function armed(): { ck3i: SimCk3i; drive: SimDrive } {
    const { drive } = windowDrive();
    const ck3i = new SimCk3i({ drive });
    // The kit's resting register state switched the drive off; the user's power cycle with the tray open.
    drive.setPowered(true);
    drive.powerCycle();
    sendA8(drive, SIM_EXPLOIT_A8_PACKETS);
    return { ck3i, drive };
  }

  it('delivers the frame on bulk IN once the line is 115200 8N1', async () => {
    const { ck3i, drive } = armed();
    await open(ck3i);
    await setLine(ck3i, 115200);
    drive.packetFromAdapter(FD_BENQ);
    const reply = await ck3i.transferIn(PL2303_BULK_IN, 64);
    const bytes = new Uint8Array(reply.data!.buffer, reply.data!.byteOffset, reply.data!.byteLength);
    expect(same(bytes, exploitKeyFrame(SIM_PHAT_KEY))).toBe(true);
  });

  it('delivers nothing at another baud rate, with another frame format, or with the port closed', async () => {
    for (const setup of [
      (ck3i: SimCk3i) => setLine(ck3i, 9600),
      (ck3i: SimCk3i) => setLine(ck3i, 115200, 7),
      (ck3i: SimCk3i) => setLine(ck3i, 115200, 8, 2),
      (ck3i: SimCk3i) => setLine(ck3i, 115200, 8, 0, 2),
    ]) {
      const { ck3i, drive } = armed();
      await open(ck3i);
      await setup(ck3i);
      drive.packetFromAdapter(FD_BENQ);
      expect(ck3i.pending.queued).toBe(0);
    }
    const { ck3i, drive } = armed();
    drive.packetFromAdapter(FD_BENQ);
    expect(ck3i.pending.queued).toBe(0);
  });
});
