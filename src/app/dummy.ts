// The DVDKey 32 tab's three Dummy buttons: Dummy from the files an extraction saved (dummyGenButton_Click,
// CreateDummyBin and the Load DVDKey Extracts dialog), Dummy from iXtreme (dummyFromIXtremeButton_Click,
// CreateDummyFromIxtreme, RequestIxtremeDriveKey) and Dummy from KeyDB (dummyFromKeyDbButton_Click,
// CreateDummyFromKeyDb, IdentifyDriveForKeyDbDummy, ScanKeyDbForDriveKey). Methods are added to Form1 (form1.ts)
// by module augmentation, as in ports.ts.
//
// What a browser changes:
// - The save dialog is the browser's save picker (files.ts): the log has the picked file's name where the original
//   has its full path (the only part of it a page is given), and Cancel is a null handle. The Load DVDKey Extracts
//   dialog (dialogs/dumpFile.ts) and the Barcode Search dialog (dialogs/commonBarcode.ts) are modal forms.
// - The key database is the registry's JF_KeyDB keys (storage/registry.ts, which keeps the same keys and value
//   names), as keys.ts reads and writes it.
// - Dropped: the CBT hook (SetWindowsHookEx/UnhookWindowsHookEx) that centres each message box,
//   Marshal::StringToHGlobalAnsi and Path::GetFullPath (a path is only needed to open the file: the save
//   dialog's handle stands for it), and the PC port branches' WinAPI calls.
// - The three buttons queue their work as an operation, as phatKeyButton_Click does (the original ran them on the
//   blocking UI thread). CreateDummyFromIxtreme and CreateDummyFromKeyDb are also what the CK3 Pro's LCD menu runs
//   (kits.ts's HandleCk3cpMenuButton, which runs each as its own operation).
//
// Not ported: CreateDummyFromDriveInfo, which no code calls.
//
// The drive's key is shown on the form and logged as the original does ("Extracted drive key ...", "Key is: ...");
// nothing here prints it anywhere else.
//
// The original's bugs and quirks kept: ScanKeyDbForDriveKey leaves the wait cursor when Escape aborts it, and
// IdentifyDriveForKeyDbDummy when it returns 1 after a key that doesn't verify (and 0 for a slim's blank barcode);
// a record's missing Key, JobName, WorkingDir or LastFile value keeps the last one read (a missing Key throws, as
// .NET's Substring on a null string does).
// Changed (docs/PLAN.md, "Bugs in the original"): CreateDummyBin, when the save dialog's file can't be opened,
// shows the "Can't open file" box and then writes to the null FILE* (a crash); here it stops after the box.
// And an OK on Load DVDKey Extracts that built no image (a file picked again and cancelled leaves OK enabled)
// would write a null buffer; here it ends the same way, before the save dialog.

import { AtaContext, AtapiDataIn, InitAtaContext, ReadReg16, WriteReg8, type Ref } from '../ata/ata';
import { Common_Barcode } from '../dialogs/commonBarcode';
import { DumpFile } from '../dialogs/dumpFile';
import { FormatAsciiText, FormatHexString, ParseHexValue } from '../firmware/format';
import { memcpy, memset } from '../firmware/mem';
import {
  Application,
  CheckState,
  Cursors,
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../forms/core';
import { GetAsyncKeyState, VK_ESCAPE } from '../forms/keyboard';
import { MessageBox } from '../forms/messagebox';
import { Registry } from '../storage/registry';
import { sleep } from '../time';
import { convertToInt } from './convert';
import { saveFileDialog, writeFileHandle } from './files';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';
import './dvdkey';
import './drives';
import './keys';
import './kits';
import './mtk';
import './ports';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    dummyGenButton_Click(): Promise<void>;
    CreateDummyBin(): Promise<void>;
    dummyFromIXtremeButton_Click(): Promise<void>;
    CreateDummyFromIxtreme(): Promise<void>;
    RequestIxtremeDriveKey(): Promise<number>;
    dummyFromKeyDbButton_Click(): Promise<void>;
    CreateDummyFromKeyDb(): Promise<void>;
    IdentifyDriveForKeyDbDummy(): Promise<number>;
    ScanKeyDbForDriveKey(): Promise<number>;
  }
}

