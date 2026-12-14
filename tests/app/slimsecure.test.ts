// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep, and a real clock.
vi.mock('../../src/time', () => ({
  sleep: () => Promise.resolve(),
  timeGetTime: () => performance.now(),
}));

import { Form1 } from '../../src/app/index';
import { slim2UnlockPassword, slimUnlockPassword } from '../../src/crypto/slim';
import type { SimX360Device } from '../../src/usb/sim';
import { SIM_OTHER_SLIM_KEY, SIM_SLIM2_KEY, SIM_SLIM_KEY } from '../../src/usb/sim/slimsecure';
import type { SimSlimSecure } from '../../src/usb/sim/slimsecure';
import { startForm } from './helpers';

afterEach(() => {
  vi.restoreAllMocks();
});

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** The drive's own state, for the tests to read. */
async function start(
  profile: string,
): Promise<{ form: Form1; sim: SimSlimSecure; boxes: { text: string; caption: string }[] }> {
  const { form, mock, boxes } = await startForm(`mock=${profile}`);
  const sim = (mock.adapters[0] as SimX360Device).drive.slimSecure!;
  expect(sim).toBeTruthy();
  form.logTextBox.Text = '';
  return { form, sim, boxes };
}

describe('ReadSlimInquiry, ReadSlimInquirySerial', () => {
  it("ReadSlimInquiry puts INQUIRY's 116 bytes in slot 2 and the hex dump in the log", async () => {
    const { form } = await start('liteon-slim');
    expect(await form.ReadSlimInquiry()).toBe(1);
    const inquiry = form.slotPointers[2]!.inquiry;
    expect(String.fromCharCode(...inquiry.subarray(96, 113))).toBe('SYNTHETICSLIM0000');
    expect(String.fromCharCode(...inquiry.subarray(8, 36))).toBe('PLDS    DG-16D4S        9504');
    expect(form.logTextBox.Text.startsWith('\r\n\r\n0000: 05 80 00 32 5B ')).toBe(true);
    expect(form.logTextBox.Text.endsWith('\r\n')).toBe(true);
  });

  it('ReadSlimInquirySerial copies the 20 bytes at 96 (the barcode) and logs nothing', async () => {
    const { form } = await start('liteon-slim');
    const id = new Uint8Array(20);
    expect(await form.ReadSlimInquirySerial(id)).toBe(1);
    expect(String.fromCharCode(...id)).toBe('SYNTHETICSLIM0000   ');
    expect(form.logTextBox.Text).toBe('');
  });

  it('are 0 with no port in the list', async () => {
    const form = new Form1();
    expect(await form.ReadSlimInquiry()).toBe(0);
    expect(await form.ReadSlimInquirySerial(new Uint8Array(20))).toBe(0);
  });
});

