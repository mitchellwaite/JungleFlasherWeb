// Verifying a drive key (VerifyDriveKey, the Verify Key menu items), reading the drive's serial from INQUIRY,
// and the key database's minimum (phase 4c, 4e): the original keeps the database in the registry (HKCU\JF_KeyDB),
// here storage/registry.ts's Registry, which keeps the same keys and value names in localStorage until phase 8
// moves the database to IndexedDB. Methods are added to Form1 (form1.ts) by module augmentation, as in ports.ts.
//
// The key is shown and logged as the original does ("Key is: ..."); nothing here prints it anywhere else.
//
// Dropped: the CBT hook (SetWindowsHookEx/UnhookWindowsHookEx) that centres each message box.

import { AtaContext, AtapiDataIn, AtapiDataOut, InitAtaContext, type Ref } from '../ata/ata';
import { AesDecryptCbcBlock, AesEncryptCbcBlock } from '../crypto/aes';
import { Common_Barcode } from '../dialogs/commonBarcode';
import {
  Cursors,
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { FormatHexDump } from '../firmware/format';
import { memcmp, memcpy, memset } from '../firmware/mem';
import { GetDirectoryName, GetFileName } from '../firmware/path';
import { cString } from '../firmware/slot';
import { Registry } from '../storage/registry';
import { convertToInt } from './convert';
import { asctime, Form1 } from './form1';
import { AtaChannelInfo } from './structs';
import './ports';

declare module './form1' {
  interface Form1 {
    ReadDriveSerialFromInquiry(): Promise<number>;
    VerifyDriveKey(key: Uint8Array): Promise<number>;
    VerifyPhatDriveKey(key: Uint8Array): Promise<number>;
    NextKeyDatabaseIndex(): number;
    GetOrAddKeyDatabaseIndex(keyText: string): Promise<number>;
    SaveKeyDatabaseEntry(job: number): void;
    AddSourceKeyToDatabase(): Promise<void>;
    sourceVerifyKeyMenuItem_Click(): Promise<void>;
    targetVerifyKeyMenuItem_Click(): Promise<void>;
    sourceUpdateKeyDbMenuItem_Click(): Promise<void>;
  }
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected the original reads outside the list. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

/** String::Substring(0, length) on a string that may be shorter: .NET throws there, as the original does. */
function substring(value: string, length: number): string {
  if (value.length < length)
    throw new RangeError('Index and length must refer to a location within the string.');
  return value.slice(0, length);
}

Form1.prototype.ReadDriveSerialFromInquiry = async function (this: Form1): Promise<number> {
  // ReadDriveSerialFromInquiry: INQUIRY's 20 bytes at 42 (the drive's barcode) into slot 2's serial.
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
  InitAtaContext(ctx, port, 0, 1, 1000);
  cdb[0] = 0x12;
  cdb[1] = 0;
  cdb[2] = 0;
  cdb[3] = 0;
  cdb[4] = 96;
  cdb[5] = 0xc0;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 96, 1, ctx)) return 0;
  const info = new Uint8Array(20).fill(0xff);
  memcpy(info, data.subarray(42), 20);
  memcpy(this.slotPointers[2]!.serial, info, 20);
  FormatHexDump(info, 20, 0); // its text is not used
  return 1;
};

Form1.prototype.VerifyDriveKey = async function (this: Form1, key: Uint8Array): Promise<number> {
  // VerifyDriveKey
  if (memcmp(this.keyDriveModelLabel.Text.slice(0, 8), 'DG-16D5S', 8) === 0) {
    // Phase 11 (Slim2): if (VerifySlimDriveKey(key) == 1) return 1.
  } else {
    if ((await this.VerifyPhatDriveKey(key)) === 1) return 1;
  }
  return 0;
};

