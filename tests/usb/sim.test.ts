import { describe, expect, it } from 'vitest';
import { X360USB_FILTERS } from '../../src/usb/device';
import {
  createMockBackend,
  getProfile,
  profileNames,
  SimDrive,
  SimUsbBackend,
  SimX360Device,
} from '../../src/usb/sim';

/** A host as ata.cpp's USB layer behaves. */
class Host {
  readonly dev: SimX360Device;

  constructor(dev: SimX360Device) {
    this.dev = dev;
  }

  async open(): Promise<void> {
    await this.dev.open();
    await this.dev.selectConfiguration(1);
    await this.dev.claimInterface(0);
  }

  async xfer(out: number[], inLength = 64): Promise<Uint8Array> {
    await this.dev.transferOut(1, Uint8Array.from(out));
    const r = await this.dev.transferIn(1, inLength);
    return new Uint8Array(r.data!.buffer, r.data!.byteOffset, r.data!.byteLength);
  }

  async w8(reg: number, v: number): Promise<void> {
    const r = await this.xfer([0x10 + reg, v, 0]);
    expect(r).toEqual(Uint8Array.of(0x10 + reg));
  }

  async r8(reg: number): Promise<number> {
    return (await this.xfer([0x20 + reg]))[1] ?? -1;
  }

  async status(): Promise<number> {
    return this.r8(7);
  }

  async select(dev = 0): Promise<void> {
    await this.w8(6, 0xa0 | (dev << 4));
  }

  async block(len: number): Promise<Uint8Array> {
    return this.xfer([0x40, len], len);
  }

  async writeBlock(data: number[]): Promise<void> {
    const r = await this.xfer([0x41, data.length, ...data], 2);
    expect(r).toEqual(Uint8Array.of(0x41, data.length));
  }

  /** PACKET, the CDB through `41`, then the DRQ blocks of data-in. Returns the data and the final status. */
  async atapiIn(cdb: number[], limit: number): Promise<{ data: Uint8Array; status: number }> {
    await this.select();
    await this.w8(4, limit & 0xff);
    await this.w8(5, limit >> 8);
    await this.w8(7, 0xa0);
    expect(await this.status()).toBe(0x58);
    expect(await this.r8(2)).toBe(1);
    await this.writeBlock(cdb);
    const chunks: Uint8Array[] = [];
    for (;;) {
      const st = await this.status();
      if ((st & 0x08) === 0) return { data: concat(chunks), status: st };
      expect(await this.r8(2)).toBe(2);
      const len = (await this.r8(4)) | ((await this.r8(5)) << 8);
      chunks.push(await this.block(len));
    }
  }