describe('the unlock passwords', () => {
  it("ComputeSlimUnlockPassword is the drive's own: the sim computes it from its INQUIRY", async () => {
    const { form, sim } = await start('liteon-slim');
    await form.ReadSlimInquiry();
    const password = new Uint8Array(16);
    expect(form.ComputeSlimUnlockPassword(password)).toBe(1);
    expect(same(password, sim.expectedPassword(form.slotPointers[2]!.inquiry))).toBe(true);
    expect(same(password, slimUnlockPassword(form.slotPointers[2]!.inquiry.subarray(96)))).toBe(true);
  });

  it("ComputeSlimUnlockPasswordD5S is the D5S drive's; a blank barcode is taken as 0xFF bytes", async () => {
    const { form, sim } = await start('liteon-slim2');
    await form.ReadSlimInquiry();
    const password = new Uint8Array(16);
    expect(form.ComputeSlimUnlockPasswordD5S(password)).toBe(1);
    expect(same(password, sim.expectedPassword(form.slotPointers[2]!.inquiry))).toBe(true);

    const blank = await start('liteon-slim2-nobarcode');
    await blank.form.ReadSlimInquiry();
    expect(blank.form.slotPointers[2]!.inquiry.subarray(96, 112).every((b) => b === 0x20)).toBe(true);
    const blankPassword = new Uint8Array(16);
    blank.form.ComputeSlimUnlockPasswordD5S(blankPassword);
    expect(same(blankPassword, blank.sim.expectedPassword(blank.form.slotPointers[2]!.inquiry))).toBe(true);
    expect(same(blankPassword, slim2UnlockPassword(new Uint8Array(16).fill(0xff)))).toBe(true);
    // a drive with a barcode gets another password
    expect(same(blankPassword, password)).toBe(false);
  });

  it('SendSlimUnlockPassword: the drive accepts the right password and is unlocked', async () => {
    const { form, sim, boxes } = await start('liteon-slim');
    await form.ReadSlimInquiry();
    form.logTextBox.Text = '';
    const password = new Uint8Array(16);
    form.ComputeSlimUnlockPassword(password);
    expect(sim.unlocked).toBe(false);
    expect(await form.SendSlimUnlockPassword(password)).toBe(1);
    expect(form.logTextBox.Text).toBe(
      'Sending Password to Drive on port ' + form.keyPortAddressLabel.Text + '\r\nDone!\r\n',
    );
    expect(sim.unlocked).toBe(true);
    expect(sim.passwordsAccepted).toBe(1);
    expect(boxes).toEqual([]);
  });

  it('SendSlimUnlockPassword: a wrong password leaves the drive locked, and the host cannot tell', async () => {
    const { form, sim, boxes } = await start('liteon-slim');
    await form.ReadSlimInquiry();
    form.logTextBox.Text = '';
    const password = new Uint8Array(16).fill(0x11);
    // PioDataOut returns 0 once the last byte is sent, whatever the drive's status then says.
    expect(await form.SendSlimUnlockPassword(password)).toBe(1);
    expect(form.logTextBox.Text).toBe(
      'Sending Password to Drive on port ' + form.keyPortAddressLabel.Text + '\r\nDone!\r\n',
    );
    expect(boxes).toEqual([]);
    expect(sim.unlocked).toBe(false);
    expect(sim.passwordsRefused).toBe(1);
  });

  it('a wrong password locks the drive again; a power cycle does too', async () => {
    const { form, sim } = await start('liteon-slim');
    await form.ReadSlimInquiry();
    const password = new Uint8Array(16);
    form.ComputeSlimUnlockPassword(password);
    await form.SendSlimUnlockPassword(password);
    expect(sim.unlocked).toBe(true);
    await form.SendSlimUnlockPassword(new Uint8Array(16).fill(0x22));
    expect(sim.unlocked).toBe(false);
    await form.SendSlimUnlockPassword(password);
    expect(sim.unlocked).toBe(true);
    sim.powerCycle();
    expect(sim.unlocked).toBe(false);
  });

  it('SendSlimUnlockPasswordD5S: the DG-16D5S takes its password (byte 6 of the packet is 0)', async () => {
    const { form, sim, boxes } = await start('liteon-slim2');
    await form.ReadSlimInquiry();
    form.logTextBox.Text = '';
    const password = new Uint8Array(16);
    form.ComputeSlimUnlockPasswordD5S(password);
    expect(await form.SendSlimUnlockPasswordD5S(password)).toBe(1);
    expect(form.logTextBox.Text).toBe(
      'Sending Password to Drive on port ' + form.keyPortAddressLabel.Text + '\r\nDone!\r\n',
    );
    expect(sim.unlocked).toBe(true);
    expect(boxes).toEqual([]);
  });

  it("the other model's packet is refused by the drive, with the original's message box", async () => {
    const d5s = await start('liteon-slim2');
    await d5s.form.ReadSlimInquiry();
    const password = new Uint8Array(16);
    d5s.form.ComputeSlimUnlockPasswordD5S(password);
    expect(await d5s.form.SendSlimUnlockPassword(password)).toBe(0);
    expect(d5s.sim.unlocked).toBe(false);
    expect(d5s.boxes).toEqual([{ text: 'Slim-Un-Lock command returned an Error', caption: 'Warning' }]);

    const d4s = await start('liteon-slim');
    await d4s.form.ReadSlimInquiry();
    d4s.form.ComputeSlimUnlockPassword(password);
    expect(await d4s.form.SendSlimUnlockPasswordD5S(password)).toBe(0);
    expect(d4s.sim.unlocked).toBe(false);
  });

  it('the D5S without a barcode unlocks with the 0xFF-based password', async () => {
    const { form, sim } = await start('liteon-slim2-nobarcode');
    await form.ReadSlimInquiry();
    const password = new Uint8Array(16);
    form.ComputeSlimUnlockPasswordD5S(password);
    expect(await form.SendSlimUnlockPasswordD5S(password)).toBe(1);
    expect(sim.unlocked).toBe(true);
  });

  it("SendBlankSlimPassword sends zeros without a word; the sim locks the drive (sim's choice)", async () => {
    const { form, sim, boxes } = await start('liteon-slim');
    await form.ReadSlimInquiry();
    const password = new Uint8Array(16);
    form.ComputeSlimUnlockPassword(password);
    await form.SendSlimUnlockPassword(password);
    expect(sim.unlocked).toBe(true);
    form.logTextBox.Text = '';
    expect(await form.SendBlankSlimPassword()).toBe(1);
    expect(form.logTextBox.Text).toBe('');
    expect(boxes).toEqual([]);
    expect(form.Cursor).toBe('default');
    expect(sim.unlocked).toBe(false);
    expect(sim.passwordsRefused).toBe(1);
  });

  it('SendBlankSlimPassword and the senders are 0 with no port in the list', async () => {
    const form = new Form1();
    expect(await form.SendBlankSlimPassword()).toBe(0);
    expect(await form.SendSlimUnlockPassword(new Uint8Array(16))).toBe(0);
    expect(await form.SendSlimUnlockPasswordD5S(new Uint8Array(16))).toBe(0);
  });
});

