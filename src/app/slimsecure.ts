// The Lite-On slims' unlock passwords, secure channel and drive key (phase 11, 11a and 11b), from Form1.h:
// ReadSlimInquiry, ReadSlimInquirySerial, ComputeSlimUnlockPassword(D5S), SendSlimUnlockPassword(D5S),
// ReadDriveBlockSecure, SendSecurePage24Command, ReadSecureModePage, VerifySlimDriveKey (the DG-16D5S's key
// challenge, MODE SELECT and MODE SENSE of page 0x28), DeriveSlimSessionKey, ComputeSlimAuthMac,
// ShiftBlockLeftOneBit, WriteDriveKeySlim2 and SendBlankSlimPassword. Methods are added to Form1 by module
// augmentation, as in keys.ts. The constants and the block routines are in crypto/slim.ts, which the simulated
// drive shares.
//
// Not ported: DeriveAndLogNewDriveKey (no callers in the original).
// Dropped: the CBT hook (SetWindowsHookEx/UnhookWindowsHookEx) that centres each message box, and the clock()
// readings in ReadSecureModePage (computed, never used).

import { AtaContext, AtapiDataIn, AtapiDataOut, InitAtaContext, type Ref } from '../ata/ata';
import { AesDecryptCbcBlock, AesEncryptCbcBlock } from '../crypto/aes';
import {
  computeSlimAuthMac,
  deriveSlimSessionKey,
  SECURE_COMMADORE,
  SECURE_IV,
  SECURE_JUNGLE,
  shiftBlockLeftOneBit,
  SLIM_GENUINE,
  slim2UnlockPassword,
  slimUnlockPassword,
} from '../crypto/slim';
import { Cursors, MessageBoxButtons, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { FormatHexDump } from '../firmware/format';
import { memcmp, memcpy, memset } from '../firmware/mem';
import { sleep } from '../time';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';
import './ports';

declare module './form1' {
  interface Form1 {
    ReadSlimInquiry(): Promise<number>;
    ReadSlimInquirySerial(id: Uint8Array): Promise<number>;
    ComputeSlimUnlockPassword(password: Uint8Array): number;
    ComputeSlimUnlockPasswordD5S(password: Uint8Array): number;
    SendSlimUnlockPassword(password: Uint8Array): Promise<number>;
    SendSlimUnlockPasswordD5S(password: Uint8Array): Promise<number>;
    ReadDriveBlockSecure(a: number, b: number, c: number, out: Uint8Array): Promise<number>;
    SendSecurePage24Command(a: number, b: number, c: number, out: Uint8Array): Promise<number>;
    ReadSecureModePage(a: number, b: number, c: number, out: Uint8Array): Promise<number>;
    VerifySlimDriveKey(key: Uint8Array): Promise<number>;
    DeriveSlimSessionKey(baseKey: Uint8Array, seed: Uint8Array, derived: Uint8Array): number;
    ComputeSlimAuthMac(message: Uint8Array, keys: Uint8Array, mac: Uint8Array): void;
    ShiftBlockLeftOneBit(block: Uint8Array): void;
    WriteDriveKeySlim2(): Promise<void>;
    SendBlankSlimPassword(): Promise<number>;
  }
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected the original reads outside the list. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

/** The `dev` the original derives from the channel's drive: 0 for the master (0xA0), 0x10 for the slave. */
function deviceOf(channel: AtaChannelInfo): number {
  return channel.drive === 0xa0 ? 0 : 0x10;
}

Form1.prototype.ReadSlimInquiry = async function (this: Form1): Promise<number> {
  // ReadSlimInquiry: INQUIRY with page 0xC0 (116 bytes) into the Target slot's inquiry, and the log.
  const done: Ref = { value: 0 };
  const data = new Uint8Array(116);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  InitAtaContext(ctx, port, 0, 1, 10000);
  memset(cdb, 0, 12);
  cdb[0] = 0x12;
  cdb[1] = 0;
  cdb[2] = 0;
  cdb[3] = 0;
  cdb[4] = 116;
  cdb[5] = 0xc0;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 116, 1, ctx)) {
    await MessageBox.Show(
      'Inquiry command returned an Error',
      'Warning',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return 0;
  }
  const formattedText = FormatHexDump(data, 116, 0);
  this.logTextBox.AppendText('\r\n\r\n' + formattedText + '\r\n');
  memcpy(this.slotPointers[2]!.inquiry, data, 116);
  return 1;
};

Form1.prototype.ReadSlimInquirySerial = async function (this: Form1, id: Uint8Array): Promise<number> {
  // ReadSlimInquirySerial: the same INQUIRY; its 20 bytes at 96 (the barcode) into `id`.
  const done: Ref = { value: 0 };
  const data = new Uint8Array(116);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  InitAtaContext(ctx, port, 0, 1, 10000);
  memset(cdb, 0, 12);
  cdb[0] = 0x12;
  cdb[1] = 0;
  cdb[2] = 0;
  cdb[3] = 0;
  cdb[4] = 116;
  cdb[5] = 0xc0;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 116, 1, ctx)) return 0;
  memcpy(id, data.subarray(96), 20);
  return 1;
};

