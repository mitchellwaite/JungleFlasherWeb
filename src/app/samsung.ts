// The Samsung TS-H943 (MS25, MS28; phase 6): the unlock (the Sammy button of the "360 Tools" group box, and the CK3
// Pro's LCD menu), the drive key's save (Ctrl+Shift+F1) and write (the Target menu's Write Key), its parallel flash
// in vendor mode (status 0x70: the flash ID, read, erase, write), the dump's save, the auto-flash and the key
// sector repair (Ctrl+Shift+F10, and ParseFirmwareImage for a Source whose key is zero). Methods are added to Form1
// (form1.ts) by module augmentation, as in ports.ts. A Samsung is a MediaTek drive: it takes the phat's vendor
// intro (phat.ts) and answers it 0x70, and the MTK Flash 32 tab's flows (mtk.ts) call these where the drive's
// status is 0x70.
//
// The flash is an SST39SF020 (256 KB) behind the drive's vendor commands: WriteParallelFlashByte and
// ReadParallelFlashByte put a flash address in the task file (the bank in the device register's low bits) and
// write or read one byte, and the JEDEC sequences (AA 55 at 5555 and 2AAA) are made of them. Over the X360USB the
// pages go in the adapter's two packets of its own, 0x55 (read up to 56 bytes) and 0x56 (write them: the adapter
// programs the bytes), five to a page.
//
// What a browser changes, as in mtk.ts and benq.ts:
// - The CBT hook lines around each MessageBox::Show are dropped.
// - The save dialog is the browser's save picker (files.ts): where the original logs the dialog's full path the
//   log has the picked file's name, the only part a page is given.
// - The PC port branches (port != 0) stay where the original has them, though an adapter's port is always 0.
//
// The original's bugs here stay (docs/PLAN.md, "Bugs in the original"): 4 (ReadParallelFlashByte's timeout check),
// 6 (the flash type label set only when the first intro works), 11 (AutoFlashSamsung checks neither the Target's
// type nor that it was spoofed), 12 (ReadParallelFlashChip and WriteParallelFlashChip count failed packets across
// the whole chip), 13 (RepairSamsungKeySector with no good key).

import {
  AtaContext,
  AtapiDataIn,
  AtapiDataOut,
  InitAtaContext,
  ReadReg8,
  WriteReg8,
  type Ref,
} from '../ata/ata';
import { memcmp } from '../firmware/mem';
import {
  Application,
  Cursors,
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../forms/core';
import { GetAsyncKeyState, VK_ESCAPE } from '../forms/keyboard';
import { MessageBox } from '../forms/messagebox';
import { sleep } from '../time';
import { formatHexString } from './dvdkey';
import { fileExists, saveFileDialog, writeFileHandle, writeFileInFolder } from './files';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';
import './drives';
import './dvdkey';
import './firmware';
import './mtk';
import './phat';
import './ports';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    samsungUnlockButton_Click(): Promise<void>;
    UnlockSamsungDrive(): Promise<void>;
    SaveSamsungDriveKey(): Promise<void>;
    AutoFlashSamsung(): Promise<void>;
    targetWriteKeyMenuItem_Click(): Promise<void>;
    WriteDriveKey(): Promise<void>;
    WriteDriveKeyDefault(): Promise<void>;
    WriteParallelFlashByte(
      port: number,
      device: number,
      ready: number,
      addr: number,
      data: number,
    ): Promise<number>;
    ReadParallelFlashByte(
      port: number,
      device: number,
      ready: number,
      addr: number,
      data: Ref,
    ): Promise<number>;
    SaveSamsungDump(): Promise<void>;
    UsbReadParallelFlashBytes(
      bank: number,
      page: number,
      offset: number,
      length: number,
      data: Uint8Array,
    ): Promise<number>;
    UsbWriteParallelFlashBytes(
      bank: number,
      page: number,
      offset: number,
      length: number,
      data: Uint8Array,
    ): Promise<number>;
    ReadParallelFlashId(): Promise<number>;
    ReadParallelFlashChip(): Promise<number>;
    EraseParallelFlashChip(): Promise<void>;
    CheckParallelFlashBlank(): Promise<number>;
    EraseParallelFlashBank(bank: number): Promise<void>;
    WriteParallelFlashChip(): Promise<number>;
    ListSamsungKeySectorKeys(): void;
    RepairSamsungKeySector(): Promise<void>;
  }
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected (the original reads outside the list) an empty channel. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