  /** PACKET with a data-out phase; returns the final status. */
  async atapiOut(cdb: number[], data: number[]): Promise<number> {
    await this.select();
    await this.w8(4, 0x00);
    await this.w8(5, 0x02);
    await this.w8(7, 0xa0);
    await this.writeBlock(cdb);
    const st = await this.status();
    if (st !== 0x58) return st; // CHECK CONDITION: no data phase
    expect(await this.r8(2)).toBe(0);
    expect((await this.r8(4)) | ((await this.r8(5)) << 8)).toBe(data.length);
    await this.writeBlock(data);
    return this.status();
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function make(profile: string, productId = 0x8333): { dev: SimX360Device; host: Host } {
  const dev = new SimX360Device({ productId, drive: new SimDrive(getProfile(profile)) });
  return { dev, host: new Host(dev) };
}

async function opened(profile: string): Promise<{ dev: SimX360Device; host: Host }> {
  const m = make(profile);
  await m.host.open();
  return m;
}

const INQUIRY = [0x12, 0, 0, 0, 116, 0, 0, 0, 0, 0, 0, 0];
const HITACHI_KEY = [0xe7, 0x48, 0x49, 0x54, 0x01, 0x00, 0x91, 0x00, 0x4f, 0x00, 0x00, 0x10];
const MODE_B = [0xe7, 0x48, 0x49, 0x54, 0x30, 0x90, 0x90, 0xd0, 0x01, 0x00, 0x00, 0x00];
const SAMSUNG = [0xff, 0x08, 0x05, 0x00, 0x05, 0x01, 0x03, 0x00, 0x04, 0x07, 0x00, 0x00];
const BENQ = [0xfd, 0x0f, 0x42, 0x45, 0x4e, 0x51, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00];
const text = (b: Uint8Array): string => String.fromCharCode(...b);

describe('WebUSB state', () => {
  it('rejects transfers before open, configuration and claim', async () => {
    const { dev } = make('liteon-phat');
    await expect(dev.transferOut(1, Uint8Array.of(0))).rejects.toMatchObject({ name: 'InvalidStateError' });
    await dev.open();
    await expect(dev.transferOut(1, Uint8Array.of(0))).rejects.toMatchObject({ name: 'InvalidStateError' });
    await expect(dev.claimInterface(0)).rejects.toMatchObject({ name: 'InvalidStateError' });
    await dev.selectConfiguration(1);
    await expect(dev.transferIn(1, 4)).rejects.toMatchObject({ name: 'InvalidStateError' });
    await dev.claimInterface(0);
    await expect(dev.transferOut(1, Uint8Array.of(0))).resolves.toMatchObject({
      status: 'ok',
      bytesWritten: 1,
    });
  });

  it('rejects packets over 64 bytes', async () => {
    const { dev, host } = await opened('liteon-phat');
    await expect(dev.transferOut(1, new Uint8Array(65))).rejects.toMatchObject({ name: 'DataError' });
    await expect(host.xfer([0x00])).resolves.toBeDefined();
  });

  it('close rejects a pending transferIn with AbortError', async () => {
    const { dev } = await opened('liteon-phat');
    const pending = dev.transferIn(1, 4);
    expect(dev.pending.waiters).toBe(1);
    await dev.close();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(dev.opened).toBe(false);
  });

  it('transferIn waits until a reply is queued', async () => {
    const { dev } = await opened('liteon-phat');
    const pending = dev.transferIn(1, 4);
    await dev.transferOut(1, Uint8Array.of(0x00));
    const r = await pending;
    expect(new Uint8Array(r.data!.buffer)).toEqual(Uint8Array.of(0, 0, 1, 0));
  });

  it('reports babble and cuts the data when the reply is longer than asked', async () => {
    const { dev } = await opened('liteon-phat');
    await dev.transferOut(1, Uint8Array.of(0x00));
    const r = await dev.transferIn(1, 2);
    expect(r.status).toBe('babble');
    expect(r.data!.byteLength).toBe(2);
  });

  it('delays replies by the latency', async () => {
    const { dev } = await opened('liteon-phat');
    dev.latencyMs = 30;
    const t0 = performance.now();
    await dev.transferOut(1, Uint8Array.of(0x00));
    await dev.transferIn(1, 4);
    expect(performance.now() - t0).toBeGreaterThanOrEqual(25);
  });
});

describe('the adapter protocol', () => {
  it('answers the version, by default 1.0, and as configured', async () => {
    const { dev, host } = await opened('liteon-phat');
    expect(await host.xfer([0x00], 4)).toEqual(Uint8Array.of(0, 0, 1, 0));
    dev.version = { major: 2, minor: 7 };
    expect(await host.xfer([0x00], 4)).toEqual(Uint8Array.of(0, 0, 2, 7));
  });

  it('echoes commands and records the last one', async () => {
    const { dev, host } = await opened('liteon-phat');
    for (const c of [0x01, 0x02, 0x05, 0x06, 0x07, 0x08, 0x09, 0xa8, 0xfd, 0xfe])
      expect(await host.xfer([c], 1)).toEqual(Uint8Array.of(c));
    expect(dev.lastCommand).toBe(0xfe);
    await host.xfer([0x01]);
    expect(dev.released).toBe(true);
    // Register access works while released (the sim's choice).
    expect(await host.status()).toBe(0x50);
    await host.xfer([0x02]);
    expect(dev.released).toBe(false);
  });

  it('writes and reads registers', async () => {
    const { host } = await opened('liteon-phat');
    await host.w8(2, 0x5a);
    await host.w8(3, 0x11);
    expect(await host.r8(2)).toBe(0x5a);
    expect(await host.r8(3)).toBe(0x11);
    expect(await host.xfer([0x23])).toEqual(Uint8Array.of(0x23, 0x11, 0));
    await host.w8(8, 0x04); // device control: accepted
  });

  it('records unknown packets and gives no reply', async () => {
    const { dev, host } = await opened('liteon-phat');
    await dev.transferOut(1, Uint8Array.of(0x75, 0x72, 0));
    expect(dev.unrecognized).toHaveLength(1);
    expect(dev.pending.replies).toBe(0);
    expect(await host.xfer([0x00], 4)).toEqual(Uint8Array.of(0, 0, 1, 0));
    expect(dev.log.some((e) => e.direction === 'unrecognized')).toBe(true);
  });
});

describe('ATAPI', () => {
  it('runs a full INQUIRY', async () => {
    const { host } = await opened('liteon-phat');
    const { data, status } = await host.atapiIn(INQUIRY, 0x200);
    expect(status).toBe(0x50);
    expect(await host.r8(2)).toBe(3);
    expect(data).toHaveLength(116);
    expect(text(data.subarray(8, 36))).toBe('PLDS    DG-16D2S        7485');
    expect(data[0]).toBe(0x05);
    expect(data[4]).toBe(111);
    expect(text(data.subarray(42, 59))).toHaveLength(17);
    expect([data[42], data[43], data[46], data[47]]).toEqual([0x44, 0x36, 0x43, 0x47]);
  });

  it('splits data-in into DRQ blocks of the byte count limit', async () => {
    const { host } = await opened('liteon-phat');
    const { data, status } = await host.atapiIn(INQUIRY, 50);
    expect(status).toBe(0x50);
    expect(data).toHaveLength(116);
  });

  it('limits INQUIRY to the allocation length', async () => {
    const { host } = await opened('liteon-slim');
    const cdb = [...INQUIRY];
    cdb[4] = 96;
    cdb[5] = 0xc0;
    const { data } = await host.atapiIn(cdb, 0x200);
    expect(data).toHaveLength(96);
    expect(text(data.subarray(16, 24))).toBe('DG-16D4S');
    const full = await host.atapiIn(INQUIRY, 0x200);
    expect(text(full.data.subarray(96, 113))).toBe('SYNTHETICSLIM0000');
  });

  it('completes TEST UNIT READY, and fails an unknown CDB with ILLEGAL REQUEST and REQUEST SENSE', async () => {
    const { host } = await opened('liteon-phat');
    expect((await host.atapiIn(new Array(12).fill(0), 0)).status).toBe(0x50);
    const bad = await host.atapiIn([0x56, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 0x200);
    expect(bad.status).toBe(0x51);
    expect(await host.r8(1)).toBe(0x54);
    expect(await host.r8(2)).toBe(3);
    const sense = await host.atapiIn([0x03, 0, 0, 0, 18, 0, 0, 0, 0, 0, 0, 0], 0x200);
    expect(sense.status).toBe(0x50);
    expect([sense.data[2], sense.data[12]]).toEqual([5, 0x20]);
  });

  it('keeps BSY for the busy time', async () => {
    const dev = new SimX360Device({
      drive: new SimDrive(getProfile('liteon-phat'), { busyMs: 40 }),
    });
    const host = new Host(dev);
    await host.open();
    await host.select();
    await host.w8(7, 0xef);
    expect(await host.status()).toBe(0xd0);
    await new Promise((r) => setTimeout(r, 60));
    expect(await host.status()).toBe(0x50);
  });

  it('reads 0 past the end of a block and keeps DRQ until it is read', async () => {
    const { host } = await opened('liteon-phat');
    await host.select();
    await host.w8(4, 0x10);
    await host.w8(5, 0);
    await host.w8(7, 0xa0);
    await host.writeBlock(INQUIRY);
    expect(await host.status()).toBe(0x58);
    expect(await host.status()).toBe(0x58);
    const data = await host.block(16);
    expect(data[0]).toBe(0x05);
    expect(await host.status()).toBe(0x58); // next block of 16
    await host.block(64); // over-read: the rest of the block, then zeros
  });
});

describe('ATA commands', () => {
  it('aborts NOP and sets the packet signature when IDENTIFY DEVICE meets an ATAPI drive', async () => {
    const { host } = await opened('liteon-phat');
    await host.select();
    await host.w8(7, 0x00);
    expect(await host.status()).toBe(0x51);
    expect(await host.r8(1)).toBe(0x04);
    await host.w8(7, 0xec);
    expect(await host.status()).toBe(0x51);
    expect(await host.r8(1)).toBe(0x04);
    expect([await host.r8(2), await host.r8(3), await host.r8(4), await host.r8(5)]).toEqual([
      1, 1, 0x14, 0xeb,
    ]);
  });

  it('completes SET FEATURES', async () => {
    const { host } = await opened('liteon-phat');
    await host.w8(7, 0xef);
    expect(await host.status()).toBe(0x50);
  });

  it('IDENTIFY PACKET DEVICE returns the model', async () => {
    const { host } = await opened('benq');
    await host.select();
    await host.w8(7, 0xa1);
    expect(await host.status()).toBe(0x58);
    const data = concat([
      await host.block(64),
      await host.block(64),
      await host.block(64),
      await host.block(64),
    ]);
    expect(await host.status()).toBe(0x58);
    const rest = concat([
      await host.block(64),
      await host.block(64),
      await host.block(64),
      await host.block(64),
    ]);
    const all = concat([data, rest]);
    const swapped = (from: number, n: number): string => {
      let s = '';
      for (let i = 0; i < n; i += 2) s += String.fromCharCode(all[from + i + 1]!, all[from + i]!);
      return s;
    };
    expect(swapped(27 * 2, 40).trim()).toBe('PBDS VAD6038');
    expect(swapped(23 * 2, 8)).toBe('0442    ');
  });

  it('IDENTIFY DEVICE succeeds on the hdd, with byte-swapped strings, and PACKET aborts', async () => {
    const { host } = await opened('hdd');
    await host.select();
    await host.w8(7, 0xec);
    expect(await host.status()).toBe(0x58);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < 8; i++) chunks.push(await host.block(64));
    const all = concat(chunks);
    expect(await host.status()).toBe(0x50);
    expect(String.fromCharCode(all[55]!, all[54]!, all[57]!, all[56]!)).toBe('SIM ');
    expect(String.fromCharCode(...all.subarray(20, 24))).toBe('IS-M'); // serial "SIM-SERIAL..." swapped
    await host.w8(7, 0xa0);
    expect(await host.status()).toBe(0x51);
    expect(await host.r8(1)).toBe(0x04);
  });

  it('DEVICE RESET sets the signature and leaves status 0 until the next command completes', async () => {
    const { host } = await opened('liteon-phat');
    await host.w8(7, 0xec); // signature set anyway; scramble first
    await host.w8(4, 0);
    await host.w8(7, 0x08);
    expect(await host.status()).toBe(0x00);
    expect([await host.r8(4), await host.r8(5)]).toEqual([0x14, 0xeb]);
    await host.w8(7, 0xef);
    expect(await host.status()).toBe(0x50);
  });

  it('selecting device 1 reads status 0', async () => {
    const { host } = await opened('liteon-phat');
    await host.select(1);
    expect(await host.status()).toBe(0x00);
    await host.select(0);
    expect(await host.status()).toBe(0x50);
  });
});

describe('the vendor probes', () => {
  const probes: Record<string, { cdb: number[]; limit: number; kind: 'in' | 'none' | 'out' }> = {
    hitachiKey: { cdb: HITACHI_KEY, limit: 0x200, kind: 'in' },
    modeB: { cdb: MODE_B, limit: 0, kind: 'none' },
    samsung: { cdb: SAMSUNG, limit: 0x200, kind: 'in' },
    benq: { cdb: BENQ, limit: 0x200, kind: 'out' },
  };
  const accepts: Record<string, string[]> = {
    hitachiKey: ['hitachi'],
    modeB: ['hitachi', 'hitachi-79'],
    samsung: ['samsung'],
    benq: ['benq'],
  };

  for (const [name, probe] of Object.entries(probes)) {
    for (const profile of ['liteon-phat', 'benq', 'samsung', 'hitachi', 'hitachi-79']) {
      const ok = accepts[name]!.includes(profile);
      it(`${name} ${ok ? 'succeeds' : 'fails'} on ${profile}`, async () => {
        const { host } = await opened(profile);
        let status: number;
        let length = 0;
        if (probe.kind === 'out') status = await host.atapiOut(probe.cdb, new Array(16).fill(1));
        else {
          const r = await host.atapiIn(probe.cdb, probe.limit);
          status = r.status;
          length = r.data.length;
        }
        if (ok) {
          expect(status).toBe(0x50);
          expect(length).toBe(probe.kind === 'in' ? 16 : 0);
        } else if (probe.kind !== 'out') {
          expect(status).toBe(0x51);
          expect(await host.r8(1)).toBe(0x54);
        }
      });
    }
  }

  it('a data-out probe on the wrong drive stops at CHECK CONDITION before any data phase', async () => {
    const { host } = await opened('liteon-phat');
    await host.select();
    await host.w8(4, 0);
    await host.w8(5, 2);
    await host.w8(7, 0xa0);
    await host.writeBlock(BENQ);
    expect(await host.status()).toBe(0x51);
    expect(await host.r8(1)).toBe(0x54);
  });

  it('returns synthetic keys of 16 bytes', async () => {
    const { host } = await opened('hitachi');
    const r = await host.atapiIn(HITACHI_KEY, 0x200);
    expect(r.data).toEqual(Uint8Array.from({ length: 16 }, (_, i) => (i % 2 === 0 ? 0x5a : 0xa5)));
  });
});

describe('vendor mode and no drive', () => {
  it('shows the vendor status and ignores commands in vendor mode', async () => {
    const { dev, host } = await opened('liteon-phat');
    dev.drive.vendorStatus = 0x72;
    expect(await host.status()).toBe(0x72);
    await host.w8(7, 0xef);
    await host.w8(2, 0x33);
    expect(await host.status()).toBe(0x72);
    dev.drive.vendorStatus = null;
    expect(await host.status()).toBe(0x50);
  });

  it('no-drive reads 0xFF everywhere', async () => {
    const { host } = await opened('no-drive');
    expect(await host.status()).toBe(0xff);
    expect(await host.r8(4)).toBe(0xff);
    expect(await host.xfer([0x20])).toEqual(Uint8Array.of(0x20, 0xff, 0xff));
    expect(await host.block(4)).toEqual(Uint8Array.of(0xff, 0xff, 0xff, 0xff));
  });
});

describe('fault injection', () => {
  it('no-reply queues nothing, for count packets', async () => {
    const { dev } = await opened('liteon-phat');
    dev.inject({ kind: 'no-reply', count: 2 });
    await dev.transferOut(1, Uint8Array.of(0x00));
    await dev.transferOut(1, Uint8Array.of(0x00));
    expect(dev.pending.replies).toBe(0);
    await dev.transferOut(1, Uint8Array.of(0x00));
    expect(dev.pending.replies).toBe(1);
  });

  it('short-reply drops the last byte', async () => {
    const { dev, host } = await opened('liteon-phat');
    dev.inject({ kind: 'short-reply', count: 1 });
    expect(await host.xfer([0x00], 4)).toEqual(Uint8Array.of(0, 0, 1));
    expect(await host.xfer([0x00], 4)).toEqual(Uint8Array.of(0, 0, 1, 0));
  });

  it('stall resolves with status stall', async () => {
    const { dev } = await opened('liteon-phat');
    dev.inject({ kind: 'stall', count: 1 });
    await dev.transferOut(1, Uint8Array.of(0x00));
    const r = await dev.transferIn(1, 4);
    expect(r.status).toBe('stall');
    expect(r.data!.byteLength).toBe(0);
  });

  it('logs packets', async () => {
    const { dev, host } = await opened('liteon-phat');
    await host.xfer([0x00]);
    expect(dev.log.map((e) => e.direction)).toEqual(['out', 'in']);
  });
});

describe('the backend', () => {
  it('lists only granted attached devices and fires events for them', async () => {
    const backend = new SimUsbBackend();
    const a = make('liteon-phat').dev;
    const b = make('benq', 0x8337).dev;
    const events: string[] = [];
    backend.addEventListener('connect', (d) => events.push(`connect ${d.productId.toString(16)}`));
    backend.addEventListener('disconnect', (d) => events.push(`disconnect ${d.productId.toString(16)}`));
    backend.attach(a);
    backend.attach(b, { granted: false });
    expect(events).toEqual(['connect 8333']);
    expect(await backend.getDevices()).toEqual([a]);
    backend.detach(b);
    expect(events).toHaveLength(1);
    backend.detach(a);
    expect(events).toEqual(['connect 8333', 'disconnect 8333']);
    expect(await backend.getDevices()).toEqual([]);
  });

  it('the chooser grants the first matching device, or rejects with NotFoundError', async () => {
    const backend = new SimUsbBackend();
    await expect(backend.requestDevice({ filters: X360USB_FILTERS })).rejects.toMatchObject({
      name: 'NotFoundError',
      message: 'No device selected.',
    });
    const b = make('benq', 0x8337).dev;
    backend.attach(b, { granted: false });
    await expect(backend.requestDevice({ filters: [{ vendorId: 0x1234 }] })).rejects.toMatchObject({
      name: 'NotFoundError',
    });
    expect(await backend.requestDevice({ filters: X360USB_FILTERS })).toBe(b);
    expect(await backend.getDevices()).toEqual([b]);
  });

  it('detach rejects pending transferIns with NotFoundError and closes the device', async () => {
    const backend = new SimUsbBackend();
    const { dev } = make('liteon-phat');
    backend.attach(dev);
    await dev.open();
    await dev.selectConfiguration(1);
    await dev.claimInterface(0);
    const pending = dev.transferIn(1, 4);
    backend.detach(dev);
    await expect(pending).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(dev.opened).toBe(false);
    await expect(dev.transferOut(1, Uint8Array.of(0))).rejects.toMatchObject({ name: 'NotFoundError' });
  });
});

describe('createMockBackend', () => {
  it('builds a PRO with the drive by default', async () => {
    const { backend, adapters } = createMockBackend(new URLSearchParams('mock=samsung'));
    expect(adapters).toHaveLength(1);
    expect(adapters[0]!.productId).toBe(0x8333);
    expect(adapters[0]!.drive.profile.name).toBe('samsung');
    expect(await backend.getDevices()).toEqual(adapters);
  });

  it('builds both adapters, ungranted, with a version', async () => {
    const { backend, adapters } = createMockBackend(
      new URLSearchParams('mock=benq&adapter=both&granted=0&version=3.14'),
    );
    expect(adapters.map((a) => a.productId)).toEqual([0x8333, 0x8337]);
    expect(adapters.every((a) => a.drive.profile.name === 'benq')).toBe(true);
    expect(adapters[1]!.version).toEqual({ major: 3, minor: 14 });
    expect(await backend.getDevices()).toEqual([]);
    expect(await backend.requestDevice({ filters: X360USB_FILTERS })).toBe(adapters[0]);
  });

  it('builds a Bad Ass alone', () => {
    const { adapters } = createMockBackend(new URLSearchParams('mock=hdd&adapter=badass'));
    expect(adapters.map((a) => a.productId)).toEqual([0x8337]);
  });

  it('rejects an unknown profile, naming the valid ones', () => {
    expect(() => createMockBackend(new URLSearchParams('mock=nope'))).toThrow(/liteon-phat.*no-drive/);
    expect(() => createMockBackend(new URLSearchParams('mock=hdd&adapter=x'))).toThrow(/pro, badass, both/);
    expect(() => createMockBackend(new URLSearchParams('mock=hdd&version=x'))).toThrow(/a\.b/);
  });
});

describe('the profiles', () => {
  it('have 28-character identities and 116-byte INQUIRY data', () => {
    for (const name of profileNames()) {
      const p = getProfile(name);
      if (p.kind !== 'atapi') continue;
      expect(p.identity).toHaveLength(28);
      expect(p.inquiry).toHaveLength(116);
      expect(text(p.inquiry!.subarray(8, 36))).toBe(p.identity);
    }
  });
});

describe('the Hitachi profiles', () => {
  const identities: Record<string, string> = {
    hitachi: 'HL-DT-STDVD-ROM GDR3120L0047',
    'hitachi-32': 'HL-DT-STDVD-ROM GDR3120L0032',
    'hitachi-36': 'HL-DT-STDVD-ROM GDR3120L0036',
    'hitachi-40': 'HL-DT-STDVD-ROM GDR3120L0040',
    'hitachi-46': 'HL-DT-STDVD-ROM GDR3120L0046',
    'hitachi-58': 'HL-DT-STDVD-ROM GDR3120L0058',
    'hitachi-59': 'HL-DT-STDVD-ROM GDR3120L0059',
    'hitachi-47-modeb': 'HL-DT-STDVD-ROM GDR3120L0047',
    'hitachi-47-ltplus': 'HL-DT-STDVD-ROM GDR3120L0047',
    'hitachi-32-ltplus': 'HL-DT-STDVD-ROM GDR3120L0032',
    'hitachi-78': 'HL-DT-STDVD-ROM GDR3120L0078',
    'hitachi-79': 'HL-DT-STDVD-ROM GDR3120L0079',
    'hitachi-79-ltplus': 'HL-DT-STDVD-ROM GDR3120L0079',
    'hitachi-79-nokey': 'HL-DT-STDVD-ROM GDR3120L0079',
    'hitachi-79-unlockcd': 'HL-DT-STDVD-ROM GDR3120L0079',
  };
  for (const [name, identity] of Object.entries(identities)) {
    it(`${name} answers INQUIRY with its revision (the control byte 0xC0, as outside Mode B)`, async () => {
      const { host } = await opened(name);
      const r = await host.atapiIn([0x12, 0, 0, 0, 96, 0xc0, 0, 0, 0, 0, 0, 0], 0x200);
      expect(r.status).toBe(0x50);
      expect(text(r.data.subarray(8, 36))).toBe(identity);
    });
  }

  it('a Hitachi in normal mode refuses an INQUIRY without the control byte, and Mode B lifts it', async () => {
    const { host } = await opened('hitachi');
    const plain = await host.atapiIn([0x12, 0, 0, 0, 36, 0, 0, 0, 0, 0, 0, 0], 0x200);
    expect(plain.status).toBe(0x51);
    expect((await host.atapiIn(MODE_B, 0)).status).toBe(0x50);
    expect((await host.atapiIn([0x12, 0, 0, 0, 36, 0, 0, 0, 0, 0, 0, 0], 0x200)).data).toHaveLength(36);
  });

  it('generic-atapi refuses the vendor probes', async () => {
    const { host } = await opened('generic-atapi');
    expect((await host.atapiIn(HITACHI_KEY, 0x200)).status).toBe(0x51);
    expect((await host.atapiIn(MODE_B, 0)).status).toBe(0x51);
  });
});
