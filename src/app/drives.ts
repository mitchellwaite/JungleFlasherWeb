// Form1's drive detection (Form1.h): IdentifySelectedDrive, DetectAtaHardDisk, SendAtapiDeviceReset,
// BytesToAsciiString, DetectDriveMake and its seven probes. Methods are added to Form1 (form1.ts) by module
// augmentation, as in ports.ts. What a probe does once it has found its drive (VerifyDriveKey, the key
// database, the Verified pictures) comes with that vendor's phase: the Samsung's is here (phase 6), the Hitachi's
// (phase 7).
//
// The Samsung probe logs and shows the drive key ("Key is: ...") as the original does, once the key has verified
// on the drive; nothing else here logs key bytes.

import {
  AtaContext,
  AtaDataIn,
  AtaNonData,
  AtapiDataIn,
  AtapiDataOut,
  AtapiNonData,
  InitAtaContext,
  ReadReg16,
  WriteReg8,
  type Ref,
} from '../ata/ata';
import { Application, CheckState, Cursors } from '../forms/core';
import { ParseHexValue } from '../firmware/format';
import { Registry } from '../storage/registry';
import { sleep } from '../time';
import { formatHexString } from './dvdkey';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    IdentifySelectedDrive(): Promise<number>;
    DetectAtaHardDisk(): Promise<number>;
    SendAtapiDeviceReset(): Promise<number>;
    BytesToAsciiString(data: Uint8Array, length: number): string;
    DetectDriveMake(): Promise<void>;
    DetectHitachiAndCheckKeyDb(): Promise<number>;
    DetectHitachi78Or79(): Promise<number>;
    DetectSamsungAndCheckKeyDb(): Promise<number>;
    DetectBenqDrive(): Promise<number>;
    DetectLiteOnDrive(): Promise<number>;
    DetectSlimDG16D4S(): Promise<number>;
    DetectSlimDG16D5S(): Promise<number>;
  }
}

/** The character's code, for the C's comparisons with 'D' and the like. */
function ch(c: string): number {
  return c.charCodeAt(0);
}

/**
 * channelList[ioPortComboBox->SelectedIndex]. The original's index is an unsigned int, so with nothing selected
 * it reads outside the list; here that is an empty channel.
 */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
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

