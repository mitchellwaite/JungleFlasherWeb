// The Hitachi-LG GDR-3120L tab (phase 7a, 7b): Mode B, the revision, the options, the radio buttons, the tray and
// the unlocks. Form1.h's methods, added to Form1 as in ports.ts. Detection (DetectHitachiAndCheckKeyDb,
// DetectHitachi78Or79) is in drives.ts, the tab's operations (RunHitachiOperation) in hitachiflash.ts.
//
// What a browser changes, as in benq.ts and mtk.ts:
// - Only the Port I/O functions are ported (docs/PLAN.md, decision 5): where the original branches on the WinAPI
//   (useWinApiRadioButton->Checked, hitachiAccessMethod == 0) the condition stays and its body is a comment. Use
//   WinAPI is disabled here, so those branches can't run; the commands 01, 05 and 07 that hand the drive to Windows
//   are never sent (CLAUDE.md).
// - The CBT hook lines around each MessageBox::Show (SetWindowsHookEx / UnhookWindowsHookEx) are dropped.
// - The Escape key is GetAsyncKeyState(VK_ESCAPE) as in the other modules (forms/keyboard.ts).
// - Each button's handler runs its work as an operation (runOperation), as the blocking UI thread ran it; the
//   methods the CK3 Pro's LCD menu calls (SendModeBAndRescan, RunUnlock79) are called as operations there.
//
// The original's quirks kept here: the 'HL' run's result in UnlockHitachiDrivePortIo is not checked (the 47/59
// unlock's Port I/O "run" step, docs/PLAN.md, phase 7 "Done when"), the Port I/O functions return 0 ("success") with
// no port (bug 18), the "Unlock" texts of the button that reads "Execute" (bug 18), and the Mode B prompt shown
// only without a working folder.

import { AtaContext, AtapiDataIn, AtapiDataOut, AtapiNonData, InitAtaContext, type Ref } from '../ata/ata';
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
import { hitachiUnlock47_q, hitachiUnlock59_a } from '../generated/data/form1_data';
import { Registry } from '../storage/registry';
import { sleep } from '../time';
import { convertToInt } from './convert';
import { formatHexDump } from './dvdkey';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';
import './drives';
import './ports';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    sendModeBButton_Click(): Promise<void>;
    SendModeBAndRescan(): Promise<void>;
    SendHitachiModeBAndInquiry(): Promise<number>;
    hitachiOpenTrayButton_Click(): Promise<void>;
    hitachiCloseTrayButton_Click(): Promise<void>;
    OpenTrayPortIo(): Promise<void>;
    CloseTrayPortIo(): Promise<void>;
    EjectDiscIfPresentPortIo(): Promise<void>;
    ReadHitachiOptions(): void;
    ReportHitachiRevision(revChecksum: number): number;
    SelectHitachiRevisionRadio(revChecksum: number): void;
    dumpDriveRadioButton_CheckedChanged(): void;
    usePortIoRadioButton_CheckedChanged(): void;
    manualSpoofRadioButton_CheckedChanged(): void;
    autoSpoofRadioButton_CheckedChanged(): void;
    flashLtPlusRadioButton_CheckedChanged(): void;
    restoreFirmwareRadioButton_CheckedChanged(): void;
    setChecksumRadioButton_CheckedChanged(): void;
    freeFlashRadioButton_CheckedChanged(): void;
    hitachiRev79RadioButton_CheckedChanged(): void;
    UnlockHitachiDrive(): Promise<number>;
    UnlockHitachiDrivePortIo(): Promise<number>;
    unlock79AutomaticCheckBox_CheckedChanged(): void;
    unlock79Button_Click(): Promise<void>;
    RunUnlock79(): Promise<void>;
    unlock79PlayButton_Click(): Promise<void>;
    PlayPauseUnlock79CdPortIo(): Promise<void>;
    ExecuteUnlock79PortIo(): Promise<void>;
    AutoUnlock79PortIo(): Promise<void>;
  }
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected (the original reads outside the list) an empty channel. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

/** The `dev` of every ATAPI call: 0 for the master (drive 0xA0), 0x10 for the slave. */
function deviceOf(channel: AtaChannelInfo): number {
  return channel.drive === 0xa0 ? 0 : 0x10;
}

function ch(c: string): number {
  return c.charCodeAt(0);
}