/** sprintf("%04X", n). */
function hex4(n: number): string {
  return (n & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

/** The 64 bytes of the unlock's and Write Key's MODE SELECT: page 0x3B... header FB 30, then 0xFF. */
function modeSelectPage(): Uint8Array {
  const page = new Uint8Array(64).fill(0xff);
  page.fill(0, 0, 8);
  page[8] = 0xfb;
  page[9] = 0x30;
  return page;
}

/** The CDB both read the drive key with: FF 08 05 00 05 01 03 00 04 07. */
function samsungKeyCdb(): Uint8Array {
  const cdb = new Uint8Array(12);
  cdb[0] = 0xff;
  cdb[1] = 8;
  cdb[2] = 5;
  cdb[4] = 5;
  cdb[5] = 1;
  cdb[6] = 3;
  cdb[8] = 4;
  cdb[9] = 7;
  return cdb;
}

const BLANK_KEY = new Uint8Array(16).fill(0xff);

// -----------------------------------------------------------------------------------------------------
// The unlock and the drive key

Form1.prototype.samsungUnlockButton_Click = function (this: Form1): Promise<void> {
  // samsungUnlockButton_Click
  return this.runOperation(async () => {
    await this.DisableMtkFlashButtons();
    try {
      this.phatCommandsRadioButton.Checked = true;
      await this.UnlockSamsungDrive();
    } finally {
      this.EnableMtkFlashButtons();
    }
  });
};

Form1.prototype.UnlockSamsungDrive = async function (this: Form1): Promise<void> {
  // UnlockSamsungDrive
  const done: Ref = { value: 0 };
  const data = new Uint8Array(16);
  // The original's `String* none` is never set: String::Concat reads the null as "".
  const none = '';

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  if (!this.hasBackupFolder) {
    let msg = 'Sammy_Un_Lock will unlock a Samsung MS28 with stock f/w and LT ' + '\n';
    msg = msg + 'and LT+ flashed drives. ' + '\n';
    msg = msg + 'For iXtreme ver 1.4 and before, unlock using 0800 DVD. ' + '\n';
    msg = msg + 'For iXtreme 1.5, unlock drive by powering up with tray half open.' + '\n';
    msg = msg + 'Do you wish to proceed anyway ?' + '\n';
    const answer = await MessageBox.Show(
      msg,
      'Sammy-Un-Lock',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Information,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) {
      this.logTextBox.AppendText('Sammy-Un-Lock NOT sent ' + '\r\n');
      return;
    }
  }
  await Application.DoEvents();
  const ctx = new AtaContext();
  InitAtaContext(ctx, port, 0, 1, 10000);
  let cdb = samsungKeyCdb();
  this.logTextBox.AppendText(
    '\r\n' + 'Sending Sammy_Un_Lock to Drive on port ' + this.keyPortAddressLabel.Text + '\r\n',
  );
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 16, 1, ctx)) {
    await MessageBox.Show('Failed at Stage 1', 'Sammy_Un_Lock', MessageBoxButtons.OK, MessageBoxIcon.Hand);
    return;
  }
  this.logTextBox.AppendText('Stage 1, Complete!' + '\r\n');
  if (data[0] === 0xff) data.fill(0);
  const buf = modeSelectPage();
  cdb = new Uint8Array(12);
  cdb[0] = 0x55;
  cdb[8] = 58;
  if (await AtapiDataOut(cdb, 12, dev, 0x200, buf, done, 64, 1, ctx)) {
    await sleep(2000);
    if (await AtapiDataOut(cdb, 12, dev, 0x200, buf, done, 64, 1, ctx)) {
      await MessageBox.Show('Failed at Stage 2', 'Sammy_Un_Lock', MessageBoxButtons.OK, MessageBoxIcon.Hand);
      return;
    }
  }
  this.logTextBox.AppendText('Stage 2, Complete!' + '\r\n');
  let now = selectedChannel(this);
  if (now.port === 0 && now.secondary === 1) await this.SendX360UsbCommand(88);
  await sleep(2000);
  buf.set(data, 10);
  if (await AtapiDataOut(cdb, 12, dev, 0x200, buf, done, 64, 1, ctx)) {
    await MessageBox.Show('Failed at Stage 3', 'Sammy_Un_Lock', MessageBoxButtons.OK, MessageBoxIcon.Hand);
    return;
  }
  this.logTextBox.AppendText('Stage 3, Complete!' + '\r\n' + 'Done!' + '\r\n');
  now = selectedChannel(this);
  if (now.port === 0 && now.secondary === 1) await this.SendX360UsbCommand(88);
  await Application.DoEvents();
  this.logTextBox.AppendText('Sending Vendor Intro' + none + '\r\n');
  await Application.DoEvents();
  // The flash type label is set only when the first intro succeeds (docs/PLAN.md, bug 6: kept).
  if (((await this.SendPhatVendorIntro()) & 0xff) !== 0x70) {
    await sleep(250);
    if (((await this.SendPhatVendorIntro()) & 0xff) !== 0x70) {
      await sleep(250);
      if (((await this.SendPhatVendorIntro()) & 0xff) !== 0x70) {
        await sleep(250);
        if (((await this.SendPhatVendorIntro()) & 0xff) !== 0x70) {
          this.logTextBox.AppendText('Vendor Intro Failed' + none + '\r\n');
          return;
        }
      }
    }
  } else this.flashTypeLabel.Text = 'Parallel flash with Status 0x70';
  this.logTextBox.AppendText('Requesting Device ID' + none + '\r\n');
  const id = await this.ReadParallelFlashId();
  if (await this.IdentifyFlashChip(id)) return;
  if (this.hasBackupFolder) await this.AutoFlashSamsung();
};