Form1.prototype.IdentifySelectedDrive = async function (this: Form1): Promise<number> {
  // IdentifySelectedDrive
  let barcode: string;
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
  if (port === 0) {
    await WriteReg8(ctx.regs.features, 3);
    await sleep(1);
    await WriteReg8(ctx.regs.count, 1);
    await sleep(1);
    await WriteReg8(ctx.regs.command, 0xef);
    await sleep(50);
    await ReadReg16(ctx.regs.command); // st = (unsigned char)ReadReg16(...), which nothing reads again
  }
  this.mainToolTip.SetToolTip(this.spiLockButton, 'Lock/UnLock Slim Lite-On Spi ');
  this.spiLockButton.Enabled = false;
  this.spiLockButton.Text = '';
  if ((await this.DetectAtaHardDisk()) === 1) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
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
  if (data[8] === 0 || data[8] === 0xff) {
    setDriveLabels(this, 'No Drive Detected!', '', '', '');
  }
  if (data[8] === data[10] || data[8] === data[12] || data[8] === data[14] || data[8] === data[16]) {
    setDriveLabels(this, 'No Drive Detected!', '', '', '');
  }
  if (data[32] === ch('0') && data[33] === ch('0')) {
    if (data[34] === ch('5')) this.hitachiRev59RadioButton.Checked = true;
    else if (data[34] === ch('7')) this.hitachiRev79RadioButton.Checked = true;
    else if (data[34] === ch('4') && data[35] !== ch('0')) this.hitachiRev47RadioButton.Checked = true;
    else if (data[34] === ch('3') && data[35] === ch('6')) this.hitachiRev36RadioButton.Checked = true;
    else this.hitachiRev32RadioButton.Checked = true;
  }
  this.keyVerifiedPictureBox.Visible = false;
  this.keyNotFoundPictureBox.Visible = true;
  this.mtkVerifiedPictureBox.Visible = false;
  this.mtkNotFoundPictureBox.Visible = true;
  this.loadLastFileMenuItem.Enabled = false;
  this.openJobFolderMenuItem.Enabled = false;
  this.jobHistoryMenuItem.Enabled = false;
  this.openKeyDbRecordMenuItem.Enabled = false;
  this.mainToolTip.SetToolTip(this.keyVerifiedPictureBox, null);
  this.mainToolTip.SetToolTip(this.mtkVerifiedPictureBox, null);
  this.mtkDvdKeyStatusLabel.Text = 'Not Found';
  this.keyDvdKeyStatusLabel.Text = 'Not Found';
  this.keyDbKeyText = '';
  this.keyDbRecordIndex = '';
  this.keyDbLastFile = '';
  this.keyDbWorkingDir = '';
  // The original's test, kept as it is (docs/PLAN.md, bug 20): meant as "not DL10", it is false as soon as one
  // of bytes 24 to 27 is as in "DL10".
  if (data[24] !== ch('D') && data[25] !== ch('L') && data[26] !== ch('1') && data[27] !== ch('0'))
    await this.DetectDriveMake();
  if (data[42] === ch('D') && data[43] === ch('6') && data[46] === ch('C') && data[47] === ch('G')) {
    barcode = this.BytesToAsciiString(data.subarray(42), 17);
  } else if (
    (data[32] === ch('9') && data[33] === ch('5') && data[34] === ch('0') && data[35] === ch('4')) ||
    (data[32] === ch('0') && data[33] === ch('2') && data[34] === ch('2') && data[35] === ch('5')) ||
    (data[32] === ch('0') && data[33] === ch('2') && data[34] === ch('7') && data[35] === ch('2')) ||
    (data[32] === ch('0') && data[33] === ch('4') && data[34] === ch('0') && data[35] === ch('1')) ||
    (data[32] === ch('1') && data[33] === ch('0') && data[34] === ch('7') && data[35] === ch('1')) ||
    (data[32] === ch('1') && data[33] === ch('1') && data[34] === ch('7') && data[35] === ch('5')) ||
    (data[32] === ch('1') && data[33] === ch('5') && data[34] === ch('3') && data[35] === ch('2'))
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
  // The barcode's key database lookup: JF_KeyDB\SerList[barcode], then the record's Key, JobName, WorkingDir and
  // LastFile; the drive must accept the record's key (VerifyDriveKey) for it to be shown as found.
  let key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList');
  const listed = key.GetValue(barcode);
  let record: string;
  if (listed !== null) {
    record = listed;
    key.Close();
  } else {
    this.keyVerifiedPictureBox.Visible = false;
    this.keyNotFoundPictureBox.Visible = true;
    this.mtkVerifiedPictureBox.Visible = false;
    this.mtkNotFoundPictureBox.Visible = true;
    this.loadLastFileMenuItem.Enabled = false;
    this.openJobFolderMenuItem.Enabled = false;
    this.jobHistoryMenuItem.Enabled = false;
    this.openKeyDbRecordMenuItem.Enabled = false;
    this.mainToolTip.SetToolTip(this.keyVerifiedPictureBox, null);
    this.mainToolTip.SetToolTip(this.mtkVerifiedPictureBox, null);
    this.mtkDvdKeyStatusLabel.Text = 'Not Found';
    this.keyDvdKeyStatusLabel.Text = 'Not Found';
    this.Cursor = Cursors.Arrow;
    key.Close();
    return 1;
  }
  key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + record);
  // A record without a Key leaves the original's keyStr empty (its Substring then throws), one without a JobName
  // its uninitialised string: '' here.
  let keyStr = '';
  let jobName = '';
  const storedKey = key.GetValue('Key');
  if (storedKey !== null) {
    keyStr = storedKey;
    this.keyDbKeyText = keyStr;
  }
  const storedJob = key.GetValue('JobName');
  if (storedJob !== null) jobName = storedJob;
  const workingDir = key.GetValue('WorkingDir') ?? '';
  const lastFile = key.GetValue('LastFile') ?? '';
  const drvKey = new Uint8Array(16);
  const parsed = new Uint8Array(2);
  for (let i = 0; i < 32; i += 2) {
    if (keyStr.length < i + 2)
      throw new RangeError('Index and length must refer to a location within the string.');
    ParseHexValue(parsed, keyStr.slice(i, i + 2), 2);
    drvKey[i / 2] = parsed[0]!;
  }
  if ((await this.VerifyDriveKey(drvKey)) === 1) {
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
    key.Close();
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
    return 2;
  }
  return 1;
};