// -----------------------------------------------------------------------------------------------------
// Mode B

Form1.prototype.SendHitachiModeBAndInquiry = async function (this: Form1): Promise<number> {
  // SendHitachiModeBAndInquiry
  const done: Ref = { value: 0 };
  const inquiry = new Uint8Array(36);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  if (!this.hasBackupFolder) {
    let msg = '' + 'You are about to send the mode-B command to your Hitachi Drive.' + '\n';
    msg += 'For Best results open drive tray now and power off the drive.' + '\n';
    msg += 'Then press OK to continue. When dots show, power on the drive.' + '\n';
    msg += 'Drive should respond to normal windows Inquiry and close.' + '\n';
    if (this.useWinApiRadioButton.Checked === true)
      msg += 'Wait 15 seconds for Windows to recognise drive..' + '\n';
    msg += '\n' + "When done, it's important to confirm Mode-B with double press to" + '\n';
    msg += 'open and close drive tray.' + '\n\n';
    msg += 'Press Escape to cancel.';
    const answer = await MessageBox.Show(
      msg,
      'Send Mode-B Command',
      MessageBoxButtons.OKCancel,
      MessageBoxIcon.Question,
    );
    if (answer === DialogResult.Cancel) return 1;
  }
  InitAtaContext(ctx, port, 0, 1, 250);
  cdb[0] = 0xe7;
  cdb[1] = ch('H');
  cdb[2] = ch('I');
  cdb[3] = ch('T');
  cdb[4] = ch('0');
  cdb[5] = 0x90;
  cdb[6] = 0x90;
  cdb[7] = 0xd0;
  cdb[8] = 1;
  // The Bad Ass is no different: the same CDB every 250 ms (the call's own timeout is 250 ms too).
  while (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
    this.logTextBox.AppendText('.');
    await Application.DoEvents();
    await sleep(250);
    if (GetAsyncKeyState(VK_ESCAPE)) {
      this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
      return 1;
    }
  }
  cdb.fill(0);
  cdb[0] = 0x12;
  cdb[4] = 36;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, inquiry, done, 36, 1, ctx)) {
    await MessageBox.Show('Inquiry command Failed !', 'Warning', MessageBoxButtons.OK, MessageBoxIcon.Hand);
    return 1;
  }
  const formattedText = formatHexDump(inquiry, 36, 0);
  this.logTextBox.AppendText('\r\n' + 'Drive, answers normal Windows Inquiry 12 0 0 0 24 0' + '\r\n');
  this.logTextBox.AppendText(formattedText + '\r\n');
  this.logTextBox.AppendText('Mode-B Done! ' + '\r\n');
  if (inquiry[34] === ch('5')) this.hitachiRev59RadioButton.Checked = true;
  else if (inquiry[34] === ch('7')) this.hitachiRev79RadioButton.Checked = true;
  else if (inquiry[34] === ch('4') && inquiry[35] !== ch('0')) this.hitachiRev47RadioButton.Checked = true;
  else if (inquiry[34] === ch('3') && inquiry[35] === ch('6')) this.hitachiRev36RadioButton.Checked = true;
  else this.hitachiRev32RadioButton.Checked = true;
  let tries = 0;
  for (;;) {
    cdb.fill(0);
    cdb[0] = 0x1b; // START STOP UNIT: close the tray
    cdb[4] = 3;
    if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
      await sleep(200);
      if (tries === 10) return 1;
      tries++;
      continue;
    }
    break;
  }
  if (port === 0 && this.keyUsbOnlyCheckBox.CheckState === CheckState.Unchecked) {
    // Not ported: the adapter's release commands 01, 05 and 07 and CloseX360UsbPro, which hand the drive to Windows
    // (CLAUDE.md; Use USB Only is always checked here, so the original doesn't reach them either).
  }
  return 0;
};

Form1.prototype.sendModeBButton_Click = function (this: Form1): Promise<void> {
  // sendModeBButton_Click
  return this.runOperation(() => this.SendModeBAndRescan());
};

