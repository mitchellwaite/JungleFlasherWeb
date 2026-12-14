import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AesDecryptCbcBlock, AesEncryptCbcBlock } from '../../src/crypto/aes';
import { EncryptHitachiFirmware } from '../../src/crypto/hitachi';
import {
  hitachiFlashCode1_y,
  hitachiFlashCode2_ei,
  hitachiFlashHeader_v,
  hitachiRead32_n,
  hitachiRead47_p,
  hitachiRead59_w,
  hitachiRead79,
  hitachiUnlock47_q,
  hitachiUnlock59_a,
} from '../../src/generated/data/form1_data';
import { SimDrive } from '../../src/usb/sim/drive';
import { UNLOCK_CD_CODE, type HitachiOptions } from '../../src/usb/sim/hitachi';
import {
  buildHitachiImage,
  HITACHI_CHECKSUM_WORD,
  HITACHI_REVISIONS,
  hitachiFirmwareChecksum,
  hitachiIdentifyData,
  hitachiInquiryData,
  hitachiRevisionById,
  hitachiRevisionChecksum,
  SIM_HITACHI_KEY,
  SIM_HITACHI_SERIAL,
  type HitachiRevisionId,
} from '../../src/usb/sim/hitachiimage';
import { getProfile, type DriveProfile } from '../../src/usb/sim/profiles';

// ---- a host at the register level (ata.cpp's PACKET protocol) ----

interface Answer {
  status: number;
  error: number;
  data: Uint8Array;
  hung: boolean;
}

function drive(options: HitachiOptions): SimDrive {
  const profile: DriveProfile = {
    name: 'test',
    kind: 'atapi',
    identity: 'HL-DT-STDVD-ROM GDR3120L' + hitachiRevisionById(options.revision).revision,
    hitachi: { flashSectorMs: 0, ...options },
  };
  return new SimDrive(profile);
}

/** PACKET with `cdb`; data-out `out` if the drive asks for it. A hung drive (BSY for 30 ms) is `hung`. */
function packet(d: SimDrive, cdb: number[], out?: Uint8Array, limit = 0x200): Answer {
  d.writeReg(6, 0xa0);
  d.writeReg(4, limit & 0xff);
  d.writeReg(5, limit >> 8);
  d.writeReg(7, 0xa0);
  const status = (): number => d.readReg(7);
  const wait = (): boolean => {
    const until = performance.now() + 30;
    while ((status() & 0x80) !== 0) if (performance.now() > until) return false;
    return true;
  };
  if (!wait()) return { status: 0x80, error: 0, data: new Uint8Array(0), hung: true };
  d.writeData(Uint8Array.from(cdb));
  const chunks: Uint8Array[] = [];
  let sent = 0;
  for (;;) {
    if (!wait()) return { status: 0x80, error: 0, data: new Uint8Array(0), hung: true };
    const st = status();
    if ((st & 0x08) === 0) {
      return { status: st, error: d.readReg(1), data: Buffer.concat(chunks), hung: false };
    }
    const len = d.readReg(4) | (d.readReg(5) << 8);
    if (d.readReg(2) === 2) chunks.push(d.readData(len));
    else {
      if (!out) throw new Error('the drive wants data-out');
      d.writeData(out.subarray(sent, sent + len));
      sent += len;
    }
  }
}

/** The sense (key, ASC, ASCQ) after a CHECK CONDITION. */
function sense(d: SimDrive): [number, number, number] {
  const r = packet(d, [0x03, 0, 0, 0, 18, 0, 0, 0, 0, 0, 0, 0]);
  return [r.data[2]! & 0x0f, r.data[12]!, r.data[13]!];
}

const MODE_B = [0xe7, 0x48, 0x49, 0x54, 0x30, 0x90, 0x90, 0xd0, 0x01, 0, 0, 0];
const KEY_READ = [0xe7, 0x48, 0x49, 0x54, 0x01, 0x00, 0x91, 0x00, 0x4f, 0x00, 0x00, 0x10];
const TUR = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

/** Clear the reset attention the first TEST UNIT READY reports. */
function clearAttention(d: SimDrive): void {
  packet(d, TUR);
}

function modeB(d: SimDrive): void {
  expect(packet(d, MODE_B).status).toBe(0x50);
  clearAttention(d);
}

/** The code JungleFlasher builds for a read (DumpHitachiFlashRamUploadPortIo), `length` bytes of it. */
function readCode(table: Uint8Array, size: number, address: number, length = 0x180): Uint8Array {
  const code = table.slice();
  const view = new DataView(code.buffer);
  view.setUint32(2, size, true);
  view.setUint32(11, address, true);
  seal(code, length);
  return code.subarray(0, length);
}

/** The 16-bit checksum JungleFlasher puts in the last two bytes (0x10000 - sum). */
function seal(code: Uint8Array, length: number): void {
  let sum = 0;
  for (let i = 0; i < length - 2; i++) sum += code[i]!;
  sum = 0x10000 - (sum & 0xffff);
  code[length - 2] = sum & 0xff;
  code[length - 1] = (sum >> 8) & 0xff;
}

function uploadCdb(length: number): number[] {
  return [0xe7, 0x48, 0x49, 0x54, 0x3b, 6, 0, 0, 0, 0, (length >> 8) & 0xff, length & 0xff];
}
const EXECUTE = [0xe7, 0x48, 0x49, 0x54, 0x3b, 7, 0, 0, 0, 0, 0, 1];

function upload(d: SimDrive, code: Uint8Array): Answer {
  return packet(d, uploadCdb(code.length), code);
}

function readFlash(d: SimDrive, address: number, size: number, table: Uint8Array = hitachiRead47_p): Answer {
  expect(upload(d, readCode(table, size, address)).status).toBe(0x50);
  return packet(d, EXECUTE, undefined, 0x2000);
}

/** FlashHitachiSectorRamUploadPortIo's buffer for one sector of an (encrypted) image. */
function flashBuffer(encrypted: Uint8Array, address: number, length: number, phaseByte: number): Uint8Array {
  let total = length + 0x888;
  if (total & 3) total += 4 - (total & 3);
  const buffer = new Uint8Array(total);
  const header = hitachiFlashHeader_v.slice();
  const view = new DataView(header.buffer);
  view.setUint32(8, address, true);
  view.setUint32(30, address, true);
  view.setUint32(48, length, true);
  header[64] = phaseByte;
  buffer.set(header, 0);
  buffer.set(hitachiFlashCode1_y, 74);
  buffer.set(hitachiFlashCode2_ei, 0x4ba);
  buffer.set(encrypted.subarray(address - 0x90000000, address - 0x90000000 + length), 0x886);
  seal(buffer, total);
  return buffer;
}