Form1.prototype.SaveSamsungDriveKey = async function (this: Form1): Promise<void> {
  // SaveSamsungDriveKey (Ctrl+Shift+F1)
  const done: Ref = { value: 0 };
  const key = new Uint8Array(16);

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  const ctx = new AtaContext();
  InitAtaContext(ctx, port, 0, 1, 10000);
  const cdb = samsungKeyCdb();
  this.logTextBox.AppendText(
    '\r\n' + 'Retrieving Key from Samsung Drive on port ' + this.keyPortAddressLabel.Text + '\r\n',
  );
  if (await AtapiDataIn(cdb, 12, dev, 0x200, key, done, 16, 1, ctx)) {
    await MessageBox.Show('Failed to retrieve key', 'Sammy_Key', MessageBoxButtons.OK, MessageBoxIcon.Hand);
    return;
  }
  if (key[0] === 0xff) key.fill(0);
  const formattedText = formatHexString(key, 16);
  this.logTextBox.AppendText('Extracted drive key ' + formattedText + '\r\n');
  const name = formattedText + '.bin';
  let path: string;
  if (this.hasBackupFolder) {
    path = this.workingFolderPath + '\\' + name;
    if (!(await writeFileInFolder(this.workingFolder, name, key))) {
      await MessageBox.Show(path, "Can't open file", MessageBoxButtons.OK);
      return;
    }
  } else {
    const handle = await saveFileDialog({
      filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
      fileName: name,
      startIn: null,
      log: this.logTextBox,
    });
    if (!handle) return;
    // Path::GetFullPath(dlg->FileName) is the file's name here: the browser gives no path.
    path = handle.name;
    if (!(await writeFileHandle(handle, key))) {
      await MessageBox.Show(path, "Can't open file", MessageBoxButtons.OK);
      return;
    }
  }
  this.logTextBox.AppendText('Sammy key saved to ' + path + '\r\n');
};

Form1.prototype.AutoFlashSamsung = async function (this: Form1): Promise<void> {
  // AutoFlashSamsung
  // It checks neither the Target's type nor that it was spoofed (docs/PLAN.md, bug 11: kept).
  this.Cursor = Cursors.WaitCursor;
  if (await this.ReadParallelFlashChip()) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.Cursor = Cursors.Arrow;
  await this.SaveSamsungDump();
  this.logTextBox.AppendText('\r\n' + 'Loading MTK_Flash source file ' + '\r\n');
  if (this.slotPointers[1]!.type === 0) {
    this.logTextBox.AppendText('Load Failed' + '\r\n');
    return;
  }
  let msg = 'Drive has been unlocked, put in vendor mode and dumped.' + '\n';
  msg = msg + 'iXtreme has auto-loaded and been spoofed from source.' + '\n\n';
  msg = msg + 'Do You wish to proceed with erase and Flash' + '\n';
  const answer = await MessageBox.Show(
    msg,
    'Auto Flash',
    MessageBoxButtons.YesNo,
    MessageBoxIcon.Asterisk,
    MessageBoxDefaultButton.Button2,
  );
  if (answer === DialogResult.No) {
    this.logTextBox.AppendText('Auto-Flashing was aborted!' + '\r\n');
    return;
  }
  this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
  this.Cursor = Cursors.WaitCursor;
  await this.EraseParallelFlashChip();
  if ((await this.WriteParallelFlashChip()) === 1) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.Cursor = Cursors.Arrow;
  await sleep(500);
  this.Cursor = Cursors.WaitCursor;
  this.logTextBox.AppendText('\r\n' + 'Flash Verification Test !');
  await this.ReadParallelFlashChip();
  this.Cursor = Cursors.Arrow;
  const read = this.slotData[2]!.image;
  const target = this.slotData[1]!.image;
  for (let i = 0; i < 0x40000; i++) {
    if (read[i] !== target[i]) {
      this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
      return;
    }
  }
  this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
  this.ck3cpLine1 = 'Write verified !';
  this.ck3cpLine2 = 'OK';
};

Form1.prototype.targetWriteKeyMenuItem_Click = function (this: Form1): Promise<void> {
  // targetWriteKeyMenuItem_Click
  return this.runOperation(() => this.WriteDriveKey());
};

