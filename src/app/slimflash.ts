// The Lite-On slim DG-16D4S's Unlock button, its online dump (the MTK Flash 32 tab's Read) and its write (phase 11,
// 11a, second wave), from Form1.h: slimUnlockButton_Click, UnlockSlimDrive, UnlockSlim2Drive, ReadFlashSlimOnline
// and WriteSlimFirmware. Methods are added to Form1 by module augmentation, as in benq.ts; mtk.ts's ReadDriveFlash
// and WriteDriveFlash call the last two. The vendor layer is slim.ts, the unlock and the secure channel
// slimsecure.ts.
//
// WHAT WRITES TO THE DRIVE'S FLASH (so the D4S Read is not read-only):
// - ReadFlashSlimOnline erases and rewrites the 4 KB sector at 0x3E000 to switch the drive's firmware into its
//   online-dump mode ("Updating flash for on-line dump."), dumps the four banks over ATAPI, then erases and writes
//   the sector again with the stock contents it grabbed ("Restoring sector 0x3E000."). No other sector is touched.
// - WriteSlimFirmware erases the whole chip and writes the Target image to it, with its sector 0x3E000 patched into
//   the online-dump form, verifies by dumping, then restores the sector 0x3E000 from the Target's own.
//
// What a browser changes, as in benq.ts:
// - The CBT hook lines around each MessageBox::Show (SetWindowsHookEx / UnhookWindowsHookEx) are dropped.
// - CheckDriveLetterConflict (slimUnlockButton_Click) is dropped with the drive letters it handles; its
//   RefreshCdDvdDriveList goes with them, and its IdentifySelectedDrive, the one effect that can exist here, stays.
// - The original's uninitialised C buffers: ReadFlashSlimOnline's `stock` is garbage when no branch of its hash
//   chain matches, here 4096 zero bytes (docs/PLAN.md, "Bugs in the original").
//
// WriteOnlineDumpSector has no callers in the original and is not ported.

import {
  Application,
  Cursors,
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../forms/core';
import { getHashFromBuffer } from '../crypto/md5';
import { memcmp, memcpy, memset } from '../firmware/mem';
import { MessageBox } from '../forms/messagebox';
import { sector3EBlock0, sector3EBlock1_y, xorPad600_fw, xorPad810_ou } from '../generated/data/form1_data';
import { sleep } from '../time';
import { Form1 } from './form1';
import './drives';
import './keys';
import './mtk';
import './phat';
import './ports';
import './slim';
import './slimsecure';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    slimUnlockButton_Click(): Promise<void>;
    UnlockSlimDrive(): Promise<number>;
    UnlockSlim2Drive(): Promise<number>;
    ReadFlashSlimOnline(): Promise<void>;
    WriteSlimFirmware(): Promise<void>;
  }
}

/** ReadFlashSlimOnline's hash1 to hash6: the drive's own hashes (page 0x23) of the firmware families it knows. */
export const slimOnlineHashes: readonly Uint8Array[] = [
  Uint8Array.of(
    0xef,
    0xb4,
    0x86,
    0x0e,
    0x33,
    0xba,
    0x28,
    0x58,
    0x63,
    0x34,
    0x55,
    0x73,
    0x4f,
    0xad,
    0x18,
    0x93,
  ),
  Uint8Array.of(
    0x24,
    0xd5,
    0xa5,
    0xef,
    0xfb,
    0x40,
    0x57,
    0x83,
    0xfc,
    0x3c,
    0x23,
    0x49,
    0xa7,
    0xb2,
    0xb9,
    0x0c,
  ),
  Uint8Array.of(
    0x34,
    0x45,
    0xb1,
    0xd6,
    0xe3,
    0x94,
    0xe9,
    0x40,
    0xc6,
    0xe4,
    0xd4,
    0xfd,
    0xdb,
    0x49,
    0x54,
    0x14,
  ),
  Uint8Array.of(
    0x1a,
    0xc2,
    0x38,
    0xd0,
    0xe7,
    0x30,
    0x66,
    0x73,
    0x93,
    0x79,
    0xed,
    0xd9,
    0x6d,
    0x8d,
    0x40,
    0x2e,
  ),
  Uint8Array.of(
    0x40,
    0x74,
    0xdc,
    0xd0,
    0x54,
    0x16,
    0x5f,
    0xd2,
    0x3f,
    0xc9,
    0xd0,
    0x21,
    0x81,
    0xbe,
    0x99,
    0x35,
  ),
  Uint8Array.of(
    0x7b,
    0x00,
    0x4a,
    0x59,
    0x00,
    0x0b,
    0xdd,
    0x83,
    0xb4,
    0xc4,
    0x24,
    0x79,
    0x6f,
    0x41,
    0xa8,
    0x6a,
  ),
];
const [hash1, hash2, hash3, hash4, hash5, hash6] = slimOnlineHashes as [
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
];

