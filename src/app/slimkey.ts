// The DVDKey 32 tab's SlimKey button for the Lite-On slims (DG-16D4S): the key extraction and the files it saves
// (Key.bin, Inquiry.bin, Identify.bin, Serial.bin, Dummy.bin), phase 11a. Form1.h slimKeyButton_Click,
// RunSlimKeyExtraction, ExtractSlimKey, ReadDriveIdentify, ReadAndSaveSlimInquiry, SaveSlimSerialBlock,
// MatchSlimDriveHashes and BuildSlimDummyBin. Key.bin, Identify.bin and Dummy.bin are the phat's SaveKeyBin,
// ReadAndSaveIdentify and SaveDummyBin (dvdkey.ts). Methods are added to Form1 (form1.ts) by module augmentation,
// as in ports.ts.
//
// What a browser changes (as in dvdkey.ts):
// - The save dialogs are the browser's save picker (files.ts); where the original logs the dialog's FileName the log
//   has the picked file's name.
// - Dropped: the CBT hook (SetWindowsHookEx/UnhookWindowsHookEx) that centres each message box, and
//   Marshal::StringToHGlobalAnsi / Path::GetFullPath.
// - FormatHexDump and FormatHexString return the text the original leaves in `formattedText`.
//
// The drive's key is logged by ExtractSlimKey as the original does ("Key: ... is verified"); nothing here prints it
// anywhere else.
//
// The original's quirks, kept: ExtractSlimKey's returns after a failed ReadDriveBlockSecure leave the wait cursor on;
// RunSlimKeyExtraction ignores MatchSlimDriveHashes's result, so an unknown hash only logs a line and the dummy is
// built from the markers set so far; the check `slotData[2].serial[3] == 54` reads slot 2's own serial record, which
// nothing in this path fills, so the 0x7D marker is set only if something else has; SaveSlimSerialBlock saves the 0xE0
// bytes of the record although the first 80 are the ones set here; the Yes/No/Cancel box "Do you wish to send Unlock
// to Slim" answers No by going on without the unlock.

import { AtaDataIn, AtapiDataIn, type Ref } from '../ata/ata';
import {
  Application,
  CheckState,
  Cursors,
  DialogResult,
  MessageBoxButtons,
  MessageBoxIcon,
} from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { FormatHexDump, FormatHexString } from '../firmware/format';
import { memcmp, memcpy, memset } from '../firmware/mem';
import { SLIM_HASHES } from '../firmware/slimhashes';
import { sleep } from '../time';
import { atapiContext, saveBinFile, Saved } from './dvdkey';
import { Form1 } from './form1';
import './dvdkey';
import './firmware';
import './keys';
import './slim';
import './slimfw';
import './slimsecure';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    slimKeyButton_Click(): Promise<void>;
    RunSlimKeyExtraction(): Promise<void>;
    ExtractSlimKey(): Promise<number>;
    ReadDriveIdentify(): Promise<number>;
    ReadAndSaveSlimInquiry(): Promise<number>;
    SaveSlimSerialBlock(): Promise<number>;
    MatchSlimDriveHashes(driveHashes: Uint8Array): number;
    BuildSlimDummyBin(): Promise<void>;
  }
}

/** The slim's ExtractSlimKey `name`: the firmware version text slot 2 gets, 32 bytes. */
const SLIM_KEY_EXTRACT_NAME = 'SlimKey Extract ';

Form1.prototype.slimKeyButton_Click = async function (this: Form1): Promise<void> {
  // slimKeyButton_Click: the drive's work is queued, as the desktop's blocking UI thread ran it.
  await this.runOperation(async () => {
    await this.DisableDvdKeyButtons();
    try {
      await this.RunSlimKeyExtraction();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      this.EnableDvdKeyButtons();
    }
  });
};