Form1.prototype.WriteDriveKey = async function (this: Form1): Promise<void> {
  // WriteDriveKey
  if (this.keyDriveModelLabel.Text.startsWith('DG-16D5S')) {
    // Phase 11 (Slim2): WriteDriveKeySlim2.
  } else await this.WriteDriveKeyDefault();
};

Form1.prototype.WriteDriveKeyDefault = async function (this: Form1): Promise<void> {
  // WriteDriveKeyDefault: the unlock's stages 2 and 3 with the Target's key, which a Samsung stores as its key.
  const done: Ref = { value: 0 };

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  const ctx = new AtaContext();
  InitAtaContext(ctx, port, 0, 1, 1000);
  const data = modeSelectPage();
  const cdb = new Uint8Array(12);
  cdb[0] = 0x55;
  cdb[8] = 58;
  if (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 64, 1, ctx)) {
    await sleep(2000);
    if (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 64, 1, ctx)) {
      await MessageBox.Show('Failed at Stage 1', 'Set Drive Key', MessageBoxButtons.OK, MessageBoxIcon.Hand);
      return;
    }
  }
  this.logTextBox.AppendText('Stage 1, Complete!' + '\r\n');
  let now = selectedChannel(this);
  if (now.port === 0 && now.secondary === 1) await this.SendX360UsbCommand(88);
  await sleep(2000);
  data.set(this.slotPointers[1]!.key.subarray(0, 16), 10);
  if (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 64, 1, ctx)) {
    await MessageBox.Show('Failed at Stage 2', 'Set Drive Key', MessageBoxButtons.OK, MessageBoxIcon.Hand);
    return;
  }
  now = selectedChannel(this);
  if (now.port === 0 && now.secondary === 1) await this.SendX360UsbCommand(88);
  this.logTextBox.AppendText('Stage 2, Complete!' + '\r\n' + 'Done!' + '\r\n');
};

// -----------------------------------------------------------------------------------------------------
// The parallel flash, one byte at a time (the task-file registers)

Form1.prototype.WriteParallelFlashByte = async function (
  this: Form1,
  port: number,
  device: number,
  ready: number,
  addr: number,
  data: number,
): Promise<number> {
  // WriteParallelFlashByte
  port &= 0xffff;
  device &= 0xff;
  ready &= 0xff;
  data &= 0xff;
  await WriteReg8(port + 6, device);
  await WriteReg8(port + 4, addr & 0xff);
  await WriteReg8(port + 5, (addr & 0xff00) >> 8);
  await WriteReg8(port + 6, ((addr & 0xff0000) >> 16) | device);
  await WriteReg8(port + 3, data);
  await WriteReg8(port + 7, 1);
  await WriteReg8(port + 6, device);
  for (let i = 0; i <= 0x50000; i++) {
    if ((await ReadReg8(port + 7)) === ready) return 0;
  }
  return 1;
};

Form1.prototype.ReadParallelFlashByte = async function (
  this: Form1,
  port: number,
  device: number,
  ready: number,
  addr: number,
  data: Ref,
): Promise<number> {
  // ReadParallelFlashByte
  port &= 0xffff;
  device &= 0xff;
  ready &= 0xff;
  let i: number;
  await WriteReg8(port + 6, device);
  await WriteReg8(port + 4, addr & 0xff);
  await WriteReg8(port + 5, (addr & 0xff00) >> 8);
  await WriteReg8(port + 6, ((addr & 0xff0000) >> 16) | device);
  await WriteReg8(port + 7, 0);
  await WriteReg8(port + 6, device);
  for (i = 0; i <= 0x50000; i++) {
    if ((await ReadReg8(port + 7)) === ready) break;
  }
  // The original's off-by-one stays (docs/PLAN.md, bug 4): a timeout leaves i == 0x50001, and the byte is read.
  if (i === 0x50000) return 0;
  data.value = await ReadReg8(port + 3);
  return 1;
};

// -----------------------------------------------------------------------------------------------------
// The adapter's parallel flash packets

/** The retry shape of both packets: up to 2 tries; the reply must echo the command and give status 0x70. */
async function parallelTransfer(
  form: Form1,
  cmd: Uint8Array,
  cmdLen: number,
  reply: Uint8Array,
  replyLen: number,
): Promise<boolean> {
  let tries = 0;
  for (;;) {
    if (tries === 2) return false;
    if ((await form.TransferX360UsbPacket(cmd, cmdLen, reply, replyLen)) === 1) {
      if (reply[0] === cmd[0] && reply[1] === 0x70) return true;
    }
    tries++;
  }
}

