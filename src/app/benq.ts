// The BenQ VAD6038 (phase 5): the unlock (the Benq button of the "360 Tools" group box, and the CK3 Pro's LCD menu),
// its SPI flash in vendor mode (status 0x73: the flash ID, read, erase, write), the dump's save and the
// auto-flash. Methods are added to Form1 (form1.ts) by module augmentation, as in ports.ts. A BenQ is a MediaTek
// drive like the Lite-On phat: these use the phat's vendor primitives (phat.ts) with the ready status 0x73, and
// the MTK Flash 32 tab's flows (mtk.ts) call them where the drive's status is 0x73.
//
// What a browser changes, as in mtk.ts:
// - The CBT hook lines around each MessageBox::Show (SetWindowsHookEx / UnhookWindowsHookEx) are dropped.
// - CheckDriveLetterConflict (benqUnlockButton_Click) is dropped with the drive letters it handles; its
//   IdentifySelectedDrive is the one effect that can exist here, and stays.
// - The save dialog is the browser's save picker (files.ts): where the original logs the dialog's FileName (a
//   full path) the log has the picked file's name, the only part a page is given.
// - The PC port branches (port != 0) stay where the original has them, though an adapter's port is always 0.
//
// SendSpi73WriteEnable has no callers in the original and is not ported.

import { AtaContext, AtapiDataOut, InitAtaContext, type Ref } from '../ata/ata';
import { EncryptHitachiFirmware } from '../crypto/hitachi';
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
import { benqMagicKeys_tr } from '../generated/data/form1_data';
import { sleep } from '../time';
import { fileExists, saveFileDialog, writeFileHandle, writeFileInFolder } from './files';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';
import './drives';
import './firmware';
import './mtk';
import './phat';
import './ports';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    benqUnlockButton_Click(): Promise<void>;
    UnlockBenqDrive(): Promise<void>;
    AutoFlashBenq(): Promise<void>;
    SaveBenqDump(): Promise<void>;
    ReadSpi73FlashId(): Promise<number>;
    ReadSpi73FlashChip(): Promise<number>;
    EraseSpi73FlashChip(): Promise<number>;
    UnprotectSpi73SstFlash(): Promise<void>;
    WriteSpi73FlashChip(): Promise<number>;
  }
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected (the original reads outside the list) an empty channel. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

function ch(c: string): number {
  return c.charCodeAt(0);
}

// -----------------------------------------------------------------------------------------------------
// The unlock

Form1.prototype.benqUnlockButton_Click = function (this: Form1): Promise<void> {
  // benqUnlockButton_Click
  return this.runOperation(async () => {
    await this.DisableMtkFlashButtons();
    try {
      this.phatCommandsRadioButton.Checked = true;
      // CheckDriveLetterConflict: its drive-letter warning is dropped; its IdentifySelectedDrive stays.
      await this.IdentifySelectedDrive();
      await this.UnlockBenqDrive();
    } finally {
      // Not in the original (a C++ exception ends the program): a failed transfer must not leave the buttons
      // disabled.
      this.EnableMtkFlashButtons();
    }
  });
};

