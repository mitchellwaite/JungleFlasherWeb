// The Hitachi tab's operations (phase 7c, 7e, 7f): hitachiFlashButton_Click and RunHitachiOperation (Form1.h), on
// top of hitachi.ts (the unlocks, the options), hitachiflash.ts (the dump and flash) and hitachifw.ts (the checksums).
//
// What a browser changes, as elsewhere in the port:
// - The CBT hook lines around each MessageBox::Show (SetWindowsHookEx / UnhookWindowsHookEx) are dropped.
// - Where the original branches on hitachiAccessMethod == 0 (WinAPI), the condition stays and the body is a comment
//   (docs/PLAN.md decision 5: Port I/O only, so the branch can't run).
// - hitachiFlashButton_Click runs the operation through runOperation (the desktop's blocking UI thread); the CK3 Pro
//   menu calls RunHitachiOperation inside an operation of its own.
// - `clock()` is timeGetTime(); sectors[64], backup[0x40000] and sector3F[0x1000] are locals, as in the original.
// - The 32-bit checksum read and write at 0x3E7FC is a local helper pair (the original writes the shifts out each
//   time); `answer == 7` is DialogResult.No.

import { EncryptHitachiFirmware } from '../crypto/hitachi';
import { FreeKey } from '../dialogs/freeKey';
import { FormatAsciiText } from '../firmware/format';
import { memcmp, memcpy } from '../firmware/mem';
import {
  Application,
  CheckState,
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { flashTestPattern_iw } from '../generated/data/form1_data';
import { timeGetTime } from '../time';
import { Form1 } from './form1';
import './firmware';
import './hitachi';
import './hitachifw';
import './hitachiflash';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    hitachiFlashButton_Click(): Promise<void>;
    RunHitachiOperation(): Promise<void>;
  }
}

/** `(image[0x3E7FF] << 24) | (image[0x3E7FE] << 16) | (image[0x3E7FD] << 8) | image[0x3E7FC]`, unsigned. */
function storedChecksum(image: Uint8Array): number {
  return (
    (((image[0x3e7ff] ?? 0) << 24) |
      ((image[0x3e7fe] ?? 0) << 16) |
      ((image[0x3e7fd] ?? 0) << 8) |
      (image[0x3e7fc] ?? 0)) >>>
    0
  );
}

/** image[0x3E7FC..0x3E7FF] = the four bytes of `value`, lowest first. */
function storeChecksum(image: Uint8Array, value: number): void {
  image[0x3e7fc] = value & 0xff;
  image[0x3e7fd] = (value & 0xff00) >>> 8;
  image[0x3e7fe] = (value & 0xff0000) >>> 16;
  image[0x3e7ff] = (value & 0xff000000) >>> 24;
}

Form1.prototype.hitachiFlashButton_Click = function (this: Form1): Promise<void> {
  // hitachiFlashButton_Click
  return this.runOperation(() => this.RunHitachiOperation());
};

