// The DVDKey 32 button (phase 4f): the Lite-On phat's drive key from its serial line. DVDKey32 puts the drive
// (powered on with its tray half open) into the state where, after 0x300 packets A8 and 0x100 packets FD 0E
// 'BENQ', it sends a 24-byte key frame on its serial line, which the kit's PL2303 receives. Methods are added to
// Form1 (form1.ts) by module augmentation, as in ports.ts.
//
// What a browser changes:
// - The COM port is the selected kit's PL2303 (usbDeviceList[sel].device, kits.ts): CreateFile on it is
//   Pl2303.open, CloseHandle is Pl2303.close, and a failed open logs the original's "Failed to open com port"
//   line with the kit's short name where the original has "COM11". With no kit selected the original indexes
//   usbDeviceList[-1]; here there is no device to open, which fails the same way with an empty name.
// - SetCommState: GetCommState gives the port's current settings, which are changed to 115200 baud, 8 data bits, no
//   parity, one stop bit (XON/XOFF off needs nothing: a PL2303 over WebUSB has no software flow control). The DCB's
//   control lines are left as GetCommState gave them, as the original leaves them: no SET_CONTROL_LINE_STATE is
//   sent (as the CK3 Pro's LCD port, kits.ts, sends none), since what the CK3i wires to DTR and RTS is not known.
//   The PL2303's chip init at open is not repeated here (kits.ts, CK3I_INIT_ON_OPEN, is unsettled until measured
//   on hardware).
// - The overlapped ReadFile of 24 bytes, started before the 0x100 FD packets and collected after them
//   (GetOverlappedResult with bWait set), is a read started and not awaited until then (ReadFile below). The
//   original's COMMTIMEOUTS (ReadIntervalTimeout 20, ReadTotalTimeoutConstant 20, ReadTotalTimeoutMultiplier 20,
//   in ms) are applied as Windows does for a read of n bytes: the read ends when n bytes are in, or 20 ms after
//   the last byte that arrived (once one has), or 20 + 20 * n = 500 ms after it was started, whichever is first, and
//   returns the bytes it has. Pl2303.read returns as soon as some bytes are there, so the read asks again for the
//   rest under those two limits. The write timeouts do not apply (nothing is written).
// - The registry value Delay32 is read through src/storage/registry.ts, which keeps the same key and value.
// - JungleFlasherWeb change (the user's decision, 2026-12-12; docs/PLAN.md, bug 24, measured on the hardware): the
//   original sends its 0x300 A8 commands whatever the drive's state and ignores each result. With the drive still
//   off (the no-kit box's OK clicked before powering it on) the adapter takes about 617 ms over each A8 and echoes
//   it anyway, so the loop runs for 8 minutes, and A8s sent while the drive starts up left it unable to answer
//   until it was power-cycled. Now the A8s wait up to 5 s for the drive to clear BSY ("Drive not ready after 5
//   seconds! Is the drive powered on?"), and an A8 or FD that fails or takes over 500 ms ends the read ("A8
//   command N of 768 failed! Is the drive powered on?", or "FD command N of 256 ...", the kit's port closed);
//   ExtractDvdKey32Files then logs "DVDkey files extraction aborted!" as for any failed read.
// - Dropped: the CBT hook that centres each message box (SetWindowsHookEx and UnhookWindowsHookEx),
//   CreateEvent for the OVERLAPPED structures (the read is a promise), `path` (sprintf of "\\.\COM11"), and the
//   `packet` and `benq` arrays, which the original never uses (the packets are sent by the adapter's commands
//   9 and 10 and, for a PC port, by the register writes that follow in the same code).
// - The Xtractors (phase 10): RunDvdKey32's SetCommMask on xtractorSwitchPortHandle and StartUsbXtractorSwitchThread
//   for the kind 2 port are marked in place.
//
// The drive's key is shown on the form and logged as the original does ("key returned: ..."); nothing here prints
// it anywhere else.