Form1.prototype.SendModeBAndRescan = async function (this: Form1): Promise<void> {
  // SendModeBAndRescan
  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  const count = this.ioPortComboBox.Items.Count;
  if (this.useWinApiRadioButton.Checked === true && port === 0 && count !== 0) {
    // Not ported: the WinAPI twin (decision 5): SendX360UsbCommand(2), isUsbProReleased = false, Sleep(10).
  }
  if (await this.SendHitachiModeBAndInquiry()) return;
  if (this.useWinApiRadioButton.Checked === true) {
    // Not ported: the WinAPI twin (decision 5): releasing the adapter (command 01), the 3 s wait and
    // ScanForHitachiDrive (the drive letters), with the wait cursor.
    this.Cursor = Cursors.WaitCursor;
    await sleep(3000);
    await Application.DoEvents();
    this.Cursor = Cursors.Arrow;
  }
};

// -----------------------------------------------------------------------------------------------------
// The tray

Form1.prototype.OpenTrayPortIo = async function (this: Form1): Promise<void> {
  // OpenTrayPortIo
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  const count = this.ioPortComboBox.Items.Count;
  const dev = deviceOf(channel);
  if (this.useWinApiRadioButton.Checked === true && port === 0 && count !== 0) {
    // Not ported: the WinAPI twin (decision 5): SendX360UsbCommand(2), isUsbProReleased = false, Sleep(100).
  }
  InitAtaContext(ctx, port, 0, 1, 10000);
  cdb[0] = 0x1b; // START STOP UNIT, LoEj: eject
  cdb[4] = 2;
  if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
    await sleep(1500);
    if (await AtapiNonData(cdb, 12, dev, 1, ctx))
      this.logTextBox.AppendText('Drive Aborted the command' + '\r\n');
    else this.logTextBox.AppendText('Tray Opening' + '\r\n');
  } else this.logTextBox.AppendText('Tray Opening' + '\r\n');
  if (this.useWinApiRadioButton.Checked === true && port === 0 && count !== 0) {
    // Not ported: the WinAPI twin (decision 5): SendX360UsbCommand(1), isUsbProReleased = true.
  }
};

Form1.prototype.CloseTrayPortIo = async function (this: Form1): Promise<void> {
  // CloseTrayPortIo
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  const count = this.ioPortComboBox.Items.Count;
  const dev = deviceOf(channel);
  if (this.useWinApiRadioButton.Checked === true && port === 0 && count !== 0) {
    // Not ported: the WinAPI twin (decision 5): SendX360UsbCommand(2), isUsbProReleased = false, Sleep(100).
  }
  InitAtaContext(ctx, port, 0, 1, 10000);
  cdb[0] = 0x1b; // START STOP UNIT, LoEj + start: load
  cdb[4] = 3;
  if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
    await sleep(1500);
    if (await AtapiNonData(cdb, 12, dev, 1, ctx))
      this.logTextBox.AppendText('Drive Aborted the command' + '\r\n');
    else this.logTextBox.AppendText('Tray Closing' + '\r\n');
  } else this.logTextBox.AppendText('Tray Closing' + '\r\n');
  if (this.useWinApiRadioButton.Checked === true && port === 0 && count !== 0) {
    // Not ported: the WinAPI twin (decision 5): commands 01, 05 and 07 (the release to Windows), never sent here.
  }
};

Form1.prototype.hitachiOpenTrayButton_Click = function (this: Form1): Promise<void> {
  // hitachiOpenTrayButton_Click
  return this.runOperation(() => this.OpenTrayPortIo());
};

Form1.prototype.hitachiCloseTrayButton_Click = function (this: Form1): Promise<void> {
  // hitachiCloseTrayButton_Click
  return this.runOperation(() => this.CloseTrayPortIo());
};