Form1.prototype.VerifyPhatDriveKey = async function (this: Form1, key: Uint8Array): Promise<number> {
  // VerifyPhatDriveKey: MODE SELECT page 0x3B with two AES blocks encrypted with the drive key, then MODE SENSE
  // of the same page: a drive that holds the key answers with blocks that decrypt, under JungleFlasher's own
  // session constant, to the constants this sent.
  const done: Ref = { value: 0 };
  const resp = new Uint8Array(58);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();
  const commadore = Uint8Array.of(...Array.from('Commadore 4 ever', (c) => c.charCodeAt(0)));
  const jungle = Uint8Array.of(...Array.from('Jungle Flasher ', (c) => c.charCodeAt(0)), 0);
  const iv = Uint8Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
  const plain = new Uint8Array(16);
  const zero = new Uint8Array(16);
  const req = new Uint8Array(58);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  const drv = channel.drive;
  let dev: number;
  if (drv === 0xa0) dev = 0;
  else dev = 0x10;
  InitAtaContext(ctx, port, 0, 1, 10000);
  this.Cursor = Cursors.WaitCursor;
  req[8] = 0x3b; // the page
  req[9] = 48;
  AesEncryptCbcBlock(key, iv, jungle, req.subarray(10));
  AesEncryptCbcBlock(key, req.subarray(10), commadore, req.subarray(26));
  memcpy(req.subarray(42), iv, 16);
  memset(cdb, 0, 12);
  cdb[0] = 0x55;
  cdb[8] = 58;
  if (
    (await AtapiDataOut(cdb, 12, dev, 0x200, req, done, 58, 1, ctx)) &&
    (await AtapiDataOut(cdb, 12, dev, 0x200, req, done, 58, 1, ctx))
  ) {
    this.logTextBox.AppendText('\r\n' + 'Stage 1 failed' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  if (channel.port === 0 && channel.secondary === 1) await this.SendX360UsbCommand(88);
  memset(resp, 0, 58);
  memset(cdb, 0, 12);
  cdb[0] = 0x5a;
  cdb[2] = 0x3b;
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

// -------------------------------------------------------------------------------------------------
// The key database (HKCU\JF_KeyDB): "Index" (the last record's number), "KeyList" (key text -> record),
// "SerList" (a drive's barcode -> record) and one key per record, named by its number.

Form1.prototype.NextKeyDatabaseIndex = function (this: Form1): number {
  // NextKeyDatabaseIndex
  const key = Registry.CurrentUser.CreateSubKey('JF_KeyDB');
  let index: number;
  const current = key.GetValue('Index');
  if (current !== null) {
    index = convertToInt(current) + 1;
    key.SetValue('Index', String(index));
  } else {
    index = 1;
    key.SetValue('Index', '1');
  }
  key.Close();
  return index;
};

Form1.prototype.GetOrAddKeyDatabaseIndex = async function (this: Form1, keyText: string): Promise<number> {
  // GetOrAddKeyDatabaseIndex
  const source = this.slotPointers[0]!;
  let value: string;
  let job: number;
  let key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList');
  const known = key.GetValue(keyText);
  if (known !== null) {
    value = known;
    job = convertToInt(value);
  } else {
    job = this.NextKeyDatabaseIndex();
    value = String(job);
    key.SetValue(keyText, value);
  }
  key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList');
  if (source.type === 4 && source.serial[0] !== 0 && source.serial[0] !== 0xff) {
    const serial = cString(source.serial);
    key.SetValue(substring(serial, 17), value);
    if (serial === 'D608CG73880800348' && this.isFormReady === true) {
      const answer = await MessageBox.Show(
        'Barcode is common to all Lite-On DG-16D2S following the 13146 System update' +
          '\n' +
          'Do you wish to enter the actual barcode as a second Key DB Barcode entry' +
          '\n' +
          'Click YES to manually enter and include the Case Barcode.',
        'PhatKey',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button1,
      );
      if (answer === DialogResult.Yes) {
        const barcode = new Common_Barcode();
        if ((await barcode.ShowDialog(this)) === DialogResult.OK) {
          // serial->Substring(0, 17) twice, as the original does: it throws on a shorter text.
          const cover = substring(barcode.coverBarcodeTextBox.Text, 17);
          key.SetValue(substring(cover, 17), value);
        }
      }
    }
  }
  if (source.type !== 4 && source.spoofType === 4 && source.serial[0] !== 0 && source.serial[0] !== 0xff) {
    const liteonSerial = new Uint8Array(20);
    memcpy(liteonSerial, source.inquiry.subarray(42), 20);
    key.SetValue(substring(cString(liteonSerial), 17), value);
  }
  if (source.type === 5 && source.serial[0] !== 0 && source.serial[0] !== 0xff) {
    key.SetValue(substring(cString(source.serial), 17), value);
  }
  if (source.type === 6 && source.serial[0] !== 0 && source.serial[0] !== 0xff) {
    key.SetValue(substring(cString(source.serial), 17), value);
  }
  key.Close();
  return job;
};

Form1.prototype.SaveKeyDatabaseEntry = function (this: Form1, job: number): void {
  // SaveKeyDatabaseEntry: the Source's key, offset, drive, firmware and spoof into record `job`.
  const keyText = this.sourceKeyTextBox.Text;
  const keyLoc = this.sourceKeyOffsetLabel.Text;
  const vendor = this.sourceVendorLabel.Text;
  const model = this.sourceModelLabel.Text;
  const rev = this.sourceRevLabel.Text;
  const type = this.sourceFirmwareTypeLabel.Text;
  const osig = this.sourceOsigLabel.Text;
  const spoof = this.sourceSpoofOsigLabel.Text;
  const lastFile = this.sourcePathTextBox.Text;
  let n = 0;
  const index = String(job);
  const key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + index);
  if (key.GetValue('Key') !== null) {
    if (key.GetValue('Date1') === null && key.GetValue('Updated') !== null)
      key.SetValue('Date1', key.GetValue('Updated') ?? '');
    const updated = asctime(new Date());
    key.SetValue('Updated', updated);
    this.logTextBox.AppendText('Key database updated' + '\r\n\r\n');
    this.advSourceKeyOffsetCaptionLabel.Text = 'DVD Key @';
    for (;;) {
      n++;
      if (key.GetValue('Date' + String(n)) === null) {
        key.SetValue('Date' + String(n), updated);
        break;
      }
    }
    key.SetValue('LastFile', lastFile);
  } else {
    key.SetValue('Index', index);
    key.SetValue('Key', keyText);
    key.SetValue('KeyLoc', keyLoc);
    key.SetValue('Vendor', vendor);
    key.SetValue('Model', model);
    key.SetValue('Rev', rev);
    key.SetValue('Type', type);
    key.SetValue('Osig', osig);
    key.SetValue('LastFile', lastFile);
    if (osig !== spoof) key.SetValue('Spoof', spoof);
    key.SetValue('Created', asctime(new Date()));
    this.logTextBox.AppendText('Key added to database' + '\r\n\r\n');
    this.advSourceKeyOffsetCaptionLabel.Text = 'DVD Key *';
  }
  let jobName: string;
  let workDir: string;
  if (this.hasBackupFolder) {
    if (this.currentJobName === '') {
      jobName = 'N/A';
      workDir = 'N/A';
      if (this.sourcePathTextBox.TextLength) {
        workDir = GetDirectoryName(this.sourcePathTextBox.Text);
        jobName = GetFileName(workDir);
      }
    } else {
      jobName = this.currentJobName;
      workDir = this.workingFolderPath;
    }
  } else if (this.sourcePathTextBox.TextLength) {
    workDir = GetDirectoryName(this.sourcePathTextBox.Text);
    jobName = GetFileName(workDir);
  } else {
    workDir = 'N/A';
    jobName = 'N/A';
  }
  key.SetValue('JobName', jobName);
  key.SetValue('WorkingDir', workDir);
  key.Close();
};

Form1.prototype.AddSourceKeyToDatabase = async function (this: Form1): Promise<void> {
  // AddSourceKeyToDatabase
  if (this.isKeyDbDisabled === true) return;
  if (this.sourceKeyTextBox.TextLength === 0) return;
  const job = await this.GetOrAddKeyDatabaseIndex(this.sourceKeyTextBox.Text);
  this.SaveKeyDatabaseEntry(job);
};

Form1.prototype.sourceUpdateKeyDbMenuItem_Click = async function (this: Form1): Promise<void> {
  // sourceUpdateKeyDbMenuItem_Click
  if (this.isKeyDbDisabled !== true) await this.AddSourceKeyToDatabase();
};

// -------------------------------------------------------------------------------------------------
// Verify Key (the Source and Target menus)

/**
 * sourceVerifyKeyMenuItem_Click and targetVerifyKeyMenuItem_Click: the same code over the Source's key and text
 * ("Source") or the Target's ("Target").
 */
async function verifyKeyMenuItem(form: Form1, slot: 0 | 1): Promise<void> {
  const which = slot === 0 ? 'Source' : 'Target';
  if ((await form.ReadDriveSerialFromInquiry()) === 0) {
    form.logTextBox.AppendText('No drive present on port ' + form.mtkIoPortComboBox.Text + '\r\n\r\n');
    return;
  }
  form.logTextBox.AppendText(
    'Attempting to verify ' + which + ' Key to drive on port ' + form.mtkIoPortComboBox.Text + '\r\n',
  );
  const keyText = slot === 0 ? form.sourceKeyTextBox.Text : form.targetKeyTextBox.Text;
  if ((await form.VerifyDriveKey(form.slotPointers[slot]!.key)) === 1) {
    let key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList');
    let index: string;
    const listed = key.GetValue(keyText);
    if (listed !== null) index = listed;
    else {
      form.mainToolTip.SetToolTip(
        form.keyVerifiedPictureBox,
        'Drive Key NOT in KeyDB ' + '\r\n' + 'Key is: ' + keyText,
      );
      form.mainToolTip.SetToolTip(
        form.mtkVerifiedPictureBox,
        'Drive Key NOT in KeyDB ' + '\r\n' + 'Key is: ' + keyText,
      );
      form.keyVerifiedPictureBox.Visible = true;
      form.keyNotFoundPictureBox.Visible = false;
      form.mtkVerifiedPictureBox.Visible = true;
      form.mtkNotFoundPictureBox.Visible = false;
      form.keyDbKeyText = keyText;
      form.mtkDvdKeyStatusLabel.Text = 'Verified';
      form.keyDvdKeyStatusLabel.Text = 'Verified';
      key.Close();
      form.Cursor = Cursors.Arrow;
      if (form.isFormReady === true)
        form.logTextBox.AppendText(
          '\r\n' +
            'Key NOT in KeyDB ' +
            '\r\n' +
            'Key is: ' +
            keyText +
            '\r\n' +
            'Key has been tested and verified, thanks C4eva ! ' +
            '\r\n',
        );
      return;
    }
    key.Close();
    key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + index);
    let jobName = '';
    if (key.GetValue('JobName') !== null) jobName = key.GetValue('JobName') ?? '';
    const workDir = key.GetValue('WorkingDir') ?? '';
    const lastFile = key.GetValue('LastFile') ?? '';
    if (key.GetValue('Index') !== null) index = key.GetValue('Index') ?? '';
    const found =
      'Drive Key found in KeyDB (' + index + ' - ' + jobName + ')' + '\r\n' + 'Key is: ' + keyText;
    form.mainToolTip.SetToolTip(form.keyVerifiedPictureBox, found);
    form.mainToolTip.SetToolTip(form.mtkVerifiedPictureBox, found);
    form.keyVerifiedPictureBox.Visible = true;
    form.keyNotFoundPictureBox.Visible = false;
    form.mtkVerifiedPictureBox.Visible = true;
    form.mtkNotFoundPictureBox.Visible = false;
    if (lastFile !== '') form.loadLastFileMenuItem.Enabled = true;
    form.openJobFolderMenuItem.Enabled = true;
    form.jobHistoryMenuItem.Enabled = true;
    form.openKeyDbRecordMenuItem.Enabled = true;
    form.keyDbKeyText = keyText;
    form.keyDbRecordIndex = index;
    form.keyDbLastFile = lastFile;
    form.keyDbWorkingDir = workDir;
    form.mtkDvdKeyStatusLabel.Text = 'Verified';
    form.keyDvdKeyStatusLabel.Text = 'Verified';
    key.Close();
    form.Cursor = Cursors.Arrow;
    form.logTextBox.AppendText(
      '\r\n' +
        'Key found in KeyDB at record (' +
        index +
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
  } else form.logTextBox.AppendText('\r\n' + which + ' Key not verified against drive.' + '\r\n');
}

Form1.prototype.sourceVerifyKeyMenuItem_Click = function (this: Form1): Promise<void> {
  // sourceVerifyKeyMenuItem_Click: a drive operation (it talks to the adapter), so queued as the others are.
  return this.runOperation(() => verifyKeyMenuItem(this, 0));
};

Form1.prototype.targetVerifyKeyMenuItem_Click = function (this: Form1): Promise<void> {
  // targetVerifyKeyMenuItem_Click
  return this.runOperation(() => verifyKeyMenuItem(this, 1));
};