import { AtaContext, InitAtaContext, ReadReg8, WriteReg16, WriteReg8 } from '../ata/ata';
import { Application, CheckState, Cursors, MessageBoxButtons, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { memcpy } from '../firmware/mem';
import { Registry } from '../storage/registry';
import { sleep } from '../time';
import { Pl2303 } from '../usb/pl2303';
import { convertToInt } from './convert';
import {
  DRIVE_READY_MS,
  driveNotReadyLine,
  formatHexString,
  selectedChannel,
  sendExploitPacket,
  waitForDriveReady,
} from './dvdkey';
import { Form1 } from './form1';
import './dvdkey';
import './kits';
import './keys';
import './mtk';
import './ports';
import './drives';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    dvdKey32Button_Click(): Promise<void>;
    RunDvdKey32(): Promise<void>;
    ExtractDvdKey32Files(): Promise<void>;
    ReadDriveKeyViaComPort(): Promise<number>;
  }
}

/** The text of the original's "aborted" line, which most failures of ExtractDvdKey32Files log. */
const ABORTED = '\r\n' + 'DVDkey files extraction aborted! ' + '\r\n\r\n';

/**
 * ReadFile(h, buffer, n, &read, &overlapped) under the COMMTIMEOUTS ReadDriveKeyViaComPort sets (see the header):
 * the promise of the bytes the read ends with (fewer than `length` after a timeout, none when nothing came).
 * It starts at once; the caller awaits it where the original calls GetOverlappedResult.
 */
function ReadFile(h: Pl2303, length: number): Promise<Uint8Array> {
  const ReadIntervalTimeout = 20;
  const ReadTotalTimeoutConstant = 20;
  const ReadTotalTimeoutMultiplier = 20;
  const total = ReadTotalTimeoutConstant + ReadTotalTimeoutMultiplier * length;
  const started = performance.now();
  const out = new Uint8Array(length);
  let got = 0;
  return (async (): Promise<Uint8Array> => {
    while (got < length) {
      const left = total - (performance.now() - started);
      if (left <= 0) break;
      // Before the first byte only the total limit counts; after it, the interval limit too.
      const timeout = got > 0 ? Math.min(ReadIntervalTimeout, left) : left;
      const chunk = await h.read(length - got, timeout);
      if (chunk.length === 0) break;
      out.set(chunk.subarray(0, length - got), got);
      got += Math.min(chunk.length, length - got);
    }
    return out.slice(0, got);
  })();
}

Form1.prototype.dvdKey32Button_Click = async function (this: Form1): Promise<void> {
  // dvdKey32Button_Click: the drive's work is queued, as the desktop's blocking UI thread ran it.
  await this.runOperation(async () => {
    await this.DisableDvdKeyButtons();
    try {
      await this.RunDvdKey32();
    } finally {
      // Not in the original (a .NET exception goes to its unhandled-exception box and on): the buttons come back
      // however the operation ends, a refused browser API included.
      this.Cursor = Cursors.Arrow;
      this.EnableDvdKeyButtons();
    }
  });
};

Form1.prototype.RunDvdKey32 = async function (this: Form1): Promise<void> {
  // RunDvdKey32
  // Phase 10 (Xtractor): if (xtractorSwitchPortHandle) SetCommMask(xtractorSwitchPortHandle, 0x40);
  await this.ExtractDvdKey32Files();
  const sel = this.comPortComboBox.SelectedIndex;
  if (
    this.kitFunctionsCheckBox.CheckState === CheckState.Checked &&
    this.usbDeviceList[sel]?.type === 2 &&
    (await this.CheckComPortStatus()) === 1
  ) {
    // Phase 10 (Xtractor): StartUsbXtractorSwitchThread();
  }
};