Form1.prototype.ComputeSlimUnlockPassword = function (this: Form1, password: Uint8Array): number {
  // ComputeSlimUnlockPassword: AES (the D4S's key, the fixed IV) of the Target slot's inquiry[96..112].
  memcpy(password, slimUnlockPassword(this.slotPointers[2]!.inquiry.subarray(96)), 16);
  return 1;
};

Form1.prototype.ComputeSlimUnlockPasswordD5S = function (this: Form1, password: Uint8Array): number {
  // ComputeSlimUnlockPasswordD5S: the same with the D5S's key; sixteen spaces (no barcode) are taken as 0xFF.
  memcpy(password, slim2UnlockPassword(this.slotPointers[2]!.inquiry.subarray(96)), 16);
  return 1;
};

/** The two SendSlimUnlockPassword* methods differ in cdb[6] only: 'w' for the D4S, 0 for the D5S. */
async function sendUnlockPassword(form: Form1, password: Uint8Array, cdb6: number): Promise<number> {
  const done: Ref = { value: 0 };
  const cdb = new Uint8Array(12);
  const data = new Uint8Array(16);
  const ctx = new AtaContext();

  if (form.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(form);
  const port = channel.port;
  const dev = deviceOf(channel);
  InitAtaContext(ctx, port, 0, 1, 1000);
  memset(data, 0, 16);
  memcpy(data, password, 16);
  memset(cdb, 0, 12);
  cdb[0] = 0xfd;
  cdb[1] = 0x0f;
  cdb[2] = 0x50; // 'P'
  cdb[3] = 0x4c; // 'L'
  cdb[4] = 0x44; // 'D'
  cdb[5] = 0x53; // 'S'
  cdb[6] = cdb6;
  cdb[7] = 0;
  cdb[8] = 16;
  form.logTextBox.AppendText('Sending Password to Drive on port ' + form.keyPortAddressLabel.Text + '\r\n');
  if (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 16, 1, ctx)) {
    await MessageBox.Show(
      'Slim-Un-Lock command returned an Error',
      'Warning',
      MessageBoxButtons.OK,
      MessageBoxIcon.Information,
    );
    return 0;
  }
  form.logTextBox.AppendText('Done!' + '\r\n');
  return 1;
}

Form1.prototype.SendSlimUnlockPassword = async function (this: Form1, password: Uint8Array): Promise<number> {
  // SendSlimUnlockPassword: FD 0F 'PLDS' 'w', the 16-byte password out.
  return sendUnlockPassword(this, password, 0x77);
};

Form1.prototype.SendSlimUnlockPasswordD5S = async function (
  this: Form1,
  password: Uint8Array,
): Promise<number> {
  // SendSlimUnlockPasswordD5S: FD 0F 'PLDS' 0, the 16-byte password out.
  return sendUnlockPassword(this, password, 0);
};

// -------------------------------------------------------------------------------------------------
// The secure channel: MODE SELECT (10) of a 58-byte page (the page in byte 8, 48 in byte 9) whose three 16-byte
// blocks are AES-CBC (one block each, the previous ciphertext as IV) under JungleFlasher's own constant, then
// MODE SENSE (10) of a page, whose answer decrypts to the same constant and 16 bytes of data.