Form1.prototype.EjectDiscIfPresentPortIo = async function (this: Form1): Promise<void> {
  // EjectDiscIfPresentPortIo
  const done: Ref = { value: 0 };
  const sense = new Uint8Array(18);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  InitAtaContext(ctx, port, 0, 1, 10000);
  cdb[0] = 0; // TEST UNIT READY
  await AtapiNonData(cdb, 12, dev, 1, ctx);
  cdb.fill(0);
  sense.fill(0);
  cdb[0] = 3; // REQUEST SENSE
  cdb[4] = 18;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, sense, done, 18, 1, ctx)) {
    this.logTextBox.AppendText('Error Grabbing Sence Data...' + '\r\n');
    return;
  }
  const key = sense[2]! & 0x0f;
  if (key === 2 && sense[12] === 0x3a && sense[13] === 0) {
    // 2/3A/00: no medium
    this.logTextBox.AppendText('No Disc in Drive, proceeding.' + '\r\n');
    return;
  }
  if (key === 2 && sense[12] === 4 && sense[13] === 1) {
    // 2/04/01: becoming ready
    this.logTextBox.AppendText('Disc in Tray - No disc is required, Ejecting, remove next time...' + '\r\n');
  } else if (key === 0 && sense[12] === 0 && sense[13] === 0) {
    // no sense: ready
    this.logTextBox.AppendText('Disc in Tray - No disc is required, Ejecting, remove next time...' + '\r\n');
  } else if (key === 6 && sense[12] === 0x28 && sense[13] === 0) {
    // 6/28/00: medium changed
    this.logTextBox.AppendText('Unit Not ready... Ejecting' + '\r\n');
  } else return;
  cdb[0] = 0x1b; // START STOP UNIT, LoEj: eject (the CDB is not cleared first, as in the original)
  cdb[4] = 2;
  if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
    this.logTextBox.AppendText('Error Sending Stop Unit Command...' + '\r\n');
    return;
  }
  await sleep(2000);
};

// -----------------------------------------------------------------------------------------------------
// The revision and the options

Form1.prototype.ReportHitachiRevision = function (this: Form1, revChecksum: number): number {
  // ReportHitachiRevision. The original's `args`, `dir` and `text` (the program's folder) are never read.
  const rev = revChecksum >>> 0;
  const names: [number, string][] = [
    [0x2f0d9d76, '0032'],
    [0x1f90d17e, '0036'],
    [0x673151c9, '0040'],
    [0xfc84038c, '0046'],
    [0x010c5fd1, '0047'],
    [0xb2ce9a7e, '0058'],
    [0x0f14e0c6, '0059'],
    [0x2df679d5, '0078-4B00'],
    [0x9fc72e42, '0078-4C30'],
    [0xc098682c, '0078-4D20'],
    [0x5857b477, '0078-4E10'],
    [0xa068c006, '0079-4B00'],
    [0x30579292, '0079-4C30'],
    [0x3c24a460, '0079-4D20'],
    [0xcac9faa7, '0079-4E10'],
  ];
  const found = names.find(([sum]) => sum === rev);
  if (!found) {
    this.logTextBox.AppendText('\r\n' + 'Drive rev undetermined, Aborting!' + '\r\n');
    return 1;
  }
  this.logTextBox.AppendText('\r\n' + 'Drive is rev ' + found[1] + '\r\n');
  return 0;
};

Form1.prototype.SelectHitachiRevisionRadio = function (this: Form1, revChecksum: number): void {
  // SelectHitachiRevisionRadio
  const rev = revChecksum >>> 0;
  if (rev === 0x2f0d9d76 || rev === 0x673151c9) this.hitachiRev32RadioButton.Checked = true;
  else if (rev === 0x1f90d17e) this.hitachiRev36RadioButton.Checked = true;
  else if (rev === 0xfc84038c || rev === 0x010c5fd1) this.hitachiRev47RadioButton.Checked = true;
  else if (rev === 0xb2ce9a7e || rev === 0x0f14e0c6) this.hitachiRev59RadioButton.Checked = true;
  else if (
    rev === 0x2df679d5 ||
    rev === 0x9fc72e42 ||
    rev === 0xc098682c ||
    rev === 0x5857b477 ||
    rev === 0xa068c006 ||
    rev === 0x30579292 ||
    rev === 0x3c24a460 ||
    rev === 0xcac9faa7
  )
    this.hitachiRev79RadioButton.Checked = true;
};