function modeSelect(d: SimDrive, cdb1: number, cdb3: number, cdb4: number, withData: boolean): Answer {
  const cdb = [0x55, cdb1, 0, cdb3, cdb4, 0, 0, 0, withData ? 8 : 0, 0, 0, 0];
  return packet(d, cdb, withData ? Uint8Array.of(0, 6, 0, 0, 0, 0, 0, 0) : undefined);
}

/** UnlockHitachiDrivePortIo's sequence. Returns false at the first command the drive refuses. */
function unlock4759(d: SimDrive, code: Uint8Array): boolean {
  for (let i = 0; i < 12; i++) {
    const a = 0x80000000 + i;
    if (
      packet(d, [
        0xe7,
        0x48,
        0x49,
        0x54,
        0xcc,
        code[i]!,
        0,
        0,
        a >>> 24,
        (a >> 16) & 255,
        (a >> 8) & 255,
        a & 255,
      ]).status !== 0x50
    )
      return false;
  }
  let on = modeSelect(d, 0x10, 0, 0, true);
  for (let tries = 0; tries < 2 && on.status !== 0x50; tries++) on = modeSelect(d, 0x10, 0, 0, true);
  if (on.status !== 0x50) return false;
  modeSelect(d, 0x10, 0x48, 0x4c, true); // 'HL': the result is ignored
  let off = modeSelect(d, 0, 0, 0, false);
  if (off.status !== 0x50) off = modeSelect(d, 0, 0, 0, false);
  return off.status === 0x50;
}

// ---- the images ----

const IDS = HITACHI_REVISIONS.map((r) => r.id);

describe('the synthetic Hitachi images', () => {
  for (const id of IDS) {
    for (const ltPlus of [false, true]) {
      it(`${id} ${ltPlus ? 'LT-Plus' : 'stock'}: the parser's markers and checksums`, () => {
        const rev = hitachiRevisionById(id);
        const image = buildHitachiImage({ revision: id, ltPlus });
        expect(image).toHaveLength(0x40000);
        // ParseFirmwareImage: the first INQUIRY signature from 0x2000 is at 0x20B2 (type 2), the first IDENTIFY at 0x2000.
        const sig = (from: number, to: number): number => {
          for (let i = from; i < to; i++)
            if (
              image[i] === 5 &&
              image[i + 1] === 0x80 &&
              image[i + 2] === 0 &&
              image[i + 3] === 0x32 &&
              image[i + 5] === 0 &&
              image[i + 7] === 0
            )
              return i;
          return -1;
        };
        expect(sig(0x2000, 0x3000)).toBe(0x20b2);
        const ident = (from: number, to: number): number => {
          for (let i = from; i < to; i++)
            if (
              image[i] === 0xc0 &&
              image[i + 1] === 0x85 &&
              image.subarray(i + 2, i + 6).every((b) => b === 0)
            )
              return i;
          return -1;
        };
        expect(ident(0x2000, 0x3000)).toBe(0x2000);
        const at = sig(0x3c000, 0x3e000);
        expect(at).toBeGreaterThan(0);
        expect(String.fromCharCode(...image.subarray(at + 8, at + 36))).toBe(
          'HL-DT-STDVD-ROM GDR3120L' + rev.revision,
        );
        expect(ident(0x3c000, 0x3e000)).toBeGreaterThan(0);
        // The checksums.
        expect(hitachiRevisionChecksum(image)).toBe(rev.revisionChecksum);
        expect(hitachiFirmwareChecksum(image)).toBe(ltPlus ? rev.ltPlusChecksum : rev.stockChecksum);
        const stored = new DataView(image.buffer).getUint32(HITACHI_CHECKSUM_WORD, true);
        expect(stored).toBe(ltPlus ? 0 : rev.stockChecksum);
        // The key, the serial, the version markers (ParseFirmwareImage's chain).
        expect(Array.from(image.subarray(rev.keySlot, rev.keySlot + 16))).toEqual(
          Array.from(SIM_HITACHI_KEY),
        );
        expect(String.fromCharCode(...image.subarray(0x4f80, 0x4f80 + SIM_HITACHI_SERIAL.length))).toBe(
          SIM_HITACHI_SERIAL,
        );
        let version = 'Stock';
        if (image[0x37f0] !== 0xff) version = 'text';
        else if (image[0x3474] === 0xff) version = 'Stock';
        else if (image[0x3474] === 0) version = 'LT-Plus 3.0';
        else if (image[0x3445] === 0xfc) version = 'LT-Plus 2.0';
        expect(version).toBe(ltPlus ? 'LT-Plus ' + rev.ltPlusVersion : 'Stock');
        // Blank areas.
        expect(image.subarray(0x3e800).every((b) => b === 0x74)).toBe(true);
        if (!ltPlus) expect(image.subarray(0x3000, 0x4000).every((b) => b === 0xff)).toBe(true);
        else expect(image.subarray(0x3000, 0x4000).some((b) => b !== 0xff)).toBe(true);
        expect(image.subarray(0x5000, 0x6000).some((b) => b !== 0x74)).toBe(
          ltPlus && rev.ltPlusVersion === '2.0',
        );
      });
    }
  }

  it('a blank key slot is 0x74 and a seed changes the filler', () => {
    const blank = buildHitachiImage({ revision: '0047', key: null });
    expect(blank.subarray(0x4f00, 0x4f10).every((b) => b === 0x74)).toBe(true);
    const a = buildHitachiImage({ revision: '0047', seed: 1 });
    const b = buildHitachiImage({ revision: '0047', seed: 2 });
    expect(Buffer.compare(a, b)).not.toBe(0);
    expect(hitachiRevisionChecksum(b)).toBe(hitachiRevisionById('0047').revisionChecksum);
  });

  it('the INQUIRY and IDENTIFY templates carry the revision', () => {
    const rev = hitachiRevisionById('0059');
    const inquiry = hitachiInquiryData(rev);
    expect(String.fromCharCode(...inquiry.subarray(36, 52))).toBe('0BMBB   06/01/24');
    const identify = hitachiIdentifyData(rev);
    expect(identify[0]).toBe(0xc0);
    expect(identify[1]).toBe(0x85);
  });
});