/** The MD5s of the sector 0x3E000 that ReadFlashSlimOnline and WriteSlimFirmware know. */
export const SLIM_SECTOR_STOCK_A = '72fedc223e7285fa14e97efc5c26f095';
export const SLIM_SECTOR_MODDED_A = '641c9d5df2a5b22549970a9904f82aba';
export const SLIM_SECTOR_STOCK_B = '29d96e15f409aadec008b539203ff300';
export const SLIM_SECTOR_MODDED_B = '70e8e44dba1f2c9cd419f253f8a8da55';
export const SLIM_SECTOR_MODDED_C = '2445fc4f85f71359de0406003c60d559';
export const SLIM_SECTOR_MODDED_D = 'b8164e88115adea4ecd164fb88ccb426';
/** The MD5 of 4096 bytes of 0xFF. */
export const SLIM_SECTOR_BLANK = '6ae59e64850377ee5470c854761551ea';

function hexX(n: number): string {
  return (n >>> 0).toString(16).toUpperCase();
}

/** The 12 x (Sleep(250), ".") the original waits after each outro, for the drive's firmware to come back. */
async function waitForDrive(form: Form1): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await sleep(250);
    form.logTextBox.AppendText('.');
  }
}

/**
 * The drive's sector 0x3E000 by the secure channel (area 0, sectors 16 to 31, 16 bytes at a time) into `sectorBuf`,
 * after page 0x24's command; false (with "Read Failed !" in the log) on a failed block.
 */
async function readSecureSector(form: Form1, sectorBuf: Uint8Array, block: Uint8Array): Promise<boolean> {
  let offset = 0;
  await form.SendSecurePage24Command(0, 0, 0, block);
  for (let sector = 16; sector < 32; sector++) {
    for (let n = 0; n < 0x100; n += 16, offset += 16) {
      if (!(await form.ReadDriveBlockSecure(0, sector, n, block))) {
        form.logTextBox.AppendText('\r\n' + 'Read Failed !' + '\r\n');
        return false;
      }
      memcpy(sectorBuf.subarray(offset), block, 16);
    }
    form.logTextBox.AppendText('.');
    await Application.DoEvents();
  }
  return true;
}

// -----------------------------------------------------------------------------------------------------
// The unlock

Form1.prototype.slimUnlockButton_Click = function (this: Form1): Promise<void> {
  // slimUnlockButton_Click
  return this.runOperation(async () => {
    await this.DisableMtkFlashButtons();
    try {
      // CheckDriveLetterConflict: its drive-letter warning is dropped; its IdentifySelectedDrive stays.
      await this.IdentifySelectedDrive();
      // String::Compare(text, 0, "DG-16D5S", 0, 8): the first eight characters.
      if (this.keyDriveModelLabel.Text.slice(0, 8) === 'DG-16D5S') await this.UnlockSlim2Drive();
      else await this.UnlockSlimDrive();
    } finally {
      // Not in the original (a C++ exception ends the program): a failed transfer must not leave the buttons
      // disabled.
      this.EnableMtkFlashButtons();
    }
  });
};

