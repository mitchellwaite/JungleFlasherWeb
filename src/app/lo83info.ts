// The LO83info and Import Key File buttons of the DVDKey 32 tab (phase 4f): the Lite-On 83 version 1's drive key
// from the 112 bytes its firmware gives to an ATAPI FD 0E 'BENQ' read after the 0x300-packet A8 sequence, or from a
// 304-byte LO83info .key file, and the Dummy.bin built from the file. Methods are added to Form1 (form1.ts) by
// module augmentation, as in ports.ts.
//
// What a browser changes:
// - Import Key File's open dialog is the browser's open picker (files.ts): where the original shows the dialog's
//   FileName (a full path) in "Can't open file" the box has the picked file's name, the only part a page is given.
//   fopen, fseek, ftell and fread are one read of the picked file; a file that can't be read is the "Can't open
//   file" box, a size other than 0x130 is the 304-byte box, as in the original. Cancel is a null result.
// - The registry value Nforce590 is read through src/storage/registry.ts, which keeps the same key and value.
// - JungleFlasherWeb change (the user's decision, 2026-12-12; docs/PLAN.md, bug 24, measured on the hardware): the
//   original sends its 0x300 A8 commands whatever the drive's state and ignores each result. With the drive still
//   off (the no-kit box's OK clicked before powering it on) the adapter takes about 617 ms over each A8 and echoes
//   it anyway, so the loop runs for 8 minutes; A8s sent while the drive starts up left it unable to answer until
//   it was power-cycled; and the DEVICE RESET's wait for BSY to clear has no limit. Now the reset wait gives up
//   after 10 s; the A8s, and after the second box (or the kit's tray moves) the FD reads, wait up to 5 s for the
//   drive to clear BSY ("Drive not ready after N seconds! Is the drive powered on?"), and so does each FD read after
//   one that failed slowly (each of the original's 256 waits 10 s for a drive that is off: 43 minutes); an A8
//   that fails or takes over 500 ms ends the read ("A8 command N of 768 failed! Is the drive powered on?");
//   RunLo83InfoExtraction then logs "LO83info extraction Failed!" as for any failed read.
// - Dropped: the CBT hook that centres each message box (SetWindowsHookEx, UnhookWindowsHookEx), and the
//   Marshal::StringToHGlobalAnsi and Path::GetFullPath of the file's name.
// - Not ported: ReadLo83InfoKeysNforce590 (RunLo83InfoExtraction's branch for the registry value Nforce590). It is
//   the variant for a PC SATA controller (docs/PLAN.md, phase 9), and nothing in JungleFlasher sets the value: only
//   a hand-made registry entry selects it. The branch is where the original has it and ends as the original does
//   when its read fails, so a hand-set value can never run an unported path.
//
// The drive's key is shown on the form as the original does ("Extracted drive key ..."); nothing here prints it
// anywhere else.

import {
  AtaContext,
  AtapiDataIn,
  InitAtaContext,
  ReadReg8,
  WriteReg16,
  WriteReg8,
  type Ref,
} from '../ata/ata';
import { rijndaelDecrypt, rijndaelKeySetupDec } from '../crypto/aes';
import { Application, CheckState, Cursors, MessageBoxButtons, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { memcmp, memcpy, memset } from '../firmware/mem';
import { id8385_o, liteonInq7491_u, liteonInq8505_r, liteonInq9302 } from '../generated/data/form1_data';
import { Registry } from '../storage/registry';
import { sleep, timeGetTime } from '../time';
import {
  DRIVE_READY_MS,
  DRIVE_RESET_MS,
  SLOW_FD_READ_MS,
  ch,
  driveNotReadyLine,
  formatHexDump,
  formatHexString,
  selectedChannel,
  sendExploitPacket,
  waitForDriveReady,
} from './dvdkey';
import { openFileDialog } from './files';
import { Form1 } from './form1';
import './dvdkey';
import './drives';
import './kits';
import './keys';
import './mtk';
import './ports';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    lo83InfoButton_Click(): Promise<void>;
    importKeyFileButton_Click(): Promise<void>;
    RunLo83InfoExtraction(): Promise<void>;
    ReadLo83InfoKeys(): Promise<number>;
    DecryptLo83InfoDriveKey(): Promise<number>;
    LoadLo83KeyFile(): Promise<void>;
    BuildDummyBinFromLo83Key(): Promise<void>;
  }
}