/**
 * What ReadDriveBlockSecure, SendSecurePage24Command and ReadSecureModePage share after the packet is built:
 * stage 1 (the MODE SELECT, twice if the first fails), Sleep(1), command 88 for the second channel of a Bad
 * Ass, stage 2 (the MODE SENSE of `readPage`, twice) and the five decryptions. Returns the 80 plain bytes
 * (the data at 64), or null after a stage failed (logged, cursor restored: the callers return 0).
 * `copyBefore` is SendSecurePage24Command's: it copies the data out before it checks the constant.
 */
async function secureExchange(
  form: Form1,
  packet: Uint8Array,
  readPage: number,
  copyBefore?: Uint8Array,
): Promise<Uint8Array | null> {
  const done: Ref = { value: 0 };
  const plain = new Uint8Array(80);
  const resp = new Uint8Array(58);
  const req = new Uint8Array(58);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();
  const zero = new Uint8Array(16);
  const ff = new Uint8Array(16).fill(0xff);
  const jungle = SECURE_JUNGLE;
  const iv = SECURE_IV;

  const channel = selectedChannel(form);
  const dev = deviceOf(channel);
  InitAtaContext(ctx, channel.port, 0, 1, 10000);
  memset(cdb, 0, 12);
  memcpy(req, packet, 58);
  cdb[0] = 0x55;
  cdb[8] = 58;
  if (
    (await AtapiDataOut(cdb, 12, dev, 0x200, req, done, 58, 1, ctx)) &&
    (await AtapiDataOut(cdb, 12, dev, 0x200, req, done, 58, 1, ctx))
  ) {
    form.logTextBox.AppendText('\r\n' + 'Stage 1 failed' + '\r\n');
    form.Cursor = Cursors.Arrow;
    return null;
  }
  await sleep(1);
  if (channel.port === 0 && channel.secondary === 1) await form.SendX360UsbCommand(88);
  memset(resp, 0, 58);
  memset(cdb, 0, 12);
  cdb[0] = 0x5a;
  cdb[2] = readPage;
  cdb[8] = 58;
  if (
    (await AtapiDataIn(cdb, 12, dev, 0x200, resp, done, 58, 1, ctx)) &&
    (await AtapiDataIn(cdb, 12, dev, 0x200, resp, done, 58, 1, ctx))
  ) {
    form.logTextBox.AppendText('\r\n' + 'Stage 2 failed' + '\r\n');
    form.Cursor = Cursors.Arrow;
    return null;
  }
  AesDecryptCbcBlock(jungle, iv, resp.subarray(10), plain);
  AesDecryptCbcBlock(jungle, resp.subarray(10), resp.subarray(26), plain.subarray(16));
  AesDecryptCbcBlock(jungle, resp.subarray(26), resp.subarray(42), plain.subarray(32));
  AesDecryptCbcBlock(jungle, ff, plain.subarray(16), plain.subarray(48));
  AesDecryptCbcBlock(jungle, zero, plain.subarray(48), plain.subarray(64));
  if (copyBefore) memcpy(copyBefore, plain.subarray(64), 16);
  return plain;
}

/** The three encrypted blocks every secure packet carries at 10, 26 and 42, under JungleFlasher's constant. */
function encryptSecureBlocks(packet: Uint8Array, cmd: Uint8Array): void {
  const zero = new Uint8Array(16);
  AesEncryptCbcBlock(SECURE_JUNGLE, SECURE_IV, SECURE_JUNGLE, packet.subarray(10));
  AesEncryptCbcBlock(SECURE_JUNGLE, packet.subarray(10), zero, packet.subarray(26));
  AesEncryptCbcBlock(SECURE_JUNGLE, packet.subarray(26), cmd, packet.subarray(42));
}

Form1.prototype.ReadDriveBlockSecure = async function (
  this: Form1,
  a: number,
  b: number,
  c: number,
  out: Uint8Array,
): Promise<number> {
  // ReadDriveBlockSecure: 16 bytes of the drive's secure area (a: the area, b: its sector, c: the offset in it),
  // by page 0x21's command 4 with length 16, read back from page 0x21.
  const cmd = Uint8Array.of(4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0, 0);
  const packet = new Uint8Array(64);
  packet[1] = 56;
  packet[8] = 33;
  packet[9] = 48;
  cmd[5] = a;
  cmd[6] = b;
  cmd[7] = c;
  if (this.ioPortComboBox.Items.Count === 0) return 0;
  encryptSecureBlocks(packet, cmd);
  const plain = await secureExchange(this, packet, 0x21);
  if (plain === null) return 0;
  if (memcmp(plain, SECURE_JUNGLE, 16) === 0) {
    memcpy(out, plain.subarray(64), 16);
    return 1;
  }
  return 0;
};