/** The save dialog's filter, as the original sets it. */
const FIRMWARE_FILTER = 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*';

/** The character's code, for the C's comparisons with 'D' and the like. */
function ch(c: string): number {
  return c.charCodeAt(0);
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected the original reads outside the list. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

/** String::Substring(start, length) on a string that may be too short: .NET throws there, as the original does. */
function substring(value: string, start: number, length: number): string {
  if (value.length < start + length)
    throw new RangeError('Index and length must refer to a location within the string.');
  return value.slice(start, start + length);
}

/** The 16 bytes of a key's 32-character text, as the original's loop of Substring and ParseHexValue makes them. */
function keyFromText(text: string): Uint8Array {
  const key = new Uint8Array(16);
  const val = new Uint8Array(2);
  for (let i = 0; i < 32; i += 2) {
    ParseHexValue(val, substring(text, i, 2), 2);
    key[i / 2] = val[0]!;
  }
  return key;
}

/** The drive labels of the Key, MTK and Hitachi tabs (the original assigns each of the twelve in turn). */
function setDriveLabels(form: Form1, vendor: string, model: string, rev: string, reserved: string): void {
  form.keyDriveVendorLabel.Text = vendor;
  form.keyDriveModelLabel.Text = model;
  form.keyDriveRevLabel.Text = rev;
  form.keyDriveReservedLabel.Text = reserved;
  form.mtkDriveVendorLabel.Text = vendor;
  form.mtkDriveModelLabel.Text = model;
  form.mtkDriveRevLabel.Text = rev;
  form.mtkDriveReservedLabel.Text = reserved;
  form.hitachiDriveVendorLabel.Text = vendor;
  form.hitachiDriveModelLabel.Text = model;
  form.hitachiDriveRevLabel.Text = rev;
  form.hitachiDriveReservedLabel.Text = reserved;
}

/** The pictures, menu items, tool tips and status labels of a key that isn't in the key database. */
function showKeyNotFound(form: Form1): void {
  form.keyVerifiedPictureBox.Visible = false;
  form.keyNotFoundPictureBox.Visible = true;
  form.mtkVerifiedPictureBox.Visible = false;
  form.mtkNotFoundPictureBox.Visible = true;
  form.loadLastFileMenuItem.Enabled = false;
  form.openJobFolderMenuItem.Enabled = false;
  form.jobHistoryMenuItem.Enabled = false;
  form.openKeyDbRecordMenuItem.Enabled = false;
  form.mainToolTip.SetToolTip(form.keyVerifiedPictureBox, null);
  form.mainToolTip.SetToolTip(form.mtkVerifiedPictureBox, null);
  form.mtkDvdKeyStatusLabel.Text = 'Not Found';
  form.keyDvdKeyStatusLabel.Text = 'Not Found';
}

/** What CreateDummyFromIxtreme and CreateDummyFromKeyDb end with: a verified Target key goes straight to LO-Erase. */
async function autoLiteOnErase(form: Form1): Promise<void> {
  if (form.hasBackupFolder && (await form.VerifyDriveKey(form.slotPointers[1]!.key)) === 1) {
    form.mainTabControl.SelectedTab = form.Benq;
    form.keyVerifiedPictureBox.Visible = true;
    form.keyNotFoundPictureBox.Visible = false;
    form.mtkVerifiedPictureBox.Visible = true;
    form.mtkNotFoundPictureBox.Visible = false;
    form.mtkDvdKeyStatusLabel.Text = 'Verified';
    form.keyDvdKeyStatusLabel.Text = 'Verified';
    form.logTextBox.AppendText(
      'Target Key verified, thanks C4eva !' + '\r\n' + 'Proceeding with LO-Erase' + '\r\n',
    );
    await form.DisableMtkFlashButtons();
    try {
      await form.SendLiteOnErase();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      form.EnableMtkFlashButtons();
    }
  }
}

Form1.prototype.dummyGenButton_Click = async function (this: Form1): Promise<void> {
  // dummyGenButton_Click: queued as the other DVDKey 32 buttons are.
  await this.runOperation(async () => {
    await this.DisableDvdKeyButtons();
    try {
      await this.CreateDummyBin();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      this.EnableDvdKeyButtons();
    }
  });
};

Form1.prototype.CreateDummyBin = async function (this: Form1): Promise<void> {
  // CreateDummyBin: the Load DVDKey Extracts dialog, then the save dialog for dummy.bin, then the image is loaded
  // as Source.
  const dump = new DumpFile();
  dump.useWorkingFolder = this.hasBackupFolder;
  dump.workingFolder = this.workingFolderPath;
  // The folder behind workingFolder, where the dialog's file pickers start.
  if (this.hasBackupFolder) dump.workingFolderHandle = this.workingFolder;
  if ((await dump.ShowDialog(this)) !== DialogResult.OK) return;
  // The original writes whatever dummyImage points to, null when OK built no image; here it ends (see the header).
  const image = dump.dummyImage;
  if (!image) return;
  const handle = await saveFileDialog({
    filter: FIRMWARE_FILTER,
    fileName: 'dummy.bin',
    startIn: this.hasBackupFolder ? this.workingFolder : null,
    log: this.logTextBox,
  });
  if (!handle) return;
  if (!(await writeFileHandle(handle, image.slice(0, 0x40000)))) {
    // fopen failed: the original shows this box and then fwrites to the null FILE* (a crash). Here it stops.
    await MessageBox.Show(handle.name, "Can't open file", MessageBoxButtons.OK);
    return;
  }
  this.logTextBox.AppendText('\r\n' + 'Loading DVDkey source file ' + '\r\n');
  await this.LoadFirmwareBuffer(handle.name, 0, image);
  this.mainTabControl.SelectedTab = this.Firmtools;
};

Form1.prototype.dummyFromIXtremeButton_Click = async function (this: Form1): Promise<void> {
  // dummyFromIXtremeButton_Click
  await this.runOperation(async () => {
    await this.DisableDvdKeyButtons();
    try {
      await this.CreateDummyFromIxtreme();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      this.EnableDvdKeyButtons();
    }
  });
};

Form1.prototype.CreateDummyFromIxtreme = async function (this: Form1): Promise<void> {
  // CreateDummyFromIxtreme: the key of a drive that runs iXtreme (asked for with a vendor INQUIRY), then the same
  // files as the Extract Phat Key button, and a Dummy.bin from them.
  this.driveKeyStatusLabel.Text = '';
  this.driveKeyLabel.Text = '';
  await Application.DoEvents();
  await this.IdentifySelectedDrive();
  if (this.mtkDriveVendorLabel.Text === 'No Drive Detected!') {
    this.logTextBox.AppendText('\r\n' + 'No Drive Detected! DVDkey files extraction aborted! ' + '\r\n\r\n');
    await MessageBox.Show(
      '        No Drive Detected!' + '\n' + 'DVDkey files extraction aborted! ',
      'Dummy from iXtreme',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.mtkDriveVendorLabel.Text === 'Drive in Vendor Mode!') {
    this.logTextBox.AppendText(
      '\r\n' + 'Drive in Vendor Mode! DVDkey files extraction aborted! ' + '\r\n\r\n',
    );
    await MessageBox.Show(
      '        Drive in Vendor Mode!' + '\n' + 'DVDkey files extraction aborted! ',
      'Dummy from iXtreme',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.RequestIxtremeDriveKey()) === 0) {
    await MessageBox.Show(
      'iXtreme DVDkey extraction failed!' + '\n' + 'Power drive with tray half open. ',
      'Dummy from iXtreme',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    this.logTextBox.AppendText('\r\n' + 'iXtreme DVDkey extraction failed!' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) await this.SaveKeyBin();
  if ((await this.ReadAndSaveInquiry()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'DVDkey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadLiteonSecretInquiry()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'DVDkey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadAndSaveIdentify()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'DVDkey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadAndSaveSerialBlock()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'DVDkey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  await this.BuildDummyBin();
  await autoLiteOnErase(this);
};

Form1.prototype.RequestIxtremeDriveKey = async function (this: Form1): Promise<number> {
  // RequestIxtremeDriveKey: INQUIRY (CDB 12 00 00 00 24 00 00 00 00 'I' 'X' 01) answered with the drive key and 18
  // characters of iXtreme's version by a drive whose firmware is iXtreme; any other drive answers the plain INQUIRY.
  const done: Ref = { value: 0 };
  const data = new Uint8Array(48);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  // The original reads comPortComboBox's SelectedIndex here and never uses it.
  if ((await this.HalfTrayViaComDevice()) === 1) await sleep(500);
  const dev = channel.drive === 0xa0 ? 0 : 0x10;
  InitAtaContext(ctx, port, 0, 1, 10000);
  this.logTextBox.AppendText(
    'Sending iXtreme DVDkey request to port ' + this.keyPortAddressLabel.Text + '\r\n',
  );
  cdb[0] = 0x12; // INQUIRY ... 'IX' 01: iXtreme's key request
  cdb[4] = 36;
  cdb[9] = ch('I');
  cdb[10] = ch('X');
  cdb[11] = 1;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 48, 1, ctx)) return 0;
  if (data[0] === 5 && data[1] === 0x80 && data[2] === 0 && data[3] === 0x32) return 0; // a plain INQUIRY answer
  const slot = this.slotPointers[2]!;
  memcpy(slot.key, data, 16);
  memset(slot.firmwareVersion, 0, 32);
  memcpy(slot.firmwareVersion, data.subarray(16), 18);
  const keyText = FormatHexString(data, 16, 0);
  this.driveKeyStatusLabel.Text = 'Good';
  this.driveKeyLabel.Text = keyText;
  this.logTextBox.AppendText('\r\n' + 'Extracted drive key ' + keyText + '\r\n\r\n');
  this.logTextBox.AppendText(FormatAsciiText(data.subarray(16), 18) + '\r\n\r\n');
  return 1;
};

Form1.prototype.dummyFromKeyDbButton_Click = async function (this: Form1): Promise<void> {
  // dummyFromKeyDbButton_Click
  await this.runOperation(async () => {
    await this.DisableDvdKeyButtons();
    try {
      await this.CreateDummyFromKeyDb();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      this.EnableDvdKeyButtons();
    }
  });
};

Form1.prototype.CreateDummyFromKeyDb = async function (this: Form1): Promise<void> {
  // CreateDummyFromKeyDb: the drive's key from the key database (by the drive's barcode, else by trying every key),
  // then the same files as the Extract Phat Key button, and a Dummy.bin from them.
  this.driveKeyStatusLabel.Text = '';
  this.driveKeyLabel.Text = '';
  await Application.DoEvents();
  const found = await this.IdentifyDriveForKeyDbDummy();
  if (found === 2) {
    this.logTextBox.AppendText('\r\n' + 'Lite-On barcode found, key verified, thanks C4eva ! ' + '\r\n');
  } else if (found === 1) {
    const answer = await MessageBox.Show(
      'Lite-On barcode not found in KeyDB !' +
        '\n' +
        'Do you wish to try all DB keys for a match.' +
        '\n' +
        'This could take a while',
      'Dummy from KeyDB',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Question,
    );
    if (answer === DialogResult.No) return;
    if ((await this.ScanKeyDbForDriveKey()) === 0) return;
    this.logTextBox.AppendText('\r\n');
  } else return;
  memcpy(this.slotPointers[2]!.key, keyFromText(this.keyDbKeyText), 16);
  if ((await this.DetectLiteOnDrive()) === 0) return;
  if ((await this.ReadLiteonSecretInquiry()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'Dummy from KeyDB files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) await this.SaveKeyBin();
  if ((await this.ReadAndSaveInquiry()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'Dummy from KeyDB files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadAndSaveIdentify()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'Dummy from KeyDB files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadAndSaveSerialBlock()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'Dummy from KeyDB files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  await this.BuildDummyBin();
  await autoLiteOnErase(this);
};

Form1.prototype.IdentifyDriveForKeyDbDummy = async function (this: Form1): Promise<number> {
  // IdentifyDriveForKeyDbDummy: IdentifySelectedDrive's detection (without its SET FEATURES), then the key database
  // lookup by the Lite-On's barcode. Returns 0 for no drive or a drive in vendor mode, 1 for a drive whose barcode
  // or key isn't in the database (or that has none), 2 for a key found in it and verified.
  let barcode: string;
  let record = '';
  let keyStr = '';
  let jobName = '';
  let workingDir = '';
  let lastFile = '';
  const done: Ref = { value: 0 };
  const data = new Uint8Array(116);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  this.Cursor = Cursors.WaitCursor;
  await sleep(100);
  let st = 0;
  if (channel.port === 0 && channel.secondary === 1) await this.SendAtapiDeviceReset();
  InitAtaContext(ctx, port, 0, 1, 1000);
  await WriteReg8(ctx.regs.command, st);
  await sleep(1);
  await WriteReg8(ctx.regs.device, drv);
  await sleep(500);
  st = (await ReadReg16(ctx.regs.command)) & 0xff;
  if (st === 0x70 || st === 0x72 || st === 0x73) {
    setDriveLabels(this, 'Drive in Vendor Mode!', '', '', '');
    if (this.doDeviceIdCheckBox.CheckState === CheckState.Checked) await this.QueryFlashDeviceId();
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  this.mainToolTip.SetToolTip(this.spiLockButton, 'Lock/UnLock Slim Lite-On Spi ');
  this.spiLockButton.Enabled = false;
  this.spiLockButton.Text = '';
  if ((await this.DetectAtaHardDisk()) === 1) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  const dev = channel.drive === 0xa0 ? 0 : 0x10;
  cdb.fill(0);
  cdb[0] = 0x12;
  cdb[1] = 0;
  cdb[2] = 0;
  cdb[3] = 0;
  cdb[4] = 96;
  cdb[5] = 0xc0;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 96, 1, ctx)) {
    setDriveLabels(this, 'No Drive Detected!', '', '', '');
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  setDriveLabels(
    this,
    this.BytesToAsciiString(data.subarray(8), 8),
    this.BytesToAsciiString(data.subarray(16), 16),
    this.BytesToAsciiString(data.subarray(32), 4),
    this.BytesToAsciiString(data.subarray(36), 20),
  );
  await Application.DoEvents();
  if (data[8] === 0 || data[8] === 0xff) setDriveLabels(this, 'No Drive Detected!', '', '', '');
  if (data[8] === data[10] || data[8] === data[12] || data[8] === data[14] || data[8] === data[16])
    setDriveLabels(this, 'No Drive Detected!', '', '', '');
  if (data[32] === ch('0') && data[33] === ch('0')) {
    if (data[34] === ch('5')) this.hitachiRev59RadioButton.Checked = true;
    else if (data[34] === ch('7')) this.hitachiRev79RadioButton.Checked = true;
    else if (data[34] === ch('4') && data[35] !== ch('0')) this.hitachiRev47RadioButton.Checked = true;
    else if (data[34] === ch('3') && data[35] === ch('6')) this.hitachiRev36RadioButton.Checked = true;
    else this.hitachiRev32RadioButton.Checked = true;
  }
  showKeyNotFound(this);
  this.keyDbKeyText = '';
  this.keyDbRecordIndex = '';
  this.keyDbLastFile = '';
  this.keyDbWorkingDir = '';
  if (channel.port === 0 && channel.secondary === 1) {
    this.Cursor = Cursors.Arrow;
    return 1;
  }
  await this.DetectDriveMake();
  if (data[42] === ch('D') && data[43] === ch('6') && data[46] === ch('C') && data[47] === ch('G')) {
    barcode = this.BytesToAsciiString(data.subarray(42), 17);
  } else if (
    (data[32] === ch('9') && data[33] === ch('5') && data[34] === ch('0') && data[35] === ch('4')) ||
    (data[32] === ch('0') && data[33] === ch('2') && data[34] === ch('2') && data[35] === ch('5')) ||
    (data[32] === ch('0') && data[33] === ch('2') && data[34] === ch('7') && data[35] === ch('2')) ||
    (data[32] === ch('0') && data[33] === ch('4') && data[34] === ch('0') && data[35] === ch('1')) ||
    (data[32] === ch('1') && data[33] === ch('0') && data[34] === ch('7') && data[35] === ch('1'))
  ) {
    cdb.fill(0);
    cdb[0] = 0x12;
    cdb[1] = 0;
    cdb[2] = 0;
    cdb[3] = 0;
    cdb[4] = 116;
    cdb[5] = 0xc0;
    if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 116, 1, ctx)) {
      this.Cursor = Cursors.Arrow;
      return 0;
    }
    // The original returns here without setting the cursor back: it stays the wait cursor.
    if (data[96] === 0xff && data[97] === 0xff) return 0;
    barcode = this.BytesToAsciiString(data.subarray(96), 17);
  } else {
    this.Cursor = Cursors.Arrow;
    return 1;
  }

  /** The record a barcode is listed under (JF_KeyDB\SerList), or null. */
  const listedRecord = (text: string): string | null => {
    const list = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList');
    const value = list.GetValue(text);
    list.Close();
    return value;
  };
  /** The record's Key, JobName, WorkingDir and LastFile, as the original reads them (a missing value keeps the last). */
  const readRecord = (): Uint8Array => {
    const key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + record);
    const text = key.GetValue('Key');
    if (text !== null) {
      keyStr = text;
      this.keyDbKeyText = keyStr;
    }
    const job = key.GetValue('JobName');
    if (job !== null) jobName = job;
    workingDir = key.GetValue('WorkingDir') ?? '';
    lastFile = key.GetValue('LastFile') ?? '';
    return keyFromText(keyStr);
  };
  /** The key verified: the pictures, tool tips, menu items and the key database fields. */
  const showFound = (): void => {
    const tip =
      'Drive Barcode found in KeyDB (' +
      record +
      ' - ' +
      jobName +
      ')' +
      '\r\n' +
      'Barcode is: ' +
      barcode +
      '\r\n' +
      'Key is: ' +
      keyStr;
    this.mainToolTip.SetToolTip(this.keyVerifiedPictureBox, tip);
    this.mainToolTip.SetToolTip(this.mtkVerifiedPictureBox, tip);
    this.keyVerifiedPictureBox.Visible = true;
    this.keyNotFoundPictureBox.Visible = false;
    this.mtkVerifiedPictureBox.Visible = true;
    this.mtkNotFoundPictureBox.Visible = false;
    if (lastFile !== '') this.loadLastFileMenuItem.Enabled = true;
    this.openJobFolderMenuItem.Enabled = true;
    this.jobHistoryMenuItem.Enabled = true;
    this.openKeyDbRecordMenuItem.Enabled = true;
    this.mtkDvdKeyStatusLabel.Text = 'Verified';
    this.keyDvdKeyStatusLabel.Text = 'Verified';
    this.keyDbKeyText = keyStr;
    this.keyDbRecordIndex = record;
    this.keyDbLastFile = lastFile;
    this.keyDbWorkingDir = workingDir;
    this.Cursor = Cursors.Arrow;
    if (this.isFormReady === true)
      this.logTextBox.AppendText(
        '\r\n' +
          'Key found in KeyDB at record (' +
          record +
          ' - ' +
          jobName +
          ')' +
          '\r\n' +
          'Key is: ' +
          keyStr +
          '\r\n' +
          'Key has been tested and verified, thanks C4eva ! ' +
          '\r\n',
      );
  };

  const listed = listedRecord(barcode);
  if (listed === null) {
    showKeyNotFound(this);
    keyStr = '';
    this.Cursor = Cursors.Arrow;
    return 1;
  }
  record = listed;
  if ((await this.VerifyDriveKey(readRecord())) === 1) {
    showFound();
    return 2;
  }
  if (barcode === 'D608CG73880800348' && this.isFormReady === true) {
    const answer = await MessageBox.Show(
      'Barcode is common to all Lite-On DG-16D2S following the 13146 System update' +
        '\n' +
        'Key DB entrys from before update may exist and match' +
        '\n' +
        'Click YES to manually enter and search for the Case Barcode.',
      'Dummy-From-KeyDB',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Question,
      MessageBoxDefaultButton.Button1,
    );
    if (answer === DialogResult.Yes) {
      const form = new Common_Barcode();
      if ((await form.ShowDialog(this)) === DialogResult.OK) {
        barcode = form.coverBarcodeTextBox.Text;
        barcode = substring(barcode, 0, 17);
        const again = listedRecord(barcode);
        if (again === null) {
          showKeyNotFound(this);
          keyStr = '';
          this.Cursor = Cursors.Arrow;
          return 1;
        }
        record = again;
      }
    }
  }
  if ((await this.VerifyDriveKey(readRecord())) === 1) {
    showFound();
    return 2;
  }
  // The original returns here without setting the cursor back: it stays the wait cursor.
  return 1;
};

Form1.prototype.ScanKeyDbForDriveKey = async function (this: Form1): Promise<number> {
  // ScanKeyDbForDriveKey: VerifyDriveKey with each key of the key database, in the order of its records, until the
  // drive accepts one (Escape stops it). The key is kept in keyDbKeyText.
  let keyText = '';
  let jobName = '';
  let workDir: string;
  let lastFile: string;
  let key = Registry.CurrentUser.CreateSubKey('JF_KeyDB');
  const indexText = key.GetValue('Index');
  if (indexText === null) return 0;
  let count = convertToInt(indexText);
  count++;
  this.Cursor = Cursors.WaitCursor;
  this.logTextBox.AppendText('Scanning KeyDB and testing ' + indexText + ' keys' + '\r\n');
  this.keyVerifiedPictureBox.Visible = false;
  this.keyNotFoundPictureBox.Visible = true;
  this.mtkVerifiedPictureBox.Visible = false;
  this.mtkNotFoundPictureBox.Visible = true;
  this.loadLastFileMenuItem.Enabled = false;
  this.openJobFolderMenuItem.Enabled = false;
  this.jobHistoryMenuItem.Enabled = false;
  this.openKeyDbRecordMenuItem.Enabled = false;
  this.mtkDvdKeyStatusLabel.Text = 'Not Found';
  this.keyDvdKeyStatusLabel.Text = 'Not Found';
  this.keyDbKeyText = '';
  this.keyDbRecordIndex = '';
  this.keyDbLastFile = '';
  this.keyDbWorkingDir = '';
  this.mainToolTip.SetToolTip(this.keyVerifiedPictureBox, null);
  this.mainToolTip.SetToolTip(this.mtkVerifiedPictureBox, null);
  for (let i = 1; i < count; i++) {
    if (GetAsyncKeyState(VK_ESCAPE)) {
      // The cursor stays the wait cursor, as in the original.
      this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
      return 0;
    }
    await Application.DoEvents();
    key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + String(i));
    this.logTextBox.AppendText('.');
    // A missing value keeps the one the last record gave.
    keyText = key.GetValue('Key') ?? keyText;
    jobName = key.GetValue('JobName') ?? jobName;
    workDir = key.GetValue('WorkingDir') ?? '';
    lastFile = key.GetValue('LastFile') ?? '';
    const driveKey = keyFromText(keyText);
    if ((await this.VerifyDriveKey(driveKey)) === 1) {
      const tip =
        'Drive Key found in KeyDB (' + String(i) + ' - ' + jobName + ')' + '\r\n' + 'Key is: ' + keyText;
      this.mainToolTip.SetToolTip(this.keyVerifiedPictureBox, tip);
      this.mainToolTip.SetToolTip(this.mtkVerifiedPictureBox, tip);
      this.keyVerifiedPictureBox.Visible = true;
      this.keyNotFoundPictureBox.Visible = false;
      this.mtkVerifiedPictureBox.Visible = true;
      this.mtkNotFoundPictureBox.Visible = false;
      if (lastFile !== '') this.loadLastFileMenuItem.Enabled = true;
      this.openJobFolderMenuItem.Enabled = true;
      this.jobHistoryMenuItem.Enabled = true;
      this.openKeyDbRecordMenuItem.Enabled = true;
      this.keyDbKeyText = keyText;
      this.keyDbRecordIndex = String(i);
      this.keyDbLastFile = lastFile;
      this.keyDbWorkingDir = workDir;
      this.mtkDvdKeyStatusLabel.Text = 'Verified';
      this.keyDvdKeyStatusLabel.Text = 'Verified';
      key.Close();
      this.Cursor = Cursors.Arrow;
      this.logTextBox.AppendText(
        '\r\n' +
          'Key found in KeyDB at record (' +
          String(i) +
          ' - ' +
          jobName +
          ')' +
          '\r\n' +
          'Key is: ' +
          keyText +
          '\r\n' +
          'Key has been tested and verified, thanks C4eva ! ' +
          '\r\n',
      );
      return 1;
    }
  }
  this.logTextBox.AppendText('\r\n' + 'Key was not found' + '\r\n');
  key.Close();
  this.Cursor = Cursors.Arrow;
  return 0;
};