Form1.prototype.UnlockBenqDrive = async function (this: Form1): Promise<void> {
  // UnlockBenqDrive
  const done: Ref = { value: 0 };
  const enc = new Uint8Array(16);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();
  // The original's `String* s` is never set: String::Concat reads the null as "".
  const s = '';

  await this.IdentifySelectedDrive();
  if (this.mtkDriveVendorLabel.Text === 'No Drive Detected!') {
    await MessageBox.Show(
      'No Drive Detected!' + '\n' + 'Benq Un Lock aborted! ',
      'Benq Un Lock',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.mtkDriveVendorLabel.Text === 'Drive in Vendor Mode!') {
    await MessageBox.Show(
      'Drive in Vendor Mode!' + '\n' + 'Benq Un Lock aborted!',
      'Benq Un Lock',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 1000);
  cdb[0] = 0xfd;
  cdb[1] = 0x0f;
  cdb[2] = ch('B');
  cdb[3] = ch('E');
  cdb[4] = ch('N');
  cdb[5] = ch('Q');
  cdb[6] = 0;
  cdb[7] = 0;
  cdb[8] = 16;
  this.logTextBox.AppendText(
    '\r\n' + 'Sending Magic Keys to Drive on port ' + this.keyPortAddressLabel.Text + '\r\n',
  );
  for (let off = 0; off < 0x310; off += 16) {
    const block = benqMagicKeys_tr.slice(off, off + 16);
    EncryptHitachiFirmware(block, enc, 16);
    if (await AtapiDataOut(cdb, 12, dev, 0x200, enc, done, 16, 1, ctx)) {
      await MessageBox.Show(
        'Benq-Un-Lock command returned an Error',
        'Warning',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    const now = selectedChannel(this);
    // The Bad Ass: command 9 after each block (SendX360UsbCommand's 88).
    if (now.port === 0 && now.secondary === 1) await this.SendX360UsbCommand(88);
    this.logTextBox.AppendText('.');
  }
  this.logTextBox.AppendText('\r\n' + 'Done!' + '\r\n');
  this.logTextBox.AppendText('Sending Vendor Intro' + s + '\r\n');
  // The flash type label is set only when the first intro succeeds (docs/PLAN.md, bug 6: kept).
  if (((await this.SendPhatVendorIntro()) & 0xff) !== 0x73) {
    await sleep(250);
    if (((await this.SendPhatVendorIntro()) & 0xff) !== 0x73) {
      await sleep(250);
      if (((await this.SendPhatVendorIntro()) & 0xff) !== 0x73) {
        await sleep(250);
        if (((await this.SendPhatVendorIntro()) & 0xff) !== 0x73) {
          this.logTextBox.AppendText('Vendor Intro Failed' + s + '\r\n');
          return;
        }
      }
    }
  } else this.flashTypeLabel.Text = 'Serial flash with status 0x73';
  this.logTextBox.AppendText('Requesting Device ID' + s + '\r\n');
  const id = await this.ReadSpi73FlashId();
  if (await this.IdentifyFlashChip(id)) return;
  if (this.hasBackupFolder) await this.AutoFlashBenq();
};

Form1.prototype.AutoFlashBenq = async function (this: Form1): Promise<void> {
  // AutoFlashBenq
  // It checks neither the Target's type nor that it was spoofed (docs/PLAN.md, bug 11: kept).
  this.Cursor = Cursors.WaitCursor;
  if (await this.ReadSpi73FlashChip()) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.Cursor = Cursors.Arrow;
  await this.SaveBenqDump();
  this.mainTabControl.SelectedTab = this.Firmtools;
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
  this.Cursor = Cursors.WaitCursor;
  if ((await this.EraseSpi73FlashChip()) === 0) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
  if ((await this.WriteSpi73FlashChip()) === 1) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.Cursor = Cursors.Arrow;
  await sleep(500);
  this.Cursor = Cursors.WaitCursor;
  this.logTextBox.AppendText('\r\n' + 'Flash Verification Test !');
  await this.ReadSpi73FlashChip();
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

// -----------------------------------------------------------------------------------------------------
// Save

Form1.prototype.SaveBenqDump = async function (this: Form1): Promise<void> {
  // SaveBenqDump
  const image = this.slotData[2]!.image;
  if (this.hasBackupFolder) {
    let name = 'BENQ-OFW.bin';
    let path = this.workingFolderPath + '\\' + name;
    for (let n = 1; n < 10; n++) {
      if (!(await fileExists(this.workingFolder, name))) {
        if (await writeFileInFolder(this.workingFolder, name, image.subarray(0, 0x40000))) {
          this.logTextBox.AppendText('\r\n' + 'Benq Dump file saved to ' + path + '\r\n');
          await this.LoadFirmwareBuffer(path, 0, image);
          return;
        }
      } else {
        name = 'BENQ-OFW_' + String(n) + '.bin';
        path = this.workingFolderPath + '\\' + name;
      }
    }
  }
  const handle = await saveFileDialog({
    filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
    fileName: 'BENQ-OFW.bin',
    startIn: this.hasBackupFolder ? this.workingFolder : null,
    log: this.logTextBox,
  });
  if (handle) {
    // Path::GetFullPath(dlg->FileName) is the file's name here: the browser gives no path.
    const fileName = handle.name;
    if (!(await writeFileHandle(handle, image.subarray(0, 0x40000)))) {
      await MessageBox.Show(fileName, "Can't open file", MessageBoxButtons.OK);
      return;
    }
    this.logTextBox.AppendText('\r\n' + 'Benq Dump file saved to ' + fileName + '\r\n');
    await this.LoadFirmwareBuffer(fileName, 0, image);
  } else await this.LoadFirmwareBuffer('', 0, image);
};

// -----------------------------------------------------------------------------------------------------
// The SPI flash in vendor mode (status 0x73). The vendor bytes are addressed from 0 (the phat's from 0x8800), and
// ExecPhatSpiCommand's four registers are given in another order than the phat's.

Form1.prototype.ReadSpi73FlashId = async function (this: Form1): Promise<number> {
  // ReadSpi73FlashId
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const hi: Ref = { value: 0 };
  const lo: Ref = { value: 0 };
  await this.WritePhatVendorByte(port, drv, 0x73, 0, 0x90);
  await this.WritePhatVendorByte(port, drv, 0x73, 1, 0);
  await this.WritePhatVendorByte(port, drv, 0x73, 2, 0);
  await this.WritePhatVendorByte(port, drv, 0x73, 3, 0);
  await this.ExecPhatSpiCommand(port, drv, 0x73, 1, 0, 3, 0);
  await sleep(200);
  await this.ReadPhatVendorByte(port, drv, 0x73, 4, lo);
  await this.ReadPhatVendorByte(port, drv, 0x73, 5, hi);
  const id = (hi.value | (lo.value << 8)) & 0xffff;
  if (id === 0xbf43) await this.UnprotectSpi73SstFlash();
  return id;
};

Form1.prototype.ReadSpi73FlashChip = async function (this: Form1): Promise<number> {
  // ReadSpi73FlashChip
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const data = Uint8Array.of(3, 0, 0, 0);
  const image = new Uint8Array(0x40000);
  const buf = new Uint8Array(256);
  const one: Ref = { value: 0 };
  for (let bank = 0; bank < 4; bank++) {
    this.logTextBox.AppendText('\r\n' + 'Reading Bank ' + String(bank) + ': ');
    this.ck3cpLine1 = 'Reading Bank ' + String(bank) + ': ';
    this.ck3cpLine2 = '';
    data[1] = bank;
    for (let page = 0; page < 0x100; page++) {
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      data[2] = page;
      const rem = page % 16;
      if (rem === 0) {
        this.logTextBox.AppendText('.');
        this.ck3cpLine2 = this.ck3cpLine2 + '.';
        await Application.DoEvents();
      }
      if (port === 0) {
        if ((await this.UsbWritePhatVendorBytes(0x73, 0, 4, data)) === 0) return 1;
        if ((await this.UsbExecPhatSpiCommand(0x73, 0, 4, 1, 0)) === 0) return 1;
        if ((await this.UsbReadPhatSpiPage(0x73, buf)) === 0) return 1;
      } else {
        await this.WritePhatVendorByte(port, drv, 0x73, 0, 3);
        await this.WritePhatVendorByte(port, drv, 0x73, 1, bank);
        await this.WritePhatVendorByte(port, drv, 0x73, 2, page);
        await this.WritePhatVendorByte(port, drv, 0x73, 3, 0);
        await this.ExecPhatSpiCommand(port, drv, 0x73, 0, 4, 1, 0);
        for (let j = 4; j < 0x104; j++) {
          await this.ReadPhatVendorByte(port, drv, 0x73, j, one);
          buf[j - 4] = one.value;
        }
      }
      image.set(buf.subarray(0, 0x100), page * 0x100 + bank * 0x10000);
    }
  }
  this.logTextBox.AppendText('\r\n');
  this.ck3cpLine1 = 'Done! ';
  this.ck3cpLine2 = '';
  this.slotData[2]!.image.set(image.subarray(0, 0x40000));
  return 0;
};

Form1.prototype.EraseSpi73FlashChip = async function (this: Form1): Promise<number> {
  // EraseSpi73FlashChip
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  this.logTextBox.AppendText('\r\n' + 'Sending Chip Erase to Port ' + this.keyPortAddressLabel.Text + '\r\n');
  await this.WritePhatVendorByte(port, drv, 0x73, 0, 6);
  await this.ExecPhatSpiCommand(port, drv, 0x73, 0, 1, 0, 0);
  if ((await this.WaitPhatSpiStatus(port, drv, 0x73, 2)) === 1) return this.ReportEraseFailure();
  // The original tests flashVendorIdLabel->Text == "0xBF", then == "0x1F": a comparison of references, never
  // true, so the erase is always C7, never SST's 60 or Atmel's 62 (docs/PLAN.md, bug 3: kept).
  await this.WritePhatVendorByte(port, drv, 0x73, 0, 0xc7);
  await this.ExecPhatSpiCommand(port, drv, 0x73, 0, 1, 0, 0);
  this.logTextBox.AppendText('Erasing:');
  this.ck3cpLine1 = 'Erasing Chip: ';
  this.ck3cpLine2 = '';
  if ((await this.WaitPhatSpiStatus(port, drv, 0x73, 0)) === 1) return this.ReportEraseFailure();
  this.logTextBox.AppendText('\r\n');
  return 1;
};

Form1.prototype.UnprotectSpi73SstFlash = async function (this: Form1): Promise<void> {
  // UnprotectSpi73SstFlash
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  await this.WritePhatVendorByte(port, drv, 0x73, 0, 0x50);
  await this.ExecPhatSpiCommand(port, drv, 0x73, 0, 1, 0, 0);
  await this.WritePhatVendorByte(port, drv, 0x73, 0, 1);
  await this.WritePhatVendorByte(port, drv, 0x73, 1, 0);
  await this.ExecPhatSpiCommand(port, drv, 0x73, 0, 2, 0, 0);
};

Form1.prototype.WriteSpi73FlashChip = async function (this: Form1): Promise<number> {
  // WriteSpi73FlashChip (its unused `{6, 0, 0, 0}` is left out)
  const data = new Uint8Array(260);
  const image = new Uint8Array(0x40000);
  data[0] = 2;
  image.set(this.slotData[1]!.image.subarray(0, 0x40000));
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  for (let bank = 0; bank < 4; bank++) {
    this.logTextBox.AppendText('Writing Bank ' + String(bank) + ': ');
    this.ck3cpLine1 = 'Writing Bank ' + String(bank) + ': ';
    this.ck3cpLine2 = '';
    data[1] = bank;
    for (let page = 0; page < 0x100; page++) {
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
      if (port === 0) {
        data[2] = page;
        const at = page * 0x100 + bank * 0x10000;
        data.set(image.subarray(at, at + 0x100), 4);
        if ((await this.UsbWritePhatSpiPage(0x73, data)) === 0) return this.ReportWriteFailure(bank, page);
      } else {
        await this.WritePhatVendorByte(port, drv, 0x73, 0, 6);
        await this.ExecPhatSpiCommand(port, drv, 0x73, 0, 1, 0, 0);
        if ((await this.WaitPhatSpiStatus(port, drv, 0x73, 2)) === 1)
          return this.ReportWriteFailure(bank, page);
        await this.WritePhatVendorByte(port, drv, 0x73, 0, 2);
        await this.WritePhatVendorByte(port, drv, 0x73, 1, bank);
        await this.WritePhatVendorByte(port, drv, 0x73, 2, page);
        await this.WritePhatVendorByte(port, drv, 0x73, 3, 0);
        for (let j = 0; j < 0x100; j++)
          await this.WritePhatVendorByte(port, drv, 0x73, j + 4, image[j + page * 0x100 + bank * 0x10000]!);
        await this.ExecPhatSpiCommand(port, drv, 0x73, 1, 4, 0, 0);
        if ((await this.WaitPhatSpiStatus(port, drv, 0x73, 0)) === 1)
          return this.ReportWriteFailure(bank, page);
      }
    }
    this.logTextBox.AppendText('\r\n');
    this.ck3cpLine1 = 'Done! ';
    this.ck3cpLine2 = '';
  }
  return 0;
};