Form1.prototype.DetectAtaHardDisk = async function (this: Form1): Promise<number> {
  // DetectAtaHardDisk
  const swapped = new Uint8Array(512);
  const model = new Uint8Array(40);
  const model2 = new Uint8Array(40);
  const serial = new Uint8Array(20);
  const identify = new Uint8Array(512);
  const done: Ref = { value: 0 };
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 1000);
  if (await AtaDataIn(0xec, dev, null, null, 0x40, identify, done, 0x200, 0x200, 1, ctx)) {
    setDriveLabels(this, 'No Drive Detected!', '', '', '');
    return 0;
  }
  for (let k = 0; k < 0x200; k += 2) {
    swapped[k] = identify[k + 1] ?? 0;
    swapped[k + 1] = identify[k] ?? 0;
  }
  let p = swapped.subarray(54);
  // i and j are the original's one pair of counters for the model and then the serial number: the vendor and
  // model labels below use the serial number's values. Kept as it is.
  let i: number;
  let j: number;
  for (i = 0; i < 40; i++) {
    if (p[i] === 32) break;
    model[i] = p[i] ?? 0;
  }
  for (j = 0; j < 40 - i; j++) model2[j] = p[j + i + 1] ?? 0;
  p = swapped.subarray(20);
  for (i = 0; i < 20; i++) {
    if (p[i] !== 32) break;
  }
  for (j = 0; j < 20 - i; j++) serial[j] = p[j + i] ?? 0;
  setDriveLabels(
    this,
    this.BytesToAsciiString(model, i),
    this.BytesToAsciiString(model2, j),
    this.BytesToAsciiString(swapped.subarray(46), 8),
    this.BytesToAsciiString(serial, 20),
  );
  await this.DisableMtkFlashButtons();
  await this.DisableDvdKeyButtons();
  this.DisableHitachiOptions();
  this.usePortIoCheckBox.CheckState = CheckState.Unchecked;
  return 1;
};

Form1.prototype.SendAtapiDeviceReset = async function (this: Form1): Promise<number> {
  // SendAtapiDeviceReset
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 1000);
  if (await AtaNonData(8, dev, null, null, 0x40, 1, ctx)) return 0; // DEVICE RESET
  return 1;
};

Form1.prototype.BytesToAsciiString = function (this: Form1, data: Uint8Array, length: number): string {
  // BytesToAsciiString
  let text = '';
  for (let i = 0; i < length; i++) {
    const c = data[i] ?? 0;
    if (c >= 32 && c <= 126) text += String.fromCharCode(c);
    else text += ' ';
  }
  return text;
};

Form1.prototype.DetectDriveMake = async function (this: Form1): Promise<void> {
  // DetectDriveMake
  if ((await this.DetectHitachiAndCheckKeyDb()) === 1) {
    if (this.isFormReady === true) this.logTextBox.AppendText('Drive is Hitachi.. ' + '\r\n');
  } else if ((await this.DetectHitachi78Or79()) === 1) {
    if (this.isFormReady === true) this.logTextBox.AppendText('Drive is Hitachi.. 78/79 ' + '\r\n');
  } else if ((await this.DetectSamsungAndCheckKeyDb()) === 1) {
    if (this.isFormReady === true) this.logTextBox.AppendText('Drive is Samsung.. ' + '\r\n');
    this.phatCommandsRadioButton.Checked = true;
  } else if ((await this.DetectBenqDrive()) === 1) {
    if (this.isFormReady === true) this.logTextBox.AppendText('Drive is Benq.. ' + '\r\n');
    this.phatCommandsRadioButton.Checked = true;
  } else if ((await this.DetectSlimDG16D4S()) === 1) {
    if (this.isFormReady === true) this.logTextBox.AppendText('Drive is Slim Lite-On.. ' + '\r\n');
    if (this.slim2CommandsRadioButton.Checked === true) this.slimCommandsRadioButton.Checked = true;
  } else if ((await this.DetectSlimDG16D5S()) === 1) {
    if (this.isFormReady === true) this.logTextBox.AppendText('Drive is Slim Lite-On.. ' + '\r\n');
    if (this.slim2CommandsRadioButton.Visible === true) this.slim2CommandsRadioButton.Checked = true;
  } else if ((await this.DetectLiteOnDrive()) === 1) {
    if (this.isFormReady === true) this.logTextBox.AppendText('Drive is Lite-On.. ' + '\r\n');
    this.phatCommandsRadioButton.Checked = true;
  } else this.logTextBox.AppendText('Drive type Un-determined' + '\r\n');
};