/** The slot's offset of liteonKeys: the 112 bytes LO83info reads and the 0x130 of a key file go from here on. */
const LITEON_KEYS_OFFSET = 0x3c4;

Form1.prototype.lo83InfoButton_Click = async function (this: Form1): Promise<void> {
  // lo83InfoButton_Click: the drive's work is queued, as the desktop's blocking UI thread ran it.
  await this.runOperation(async () => {
    await this.DisableDvdKeyButtons();
    try {
      await this.RunLo83InfoExtraction();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      this.EnableDvdKeyButtons();
    }
  });
};

Form1.prototype.importKeyFileButton_Click = async function (this: Form1): Promise<void> {
  // importKeyFileButton_Click
  await this.runOperation(async () => {
    await this.DisableDvdKeyButtons();
    try {
      await this.LoadLo83KeyFile();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      this.EnableDvdKeyButtons();
    }
  });
};

Form1.prototype.RunLo83InfoExtraction = async function (this: Form1): Promise<void> {
  // RunLo83InfoExtraction
  this.driveKeyStatusLabel.Text = '';
  this.driveKeyLabel.Text = '';
  await Application.DoEvents();
  await this.IdentifySelectedDrive();
  if (this.mtkDriveVendorLabel.Text === 'No Drive Detected!') {
    this.logTextBox.AppendText('\r\n' + 'No Drive Detected! LO83info extraction aborted! ' + '\r\n\r\n');
    await MessageBox.Show(
      '        No Drive Detected!' + '\n' + 'LO83info extraction aborted! ',
      'LO83info',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.mtkDriveVendorLabel.Text === 'Drive in Vendor Mode!') {
    this.logTextBox.AppendText('\r\n' + 'Drive in Vendor Mode! LO83info extraction aborted! ' + '\r\n\r\n');
    await MessageBox.Show(
      '        Drive in Vendor Mode!' + '\n' + 'LO83info extraction aborted! ',
      'LO83info',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  await this.ReadLiteonSecretInquiry();
  if (memcmp(this.slotPointers[2]!.liteonInquiry, liteonInq9302, 96) === 0) {
    await MessageBox.Show(
      'Drive responds as Lite-On 83 version 2' + '\n\n' + 'LO83info is only for Lite-On 83 version 1',
      'LO83info',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return;
  }
  if (memcmp(this.slotPointers[2]!.liteonInquiry, liteonInq7491_u, 96) === 0) {
    await MessageBox.Show(
      'LO83info is only for Lite-On 83 version 1' + '\n\n           ' + 'Drive is not Lite-On 83',
      'LO83info',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return;
  }
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  if (key.GetValue('Nforce590') === null) {
    if (!(await this.ReadLo83InfoKeys())) {
      this.logTextBox.AppendText('\r\n' + 'LO83info extraction Failed! ' + '\r\n\r\n');
      this.driveKeyStatusLabel.Text = ' ';
      this.driveKeyLabel.Text = ' ';
      return;
    }
  } else {
    // ReadLo83InfoKeysNforce590 is not ported (see the header): the branch ends as the original's does when its
    // read fails. (The original never closes the key on a failure path.)
    this.logTextBox.AppendText('\r\n' + 'LO83info extraction Failed! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  key.Close();
  if (!(await this.ReadAndSaveInquiry())) {
    this.logTextBox.AppendText('\r\n' + 'LO83info extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (!(await this.ReadLiteonSecretInquiry())) {
    this.logTextBox.AppendText('\r\n' + 'LO83info extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (memcmp(this.slotPointers[2]!.inquiry.subarray(32), '83850C', 6)) {
    this.logTextBox.AppendText('\r\n' + 'LO83info extraction Failed! ' + '\r\n\r\n');
    return;
  }
  if (!(await this.ReadAndSaveIdentify())) {
    this.logTextBox.AppendText('\r\n' + 'LO83info extraction Failed! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (!(await this.ReadAndSaveSerialBlock())) {
    this.logTextBox.AppendText('\r\n' + 'LO83info extraction Failed! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.slotPointers[2]!.inquiry[57] !== this.slotPointers[2]!.serial[15]) {
    this.logTextBox.AppendText('\r\n' + 'LO83info extraction Failed! ' + '\r\n\r\n');
    return;
  }
  if (!(await this.DecryptLo83InfoDriveKey())) {
    this.logTextBox.AppendText('\r\n' + 'LO83info extraction Failed! ' + '\r\n\r\n');
    return;
  }
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) await this.SaveKeyBin();
  await this.BuildDummyBin();
  if (this.hasBackupFolder && (await this.VerifyDriveKey(this.slotPointers[1]!.key)) === 1) {
    this.mainTabControl.SelectedTab = this.Benq;
    this.keyVerifiedPictureBox.Visible = true;
    this.keyNotFoundPictureBox.Visible = false;
    this.mtkVerifiedPictureBox.Visible = true;
    this.mtkNotFoundPictureBox.Visible = false;
    this.mtkDvdKeyStatusLabel.Text = 'Verified';
    this.keyDvdKeyStatusLabel.Text = 'Verified';
    this.logTextBox.AppendText(
      'Target Key verified, thanks C4eva !' + '\r\n' + 'Proceeding with LO-Erase' + '\r\n',
    );
    await this.DisableMtkFlashButtons();
    try {
      await this.SendLiteOnErase();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      this.EnableMtkFlashButtons();
    }
  }
};

Form1.prototype.ReadLo83InfoKeys = async function (this: Form1): Promise<number> {
  // ReadLo83InfoKeys
  const done: Ref = { value: 0 };
  const cdb = new Uint8Array(12);
  const zero = new Uint8Array(112);
  const data = new Uint8Array(112);
  const source = new Uint8Array(32);
  source.set(Array.from('LO83info Extract', (c) => c.charCodeAt(0))); // "LO83info Extract" then zeros
  // The original's `benq`: 14 times FD 0E 'BENQ' 00 00, what a drive that only echoes the request gives back.
  const benq = new Uint8Array(112);
  for (let k = 0; k < 14; k++) benq.set([0xfd, 0x0e, ch('B'), ch('E'), ch('N'), ch('Q'), 0, 0], k * 8);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  this.logTextBox.AppendText(
    'Sending LO83info request to I/O port ' + this.keyPortAddressLabel.Text + '\r\n\r\n',
  );
  this.driveKeyStatusLabel.Text = ' ';
  this.driveKeyLabel.Text = ' ';
  this.Cursor = Cursors.WaitCursor;
  const ctx = new AtaContext();
  InitAtaContext(ctx, port, 0, 1, 10000);
  await WriteReg8(ctx.regs.device, drv);
  await WriteReg8(ctx.regs.command, 8);
  // JungleFlasherWeb change (bug 24): the original waits for BSY to clear without a limit, which a drive that is
  // off or stuck (its status reads 80 or D0) never does.
  if (!(await waitForDriveReady(ctx, drv, DRIVE_RESET_MS))) {
    this.logTextBox.AppendText(driveNotReadyLine(DRIVE_RESET_MS));
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  if ((await this.HalfTrayViaComDevice()) === 1) await sleep(500);
  else {
    await MessageBox.Show(
      'Power on drive with tray half open.',
      'LO83info',
      MessageBoxButtons.OK,
      MessageBoxIcon.Information,
    );
  }
  // JungleFlasherWeb change (bug 24): the A8s go to a ready drive, or not at all.
  if (!(await waitForDriveReady(ctx, drv, DRIVE_READY_MS))) {
    this.logTextBox.AppendText(driveNotReadyLine(DRIVE_READY_MS));
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  let i: number;
  for (i = 0; i < 0x300; i++) {
    if (ctx.regs.data === 0) {
      // JungleFlasherWeb change (bug 24): an A8 that failed or reached no drive ends the read.
      if (!(await sendExploitPacket(this, 9, i + 1))) {
        this.Cursor = Cursors.Arrow;
        return 0;
      }
    } else {
      while ((await ReadReg8(ctx.regs.status)) & 0x80);
      await WriteReg8(ctx.regs.device, drv);
      while ((await ReadReg8(ctx.regs.status)) & 0x80);
      await WriteReg8(ctx.regs.command, 0xa0);
      while ((await ReadReg8(ctx.regs.status)) & 0x80);
      await WriteReg16(ctx.regs.data, 0xa8);
      await WriteReg16(ctx.regs.data, 0);
      await WriteReg16(ctx.regs.data, 0);
      await WriteReg16(ctx.regs.data, 0);
      await WriteReg16(ctx.regs.data, 0);
      await WriteReg16(ctx.regs.data, 0);
    }
    if (i % 64 === 0) this.logTextBox.AppendText('.');
    await Application.DoEvents();
  }
  this.logTextBox.AppendText('\r\n');
  if ((await this.CloseTrayViaComDevice()) === 1) {
    await sleep(250);
    await this.OpenTrayViaComDevice();
    await sleep(500);
  } else {
    await MessageBox.Show(
      'Move drive tray to the full open position.',
      'LO83info',
      MessageBoxButtons.OK,
      MessageBoxIcon.Information,
    );
  }
  memset(data, 0, 112);
  memset(zero, 0, 112);
  const dev = drv === 0xa0 ? 0 : 0x10;
  // JungleFlasherWeb change (bug 24): the FD reads go to a ready drive, or not at all.
  if (!(await waitForDriveReady(ctx, drv, DRIVE_READY_MS))) {
    this.logTextBox.AppendText(driveNotReadyLine(DRIVE_READY_MS));
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  for (i = 0; i < 0x100; i++) {
    memset(cdb, 0, 12);
    cdb[0] = 0xfd;
    cdb[1] = 0x0e;
    cdb[2] = ch('B');
    cdb[3] = ch('E');
    cdb[4] = ch('N');
    cdb[5] = ch('Q');
    // AtapiDataIn returns 0 for success: the loop stops at the first read that works.
    const tried = timeGetTime();
    if (!(await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 112, 1, ctx))) break;
    // JungleFlasherWeb change (bug 24): a read that failed slowly waited for the drive; the next goes only to a
    // ready one.
    if (timeGetTime() - tried > SLOW_FD_READ_MS && !(await waitForDriveReady(ctx, drv, DRIVE_READY_MS))) {
      this.logTextBox.AppendText(driveNotReadyLine(DRIVE_READY_MS));
      this.Cursor = Cursors.Arrow;
      return 0;
    }
    if (i % 16 === 0) this.logTextBox.AppendText('.');
    await Application.DoEvents();
  }
  this.logTextBox.AppendText('\r\n' + formatHexDump(data, 112, 0) + '\r\n');
  if (memcmp(data, zero, 112) === 0) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  if (memcmp(data, benq, 112) === 0) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  if (memcmp(data, zero, 8) === 0) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  this.driveKeyStatusLabel.Text = '';
  this.driveKeyLabel.Text = '';
  // memcpy(slotPointers[2]->liteonKeys, data, 112): the five keys, liteonIv and liteonKeyEnc, which run on from
  // liteonKeys' offset (the view of the slot's liteonKeys is shorter than the 112 bytes).
  this.slotPointers[2]!.bytes.set(data, LITEON_KEYS_OFFSET);
  memcpy(this.slotPointers[2]!.firmwareVersion, source, 32);
  return 1;
};

// ReadLo83InfoKeysNforce590 is not ported (see the header).

Form1.prototype.DecryptLo83InfoDriveKey = async function (this: Form1): Promise<number> {
  // DecryptLo83InfoDriveKey
  const key = new Uint8Array(16);
  const rk = new Uint32Array(60);
  const slot = this.slotPointers[2]!;
  const n = ((((slot.inquiry[57] ?? 0) / 2) | 0) % 5) * 16; // which of the five keys
  const enc = slot.liteonKeyEnc.slice(0, 16);
  const aesKey = slot.bytes.slice(LITEON_KEYS_OFFSET + n, LITEON_KEYS_OFFSET + n + 16);
  const iv = slot.liteonIv.slice(0, 16);
  const Nr = rijndaelKeySetupDec(rk, aesKey, 128);
  rijndaelDecrypt(rk, Nr, enc, key);
  for (let i = 0; i < 16; i++) key[i] = key[i]! ^ iv[i]!;
  memcpy(slot.key, key, 16);
  if ((await this.VerifyDriveKey(key)) !== 1) {
    this.logTextBox.AppendText('\r\n' + 'Extracted drive key failed Verification !' + '\r\n\r\n');
    return 0;
  }
  const formattedText = formatHexString(key, 16);
  this.driveKeyStatusLabel.Text = 'Good';
  this.driveKeyLabel.Text = formattedText;
  this.logTextBox.AppendText('\r\n' + 'Extracted drive key ' + formattedText + '\r\n');
  this.logTextBox.AppendText('Extracted drive key Passed Verification !' + '\r\n\r\n');
  this.Cursor = Cursors.Arrow;
  return 1;
};

Form1.prototype.LoadLo83KeyFile = async function (this: Form1): Promise<void> {
  // LoadLo83KeyFile
  const zero = new Uint8Array(112);
  const opened = await openFileDialog(
    'LO83info file (*.key)|*.key|All Files (*.*)|*.*',
    this.hasBackupFolder ? this.workingFolder : null,
  );
  if (!opened) return;
  let data: Uint8Array;
  try {
    data = new Uint8Array(await opened.file.arrayBuffer());
  } catch {
    await MessageBox.Show(opened.file.name, "Can't open file", MessageBoxButtons.OK);
    return;
  }
  if (data.length !== 0x130) {
    await MessageBox.Show('LO83info file should be 304 bytes', 'Loading File', MessageBoxButtons.OK);
    return;
  }
  if (memcmp(zero, data, 16) === 0) {
    await MessageBox.Show(
      'LO83info file looks incorrect, try redumping.',
      'Loading File',
      MessageBoxButtons.OK,
    );
    return;
  }
  this.slotPointers[2]!.bytes.set(data, LITEON_KEYS_OFFSET);
  await this.BuildDummyBinFromLo83Key();
};

Form1.prototype.BuildDummyBinFromLo83Key = async function (this: Form1): Promise<void> {
  // BuildDummyBinFromLo83Key: the 256 KB dummy image from slot 2's LO83info inquiry, serial and key; then
  // SaveDummyBin.
  // prettier-ignore
  const header = Uint8Array.from([
    0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xfa,
  ]);
  const name = new Uint8Array(32);
  name.set(Array.from('Dummy from LO83info.bin.key', (c) => c.charCodeAt(0)));
  const identify = new Uint8Array(512);
  const swapped = new Uint8Array(512);
  const image = new Uint8Array(0x40000);
  const blank = new Uint8Array(0x1000);
  const slot = this.slotPointers[2]!;

  memset(identify, 0, 0x200);
  memcpy(identify, id8385_o, 0xb4);
  memcpy(identify.subarray(20), slot.lo83Serial, 20);
  memcpy(swapped, identify, 0x200);
  for (let i = 46; i < 93; i += 2) {
    identify[i] = swapped[i + 1]!;
    identify[i + 1] = swapped[i]!;
  }
  memset(image, 0, 0x40000);
  memset(blank, 0xff, 0x1000);
  memcpy(image.subarray(0x2c00), identify, 0x200);
  memcpy(image.subarray(0x2e00), slot.lo83Inquiry, 96);
  memcpy(image.subarray(0x2f00), liteonInq8505_r, 96);
  memcpy(image.subarray(0x5fc0), name, 32);
  memcpy(image.subarray(0xa000), blank, 0x1000);
  memcpy(image.subarray(0xa000), header, 48);
  memcpy(image.subarray(0xa030), slot.lo83Key, 16);
  memcpy(image.subarray(0x1ff00), slot.lo83Serial, 80);
  memcpy(this.slotData[2]!.image, image, 0x40000);
  await this.SaveDummyBin();
};