Form1.prototype.ReadHitachiOptions = function (this: Form1): void {
  // ReadHitachiOptions
  if (this.hitachiRev32RadioButton.Checked === true) {
    this.hitachiRevision = 32;
    this.hitachiRevisionText = '0032/0040';
  } else if (this.hitachiRev36RadioButton.Checked === true) {
    this.hitachiRevision = 36;
    this.hitachiRevisionText = '0036';
  } else if (this.hitachiRev47RadioButton.Checked === true) {
    this.hitachiRevision = 47;
    this.hitachiRevisionText = '0046/0047';
  } else if (this.hitachiRev59RadioButton.Checked === true) {
    this.hitachiRevision = 59;
    this.hitachiRevisionText = '0058/0059';
  } else if (this.hitachiRev79RadioButton.Checked === true) {
    this.hitachiRevision = 79;
    this.hitachiRevisionText = '0078/0079';
  }
  if (this.classicTransferRadioButton.Checked === true) {
    this.hitachiTransferMethod = 0;
    this.hitachiTransferMethodText = 'Classic Ram Peek';
  } else if (this.ramUploadTransferRadioButton.Checked === true) {
    this.hitachiTransferMethod = 1;
    this.hitachiTransferMethodText = 'Ram Upload';
  } else if (this.modeSelectTransferRadioButton.Checked === true) {
    this.hitachiTransferMethod = 2;
    this.hitachiTransferMethodText = 'Mode Select';
  } else if (this.ramPokeTransferRadioButton.Checked === true) {
    this.hitachiTransferMethod = 3;
    this.hitachiTransferMethodText = 'Ram Poke';
  }
  if (this.dumpDriveRadioButton.Checked === true) {
    this.hitachiOperation = 0;
    this.hitachiOperationText = 'Dumping f/w of';
  } else if (this.manualSpoofRadioButton.Checked === true) {
    this.hitachiOperation = 1;
    this.hitachiOperationText = 'Flashing Keys to';
  } else if (this.autoSpoofRadioButton.Checked === true) {
    this.hitachiOperation = 2;
    this.hitachiOperationText = "Flashing Spoof ID's to";
  } else if (this.flashLtPlusRadioButton.Checked === true) {
    this.hitachiOperation = 3;
    this.hitachiOperationText = 'Flashing Hacked f/w to';
  } else if (this.restoreFirmwareRadioButton.Checked === true) {
    this.hitachiOperation = 4;
    this.hitachiOperationText = 'Restoring Stock f/w to';
  } else if (this.setChecksumRadioButton.Checked === true) {
    this.hitachiOperation = 5;
    this.hitachiOperationText = 'Fixing Checksum of';
  } else if (this.freeFlashRadioButton.Checked === true) {
    this.hitachiOperation = 6;
    this.hitachiOperationText = 'Free flashing to';
  }
  if (this.hitachiTransferMethod === 0 && this.hitachiOperation === 0 && this.hitachiRevision !== 79)
    this.hitachiRevisionText = 'Pre 78';
  if (this.useWinApiRadioButton.Checked === true) {
    this.hitachiAccessMethod = 0;
    this.hitachiAccessMethodText = 'Method via WIN32 API';
  } else if (this.usePortIoRadioButton.Checked === true) {
    this.hitachiAccessMethod = 1;
    this.hitachiAccessMethodText = 'Method over Port IO';
  }
};

// -----------------------------------------------------------------------------------------------------
// The radio buttons

Form1.prototype.dumpDriveRadioButton_CheckedChanged = function (this: Form1): void {
  // dumpDriveRadioButton_CheckedChanged
  this.hitachiFlashButton.Text = 'Read to Source';
  this.sectorListBox.Items.Clear();
  this.hitachiFlashButton.Enabled = true;
  this.UpdateTransferMethodOptions();
};

Form1.prototype.usePortIoRadioButton_CheckedChanged = function (this: Form1): void {
  // usePortIoRadioButton_CheckedChanged
  // Dropped: the original's `isFormReady && port == 0 && count != 0` branch, which takes the adapter back from
  // Windows when Use Port I/O is checked (SendX360UsbCommand(2), isUsbProReleased = false, Sleep(10)) and releases
  // it when it is unchecked (commands 01, 05 and 07), and the Sleep(200) after it that waits for the adapter to
  // settle. This page never releases the drive to Windows (CLAUDE.md) and Use WinAPI can't be selected, so
  // there is nothing to take back or to wait for; the startup's flips of the two buttons must not send commands.
  this.UpdateTransferMethodOptions();
};

/** The five handlers that set the flash button's caption and the sector list from the chosen operation. */
function operationChosen(form: Form1, text: string, items: string[]): void {
  form.hitachiFlashButton.Text = text;
  form.sectorListBox.Items.Clear();
  for (const item of items) form.sectorListBox.Items.Add(item);
  form.hitachiFlashButton.Enabled = true;
}