Form1.prototype.UsbReadParallelFlashBytes = async function (
  this: Form1,
  bank: number,
  page: number,
  offset: number,
  length: number,
  data: Uint8Array,
): Promise<number> {
  // UsbReadParallelFlashBytes
  length &= 0xff;
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  cmd[0] = 0x55;
  cmd[1] = 0;
  cmd[2] = length;
  cmd[3] = offset & 0xff;
  cmd[4] = page & 0xff;
  cmd[5] = bank & 0xff;
  if (!(await parallelTransfer(this, cmd, 6, reply, length + 6))) return 0;
  data.set(reply.subarray(6, 6 + length));
  return 1;
};

Form1.prototype.UsbWriteParallelFlashBytes = async function (
  this: Form1,
  bank: number,
  page: number,
  offset: number,
  length: number,
  data: Uint8Array,
): Promise<number> {
  // UsbWriteParallelFlashBytes
  length &= 0xff;
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  cmd[0] = 0x56;
  cmd[1] = 0;
  cmd[2] = length;
  cmd[3] = offset & 0xff;
  cmd[4] = page & 0xff;
  cmd[5] = bank & 0xff;
  cmd.set(data.subarray(0, length), 6);
  return (await parallelTransfer(this, cmd, length + 6, reply, 6)) ? 1 : 0;
};

/** A 256-byte page in the adapter's five packets (56, 56, 56, 56 and 32 bytes); false at the first that fails. */
async function usbParallelPage(
  form: Form1,
  write: boolean,
  bank: number,
  page: number,
  buf: Uint8Array,
): Promise<boolean> {
  for (const [offset, length] of [
    [0, 56],
    [56, 56],
    [112, 56],
    [0xa8, 56],
    [0xe0, 32],
  ] as const) {
    const part = buf.subarray(offset, offset + length);
    const ok = write
      ? await form.UsbWriteParallelFlashBytes(bank, page, offset, length, part)
      : await form.UsbReadParallelFlashBytes(bank, page, offset, length, part);
    if (ok === 0) return false;
  }
  return true;
}

// -----------------------------------------------------------------------------------------------------
// The flash: ID, read, erase, blank check, write

Form1.prototype.ReadParallelFlashId = async function (this: Form1): Promise<number> {
  // ReadParallelFlashId: the JEDEC software ID entry (AA 55 90), the two ID bytes, the exit (AA 55 F0).
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const lo: Ref = { value: 0 };
  const hi: Ref = { value: 0 };
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0xaa);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x2aaa, 0x55);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0x90);
  await this.ReadParallelFlashByte(port, drv, 0x70, 0, lo);
  await this.ReadParallelFlashByte(port, drv, 0x70, 1, hi);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0xaa);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x2aaa, 0x55);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0xf0);
  return (hi.value | (lo.value << 8)) & 0xffff;
};

Form1.prototype.ReadParallelFlashChip = async function (this: Form1): Promise<number> {
  // ReadParallelFlashChip
  const value: Ref = { value: 0 };
  const check: Ref = { value: 0 };
  let errors = 0;
  // Failed pages are counted across the whole chip and never reset (docs/PLAN.md, bug 12: kept).
  let tries = 0;
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const image = new Uint8Array(0x40000);
  const buf = new Uint8Array(256);
  for (let bank = 0; bank < 4; bank++) {
    this.logTextBox.AppendText('\r\n' + 'Reading Bank ' + String(bank) + ': ');
    this.ck3cpLine1 = 'Reading Bank ' + String(bank) + ': ';
    this.ck3cpLine2 = '';
    for (let page = 0; page < 0x100; page++) {
      const rem = page % 16;
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      if (rem === 0) {
        this.logTextBox.AppendText('.');
        this.ck3cpLine2 = this.ck3cpLine2 + '.';
        await Application.DoEvents();
      }
      for (;;) {
        if (tries === 2) {
          this.logTextBox.AppendText('Read Failed!' + '\r\n');
          return 1;
        }
        if (port === 0) {
          if (!(await usbParallelPage(this, false, bank, page, buf))) {
            tries++;
            continue;
          }
          image.set(buf, page * 0x100 + bank * 0x10000);
        } else {
          for (let j = 0; j < 0x100; j++) {
            const addr = j | (page << 8) | (bank << 16);
            await this.ReadParallelFlashByte(port, drv, 0x70, addr, value);
            await this.ReadParallelFlashByte(port, drv, 0x70, addr, check);
            if (check.value !== value.value) {
              this.logTextBox.AppendText('x');
              j--;
              errors++;
              if (errors > 16) {
                this.logTextBox.AppendText('Read Failed!' + '\r\n');
                return 1;
              }
            } else image[addr] = value.value;
          }
        }
        break;
      }
    }
    await sleep(200);
  }
  this.logTextBox.AppendText('\r\n');
  this.ck3cpLine1 = 'Done! ';
  this.ck3cpLine2 = '';
  this.slotData[2]!.image.set(image);
  return 0;
};