Form1.prototype.SendSecurePage24Command = async function (
  this: Form1,
  a: number,
  b: number,
  c: number,
  out: Uint8Array,
): Promise<number> {
  // SendSecurePage24Command: page 0x24's command (13: 16, 14: 1), answered on page 0x21; `out` gets the
  // answer's 16 bytes whether or not it checks out.
  const cmd = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 16, 1, 0);
  const packet = new Uint8Array(64);
  packet[1] = 56;
  packet[8] = 36;
  packet[9] = 48;
  cmd[5] = a;
  cmd[6] = b;
  cmd[7] = c;
  if (this.ioPortComboBox.Items.Count === 0) return 0;
  encryptSecureBlocks(packet, cmd);
  const plain = await secureExchange(this, packet, 0x21, out);
  if (plain === null) return 0;
  if (memcmp(plain, SECURE_JUNGLE, 16) === 0) {
    memcpy(out, plain.subarray(64), 16);
    return 1;
  }
  return 0;
};

Form1.prototype.ReadSecureModePage = async function (
  this: Form1,
  a: number,
  b: number,
  c: number,
  out: Uint8Array,
): Promise<number> {
  // ReadSecureModePage: the page `a` (0x23: the drive's hashes) with b and c in the command (13 and 14), by a
  // MODE SELECT with the page in byte 8 and a MODE SENSE of it.
  const cmd = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 1, 0);
  const packet = new Uint8Array(64);
  packet[1] = 56;
  packet[8] = a;
  packet[9] = 48;
  cmd[14] = c;
  cmd[13] = b;
  // The original also sets packet[55] and packet[56] to b and c, and the command's encryption overwrites them.
  if (this.ioPortComboBox.Items.Count === 0) return 0;
  encryptSecureBlocks(packet, cmd);
  const plain = await secureExchange(this, packet, a);
  if (plain === null) return 0;
  if (memcmp(plain, SECURE_JUNGLE, 16) === 0) {
    memcpy(out, plain.subarray(64), 16);
    return 1;
  }
  return 0;
};

// -------------------------------------------------------------------------------------------------
// The DG-16D5S's key challenge