Form1.prototype.DetectHitachiAndCheckKeyDb = async function (this: Form1): Promise<number> {
  // DetectHitachiAndCheckKeyDb
  const done: Ref = { value: 0 };
  const cdb = new Uint8Array(12);
  const drvKey = new Uint8Array(16);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 500);
  cdb[0] = 0xe7;
  cdb[1] = ch('H');
  cdb[2] = ch('I');
  cdb[3] = ch('T');
  cdb[4] = 1;
  cdb[6] = 0x91;
  cdb[7] = 0;
  cdb[8] = 0x4f;
  cdb[9] = 0;
  cdb[10] = 0;
  cdb[11] = 16;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, drvKey, done, 16, 1, ctx)) return 0;
  // Whether or not the key verifies, a successful read is a Hitachi (as the Samsung's, bug 13: kept).
  if ((await this.VerifyDriveKey(drvKey)) === 1) {
    const formattedText = formatHexString(drvKey, 16);
    if (this.isFormReady === true) this.logTextBox.AppendText('Drive key ' + formattedText + '\r\n');
    let key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList');
    let record = key.GetValue(formattedText);
    // `noJob` is never assigned: keyDbKeyText gets a null string (bug 13), '' here.
    const noJob = '';
    if (record === null) {
      const tip = 'Drive Key NOT in KeyDB ' + '\r\n' + 'Key is: ' + formattedText;
      this.mainToolTip.SetToolTip(this.keyVerifiedPictureBox, tip);
      this.mainToolTip.SetToolTip(this.mtkVerifiedPictureBox, tip);
      this.keyVerifiedPictureBox.Visible = true;
      this.keyNotFoundPictureBox.Visible = false;
      this.mtkVerifiedPictureBox.Visible = true;
      this.mtkNotFoundPictureBox.Visible = false;
      this.keyDbKeyText = noJob;
      this.mtkDvdKeyStatusLabel.Text = 'Verified';
      this.keyDvdKeyStatusLabel.Text = 'Verified';
      key.Close();
      this.Cursor = Cursors.Arrow;
      if (this.isFormReady === true)
        this.logTextBox.AppendText(
          '\r\n' +
            'Key NOT in KeyDB ' +
            '\r\n' +
            'Key is: ' +
            formattedText +
            '\r\n' +
            'Key has been tested and verified, thanks C4eva ! ' +
            '\r\n',
        );
      return 1;
    }
    key.Close();
    key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + record);
    // An unset JobName leaves the original's uninitialised string: '' here.
    const jobName = key.GetValue('JobName') ?? '';
    const workingDir = key.GetValue('WorkingDir') ?? '';
    const lastFile = key.GetValue('LastFile') ?? '';
    record = key.GetValue('Index') ?? record;
    const tip =
      'Drive Key found in KeyDB (' + record + ' - ' + jobName + ')' + '\r\n' + 'Key is: ' + formattedText;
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
    this.keyDbKeyText = noJob;
    this.keyDbRecordIndex = record;
    this.keyDbLastFile = lastFile;
    this.keyDbWorkingDir = workingDir;
    this.mtkDvdKeyStatusLabel.Text = 'Verified';
    this.keyDvdKeyStatusLabel.Text = 'Verified';
    key.Close();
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
          formattedText +
          '\r\n' +
          'Key has been tested and verified, thanks C4eva ! ' +
          '\r\n',
      );
  }
  return 1;
};

Form1.prototype.DetectHitachi78Or79 = async function (this: Form1): Promise<number> {
  // DetectHitachi78Or79
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 250);
  cdb[0] = 0xe7; // E7 'HIT' 30 90 90 D0 01: Mode B
  cdb[1] = ch('H');
  cdb[2] = ch('I');
  cdb[3] = ch('T');
  cdb[4] = 0x30;
  cdb[5] = 0x90;
  cdb[6] = 0x90;
  cdb[7] = 0xd0;
  cdb[8] = 1;
  if (await AtapiNonData(cdb, 12, dev, 1, ctx)) return 0;
  return 1;
};