Form1.prototype.ExtractDvdKey32Files = async function (this: Form1): Promise<void> {
  // ExtractDvdKey32Files
  this.driveKeyStatusLabel.Text = '';
  this.driveKeyLabel.Text = '';
  await Application.DoEvents();
  await this.IdentifySelectedDrive();
  if (this.mtkDriveVendorLabel.Text === 'No Drive Detected!') {
    this.logTextBox.AppendText('\r\n' + 'No Drive Detected! DVDkey files extraction aborted! ' + '\r\n\r\n');
    await MessageBox.Show(
      '        No Drive Detected!' + '\n' + 'DVDkey files extraction aborted! ',
      'DVDkey Extract',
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
      'DVDkey Extract',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadDriveKeyViaComPort()) === 0) {
    this.logTextBox.AppendText(ABORTED);
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Unchecked) await this.SaveKeyBin();
  if ((await this.ReadAndSaveInquiry()) === 0) {
    this.logTextBox.AppendText(ABORTED);
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadLiteonSecretInquiry()) === 0) {
    this.logTextBox.AppendText(ABORTED);
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadAndSaveIdentify()) === 0) {
    this.logTextBox.AppendText(ABORTED);
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  if ((await this.ReadAndSaveSerialBlock()) === 0) {
    this.logTextBox.AppendText(ABORTED);
    this.driveKeyStatusLabel.Text = ' ';
    this.driveKeyLabel.Text = ' ';
    return;
  }
  await this.BuildDummyBin();
  if (this.hasBackupFolder && (await this.VerifyDriveKey(this.slotPointers[1]!.key)) === 1) {
    this.mainTabControl.SelectedTab = this.Benq;
    this.keyVerifiedPictureBox.Visible = true;
    this.keyNotFoundPictureBox.Visible = false;
    this.mtkVerifiedPictureBox.Visible = true;
    this.mtkNotFoundPictureBox.Visible = false;
    this.mtkDvdKeyStatusLabel.Text = 'Verified';
    this.keyDvdKeyStatusLabel.Text = 'Verified';
    // (No " !" after "C4eva" here, as in the original.)
    this.logTextBox.AppendText(
      'Target Key verified, thanks C4eva' + '\r\n' + 'Proceeding with LO-Erase' + '\r\n',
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

Form1.prototype.ReadDriveKeyViaComPort = async function (this: Form1): Promise<number> {
  // ReadDriveKeyViaComPort
  let i: number;
  const drvKey = new Uint8Array(16);
  const serial_a = new Uint8Array(24);
  const data_b = new Uint8Array(24);
  const source = new Uint8Array(32);
  source.set(Array.from('DVDKey32 extract', (c) => c.charCodeAt(0))); // "DVDKey32 extract" then zeros

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const sel10 = this.comPortComboBox.SelectedIndex;
  const entry = this.usbDeviceList[sel10];
  const portName = entry?.portName ?? '';
  if ((await this.HalfTrayViaComDevice()) === 1) await sleep(500);
  else if (port === 0) {
    await MessageBox.Show(
      'Power on drive with tray half open.',
      'DVDKey32',
      MessageBoxButtons.OK,
      MessageBoxIcon.Information,
    );
  }
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  let delayStr: string;
  const stored = key.GetValue('Delay32');
  if (stored !== null) delayStr = stored;
  else {
    key.SetValue('Delay32', '0');
    delayStr = '0';
  }
  key.Close();
  let delay = convertToInt(delayStr) * 1000;
  if (delay > 20000) delay = 20000;
  if (delay) {
    const ticks = Math.trunc(delay / 250);
    this.logTextBox.AppendText('DVDkey delayed by ' + delayStr + ' seconds' + '\r\n');
    for (let k = 0; k < ticks; k++) {
      this.logTextBox.AppendText('.');
      await sleep(250);
    }
    this.logTextBox.AppendText('\r\n');
  }
  this.logTextBox.AppendText('Sending DVDKey request to I/O port ' + this.keyPortAddressLabel.Text);
  this.logTextBox.AppendText(' and ' + this.comPortComboBox.Text + '\r\n\r\n');
  this.driveKeyStatusLabel.Text = ' ';
  this.driveKeyLabel.Text = ' ';
  this.Cursor = Cursors.WaitCursor;
  const ctx = new AtaContext();
  InitAtaContext(ctx, port, 0, 1, 10000);
  if (port) {
    await WriteReg8(ctx.regs.device, drv);
    await WriteReg8(ctx.regs.command, 8);
    while ((await ReadReg8(ctx.regs.status)) & 0x80);
  }
  // JungleFlasherWeb change (bug 24): the A8s go to a ready drive, or not at all.
  if (!(await waitForDriveReady(ctx, drv, DRIVE_READY_MS))) {
    this.logTextBox.AppendText(driveNotReadyLine(DRIVE_READY_MS));
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  for (i = 0; i < 0x300; i++) {
    if (ctx.regs.data === 0) {
      // JungleFlasherWeb change (bug 24): an A8 that failed or reached no drive ends the read.
      if (!(await sendExploitPacket(this, 9, i + 1))) {
        this.Cursor = Cursors.Arrow;
        return 0;
      }
    } else {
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
  // CreateFile on the COM port: opening the kit's PL2303.
  const h = entry?.device ? await Pl2303.open(entry.device) : null;
  if (!h) {
    this.logTextBox.AppendText('\r\n' + 'Failed to open com port ' + portName + '\r\n');
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  // GetCommState, SetCommState (115200 8N1, no XON/XOFF) and SetCommTimeouts (applied by ReadFile above).
  await h.setLineCoding(115200, 8, 0, 0);
  const read = ReadFile(h, 24);
  for (i = 0; i < 0x100; i++) {
    if (ctx.regs.data === 0) {
      // JungleFlasherWeb change (bug 24): an FD that failed or reached no drive ends the read.
      if (!(await sendExploitPacket(this, 10, i + 1))) {
        await read;
        await h.close();
        this.Cursor = Cursors.Arrow;
        return 0;
      }
    } else {
      await WriteReg8(ctx.regs.device, drv);
      while ((await ReadReg8(ctx.regs.status)) & 0x80);
      await WriteReg8(ctx.regs.command, 0xa0);
      while ((await ReadReg8(ctx.regs.status)) & 0x80);
      await WriteReg16(ctx.regs.data, 0xefd);
      await WriteReg16(ctx.regs.data, 0x4542);
      await WriteReg16(ctx.regs.data, 0x514e);
      await WriteReg16(ctx.regs.data, 0);
      await WriteReg16(ctx.regs.data, 0);
      await WriteReg16(ctx.regs.data, 0);
    }
    if (i % 64 === 0) this.logTextBox.AppendText('.');
    await Application.DoEvents();
  }
  // GetOverlappedResult(h, &ovRead_d, &read, TRUE): the bytes the read ended with; the rest of serial_a is zero.
  serial_a.set(await read);
  memcpy(data_b, serial_a, 24);
  this.Cursor = Cursors.Arrow;
  if (
    data_b[0] === 0x83 &&
    data_b[4] === 0x83 &&
    data_b[8] === 0x83 &&
    data_b[12] === 0x83 &&
    data_b[16] === 0x83 &&
    data_b[20] === 0x83 &&
    data_b[22] === 0x20 &&
    data_b[23] === 0x20
  )
    this.logTextBox.AppendText(' Serial Data looks ok, ' + ' ');
  else {
    this.logTextBox.AppendText(' Serial Data is bad, ' + '\r\n');
    await MessageBox.Show(
      '***WARNING*** Serial Data is bad',
      'DVDKey32',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    this.driveKeyStatusLabel.Text = 'Bad';
    await h.close();
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  memcpy(drvKey, serial_a.subarray(1), 3);
  memcpy(drvKey.subarray(3), serial_a.subarray(5), 3);
  memcpy(drvKey.subarray(6), serial_a.subarray(9), 3);
  memcpy(drvKey.subarray(9), serial_a.subarray(13), 3);
  memcpy(drvKey.subarray(12), serial_a.subarray(17), 3);
  memcpy(drvKey.subarray(15), serial_a.subarray(21), 1);
  const formattedText = formatHexString(drvKey, 16);
  this.logTextBox.AppendText('key returned: ' + formattedText + '\r\n');
  this.driveKeyLabel.Text = formattedText;
  this.driveKeyStatusLabel.Text = 'Good';
  this.Cursor = Cursors.Arrow;
  await h.close();
  if ((await this.VerifyDriveKey(drvKey)) !== 1) {
    this.logTextBox.AppendText('\r\n' + 'Extracted drive key failed Verification !' + '\r\n\r\n');
    this.Cursor = Cursors.Arrow;
    this.driveKeyLabel.Text = '';
    this.driveKeyStatusLabel.Text = 'bad';
    return 0;
  }
  this.logTextBox.AppendText('\r\n' + 'Extracted drive key passed Verification !' + '\r\n\r\n');
  memcpy(this.slotPointers[2]!.key, drvKey, 16);
  memcpy(this.slotPointers[2]!.firmwareVersion, source, 32);
  return 1;
};