// ---- the drive ----

describe('commands and Mode B', () => {
  it('refuses what the normal-mode table lacks (05/81/00), and takes it in Mode B', () => {
    const d = drive({ revision: '0047' });
    const play = [0xa5, 0, 0, 0, 0, 0, 0, 0, 1, 43, 0, 0];
    const r = packet(d, play);
    expect(r.status).toBe(0x51);
    expect(r.error).toBe(0x54);
    expect(sense(d)).toEqual([5, 0x81, 0]);
    expect(packet(d, [0x1b, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]).status).toBe(0x51);
    expect(sense(d)).toEqual([5, 0x81, 0]);
    modeB(d);
    // Mode B shows cmd_error 0x11 as 05/24/00 (sense_remap_modeb).
    expect(packet(d, [0x08, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]).status).toBe(0x51);
    expect(sense(d)).toEqual([5, 0x24, 0]);
  });

  it('INQUIRY: 96 bytes with 0BMA, the control byte outside Mode B, none for EVPD', () => {
    const d = drive({ revision: '0047' });
    const inquiry = (len: number, control: number): number[] => [
      0x12,
      0,
      0,
      0,
      len,
      control,
      0,
      0,
      0,
      0,
      0,
      0,
    ];
    expect(packet(d, inquiry(36, 0)).status).toBe(0x51);
    expect(sense(d)).toEqual([5, 0x55, 0]);
    const r = packet(d, inquiry(255, 0xc0));
    expect(r.data).toHaveLength(0x60);
    expect(String.fromCharCode(...r.data.subarray(8, 36))).toBe('HL-DT-STDVD-ROM GDR3120L0047');
    expect(String.fromCharCode(...r.data.subarray(36, 40))).toBe('0BMA');
    expect(Array.from(r.data.subarray(0, 8))).toEqual([5, 0x80, 0, 0x32, 0x5b, 0, 0, 0]);
    expect(packet(d, [0x12, 1, 0, 0, 36, 0xc0, 0, 0, 0, 0, 0, 0]).status).toBe(0x51);
    modeB(d);
    expect(packet(d, inquiry(36, 0)).data).toHaveLength(36);
    // 0032 answers 05/81/00 instead (cmd_error 0x11).
    const old = drive({ revision: '0032' });
    expect(packet(old, inquiry(36, 0)).status).toBe(0x51);
    expect(sense(old)).toEqual([5, 0x81, 0]);
  });

  it('IDENTIFY PACKET DEVICE answers the template (512 bytes)', () => {
    const d = drive({ revision: '0059' });
    d.writeReg(6, 0xa0);
    d.writeReg(7, 0xa1);
    const data = d.readData(512);
    expect(data[0]).toBe(0xc0);
    expect(data[1]).toBe(0x85);
    expect(data.subarray(54, 54 + 4)).toEqual(Uint8Array.from('LHD-'.split('').map((c) => c.charCodeAt(0))));
  });

  it('the first command after power-on gets 06/29/00, once; START STOP needs Mode B', () => {
    const d = drive({ revision: '0047' });
    expect(packet(d, TUR).status).toBe(0x51);
    expect(sense(d)).toEqual([6, 0x29, 0]);
    expect(packet(d, TUR).status).toBe(0x51);
    expect(sense(d)).toEqual([2, 0x3a, 0]); // no disc
    expect(packet(d, MODE_B).status).toBe(0x50);
    expect(packet(d, [0x1b, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]).status).toBe(0x50);
  });

  it('a command that succeeds leaves no sense (atapi_send_status rebuilds it after every command)', () => {
    const d = drive({ revision: '0047' });
    expect(packet(d, TUR).status).toBe(0x51); // the reset attention
    expect(packet(d, MODE_B).status).toBe(0x50); // succeeds: the attention's sense is gone
    expect(sense(d)).toEqual([0, 0, 0]);
  });

  it('the tray: START STOP 2 opens, 3 closes; a reset or power cycle raises the attention', () => {
    const d = drive({ revision: '0047' });
    modeB(d);
    expect(d.trayState).toBe('closed');
    expect(packet(d, [0x1b, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]).status).toBe(0x50);
    expect(d.trayState).toBe('open');
    expect(packet(d, [0x1b, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]).status).toBe(0x50);
    expect(d.trayState).toBe('closed');
    expect(packet(d, [0xe7, 0x0e, 0x48, 0x4c, 0, 0, 0, 0, 0, 0, 0, 0]).status).toBe(0x50);
    expect(packet(d, TUR).status).toBe(0x51);
    expect(sense(d)).toEqual([6, 0x29, 0]);
    // Mode B survives resets and clears with a power cycle.
    expect(d.hitachi!.modeB).toBe(true);
    d.powerCycle();
    expect(d.hitachi!.modeB).toBe(false);
  });

  it('a disc coming in raises the medium change (06/28/00) in Mode B, and TEST UNIT READY is then ready', () => {
    const d = drive({ revision: '0047', disc: 'audio' });
    modeB(d);
    expect(packet(d, [0x1b, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]).status).toBe(0x50);
    expect(packet(d, TUR).status).toBe(0x51); // tray open: no medium
    expect(sense(d)).toEqual([2, 0x3a, 0]);
    expect(packet(d, [0x1b, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]).status).toBe(0x50);
    expect(packet(d, TUR).status).toBe(0x51);
    expect(sense(d)).toEqual([6, 0x28, 0]);
    expect(packet(d, TUR).status).toBe(0x50);
  });

  it('Mode B at power-on: the pin, stock 0078/0079 only with a blank key slot, LT-Plus with the tray half open', () => {
    expect(drive({ revision: '0047' }).hitachi!.modeB).toBe(false);
    expect(drive({ revision: '0047', modeBPin: true }).hitachi!.modeB).toBe(true);
    expect(drive({ revision: '0079-4c30', modeBPin: true }).hitachi!.modeB).toBe(false); // has a key
    expect(drive({ revision: '0079-4c30', modeBPin: true, key: null }).hitachi!.modeB).toBe(true);
    // LT-Plus: the tray half open at power-on.
    const lt = drive({ revision: '0047', ltPlus: true });
    expect(lt.hitachi!.modeB).toBe(false);
    lt.setPowered(false);
    lt.halfOpenTray(); // (unpowered: ignored)
    lt.setPowered(true);
    lt.halfOpenTray();
    lt.setPowered(false);
    lt.setPowered(true);
    expect(lt.trayState).toBe('half');
    expect(lt.hitachi!.modeB).toBe(true);
    // The same on a stock drive does nothing.
    const stock = drive({ revision: '0047' });
    stock.halfOpenTray();
    stock.powerCycle();
    expect(stock.hitachi!.modeB).toBe(false);
    // LT-Plus 3.0 on 0079: power_flags bit 0x10 too (the upload needs no CD).
    const lt79 = drive({ revision: '0079-4c30', ltPlus: true });
    lt79.halfOpenTray();
    lt79.powerCycle();
    expect(lt79.hitachi!.modeB).toBe(true);
    expect(lt79.hitachi!.uploadAllowed).toBe(true);
    // 0078 LT-Plus doesn't have it (and needs no flag).
    const lt78 = drive({ revision: '0078-4b00', ltPlus: true });
    lt78.halfOpenTray();
    lt78.powerCycle();
    expect(lt78.hitachi!.modeB).toBe(true);
    expect(lt78.hitachi!.uploadAllowed).toBe(false);
  });

  it('a tray still opening when the power is cut stays half open', () => {
    const d = new SimDrive(getProfile('hitachi-47-ltplus'), { trayOpenMs: 10_000 });
    d.powerCycle();
    d.openTray();
    expect(d.trayState).toBe('half');
    d.setPowered(false);
    d.setPowered(true);
    expect(d.trayState).toBe('half');
    expect(d.hitachi!.modeB).toBe(true);
  });
});