describe('the secure channel', () => {
  it('ReadDriveBlockSecure returns the 16 bytes the drive gives for the area, sector and offset', async () => {
    const { form, sim } = await start('liteon-slim');
    const out = new Uint8Array(16);
    expect(await form.ReadDriveBlockSecure(3, 9, 0x40, out)).toBe(1);
    expect(same(out, sim.blockSource(3, 9, 0x40))).toBe(true);
    expect(sim.secureLog).toEqual([{ page: 0x21, a: 3, b: 9, c: 0x40 }]);
    const other = new Uint8Array(16);
    expect(await form.ReadDriveBlockSecure(0, 5, 0x10, other)).toBe(1);
    expect(same(other, out)).toBe(false);
    expect(form.logTextBox.Text).toBe('');
  });

  it('ReadDriveBlockSecure reads whatever the drive holds there', async () => {
    const { form, sim } = await start('liteon-slim2');
    const synthetic = Uint8Array.from({ length: 16 }, (_, i) => 0x90 + i);
    sim.blockSource = () => synthetic;
    const out = new Uint8Array(16);
    expect(await form.ReadDriveBlockSecure(2, 0xb4, 0x60, out)).toBe(1);
    expect(same(out, synthetic)).toBe(true);
    // a sector's 16 blocks, as ExtractSlimKey reads them
    for (let i = 0; i < 0x100; i += 16) expect(await form.ReadDriveBlockSecure(0, 3, i, out)).toBe(1);
    expect(sim.secureLog.length).toBe(17);
  });

  it('SendSecurePage24Command is answered (16 zero bytes), and the drive notes it', async () => {
    const { form, sim } = await start('liteon-slim');
    const out = new Uint8Array(16).fill(0x77);
    expect(await form.SendSecurePage24Command(0, 0, 0, out)).toBe(1);
    expect(out.every((b) => b === 0)).toBe(true);
    expect(sim.page24Sent).toBe(true);
    expect(sim.secureLog).toEqual([{ page: 0x24, a: 0, b: 0, c: 0 }]);
  });

  it("ReadSecureModePage 0x23 returns the drive's hash number c", async () => {
    const { form, sim } = await start('liteon-slim');
    const hashes = new Uint8Array(256);
    for (let i = 0; i < 16; i++)
      expect(await form.ReadSecureModePage(0x23, 16, i, hashes.subarray(i * 16))).toBe(1);
    for (let i = 0; i < 16; i++) expect(same(hashes.slice(i * 16, i * 16 + 16), sim.hash(i))).toBe(true);
    expect(same(sim.hash(0), sim.hash(1))).toBe(false);
  });

  it('logs "Stage 1 failed" when the drive answers neither MODE SELECT', async () => {
    const { form, mock } = await startForm('mock=generic-atapi');
    void mock;
    form.logTextBox.Text = '';
    const out = new Uint8Array(16);
    expect(await form.ReadDriveBlockSecure(0, 0, 0, out)).toBe(0);
    expect(form.logTextBox.Text).toBe('\r\nStage 1 failed\r\n');
    expect(form.Cursor).toBe('default');
    form.logTextBox.Text = '';
    expect(await form.SendSecurePage24Command(0, 0, 0, out)).toBe(0);
    expect(form.logTextBox.Text).toBe('\r\nStage 1 failed\r\n');
    form.logTextBox.Text = '';
    expect(await form.ReadSecureModePage(0x23, 16, 0, out)).toBe(0);
    expect(form.logTextBox.Text).toBe('\r\nStage 1 failed\r\n');
  });

  it('logs "Stage 2 failed" when the drive takes the MODE SELECT and not the MODE SENSE (a phat)', async () => {
    const { form } = await startForm('mock=liteon-phat');
    form.logTextBox.Text = '';
    const out = new Uint8Array(16);
    expect(await form.ReadDriveBlockSecure(0, 0, 0, out)).toBe(0);
    expect(form.logTextBox.Text).toBe('\r\nStage 2 failed\r\n');
  });
});