/** UnlockSlimDrive and UnlockSlim2Drive: the same flow with the model's own password and intro. */
async function unlockSlimModel(form: Form1, d5s: boolean): Promise<number> {
  const password = new Uint8Array(16);
  // The original's `unused` string and `buf` are never read.
  form.Cursor = Cursors.WaitCursor;
  await form.IdentifySelectedDrive();
  form.slimCommandsRadioButton.Checked = true;
  // The Cursor stays WaitCursor on the two early returns below (kept, as in the original).
  if (form.mtkDriveVendorLabel.Text === 'No Drive Detected!') {
    await MessageBox.Show(
      'No Drive Detected!' + '\n' + 'Slim Un Lock aborted! ',
      'Slim Un Lock',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    form.driveKeyStatusLabel.Text = ' ';
    form.driveKeyLabel.Text = ' ';
    return 0;
  }
  if (form.mtkDriveVendorLabel.Text === 'Drive in Vendor Mode!') {
    await MessageBox.Show(
      'Drive in Vendor Mode!' + '\n' + 'Slim Un Lock aborted!',
      'Slim Un Lock',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    form.driveKeyStatusLabel.Text = ' ';
    form.driveKeyLabel.Text = ' ';
    return 0;
  }
  await form.ReadSlimInquiry();
  let sent: number;
  if (d5s) {
    form.ComputeSlimUnlockPasswordD5S(password);
    sent = await form.SendSlimUnlockPasswordD5S(password);
  } else {
    form.ComputeSlimUnlockPassword(password);
    sent = await form.SendSlimUnlockPassword(password);
  }
  if (sent === 0) {
    form.Cursor = Cursors.Arrow;
    await MessageBox.Show('Unlock failed !', 'Slim Un Lock', MessageBoxButtons.OK, MessageBoxIcon.Asterisk);
    return 0;
  }
  if ((d5s ? await form.SendIntroDeviceIdSlim2() : await form.SendIntroDeviceIdSlim()) === 0) {
    form.Cursor = Cursors.Arrow;
    return 0;
  }
  form.Cursor = Cursors.Arrow;
  return 1;
}

Form1.prototype.UnlockSlimDrive = function (this: Form1): Promise<number> {
  // UnlockSlimDrive
  return unlockSlimModel(this, false);
};

Form1.prototype.UnlockSlim2Drive = function (this: Form1): Promise<number> {
  // UnlockSlim2Drive
  return unlockSlimModel(this, true);
};

// -----------------------------------------------------------------------------------------------------
// The online dump

Form1.prototype.ReadFlashSlimOnline = async function (this: Form1): Promise<void> {
  // ReadFlashSlimOnline
  const drvKey = new Uint8Array(16);
  const block = new Uint8Array(16);
  const sectorBuf = new Uint8Array(0x1000);
  const digest = new Uint8Array(16);
  // The original's stock[] and online[] are uninitialised: when no branch of the hash chain matches, `stock` is
  // what the stack held (docs/PLAN.md, "Bugs in the original"); here it is zeros.
  const stock = new Uint8Array(0x1000);
  const online = new Uint8Array(0x1000);
  let n: number;

  if (this.flashNameLabel.Text === 'Unknown type') {
    this.logTextBox.AppendText('Unknown flash type Read aborted !' + '\r\n');
    return;
  }
  const status = (await this.GetPortStatus()) >>> 0;
  const statusStr = '0x' + hexX(status);
  if (status !== 0x72) {
    this.logTextBox.AppendText('Invalid Status ' + statusStr + '\r\n');
    return;
  }
  this.logTextBox.AppendText('Serial flash found with Status 0x72' + '\r\n');
  const id = await this.ReadSlimSpiStatus();
  if (id === 0x8c) {
    this.logTextBox.AppendText('Spi is locked, Aborting!' + '\r\n');
    return;
  }
  if (id === 0x8e) {
    this.logTextBox.AppendText('Spi is locked, Aborting!' + '\r\n');
    return;
  }
  this.Cursor = Cursors.WaitCursor;
  this.logTextBox.AppendText('Reading Drive Key.' + '\r\n');
  await this.ReadSlimDriveKey();
  memcpy(drvKey, this.slotPointers[2]!.key, 16);
  await this.SendSlimVendorOutro();
  await waitForDrive(this);
  if ((await this.VerifyDriveKey(drvKey)) === 1) {
    this.Cursor = Cursors.WaitCursor;
    this.logTextBox.AppendText('\r\n' + 'Authorised !' + '\r\n');
  } else {
    this.logTextBox.AppendText('\r\n' + 'Authorisation Failed!' + '\r\n');
    return;
  }
  this.logTextBox.AppendText('Grabbing sector 0x3E000.' + '\r\n');
  // The "Read Failed !" line is the helper's.
  if (!(await readSecureSector(this, sectorBuf, block))) return;
  this.logTextBox.AppendText('\r\n');
  const hashStr = getHashFromBuffer(sectorBuf, 0x1000);
  // The original passes its loop counter n, which is 0x100 after the loops, as the command's third byte (0 here,
  // as a byte).
  if ((await this.ReadSecureModePage(0x23, 16, 0x100, digest)) !== 1) {
    this.logTextBox.AppendText('Drive hashing failed, aborting!' + '\r\n');
    return;
  }

  /** The "Updating flash for on-line dump." step shared by the branches that patch the sector; false: stop. */
  const updateFlash = async (): Promise<boolean> => {
    this.logTextBox.AppendText('\r\n' + 'Updating flash for on-line dump.' + '\r\n');
    if (!(await this.EraseSlimSpiSector3E000())) return false;
    if (!(await this.WriteSlimSpiSector3E000(online))) return false;
    await this.SendSlimVendorOutro();
    await waitForDrive(this);
    return true;
  };
  const unknown = (): void => {
    this.logTextBox.AppendText('Unknown f/w, aborting !' + '\r\n');
  };

  if (hashStr === SLIM_SECTOR_STOCK_A) {
    if (memcmp(digest, hash1, 16)) {
      unknown();
      return;
    }
    this.logTextBox.AppendText('Known f/w confirmed !' + '\r\n');
    memcpy(stock, sectorBuf, 0x1000);
    memcpy(online, sectorBuf, 0x1000);
    for (n = 0; n < 0x620; n++) online[n + 0x600] = online[n + 0x600]! ^ xorPad600_fw[n]!;
    await this.UnlockSlimDrive();
    if (!(await updateFlash())) return;
  } else if (hashStr === SLIM_SECTOR_MODDED_A) {
    if (memcmp(digest, hash1, 16)) {
      unknown();
      return;
    }
    this.logTextBox.AppendText('Modded sector detected !' + '\r\n');
    this.logTextBox.AppendText('Ready for on-line dump.' + '\r\n');
    memcpy(stock, sectorBuf, 0x1000);
    memcpy(online, sectorBuf, 0x1000);
    for (n = 0; n < 0x620; n++) stock[n + 0x600] = stock[n + 0x600]! ^ xorPad600_fw[n]!;
  } else if (hashStr === SLIM_SECTOR_STOCK_B) {
    if (memcmp(digest, hash4, 16)) {
      unknown();
      return;
    }
    this.logTextBox.AppendText('Known f/w confirmed !' + '\r\n');
    memcpy(stock, sectorBuf, 0x1000);
    memcpy(online, sectorBuf, 0x1000);
    for (n = 0; n < 80; n++) online[n + 0x810] = online[n + 0x810]! ^ xorPad810_ou[n]!;
    await this.UnlockSlimDrive();
    if (!(await updateFlash())) return;
  } else if (hashStr === SLIM_SECTOR_MODDED_B) {
    if (memcmp(digest, hash4, 16)) {
      unknown();
      return;
    }
    this.logTextBox.AppendText('Modded sector detected !' + '\r\n');
    this.logTextBox.AppendText('Ready for on-line dump.' + '\r\n');
    memcpy(stock, sectorBuf, 0x1000);
    memcpy(online, sectorBuf, 0x1000);
    for (n = 0; n < 80; n++) stock[n + 0x810] = stock[n + 0x810]! ^ xorPad810_ou[n]!;
  } else if (hashStr === SLIM_SECTOR_MODDED_C) {
    if (
      memcmp(digest, hash2, 16) !== 0 &&
      memcmp(digest, hash3, 16) !== 0 &&
      memcmp(digest, hash5, 16) !== 0 &&
      memcmp(digest, hash6, 16) !== 0
    ) {
      unknown();
      return;
    }
    this.logTextBox.AppendText('Modded sector detected !' + '\r\n');
    this.logTextBox.AppendText('Ready for on-line dump.' + '\r\n');
    memset(stock, 0xff, 0x1000);
    memcpy(online, sectorBuf, 0x1000);
  } else if (hashStr === SLIM_SECTOR_MODDED_D) {
    if (memcmp(digest, hash4, 16)) {
      unknown();
      return;
    }
    this.logTextBox.AppendText('Modded sector detected !' + '\r\n');
    this.logTextBox.AppendText('Ready for on-line dump.' + '\r\n');
    memset(stock, 0xff, 0x1000);
    memcpy(online, sectorBuf, 0x1000);
  } else if (hashStr === SLIM_SECTOR_BLANK) {
    this.logTextBox.AppendText('Blank 3E000 sector detected!' + '\r\n');
    if (
      memcmp(digest, hash2, 16) === 0 ||
      memcmp(digest, hash3, 16) === 0 ||
      memcmp(digest, hash5, 16) === 0 ||
      memcmp(digest, hash6, 16) === 0
    ) {
      this.logTextBox.AppendText('Known f/w confirmed !' + '\r\n');
      memset(stock, 0xff, 0x1000);
      memcpy(online, sectorBuf, 0x1000);
      memcpy(online.subarray(0x800), sector3EBlock1_y, 84);
      await this.SendIntroDeviceIdSlim();
      if (!(await updateFlash())) return;
    } else if (memcmp(digest, hash4, 16) === 0) {
      this.logTextBox.AppendText('Known f/w confirmed !' + '\r\n');
      memset(stock, 0xff, 0x1000);
      memcpy(online, sectorBuf, 0x1000);
      memcpy(online.subarray(0x800), sector3EBlock0, 84);
      await this.SendIntroDeviceIdSlim();
      if (!(await updateFlash())) return;
    } else {
      // (This one is spelled "Aborting", the others "aborting".)
      this.logTextBox.AppendText('Unknown f/w, Aborting !' + '\r\n');
      return;
    }
  }
  // No final else: a sector whose hash is none of these goes on with `stock` as it is (docs/PLAN.md: bug kept).

  if (!(await this.DumpSlimFlashBanks(stock))) {
    this.Cursor = Cursors.Arrow;
    return;
  }
  await this.SendSlimVendorIntro();
  this.logTextBox.AppendText('Restoring sector 0x3E000.' + '\r\n');
  if (!(await this.ClearSlimSpiStatus())) {
    await this.SaveLiteonDump();
    this.Cursor = Cursors.Arrow;
    return;
  }
  if (!(await this.EraseSlimSpiSector3E000())) {
    await this.SaveLiteonDump();
    this.Cursor = Cursors.Arrow;
    return;
  }
  if (!(await this.WriteSlimSpiSector3E000(stock))) {
    await this.SaveLiteonDump();
    this.Cursor = Cursors.Arrow;
    return;
  }
  await this.SendSlimVendorOutro();
  await waitForDrive(this);
  if ((await this.VerifyDriveKey(drvKey)) === 1) {
    this.Cursor = Cursors.WaitCursor;
    this.logTextBox.AppendText('\r\n' + 'Authorised !' + '\r\n');
  } else {
    this.logTextBox.AppendText('\r\n' + 'Authorisation Failed!' + '\r\n');
    await this.SaveLiteonDump();
    this.Cursor = Cursors.Arrow;
    return;
  }
  if (!(await readSecureSector(this, sectorBuf, block))) {
    await this.SaveLiteonDump();
    return;
  }
  this.logTextBox.AppendText('\r\n');
  for (n = 0; n < 0x1000; n++) {
    if (stock[n] !== sectorBuf[n]) {
      this.logTextBox.AppendText('Restore 0x3E000 failed !' + '\r\n');
      await this.SaveLiteonDump();
      return;
    }
  }
  this.logTextBox.AppendText('Restore 0x3E000 verified !' + '\r\n');
  await this.SaveLiteonDump();
  this.Cursor = Cursors.Arrow;
  await this.ApplySelectedPort();
};

// -----------------------------------------------------------------------------------------------------
// The write

Form1.prototype.WriteSlimFirmware = async function (this: Form1): Promise<void> {
  // WriteSlimFirmware
  const orig = new Uint8Array(0x1000);
  const patched = new Uint8Array(0x1000);
  const sector = new Uint8Array(0x1000);
  const block = new Uint8Array(16);
  let offset = 0;
  let i: number;

  if (this.flashNameLabel.Text === 'Unknown type') {
    this.logTextBox.AppendText('Unknown flash type Write aborted !' + '\r\n');
    return;
  }
  const st = (await this.GetPortStatus()) >>> 0;
  const status = '0x' + hexX(st);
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
  if (!this.isTargetSpoofed && !this.is0800FirmwareLoaded) {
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
  if (st !== 0x72) {
    this.logTextBox.AppendText('Invalid Status ' + status + '\r\n');
    await MessageBox.Show(
      'Drive returned Invalid Status!',
      'F/W Write',
      MessageBoxButtons.OK,
      MessageBoxIcon.Asterisk,
    );
    return;
  }
  this.logTextBox.AppendText('SPi flash found with Status 0x72' + '\r\n');
  const spiLock = await this.ReadSlimSpiStatus();
  if (spiLock === 0x8c) {
    this.logTextBox.AppendText('Spi is locked, Aborting!' + '\r\n');
    return;
  }
  if (spiLock === 0x8e) {
    this.logTextBox.AppendText('Spi is locked, Aborting!' + '\r\n');
    return;
  }
  if (target.type !== 5) {
    await MessageBox.Show(
      'Firmware in Target buffer is not Lite-On, write aborted',
      'F/W Write',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return;
  }
  const image = this.slotData[1]!.image;
  memcpy(sector, image.subarray(0x3e000), 0x1000);
  const hash = getHashFromBuffer(sector, 0x1000);
  // Each branch below that does not match returns without a word, as the original does.
  if (target.subtype === 1) {
    if (hash === SLIM_SECTOR_STOCK_A) {
      memcpy(orig, sector, 0x1000);
      memcpy(patched, sector, 0x1000);
      for (i = 0; i < 0x620; i++) patched[i + 0x600] = patched[i + 0x600]! ^ xorPad600_fw[i]!;
    } else return;
  } else if (target.subtype === 2 || target.subtype === 3 || target.subtype === 5) {
    if (hash === SLIM_SECTOR_BLANK) {
      memcpy(orig, sector, 0x1000);
      memcpy(patched, sector, 0x1000);
      memcpy(patched.subarray(0x800), sector3EBlock1_y, 84);
    } else return;
  } else if (target.subtype === 4) {
    if (hash === SLIM_SECTOR_BLANK) {
      memcpy(orig, sector, 0x1000);
      memcpy(patched, sector, 0x1000);
      memcpy(patched.subarray(0x800), sector3EBlock0, 84);
    } else if (hash === SLIM_SECTOR_STOCK_B) {
      memcpy(orig, sector, 0x1000);
      memcpy(patched, sector, 0x1000);
      for (i = 0; i < 80; i++) patched[i + 0x810] = patched[i + 0x810]! ^ xorPad810_ou[i]!;
    } else return;
  } else return;
  memcpy(image.subarray(0x3e000), patched, 0x1000);
  this.Cursor = Cursors.WaitCursor;
  if ((await this.EraseSlimSpiFlashChip()) === 0) {
    this.Cursor = Cursors.Arrow;
    memcpy(image.subarray(0x3e000), orig, 0x1000);
    return;
  }
  this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
  if ((await this.WriteSlimSpiFlashChip()) === 1) {
    this.Cursor = Cursors.Arrow;
    memcpy(image.subarray(0x3e000), orig, 0x1000);
    return;
  }
  await sleep(500);
  await this.SendSlimVendorOutro();
  await waitForDrive(this);
  this.logTextBox.AppendText('\r\n' + 'Flash Verification Test !');
  if ((await this.DumpSlimFlashBanks(patched)) === 0) {
    memcpy(image.subarray(0x3e000), orig, 0x1000);
    return;
  }
  const read = this.slotData[2]!.image;
  for (i = 0; i < 0x40000; i++) {
    if (read[i] !== image[i]) {
      this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
      memcpy(image.subarray(0x3e000), orig, 0x1000);
      return;
    }
  }
  this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
  this.ck3cpLine1 = 'Write verified !';
  this.ck3cpLine2 = 'OK';
  memcpy(image.subarray(0x3e000), orig, 0x1000);
  await this.SendSlimVendorIntro();
  this.logTextBox.AppendText('Restoring sector 0x3E000.' + '\r\n');
  if ((await this.ClearSlimSpiStatus()) === 0) return;
  if ((await this.EraseSlimSpiSector3E000()) === 0) return;
  if ((await this.WriteSlimSpiSector3E000(orig)) === 0) return;
  await this.SendSlimVendorOutro();
  await waitForDrive(this);
  if ((await this.VerifyDriveKey(target.key)) === 1) {
    this.Cursor = Cursors.WaitCursor;
    this.logTextBox.AppendText('\r\n' + 'Authorised !' + '\r\n');
  } else {
    this.logTextBox.AppendText('\r\n' + 'Authorisation Failed!' + '\r\n');
    this.logTextBox.AppendText('Restore Verify Failed !' + '\r\n');
    return;
  }
  await this.SendSecurePage24Command(0, 0, 0, block);
  for (let k = 16; k < 32; k++) {
    for (i = 0; i < 0x100; i += 16, offset += 16) {
      // The result is ignored, as in the original: a failed block leaves the previous one in `block`.
      await this.ReadDriveBlockSecure(0, k, i, block);
      memcpy(sector.subarray(offset), block, 16);
    }
    this.logTextBox.AppendText('.');
    await Application.DoEvents();
  }
  this.logTextBox.AppendText('\r\n');
  for (i = 0; i < 0x1000; i++) {
    if (orig[i] !== sector[i]) {
      this.logTextBox.AppendText('Restore Verify Failed !' + '\r\n');
      break;
    }
  }
  if (i === 0x1000) {
    this.logTextBox.AppendText('Restore verified OK !' + '\r\n');
    this.ck3cpLine1 = 'Restore verified !';
  }
  await this.ApplySelectedPort();
};