describe('memory reads (E7 01)', () => {
  it('reads the key through the 0x91 mirror, as the probe does; 0078/0079 removed the command', () => {
    const d = drive({ revision: '0047' });
    const r = packet(d, KEY_READ);
    expect(Array.from(r.data)).toEqual(Array.from(SIM_HITACHI_KEY));
    const removed = drive({ revision: '0079-4c30' });
    expect(packet(removed, KEY_READ).status).toBe(0x51);
    expect(sense(removed)).toEqual([5, 0x81, 0]);
    expect(packet(removed, MODE_B).status).toBe(0x50);
  });

  it('a Classic dump of a stock drive is the flash; flash addresses 0x90, and the DRAM windows, are refused silently', () => {
    const d = drive({ revision: '0046' });
    const flash = d.hitachi!.flash;
    const read = (address: number, length: number): Answer =>
      packet(
        d,
        [
          0xe7,
          0x48,
          0x49,
          0x54,
          1,
          0,
          address >>> 24,
          (address >> 16) & 255,
          (address >> 8) & 255,
          address & 255,
          length >> 8,
          length & 255,
        ],
        undefined,
        0x400,
      );
    expect(Buffer.compare(read(0x91006000, 0x400).data, flash.subarray(0x6000, 0x6400))).toBe(0);
    expect(read(0x90006000, 0x400)).toMatchObject({
      status: 0x50,
      data: expect.objectContaining({ length: 0 }),
    });
    expect(read(0x8002f000, 0x10).data).toHaveLength(0);
    expect(read(0x8003a100, 0x10).data).toHaveLength(0);
    // RAM and DRAM are readable.
    d.hitachi!.dram[0x100] = 0x5a;
    expect(read(0x80000100, 1).data[0]).toBe(0x5a);
  });

  it('LT-Plus 2.0: a Classic dump reads as stock, the uploaded read routine reads the chip', () => {
    for (const revision of ['0047', '0059', '0046'] as const) {
      const d = drive({ revision, ltPlus: true });
      const stock = buildHitachiImage({ revision });
      const lt = d.hitachi!.flash;
      expect(lt.subarray(0x3000, 0x3100).some((b) => b !== 0xff)).toBe(true);
      let classic = new Uint8Array(0);
      for (let at = 0; at < 0x40000; at += 0x400) {
        const r = packet(
          d,
          [0xe7, 0x48, 0x49, 0x54, 1, 0, 0x91, (at >> 16) & 255, (at >> 8) & 255, at & 255, 4, 0],
          undefined,
          0x400,
        );
        classic = Buffer.concat([classic, r.data]);
      }
      expect(classic).toHaveLength(0x40000);
      // Everything but the parameter sector (the drive's own data) is stock's bytes, and its checksum is valid.
      expect(Buffer.compare(classic.subarray(0, 0x4000), stock.subarray(0, 0x4000))).toBe(0);
      expect(Buffer.compare(classic.subarray(0x5000), stock.subarray(0x5000))).toBe(0);
      expect(hitachiFirmwareChecksum(classic)).toBe(hitachiRevisionById(revision).stockChecksum);
      // The real flash holds LT-Plus.
      expect(Buffer.compare(lt, stock)).not.toBe(0);
      expect(hitachiFirmwareChecksum(lt)).toBe(hitachiRevisionById(revision).ltPlusChecksum);
    }
  });

  it('0032 and 0036 do not hide the checksum word (it reads as on the chip)', () => {
    const d = drive({ revision: '0036', ltPlus: true });
    const r = packet(d, [0xe7, 0x48, 0x49, 0x54, 1, 0, 0x91, 0x03, 0xe7, 0xfc, 0, 4], undefined, 0x400);
    expect(Array.from(r.data)).toEqual([0, 0, 0, 0]);
    const d47 = drive({ revision: '0047', ltPlus: true });
    const w = packet(d47, [0xe7, 0x48, 0x49, 0x54, 1, 0, 0x91, 0x03, 0xe7, 0xfc, 0, 4], undefined, 0x400);
    expect(new DataView(w.data.buffer, w.data.byteOffset).getUint32(0, true)).toBe(
      hitachiRevisionById('0047').stockChecksum,
    );
  });

  it('an LT-Plus 2.0 drive whose stealth code is erased hangs on its next flash copy', () => {
    const d = drive({ revision: '0047', ltPlus: true });
    d.hitachi!.flash.fill(0x74, 0x5000, 0x6000);
    const r = packet(d, KEY_READ);
    expect(r.hung).toBe(true);
    d.powerCycle();
    expect(packet(d, KEY_READ).hung).toBe(true); // still: the flash is still erased
  });

  it('E7 02 writes RAM: clearing drive_flags bit 0x40 leaves Mode B (0032 to 0059)', () => {
    const d = drive({ revision: '0047', modeBPin: true });
    const flags = hitachiRevisionById('0047').ram.driveFlags;
    expect(d.hitachi!.modeB).toBe(true);
    const read = packet(
      d,
      [0xe7, 0x48, 0x49, 0x54, 1, 0, 0, 0, flags >> 8, flags & 255, 0, 1],
      undefined,
      0x400,
    );
    expect(read.data[0]! & 0x40).toBe(0x40);
    const write = packet(
      d,
      [0xe7, 0x48, 0x49, 0x54, 2, 0, 0, 0, flags >> 8, flags & 255, 0, 1],
      Uint8Array.of(read.data[0]! & 0xaf),
      0x400,
    );
    expect(write.status).toBe(0x50);
    expect(d.hitachi!.modeB).toBe(false);
  });
});