describe('the drive key', () => {
  it("VerifySlimDriveKey accepts the DG-16D5S's key and refuses another, without a word", async () => {
    const { form } = await start('liteon-slim2');
    expect(await form.VerifySlimDriveKey(SIM_SLIM2_KEY)).toBe(1);
    expect(await form.VerifySlimDriveKey(SIM_OTHER_SLIM_KEY)).toBe(0);
    expect(form.logTextBox.Text).toBe('');
    expect(form.Cursor).toBe('default');
  });

  it("VerifyDriveKey takes the DG-16D5S's path when the key panel names that model", async () => {
    const { form } = await start('liteon-slim2');
    const slim = vi.spyOn(form, 'VerifySlimDriveKey');
    const phat = vi.spyOn(form, 'VerifyPhatDriveKey');
    form.keyDriveModelLabel.Text = 'DG-16D5S        ';
    expect(await form.VerifyDriveKey(SIM_SLIM2_KEY)).toBe(1);
    expect(await form.VerifyDriveKey(SIM_OTHER_SLIM_KEY)).toBe(0);
    expect(slim).toHaveBeenCalledTimes(2);
    expect(phat).not.toHaveBeenCalled();
  });

  it("the DG-16D4S is verified by the phat's challenge (VerifyDriveKey sends it there)", async () => {
    const { form } = await start('liteon-slim');
    form.keyDriveModelLabel.Text = 'DG-16D4S        ';
    expect(await form.VerifyDriveKey(SIM_SLIM_KEY)).toBe(1);
    expect(await form.VerifyDriveKey(SIM_OTHER_SLIM_KEY)).toBe(0);
  });

  it('VerifySlimDriveKey logs "Stage 1 failed" when the drive takes no MODE SELECT', async () => {
    const { form } = await startForm('mock=generic-atapi');
    form.logTextBox.Text = '';
    expect(await form.VerifySlimDriveKey(SIM_SLIM2_KEY)).toBe(0);
    expect(form.logTextBox.Text).toBe('\r\nStage 1 failed\r\n');
  });

  it('VerifySlimDriveKey logs "Stage 2 failed" when the drive does not answer page 0x28 (a phat)', async () => {
    const { form } = await startForm('mock=liteon-phat');
    form.logTextBox.Text = '';
    expect(await form.VerifySlimDriveKey(SIM_SLIM2_KEY)).toBe(0);
    expect(form.logTextBox.Text).toBe('\r\nStage 2 failed\r\n');
  });

  it("WriteDriveKeySlim2 writes the Source's key: the drive then verifies it and not the old one", async () => {
    const { form, sim, boxes } = await start('liteon-slim2');
    form.slotPointers[1]!.key.set(SIM_OTHER_SLIM_KEY);
    await form.WriteDriveKeySlim2();
    expect(form.logTextBox.Text).toBe('Stage 1, Complete!\r\nDone!\r\n');
    expect(boxes).toEqual([]);
    expect(same(sim.key, SIM_OTHER_SLIM_KEY)).toBe(true);
    expect(await form.VerifySlimDriveKey(SIM_OTHER_SLIM_KEY)).toBe(1);
    expect(await form.VerifySlimDriveKey(SIM_SLIM2_KEY)).toBe(0);
  });

  it('WriteDriveKey picks WriteDriveKeySlim2 for a DG-16D5S', async () => {
    const { form, sim } = await start('liteon-slim2');
    form.slotPointers[1]!.key.set(SIM_OTHER_SLIM_KEY);
    form.keyDriveModelLabel.Text = 'DG-16D5S        ';
    await form.WriteDriveKey();
    expect(form.logTextBox.Text).toBe('Stage 1, Complete!\r\nDone!\r\n');
    expect(same(sim.key, SIM_OTHER_SLIM_KEY)).toBe(true);
  });

  it('WriteDriveKeySlim2 shows "Failed at Stage 1" when the drive takes no MODE SELECT', async () => {
    const { form, boxes } = await startForm('mock=generic-atapi');
    form.logTextBox.Text = '';
    await form.WriteDriveKeySlim2();
    expect(boxes).toEqual([{ text: 'Failed at Stage 1', caption: 'Set Drive Key' }]);
    expect(form.logTextBox.Text).toBe('');
  });
});