Form1.prototype.DetectSamsungAndCheckKeyDb = async function (this: Form1): Promise<number> {
  // DetectSamsungAndCheckKeyDb
  const cdbLen = 12;
  const len = 16;
  const done: Ref = { value: 0 };
  const drvKey = new Uint8Array(16);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 250);
  cdb[0] = 0xff;
  cdb[1] = 8;
  cdb[2] = 5;
  cdb[4] = 5;
  cdb[5] = 1;
  cdb[6] = 3;
  cdb[8] = 4;
  cdb[9] = 7;
  if (await AtapiDataIn(cdb, cdbLen, dev, 0x200, drvKey, done, len, 1, ctx)) return 0;
  // Whether or not the key verifies, a successful read is a Samsung (docs/PLAN.md, bug 13: kept).
  if ((await this.VerifyDriveKey(drvKey)) === 1) {
    const formattedText = formatHexString(drvKey, 16);
    // `noJob` is never assigned: keyDbKeyText gets a null string (bug 13), '' here.
    const noJob = '';
    let key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList');
    let record = key.GetValue(formattedText);
    if (record === null) {
      const tip = 'Drive Key NOT in KeyDB ' + '\r\n' + 'Key is: ' + formattedText;
      this.mainToolTip.SetToolTip(this.keyVerifiedPictureBox, tip);
      this.mainToolTip.SetToolTip(this.mtkVerifiedPictureBox, tip);
      this.keyVerifiedPictureBox.Visible = true;
      this.keyNotFoundPictureBox.Visible = false;
      this.mtkVerifiedPictureBox.Visible = true;
      this.mtkNotFoundPictureBox.Visible = false;
      this.keyDbKeyText = noJob;
      this.mtkDvdKeyStatusLabel.Text = 'Verified';
      this.keyDvdKeyStatusLabel.Text = 'Verified';
      key.Close();
      this.Cursor = Cursors.Arrow;
      if (this.isFormReady === true)
        this.logTextBox.AppendText(
          '\r\n' +
            'Key NOT in KeyDB ' +
            '\r\n' +
            'Key is: ' +
            formattedText +
            '\r\n' +
            'Key has been tested and verified, thanks C4eva ! ' +
            '\r\n',
        );
      return 1;
    }
    key.Close();
    key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + record);
    // An unset JobName leaves the original's uninitialised string: '' here.
    const jobName = key.GetValue('JobName') ?? '';
    const workingDir = key.GetValue('WorkingDir') ?? '';
    const lastFile = key.GetValue('LastFile') ?? '';
    record = key.GetValue('Index') ?? record;
    const tip =
      'Drive Key found in KeyDB (' + record + ' - ' + jobName + ')' + '\r\n' + 'Key is: ' + formattedText;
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
    this.keyDbKeyText = noJob;
    this.keyDbRecordIndex = record;
    this.keyDbLastFile = lastFile;
    this.keyDbWorkingDir = workingDir;
    this.mtkDvdKeyStatusLabel.Text = 'Verified';
    this.keyDvdKeyStatusLabel.Text = 'Verified';
    key.Close();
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
          formattedText +
          '\r\n' +
          'Key has been tested and verified, thanks C4eva ! ' +
          '\r\n',
      );
  }
  return 1;
};

Form1.prototype.DetectBenqDrive = async function (this: Form1): Promise<number> {
  // DetectBenqDrive
  const data = Uint8Array.from({ length: 16 }, (_, i) => i);
  const done: Ref = { value: 0 };
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  if (channel.port === 0 && channel.secondary === 1) return 0;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 5000);
  cdb[0] = 0xfd;
  cdb[1] = 0x0f;
  cdb[2] = ch('B');
  cdb[3] = ch('E');
  cdb[4] = ch('N');
  cdb[5] = ch('Q');
  cdb[6] = 0;
  cdb[7] = 0;
  cdb[8] = 16;
  if (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 16, 1, ctx)) return 0;
  return 1;
};

Form1.prototype.DetectLiteOnDrive = async function (this: Form1): Promise<number> {
  // DetectLiteOnDrive
  const done: Ref = { value: 0 };
  const data = new Uint8Array(96);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 250);
  cdb[0] = 0x12;
  cdb[1] = 0;
  cdb[2] = 0;
  cdb[3] = 0;
  cdb[4] = 96;
  cdb[5] = 0xc0;
  cdb[6] = 0;
  cdb[7] = 0;
  cdb[8] = ch('P');
  cdb[9] = ch('L');
  cdb[10] = ch('D');
  cdb[11] = ch('S');
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 96, 1, ctx)) return 0;
  if (data[8] !== ch('P') || data[9] !== ch('L') || data[10] !== ch('D') || data[11] !== ch('S')) return 0;
  return 1;
};

/** DetectSlimDG16D4S and DetectSlimDG16D5S differ only in the model they compare INQUIRY bytes 16 to 23 with. */
async function detectSlim(form: Form1, model: string): Promise<number> {
  const done: Ref = { value: 0 };
  const data = new Uint8Array(116);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (form.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(form);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 250);
  cdb[0] = 0x12;
  cdb[1] = 0;
  cdb[2] = 0;
  cdb[3] = 0;
  cdb[4] = 116;
  cdb[5] = 0xc0;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 116, 1, ctx)) return 0;
  for (let i = 0; i < 8; i++) if (data[16 + i] !== ch(model.charAt(i))) return 0; // memcmp(data + 16, model, 8)
  return 1;
}

Form1.prototype.DetectSlimDG16D4S = async function (this: Form1): Promise<number> {
  // DetectSlimDG16D4S
  return detectSlim(this, 'DG-16D4S');
};

Form1.prototype.DetectSlimDG16D5S = async function (this: Form1): Promise<number> {
  // DetectSlimDG16D5S
  return detectSlim(this, 'DG-16D5S');
};