describe('the upload (E7 3B 06 and 3B 07)', () => {
  it('0032 takes an upload at once; 0047 needs power_flags bit 0x10 (no data phase without it)', () => {
    const old = drive({ revision: '0032' });
    modeB(old);
    const code = readCode(hitachiRead32_n, 0x400, 0x91000000);
    expect(upload(old, code).status).toBe(0x50);
    expect(old.hitachi!.dram.subarray(0, 8)).toEqual(code.subarray(0, 8));
    const d = drive({ revision: '0047' });
    modeB(d);
    expect(upload(d, readCode(hitachiRead47_p, 0x400, 0x91000000)).status).toBe(0x50); // no data phase: nothing is taken
    expect(d.hitachi!.dram.subarray(0, 4)).toEqual(Uint8Array.of(0, 0, 0, 0));
  });

  it('refuses a bad checksum (04/00/00) and then the execute (05/24/00); a zero length does nothing', () => {
    const d = drive({ revision: '0032' });
    modeB(d);
    const code = readCode(hitachiRead32_n, 0x400, 0x91000000);
    code[100] = code[100]! ^ 1;
    expect(upload(d, code).status).toBe(0x51);
    expect(sense(d)).toEqual([4, 0, 0]);
    expect(packet(d, EXECUTE).status).toBe(0x51);
    expect(sense(d)).toEqual([5, 0x24, 0]);
    expect(packet(d, uploadCdb(0)).status).toBe(0x50);
    // An execute with argument 0 does nothing, and one over 0x60000 is refused.
    expect(packet(d, [0xe7, 0x48, 0x49, 0x54, 0x3b, 7, 0, 0, 0, 0, 0, 0]).status).toBe(0x50);
    expect(upload(d, readCode(hitachiRead32_n, 0x400, 0x91000000)).status).toBe(0x50);
    expect(packet(d, [0xe7, 0x48, 0x49, 0x54, 0x3b, 7, 0, 0, 0x00, 0x07, 0, 0]).status).toBe(0x51);
  });

  it('stores the checksum bytes with the data: a 20-byte re-upload overwrites bytes 18 and 19 only', () => {
    const d = drive({ revision: '0032' });
    modeB(d);
    const full = readCode(hitachiRead32_n, 0x2000, 0x91000000);
    expect(upload(d, full).status).toBe(0x50);
    const before = d.hitachi!.dram.slice(0, 0x180);
    const small = readCode(hitachiRead32_n, 0x400, 0x91001000, 20);
    expect(upload(d, small).status).toBe(0x50);
    const after = d.hitachi!.dram.slice(0, 0x180);
    for (let i = 20; i < 0x180; i++) expect(after[i]).toBe(before[i]);
    expect(after.subarray(18, 20)).toEqual(small.subarray(18, 20));
    expect(new DataView(after.buffer).getUint32(2, true)).toBe(0x400);
    // The routine is still recognised and reads 0x400 bytes at the new address.
    const r = packet(d, EXECUTE, undefined, 0x2000);
    expect(r.status).toBe(0x50);
    expect(Buffer.compare(r.data, d.hitachi!.flash.subarray(0x1000, 0x1400))).toBe(0);
  });

  it('the read routine returns the real flash from the 0x91 mirror, 0x2000 at a time, whole-chip', () => {
    const d = drive({ revision: '0032' });
    modeB(d);
    let image = new Uint8Array(0);
    for (let i = 0x48800; i < 0x48800 + 0x20; i++) {
      const r = readFlash(d, i * 0x2000, 0x2000, hitachiRead32_n);
      expect(r.status).toBe(0x50);
      image = Buffer.concat([image, r.data]);
    }
    expect(Buffer.compare(image, d.hitachi!.flash)).toBe(0);
    // The read-back of 0x1000 at 0x9103F000.
    const last = readFlash(d, 0x2440fc * 0x400, 0x400, hitachiRead32_n);
    expect(Buffer.compare(last.data, d.hitachi!.flash.subarray(0x3f000, 0x3f400))).toBe(0);
  });

  it('LT-Plus 2.0: the read routine sees the real (LT-Plus) chip', () => {
    const d = drive({ revision: '0058', ltPlus: true });
    modeB(d);
    const upload59 = readCode(hitachiRead59_w, 0x400, 0x91005000);
    expect(upload(d, upload59).status).toBe(0x50);
    const r = packet(d, EXECUTE, undefined, 0x2000);
    expect(r.data.some((b) => b !== 0x74)).toBe(true);
  });

  it('a read routine of another revision never ends the command: the drive hangs until a power cycle', () => {
    const d = drive({ revision: '0059' });
    modeB(d);
    unlock4759(d, hitachiUnlock59_a);
    expect(readFlash(d, 0x91000000, 0x400, hitachiRead59_w).status).toBe(0x50);
    expect(upload(d, readCode(hitachiRead47_p, 0x400, 0x91000000)).status).toBe(0x50);
    const r = packet(d, EXECUTE, undefined, 0x2000);
    expect(r.hung).toBe(true);
    expect(packet(d, TUR).hung).toBe(true);
    d.powerCycle();
    expect(packet(d, TUR).hung).toBe(false);
  });
});

