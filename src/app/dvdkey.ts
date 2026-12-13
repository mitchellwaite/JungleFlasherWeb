// The DVDKey 32 tab for the Lite-On phat: the key extraction and the files it saves (Key.bin, Inquiry.bin,
// Identify.bin, Serial.bin, Dummy.bin) (phase 4e). Methods are added to Form1 (form1.ts) by module augmentation,
// as in ports.ts.
//
// What a browser changes:
// - The save dialogs are the browser's save picker (files.ts): where the original logs the dialog's FileName (a
//   full path) the log has the picked file's name, the only part a page is given. Cancel is a null handle.
// - Dropped: the CBT hook (SetWindowsHookEx/UnhookWindowsHookEx) that centres each message box;
//   Marshal::StringToHGlobalAnsi, Path::GetFullPath (a path is only needed to open the file; the folder handle
//   and the picked file's handle stand for it) and the PC port branches' WinAPI calls.
// - FormatHexDump and FormatHexString are the functions below, which return the text the original leaves in
//   `formattedText`.
//
// The drive's key is shown on the form and logged as the original does ("key returned: ..."); nothing here
// prints it anywhere else.

import {
  AtaContext,
  AtaDataIn,
  AtapiDataIn,
  InitAtaContext,
  ReadReg8,
  ReadReg16,
  WriteReg8,
  type Ref,
} from '../ata/ata';
import {
  Application,
  CheckState,
  Cursors,
  DialogResult,
  MessageBoxButtons,
  MessageBoxIcon,
} from '../forms/core';
import { GetAsyncKeyState, VK_ESCAPE } from '../forms/keyboard';
import { MessageBox } from '../forms/messagebox';
import { sleep, timeGetTime } from '../time';
import { fileExists, saveFileDialog, writeFileHandle, writeFileInFolder } from './files';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';
import './firmware';
import './keys';
import './mtk';
import './phat';
import './ports';
import './kits';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    phatKeyButton_Click(): Promise<void>;
    RunPhatKeyExtraction(): Promise<void>;
    ReadPhatKeyFromDrive(): Promise<number>;
    SendPhatKeyVendorIntro(): Promise<number>;
    SaveKeyBin(): Promise<void>;
    ReadAndSaveInquiry(): Promise<number>;
    ReadLiteonSecretInquiry(): Promise<number>;
    ReadAndSaveIdentify(): Promise<number>;
    ReadAndSaveSerialBlock(): Promise<number>;
    /** Async here (the original's is void): it ends with SaveDummyBin, whose dialog the caller waits for. */
    BuildDummyBin(): Promise<void>;
    SaveDummyBin(): Promise<void>;

    /** Form1.h's `lastSavedFilePath`: the path the last save into the working folder tried. */
    lastSavedFilePath: string;
  }
}

/** The save dialogs' filter, as every one of these sets it. */
const FIRMWARE_FILTER = 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*';