Form1.prototype.EraseParallelFlashChip = async function (this: Form1): Promise<void> {
  // EraseParallelFlashChip: the JEDEC chip erase (AA 55 80 AA 55 10), then a fixed 3 s; it doesn't check the chip.
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  this.logTextBox.AppendText(
    '\r\n' + 'Sending Chip Erase request to port ' + this.keyPortAddressLabel.Text + '\r\n',
  );
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0xaa);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x2aaa, 0x55);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0x80);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0xaa);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x2aaa, 0x55);
  await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0x10);
  this.logTextBox.AppendText('Erasing:');
  this.ck3cpLine1 = 'Erasing Chip: ';
  this.ck3cpLine2 = '';
  for (let i = 0; i < 12; i++) {
    await sleep(250);
    this.logTextBox.AppendText('.');
    this.ck3cpLine2 = this.ck3cpLine2 + '.';
  }
  this.logTextBox.AppendText('\r\n');
};

Form1.prototype.CheckParallelFlashBlank = async function (this: Form1): Promise<number> {
  // CheckParallelFlashBlank: 1 when every byte reads 0xFF; 0 after 17 that don't.
  const value: Ref = { value: 0 };
  let errors = 0;
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const buf = new Uint8Array(256);
  for (let bank = 0; bank < 4; bank++) {
    this.logTextBox.AppendText('Reading Bank ' + String(bank) + ': ');
    for (let page = 0; page < 0x100; page++) {
      const rem = page % 16;
      if (rem === 0) {
        this.logTextBox.AppendText('.');
        await Application.DoEvents();
      }
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      if (port === 0) {
        // The packets' results are not tested: a failed one leaves the last page's bytes in the buffer.
        await this.UsbReadParallelFlashBytes(bank, page, 0, 56, buf.subarray(0));
        await this.UsbReadParallelFlashBytes(bank, page, 56, 56, buf.subarray(56));
        await this.UsbReadParallelFlashBytes(bank, page, 112, 56, buf.subarray(112));
        await this.UsbReadParallelFlashBytes(bank, page, 0xa8, 56, buf.subarray(0xa8));
        await this.UsbReadParallelFlashBytes(bank, page, 0xe0, 32, buf.subarray(0xe0));
        for (let j = 0; j < 0x100; j++) {
          if (buf[j] !== 0xff) {
            this.logTextBox.AppendText('x');
            errors++;
            if (errors > 16) return 0;
          }
        }
      } else {
        for (let j = 0; j < 0x100; j++) {
          await this.ReadParallelFlashByte(port, drv, 0x70, j | (page << 8) | (bank << 16), value);
          if (value.value !== 0xff) {
            j--;
            this.logTextBox.AppendText('x');
            errors++;
            if (errors > 16) return 0;
          }
        }
      }
    }
    this.logTextBox.AppendText('\r\n');
  }
  return 1;
};

Form1.prototype.EraseParallelFlashBank = async function (this: Form1, bank: number): Promise<void> {
  // EraseParallelFlashBank: the bank's sixteen 4 KB sectors (AA 55 80 AA 55, then 30 at the sector), 100 ms each.
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  for (let sector = 0; sector < 0x100; sector += 16) {
    const addr = (sector << 8) | (bank << 16);
    await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0xaa);
    await this.WriteParallelFlashByte(port, drv, 0x70, 0x2aaa, 0x55);
    await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0x80);
    await this.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0xaa);
    await this.WriteParallelFlashByte(port, drv, 0x70, 0x2aaa, 0x55);
    await this.WriteParallelFlashByte(port, drv, 0x70, addr, 0x30);
    await sleep(100);
  }
};

/** WriteParallelFlashChip's port I/O page: AA 55 A0 and the byte for each, read back up to three times. */
async function writeParallelPagePortIo(
  form: Form1,
  port: number,
  drv: number,
  image: Uint8Array,
  bank: number,
  page: number,
  errors: Ref,
): Promise<boolean> {
  const readback: Ref = { value: 0 };
  for (let j = 0; j < 0x100; j++) {
    const addr = j | (page << 8) | (bank << 16);
    const value = image[addr] ?? 0;
    await form.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0xaa);
    await form.WriteParallelFlashByte(port, drv, 0x70, 0x2aaa, 0x55);
    await form.WriteParallelFlashByte(port, drv, 0x70, 0x5555, 0xa0);
    await form.WriteParallelFlashByte(port, drv, 0x70, addr, value);
    await form.ReadParallelFlashByte(port, drv, 0x70, addr, readback);
    if (readback.value !== value) await form.ReadParallelFlashByte(port, drv, 0x70, addr, readback);
    if (readback.value !== value) await form.ReadParallelFlashByte(port, drv, 0x70, addr, readback);
    if (readback.value !== value) {
      j--;
      errors.value++;
      if (errors.value > 16) {
        form.logTextBox.AppendText('Write Failed !');
        form.logTextBox.AppendText('\r\n');
        return false;
      }
    } else if (errors.value > 0) {
      form.logTextBox.AppendText('y');
      errors.value = 0;
    }
  }
  return true;
}