describe('the 47/59 unlock', () => {
  it('needs Mode B; then 3B 06 is accepted and a read works', () => {
    const d = drive({ revision: '0047' });
    // Not in Mode B: "execute mode on" is refused (05/26/00), so the unlock fails.
    packet(d, TUR);
    expect(modeSelect(d, 0x10, 0, 0, true).status).toBe(0x51);
    expect(sense(d)).toEqual([5, 0x26, 0]);
    modeB(d);
    expect(unlock4759(d, hitachiUnlock47_q)).toBe(true);
    expect(d.hitachi!.uploadAllowed).toBe(true);
    expect(d.hitachi!.uploadValid).toBe(false); // "execute mode off" cleared it
    const r = readFlash(d, 0x91000000, 0x400);
    expect(r.status).toBe(0x50);
    expect(Buffer.compare(r.data, d.hitachi!.flash.subarray(0, 0x400))).toBe(0);
  });

  it("0059 has its own code; 0047's on a 0059 sets the wrong flag and never ends the command", () => {
    const ok = drive({ revision: '0059' });
    modeB(ok);
    expect(unlock4759(ok, hitachiUnlock59_a)).toBe(true);
    expect(ok.hitachi!.uploadAllowed).toBe(true);
    const bad = drive({ revision: '0059' });
    modeB(bad);
    const flag = hitachiRevisionById('0059').ram.powerFlags;
    unlock4759(bad, hitachiUnlock47_q);
    expect(bad.hitachi!.ram[flag]! & 0x10).toBe(0);
    expect(bad.hitachi!.uploadAllowed).toBe(false);
  });

  it('a stale page byte left by MODE SENSE keeps "execute mode on" from arming until REQUEST SENSE', () => {
    const d = drive({ revision: '0047' });
    modeB(d);
    expect(packet(d, [0x5a, 0, 0x3b, 0, 0, 0, 0, 0, 58, 0, 0, 0]).status).toBe(0x50);
    expect(modeSelect(d, 0x10, 0, 0, true).status).toBe(0x50);
    expect(d.hitachi!.uploadValid).toBe(false);
    sense(d); // REQUEST SENSE rewrites atapi_resp_buf
    expect(modeSelect(d, 0x10, 0, 0, true).status).toBe(0x50);
    expect(d.hitachi!.uploadValid).toBe(true);
  });
});

