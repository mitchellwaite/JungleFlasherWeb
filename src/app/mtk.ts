// The MTK Flash 32 tab for the Lite-On phat: the vendor intro and outro, the flash chip, read and save, erase,
// write, the SPI lock, Lite-On Erase and the auto-flash steps (phase 4a, 4b, 4d, 4e). Its status 0x73 branches
// are the BenQ's (phase 5), whose flash methods are in benq.ts, and its 0x70 branches the Samsung's (phase 6), in
// samsung.ts. Methods are added to Form1 (form1.ts) by module augmentation, as in ports.ts.
//
// What a browser changes:
// - The CBT hook lines around each MessageBox::Show (SetWindowsHookEx / UnhookWindowsHookEx) are dropped: the
//   box centres itself.
// - CheckDriveLetterConflict and RefreshCdDvdDriveList (mtkIntroButton_Click) are dropped with the drive letters
//   they handle (docs/PLAN.md, phase 4). The IdentifySelectedDrive call at the head of CheckDriveLetterConflict
//   is the one effect that can exist here, and stays (twice, as the original calls it).
// - The threads the original starts (DelayedPowerCycleViaComDevice, DelayedPowerOnViaComDevice,
//   RestoreCk3cpLcdTitleLater) are un-awaited calls. GetTime is timeGetTime, clock() is performance.now().
// - Drive makes of later phases (Slim, Slim2) keep their branches; where a branch would call a method of a later
//   phase a comment names it.
//
// ScanVendorIntroCodes (Form1.h) has no callers and is not ported.

import { AtaContext, InitAtaContext, ReadReg16, WriteReg8 } from '../ata/ata';
import {
  Cursors,
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../forms/core';
import { Application } from '../forms/core';
import { GetAsyncKeyState, VK_CONTROL, VK_ESCAPE } from '../forms/keyboard';
import { MessageBox } from '../forms/messagebox';
import { fwSig7485_fb } from '../generated/data/form1_data';
import { sleep, timeGetTime } from '../time';
import { fileExists, openFileDialog, saveFileDialog, writeFileHandle, writeFileInFolder } from './files';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    /** The original's vendorIntroFlag: set by the intro's packets, cleared after each intro here. */
    vendorIntroFlag: boolean;
    IdentifyFlashChip(flashId: number): Promise<number>;
    SendVendorIntroForModel(): Promise<number>;
    SendVendorOutroForModel(): Promise<number>;
    ReadSpiFlashChipForModel(): Promise<number>;
    SendSpiWriteEnableForModel(): Promise<number>;
    SaveLiteonDump(): Promise<void>;
    mtkIntroButton_Click(): Promise<void>;
    SendVendorIntroAndDeviceId(): Promise<void>;
    SendBasicVendorIntro(): Promise<void>;
    QueryFlashDeviceId(): Promise<void>;
    ProbeSpiFlashIdAndModel(): Promise<number>;
    liteOnEraseButton_Click(): Promise<void>;
    SendLiteOnErase(): Promise<void>;
    AutoFlashAfterLiteOnErase(): Promise<void>;
    mtkOutroButton_Click(): Promise<void>;
    SendVendorOutro(): Promise<void>;
    mtkReadFlashButton_Click(): Promise<void>;
    ReadDriveFlash(): Promise<void>;
    ReadFlashByStatus(): Promise<void>;
    mtkEraseFlashButton_Click(): Promise<void>;
    EraseDriveFlash(): Promise<void>;
    EraseFlashByStatus(): Promise<void>;
    spiLockButton_Click(): Promise<void>;
    ToggleSpiLock(): Promise<void>;
    mtkWriteFlashButton_Click(): Promise<void>;
    WriteDriveFlash(): Promise<void>;
    WriteFlashByStatus(): Promise<void>;
    ForceWriteFirmwareFromFile(): Promise<void>;
    LoadFirmwareFileForWrite(): Promise<number>;
    AutoFlashLiteOnPhat(): Promise<void>;
    slimCommandsRadioButton_CheckedChanged(): void;
  }
}

Form1.prototype.vendorIntroFlag = false;