Form1.prototype.WriteParallelFlashChip = async function (this: Form1): Promise<number> {
  // WriteParallelFlashChip: for each bank, last to first, erase its sectors and write pages 1 to 255; then page 0
  // of each bank, last to first (the reset vector and the bank headers go last).
  const errors: Ref = { value: 0 };
  // Failed pages are counted across the whole chip and never reset (docs/PLAN.md, bug 12: kept).
  let tries = 0;
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const image = this.slotData[1]!.image.slice(0, 0x40000);
  const buf = new Uint8Array(256);
  for (let i = 0; i < 4; i++) {
    const bank = 3 - i;
    this.logTextBox.AppendText('Writing Bank ' + String(i) + ': .');
    this.ck3cpLine1 = 'Writing Bank ' + String(i) + ': ';
    this.ck3cpLine2 = '';
    await this.EraseParallelFlashBank(bank);
    for (let page = 1; page < 0x100; page++) {
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      const rem = page % 16;
      if (rem === 0) {
        this.logTextBox.AppendText('.');
        this.ck3cpLine2 = this.ck3cpLine2 + '.';
        await Application.DoEvents();
      }
      for (;;) {
        if (tries === 2) {
          this.logTextBox.AppendText('Write Failed!' + '\r\n');
          return 1;
        }
        if (port === 0) {
          buf.set(image.subarray(page * 0x100 + bank * 0x10000, page * 0x100 + bank * 0x10000 + 0x100));
          if (!(await usbParallelPage(this, true, bank, page, buf))) {
            tries++;
            continue;
          }
        } else if (!(await writeParallelPagePortIo(this, port, drv, image, bank, page, errors))) return 1;
        break;
      }
      await sleep(20);
    }
    this.logTextBox.AppendText('\r\n');
  }
  for (let i = 0; i < 4; i++) {
    const bank = 3 - i;
    const page = 0;
    for (;;) {
      if (tries === 8) {
        this.logTextBox.AppendText('Write Failed!' + '\r\n');
        return 1;
      }
      if (port === 0) {
        buf.set(image.subarray(bank * 0x10000, bank * 0x10000 + 0x100));
        if (!(await usbParallelPage(this, true, bank, page, buf))) {
          tries++;
          continue;
        }
      } else if (!(await writeParallelPagePortIo(this, port, drv, image, bank, page, errors))) return 1;
      break;
    }
    await sleep(20);
  }
  await sleep(200);
  this.ck3cpLine1 = 'Done! ';
  this.ck3cpLine2 = '';
  return 0;
};

// -----------------------------------------------------------------------------------------------------
// The dump's save

Form1.prototype.SaveSamsungDump = async function (this: Form1): Promise<void> {
  // SaveSamsungDump
  const image = this.slotData[2]!.image;
  if (this.hasBackupFolder) {
    let name = 'SAM-OFW.bin';
    let path = this.workingFolderPath + '\\' + name;
    for (let n = 1; n < 10; n++) {
      if (!(await fileExists(this.workingFolder, name))) {
        if (await writeFileInFolder(this.workingFolder, name, image.subarray(0, 0x40000))) {
          this.logTextBox.AppendText('\r\n' + 'Samsung Dump file saved to ' + path + '\r\n');
          await this.LoadFirmwareBuffer(path, 0, image);
          return;
        }
      } else {
        name = 'SAM-OFW_' + String(n) + '.bin';
        path = this.workingFolderPath + '\\' + name;
      }
    }
  }
  const handle = await saveFileDialog({
    filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
    fileName: 'SAM-OFW.bin',
    startIn: this.hasBackupFolder ? this.workingFolder : null,
    log: this.logTextBox,
  });
  if (handle) {
    // Path::GetFullPath and Path::GetFileName are both the file's name here: the browser gives no path.
    const fileName = handle.name;
    if (!(await writeFileHandle(handle, image.subarray(0, 0x40000)))) {
      await MessageBox.Show(fileName, "Can't open file", MessageBoxButtons.OK);
      return;
    }
    this.logTextBox.AppendText('\r\n' + 'Samsung Dump file saved to ' + fileName + '\r\n');
    await this.LoadFirmwareBuffer(fileName, 0, image);
  } else await this.LoadFirmwareBuffer('', 0, image);
};