Form1.prototype.manualSpoofRadioButton_CheckedChanged = function (this: Form1): void {
  // manualSpoofRadioButton_CheckedChanged
  if (this.manualSpoofRadioButton.Checked === true)
    operationChosen(this, 'Manual Spoof', ['Calculated at', 'Run time.....']);
};

Form1.prototype.autoSpoofRadioButton_CheckedChanged = function (this: Form1): void {
  // autoSpoofRadioButton_CheckedChanged
  if (this.autoSpoofRadioButton.Checked === true)
    operationChosen(this, 'Auto Spoof', ['Calculated at', 'Run time.....']);
};

Form1.prototype.flashLtPlusRadioButton_CheckedChanged = function (this: Form1): void {
  // flashLtPlusRadioButton_CheckedChanged
  if (this.flashLtPlusRadioButton.Checked === true)
    operationChosen(this, 'Flash LT-Plus', ['Calculated at', 'Run time.....']);
};

Form1.prototype.restoreFirmwareRadioButton_CheckedChanged = function (this: Form1): void {
  // restoreFirmwareRadioButton_CheckedChanged
  if (this.restoreFirmwareRadioButton.Checked === true)
    operationChosen(this, 'Restore to Stock', ['Calculated at', 'Run time.....']);
};

Form1.prototype.setChecksumRadioButton_CheckedChanged = function (this: Form1): void {
  // setChecksumRadioButton_CheckedChanged
  if (this.setChecksumRadioButton.Checked === true) operationChosen(this, 'Fix Checksum', ['0x9003E000']);
};

Form1.prototype.freeFlashRadioButton_CheckedChanged = function (this: Form1): void {
  // freeFlashRadioButton_CheckedChanged
  if (this.freeFlashRadioButton.Checked === true)
    operationChosen(this, 'Free Flash', ['Calculated at', 'Run time.....']);
};

Form1.prototype.hitachiRev79RadioButton_CheckedChanged = function (this: Form1): void {
  // hitachiRev79RadioButton_CheckedChanged
  this.UpdateTransferMethodOptions();
};

// -----------------------------------------------------------------------------------------------------
// The unlocks

Form1.prototype.UnlockHitachiDrive = async function (this: Form1): Promise<number> {
  // UnlockHitachiDrive
  if (this.hitachiAccessMethod === 0) {
    // Not ported: UnlockHitachiDriveWinApi (decision 5).
  }
  if (this.hitachiAccessMethod === 1 && (await this.UnlockHitachiDrivePortIo())) return 1;
  return 0;
};

Form1.prototype.UnlockHitachiDrivePortIo = async function (this: Form1): Promise<number> {
  // UnlockHitachiDrivePortIo
  const done: Ref = { value: 0 };
  const data = new Uint8Array(8);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  InitAtaContext(ctx, port, 0, 1, 10000);
  let unlock: Uint8Array;
  if (this.hitachiRevision === 47) unlock = hitachiUnlock47_q.subarray(0, 12);
  else if (this.hitachiRevision === 59) unlock = hitachiUnlock59_a.subarray(0, 12);
  else return 0;
  for (let i = 0; i < 12; i++) {
    cdb.fill(0);
    cdb[0] = 0xe7; // E7 'HIT' CC: poke one byte into the drive's RAM at 0x80000000 + i
    cdb[1] = ch('H');
    cdb[2] = ch('I');
    cdb[3] = ch('T');
    cdb[4] = 0xcc;
    cdb[5] = unlock[i]!;
    const addr = (i + 0x80000000) >>> 0;
    cdb[8] = (addr & 0xff000000) >>> 24;
    cdb[9] = (addr & 0xff0000) >>> 16;
    cdb[10] = (addr & 0xff00) >>> 8;
    cdb[11] = addr & 0xff;
    if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
      this.logTextBox.AppendText('Ram Poke Failed' + '\r\n');
      this.Cursor = Cursors.Arrow;
      return 1;
    }
  }
  await sleep(100);
  cdb.fill(0);
  data.fill(0);
  cdb[0] = 0x55; // MODE SELECT(10): execute mode on
  cdb[1] = 0x10;
  cdb[8] = 8;
  data[1] = 6;
  if (
    (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 8, 1, ctx)) &&
    (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 8, 1, ctx)) &&
    (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 8, 1, ctx))
  ) {
    this.logTextBox.AppendText('Enable Execute Failed' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return 1;
  }
  await sleep(100);
  cdb.fill(0);
  data.fill(0);
  cdb[0] = 0x55; // MODE SELECT(10) 'HL': run the poked code
  cdb[1] = 0x10;
  cdb[3] = ch('H');
  cdb[4] = ch('L');
  cdb[8] = 8;
  data[1] = 6;
  // The result isn't checked, as in the original (docs/PLAN.md, phase 7 "Done when": check on hardware).
  await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 8, 1, ctx);
  this.logTextBox.AppendText('UnLocked!' + '\r\n');
  cdb.fill(0);
  cdb[0] = 0x55; // bare MODE SELECT(10): execute mode off
  if ((await AtapiNonData(cdb, 12, dev, 1, ctx)) && (await AtapiNonData(cdb, 12, dev, 1, ctx))) {
    this.logTextBox.AppendText('Disable Execute Failed' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return 1;
  }
  this.Cursor = Cursors.Arrow;
  return 0;
};