/** sprintf("%01X"): the number in upper-case hex, no padding. */
function hexX(n: number): string {
  return (n >>> 0).toString(16).toUpperCase();
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected (the original reads outside the list) an empty channel. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

/** The first `length` bytes differ: memcmp(a, b, length) != 0. */
function memcmpDiffers(a: Uint8Array, b: Uint8Array, length: number): boolean {
  for (let i = 0; i < length; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return true;
  return false;
}

/** The compare loop of the verify: slotData[2].image against slotData[1].image over 0x40000 bytes. */
function readBackDiffers(form: Form1): boolean {
  const read = form.slotData[2]?.image ?? new Uint8Array(0);
  const target = form.slotData[1]?.image ?? new Uint8Array(0);
  for (let i = 0; i < 0x40000; i++) if (read[i] !== target[i]) return true;
  return false;
}

// -----------------------------------------------------------------------------------------------------
// The vendor intro and the flash chip

Form1.prototype.mtkIntroButton_Click = function (this: Form1): Promise<void> {
  // mtkIntroButton_Click
  return this.runOperation(async () => {
    await this.DisableMtkFlashButtons();
    this.isFormReady = false;
    // CheckDriveLetterConflict, twice: its drive-letter warning is dropped; its IdentifySelectedDrive stays.
    await this.IdentifySelectedDrive();
    await this.IdentifySelectedDrive();
    try {
      await this.SendVendorIntroAndDeviceId();
    } finally {
      // Not in the original (a C++ exception ends the program): a failed transfer must not leave the form
      // unready and the buttons disabled.
      this.isFormReady = true;
      this.EnableMtkFlashButtons();
    }
  });
};

/** The log lines and labels the three statuses share, then the flash ID: the original repeats them four times. */
async function foundSerialFlash(form: Form1, settle: number): Promise<number> {
  form.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x72' + '\r\n');
  form.flashTypeLabel.Text = 'Serial flash with status 0x72';
  form.logTextBox.AppendText(
    '\r\n' + 'Sending Device ID request to port ' + form.keyPortAddressLabel.Text + '\r\n',
  );
  await sleep(settle);
  return form.ProbeSpiFlashIdAndModel();
}

Form1.prototype.SendVendorIntroAndDeviceId = async function (this: Form1): Promise<void> {
  // SendVendorIntroAndDeviceId
  let id = 0;
  let st: number;
  let answer: DialogResult;
  let retried = false;
  const all = '';

  if (this.ioPortComboBox.Items.Count === 0) return;
  const index = this.ioPortComboBox.SelectedIndex;
  this.flashVendorIdLabel.Text = '';
  this.flashDeviceIdLabel.Text = '';
  this.flashNameLabel.Text = '';
  this.flashSizeLabel.Text = '';
  this.flashTypeLabel.Text = '';
  this.logTextBox.AppendText('Sending Vendor Intro to port ' + this.keyPortAddressLabel.Text + '\r\n');
  if (this.slimCommandsRadioButton.Checked === true) st = (await this.SendSlimVendorIntro()) & 0xff;
  else if (this.slim2CommandsRadioButton.Checked === true) st = (await this.SendSlim2VendorIntro()) & 0xff;
  else st = (await this.SendPhatVendorIntro()) & 0xff;
  this.vendorIntroFlag = false;
  if (st === 0x73) {
    this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x73' + '\r\n');
    this.flashTypeLabel.Text = 'Serial flash with status 0x73';
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    id = await this.ReadSpi73FlashId();
  } else if (st === 0x70) {
    this.logTextBox.AppendText('\r\n' + 'Parallel flash found with Status 0x70' + '\r\n');
    this.flashTypeLabel.Text = 'Parallel flash with Status 0x70';
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    id = await this.ReadParallelFlashId();
  } else if (st === 0x72) {
    id = await foundSerialFlash(this, 1000);
    if (this.slimCommandsRadioButton.Checked === true) await this.UpdateSlimSpiLockButton();
    if (this.slim2CommandsRadioButton.Checked === true) await this.UpdateSlim2SpiLockButton();
    if (this.phatCommandsRadioButton.Checked === true) await this.UpdatePhatSpiLockButton();
    if (id === 0) {
      await sleep(1000);
      id = await this.ProbeSpiFlashIdAndModel();
    }
    if (id === 0xffff) {
      await sleep(1000);
      id = await this.ProbeSpiFlashIdAndModel();
      if (id === 0xffff) {
        answer = await MessageBox.Show(
          'Please return MRA Hack device to the Normal position !' +
            '\r\n\r\n' +
            'Then, press OK to continue.',
          'Device ID Failed !',
          MessageBoxButtons.OKCancel,
          MessageBoxIcon.Exclamation,
        );
        if (answer === DialogResult.OK) id = await this.ProbeSpiFlashIdAndModel();
        else return;
      }
    }
  } else {
    this.logTextBox.AppendText('Status 0x' + (all + hexX(st)) + '\r\n');
    if ((await this.PowerOffViaComDevice()) === 1) {
      answer = DialogResult.Yes;
      void this.DelayedPowerOnViaComDevice();
    } else {
      answer = await MessageBox.Show(
        'If you wish to resend the command you should click Yes.' +
          '\n' +
          'Power off the drive and then back on (within 1 second).' +
          '\n\n' +
          'Press Escape to cancel.',
        'MTK Vendor Intro failed',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
      );
    }
    if (answer === DialogResult.Yes) {
      this.logTextBox.AppendText('Re-sending Vendor Intro: ' + '\r\n');
      const start = timeGetTime();
      while (st !== 0x70 && st !== 0x72 && st !== 0x73) {
        const now = timeGetTime();
        if (now - start >= 200000) {
          this.logTextBox.AppendText('\r\n' + 'Device Intro failed!' + '\r\n');
          return;
        }
        if (GetAsyncKeyState(VK_ESCAPE)) {
          this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
          return;
        }
        if (retried === true) {
          await sleep(500);
          st = (await this.SendPhatVendorIntro()) & 0xff;
        } else st = (await this.SendVendorIntroForModel()) & 0xff;
        this.flashTypeLabel.Text = 'Status 0x' + hexX(st);
        await Application.DoEvents();
        this.logTextBox.AppendText('.');
        if (st === 0x73) {
          this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x73' + '\r\n');
          this.flashTypeLabel.Text = 'Serial flash with status 0x73';
          this.logTextBox.AppendText(
            '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
          );
          id = await this.ReadSpi73FlashId();
          break;
        }
        if (st === 0x70) {
          this.logTextBox.AppendText('\r\n' + 'Parallel flash found with Status 0x70' + '\r\n');
          this.flashTypeLabel.Text = 'Parallel flash with Status 0x70';
          this.logTextBox.AppendText(
            '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
          );
          id = await this.ReadParallelFlashId();
          break;
        }
        if (st === 0x72) {
          id = await foundSerialFlash(this, 1500);
          if (this.slimCommandsRadioButton.Checked === true) await this.UpdateSlimSpiLockButton();
          if (this.phatCommandsRadioButton.Checked === true) await this.UpdatePhatSpiLockButton();
          if (this.slim2CommandsRadioButton.Checked === true) await this.UpdateSlim2SpiLockButton();
          if (id === 0) {
            await sleep(1000);
            id = await this.ProbeSpiFlashIdAndModel();
          }
          if (id === 0xffff) {
            await sleep(1000);
            id = await this.ProbeSpiFlashIdAndModel();
            if (id === 0xffff) {
              answer = await MessageBox.Show(
                'Please return MRA Hack Device to the Normal position !' +
                  '\r\n\r\n' +
                  'Then, press OK to continue.',
                'Device ID Failed !',
                MessageBoxButtons.OKCancel,
                MessageBoxIcon.Exclamation,
              );
              if (answer === DialogResult.OK) id = await this.ProbeSpiFlashIdAndModel();
              else return;
            }
          }
          break;
        }
        if (st === 0xd1 && !retried) {
          retried = true;
          // The original makes the thread and never starts it (docs/PLAN.md, bug 6): no power-on follows.
          await this.PowerOffViaComDevice();
        }
        if (this.channelList[index]?.port === 0 && this.channelList[index]?.secondary === 1) await sleep(50);
        else await sleep(250);
      }
    } else {
      // (the original sets id = 0 before returning: nothing reads it)
      return;
    }
  }
  if (await this.IdentifyFlashChip(id)) return;
  await sleep(1000);
  if (this.hasBackupFolder && st === 0x73) await this.AutoFlashBenq();
  if (this.hasBackupFolder && st === 0x70) await this.AutoFlashSamsung();
  if (this.hasBackupFolder && st === 0x72 && this.phatCommandsRadioButton.Checked === true) {
    await this.AutoFlashLiteOnPhat();
  }
};

Form1.prototype.SendBasicVendorIntro = async function (this: Form1): Promise<void> {
  // SendBasicVendorIntro
  let id = 0;
  let st: number;
  let answer: DialogResult;
  const all = '';

  this.flashVendorIdLabel.Text = '';
  this.flashDeviceIdLabel.Text = '';
  this.flashNameLabel.Text = '';
  this.flashSizeLabel.Text = '';
  this.flashTypeLabel.Text = '';
  this.logTextBox.AppendText('Sending Vendor Intro to port ' + this.keyPortAddressLabel.Text + '\r\n');
  st = (await this.SendVendorIntroForModel()) & 0xff;
  this.vendorIntroFlag = false;
  if (st === 0x73) {
    this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x73' + '\r\n');
    this.flashTypeLabel.Text = 'Serial flash with status 0x73';
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    id = await this.ReadSpi73FlashId();
  } else if (st === 0x70) {
    this.logTextBox.AppendText('\r\n' + 'Parallel flash found with Status 0x70' + '\r\n');
    this.flashTypeLabel.Text = 'Parallel flash with Status 0x70';
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    id = await this.ReadParallelFlashId();
  } else if (st === 0x72) {
    this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x72' + '\r\n');
    this.flashTypeLabel.Text = 'Serial flash with status 0x72';
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    id = await this.ProbeSpiFlashIdAndModel();
  } else {
    this.logTextBox.AppendText('Status 0x' + (all + hexX(st)) + '\r\n');
    answer = await MessageBox.Show(
      'If you wish to resend the command you should click Yes.' +
        '\n' +
        'Power off the drive and then back on (within 1 second).' +
        '\n\n' +
        'Press Escape to cancel.',
      'MTK Vendor Intro failed',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Question,
    );
    if (answer === DialogResult.Yes) {
      this.logTextBox.AppendText('Re-sending Vendor Intro: ' + '\r\n');
      const start = timeGetTime();
      while (st !== 0x70 && st !== 0x72 && st !== 0x73) {
        const now = timeGetTime();
        if (now - start >= 20000) {
          this.logTextBox.AppendText('\r\n' + 'Device Intro failed!' + '\r\n');
          return;
        }
        if (GetAsyncKeyState(VK_ESCAPE)) {
          this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
          return;
        }
        st = (await this.SendVendorIntroForModel()) & 0xff;
        this.flashTypeLabel.Text = 'Status 0x' + hexX(st);
        await Application.DoEvents();
        this.logTextBox.AppendText('.');
        if (st === 0x73) {
          this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x73' + '\r\n');
          this.flashTypeLabel.Text = 'Serial flash with status 0x73';
          this.logTextBox.AppendText(
            '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
          );
          id = await this.ReadSpi73FlashId();
          break;
        }
        if (st === 0x70) {
          this.logTextBox.AppendText('\r\n' + 'Parallel flash found with Status 0x70' + '\r\n');
          this.flashTypeLabel.Text = 'Parallel flash with Status 0x70';
          this.logTextBox.AppendText(
            '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
          );
          id = await this.ReadParallelFlashId();
          break;
        }
        if (st === 0x72) {
          this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x72' + '\r\n');
          this.flashTypeLabel.Text = 'Serial flash with status 0x72';
          this.logTextBox.AppendText(
            '\r\n' + 'Sending Device ID request to port ' + this.keyPortAddressLabel.Text + '\r\n',
          );
          id = await this.ProbeSpiFlashIdAndModel();
          break;
        }
        await sleep(250);
      }
    } else {
      // (the original sets id = 0 before returning: nothing reads it)
      return;
    }
  }
  await this.IdentifyFlashChip(id);
};

Form1.prototype.QueryFlashDeviceId = async function (this: Form1): Promise<void> {
  // QueryFlashDeviceId
  let id = 0;
  this.flashVendorIdLabel.Text = '';
  this.flashDeviceIdLabel.Text = '';
  this.flashNameLabel.Text = '';
  this.flashSizeLabel.Text = '';
  this.flashTypeLabel.Text = '';
  const st = (await this.SendVendorIntroForModel()) & 0xff;
  if (st === 0x73) {
    this.flashTypeLabel.Text = 'Serial flash with status 0x73';
    id = await this.ReadSpi73FlashId();
  } else if (st === 0x70) {
    this.flashTypeLabel.Text = 'Parallel flash with Status 0x70';
    id = await this.ReadParallelFlashId();
  } else if (st === 0x72) {
    this.flashTypeLabel.Text = 'Serial flash with status 0x72';
    id = await this.ProbeSpiFlashIdAndModel();
  } else if (st !== 0x70 && st !== 0x72 && st !== 0x73) return;
  await this.IdentifyFlashChip(id);
};

/** IdentifyFlashChip's table: manufacturer, device, the name and size shown, and the CK3 Pro's two lines. */
const FLASH_CHIPS: readonly (readonly [number, number, string, string, string, string])[] = [
  [0xbf, 0xb6, 'SST(SST39SF020)', '262144 bytes', 'DevID: 0xBF 0xB6', 'SST(SST39SF020)'],
  [0xbf, 0x43, 'SST(25LF020/25VF020)', '262144 bytes', 'DevID: 0xBF 0x43', 'SST(25LF020/25VF020)'],
  [0xef, 0x11, 'Winbond/NEX(W25P20/NX25P20)', '262144 bytes', 'DevID: 0xEF 0x11', 'Winbond(W25P20)'],
  [0x9d, 0x7d, 'PMC(PM25LV020)', '262144 bytes', 'DevID: 0x9D 0x7D', 'PMC(PM25LV020)'],
  [0xef, 0x31, 'Winbond/NEX(W25B20/NX25B20)', '262144 bytes', 'DevID: 0xEF 0x31', 'Winbond(W25B20)'],
  [0x37, 0x11, 'AMIC(A25L20P)', '262144 bytes', 'DevID: 0x37 0x11', 'AMIC(A25L20P)'],
  [0xc2, 0x11, 'MXIC(MX25L2005)', '262144 bytes', 'DevID: 0xC2 0x11', 'MXIC(MX25L2005)'],
  [0x10, 0x00, 'Spansion(S25FL002D)', '262144 bytes', 'DevID: 0x10 0x00', 'SPANSION(S25FL002D)'],
  [0x1c, 0x14, 'EON(EN25P16)', '2097152 bytes', 'DevID: 0x1C 0x14', 'EON(EN25P16)'],
  [0xef, 0x14, 'Winbond/NEX(W25P16/NX25P16)', '2097152 bytes', 'DevID: 0xEF 0x14', 'Winbond(W25P16)'],
  [0xc2, 0x14, 'MXIC(MX25L1605D)', '2097152 bytes', 'DevID: 0xC2 0x14', 'MXIC(MX25L1605D)'],
  [0x1c, 0x13, 'EON(EN25P80)', '1048576 bytes', 'DevID: 0x1C 0x13', 'EON(EN25P80)'],
  [0xef, 0x13, 'Winbond/NEX(W25P80/NX25P80)', '1048576 bytes', 'DevID: 0xEF 0x13', 'Winbond(W25P80)'],
  [0xc2, 0x13, 'MXIC(MX25L8005)', '1048576 bytes', 'DevID: 0xC2 0x13', 'MXIC(MX25L8005)'],
];

Form1.prototype.IdentifyFlashChip = async function (this: Form1, flashId: number): Promise<number> {
  // IdentifyFlashChip
  let name: string;
  let size: string;
  let error: number;
  const mfr = (flashId & 0xff00) >>> 8;
  let hex = hexX(mfr);
  this.flashVendorIdLabel.Text = '0x' + hex;
  this.logTextBox.AppendText('Manufacturer ID: 0x' + hex + '\r\n');
  const dev = flashId & 0xff;
  hex = hexX(dev);
  this.flashDeviceIdLabel.Text = '0x' + hex;
  this.logTextBox.AppendText('Device ID: 0x' + hex + '\r\n');
  const chip = FLASH_CHIPS.find((c) => c[0] === mfr && c[1] === dev);
  if (chip) {
    name = chip[2];
    size = chip[3];
    error = 0;
    this.ck3cpLine1 = chip[4];
    this.ck3cpLine2 = chip[5];
  } else {
    name = 'Unknown type';
    size = 'n/a';
    error = 1;
  }
  this.flashNameLabel.Text = name;
  this.flashSizeLabel.Text = size;
  this.logTextBox.AppendText('Flash Name:  ' + name + '\r\n');
  this.logTextBox.AppendText('Flash Size:  ' + size + '\r\n');
  this.keyDriveVendorLabel.Text = 'Drive in Vendor Mode!';
  this.keyDriveModelLabel.Text = '';
  this.keyDriveRevLabel.Text = '';
  this.keyDriveReservedLabel.Text = '';
  this.mtkDriveVendorLabel.Text = 'Drive in Vendor Mode!';
  this.mtkDriveModelLabel.Text = '';
  this.mtkDriveRevLabel.Text = '';
  this.mtkDriveReservedLabel.Text = '';
  this.hitachiDriveVendorLabel.Text = 'Drive in Vendor Mode!';
  this.hitachiDriveModelLabel.Text = '';
  this.hitachiDriveRevLabel.Text = '';
  this.hitachiDriveReservedLabel.Text = '';
  return error;
};

Form1.prototype.ProbeSpiFlashIdAndModel = async function (this: Form1): Promise<number> {
  // ProbeSpiFlashIdAndModel
  let id: number;
  if (this.slimCommandsRadioButton.Checked === true) {
    id = await this.ReadSlimSpiFlashId();
    if (id === 0) {
      id = await this.ReadPhatSpiFlashId();
      if (id === 0) {
        id = await this.ReadSlim2SpiFlashId();
        if (id !== 0 && this.slim2CommandsRadioButton.Visible === true) {
          this.slim2CommandsRadioButton.Checked = true;
        }
      } else this.phatCommandsRadioButton.Checked = true;
    }
  } else if (this.slim2CommandsRadioButton.Checked === true) {
    id = await this.ReadSlim2SpiFlashId();
    if (id === 0) {
      id = await this.ReadPhatSpiFlashId();
      if (id === 0) {
        id = await this.ReadSlimSpiFlashId();
        if (id !== 0) this.slimCommandsRadioButton.Checked = true;
      } else this.phatCommandsRadioButton.Checked = true;
    }
  } else {
    id = await this.ReadPhatSpiFlashId();
    if (id === 0) {
      id = await this.ReadSlim2SpiFlashId();
      if (id === 0) {
        id = await this.ReadSlimSpiFlashId();
        if (id !== 0) this.slimCommandsRadioButton.Checked = true;
      } else if (this.slim2CommandsRadioButton.Visible === true) this.slim2CommandsRadioButton.Checked = true;
    }
    if (id === 0xbf43) await this.UnprotectPhatSstFlash();
  }
  return id;
};

// -----------------------------------------------------------------------------------------------------
// Lite-On Erase

Form1.prototype.liteOnEraseButton_Click = function (this: Form1): Promise<void> {
  // liteOnEraseButton_Click
  return this.runOperation(async () => {
    await this.DisableMtkFlashButtons();
    this.phatCommandsRadioButton.Checked = true;
    try {
      await this.SendLiteOnErase();
    } finally {
      this.EnableMtkFlashButtons();
    }
  });
};

Form1.prototype.SendLiteOnErase = async function (this: Form1): Promise<void> {
  // SendLiteOnErase
  let answer: DialogResult;
  let st: number;
  // Not initialised in the original: the loop below leaves it unset only if the first status is already 0x72.
  let id = 0;
  const ctx = new AtaContext();

  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const target = this.slotPointers[1]!;
  if (target.type === 0) {
    answer = await MessageBox.Show(
      'No Firmware is loaded to Target buffer,' + '\n' + 'Are you sure you wish to proceed ?',
      'Lite-On Erase',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) {
      this.logTextBox.AppendText('Lite-On-Erase NOT sent ' + '\r\n');
      return;
    }
  }
  if (target.type !== 4 && target.type !== 0) {
    answer = await MessageBox.Show(
      'Firmware in Target buffer is not Lite-On,' + '\n' + 'Are you sure you wish to proceed ?',
      'Lite-On Erase',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) {
      this.logTextBox.AppendText('Lite-On-Erase NOT sent ' + '\r\n');
      return;
    }
  }
  if ((await this.ReadDriveSerialFromInquiry()) === 1 && (await this.VerifyDriveKey(target.key)) !== 1) {
    answer = await MessageBox.Show(
      "Target DVDKey Can't be verified to drive !" + '\n' + 'Are you sure you wish to proceed ?',
      'Lite-On Erase',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) {
      this.logTextBox.AppendText('Lite-On-Erase NOT sent ' + '\r\n');
      return;
    }
  }
  if ((await this.ReadDriveSerialFromInquiry()) === 1 && target.type === 4) {
    const p = this.slotData[1]!.image.subarray(0x1ff00);
    if (memcmpDiffers(p, this.slotPointers[2]!.serial, 20)) {
      answer = await MessageBox.Show(
        'The Target f/w in does not appear to match the attached drive !' +
          '\n' +
          'This is based on a comparison of the drive barcode.' +
          '\n' +
          'Please make sure you have done DVDKey32.' +
          '\n\n' +
          'Are you sure you wish to proceed ?',
        'Lite-On Erase',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Hand,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) {
        this.logTextBox.AppendText('Lite-On-Erase NOT sent ' + '\r\n');
        return;
      }
    }
  }
  if (!this.hasBackupFolder) {
    answer = await MessageBox.Show(
      'Are you 100% sure you have the Correct Drive Key' +
        '\n\n' +
        'This Command will Completely Erase your Drive f/w!' +
        '\n\n' +
        '                Do you Wish to Proceed ?',
      'Lite-On-Erase',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) {
      this.logTextBox.AppendText('Lite-On-Erase NOT sent ' + '\r\n');
      return;
    }
  }
  if (this.IsComDevicePowerControlEnabled() === 0) {
    answer = await MessageBox.Show(
      'When Erase is complete, Vendor Intro will be sent.' +
        '\n\n' +
        'Power drive Off then On in quick succession, Once!' +
        '\n\n' +
        'Drive should return Status 0x72 and a good Device ID.' +
        '\n\n' +
        '                Do you Wish to Proceed ?',
      'Lite-On-Erase',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) {
      this.logTextBox.AppendText('Lite-On-Erase NOT sent ' + '\r\n');
      return;
    }
  }
  InitAtaContext(ctx, port, 0, 1, 10000);
  this.logTextBox.AppendText(
    '\r\n' + 'Sending Lite-On-Erase request to port ' + this.keyPortAddressLabel.Text + '\r\n',
  );
  await WriteReg8(ctx.regs.device, drv);
  await sleep(250);
  this.logTextBox.AppendText('.');
  await sleep(250);
  this.logTextBox.AppendText('.');
  await WriteReg8(ctx.regs.device, drv);
  await WriteReg8(ctx.regs.lbaLow, 0x2e);
  await WriteReg8(ctx.regs.command, 0x80);
  if (this.IsComDevicePowerControlEnabled() === 1) {
    void this.DelayedPowerCycleViaComDevice();
  } else {
    for (let k = 0; k < 12; k++) {
      await sleep(250);
      this.logTextBox.AppendText('.');
    }
  }
  st = (await ReadReg16(ctx.regs.command)) & 0xff;
  this.logTextBox.AppendText('\r\n' + 'Drive returned Status 0x' + hexX(st) + '\r\n');
  const start = timeGetTime();
  while (st !== 0x72) {
    const now = timeGetTime();
    if (now - start >= 10000) {
      this.logTextBox.AppendText('\r\n' + 'Device Intro failed!' + '\r\n');
      return;
    }
    if (GetAsyncKeyState(VK_ESCAPE)) {
      this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
      return;
    }
    await WriteReg8(ctx.regs.device, drv);
    await sleep(500);
    await WriteReg8(ctx.regs.lbaLow, 0x2e);
    await WriteReg8(ctx.regs.command, 0x80);
    st = (await ReadReg16(ctx.regs.command)) & 0xff;
    this.flashTypeLabel.Text = 'Status 0x' + hexX(st);
    await Application.DoEvents();
    this.logTextBox.AppendText('.');
    await Application.DoEvents();
    if (st === 0xf2) {
      this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x72' + '\r\n');
      this.flashTypeLabel.Text = 'Serial flash with status 0x72';
      await sleep(250);
      await this.SendPhatVendorOutro();
      await sleep(250);
      await this.SendPhatVendorIntro();
      id = await this.ReadPhatSpiFlashId();
      break;
    }
    if (st === 0x72) {
      this.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x72' + '\r\n');
      this.flashTypeLabel.Text = 'Serial flash with status 0x72';
      await sleep(250);
      await this.SendPhatVendorOutro();
      await sleep(250);
      await this.SendPhatVendorIntro();
      id = await this.ReadPhatSpiFlashId();
      break;
    }
  }
  if (await this.IdentifyFlashChip(id)) return;
  await Application.DoEvents();
  if (this.hasBackupFolder) await this.AutoFlashAfterLiteOnErase();
};

Form1.prototype.AutoFlashAfterLiteOnErase = async function (this: Form1): Promise<void> {
  // AutoFlashAfterLiteOnErase
  const target = this.slotPointers[1]!;
  if (target.type === 0) {
    await MessageBox.Show(
      'No Firmware is loaded to Target buffer',
      'F/W Write',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return;
  }
  if (target.type !== 4) {
    await MessageBox.Show(
      'Firmware in Target buffer is not Lite-On, write aborted',
      'F/W Write',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return;
  }
  this.Cursor = Cursors.WaitCursor;
  if ((await this.ErasePhatSpiFlashChip()) === 0) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
  if ((await this.WritePhatSpiFlashChip()) === 1) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.Cursor = Cursors.Arrow;
  await sleep(500);
  this.Cursor = Cursors.WaitCursor;
  this.logTextBox.AppendText('\r\n' + 'Flash Verification Test !');
  await this.ReadSpiFlashChipForModel();
  this.Cursor = Cursors.Arrow;
  if (readBackDiffers(this)) {
    this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
    return;
  }
  this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
  void this.RestoreCk3cpLcdTitleLater();
};

// -----------------------------------------------------------------------------------------------------
// The outro

Form1.prototype.mtkOutroButton_Click = function (this: Form1): Promise<void> {
  // mtkOutroButton_Click
  return this.runOperation(async () => {
    await this.DisableMtkFlashButtons();
    try {
      await this.SendVendorOutro();
    } finally {
      this.EnableMtkFlashButtons();
    }
  });
};

Form1.prototype.SendVendorOutro = async function (this: Form1): Promise<void> {
  // SendVendorOutro
  this.logTextBox.AppendText('Sending Vendor Outro to port ' + this.keyPortAddressLabel.Text + '\r\n');
  await this.SendVendorOutroForModel();
  this.mainToolTip.SetToolTip(this.spiLockButton, 'Lock/UnLock Slim Lite-On Spi ');
  this.spiLockButton.Enabled = false;
  this.spiLockButton.Text = '';
  this.flashVendorIdLabel.Text = '';
  this.flashDeviceIdLabel.Text = '';
  this.flashNameLabel.Text = '';
  this.flashSizeLabel.Text = '';
  this.flashTypeLabel.Text = '';
  await sleep(1500);
  await this.IdentifySelectedDrive();
};

// -----------------------------------------------------------------------------------------------------
// Read and save

Form1.prototype.mtkReadFlashButton_Click = function (this: Form1): Promise<void> {
  // mtkReadFlashButton_Click
  return this.runOperation(async () => {
    await this.DisableMtkFlashButtons();
    try {
      await this.ReadDriveFlash();
    } finally {
      this.EnableMtkFlashButtons();
    }
  });
};

Form1.prototype.ReadDriveFlash = async function (this: Form1): Promise<void> {
  // ReadDriveFlash
  if (this.slimCommandsRadioButton.Checked === true) await this.ReadFlashSlimOnline();
  else await this.ReadFlashByStatus();
};

Form1.prototype.ReadFlashByStatus = async function (this: Form1): Promise<void> {
  // ReadFlashByStatus
  if (this.flashNameLabel.Text === 'Unknown type') {
    this.logTextBox.AppendText('Unknown flash type Read aborted !' + '\r\n');
    return;
  }
  const st = (await this.GetPortStatus()) >>> 0;
  const status = '0x' + hexX(st);
  const start = Math.trunc(performance.now());
  if (st === 0x70) {
    this.logTextBox.AppendText('Parallel flash found with Status 0x70' + '\r\n');
    this.Cursor = Cursors.WaitCursor;
    await this.ReadParallelFlashChip(); // its result is ignored (docs/PLAN.md, bug 1: kept)
    const end = Math.trunc(performance.now());
    const elapsed = end - start;
    this.logTextBox.AppendText('\r\n' + 'Dumped in ' + String(elapsed) + 'mS' + '\r\n');
    this.Cursor = Cursors.Arrow;
    await this.SaveSamsungDump();
    this.logTextBox.AppendText('\r\n' + 'Loading MTK_Flash source file ' + '\r\n');
  } else if (st === 0x73) {
    this.logTextBox.AppendText('Serial flash found with Status 0x73' + '\r\n');
    this.Cursor = Cursors.WaitCursor;
    await this.ReadSpi73FlashChip(); // its result is ignored (docs/PLAN.md, bug 1: kept)
    const end = Math.trunc(performance.now());
    const elapsed = end - start;
    this.logTextBox.AppendText('\r\n' + 'Dumped in ' + String(elapsed) + 'mS' + '\r\n');
    this.Cursor = Cursors.Arrow;
    await this.SaveBenqDump();
    this.logTextBox.AppendText('\r\n' + 'Loading MTK_Flash source file ' + '\r\n');
  } else if (st === 0x72) {
    this.logTextBox.AppendText('Serial flash found with Status 0x72' + '\r\n');
    this.Cursor = Cursors.WaitCursor;
    await this.ReadSpiFlashChipForModel(); // its result is ignored (docs/PLAN.md, bug 1: kept)
    const end = Math.trunc(performance.now());
    const elapsed = end - start;
    this.logTextBox.AppendText('\r\n' + 'Dumped in ' + String(elapsed) + 'mS' + '\r\n');
    this.Cursor = Cursors.Arrow;
    await this.SaveLiteonDump();
    this.logTextBox.AppendText('\r\n' + 'Loading MTK_Flash source file ' + '\r\n');
  } else this.logTextBox.AppendText('Invalid Status ' + status + '\r\n');
};

Form1.prototype.SaveLiteonDump = async function (this: Form1): Promise<void> {
  // SaveLiteonDump
  const image = this.slotData[2]!.image;
  if (this.hasBackupFolder) {
    let name = 'Lite-OFW.bin';
    let path = this.workingFolderPath + '\\' + name;
    for (let n = 1; n < 10; n++) {
      if (!(await fileExists(this.workingFolder, name))) {
        if (await writeFileInFolder(this.workingFolder, name, image.subarray(0, 0x40000))) {
          this.logTextBox.AppendText('\r\n' + 'Lite-On Dump file saved to ' + path + '\r\n');
          await this.LoadFirmwareBuffer(path, 0, image);
          return;
        }
      } else {
        name = 'Lite-OFW_' + String(n) + '.bin';
        path = this.workingFolderPath + '\\' + name;
      }
    }
  }
  const handle = await saveFileDialog({
    filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
    fileName: 'Lite-OFW.bin',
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
    this.logTextBox.AppendText('\r\n' + 'Lite-On Dump file saved to ' + fileName + '\r\n');
    await this.LoadFirmwareBuffer(fileName, 0, image);
  } else await this.LoadFirmwareBuffer('', 0, image);
};

// -----------------------------------------------------------------------------------------------------
// Erase

Form1.prototype.mtkEraseFlashButton_Click = function (this: Form1): Promise<void> {
  // mtkEraseFlashButton_Click
  return this.runOperation(async () => {
    await this.DisableMtkFlashButtons();
    try {
      await this.EraseDriveFlash();
    } finally {
      this.EnableMtkFlashButtons();
    }
  });
};

Form1.prototype.EraseDriveFlash = async function (this: Form1): Promise<void> {
  // EraseDriveFlash
  if (this.slimCommandsRadioButton.Checked === true) await this.EraseFlashSlim();
  // The original's `else` belongs to this second `if`: with Slim selected, EraseFlashByStatus runs as well
  // (docs/PLAN.md, bug 8: kept).
  if (this.slim2CommandsRadioButton.Checked === true) await this.EraseFlashSlim2();
  else await this.EraseFlashByStatus();
};

Form1.prototype.EraseFlashByStatus = async function (this: Form1): Promise<void> {
  // EraseFlashByStatus
  if (this.flashNameLabel.Text === 'Unknown type') {
    this.logTextBox.AppendText('Unknown flash type Erase aborted !' + '\r\n');
    return;
  }
  const answer = await MessageBox.Show(
    'You are about to Erase your flash,' + '\n' + 'Are you sure you wish to proceed ?',
    'Erase Flash',
    MessageBoxButtons.YesNo,
    MessageBoxIcon.Hand,
    MessageBoxDefaultButton.Button2,
  );
  if (answer === DialogResult.No) return;
  const st = (await this.GetPortStatus()) >>> 0;
  const hex = '0x' + hexX(st);
  if (st === 0x70) {
    this.logTextBox.AppendText('Parallel flash found with Status 0x70' + '\r\n');
    this.Cursor = Cursors.WaitCursor;
    await this.EraseParallelFlashChip();
    await sleep(200);
    this.logTextBox.AppendText('Blank Test !' + '\r\n');
    const blank = await this.CheckParallelFlashBlank();
    this.Cursor = Cursors.Arrow;
    if (blank !== 1) {
      this.logTextBox.AppendText('Blank test Failed !' + '\r\n');
      return;
    }
    this.logTextBox.AppendText('Blank verified OK !' + '\r\n');
  } else if (st === 0x73) {
    this.logTextBox.AppendText('SPi flash found with Status 0x73' + '\r\n');
    // No wait cursor first, unlike the other two branches; the erase's and the read's results are ignored
    // (docs/PLAN.md, bug 1: kept).
    await this.EraseSpi73FlashChip();
    this.logTextBox.AppendText('Blank Test !' + '\r\n');
    await this.ReadSpi73FlashChip();
    this.Cursor = Cursors.Arrow;
    const read = this.slotData[2]!.image;
    for (let i = 0; i < 0x40000; i++) {
      if (read[i] !== 0xff) {
        this.logTextBox.AppendText('Blank test Failed !' + '\r\n');
        return;
      }
    }
    this.logTextBox.AppendText('Blank verified OK !' + '\r\n');
  } else if (st === 0x72) {
    this.logTextBox.AppendText('SPi flash found with Status 0x72' + '\r\n');
    this.Cursor = Cursors.WaitCursor;
    await this.ErasePhatSpiFlashChip(); // its result is ignored in the original
    this.logTextBox.AppendText('Blank Test !' + '\r\n');
    await this.ReadSpiFlashChipForModel();
    this.Cursor = Cursors.Arrow;
    const read = this.slotData[2]!.image;
    for (let i = 0; i < 0x40000; i++) {
      if (read[i] !== 0xff) {
        this.logTextBox.AppendText('Blank test Failed !' + '\r\n');
        return;
      }
    }
    this.logTextBox.AppendText('Blank verified OK !' + '\r\n');
  } else {
    this.logTextBox.AppendText('Invalid Status ' + hex + '\r\n');
    await MessageBox.Show(
      'Drive returned Invalid Status!',
      'Flash Erase',
      MessageBoxButtons.OK,
      MessageBoxIcon.Asterisk,
    );
  }
};

// -----------------------------------------------------------------------------------------------------
// The SPI lock

Form1.prototype.spiLockButton_Click = function (this: Form1): Promise<void> {
  // spiLockButton_Click
  return this.runOperation(async () => {
    if (this.slimCommandsRadioButton.Checked === true) await this.ToggleSpiLockSlim();
    else await this.ToggleSpiLock();
  });
};

Form1.prototype.ToggleSpiLock = async function (this: Form1): Promise<void> {
  // ToggleSpiLock
  let count = 0;
  this.Cursor = Cursors.WaitCursor;
  if (this.spiLockButton.Text === '0x00') {
    // JungleFlasherWeb change (the user, 2026-12-13): the box's first lines name the drive PCBs the lock is for
    // and when it is needed (the original's: "This Lock is intended for:", the Xecuter DG-16D4S unlocked PCB and
    // Pro install kit), and Cancel is its default button (the original's is OK).
    const answer = await MessageBox.Show(
      'This Lock is only for aftermarket drive PCBs:' +
        '\r\n' +
        ' - Unlockable DG-16D4S' +
        '\r\n' +
        ' - LTU' +
        '\r\n' +
        ' - LTU2' +
        '\r\n\r\n' +
        'Unlocked drives are fully functional on both retail and modified systems.' +
        '\r\n' +
        'The lock is only required to minimize chances of a ban on retail.' +
        '\r\n\r\n' +
        'You should not attempt to lock a Phat Lite-on.' +
        '\r\n' +
        'If you do, LO-Erase will fail !' +
        '\r\n' +
        'You will have no recourse other than to MRA ' +
        '\r\n' +
        'the drive to Intro it.',
      'SPi Lock',
      MessageBoxButtons.OKCancel,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.Cancel) {
      this.Cursor = Cursors.Arrow;
      return;
    }
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Spi Lock request to Port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    if ((await this.LockPhatSpiStatus()) === 1) {
      this.spiLockButton.Text = '0x8C';
      this.mainToolTip.SetToolTip(this.spiLockButton, 'Click to clear Spi status register');
    } else this.logTextBox.AppendText('Lock Failed !' + '\r\n' + 'Spi Status: 0x00' + '\r\n');
  } else if (this.spiLockButton.Text === '0x8C') {
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Spi UnLock request to Port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    if ((await this.UnlockPhatSpiStatus()) === 1) {
      this.spiLockButton.Text = '0x00';
      this.mainToolTip.SetToolTip(this.spiLockButton, 'Click to lock Spi status register');
    } else {
      const answer = await MessageBox.Show(
        'Spi Status Register is H/W protected' +
          '\n' +
          'If you wish to resend clear Spi Status Register' +
          '\n\n' +
          'Press Escape to cancel.',
        'SPI Status 0x8C',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
      );
      if (answer === DialogResult.Yes) {
        this.Cursor = Cursors.AppStarting;
        while ((await this.UnlockPhatSpiStatus()) === 0) {
          await sleep(5);
          count++;
          if (GetAsyncKeyState(VK_ESCAPE)) {
            this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
            this.Cursor = Cursors.Arrow;
            return;
          }
          const rem = count % 8;
          if (rem === 0) this.logTextBox.AppendText('.');
          await Application.DoEvents();
        }
        this.Cursor = Cursors.Arrow;
      }
    }
  }
  this.Cursor = Cursors.Arrow;
};

Form1.prototype.slimCommandsRadioButton_CheckedChanged = function (this: Form1): void {
  // slimCommandsRadioButton_CheckedChanged
  if (this.spiLockButton.Text !== '') this.spiLockButton.Enabled = true;
};

// -----------------------------------------------------------------------------------------------------
// Write

Form1.prototype.mtkWriteFlashButton_Click = function (this: Form1): Promise<void> {
  // mtkWriteFlashButton_Click
  return this.runOperation(async () => {
    await this.DisableMtkFlashButtons();
    try {
      const state = GetAsyncKeyState(VK_CONTROL) & 0x8000;
      if (state) await this.ForceWriteFirmwareFromFile();
      else await this.WriteDriveFlash();
    } finally {
      this.EnableMtkFlashButtons();
    }
  });
};

Form1.prototype.WriteDriveFlash = async function (this: Form1): Promise<void> {
  // WriteDriveFlash
  if (this.slimCommandsRadioButton.Checked === true) await this.WriteSlimFirmware();
  else if (this.slim2CommandsRadioButton.Checked === true) await this.WriteSlim2Firmware();
  else await this.WriteFlashByStatus();
};

Form1.prototype.WriteFlashByStatus = async function (this: Form1): Promise<void> {
  // WriteFlashByStatus
  if (this.flashNameLabel.Text === 'Unknown type') {
    this.logTextBox.AppendText('Unknown flash type Write aborted !' + '\r\n');
    return;
  }
  const st = (await this.GetPortStatus()) >>> 0;
  const status = '0x' + hexX(st);
  const target = this.slotPointers[1]!;
  if (!target.type) {
    await MessageBox.Show(
      'No Firmware is loaded to Target buffer',
      'F/W Write',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return;
  }
  if (this.isTargetSpoofed === false && this.is0800FirmwareLoaded === false) {
    const answer = await MessageBox.Show(
      'Target has not been spoofed,' + '\n' + 'Are you sure you wish to proceed ?',
      'F/W Write',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) return;
  }
  await Application.DoEvents();
  if (st === 0x70) {
    this.logTextBox.AppendText('Parallel flash found with Status 0x70' + '\r\n');
    if (target.type !== 1) {
      await MessageBox.Show(
        'Firmware in Target buffer is not Samsung, write aborted',
        'F/W Write',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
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
    if (readBackDiffers(this)) {
      this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
      return;
    }
    this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
    this.ck3cpLine1 = 'Write verified !';
    this.ck3cpLine2 = 'OK';
  } else if (st === 0x73) {
    this.logTextBox.AppendText('SPi flash found with Status 0x73' + '\r\n');
    if (target.type !== 3) {
      await MessageBox.Show(
        'Firmware in Target buffer is not Benq, write aborted',
        'F/W Write',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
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
    if (readBackDiffers(this)) {
      this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
      return;
    }
    this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
    this.ck3cpLine1 = 'Write verified !';
    this.ck3cpLine2 = 'OK';
  } else if (st === 0x72) {
    this.logTextBox.AppendText('SPi flash found with Status 0x72' + '\r\n');
    const spi = await this.ReadPhatSpiStatus();
    if (spi === 0x8c) {
      this.logTextBox.AppendText('Spi is locked, Aborting!' + '\r\n');
      return;
    }
    if (spi === 0x8e) {
      this.logTextBox.AppendText('Spi is locked, Aborting!' + '\r\n');
      return;
    }
    if (
      target.type !== 7 &&
      target.type !== 5 &&
      target.type !== 4 &&
      target.inquiryOffset !== 0x113e4 &&
      target.inquiryOffset !== 0x11ef8 &&
      target.inquiryOffset !== 0x14166
    ) {
      await MessageBox.Show(
        'Firmware in Target buffer is not Lite-On, write aborted',
        'F/W Write',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    this.Cursor = Cursors.WaitCursor;
    if ((await this.ErasePhatSpiFlashChip()) === 0) {
      this.Cursor = Cursors.Arrow;
      return;
    }
    this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
    if ((await this.WritePhatSpiFlashChip()) === 1) {
      this.Cursor = Cursors.Arrow;
      return;
    }
    this.Cursor = Cursors.Arrow;
    if (this.phatCommandsRadioButton.Checked === true) {
      await sleep(500);
      this.Cursor = Cursors.WaitCursor;
      this.logTextBox.AppendText('\r\n' + 'Flash Verification Test !');
      await this.ReadSpiFlashChipForModel();
      this.Cursor = Cursors.Arrow;
      if (readBackDiffers(this)) {
        this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
        return;
      }
      this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
      this.ck3cpLine1 = 'Write verified !';
      this.ck3cpLine2 = 'OK';
    }
  } else {
    this.logTextBox.AppendText('Invalid Status ' + status + '\r\n');
    await MessageBox.Show(
      'Drive returned Invalid Status!',
      'F/W Write',
      MessageBoxButtons.OK,
      MessageBoxIcon.Information,
    );
  }
};

Form1.prototype.ForceWriteFirmwareFromFile = async function (this: Form1): Promise<void> {
  // ForceWriteFirmwareFromFile
  const st = (await this.GetPortStatus()) >>> 0;
  const status = '0x' + hexX(st);
  this.slotPointers[1]!.bytes.fill(0);
  this.ClearTargetFields();
  this.driveKeyLabel.Text = '';
  this.driveKeyStatusLabel.Text = '';
  await Application.DoEvents();
  if (!(await this.LoadFirmwareFileForWrite())) return;
  if (st === 0x70) {
    this.logTextBox.AppendText('Parallel flash found with Status 0x70' + '\r\n');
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
    if (readBackDiffers(this)) {
      this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
      return;
    }
    this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
    this.ck3cpLine1 = 'Write verified !';
    this.ck3cpLine2 = 'OK';
  } else if (st === 0x73) {
    this.logTextBox.AppendText('SPi flash found with Status 0x73' + '\r\n');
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
    if (readBackDiffers(this)) {
      this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
      return;
    }
    this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
    this.ck3cpLine1 = 'Write verified !';
    this.ck3cpLine2 = 'OK';
  } else if (st === 0x72) {
    this.logTextBox.AppendText('SPi flash found with Status 0x72' + '\r\n');
    this.Cursor = Cursors.WaitCursor;
    if (this.phatCommandsRadioButton.Checked === true) {
      if ((await this.ErasePhatSpiFlashChip()) === 0) {
        this.Cursor = Cursors.Arrow;
        return;
      }
      this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
      if ((await this.WritePhatSpiFlashChip()) === 1) {
        this.Cursor = Cursors.Arrow;
        return;
      }
      this.Cursor = Cursors.Arrow;
      await sleep(500);
      this.Cursor = Cursors.WaitCursor;
      this.logTextBox.AppendText('\r\n' + 'Flash Verification Test !');
      await this.ReadSpiFlashChipForModel();
      this.Cursor = Cursors.Arrow;
      if (readBackDiffers(this)) {
        this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
        return;
      }
      this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
      this.ck3cpLine1 = 'Write verified !';
      this.ck3cpLine2 = 'OK';
    } else if (this.slimCommandsRadioButton.Checked === true) {
      if ((await this.EraseSlimSpiFlashChip()) === 0) {
        this.Cursor = Cursors.Arrow;
        return;
      }
      this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
      if ((await this.WriteSlimSpiFlashChip()) === 1) {
        this.Cursor = Cursors.Arrow;
        return;
      }
      this.Cursor = Cursors.Arrow;
    } else {
      if ((await this.EraseSlim2SpiFlashChip()) === 0) {
        this.Cursor = Cursors.Arrow;
        return;
      }
      this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
      if ((await this.WriteSlim2SpiFlashChip()) === 1) {
        this.Cursor = Cursors.Arrow;
        return;
      }
      this.Cursor = Cursors.Arrow;
    }
  } else {
    this.logTextBox.AppendText('Invalid Status ' + status + '\r\n');
    await MessageBox.Show(
      'Drive returned Invalid Status!',
      'F/W Write',
      MessageBoxButtons.OK,
      MessageBoxIcon.Information,
    );
  }
};

Form1.prototype.LoadFirmwareFileForWrite = async function (this: Form1): Promise<number> {
  // LoadFirmwareFileForWrite
  // The original starts the dialog in the `firmware` folder next to the program (and `RestoreDirectory` is
  // false); here it starts in the firmware folder (decision 10), or where it opened last when there is none.
  const opened = await openFileDialog(
    'f/w files |*.bin|All Files (*.*)|*.*',
    (await this.GetFirmwareFolder()).folder,
  );
  if (opened) {
    // ReadFirmwareImageFile(file, 1) reads the file; LoadFirmwareBuffer is what it does with the bytes.
    const data = new Uint8Array(await opened.file.arrayBuffer());
    await this.LoadFirmwareBuffer(opened.file.name, 1, data);
    return 1;
  }
  return 0;
};

// -----------------------------------------------------------------------------------------------------
// Auto flash

Form1.prototype.AutoFlashLiteOnPhat = async function (this: Form1): Promise<void> {
  // AutoFlashLiteOnPhat
  this.Cursor = Cursors.WaitCursor;
  await Application.DoEvents();
  this.logTextBox.AppendText('\r\n');
  for (let i = 0; i < 12; i++) {
    await sleep(250);
    this.logTextBox.AppendText('.');
  }
  this.logTextBox.AppendText('\r\n');
  if (await this.ReadSpiFlashChipForModel()) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  if (memcmpDiffers(this.slotData[2]!.image.subarray(0x14100), fwSig7485_fb, 6)) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.Cursor = Cursors.Arrow;
  await this.SaveLiteonDump();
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
  this.Cursor = Cursors.WaitCursor;
  if ((await this.ErasePhatSpiFlashChip()) === 0) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
  if ((await this.WritePhatSpiFlashChip()) === 1) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  this.Cursor = Cursors.Arrow;
  await sleep(500);
  this.Cursor = Cursors.WaitCursor;
  this.logTextBox.AppendText('\r\n' + 'Flash Verification Test !');
  await this.ReadSpiFlashChipForModel();
  this.Cursor = Cursors.Arrow;
  if (readBackDiffers(this)) {
    this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
    return;
  }
  this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
  this.ck3cpLine1 = 'Write verified !';
  this.ck3cpLine2 = 'OK';
};

// -----------------------------------------------------------------------------------------------------
// The drive make's own commands

Form1.prototype.SendVendorIntroForModel = async function (this: Form1): Promise<number> {
  // SendVendorIntroForModel
  let result: number;
  if (this.phatCommandsRadioButton.Checked === true) result = await this.SendPhatVendorIntro();
  else if (this.slimCommandsRadioButton.Checked === true) result = await this.SendSlimVendorIntro();
  else result = await this.SendSlim2VendorIntro();
  return result;
};

Form1.prototype.SendVendorOutroForModel = async function (this: Form1): Promise<number> {
  // SendVendorOutroForModel
  let result: number;
  // The first result is overwritten by the second if's, as in the original (bug 8).
  // eslint-disable-next-line no-useless-assignment
  if (this.slimCommandsRadioButton.Checked === true) result = await this.SendSlimVendorOutro();
  // The original's `else` belongs to this second `if`: with Slim selected, the Phat outro is sent as well
  // (docs/PLAN.md, bug 8: kept).
  if (this.slim2CommandsRadioButton.Checked === true) result = await this.SendSlim2VendorOutro();
  else result = await this.SendPhatVendorOutro();
  return result;
};

Form1.prototype.ReadSpiFlashChipForModel = async function (this: Form1): Promise<number> {
  // ReadSpiFlashChipForModel
  let result: number;
  // The first result is overwritten by the second if's, as in the original (bug 8).
  // eslint-disable-next-line no-useless-assignment
  if (this.slimCommandsRadioButton.Checked === true) result = await this.ReadSlimSpiFlashChip();
  // The original's `else` belongs to this second `if`: with Slim selected, the Phat read runs as well
  // (docs/PLAN.md, bug 8: kept).
  if (this.slim2CommandsRadioButton.Checked === true) result = await this.ReadSlim2SpiFlashChip();
  else result = await this.ReadPhatSpiFlashChip();
  return result;
};

Form1.prototype.SendSpiWriteEnableForModel = async function (this: Form1): Promise<number> {
  // SendSpiWriteEnableForModel
  if (this.slimCommandsRadioButton.Checked === true) {
    if ((await this.SendSlimSpiWriteEnable()) === 1) return 1;
  } else {
    if ((await this.SendPhatSpiWriteEnable()) === 1) return 1;
  }
  return 0;
};