// -----------------------------------------------------------------------------------------------------
// The key sector (0x4000): the key records, and the repair

/** The text ListSamsungKeySectorKeys leaves in the original's formattedText: the key it stopped at (a blank one), or the last. */
function listedKeyText(image: Uint8Array): string {
  let text = '';
  for (let i = 0x401a; i < 0x5000; i += 42) {
    const key = image.subarray(i, i + 16);
    text = formatHexString(key, 16);
    if (memcmp(key, BLANK_KEY, 16) === 0) break;
  }
  return text;
}

Form1.prototype.ListSamsungKeySectorKeys = function (this: Form1): void {
  // ListSamsungKeySectorKeys: the Source's key records from 0x401A, 42 bytes apart, to the first blank one.
  const image = this.slotData[0]!.image;
  this.logTextBox.AppendText('\r\n' + 'Scanning sector 0x4000 for keys' + '\r\n\r\n');
  // It counts from 1, so the total is one more than the keys listed (the original's).
  let count = 1;
  for (let i = 0x401a; i < 0x5000; i += 42) {
    const key = image.subarray(i, i + 16);
    const formattedText = formatHexString(key, 16);
    if (memcmp(key, BLANK_KEY, 16) === 0) break;
    const addr = '0x' + hex4(i);
    count++;
    this.logTextBox.AppendText(addr + '  ' + formattedText + '\r\n');
  }
  this.logTextBox.AppendText(String(count) + ' keys populated ' + '\r\n\r\n');
};

Form1.prototype.RepairSamsungKeySector = async function (this: Form1): Promise<void> {
  // RepairSamsungKeySector: lists the key records (repeats counted), offers to go back to the last good one, and
  // saves the image with every record after it blanked as SAM-OFW-Fixed.bin, loaded as the Source.
  const badKey = Uint8Array.of(0xbb, 0xbb, 0xbb, ...new Array<number>(13).fill(0xff));
  const zeroKey = new Uint8Array(16);
  const source = this.slotData[0]!.image;
  // The original's formattedText is the field FormatHexString leaves its text in. Both callers run
  // ListSamsungKeySectorKeys just before, so until a good key is found it holds the last key that list formatted.
  let formattedText = listedKeyText(source);
  // With no good key these are uninitialised in the original (docs/PLAN.md, bug 13: kept). The web's values: no
  // offset text, a count of 0, and an offset that blanks nothing if the box is answered Yes.
  let lastHex = '';
  let lastCount = 0;
  let lastOff = 0x5000 - 16;
  for (let off = 0x401a; off < 0x5000; off += 42) {
    const p = source.subarray(off, off + 16);
    let count = 1;
    const hex = '0x' + hex4(off);
    if (memcmp(p, BLANK_KEY, 16) === 0) break;
    if (memcmp(p, badKey, 16) === 0) continue;
    if (memcmp(p, zeroKey, 16) === 0) continue;
    lastOff = off;
    formattedText = formatHexString(p, 16);
    for (let k = 1; k < 0x100; k++) {
      const q = source.subarray(off + 42, off + 42 + 16);
      if (memcmp(p, q, 16)) break;
      count++;
      off += 42;
    }
    this.logTextBox.AppendText(hex + '  ' + formattedText + ' x ' + String(count) + '\r\n');
    lastHex = hex;
    lastCount = count;
  }
  const answer = await MessageBox.Show(
    'Last good key ' +
      formattedText +
      ' found ' +
      String(lastCount) +
      ' times, starting at ' +
      lastHex +
      '\n' +
      'Do you wish to revert to this key ?' +
      '\n\n' +
      'Press yes to proceed.',
    'Sammy-Un-Lock Repair',
    MessageBoxButtons.YesNo,
    MessageBoxIcon.Question,
    MessageBoxDefaultButton.Button2,
  );
  if (answer !== DialogResult.Yes) return;
  this.logTextBox.AppendText('Reverting to last good key ' + formattedText + ' found at ' + lastHex + '\r\n');
  const image = source.slice(0, 0x40000);
  image.fill(0xff, lastOff + 16, 0x5000);
  const handle = await saveFileDialog({
    filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
    fileName: 'SAM-OFW-Fixed.bin',
    startIn: this.hasBackupFolder ? this.workingFolder : null,
    log: this.logTextBox,
  });
  if (!handle) return;
  // Path::GetFullPath and Path::GetFileName are both the file's name here: the browser gives no path.
  const name = handle.name;
  this.lastSavedFilePath = name;
  if (!(await writeFileHandle(handle, image))) {
    await MessageBox.Show(name, "Can't open file", MessageBoxButtons.OK);
    return;
  }
  this.logTextBox.AppendText('\r\n' + 'F/W file saved to ' + name + '\r\n');
  await this.LoadFirmwareBuffer(name, 0, image);
};