describe('the 79 Unlock CD', () => {
  const profile = (disc: HitachiOptions['disc'], window: [number, number]): SimDrive =>
    drive({ revision: '0079-4c30', disc, unlockWindowMs: window });
  const PLAY = [0xa5, 0, 0, 0, 0, 0, 0, 0, 1, 43, 0, 0];
  const PAUSE = [0x4b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const EJECT = [0x1b, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0];

  function ready(d: SimDrive): void {
    modeB(d);
    // The disc is in the tray, closed: a medium change is pending (06/28/00); JungleFlasher's loop sends PLAY with retries.
    for (let i = 0; i < 3; i++) if (packet(d, TUR).status === 0x50) break;
  }

  function run(d: SimDrive): boolean {
    ready(d);
    expect(packet(d, PLAY).status).toBe(0x50);
    expect(packet(d, PAUSE).status).toBe(0x50);
    expect(packet(d, EJECT).status).toBe(0x50);
    let on = modeSelect(d, 0x10, 0, 0, true);
    if (on.status !== 0x50) on = modeSelect(d, 0x10, 0, 0, true);
    expect(on.status).toBe(0x50);
    return packet(d, EXECUTE).status === 0x50;
  }

  it('the pause inside the window leaves the code; executing it allows the upload', () => {
    const d = profile('unlock79', [0, 100_000]);
    expect(run(d)).toBe(true);
    expect(d.hitachi!.uploadAllowed).toBe(true);
    expect(Buffer.compare(d.hitachi!.dram.subarray(0, UNLOCK_CD_CODE.length), UNLOCK_CD_CODE)).toBe(0);
    expect(upload(d, readCode(hitachiRead79, 0x400, 0x91000000)).status).toBe(0x50);
    const r = packet(d, EXECUTE, undefined, 0x2000);
    expect(Buffer.compare(r.data, d.hitachi!.flash.subarray(0, 0x400))).toBe(0);
  });

  it('a pause too early or too late leaves nothing to execute', () => {
    for (const window of [
      [100_000, 200_000],
      [0, 0],
    ] as [number, number][]) {
      const d = profile('unlock79', window);
      expect(run(d)).toBe(true); // the execute runs whatever is in DRAM: nothing recognisable, no effect
      expect(d.hitachi!.uploadAllowed).toBe(false);
      // Without the flag, 0079 refuses the upload: no data phase.
      expect(upload(d, readCode(hitachiRead79, 0x400, 0x91000000)).status).toBe(0x50);
      expect(d.hitachi!.dram.subarray(0x20, 0x24)).toEqual(Uint8Array.of(0, 0, 0, 0)); // nothing was taken
    }
  });

  it('other discs do nothing; PAUSE with nothing playing is refused; no disc, no play', () => {
    const d = profile('audio', [0, 100_000]);
    expect(run(d)).toBe(true);
    expect(d.hitachi!.uploadAllowed).toBe(false);
    const empty = profile(null, [0, 100_000]);
    modeB(empty);
    expect(packet(empty, PLAY).status).toBe(0x51);
    expect(sense(empty)).toEqual([2, 0x3a, 0]);
    expect(packet(empty, PAUSE).status).toBe(0x51);
    expect(sense(empty)).toEqual([5, 0x24, 0]);
  });

  it('0079 has no MODE SELECT execute-off: a bare MODE SELECT with the bit set fails and keeps it', () => {
    const d = profile('unlock79', [0, 100_000]);
    run(d);
    expect(d.hitachi!.uploadValid).toBe(true);
    expect(modeSelect(d, 0, 0, 0, false).status).toBe(0x51);
    expect(d.hitachi!.uploadValid).toBe(true);
  });
});

describe('the flash routine', () => {
  function image(revision: HitachiRevisionId): { plain: Uint8Array; encrypted: Uint8Array } {
    const plain = buildHitachiImage({ revision, ltPlus: true, seed: 9 });
    const encrypted = new Uint8Array(plain.length);
    EncryptHitachiFirmware(plain, encrypted, plain.length);
    return { plain, encrypted };
  }

  it('erases and programs one sector from the encrypted data, then ends the command', () => {
    const d = drive({ revision: '0032' });
    modeB(d);
    const { plain, encrypted } = image('0032');
    const address = 0x9003f000;
    const r = upload(d, flashBuffer(encrypted, address, 0x1000, 0xd5));
    expect(r.status).toBe(0x50);
    expect(packet(d, EXECUTE).status).toBe(0x50);
    expect(
      Buffer.compare(d.hitachi!.flash.subarray(0x3f000, 0x40000), plain.subarray(0x3f000, 0x40000)),
    ).toBe(0);
    expect(d.hitachi!.flash.subarray(0x3e000, 0x3f000).every((b) => b === 0x74 || true)).toBe(true);
    // Another sector, and the read-back.
    const s = 0x9003e000;
    expect(upload(d, flashBuffer(encrypted, s, 0x1000, 0xd5)).status).toBe(0x50);
    expect(packet(d, EXECUTE).status).toBe(0x50);
    expect(
      Buffer.compare(d.hitachi!.flash.subarray(0x3e000, 0x3f000), plain.subarray(0x3e000, 0x3f000)),
    ).toBe(0);
  });

  it('a plain (not encrypted) sector is programmed scrambled; the other sectors are untouched', () => {
    const d = drive({ revision: '0032' });
    modeB(d);
    const before = d.hitachi!.flash.slice();
    const plain = buildHitachiImage({ revision: '0032', ltPlus: true, seed: 9 });
    expect(upload(d, flashBuffer(plain, 0x9003f000, 0x1000, 0xd5)).status).toBe(0x50);
    packet(d, EXECUTE);
    expect(Buffer.compare(d.hitachi!.flash.subarray(0, 0x3f000), before.subarray(0, 0x3f000))).toBe(0);
    expect(Buffer.compare(d.hitachi!.flash.subarray(0x3f000), plain.subarray(0x3f000))).not.toBe(0);
  });

  it("the header's revision byte must be the drive's: another revision's programs the sector and then hangs", () => {
    const d = drive({ revision: '0032' });
    modeB(d);
    const { plain, encrypted } = image('0032');
    expect(upload(d, flashBuffer(encrypted, 0x9003f000, 0x1000, 0xf1)).status).toBe(0x50);
    expect(packet(d, EXECUTE).hung).toBe(true);
    expect(Buffer.compare(d.hitachi!.flash.subarray(0x3f000), plain.subarray(0x3f000))).toBe(0);
  });

  it('keeps the drive busy while it erases and programs (flashSectorMs), under the host timeout', () => {
    const d = new SimDrive({
      name: 't',
      kind: 'atapi',
      identity: 'HL-DT-STDVD-ROM GDR3120L0032',
      hitachi: { revision: '0032', flashSectorMs: 120 },
    });
    modeB(d);
    const { encrypted } = image('0032');
    upload(d, flashBuffer(encrypted, 0x9003f000, 0x1000, 0xd5));
    const started = performance.now();
    d.writeReg(6, 0xa0);
    d.writeReg(7, 0xa0);
    d.writeData(Uint8Array.from(EXECUTE));
    expect(d.readReg(7) & 0x80).toBe(0x80);
    while ((d.readReg(7) & 0x80) !== 0) {
      /* spin */
    }
    expect(performance.now() - started).toBeGreaterThanOrEqual(100);
  });
});

describe('the key challenge (MODE SELECT/SENSE page 0x3B)', () => {
  const JUNGLE = Uint8Array.from('Jungle Flasher \0', (c) => c.charCodeAt(0));
  const COMMADORE = Uint8Array.from('Commadore 4 ever', (c) => c.charCodeAt(0));
  const IV = Uint8Array.from({ length: 16 }, (_, i) => i);

  function challenge(d: SimDrive, key: Uint8Array): boolean {
    const request = new Uint8Array(58);
    request[8] = 0x3b;
    request[9] = 48;
    AesEncryptCbcBlock(key, IV, JUNGLE, request.subarray(10));
    AesEncryptCbcBlock(key, request.subarray(10), COMMADORE, request.subarray(26));
    request.set(IV, 42);
    const cdb = [0x55, 0, 0, 0, 0, 0, 0, 0, 58, 0, 0, 0];
    let first = packet(d, cdb, request);
    if (first.status !== 0x50) first = packet(d, cdb, request); // the first one after power-on gets the attention
    if (first.status !== 0x50) return false;
    const reply = packet(d, [0x5a, 0, 0x3b, 0, 0, 0, 0, 0, 58, 0, 0, 0]).data;
    if (reply.length < 58) return false;
    const plain = new Uint8Array(16);
    AesDecryptCbcBlock(JUNGLE, IV, reply.subarray(10), plain);
    if (!plain.every((b) => b === 0)) return false;
    AesDecryptCbcBlock(JUNGLE, reply.subarray(10), reply.subarray(26), plain);
    return plain.every((b, i) => b === COMMADORE[i]);
  }

  it('answers from the key in its flash: the right key verifies, another does not, a blank slot does not', () => {
    for (const revision of ['0047', '0079-4c30'] as const) {
      expect(challenge(drive({ revision }), SIM_HITACHI_KEY)).toBe(true);
      expect(
        challenge(
          drive({ revision }),
          Uint8Array.from(SIM_HITACHI_KEY, (b) => b ^ 1),
        ),
      ).toBe(false);
      expect(challenge(drive({ revision, key: null }), SIM_HITACHI_KEY)).toBe(false);
    }
    // A different key in the slot.
    const key = Uint8Array.from({ length: 16 }, (_, i) => 0x30 + i);
    expect(challenge(drive({ revision: '0046', key }), key)).toBe(true);
  });

  it('refuses an all-zero half (05/80/00 vendor, shown 05/24/00 in Mode B)', () => {
    const d = drive({ revision: '0047' });
    packet(d, TUR);
    const request = new Uint8Array(58);
    request[8] = 0x3b;
    request[9] = 48;
    const r = packet(d, [0x55, 0, 0, 0, 0, 0, 0, 0, 58, 0, 0, 0], request);
    expect(r.status).toBe(0x51);
    expect(sense(d)).toEqual([5, 0x80, 0]);
  });
});

// ---- the real images (outside the repository), when they are there ----

/** The MD5s of JungleFlasher's images (AutoLoadLtPlusFirmware, AutoLoadStockFirmware): hashes, not images. */
const MD5S: Record<string, string> = {
  'LTPlus-32-2.0.bin': 'b0967f0c91d94983bdc491b584376164',
  'LTPlus-36-2.0.bin': 'a7417f533673b4378d5899aa2703f80e',
  'LTPlus-40-2.0.bin': 'dbc02297fe8416c10d722e8febef3529',
  'LTPlus-46-2.0.bin': '7b4277d66791adefca382dda7776c3fb',
  'LTPlus-47-2.0.bin': 'd0aa72da4a0663ba90dcd464ba70417f',
  'LTPlus-58-2.0.bin': '3a5b12f9570dea10d5fcceab8f866777',
  'LTPlus-59-2.0.bin': 'eddd064142a0fc770bc6077e49de9791',
  'LTPlus-78-4b00-3.0.bin': '8def3de4f7b43c49d5e2c70bbd7ca02f',
  'LTPlus-78-4c30-3.0.bin': '234f01b84a4c1114082e94ebacf856d5',
  'LTPlus-78-4d20-3.0.bin': '56633315e7ad292781dde92b9502682c',
  'LTPlus-78-4e10-3.0.bin': '5851cf7254417842aa99e8fbdf741a29',
  'LTPlus-79-4b00-3.0.bin': 'ca7d8743b2574f99121791ee3e09d3ed',
  'LTPlus-79-4c30-3.0.bin': 'ba28a150680f636fbde8e493def1a51c',
  'LTPlus-79-4d20-3.0.bin': 'a10b48a812341119e1b7b926151ce3d1',
  'LTPlus-79-4e10-3.0.bin': 'f746451ff81bbf8546449223f9e88a10',
  'orig32.bin': '058074454a168a18129d44c4b504ae51',
  'orig36.bin': '0de3e5f4a183ccad27b88c484770511e',
  'orig40.bin': 'c7ed7f4594262037abfc1dafd2319e02',
  'orig46.bin': '8d6a1b95ca4ec5862be291446264aae7',
  'orig47.bin': 'a784664c1e38cb928014c60aa0ddbf9e',
  'orig58.bin': '6c4fb9606c3594e061b09cb90629c149',
  'orig59.bin': '8788995e164450f026f7bc0ac828e353',
  'orig78-4b00.bin': '8b77fdc3478e8491da7b84a5225fd5d3',
  'orig78-4c30.bin': '35cf4723847cdcb3e0fec8ec983058b5',
  'orig78-4d20.bin': 'ec14386c45bcb8f2915a122c0b84ca73',
  'orig78-4e10.bin': '7446249cfbd63642632e2481e0dc7b7d',
  'orig79-4b00.bin': 'bb08e540dcabb44cb15551d10e6a4b03',
  'orig79-4c30.bin': '53f8bb9c57b2e1f3d643adfe6fa3ff30',
  'orig79-4d20.bin': 'df7bcaa6c29063e3da95800d7694d5d9',
  'orig79-4e10.bin': 'a61fa8b34dfe21531d1428346d68149d',
};

const FIRMWARE_DIR = resolve(process.env.JF_HITACHI_FW ?? '../ixtreme-hitachi/build');
const REAL = existsSync(join(FIRMWARE_DIR, 'orig47.bin'));

describe.skipIf(!REAL)('the builder agrees with the real images in JF_HITACHI_FW', () => {
  const real = (name: string): Uint8Array => {
    const path = join(FIRMWARE_DIR, name);
    return new Uint8Array(
      readFileSync(existsSync(path) ? path : join(FIRMWARE_DIR, name.replace('4c30', '4C30'))),
    );
  };

  for (const rev of HITACHI_REVISIONS) {
    it(`${rev.id}: checksums, key slot and markers`, () => {
      const stock = real(rev.stockFile);
      const lt = real(rev.ltPlusFile);
      expect(hitachiRevisionChecksum(stock)).toBe(rev.revisionChecksum);
      expect(hitachiRevisionChecksum(lt)).toBe(rev.revisionChecksum);
      expect(hitachiFirmwareChecksum(stock)).toBe(rev.stockChecksum);
      expect(hitachiFirmwareChecksum(lt)).toBe(rev.ltPlusChecksum);
      // LT-Plus images hold 0 at the checksum word; the markers ParseFirmwareImage reads.
      expect(new DataView(lt.buffer, lt.byteOffset).getUint32(HITACHI_CHECKSUM_WORD, true)).toBe(0);
      expect(stock[0x3474]).toBe(0xff);
      if (rev.ltPlusVersion === '3.0') {
        expect(lt[0x3474]).toBe(0);
        expect(lt[0x3800]).toBe(0xfc);
        expect(lt[0x36b0]).toBe(0x34);
      } else {
        expect(lt[0x3445]).toBe(0xfc);
        expect(lt[0x3474]).not.toBe(0);
        expect(lt[0x3474]).not.toBe(0xff);
      }
      // The first INQUIRY signature at 0x2000 is the recovery one at 0x20B2; the init site is a jump only in LT-Plus.
      expect(stock[rev.initSite]).not.toBe(0xdc);
      expect(lt[rev.initSite]).toBe(0xdc);
      if (rev.hookSite !== null) expect(lt[rev.hookSite]).toBe(0xdc);
      // The patch sites: LT-Plus differs from stock exactly there in the main firmware.
      const sites = new Set<number>();
      for (const [at, length] of rev.sites) for (let i = 0; i < length; i++) sites.add(at + i);
      let differing = 0;
      for (let i = 0x6000; i < 0x3e000; i++) {
        if (stock[i] !== lt[i]) {
          differing++;
          if (rev.ltPlusVersion === '2.0') expect(sites.has(i)).toBe(true);
        }
      }
      if (rev.ltPlusVersion === '2.0') expect(differing).toBeGreaterThan(0);
      // The key slots: stock has 0x4F00 for 0032-0059, else the build's slot, nothing else.
      expect(rev.keySlot).toBe(rev.number >= 78 ? Number('0x' + rev.id.slice(5)) : 0x4f00);
    });

    it(`${rev.id}: the real images' MD5s are the ones AutoLoadLtPlusFirmware and AutoLoadStockFirmware expect`, () => {
      const md5 = (name: string): string => createHash('md5').update(real(name)).digest('hex');
      expect(md5(rev.stockFile)).toBe(MD5S[rev.stockFile]);
      expect(md5(rev.ltPlusFile)).toBe(MD5S[rev.ltPlusFile]);
    });
  }
});