Form1.prototype.RunSlimKeyExtraction = async function (this: Form1): Promise<void> {
  // RunSlimKeyExtraction
  const hashes = new Uint8Array(256);
  this.driveKeyStatusLabel.Text = '';
  this.driveKeyLabel.Text = '';
  await Application.DoEvents();
  await this.IdentifySelectedDrive();
  if (this.mtkDriveVendorLabel.Text === 'No Drive Detected!') {
    this.logTextBox.AppendText('\r\n' + 'No Drive Detected! DVDkey files extraction aborted! ' + '\r\n\r\n');
    await MessageBox.Show(
      '        No Drive Detected!' + '\n' + 'SlimKey extraction aborted! ',
      'SlimKey',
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
      '        Drive in Vendor Mode!' + '\n' + 'SlimKey extraction aborted! ',
      'SlimKey',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ExtractSlimKey()) === 0) {
    await MessageBox.Show('SlimKey failed!', 'SlimKey', MessageBoxButtons.OK, MessageBoxIcon.Exclamation);
    this.logTextBox.AppendText('\r\n' + 'SlimKey extraction failed!' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) await this.SaveKeyBin();
  if ((await this.ReadAndSaveSlimInquiry()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'SlimKey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadAndSaveIdentify()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'SlimKey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  await this.SaveSlimSerialBlock();
  this.logTextBox.AppendText('Hashing Drive: ');
  for (let i = 0; i < 16; i++) {
    const hash = new Uint8Array(16);
    if ((await this.ReadSecureModePage(0x23, 16, i, hash)) === 1) {
      hashes.set(hash, i * 16);
      this.logTextBox.AppendText('.');
    } else {
      this.logTextBox.AppendText('x');
      break;
    }
  }
  this.MatchSlimDriveHashes(hashes);
  if (this.slotData[2]!.image[0x1f000] === 0x60 && this.slotData[2]!.serial[3] === 54)
    this.slotData[2]!.image[0x1f000] = 0x7d;
  await this.BuildSlimDummyBin();
  this.Cursor = Cursors.Arrow;
};

Form1.prototype.ExtractSlimKey = async function (this: Form1): Promise<number> {
  // ExtractSlimKey: the unlock (if the user says so), the drive key from the vendor mode, its verification, then the
  // key sector (area 0, 16 sectors of 256 bytes) and the serial blocks (area 3, sectors 8 and 9, offset + 6) over
  // the secure channel.
  let keyText = '';
  let pos = 0;
  const name = new Uint8Array(32);
  for (let i = 0; i < SLIM_KEY_EXTRACT_NAME.length; i++) name[i] = SLIM_KEY_EXTRACT_NAME.charCodeAt(i);
  const sector = new Uint8Array(0x4000);
  const buf = new Uint8Array(16);
  const password = new Uint8Array(16);
  this.Cursor = Cursors.WaitCursor;
  await this.ReadSlimInquiry();
  await this.ReadDriveIdentify();
  const answer = await MessageBox.Show(
    'Do you wish to send Unlock to Slim',
    'SlimKey',
    MessageBoxButtons.YesNoCancel,
    MessageBoxIcon.Question,
  );
  if (answer === DialogResult.Yes) {
    this.ComputeSlimUnlockPassword(password);
    if (!(await this.SendSlimUnlockPassword(password))) {
      this.Cursor = Cursors.Arrow;
      await MessageBox.Show('Unlock failed', 'SlimKey', MessageBoxButtons.OK, MessageBoxIcon.Information);
      return 0;
    }
  } else if (answer === DialogResult.Cancel) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  if (!(await this.SendIntroDeviceIdSlim())) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  await Application.DoEvents();
  if (!(await this.ReadSlimDriveKey())) {
    await this.SendSlimVendorOutro();
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  keyText += FormatHexString(this.slotPointers[2]!.key, 16, 0);
  await Application.DoEvents();
  await this.SendSlimVendorOutro();
  this.Cursor = Cursors.WaitCursor;
  for (let k = 0; k < 12; k++) {
    await sleep(250);
    this.logTextBox.AppendText('.');
  }
  if ((await this.VerifyDriveKey(this.slotPointers[2]!.key)) === 1)
    this.logTextBox.AppendText('\r\n' + 'Key: ' + keyText + ' is verified, Thanks C4eva' + '\r\n');
  else {
    this.logTextBox.AppendText('\r\n' + 'Key: ' + keyText + ' verification failed !' + '\r\n');
    return 0;
  }
  this.Cursor = Cursors.WaitCursor;
  this.logTextBox.AppendText('\r\n' + 'Grabbing Key sector: ');
  for (let s = 0; s < 16; s++) {
    for (let i = 0; i < 0x100; i += 16, pos += 16) {
      if (!(await this.ReadDriveBlockSecure(0, s, i, buf))) return 0;
      memcpy(sector.subarray(pos), buf, 16);
    }
    this.logTextBox.AppendText('.');
    await Application.DoEvents();
  }
  this.logTextBox.AppendText('\r\n');
  memcpy(this.slotData[2]!.image, sector, 0x1000);
  pos = 0;
  if (this.VerifyExtractedKeySector9504() === 1) this.logTextBox.AppendText('Key Sector verified.' + '\r\n');
  else if (this.VerifyExtractedKeySector0225() === 1)
    this.logTextBox.AppendText('Key Sector verified.' + '\r\n');
  else if (this.VerifyExtractedKeySector0401() === 1)
    this.logTextBox.AppendText('Key Sector verified.' + '\r\n');
  else if (this.VerifyExtractedKeySector1071() === 1)
    this.logTextBox.AppendText('Key Sector verified.' + '\r\n');
  else {
    this.logTextBox.AppendText('Key Sector NOT verified !' + '\r\n');
    return 0;
  }
  this.logTextBox.AppendText('Grabbing Serial info: ');
  for (let s = 8; s < 10; s++) {
    for (let i = 0; i < 0x100; i += 16, pos += 16) {
      if (!(await this.ReadDriveBlockSecure(3, s, i + 6, buf))) return 0;
      memcpy(sector.subarray(pos), buf, 16);
      const rem = i % 64;
      if (rem === 0) {
        this.logTextBox.AppendText('.');
        await Application.DoEvents();
      }
    }
  }
  this.logTextBox.AppendText('\r\n');
  memset(this.slotPointers[2]!.serial, 0xff, 0xe0);
  memcpy(this.slotPointers[2]!.serial, sector.subarray(0xd0), 80);
  memcpy(this.slotPointers[2]!.serialInquiry, sector.subarray(0x140), 96);
  this.logTextBox.AppendText('\r\n');
  memcpy(this.slotPointers[2]!.firmwareVersion, name, 32);
  await this.ApplySelectedPort();
  this.Cursor = Cursors.Arrow;
  return 1;
};

Form1.prototype.ReadDriveIdentify = async function (this: Form1): Promise<number> {
  // ReadDriveIdentify: IDENTIFY PACKET DEVICE, the 512 bytes logged and the first 0xB4 into slot 2.
  const done: Ref = { value: 0 };
  const data = new Uint8Array(512);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const { dev, ctx } = atapiContext(this, 10000);
  if (await AtaDataIn(0xa1, dev, null, null, 0x40, data, done, 0x200, 0x200, 1, ctx)) {
    // IDENTIFY PACKET DEVICE
    await MessageBox.Show(
      'Identify command returned an Error',
      'Warning',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return 0;
  }
  this.logTextBox.AppendText(FormatHexDump(data, 0x200, 0) + '\r\n');
  memcpy(this.slotPointers[2]!.identify, data, 0xb4);
  return 1;
};

Form1.prototype.ReadAndSaveSlimInquiry = async function (this: Form1): Promise<number> {
  // ReadAndSaveSlimInquiry: INQUIRY (116 bytes, CDB 12 00 00 00 74 C0) into slot 2 (its 20 bytes at 96 are the
  // serial's first part); Inquiry.bin is the first 96.
  const done: Ref = { value: 0 };
  const data = new Uint8Array(116);
  const cdb = new Uint8Array(12);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const { dev, ctx } = atapiContext(this, 10000);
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
  this.logTextBox.AppendText(FormatHexDump(data, 116, 0) + '\r\n');
  memcpy(this.slotPointers[2]!.inquiry, data, 116);
  memcpy(this.slotPointers[2]!.serial, data.subarray(96), 20);
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) {
    const saved = await saveBinFile(
      this,
      'Inquiry.bin',
      this.slotPointers[2]!.inquiry.slice(0, 96),
      'Inquiry String saved to ',
    );
    if (saved === Saved.Failed) return 0;
  }
  return 1;
};

Form1.prototype.SaveSlimSerialBlock = async function (this: Form1): Promise<number> {
  // SaveSlimSerialBlock: slot 2's serial record with bytes 20 to 23 set to FF; the first 80 bytes logged, Serial.bin
  // is the record's 0xE0 bytes.
  const serial = new Uint8Array(224);
  memcpy(serial, this.slotPointers[2]!.serial, 0xe0);
  serial[20] = 0xff;
  serial[21] = 0xff;
  serial[22] = 0xff;
  serial[23] = 0xff;
  memcpy(this.slotPointers[2]!.serial, serial, 80);
  this.logTextBox.AppendText(FormatHexDump(serial, 80, 0) + '\r\n');
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) {
    const saved = await saveBinFile(
      this,
      'Serial.bin',
      this.slotPointers[2]!.serial.slice(0, 0xe0),
      'Serial String saved to ',
    );
    if (saved === Saved.Failed) return 0;
  }
  return 1;
};

Form1.prototype.MatchSlimDriveHashes = function (this: Form1, driveHashes: Uint8Array): number {
  // MatchSlimDriveHashes: the drive's four hashes (page 0x23, indexes 0 to 3) against JungleFlasher's tables; the
  // group they match (A to F) sets the markers at 0x3F000 to 0x3F003 (and, for B, 0x1F000) of slot 2's image, which
  // the dummy file carries to the flash write. A hash that matches none logs "Unknown Hash n" and the match is 0.
  const t = SLIM_HASHES;
  const hashes = new Uint8Array(256);
  const image = this.slotData[2]!.image;
  /** memcmp(hashes + 16 * index, table, 16) == 0 */
  const is = (index: number, table: Uint8Array): boolean =>
    memcmp(hashes.subarray(index * 16), table, 16) === 0;
  const unknown = (n: number): number => {
    this.logTextBox.AppendText('Unknown Hash ' + n + '\r\n');
    return 0;
  };
  memcpy(hashes, driveHashes, 0x100);
  image[0x3f000] = 0xff;
  image[0x3f001] = 0xff;
  image[0x3f002] = 0xff;
  image[0x3f003] = 0xff;
  image[0x3f004] = 0xff;
  image[0x3f005] = 0xff;
  if (is(0, t.hashA0)) {
    image[0x3f000] = 0xff;
    if (is(1, t.hashA1)) {
      image[0x3f001] = 0xff;
      if (is(2, t.hashA2)) {
        image[0x3f002] = 0xff;
        if (is(3, t.hashA3)) image[0x3f003] = 0xff;
        else return unknown(3);
      } else return unknown(2);
    } else return unknown(1);
  } else if (is(0, t.hashB0)) {
    image[0x3f000] = 0xff;
    image[0x1f000] = 0x60;
    if (is(1, t.hashB1)) {
      image[0x3f001] = 0xff;
      if (is(2, t.hashB2)) {
        image[0x3f002] = 0xff;
        if (is(3, t.hashB3)) image[0x3f003] = 0xff;
        else return unknown(3);
      } else return unknown(2);
    } else return unknown(1);
  } else if (is(0, t.hashC0)) {
    image[0x3f000] = 0xbb;
    if (is(1, t.hashC1)) {
      image[0x3f001] = 1;
      if (is(2, t.hashB2)) {
        image[0x3f002] = 0xff;
        if (is(3, t.hashB3)) image[0x3f003] = 0xff;
        else return unknown(3);
      } else if (is(2, t.hashC2)) {
        image[0x3f002] = 0xbb;
        if (is(3, t.hashB3)) image[0x3f003] = 0xff;
        else if (is(3, t.hashC3)) image[0x3f003] = 0x7f;
        else if (is(3, t.hashC4)) image[0x3f003] = 0x3f;
        else return unknown(3);
      } else return unknown(2);
    } else return unknown(1);
  } else if (is(0, t.hashE0)) {
    image[0x3f000] = 0xbb;
    if (is(1, t.hashE1)) {
      image[0x3f001] = 1;
      if (is(2, t.hashE2)) {
        image[0x3f002] = 0xff;
        if (is(3, t.hashE4)) image[0x3f003] = 0xff;
        else return unknown(3);
      } else if (is(2, t.hashE3)) {
        image[0x3f002] = 0xbb;
        if (is(3, t.hashE4)) image[0x3f003] = 0xff;
        else if (is(3, t.hashE5)) image[0x3f003] = 0x3f;
        else if (is(3, t.hashE6)) image[0x3f003] = 0x7f;
        else return unknown(3);
      } else return unknown(2);
    } else return unknown(1);
  } else if (is(0, t.hashD0)) {
    image[0x3f000] = 0xff;
    if (is(1, t.hashD1)) {
      image[0x3f001] = 0xff;
      if (is(2, t.hashD2)) {
        image[0x3f002] = 0xff;
        if (is(3, t.hashD3)) image[0x3f003] = 0xff;
        else return unknown(3);
      } else return unknown(2);
    } else return unknown(1);
  } else if (is(0, t.hashF0)) {
    image[0x3f000] = 0xbb;
    if (is(1, t.hashF1)) {
      image[0x3f001] = 1;
      if (is(2, t.hashF2)) {
        image[0x3f002] = 0xff;
        if (is(3, t.hashF4)) image[0x3f003] = 0xff;
        else return unknown(3);
      } else if (is(2, t.hashF3)) {
        image[0x3f002] = 0xbb;
        if (is(3, t.hashF4)) image[0x3f003] = 0xff;
        else if (is(3, t.hashF5)) image[0x3f003] = 0x3f;
        else if (is(3, t.hashF6)) image[0x3f003] = 0x7f;
        else return unknown(3);
      } else return unknown(2);
    } else return unknown(1);
  } else return unknown(0);
  this.logTextBox.AppendText('\r\n');
  return 1;
};

Form1.prototype.BuildSlimDummyBin = async function (this: Form1): Promise<void> {
  // BuildSlimDummyBin: the 256 KB dummy image from slot 2's INQUIRY, IDENTIFY, key, serial block and key sector
  // (slot 2's image, 4 KB), and the markers MatchSlimDriveHashes set; into slot 2's image; then SaveDummyBin. (The
  // original's `tag` is never used.)
  // prettier-ignore
  const header = Uint8Array.from([
    0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xfa,
  ]);
  const identify = new Uint8Array(512);
  const image = new Uint8Array(0x40000);
  const blank = new Uint8Array(0x1000);
  const slot = this.slotPointers[2]!;
  const source = this.slotData[2]!.image;

  memset(identify, 0, 0x200);
  memcpy(identify, slot.identify, 0xb4);
  for (let i = 46; i < 93; i += 2) {
    identify[i] = slot.identify[i + 1] ?? 0;
    identify[i + 1] = slot.identify[i] ?? 0;
  }
  memset(image, 0, 0x40000);
  memcpy(image.subarray(0x2a000), source, 0x1000);
  image[0x3f000] = source[0x3f000]!;
  image[0x3f001] = source[0x3f001]!;
  if (image[0x3f002] !== 0xe5) {
    image[0x3f002] = source[0x3f002]!;
    image[0x3f003] = source[0x3f003]!;
  }
  image[0x1f000] = source[0x1f000]!;
  memset(blank, 0xff, 0x1000);
  memcpy(image.subarray(0x2c00), identify, 0x200);
  memcpy(image.subarray(0x2e00), slot.inquiry, 116);
  memcpy(image.subarray(0x2f00), slot.liteonInquiry, 96);
  memcpy(image.subarray(0x5fc0), slot.firmwareVersion, 32);
  memcpy(image.subarray(0xa000), blank, 0x1000);
  memcpy(image.subarray(0xa000), header, 48);
  memcpy(image.subarray(0xa030), slot.key, 16);
  memcpy(image.subarray(0x1ff00), slot.serial, 0xe0);
  memcpy(source, image, 0x40000);
  await this.SaveDummyBin();
};