Form1.prototype.unlock79AutomaticCheckBox_CheckedChanged = function (this: Form1): void {
  // unlock79AutomaticCheckBox_CheckedChanged
  if (this.unlock79AutomaticCheckBox.CheckState === CheckState.Checked) {
    this.unlock79PlayButton.Enabled = false;
    this.unlock79Button.Text = '79 Unlock';
    this.logTextBox.AppendText('79 Unlock set to Automatic.' + '\r\n');
  } else {
    this.unlock79PlayButton.Enabled = true;
    this.unlock79Button.Text = 'Execute';
    this.logTextBox.AppendText('79 Unlock set to manual mode.' + '\r\n');
  }
};

Form1.prototype.unlock79Button_Click = function (this: Form1): Promise<void> {
  // unlock79Button_Click
  return this.runOperation(() => this.RunUnlock79());
};

Form1.prototype.RunUnlock79 = async function (this: Form1): Promise<void> {
  // RunUnlock79
  if (this.unlock79AutomaticCheckBox.CheckState === CheckState.Unchecked) {
    if (this.usePortIoRadioButton.Checked === true) await this.ExecuteUnlock79PortIo();
    else if (this.useWinApiRadioButton.Checked === true) {
      // Not ported: ExecuteUnlock79WinApi (decision 5).
    }
  }
  if (this.unlock79AutomaticCheckBox.CheckState === CheckState.Checked) {
    if (this.usePortIoRadioButton.Checked === true) await this.AutoUnlock79PortIo();
    else if (this.useWinApiRadioButton.Checked === true) {
      // Not ported: AutoUnlock79WinApi (decision 5).
    }
  }
};

Form1.prototype.unlock79PlayButton_Click = function (this: Form1): Promise<void> {
  // unlock79PlayButton_Click
  return this.runOperation(async () => {
    if (this.usePortIoRadioButton.Checked === true) await this.PlayPauseUnlock79CdPortIo();
    else if (this.useWinApiRadioButton.Checked === true) {
      // Not ported: PlayPauseUnlock79CdWinApi (decision 5).
    }
  });
};

Form1.prototype.PlayPauseUnlock79CdPortIo = async function (this: Form1): Promise<void> {
  // PlayPauseUnlock79CdPortIo
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  InitAtaContext(ctx, port, 0, 1, 10000);
  if (this.unlock79PlayButton.Text === 'Play') {
    cdb[0] = 0xa5; // PLAY AUDIO(12): 0x12B (299) blocks from LBA 0
    cdb[8] = 1;
    cdb[9] = 43;
    if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
      this.logTextBox.AppendText('Failed to Play 79Unlock Audio CD' + '\r\n');
      return;
    }
    this.logTextBox.AppendText('Played 79Unlock Audio CD' + '\r\n');
    this.unlock79PlayButton.Text = 'Pause';
    await sleep(200);
  } else if (this.unlock79PlayButton.Text === 'Pause') {
    cdb[0] = 0x4b; // PAUSE/RESUME: pause
    if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
      this.logTextBox.AppendText('Failed to Pause 79Unlock Audio CD' + '\r\n');
      return;
    }
    this.unlock79PlayButton.Text = 'Play';
    this.logTextBox.AppendText('Paused 79Unlock Audio CD' + '\r\n');
    await MessageBox.Show(
      'Now! You Need to Physically eject the 79Unlock CD, then, click the' +
        '\n' +
        "'Unlock' button to execute the unlock code in Ram." +
        '\n\n' +
        "Select the IO Port the 79 is on, click 'Open' button in Port Properties.",
      '79 Unlock',
      MessageBoxButtons.OK,
      MessageBoxIcon.Information,
    );
  }
};