describe('ShiftBlockLeftOneBit, DeriveSlimSessionKey, ComputeSlimAuthMac', () => {
  it('shifts the 16 bytes left as one number, byte 0 the most significant', () => {
    const form = new Form1();
    const block = new Uint8Array(16);
    block[1] = 0x80;
    block[15] = 0x81;
    form.ShiftBlockLeftOneBit(block);
    expect(Array.from(block)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]);
  });

  it('DeriveSlimSessionKey is deterministic, depends on both inputs and consumes the seed', () => {
    const form = new Form1();
    const base = Uint8Array.from({ length: 16 }, (_, i) => 0x30 + i);
    const seedOf = (n: number): Uint8Array => Uint8Array.from({ length: 16 }, (_, i) => n + i);
    const a = new Uint8Array(16);
    const b = new Uint8Array(16);
    const c = new Uint8Array(16);
    const d = new Uint8Array(16);
    const seed = seedOf(1);
    expect(form.DeriveSlimSessionKey(base, seed, a)).toBe(1);
    expect(seed.every((x) => x === 0)).toBe(true);
    form.DeriveSlimSessionKey(base, seedOf(1), b);
    form.DeriveSlimSessionKey(base, seedOf(2), c);
    form.DeriveSlimSessionKey(seedOf(9), seedOf(1), d);
    expect(same(a, b)).toBe(true);
    expect(same(a, c)).toBe(false);
    expect(same(a, d)).toBe(false);
    expect(same(a, base)).toBe(false);
  });

  it('ComputeSlimAuthMac depends on the message and on both keys', () => {
    const form = new Form1();
    const keys = Uint8Array.from({ length: 32 }, (_, i) => i * 3);
    const msg = Uint8Array.from({ length: 16 }, (_, i) => 0x40 + i);
    const mac = new Uint8Array(16);
    const mac2 = new Uint8Array(16);
    const mac3 = new Uint8Array(16);
    const mac4 = new Uint8Array(16);
    form.ComputeSlimAuthMac(msg, keys, mac);
    form.ComputeSlimAuthMac(msg, keys, mac2);
    const keys2 = keys.slice();
    keys2[20] = keys2[20]! ^ 1;
    form.ComputeSlimAuthMac(msg, keys2, mac3);
    const keys3 = keys.slice();
    keys3[2] = keys3[2]! ^ 1;
    form.ComputeSlimAuthMac(msg, keys3, mac4);
    expect(same(mac, mac2)).toBe(true);
    expect(same(mac, mac3)).toBe(false);
    expect(same(mac, mac4)).toBe(false);
  });
});