/** The character's code, for the C's comparisons with 'P' and the like. */
export function ch(c: string): number {
  return c.charCodeAt(0);
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected the original reads outside the list. */
export function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

// JungleFlasherWeb change (the user's decision, 2026-12-12; docs/PLAN.md, bug 24): LO83info's and DVDKey32's A8
// and FD sequences wait for a ready drive, and stop at a command the drive didn't take. Measured on the X360USB
// PRO (tests/hardware/drive-off.hw.test.ts): with the drive off its status reads 80 (BSY), and starting up D0
// for seconds; the adapter waits about 617 ms for a busy drive, gives up and echoes the A8 anyway, so the
// original's 768 A8s to a drive that is off take 8 minutes; A8s sent while the drive started up left it unable
// to answer until it was power-cycled; and each of LO83info's 256 FD reads waits out the ATA layer's 10 s for a
// drive that is off, 43 minutes in all.

/** How long the A8 sequence waits for the drive to be ready, after the half tray or the user's OK. */
export const DRIVE_READY_MS = 5000;
/** How long LO83info waits for the drive after its DEVICE RESET (the original waits without a limit). */
export const DRIVE_RESET_MS = 10000;
/** How often the drive's status is read meanwhile. */
export const DRIVE_READY_POLL_MS = 25;
/**
 * An A8 or FD sent through the adapter that takes longer reached no drive: a ready drive's A8 takes about 1 ms,
 * and the adapter gives up on a busy one at 617 ms.
 */
export const SLOW_PACKET_MS = 500;
/**
 * One of LO83info's FD reads that fails after longer than this waited for the drive instead of being refused (a
 * refusal takes milliseconds; a drive that doesn't answer, the ATA layer's 10 s): the drive is checked again.
 */
export const SLOW_FD_READ_MS = 1000;

/** Waits up to limitMs for the drive on ctx to clear BSY: true when it has. */
export async function waitForDriveReady(ctx: AtaContext, drv: number, limitMs: number): Promise<boolean> {
  await WriteReg8(ctx.regs.device, drv);
  const start = timeGetTime();
  for (;;) {
    if (!((await ReadReg8(ctx.regs.status)) & 0x80)) return true;
    if (timeGetTime() - start >= limitMs) return false;
    await sleep(DRIVE_READY_POLL_MS);
  }
}

/** The log line for a drive that didn't become ready in limitMs. */
export function driveNotReadyLine(limitMs: number): string {
  return '\r\n' + 'Drive not ready after ' + limitMs / 1000 + ' seconds! Is the drive powered on?' + '\r\n';
}

/**
 * One step of the A8 (command 9, 768 of them) or FD (command 10, 256) sequence over the adapter: false (with its
 * log line) if the command failed or reached no drive.
 */
export async function sendExploitPacket(form: Form1, command: 9 | 10, n: number): Promise<boolean> {
  const sent = timeGetTime();
  const echoed = (await form.SendX360UsbCommand(command)) === 1;
  if (echoed && timeGetTime() - sent <= SLOW_PACKET_MS) return true;
  const name = command === 9 ? 'A8 command ' + n + ' of 768' : 'FD command ' + n + ' of 256';
  form.logTextBox.AppendText('\r\n' + name + ' failed! Is the drive powered on?' + '\r\n');
  return false;
}

/** sprintf("%02X", n). */
function hex2(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

/** FormatHexString(data, length, 0): the bytes as "%02X" text (the original leaves it in `formattedText`). */
export function formatHexString(data: Uint8Array, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) text += hex2(data[i] ?? 0);
  return text;
}

/** FormatHexDump(data, length, 0): the 16-bytes-a-line dump with offsets and ASCII (left in `formattedText`). */
export function formatHexDump(data: Uint8Array, length: number, offset = 0): string {
  let dump = '';
  const line = new Uint8Array(16);
  let col = 0;
  const printable = (): string => {
    let text = '';
    for (let j = 0; j < 16; j++) {
      const c = line[j] ?? 0;
      text += c >= 32 && c <= 126 ? String.fromCharCode(c) : '.';
    }
    return text;
  };
  for (let i = 0; i < length; i++) {
    col = i % 16;
    if (col === 0) {
      if (i !== 0) dump += printable() + '\r\n';
      dump += ((offset + i) >>> 0).toString(16).toUpperCase().padStart(4, '0') + ': ';
    } else if (i !== 0 && i % 8 === 0) dump += '- ';
    line[col] = data[i] ?? 0;
    dump += hex2(data[i] ?? 0) + ' ';
  }
  if (length === 0) dump += '\r\n';
  else {
    const pad = 16 - (length % 16);
    if (pad !== 16) {
      if (pad >= 8) dump += '  ';
      col++;
      for (let i = 0; i < pad; i++) {
        line[col + i] = 32;
        dump += '   ';
      }
    }
    dump += printable() + '\r\n';
  }
  return dump;
}

/** The result of saveBinFile: written, the dialog cancelled, or its file couldn't be opened ("Can't open file"). */
export const Saved = { Yes: 'Yes', Cancelled: 'Cancelled', Failed: 'Failed' } as const;
export type Saved = (typeof Saved)[keyof typeof Saved];

/**
 * The save the four files share (SaveKeyBin, ReadAndSaveInquiry, ReadAndSaveIdentify, ReadAndSaveSerialBlock):
 * with a working folder, `fileName` there unless it exists (File::Exists) or can't be opened (the box "Can't
 * open file" with the path); then the save dialog, proposing `fileName` in the working folder.
 * `savedText` is the log's "... saved to ": in the folder it follows "\r\n" and ends with the path and "\r\n";
 * from the dialog it ends with the file's name and "\r\n\r\n".
 */
export async function saveBinFile(
  form: Form1,
  fileName: string,
  bytes: Uint8Array,
  savedText: string,
): Promise<Saved> {
  if (form.hasBackupFolder) {
    const path = form.workingFolderPath + '\\' + fileName;
    if (!(await fileExists(form.workingFolder, fileName))) {
      form.lastSavedFilePath = path;
      if (!(await writeFileInFolder(form.workingFolder, fileName, bytes))) {
        await MessageBox.Show(path, "Can't open file", MessageBoxButtons.OK);
      } else {
        form.logTextBox.AppendText('\r\n' + savedText + path + '\r\n');
        return Saved.Yes;
      }
    }
  }
  const handle = await saveFileDialog({
    filter: FIRMWARE_FILTER,
    fileName,
    startIn: form.hasBackupFolder ? form.workingFolder : null,
    log: form.logTextBox,
  });
  if (!handle) return Saved.Cancelled;
  if (!(await writeFileHandle(handle, bytes))) {
    await MessageBox.Show(handle.name, "Can't open file", MessageBoxButtons.OK);
    return Saved.Failed;
  }
  form.logTextBox.AppendText(savedText + handle.name + '\r\n\r\n');
  return Saved.Yes;
}

Form1.prototype.phatKeyButton_Click = async function (this: Form1): Promise<void> {
  // phatKeyButton_Click: the drive's work is queued, as the desktop's blocking UI thread ran it.
  await this.runOperation(async () => {
    await this.DisableDvdKeyButtons();
    try {
      await this.RunPhatKeyExtraction();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      this.EnableDvdKeyButtons();
    }
  });
};

Form1.prototype.RunPhatKeyExtraction = async function (this: Form1): Promise<void> {
  // RunPhatKeyExtraction
  this.driveKeyStatusLabel.Text = '';
  this.driveKeyLabel.Text = '';
  await Application.DoEvents();
  await this.IdentifySelectedDrive();
  if (this.mtkDriveVendorLabel.Text === 'No Drive Detected!') {
    this.logTextBox.AppendText('\r\n' + 'No Drive Detected! DVDkey files extraction aborted! ' + '\r\n\r\n');
    await MessageBox.Show(
      '        No Drive Detected!' + '\n' + 'PhatKey extraction aborted! ',
      'PhatKey',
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
      '        Drive in Vendor Mode!' + '\n' + 'PhatKey extraction aborted! ',
      'PhatKey',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadPhatKeyFromDrive()) === 0) {
    await MessageBox.Show('PhatKey failed!', 'PhatKey', MessageBoxButtons.OK, MessageBoxIcon.Exclamation);
    this.logTextBox.AppendText('\r\n' + 'PhatKey extraction failed!' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) await this.SaveKeyBin();
  if ((await this.ReadAndSaveInquiry()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'PhatKey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    return;
  }
  if ((await this.ReadLiteonSecretInquiry()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'PhatKey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    return;
  }
  if ((await this.ReadAndSaveIdentify()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'PhatKey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    return;
  }
  if ((await this.ReadAndSaveSerialBlock()) === 0) {
    this.logTextBox.AppendText('\r\n' + 'PhatKey files extraction aborted! ' + '\r\n\r\n');
    this.driveKeyStatusLabel.Text = ' ';
    return;
  }
  await this.BuildDummyBin();
  this.Cursor = Cursors.Arrow;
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

Form1.prototype.ReadPhatKeyFromDrive = async function (this: Form1): Promise<number> {
  // ReadPhatKeyFromDrive
  let i: number;
  const key = new Uint8Array(16);
  const buf = new Uint8Array(256);
  const source = new Uint8Array(32);
  source.set(Array.from('PhatKey Extract ', ch)); // "PhatKey Extract " then zeros

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  await WriteReg8(port + 6, drv);
  await sleep(250);
  if (!(await this.SendPhatKeyVendorIntro())) return 0;
  if (port === 0) await this.UsbReadPhatKeyBlock(0x52, buf);
  else {
    for (i = 0; i < 256; i++) {
      await WriteReg8(port + 6, drv);
      await WriteReg8(port + 2, 0);
      await WriteReg8(port + 3, 0x2a);
      await WriteReg8(port + 4, i);
      await WriteReg8(port + 5, 0);
      await sleep(1);
      await WriteReg8(port + 7, 0);
      await sleep(2);
      await WriteReg8(port + 6, drv);
      buf[i] = (await ReadReg16(port + 3)) & 0xff;
      await sleep(1);
    }
  }
  key.set(buf.subarray(97, 97 + 16));
  if ((await this.PowerOffViaComDevice()) === 1) {
    await MessageBox.Show(
      'Extract complete !\r\n\r\n' +
        'CK3i has powered off your drive.' +
        'Before you continue, remove Probe 3... then press OK' +
        '\r\n' +
        '... CK3i will power on your the drive.  ',
      'PhatKey',
      MessageBoxButtons.OK,
      MessageBoxIcon.Information,
    );
    await this.PowerOnViaComDevice();
    for (i = 0; i < 8; i++) {
      await sleep(250);
      this.logTextBox.AppendText('.');
    }
  } else {
    await MessageBox.Show(
      'Extract complete !\r\n\r\n' +
        'To continue, you must:\r\n' +
        'Ensure probe is removed.. Power Off Drive... Wait 5 seconds...' +
        '\r\n' +
        'Power On...  then press OK',
      'PhatKey',
      MessageBoxButtons.OK,
      MessageBoxIcon.Information,
    );
  }
  if ((await this.VerifyDriveKey(key)) !== 1) {
    key.set(buf.subarray(98, 98 + 16));
    if ((await this.VerifyDriveKey(key)) !== 1) {
      this.logTextBox.AppendText('\r\n' + 'Extracted drive key failed Verification !' + '\r\n\r\n');
      this.Cursor = Cursors.Arrow;
      this.driveKeyLabel.Text = '';
      this.driveKeyStatusLabel.Text = 'bad';
      return 0;
    }
  }
  this.logTextBox.AppendText('\r\n' + 'Extracted drive key passed Verification !' + '\r\n\r\n');
  const formattedText = formatHexString(key, 16);
  this.logTextBox.AppendText('key returned: ' + formattedText + '\r\n');
  this.driveKeyLabel.Text = formattedText;
  this.driveKeyStatusLabel.Text = 'Good';
  this.slotPointers[2]!.key.set(key);
  this.slotPointers[2]!.firmwareVersion.set(source);
  await Application.DoEvents();
  return 1;
};

Form1.prototype.SendPhatKeyVendorIntro = async function (this: Form1): Promise<number> {
  // SendPhatKeyVendorIntro
  this.flashVendorIdLabel.Text = '';
  this.flashDeviceIdLabel.Text = '';
  this.flashNameLabel.Text = '';
  this.flashSizeLabel.Text = '';
  this.flashTypeLabel.Text = '';
  this.logTextBox.AppendText('Sending Vendor Intro to port ' + this.keyPortAddressLabel.Text + '\r\n');
  // `char st`: a status past 0x7F is negative in the original; only 0x52 and 0x72 are compared and the hex
  // text is of (unsigned char)st, so the unsigned value does the same.
  let st = (await this.SendPhatVendorIntro()) & 0xff;
  this.vendorIntroFlag = false;
  if (st === 0x72) {
    this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x72' + '\r\n');
    this.flashTypeLabel.Text = 'Serial flash with status 0x72';
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    await this.ProbeSpiFlashIdAndModel();
    return 0;
  }
  if (st === 0x52) {
    this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x52' + '\r\n');
    this.flashTypeLabel.Text = 'Serial flash with status 0x52';
    return 1;
  }
  this.logTextBox.AppendText('Status 0x' + st.toString(16).toUpperCase() + '\r\n');
  const answer = await MessageBox.Show(
    'To resend the command you should click Yes.' +
      '\n' +
      'Press and hold Probe 3 cable button... Probe MPX01... Then release cable button.' +
      '\n\n' +
      'Press Escape to cancel.',
    'MTK Vendor Intro failed',
    MessageBoxButtons.YesNo,
    MessageBoxIcon.Question,
  );
  if (answer === DialogResult.Yes) {
    this.logTextBox.AppendText('Re-sending Vendor Intro: ' + '\r\n');
    const start = timeGetTime();
    while (st !== 0x52 && st !== 0x72) {
      const now = timeGetTime();
      if ((now - start) >>> 0 >= 20000) {
        this.logTextBox.AppendText('\r\n' + 'Device Intro failed!' + '\r\n');
        return 0;
      }
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 0;
      }
      st = (await this.SendPhatVendorIntro()) & 0xff;
      this.flashTypeLabel.Text = 'Status 0x' + st.toString(16).toUpperCase();
      await Application.DoEvents();
      this.logTextBox.AppendText('.');
      if (st === 0x72) {
        this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x72' + '\r\n');
        this.flashTypeLabel.Text = 'Serial flash with status 0x72';
        this.logTextBox.AppendText(
          '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
        );
        const id = await this.ProbeSpiFlashIdAndModel();
        if (await this.IdentifyFlashChip(id)) return 0;
      } else if (st === 0x52) {
        this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x52' + '\r\n');
        this.flashTypeLabel.Text = 'Serial flash with status 0x52';
        return 1;
      }
      await sleep(250);
    }
  }
  return 0;
};

// TryPhatKeyExtraction (Form1.h) has no callers in the original, so it is not ported (CLAUDE.md, "Porting rules").

Form1.prototype.SaveKeyBin = async function (this: Form1): Promise<void> {
  // SaveKeyBin: Key.bin, the 16 bytes of the drive key (slot 2).
  await saveBinFile(this, 'Key.bin', this.slotPointers[2]!.key.slice(0, 16), 'Key data saved to ');
};

/** The common start of the four ATAPI reads: the selected channel's `dev` (0 for the master, 0x10), and the context. */
export function atapiContext(form: Form1, timeout: number): { port: number; dev: number; ctx: AtaContext } {
  const channel = selectedChannel(form);
  const dev = channel.drive === 0xa0 ? 0 : 0x10;
  const ctx = new AtaContext();
  InitAtaContext(ctx, channel.port, 0, 1, timeout);
  return { port: channel.port, dev, ctx };
}

Form1.prototype.ReadAndSaveInquiry = async function (this: Form1): Promise<number> {
  // ReadAndSaveInquiry: INQUIRY (96 bytes, CDB 12 00 00 00 60 C0) into slot 2, saved as Inquiry.bin.
  const done: Ref = { value: 0 };
  const data = new Uint8Array(96);
  const cdb = new Uint8Array(12);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const { dev, ctx } = atapiContext(this, 10000);
  cdb[0] = 0x12;
  cdb[1] = 0;
  cdb[2] = 0;
  cdb[3] = 0;
  cdb[4] = 96;
  cdb[5] = 0xc0;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 96, 1, ctx)) {
    await MessageBox.Show(
      'Inquiry command returned an Error',
      'Warning',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return 0;
  }
  this.logTextBox.AppendText(formatHexDump(data, 96, 0) + '\r\n');
  this.slotPointers[2]!.inquiry.set(data.subarray(0, 96));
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

Form1.prototype.ReadLiteonSecretInquiry = async function (this: Form1): Promise<number> {
  // ReadLiteonSecretInquiry: INQUIRY with 'PLDS' in the CDB's last four bytes; a Lite-On drive answers it
  // with 'PLDS' at byte 8.
  const done: Ref = { value: 0 };
  const data = new Uint8Array(96);
  const cdb = new Uint8Array(12);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const { dev, ctx } = atapiContext(this, 10000);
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
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 96, 1, ctx)) {
    await MessageBox.Show(
      'Secret command returned an Error',
      'Warning',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return 0;
  }
  if (data[8] !== ch('P') || data[9] !== ch('L') || data[10] !== ch('D') || data[11] !== ch('S')) {
    this.logTextBox.AppendText('Drive is NOT Lite-On, Aborting ! ');
    return 0;
  }
  this.logTextBox.AppendText(formatHexDump(data, 96, 0) + '\r\n');
  this.slotPointers[2]!.liteonInquiry.set(data.subarray(0, 96));
  return 1;
};

Form1.prototype.ReadAndSaveIdentify = async function (this: Form1): Promise<number> {
  // ReadAndSaveIdentify: IDENTIFY PACKET DEVICE (0xA1), the first 0xB4 bytes into slot 2, saved as Identify.bin
  // with 0x14C zero bytes after them (512 in all).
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
  this.logTextBox.AppendText(formatHexDump(data, 0xb4, 0) + '\r\n');
  this.slotPointers[2]!.identify.set(data.subarray(0, 0xb4));
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) {
    const file = new Uint8Array(0xb4 + 0x14c);
    file.set(this.slotPointers[2]!.identify.subarray(0, 0xb4));
    const saved = await saveBinFile(this, 'Identify.bin', file, 'Identify String saved to ');
    if (saved === Saved.Failed) return 0;
  }
  return 1;
};

Form1.prototype.ReadAndSaveSerialBlock = async function (this: Form1): Promise<number> {
  // ReadAndSaveSerialBlock: the 80-byte serial block (Serial.bin) built from INQUIRY and four vendor reads
  // (CDB FD 04 'BENQ', at offsets 0 (16 bytes), 2 (20), 18 (2) and 20 (2)).
  const done: Ref = { value: 0 };
  const serial = new Uint8Array(80);
  const rev2 = new Uint8Array(2);
  const a = new Uint8Array(2);
  const id = new Uint8Array(20);
  const key = new Uint8Array(16);
  const data = new Uint8Array(96);
  let cdb = new Uint8Array(12);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const { dev, ctx } = atapiContext(this, 10000);
  cdb[0] = 0x12;
  cdb[1] = 0;
  cdb[2] = 0;
  cdb[3] = 0;
  cdb[4] = 96;
  cdb[5] = 0xc0;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 96, 1, ctx)) return 0;
  // The four reads differ in the length (byte 8) and the offset (byte 10) only.
  const benq = async (length: number, offset: number, out: Uint8Array): Promise<number> => {
    cdb = new Uint8Array(12);
    cdb[0] = 0xfd;
    cdb[1] = 4;
    cdb[2] = ch('B');
    cdb[3] = ch('E');
    cdb[4] = ch('N');
    cdb[5] = ch('Q');
    cdb[8] = length;
    cdb[10] = offset;
    return AtapiDataIn(cdb, 12, dev, 0x200, out, done, length, 1, ctx);
  };
  if (await benq(16, 0, key)) return 0;
  if (await benq(20, 2, id)) return 0;
  if (await benq(2, 18, a)) return 0;
  if (await benq(2, 20, rev2)) return 0;
  serial.fill(0xff);
  serial.set(data.subarray(42, 42 + 20), 0);
  serial.set(key, 24);
  serial.set(a, 40);
  serial.set(id, 44);
  serial.set(rev2, 76);
  this.slotPointers[2]!.serial.set(serial);
  this.logTextBox.AppendText(formatHexDump(serial, 80, 0) + '\r\n');
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) {
    const saved = await saveBinFile(
      this,
      'Serial.bin',
      this.slotPointers[2]!.serial.slice(0, 80),
      'Serial String saved to ',
    );
    if (saved === Saved.Failed) return 0;
  }
  return 1;
};