Form1.prototype.VerifySlimDriveKey = async function (this: Form1, key: Uint8Array): Promise<number> {
  // VerifySlimDriveKey: MODE SELECT (74 bytes, page 0x28): the constants encrypted with a session key derived
  // from the drive key and the IV, then a MAC over them, then MODE SENSE of the page; a drive that holds the key
  // answers with blocks that decrypt, under JungleFlasher's own constant, to zero and the second constant.
  const done: Ref = { value: 0 };
  const resp = new Uint8Array(58);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();
  const commadore = SECURE_COMMADORE;
  const jungle = SECURE_JUNGLE;
  const iv = SECURE_IV;
  const plain = new Uint8Array(16);
  const zero = new Uint8Array(16);
  const session = new Uint8Array(16);
  const mac = new Uint8Array(16);
  const ivCopy = new Uint8Array(16);
  const req = new Uint8Array(76);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  InitAtaContext(ctx, port, 0, 1, 10000);
  this.Cursor = Cursors.WaitCursor;
  req[8] = 0x28; // the page
  req[9] = 64;
  memcpy(ivCopy, iv, 16);
  this.DeriveSlimSessionKey(key, ivCopy, session);
  AesEncryptCbcBlock(session, iv, jungle, req.subarray(10));
  AesEncryptCbcBlock(session, req.subarray(10), commadore, req.subarray(26));
  memcpy(req.subarray(42), iv, 16);
  this.ComputeSlimAuthMac(SLIM_GENUINE, req.subarray(10), mac);
  this.DeriveSlimSessionKey(session, mac, req.subarray(58));
  memset(cdb, 0, 12);
  cdb[0] = 0x55;
  cdb[8] = 74;
  if (
    (await AtapiDataOut(cdb, 12, dev, 0x200, req, done, 74, 1, ctx)) &&
    (await AtapiDataOut(cdb, 12, dev, 0x200, req, done, 74, 1, ctx))
  ) {
    this.logTextBox.AppendText('\r\n' + 'Stage 1 failed' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  memset(resp, 0, 58);
  memset(cdb, 0, 12);
  cdb[0] = 0x5a;
  cdb[2] = 0x28;
  cdb[8] = 58;
  if (
    (await AtapiDataIn(cdb, 12, dev, 0x200, resp, done, 58, 1, ctx)) &&
    (await AtapiDataIn(cdb, 12, dev, 0x200, resp, done, 58, 1, ctx))
  ) {
    this.logTextBox.AppendText('\r\n' + 'Stage 2 failed' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  AesDecryptCbcBlock(jungle, iv, resp.subarray(10), plain);
  if (memcmp(zero, plain, 16)) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  AesDecryptCbcBlock(jungle, resp.subarray(10), resp.subarray(26), plain);
  if (memcmp(commadore, plain, 16)) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  this.Cursor = Cursors.Arrow;
  return 1;
};

Form1.prototype.DeriveSlimSessionKey = function (
  this: Form1,
  baseKey: Uint8Array,
  seed: Uint8Array,
  derived: Uint8Array,
): number {
  // DeriveSlimSessionKey (crypto/slim.ts): the seed is shifted away, as in the original.
  return deriveSlimSessionKey(baseKey, seed, derived);
};

Form1.prototype.ComputeSlimAuthMac = function (
  this: Form1,
  message: Uint8Array,
  keys: Uint8Array,
  mac: Uint8Array,
): void {
  // ComputeSlimAuthMac (crypto/slim.ts)
  computeSlimAuthMac(message, keys, mac);
};

Form1.prototype.ShiftBlockLeftOneBit = function (this: Form1, block: Uint8Array): void {
  // ShiftBlockLeftOneBit (crypto/slim.ts)
  shiftBlockLeftOneBit(block);
};

Form1.prototype.WriteDriveKeySlim2 = async function (this: Form1): Promise<void> {
  // WriteDriveKeySlim2: MODE SELECT (10) of a 26-byte page (0xAB, 0x10) with the Source's key at 10.
  const done: Ref = { value: 0 };
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();
  const page = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0xab, 0x10, ...new Array<number>(16).fill(0xff));
  const data = new Uint8Array(26);

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  InitAtaContext(ctx, port, 0, 1, 1000);
  memcpy(data, page, 26);
  memset(cdb, 0, 12);
  cdb[0] = 0x55;
  cdb[8] = 26;
  memcpy(data.subarray(10), this.slotPointers[1]!.key, 16);
  if (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 26, 1, ctx)) {
    await MessageBox.Show('Failed at Stage 1', 'Set Drive Key', MessageBoxButtons.OK, MessageBoxIcon.Hand);
    return;
  }
  if (channel.port === 0 && channel.secondary === 1) await this.SendX360UsbCommand(88);
  this.logTextBox.AppendText('Stage 1, Complete!' + '\r\n' + 'Done!' + '\r\n');
};

Form1.prototype.SendBlankSlimPassword = async function (this: Form1): Promise<number> {
  // SendBlankSlimPassword (Ctrl+Shift+F9): the unlock packet with an all-zero password; nothing is logged.
  const done: Ref = { value: 0 };
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();
  const data = new Uint8Array(16);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  this.Cursor = Cursors.WaitCursor;
  InitAtaContext(ctx, port, 0, 1, 10000);
  memset(cdb, 0, 12);
  cdb[0] = 0xfd;
  cdb[1] = 0x0f;
  cdb[2] = 0x50;
  cdb[3] = 0x4c;
  cdb[4] = 0x44;
  cdb[5] = 0x53;
  cdb[6] = 0x77; // 'w'
  cdb[7] = 0;
  cdb[8] = 16;
  cdb[9] = 0;
  cdb[10] = 0;
  cdb[11] = 0;
  if (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 16, 1, ctx)) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  this.Cursor = Cursors.Arrow;
  return 1;
};