Form1.prototype.ExecuteUnlock79PortIo = async function (this: Form1): Promise<void> {
  // ExecuteUnlock79PortIo
  const done: Ref = { value: 0 };
  const data = new Uint8Array(8);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  InitAtaContext(ctx, port, 0, 1, 10000);
  cdb[0] = 0x55; // MODE SELECT(10): execute mode on
  cdb[1] = 0x10;
  cdb[8] = 8;
  data[1] = 6;
  if (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 8, 1, ctx)) {
    this.logTextBox.AppendText('UnLock Failed' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return;
  }
  cdb.fill(0);
  cdb[0] = 0xe7; // E7 'HIT' 3B 07: execute the code in RAM
  cdb[1] = ch('H');
  cdb[2] = ch('I');
  cdb[3] = ch('T');
  cdb[4] = 0x3b;
  cdb[5] = 7;
  cdb[11] = 1;
  if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
    this.logTextBox.AppendText('UnLock Failed..' + '\r\n');
    return;
  }
  this.logTextBox.AppendText('UnLocked!' + '\r\n');
  this.Cursor = Cursors.Arrow;
};

Form1.prototype.AutoUnlock79PortIo = async function (this: Form1): Promise<void> {
  // AutoUnlock79PortIo
  const done: Ref = { value: 0 };
  const data = new Uint8Array(8);
  const cdb = new Uint8Array(12);
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = deviceOf(channel);
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  let delay: string;
  const stored = key.GetValue('Delay79');
  if (stored !== null) delay = stored;
  else {
    key.SetValue('Delay79', '500');
    delay = '500';
  }
  key.Close();
  const delayMs = convertToInt(delay);
  InitAtaContext(ctx, port, 0, 1, 10000);
  this.logTextBox.AppendText('Playing 79Unlock Audio CD' + '\r\n');
  let retry = 0;
  for (;;) {
    cdb.fill(0);
    cdb[0] = 0xa5; // PLAY AUDIO(12): 0x12B (299) blocks from LBA 0
    cdb[8] = 1;
    cdb[9] = 43;
    if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
      if (retry < 5) {
        retry++;
        continue;
      }
      this.logTextBox.AppendText('Failed to Play 79Unlock Audio CD' + '\r\n');
      return;
    }
    break;
  }
  await sleep(delayMs);
  this.logTextBox.AppendText('Pausing 79Unlock Audio CD, after ' + String(delayMs) + 'mS' + '\r\n');
  cdb.fill(0);
  cdb[0] = 0x4b; // PAUSE/RESUME: pause
  if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
    this.logTextBox.AppendText('Failed to Pause 79Unlock Audio CD' + '\r\n');
    return;
  }
  this.logTextBox.AppendText('Ejecting 79Unlock Audio CD' + '\r\n');
  cdb.fill(0);
  cdb[0] = 0x1b; // START STOP UNIT: eject
  cdb[4] = 2;
  if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
    this.logTextBox.AppendText('Failed to Eject 79Unlock Audio CD' + '\r\n');
    return;
  }
  await sleep(2000);
  cdb.fill(0);
  data.fill(0);
  cdb[0] = 0x55; // MODE SELECT(10): execute mode on
  cdb[1] = 0x10;
  cdb[8] = 8;
  data[1] = 6;
  if (await AtapiDataOut(cdb, 12, dev, 0x200, data, done, 8, 1, ctx)) {
    this.logTextBox.AppendText('Failed to set bit 3 @ 0x5B6 failed' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return;
  }
  cdb.fill(0);
  cdb[0] = 0xe7; // E7 'HIT' 3B 07: execute the code in RAM
  cdb[1] = ch('H');
  cdb[2] = ch('I');
  cdb[3] = ch('T');
  cdb[4] = 0x3b;
  cdb[5] = 7;
  cdb[11] = 1;
  if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
    this.logTextBox.AppendText('Ram Execute command failed' + '\r\n');
    return;
  }
  this.logTextBox.AppendText('Done!' + '\r\n');
  this.Cursor = Cursors.Arrow;
};