Form1.prototype.BuildDummyBin = async function (this: Form1): Promise<void> {
  // BuildDummyBin: the 256 KB dummy image from slot 2's INQUIRY, Lite-On INQUIRY, IDENTIFY, key and serial,
  // into slot 2's image; then SaveDummyBin. (The original's `tag` is never used.)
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

  identify.set(slot.identify.subarray(0, 0xb4));
  for (let i = 46; i < 93; i += 2) {
    identify[i] = slot.identify[i + 1] ?? 0;
    identify[i + 1] = slot.identify[i] ?? 0;
  }
  blank.fill(0xff);
  image.set(identify, 0x2c00);
  image.set(slot.inquiry.subarray(0, 116), 0x2e00);
  image.set(slot.liteonInquiry.subarray(0, 96), 0x2f00);
  image.set(slot.firmwareVersion.subarray(0, 32), 0x5fc0);
  image.set(blank, 0xa000);
  image.set(header, 0xa000);
  image.set(slot.key.subarray(0, 16), 0xa030);
  image.set(slot.serial.subarray(0, 80), 0x1ff00);
  this.slotData[2]!.image.set(image);
  await this.SaveDummyBin();
};

Form1.prototype.SaveDummyBin = async function (this: Form1): Promise<void> {
  // SaveDummyBin: Dummy.bin (the 256 KB image of slot 2) in the working folder, as Dummy_1.bin, Dummy_2.bin...
  // where there already is one; otherwise by the save dialog. Then loaded as Source (slot 0).
  const image = this.slotData[2]!.image;

  if (this.hasBackupFolder) {
    let name = 'Dummy.bin';
    let path = this.workingFolderPath + '\\' + name;
    for (let n = 1; n < 10; n++) {
      if (!(await fileExists(this.workingFolder, name))) {
        if (await writeFileInFolder(this.workingFolder, name, image.slice(0, 0x40000))) {
          this.logTextBox.AppendText('\r\n' + 'Dummy.bin file saved to ' + path + '\r\n');
          await this.LoadFirmwareBuffer(path, 0, image);
          return;
        }
      } else {
        name = 'Dummy_' + n + '.bin';
        path = this.workingFolderPath + '\\' + name;
      }
    }
  }
  const handle = await saveFileDialog({
    filter: FIRMWARE_FILTER,
    fileName: 'Dummy.bin',
    startIn: this.hasBackupFolder ? this.workingFolder : null,
    log: this.logTextBox,
  });
  if (handle) {
    // The original's full path and its file name; a page has only the name.
    if (!(await writeFileHandle(handle, image.slice(0, 0x40000)))) {
      await MessageBox.Show(handle.name, "Can't open file", MessageBoxButtons.OK);
      return;
    }
    this.logTextBox.AppendText('\r\n' + 'Dummy.bin file saved to ' + handle.name + '\r\n');
    await this.LoadFirmwareBuffer(handle.name, 0, image);
  } else await this.LoadFirmwareBuffer('', 0, image);
};