Form1.prototype.RunHitachiOperation = async function (this: Form1): Promise<void> {
  // RunHitachiOperation
  let msg: string;
  let msg2: string;
  const sectors: number[] = new Array<number>(64).fill(0);
  let rev: number;
  let answer: DialogResult;
  let i: number;
  let correct: number;
  let start: number;
  let count: number;
  let size: number;
  let dots: number;
  let checksum: number;
  const backup = new Uint8Array(0x40000);
  const sector3F = new Uint8Array(0x1000);
  const slotData = this.slotData;
  const slotPointers = this.slotPointers;
  const log = (text: string): void => this.logTextBox.AppendText(text);

  this.ReadHitachiOptions();
  log(this.hitachiOperationText + ' Hitachi ' + this.hitachiRevisionText + ' by ');
  log(this.hitachiTransferMethodText + ' ' + this.hitachiAccessMethodText + '\r\n');
  if (this.hitachiAccessMethod === 0) {
    // Not ported: StopDiscWinApi (decision 5).
  } else if (this.hitachiAccessMethod === 1) await this.EjectDiscIfPresentPortIo();
  if (this.intelChipsetCheckBox.CheckState === CheckState.Unchecked) {
    start = 0x48800;
    count = 32;
    size = 0x2000;
    dots = 1;
  } else {
    start = 0x244000;
    count = 0x100;
    size = 0x400;
    dots = 8;
  }
  if (
    this.hitachiTransferMethod === 0 &&
    this.hitachiOperation === 0 &&
    this.hitachiRevision !== 79 &&
    this.hitachiAccessMethod === 0
  ) {
    // Not ported: the Classic WinAPI dump (the "Classic Dump" box, DumpHitachiFlashClassicWinApi; decision 5).
  } else if (
    this.hitachiTransferMethod === 0 &&
    this.hitachiOperation === 0 &&
    this.hitachiRevision !== 79 &&
    this.hitachiAccessMethod === 1
  ) {
    msg = '';
    msg += 'If the drive is modified with a firmware that employs f/w stealth' + '\r\n';
    msg += 'a Classic Dump will appear to be stock firmware. For a true dump' + '\r\n';
    msg += 'use one of the other transfer methods.' + '\r\n\r\n';
    msg += 'Also, classic mode works in mode-a over PortIO as there is no' + '\r\n';
    msg += 'requirement for a windows drive letter and will return data.' + '\r\n';
    msg += 'A classic dump is no guarantee the drive is in mode-b.' + '\r\n';
    await MessageBox.Show(msg, 'Classic Dump', MessageBoxButtons.OK, MessageBoxIcon.Asterisk);
    const t0 = timeGetTime();
    if (await this.DumpHitachiFlashClassicPortIo(start, count, size, dots)) return;
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    if (this.ReportHitachiRevision(rev)) return;
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    this.SelectHitachiRevisionRadio(rev);
    const t1 = timeGetTime();
    const elapsed = Math.trunc(t1 - t0);
    log('\r\n' + 'Dumped in ' + String(elapsed) + 'mS' + '\r\n');
    await this.LoadHitachiDumpToSource();
  } else if (this.hitachiOperation === 0) {
    if (await this.UnlockHitachiDrive()) return;
    const t0 = timeGetTime();
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    // Bug 14 (docs/PLAN.md, "Bugs in the original"): an unknown revision returns here, before the dump is saved
    // (LoadHitachiDumpToSource), as in the original.
    if (this.ReportHitachiRevision(rev)) return;
    const t1 = timeGetTime();
    const elapsed = Math.trunc(t1 - t0);
    log('\r\n' + 'Dumped in ' + String(elapsed) + 'mS' + '\r\n');
    await this.LoadHitachiDumpToSource();
  } else if (this.hitachiOperation === 1) {
    // Manual Spoof
    slotPointers[0]!.clear();
    this.ClearSourceFirmwareInfo();
    if (await this.UnlockHitachiDrive()) return;
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    if (this.ReportHitachiRevision(rev)) return;
    await this.LoadFirmwareBuffer('', 1, slotData[2]!.image);
    const freeKey = new FreeKey();
    // As in manualSpoofingButton_Click: the dialog's file pickers start in the working folder.
    if (this.hasBackupFolder) {
      freeKey.workingFolder = this.workingFolderPath;
      freeKey.workingFolderHandle = this.workingFolder;
      freeKey.useWorkingFolder = this.hasBackupFolder;
    }
    freeKey.keyFamily = slotPointers[1]!.type;
    freeKey.keyModel = slotPointers[1]!.subtype;
    freeKey.driveFamily = slotPointers[1]!.spoofType;
    freeKey.driveModel = slotPointers[1]!.spoofSubtype;
    freeKey.driveKeyTextBox.Text = this.targetKeyTextBox.Text;
    freeKey.dvdKeyData = slotPointers[1]!.key.slice(0, 16);
    freeKey.inquiryData = slotPointers[1]!.inquiry.slice(0, 96);
    freeKey.identifyData = slotPointers[1]!.identify.slice(0, 0xb4);
    if (slotPointers[1]!.spoofType === 4) {
      freeKey.liteonBarcodeTextBox.Text = FormatAsciiText(slotPointers[1]!.inquiry.subarray(42), 20);
      freeKey.liteonBarcode = new Uint8Array(20).fill(32);
      freeKey.liteonBarcode.set(slotPointers[1]!.inquiry.subarray(42, 62));
    }
    if ((await freeKey.ShowDialog(this)) === DialogResult.OK) {
      memcpy(slotPointers[1]!.key, freeKey.dvdKeyData, 16);
      memcpy(slotPointers[1]!.inquiry, freeKey.inquiryData, 96);
      memcpy(slotPointers[1]!.spoofOsig, slotPointers[1]!.inquiry.subarray(8), 28);
      memcpy(slotPointers[1]!.identify, freeKey.identifyData, 0xb4);
      slotPointers[1]!.spoofType = freeKey.driveFamily;
      slotPointers[1]!.spoofSubtype = freeKey.driveModel;
      if (
        slotPointers[1]!.type !== slotPointers[1]!.spoofType ||
        slotPointers[1]!.subtype !== slotPointers[1]!.spoofSubtype
      )
        slotPointers[1]!.fwChecksum = 0;
      this.isTargetSpoofed = true;
      this.ApplyTargetInfoToImage();
      this.ShowTargetFirmwareInfo();
    } else return;
    let diffs = await this.FindAllSectorDiffs(slotData[2]!.image, slotData[1]!.image, sectors);
    if (diffs > 3) {
      log('Too many Sector Differences Found, Flash aborted !!' + '\r\n');
      return;
    }
    memcpy(backup, slotData[2]!.image, 0x40000);
    memcpy(slotData[2]!.image.subarray(0x3f030), flashTestPattern_iw, 48);
    memcpy(sector3F, slotData[2]!.image.subarray(0x3f000), 0x1000);
    log('Flash Stability Test' + '\r\n');
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    // Bug 15 (docs/PLAN.md, "Bugs in the original"): FlashHitachiSector's results are never checked, as in the
    // original (every call below).
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Dumping Sector 9003F000:');
    // Bug 17: the partial read-back copies the whole local image, of which only 4 KB was read, into slotData[2]
    // (DumpHitachiFlash fills the rest with zeros here).
    if (await this.DumpHitachiFlash(0x2440fc, 4, 0x400, 1)) return;
    if (memcmp(slotData[2]!.image, sector3F, 0x1000)) {
      // Bug 18: the text says "Restore Aborted" in every operation.
      log('\r\n' + 'Read back mis-compare, Restore Aborted' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare, complete, Flashing Stable!' + '\r\n');
    log('Repairing Test Sector.' + '\r\n');
    memcpy(slotData[2]!.image, backup, 0x40000);
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Done !' + '\r\n');
    if (!this.hasBackupFolder) {
      answer = await MessageBox.Show(
        'Flashing stabilty test reports stable.' + '\n\n' + 'Do you wish to Continue ?',
        'Flash Keys',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) {
        log('Flash Keys Aborted !' + '\r\n');
        return;
      }
    }
    EncryptHitachiFirmware(slotData[1]!.image, slotData[3]!.image, 0x40000);
    // Bug 16: sectors[diffs - 1] is read when diffs is 0; in TypeScript sectors[-1] is undefined, which is not
    // 0x9003E000, the same outcome as the original's garbage in practice. (FindAllSectorDiffs lists the sectors in
    // address order, so 0x9003E000 is the last entry unless 0x9003F000 differs too.)
    if (sectors[diffs - 1] === 0x9003e000) {
      await this.FlashHitachiSector(slotData[3]!.image, 0x9003e000, 0x1000);
      diffs--;
    }
    for (i = 0; i < diffs; i++) {
      await this.FlashHitachiSector(slotData[3]!.image, sectors[i]!, 0x1000);
      await Application.DoEvents();
    }
    log('Done !' + '\r\n');
    log('Write verify test..' + '\r\n');
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    if (memcmp(slotData[2]!.image, slotData[1]!.image, 0x40000)) {
      log('\r\n' + 'Read back mis-compare, Flash process has errors' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Write Verified!' + '\r\n');
    log('Flash Complete !' + '\r\n');
  } else if (this.hitachiOperation === 2) {
    // Auto Spoof
    if (await this.UnlockHitachiDrive()) return;
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    if (this.ReportHitachiRevision(rev)) return;
    await this.LoadFirmwareBuffer('', 1, slotData[2]!.image);
    if (slotPointers[0]!.type === 0) await this.OpenSourceFirmwareFile(5);
    if (slotPointers[0]!.type === 0) return;
    slotPointers[1]!.fwChecksum = 0;
    log('Setting Master Checksum.');
    await this.SpoofTargetFromSource();
    this.ApplyTargetInfoToImage();
    this.ShowTargetFirmwareInfo();
    let diffs = await this.FindAllSectorDiffs(slotData[2]!.image, slotData[1]!.image, sectors);
    if (diffs > 4) {
      log('Too many Sector Differences Found, Flash aborted !!' + '\r\n');
      return;
    }
    memcpy(backup, slotData[2]!.image, 0x40000);
    memcpy(slotData[2]!.image.subarray(0x3f030), flashTestPattern_iw, 48);
    memcpy(sector3F, slotData[2]!.image.subarray(0x3f000), 0x1000);
    log('Flash Stability Test' + '\r\n');
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    // Bug 15: FlashHitachiSector's results are never checked.
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Dumping Sector 9003F000:');
    // Bug 17: the partial read-back, as in operation 1.
    if (await this.DumpHitachiFlash(0x2440fc, 4, 0x400, 1)) return;
    if (memcmp(slotData[2]!.image, sector3F, 0x1000)) {
      // Bug 18: "Restore Aborted" in an operation that is not a restore.
      log('\r\n' + 'Read back mis-compare, Restore Aborted' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare, complete, Flashing Stable!' + '\r\n');
    log('Repairing Test Sector.' + '\r\n');
    memcpy(slotData[2]!.image, backup, 0x40000);
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Done !' + '\r\n');
    if (!this.hasBackupFolder) {
      answer = await MessageBox.Show(
        'Flashing stabilty test reports stable.' + '\n\n' + 'Do you wish to Continue ?',
        'Flash ID Strings',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) {
        log('Flash ID Strings Aborted !' + '\r\n');
        return;
      }
    }
    EncryptHitachiFirmware(slotData[1]!.image, slotData[3]!.image, 0x40000);
    // Bug 16: sectors[diffs - 1] with diffs 0 (see operation 1).
    if (sectors[diffs - 1] === 0x9003e000) {
      await this.FlashHitachiSector(slotData[3]!.image, 0x9003e000, 0x1000);
      diffs--;
    }
    for (i = 0; i < diffs; i++) {
      await this.FlashHitachiSector(slotData[3]!.image, sectors[i]!, 0x1000);
      await Application.DoEvents();
    }
    log('Done !' + '\r\n');
    log('Write verify test..' + '\r\n');
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    if (memcmp(slotData[2]!.image, slotData[1]!.image, 0x40000)) {
      log('\r\n' + 'Read back mis-compare, Flash process has errors' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Write Verified!' + '\r\n');
    log('Flash Complete !' + '\r\n');
  } else if (this.hitachiOperation === 3) {
    // Flash LT-Plus
    if (await this.UnlockHitachiDrive()) return;
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    if (this.ReportHitachiRevision(rev)) return;
    await this.LoadFirmwareBuffer('', 0, slotData[2]!.image);
    checksum = storedChecksum(slotData[2]!.image);
    if (checksum === 0) {
      await MessageBox.Show(
        'Master Checksum is Set, this is normal for a modded drive.' + '\n' + 'Restore Drive to Stock first',
        'Flash iXtreme',
        MessageBoxButtons.OK,
        MessageBoxIcon.Exclamation,
      );
      log('Flash Aborted' + '\r\n');
      return;
    }
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    if (await this.AutoLoadLtPlusFirmware(rev, checksum)) return;
    this.CopySourceKeyToTarget();
    let diffs = await this.FindLtPlusSectorDiffs(slotData[2]!.image, slotData[1]!.image, sectors);
    if (diffs > 16) {
      log('Too many Sector Differences Found, Flash aborted !!' + '\r\n');
      return;
    }
    memcpy(backup, slotData[2]!.image, 0x40000);
    memcpy(slotData[2]!.image.subarray(0x3f030), flashTestPattern_iw, 48);
    memcpy(sector3F, slotData[2]!.image.subarray(0x3f000), 0x1000);
    log('Flash Stability Test' + '\r\n');
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    // Bug 15: FlashHitachiSector's results are never checked.
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Dumping Sector 9003F000:');
    // Bug 17: the partial read-back, as in operation 1.
    if (await this.DumpHitachiFlash(0x2440fc, 4, 0x400, 1)) return;
    if (memcmp(slotData[2]!.image, sector3F, 0x1000)) {
      log('\r\n' + 'Read back mis-compare, Flash Aborted' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Flashing Stable!' + '\r\n');
    log('Repairing Test Sector.' + '\r\n');
    memcpy(slotData[2]!.image, backup, 0x40000);
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Done !' + '\r\n');
    if (!this.hasBackupFolder) {
      answer = await MessageBox.Show(
        'Flashing stabilty test reports stable.' + '\n\n' + 'Do you wish to Continue ?',
        'Flash iXtreme',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) {
        log('Flash Aborted !' + '\r\n');
        return;
      }
    }
    EncryptHitachiFirmware(slotData[1]!.image, slotData[3]!.image, 0x40000);
    // Bug 16: sectors[diffs - 1] with diffs 0. FindLtPlusSectorDiffs lists 0x9003E000 first while this checks the
    // last entry: as in the original.
    if (sectors[diffs - 1] === 0x9003e000) {
      await this.FlashHitachiSector(slotData[3]!.image, 0x9003e000, 0x1000);
      diffs--;
    }
    for (i = 0; i < diffs; i++) {
      await this.FlashHitachiSector(slotData[3]!.image, sectors[i]!, 0x1000);
      await Application.DoEvents();
    }
    log('Done !' + '\r\n');
    log('Write verify test..' + '\r\n');
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    if (memcmp(slotData[2]!.image, slotData[1]!.image, 0x40000)) {
      log('\r\n' + 'Read back mis-compare, Flash process has errors' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Write Verified!' + '\r\n');
    log('Flash Complete !' + '\r\n');
  } else if (this.hitachiOperation === 4) {
    // Restore to Stock
    if (await this.UnlockHitachiDrive()) return;
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    await this.LoadFirmwareBuffer('', 0, slotData[2]!.image);
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    if (this.ReportHitachiRevision(rev)) return;
    checksum = storedChecksum(slotData[2]!.image);
    if (checksum) {
      await MessageBox.Show(
        'Master Checksum is not Set, this is not normal for a modded drive.' +
          '\n' +
          'Drive is not likely Hacked',
        'Flash Restore',
        MessageBoxButtons.OK,
        MessageBoxIcon.Exclamation,
      );
      log('Restore Aborted' + '\r\n');
      return;
    }
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    if (await this.AutoLoadStockFirmware(rev)) return;
    this.CopySourceKeyToTarget();
    const diffs = await this.FindRestoreSectorDiffs(slotData[2]!.image, slotData[1]!.image, sectors);
    if (diffs > 16) {
      log('Too many Sector Differences Found, Flash aborted !!' + '\r\n');
      return;
    }
    memcpy(backup, slotData[2]!.image, 0x40000);
    memcpy(slotData[2]!.image.subarray(0x3f030), flashTestPattern_iw, 48);
    memcpy(sector3F, slotData[2]!.image.subarray(0x3f000), 0x1000);
    log('Flash Stability Test' + '\r\n');
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    // Bug 15: FlashHitachiSector's results are never checked.
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Dumping Sector 9003F000:');
    // Bug 17: the partial read-back, as in operation 1.
    if (await this.DumpHitachiFlash(0x2440fc, 4, 0x400, 1)) return;
    if (memcmp(slotData[2]!.image, sector3F, 0x1000)) {
      log('\r\n' + 'Read back mis-compare, Restore Aborted' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Flashing Stable!' + '\r\n');
    log('Repairing Test Sector.' + '\r\n');
    memcpy(slotData[2]!.image, backup, 0x40000);
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Done !' + '\r\n');
    if (!this.hasBackupFolder) {
      answer = await MessageBox.Show(
        'Flashing stabilty test reports stable.' + '\n\n' + 'Do you wish to Continue ?',
        'Restore Firmware',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) {
        log('Restore Aborted !' + '\r\n');
        return;
      }
    }
    EncryptHitachiFirmware(slotData[1]!.image, slotData[3]!.image, 0x40000);
    for (i = 0; i < diffs; i++) {
      await this.FlashHitachiSector(slotData[3]!.image, sectors[i]!, 0x1000);
      await Application.DoEvents();
    }
    log('Done !' + '\r\n');
    log('Write verify test..' + '\r\n');
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    if (memcmp(slotData[2]!.image, slotData[1]!.image, 0x40000)) {
      log('\r\n' + 'Read back mis-compare, Flash process has errors' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Write Verified!' + '\r\n');
    log('Flash Complete !' + '\r\n');
    log('\r\n' + 'Setting Checksum!' + '\r\n');
    checksum = storedChecksum(slotData[2]!.image);
    correct = this.CalculateFirmwareChecksum(slotData[2]!.image);
    storeChecksum(slotData[2]!.image, correct);
    if (checksum === 0 && !this.hasBackupFolder) {
      await MessageBox.Show(
        'Master Checksum is still Set, this is normal for a modded drive.' +
          '\n' +
          'However Checksum should be set for a full restore!',
        'Fix Checksum',
        MessageBoxButtons.OK,
        MessageBoxIcon.Asterisk,
      );
    }
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003e000, 0x1000);
    memcpy(sector3F, slotData[2]!.image.subarray(0x3e000), 0x1000);
    log('Dumping Sector 9003E000:');
    if (await this.DumpHitachiFlash(0x2440f8, 4, 0x400, 1)) return;
    if (memcmp(slotData[2]!.image, sector3F, 0x1000)) {
      log('\r\n' + "Read back mis-compare, Flash Spoof ID's Failed" + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Write Verified!' + '\r\n');
    log('Flash Checksum Complete !' + '\r\n');
  } else if (this.hitachiOperation === 5) {
    // Fix Checksum
    if (await this.UnlockHitachiDrive()) return;
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    if (this.ReportHitachiRevision(rev)) return;
    checksum = storedChecksum(slotData[2]!.image);
    correct = this.CalculateFirmwareChecksum(slotData[2]!.image);
    if (checksum === 0) {
      answer = await MessageBox.Show(
        'Master Checksum is Set, this is normal for a modded drive.' + '\n' + 'Do you wish to Continue ?',
        'Fix Checksum',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) return;
    }
    if (checksum === correct) {
      answer = await MessageBox.Show(
        'The Correct Checksum is already set !' + '\n' + 'Continue and set Master Checksum ?',
        'Fix Checksum',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) return;
      storeChecksum(slotData[2]!.image, 0);
    }
    if (checksum !== correct && checksum === 0) {
      answer = await MessageBox.Show(
        'The current Checksum is incorrect, but is set to Master Checksum!' +
          '\n\n' +
          'Continue and flash Checksum ?',
        'Fix Checksum',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) return;
      storeChecksum(slotData[2]!.image, correct);
    }
    if (checksum !== correct && checksum !== 0) {
      answer = await MessageBox.Show(
        'The current Checksum is incorrect, AND is NOT set to Master Checksum!' +
          '\n' +
          'Drive will not boot next time if not corrected !!' +
          '\n' +
          'Continue and flash Checksum ?',
        'Fix Checksum',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) return;
      storeChecksum(slotData[2]!.image, correct);
    }
    memcpy(backup, slotData[2]!.image, 0x40000);
    memcpy(slotData[2]!.image.subarray(0x3f030), flashTestPattern_iw, 48);
    memcpy(sector3F, slotData[2]!.image.subarray(0x3f000), 0x1000);
    log('Flash Stability Test' + '\r\n');
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    // Bug 15: FlashHitachiSector's results are never checked.
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Dumping Sector 9003F000:');
    // Bug 17: the partial read-back, as in operation 1.
    if (await this.DumpHitachiFlash(0x2440fc, 4, 0x400, 1)) return;
    if (memcmp(slotData[2]!.image, sector3F, 0x1000)) {
      // Bug 18: "Restore Aborted" in an operation that is not a restore.
      log('\r\n' + 'Read back mis-compare, Restore Aborted' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Flashing Stable!' + '\r\n');
    log('Repairing Test Sector.' + '\r\n');
    memcpy(slotData[2]!.image, backup, 0x40000);
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Done !' + '\r\n');
    if (!this.hasBackupFolder) {
      answer = await MessageBox.Show(
        'Flashing stabilty test reports stable.' + '\n\n' + 'Do you wish to Continue ?',
        'Fix Checksum',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) {
        log('Fix Checksum Aborted !' + '\r\n');
        return;
      }
    }
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003e000, 0x1000);
    memcpy(sector3F, slotData[2]!.image.subarray(0x3e000), 0x1000);
    log('Dumping Sector 9003E000:');
    if (await this.DumpHitachiFlash(0x2440f8, 4, 0x400, 1)) return;
    if (memcmp(slotData[2]!.image, sector3F, 0x1000)) {
      log('\r\n' + "Read back mis-compare, Flash Spoof ID's Failed" + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Write Verified!' + '\r\n');
    log('Flash Checksum Complete !' + '\r\n');
  } else if (!this.SaveTarget.Enabled) {
    await MessageBox.Show(
      'No Firmware is loaded to Target buffer',
      'Free Flash',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
  } else if (this.hitachiOperation === 6) {
    // Free Flash (hidden)
    if (await this.UnlockHitachiDrive()) return;
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    if (this.ReportHitachiRevision(rev)) return;
    log('\r\n');
    rev = this.CalculateRevisionChecksum(slotData[2]!.image);
    const targetRev = this.CalculateRevisionChecksum(slotData[1]!.image);
    if (rev !== targetRev) {
      log('Rev of Attached Drive and Target buffer do Not Match!' + '\r\n');
      answer = await MessageBox.Show(
        'Rev of Attached Drive and Target buffer do Not Match!' +
          '\n\n' +
          'Are you absolutely sure you wish to Continue ?',
        'Free Flash Firmware',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) {
        log('User Aborted !' + '\r\n');
        return;
      }
      // Bug 18: the text says "are a Match!" after a mismatch the user accepted.
      log('Rev of Attached Drive and Target buffer are a Match!' + '\r\n');
    }
    const diffs = await this.FindFreeFlashSectorDiffs(slotData[2]!.image, slotData[1]!.image, sectors);
    msg2 = 'Sector Compare detected ' + String(diffs) + ' Differences!';
    msg2 += '\n\n' + 'Are you sure you wish to Continue ?';
    answer = await MessageBox.Show(
      msg2,
      'Free Flash Firmware',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Question,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) {
      log('Free Flash Aborted by User !' + '\r\n');
      return;
    }
    memcpy(backup, slotData[2]!.image, 0x40000);
    memcpy(slotData[2]!.image.subarray(0x3f030), flashTestPattern_iw, 48);
    memcpy(sector3F, slotData[2]!.image.subarray(0x3f000), 0x1000);
    log('Flash Stability Test' + '\r\n');
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    // Bug 15: FlashHitachiSector's results are never checked.
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Dumping Sector 9003F000:');
    // Bug 17: the partial read-back, as in operation 1.
    if (await this.DumpHitachiFlash(0x2440fc, 4, 0x400, 1)) return;
    if (memcmp(slotData[2]!.image, sector3F, 0x1000)) {
      // Bug 18: "Restore Aborted" in an operation that is not a restore.
      log('\r\n' + 'Read back mis-compare, Restore Aborted' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Flashing Stable!' + '\r\n');
    log('Repairing Test Sector.' + '\r\n');
    memcpy(slotData[2]!.image, backup, 0x40000);
    EncryptHitachiFirmware(slotData[2]!.image, slotData[3]!.image, 0x40000);
    await this.FlashHitachiSector(slotData[3]!.image, 0x9003f000, 0x1000);
    log('Done !' + '\r\n');
    if (!this.hasBackupFolder) {
      // Bug 18: the caption is "Restore Firmware" in a Free Flash.
      answer = await MessageBox.Show(
        'Flashing stabilty test reports stable.' + '\n\n' + 'Do you wish to Continue ?',
        'Restore Firmware',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
        MessageBoxDefaultButton.Button2,
      );
      if (answer === DialogResult.No) {
        log('Free Flash Aborted by User !' + '\r\n');
        return;
      }
    }
    EncryptHitachiFirmware(slotData[1]!.image, slotData[3]!.image, 0x40000);
    for (i = 0; i < diffs; i++) await this.FlashHitachiSector(slotData[3]!.image, sectors[i]!, 0x1000);
    log('Done !' + '\r\n');
    log('Write verify test..' + '\r\n');
    log('Dumping Flash:');
    if (await this.DumpHitachiFlash(start, count, size, dots)) return;
    memcpy(slotData[1]!.image.subarray(0x4000), slotData[2]!.image.subarray(0x4000), 0x1000);
    if (memcmp(slotData[2]!.image, slotData[1]!.image, 0x40000)) {
      log('\r\n' + 'Read back mis-compare, Flash process has errors' + '\r\n');
      return;
    }
    log('\r\n' + 'Read back & compare completed, Write Verified!' + '\r\n');
    log('Flash Complete !' + '\r\n');
  }
};
