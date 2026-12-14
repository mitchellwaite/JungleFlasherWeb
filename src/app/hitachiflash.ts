// The Hitachi tab's dump and flash (phase 7c, 7e, 7f): Form1.cpp's DumpHitachiFlash* and FlashHitachiSector*
// (Port I/O only), the dump's save (SaveAndLoadHitachiDump), the sector differences and the LT-Plus and stock
// auto-loads. Form1.h's and Form1.cpp's methods, added to Form1 by module augmentation, as in benq.ts.
// RunHitachiOperation (wave 2) calls them.
//
// What a browser changes, as in benq.ts and samsung.ts:
// - Not ported (docs/PLAN.md decision 5, "Not ported"): the *WinApi twins, the RamPoke and ModeSelect Port I/O
//   functions (disabled in Port I/O in the original too), LoadHitachiDumpToTarget (no callers), ListCdDvdDrives
//   and the drive letters.
// - The CBT hook lines around each MessageBox::Show (SetWindowsHookEx / UnhookWindowsHookEx) are dropped.
// - The `firmware` folder next to JungleFlasher.exe, where the auto-loads read, is the `firmware` folder in the
//   working folder (docs/PLAN.md section 4c), found without regard to case as Windows does (the images are
//   called `LTPlus-79-4C30-3.0.bin` and `LTPlus-79-4c30-3.0.bin` by different sources).
// - The save dialog is the browser's save picker (files.ts): where the original logs the dialog's FileName (a
//   full path) the log has the picked file's name, the only part a page is given.
// - The dumps' local `image` (0x40000 bytes on the stack) is uninitialised beyond what was read (docs/PLAN.md,
//   "Bugs in the original", 17): here it is zero-filled, as is the `code` buffer when the revision is not one of
//   the five. A dump that reads more than 0x40000 bytes overruns the stack in the original; here it is cut off.
// - sectors[] holds the addresses as unsigned numbers (0x9003E000), the original's `int`s as 32 bits.
// - The Find*SectorDiffs are async: they end with Application::DoEvents().

import { AtaContext, AtapiDataIn, AtapiDataOut, AtapiNonData, InitAtaContext, type Ref } from '../ata/ata';
import { getHashFromBuffer } from '../crypto/md5';
import {
  Application,
  Cursors,
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import {
  hitachiFlashCode1_y,
  hitachiFlashCode2_ei,
  hitachiFlashHeader_v,
  hitachiRead32_n,
  hitachiRead36_i,
  hitachiRead47_p,
  hitachiRead59_w,
  hitachiRead79,
} from '../generated/data/form1_data';
import { FormatHexString } from '../firmware/format';
import { fileExists, saveFileDialog, writeFileHandle, writeFileInFolder } from './files';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';
import './firmware';
import './ports';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    DumpHitachiFlash(start: number, count: number, size: number, dotEvery: number): Promise<number>;
    DumpHitachiFlashClassicPortIo(
      start: number,
      count: number,
      size: number,
      dotEvery: number,
    ): Promise<number>;
    DumpHitachiFlashRamUploadPortIo(
      start: number,
      count: number,
      size: number,
      dotEvery: number,
    ): Promise<number>;
    FlashHitachiSector(image: Uint8Array, addr: number, len: number): Promise<number>;
    FlashHitachiSectorRamUploadPortIo(image: Uint8Array, addr: number, len: number): Promise<number>;
    LoadHitachiDumpToSource(): Promise<void>;
    SaveAndLoadHitachiDump(slot: number): Promise<void>;
    AutoLoadLtPlusFirmware(revChecksum: number, checksum: number): Promise<number>;
    AutoLoadStockFirmware(revChecksum: number): Promise<number>;
    FindLtPlusSectorDiffs(dump: Uint8Array, target: Uint8Array, sectors: number[]): Promise<number>;
    FindAllSectorDiffs(dump: Uint8Array, target: Uint8Array, sectors: number[]): Promise<number>;
    FindRestoreSectorDiffs(dump: Uint8Array, target: Uint8Array, sectors: number[]): Promise<number>;
    FindFreeFlashSectorDiffs(dump: Uint8Array, target: Uint8Array, sectors: number[]): Promise<number>;
    SectorDiffers(dump: Uint8Array, target: Uint8Array, offset: number): number;
  }
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected (the original reads outside the list) an empty channel. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

function ch(c: string): number {
  return c.charCodeAt(0);
}

/** E7 'HIT' <sub> <sub2>: the 12-byte CDB every Hitachi vendor command starts with. */
function hitCdb(sub: number, sub2: number): Uint8Array {
  const cdb = new Uint8Array(12);
  cdb[0] = 0xe7;
  cdb[1] = ch('H');
  cdb[2] = ch('I');
  cdb[3] = ch('T');
  cdb[4] = sub;
  cdb[5] = sub2;
  return cdb;
}

/** The read routine for the revision (the original leaves `code` uninitialised for any other: zeros here). */
function readRoutine(revision: number): Uint8Array {
  const code = new Uint8Array(0x180);
  if (revision === 79) code.set(hitachiRead79.subarray(0, 0x180));
  else if (revision === 59) code.set(hitachiRead59_w.subarray(0, 0x180));
  else if (revision === 47) code.set(hitachiRead47_p.subarray(0, 0x180));
  else if (revision === 36) code.set(hitachiRead36_i.subarray(0, 0x180));
  else if (revision === 32) code.set(hitachiRead32_n.subarray(0, 0x180));
  return code;
}

/** memcpy(image + n * size, data, size), cut off at the end of the 0x40000-byte image. */
function copyBlock(image: Uint8Array, at: number, data: Uint8Array, size: number): void {
  if (at >= image.length) return;
  image.set(data.subarray(0, Math.min(size, image.length - at)), at);
}

// -----------------------------------------------------------------------------------------------------
// The dump

Form1.prototype.DumpHitachiFlash = async function (
  this: Form1,
  start: number,
  count: number,
  size: number,
  dotEvery: number,
): Promise<number> {
  // DumpHitachiFlash. Transfer method 0 (Classic) matches no branch and falls to `else return 1`:
  // RunHitachiOperation calls DumpHitachiFlashClassicPortIo directly.
  if (this.hitachiTransferMethod === 1 && this.hitachiAccessMethod === 0) {
    // Not ported: DumpHitachiFlashRamUploadWinApi (decision 5).
    return 1;
  } else if (this.hitachiTransferMethod === 2 && this.hitachiAccessMethod === 0) {
    // Not ported: DumpHitachiFlashModeSelectWinApi (decision 5).
    return 1;
  } else if (this.hitachiTransferMethod === 3 && this.hitachiAccessMethod === 0) {
    // Not ported: DumpHitachiFlashRamPokeWinApi (decision 5).
    return 1;
  } else if (this.hitachiTransferMethod === 1 && this.hitachiAccessMethod === 1) {
    if (await this.DumpHitachiFlashRamUploadPortIo(start, count, size, dotEvery)) return 1;
  } else if (this.hitachiTransferMethod === 2 && this.hitachiAccessMethod === 1) {
    // Not ported: DumpHitachiFlashModeSelectPortIo (Mode Select is disabled in Port I/O). It would succeed
    // without reading anything; this returns the failure the caller can act on.
    return 1;
  } else if (this.hitachiTransferMethod === 3 && this.hitachiAccessMethod === 1) {
    // Not ported: DumpHitachiFlashRamPokePortIo (Ram Poke is disabled in Port I/O); see above.
    return 1;
  } else return 1;
  return 0;
};

Form1.prototype.DumpHitachiFlashClassicPortIo = async function (
  this: Form1,
  start: number,
  count: number,
  size: number,
  dotEvery: number,
): Promise<number> {
  // DumpHitachiFlashClassicPortIo
  const image = new Uint8Array(0x40000);
  const data = new Uint8Array(0x8000);
  const done: Ref = { value: 0 };
  const ctx = new AtaContext();

  // Bug 18 (docs/PLAN.md, "Bugs in the original"): with no ports this returns 0, "success", as the original does.
  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  let n = 0;
  this.Cursor = Cursors.WaitCursor;
  InitAtaContext(ctx, port, 0, 1, 10000);
  for (let i = start; i < start + count; i++) {
    data.fill(0);
    const cdb = hitCdb(1, 0); // E7 'HIT' 01: read drive memory
    const at = Math.imul(i, size) >>> 0;
    cdb[6] = (at & 0xff000000) >>> 24;
    cdb[7] = (at & 0xff0000) >>> 16;
    cdb[8] = (at & 0xff00) >>> 8;
    cdb[9] = at & 0xff;
    cdb[10] = (size & 0xff00) >>> 8;
    cdb[11] = size & 0xff;
    if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, size, 1, ctx)) {
      this.logTextBox.AppendText('Classic Dump Failed' + '\r\n');
      this.Cursor = Cursors.Arrow;
      return 1;
    }
    copyBlock(image, n * size, data, size);
    n++;
    const dot = i % dotEvery;
    if (!dot) {
      this.logTextBox.AppendText('.');
      await Application.DoEvents();
    }
  }
  this.Cursor = Cursors.Arrow;
  this.slotData[2]!.image.set(image);
  return 0;
};

Form1.prototype.DumpHitachiFlashRamUploadPortIo = async function (
  this: Form1,
  start: number,
  count: number,
  size: number,
  dotEvery: number,
): Promise<number> {
  // DumpHitachiFlashRamUploadPortIo
  const image = new Uint8Array(0x40000);
  const data = new Uint8Array(0x8000);
  const done: Ref = { value: 0 };
  const ctx = new AtaContext();

  // Bug 18: with no ports this returns 0, "success", as the original does.
  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  const code = readRoutine(this.hitachiRevision);
  const view = new DataView(code.buffer);
  let n = 0;
  this.Cursor = Cursors.WaitCursor;
  let len = 0x180; // the whole routine first, then only its first 20 bytes
  InitAtaContext(ctx, port, 0, 1, 10000);
  for (let i = start; i < start + count; i++) {
    view.setUint32(2, size >>> 0, true);
    view.setUint32(11, Math.imul(i, size) >>> 0, true);
    let sum = 0;
    for (let k = 0; k < len - 2; k++) sum += code[k]!;
    sum = (0x10000 - (sum & 0xffff)) >>> 0;
    code[len - 2] = sum & 0xff;
    code[len - 1] = (sum & 0xff00) >>> 8;
    let cdb = hitCdb(0x3b, 6); // E7 'HIT' 3B 06: upload to RAM
    cdb[10] = (len & 0xff00) >>> 8;
    cdb[11] = len & 0xff;
    if (await AtapiDataOut(cdb, 12, dev, 0x200, code, done, len, 1, ctx)) {
      this.logTextBox.AppendText('Ram Upload - Upload Failed' + '\r\n');
      this.Cursor = Cursors.Arrow;
      return 1;
    }
    cdb = hitCdb(0x3b, 7); // E7 'HIT' 3B 07: execute it
    cdb[11] = 1;
    data.fill(0);
    if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, size, 1, ctx)) {
      this.logTextBox.AppendText('Ram Upload - Execute Failed' + '\r\n');
      this.Cursor = Cursors.Arrow;
      return 1;
    }
    len = 20;
    copyBlock(image, n * size, data, size);
    n++;
    const dot = i % dotEvery;
    if (!dot) {
      this.logTextBox.AppendText('.');
      await Application.DoEvents();
    }
  }
  this.Cursor = Cursors.Arrow;
  this.slotData[2]!.image.set(image);
  return 0;
};

// -----------------------------------------------------------------------------------------------------
// The flash

Form1.prototype.FlashHitachiSector = async function (
  this: Form1,
  image: Uint8Array,
  addr: number,
  len: number,
): Promise<number> {
  // FlashHitachiSector
  if (this.hitachiTransferMethod === 1 && this.hitachiAccessMethod === 0) {
    // Not ported: FlashHitachiSectorRamUploadWinApi (decision 5).
    return 1;
  } else if (this.hitachiTransferMethod === 2 && this.hitachiAccessMethod === 0) {
    // Not ported: FlashHitachiSectorRamPokeWinApi (decision 5).
    return 1;
  } else if (this.hitachiTransferMethod === 3 && this.hitachiAccessMethod === 0) {
    // Not ported: FlashHitachiSectorModeSelectWinApi (decision 5).
    return 1;
  } else if (this.hitachiTransferMethod === 1 && this.hitachiAccessMethod === 1) {
    if (await this.FlashHitachiSectorRamUploadPortIo(image, addr, len)) return 1;
  } else if (this.hitachiTransferMethod === 2 && this.hitachiAccessMethod === 1) {
    // Not ported: FlashHitachiSectorRamPokePortIo (disabled in Port I/O); it would succeed without flashing
    // anything, this returns the failure the caller can act on.
    return 1;
  } else if (this.hitachiTransferMethod === 3 && this.hitachiAccessMethod === 1) {
    // Not ported: FlashHitachiSectorModeSelectPortIo (disabled in Port I/O); see above.
    return 1;
  } else return 1;
  return 0;
};

Form1.prototype.FlashHitachiSectorRamUploadPortIo = async function (
  this: Form1,
  image: Uint8Array,
  addr: number,
  len: number,
): Promise<number> {
  // FlashHitachiSectorRamUploadPortIo
  const done: Ref = { value: 0 };
  const ctx = new AtaContext();

  // Bug 18: with no ports this returns 0, "success", as the original does.
  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  let dev: number;
  if (channel.drive === 0xa0) dev = 0;
  else dev = 0x10;
  addr >>>= 0;
  const addrBytes = new Uint8Array(4);
  addrBytes[3] = addr & 0xff;
  addrBytes[2] = (addr & 0xff00) >>> 8;
  addrBytes[1] = (addr & 0xff0000) >>> 16;
  addrBytes[0] = (addr & 0xff000000) >>> 24;
  this.logTextBox.AppendText('Flashing Sector' + ' ' + FormatHexString(addrBytes, 4, 0) + '\r\n');
  let total = len + 0x888; // header, two code blocks, the sector and a checksum, rounded up to 4
  if (total & 3) total = total + (4 - (total & 3));
  const buf = new Uint8Array(total);
  // The original swaps addr and len here on a big-endian host (`*(unsigned char*)&test == 0`), never true on
  // x86 (or in a browser): dropped.
  // Bug 17 (docs/PLAN.md, "Bugs in the original"): the original patches hitachiFlashHeader_v in place; the
  // fields are the same on every call, so patching a copy is the same behaviour.
  const header = new Uint8Array(hitachiFlashHeader_v);
  const hv = new DataView(header.buffer);
  hv.setUint32(8, addr, true);
  hv.setUint32(30, addr, true);
  hv.setUint32(48, len >>> 0, true);
  if (this.hitachiRevision === 79) header[64] = 0xf1;
  else if (this.hitachiRevision === 59) header[64] = 0xdd;
  else if (this.hitachiRevision === 47) header[64] = 0xd9;
  else if (this.hitachiRevision === 36) header[64] = 0xd1;
  else if (this.hitachiRevision === 32) header[64] = 0xd5;
  buf.set(header.subarray(0, 74), 0);
  buf.set(hitachiFlashCode1_y.subarray(0, 0x470), 74);
  buf.set(hitachiFlashCode2_ei.subarray(0, 0x3cc), 0x4ba);
  const from = (addr - 0x90000000) >>> 0;
  buf.set(image.subarray(from, from + len), 0x886);
  let sum = 0;
  for (let i = 0; i < total - 2; i++) sum += buf[i]!;
  sum = (0x10000 - (sum & 0xffff)) >>> 0;
  buf[total - 2] = sum & 0xff;
  buf[total - 1] = (sum & 0xff00) >>> 8;
  this.Cursor = Cursors.WaitCursor;
  InitAtaContext(ctx, port, 0, 1, 10000);
  let cdb = hitCdb(0x3b, 6); // E7 'HIT' 3B 06: upload to RAM
  cdb[10] = (total & 0xff00) >>> 8;
  cdb[11] = total & 0xff;
  if (await AtapiDataOut(cdb, 12, dev, 0x200, buf, done, total, 1, ctx)) {
    this.logTextBox.AppendText('Ram Upload Dump Failed' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return 1;
  }
  cdb = hitCdb(0x3b, 7); // E7 'HIT' 3B 07: execute it
  cdb[11] = 1;
  if (await AtapiNonData(cdb, 12, dev, 1, ctx)) {
    this.logTextBox.AppendText('Flash Code Execute Failed!' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return 1;
  }
  this.Cursor = Cursors.Arrow;
  return 0;
};

// -----------------------------------------------------------------------------------------------------
// The dump's save

Form1.prototype.LoadHitachiDumpToSource = async function (this: Form1): Promise<void> {
  // LoadHitachiDumpToSource
  await this.SaveAndLoadHitachiDump(0);
  this.logTextBox.AppendText('Loading Hitachi Dump to Source Buffer' + '\r\n');
};

Form1.prototype.SaveAndLoadHitachiDump = async function (this: Form1, slot: number): Promise<void> {
  // SaveAndLoadHitachiDump
  const image = this.slotData[2]!.image;
  if (this.hasBackupFolder) {
    let name = 'Hit-OFW.bin';
    let path = this.workingFolderPath + '\\' + name;
    for (let n = 1; n < 10; n++) {
      if (!(await fileExists(this.workingFolder, name))) {
        if (await writeFileInFolder(this.workingFolder, name, image.subarray(0, 0x40000))) {
          this.logTextBox.AppendText('\r\n' + 'Hitachi-On Dump file saved to ' + path + '\r\n');
          // Bug 18 (docs/PLAN.md, "Bugs in the original"): the slot is ignored here, the buffer goes to the Source.
          await this.LoadFirmwareBuffer(path, 0, image);
          return;
        }
      } else {
        name = 'Hit-OFW_' + String(n) + '.bin';
        path = this.workingFolderPath + '\\' + name;
      }
    }
  }
  const handle = await saveFileDialog({
    filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*',
    fileName: 'Hit-OFW.bin',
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
    this.logTextBox.AppendText('\r\n' + 'Hitachi Dump file saved to ' + fileName + '\r\n');
    await this.LoadFirmwareBuffer(fileName, slot, image);
  } else await this.LoadFirmwareBuffer('', slot, image);
};

// -----------------------------------------------------------------------------------------------------
// The auto-loads

/**
 * [revision checksum, stored (master) checksum, the log line, the revision the "Non-Stock" box names, the file,
 * its MD5]: AutoLoadLtPlusFirmware's 15 stock pairs. The box's revision is the original's text, wrong for 0x673151C9
 * (0036, the drive is 0040) and 0xFC84038C (0040, the drive is 0046): bug 18.
 */
const LT_PLUS: readonly (readonly [number, number, string, string, string, string])[] = [
  [
    0x2f0d9d76,
    0xc78d10d,
    'Drive is Stock, rev 0032',
    '0032',
    'LTPlus-32-2.0.bin',
    'b0967f0c91d94983bdc491b584376164',
  ],
  [
    0x1f90d17e,
    0x101594d5,
    'Drive is Stock, rev 0036',
    '0036',
    'LTPlus-36-2.0.bin',
    'a7417f533673b4378d5899aa2703f80e',
  ],
  [
    0x673151c9,
    0x21a5cf5e,
    'Drive is Stock, rev 0040',
    '0036',
    'LTPlus-40-2.0.bin',
    'dbc02297fe8416c10d722e8febef3529',
  ],
  [
    0xfc84038c,
    0xdf4b94ec,
    'Drive is Stock, rev 0046',
    '0040',
    'LTPlus-46-2.0.bin',
    '7b4277d66791adefca382dda7776c3fb',
  ],
  [
    0x10c5fd1,
    0x33681cb6,
    'Drive is Stock, rev 0047',
    '0047',
    'LTPlus-47-2.0.bin',
    'd0aa72da4a0663ba90dcd464ba70417f',
  ],
  [
    0xb2ce9a7e,
    0x7f153102,
    'Drive is Stock, rev 0058',
    '0058',
    'LTPlus-58-2.0.bin',
    '3a5b12f9570dea10d5fcceab8f866777',
  ],
  [
    0xf14e0c6,
    0x671788b9,
    'Drive is Stock, rev 0059',
    '0059',
    'LTPlus-59-2.0.bin',
    'eddd064142a0fc770bc6077e49de9791',
  ],
  [
    0x2df679d5,
    0xda7f6caa,
    'Drive is Stock, rev 0078',
    '0078',
    'LTPlus-78-4b00-3.0.bin',
    '8def3de4f7b43c49d5e2c70bbd7ca02f',
  ],
  [
    0x9fc72e42,
    0x16345fb6,
    'Drive is Stock, rev 0078',
    '0078',
    'LTPlus-78-4c30-3.0.bin',
    '234f01b84a4c1114082e94ebacf856d5',
  ],
  [
    0xc098682c,
    0x252bd54a,
    'Drive is Stock, rev 0078',
    '0078',
    'LTPlus-78-4d20-3.0.bin',
    '56633315e7ad292781dde92b9502682c',
  ],
  [
    0x5857b477,
    0x6d957603,
    'Drive is Stock, rev 0078',
    '0078',
    'LTPlus-78-4e10-3.0.bin',
    '5851cf7254417842aa99e8fbdf741a29',
  ],
  [
    0xa068c006,
    0x657c07e1,
    'Drive is Stock, rev 0079',
    '0079',
    'LTPlus-79-4b00-3.0.bin',
    'ca7d8743b2574f99121791ee3e09d3ed',
  ],
  [
    0x30579292,
    0x2688ed20,
    'LTPlus is Stock, rev 0079',
    '0079',
    'LTPlus-79-4c30-3.0.bin',
    'ba28a150680f636fbde8e493def1a51c',
  ],
  [
    0x3c24a460,
    0xac7f040c,
    'Drive is Stock, rev 0079',
    '0079',
    'LTPlus-79-4d20-3.0.bin',
    'a10b48a812341119e1b7b926151ce3d1',
  ],
  [
    0xcac9faa7,
    0x34d6c96,
    'Drive is Stock, rev 0079',
    '0079',
    'LTPlus-79-4e10-3.0.bin',
    'f746451ff81bbf8546449223f9e88a10',
  ],
];

/** [revision checksum, the log line, the file, its MD5]: AutoLoadStockFirmware's 15 revisions. */
const STOCK: readonly (readonly [number, string, string, string])[] = [
  [0x2f0d9d76, 'Drive is rev 0032', 'orig32.bin', '058074454a168a18129d44c4b504ae51'],
  [0x1f90d17e, 'Drive is rev 0036', 'orig36.bin', '0de3e5f4a183ccad27b88c484770511e'],
  [0x673151c9, 'Drive is rev 0040', 'orig40.bin', 'c7ed7f4594262037abfc1dafd2319e02'],
  [0xfc84038c, 'Drive is rev 0046', 'orig46.bin', '8d6a1b95ca4ec5862be291446264aae7'],
  [0x010c5fd1, 'Drive is rev 0047', 'orig47.bin', 'a784664c1e38cb928014c60aa0ddbf9e'],
  [0xb2ce9a7e, 'Drive is rev 0058', 'orig58.bin', '6c4fb9606c3594e061b09cb90629c149'],
  [0x0f14e0c6, 'Drive is rev 0059', 'orig59.bin', '8788995e164450f026f7bc0ac828e353'],
  [0x2df679d5, 'Drive is rev 0078-4B00', 'orig78-4b00.bin', '8b77fdc3478e8491da7b84a5225fd5d3'],
  [0x9fc72e42, 'Drive is rev 0078-4C30', 'orig78-4c30.bin', '35cf4723847cdcb3e0fec8ec983058b5'],
  [0xc098682c, 'Drive is rev 0078-4D20', 'orig78-4d20.bin', 'ec14386c45bcb8f2915a122c0b84ca73'],
  [0x5857b477, 'Drive is rev 0078-4E10', 'orig78-4e10.bin', '7446249cfbd63642632e2481e0dc7b7d'],
  [0xa068c006, 'Drive is rev 0079-4B00', 'orig79-4b00.bin', 'bb08e540dcabb44cb15551d10e6a4b03'],
  [0x30579292, 'Drive is rev 0079-4C30', 'orig79-4c30.bin', '53f8bb9c57b2e1f3d643adfe6fa3ff30'],
  [0x3c24a460, 'Drive is rev 0079-4D20', 'orig79-4d20.bin', 'df7bcaa6c29063e3da95800d7694d5d9'],
  [0xcac9faa7, 'Drive is rev 0079-4E10', 'orig79-4e10.bin', 'a61fa8b34dfe21531d1428346d68149d'],
];

/**
 * firmware\<name> in the working folder: fopen's file, found without regard to case (a Windows path's rule).
 * Null where fopen would fail.
 */
async function openFirmwareFile(form: Form1, name: string): Promise<File | null> {
  if (!form.workingFolder) return null;
  let folder: FileSystemDirectoryHandle;
  try {
    folder = await form.workingFolder.getDirectoryHandle('firmware');
  } catch {
    return null;
  }
  try {
    return await (await folder.getFileHandle(name)).getFile();
  } catch {
    // Not there by that name: look for the same name in another case.
  }
  try {
    for await (const [entry, handle] of folder.entries()) {
      if (handle.kind === 'file' && entry.toLowerCase() === name.toLowerCase())
        return await (handle as FileSystemFileHandle).getFile();
    }
  } catch {
    // A folder that can't be listed has nothing more to offer.
  }
  return null;
}

/** md5.getHashFromFile: the lowercase hex MD5 of the whole file. */
async function hashFromFile(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return getHashFromBuffer(bytes, bytes.length);
}

Form1.prototype.AutoLoadLtPlusFirmware = async function (
  this: Form1,
  revChecksum: number,
  checksum: number,
): Promise<number> {
  // AutoLoadLtPlusFirmware: the original reads firmware\<name> next to JungleFlasher.exe; here it is the `firmware`
  // folder in the working folder. Its 15 `if` pairs and 15 "Non-Stock" boxes are the table LT_PLUS.
  revChecksum >>>= 0;
  checksum >>>= 0;
  const row = LT_PLUS.find((r) => r[0] === revChecksum);
  if (!row) return 1;
  if (row[1] !== checksum) {
    await MessageBox.Show(
      'Drive is Non-Stock rev ' +
        row[3] +
        ' But Master Checksum is not Set' +
        '\n' +
        'Use Fix Checksum to set Master Checksum, then' +
        '\n' +
        'Use Restore Firmware to Restore to Stock!',
      'Non-Stock f/w',
      MessageBoxButtons.OK,
      MessageBoxIcon.Asterisk,
    );
    return 1;
  }
  this.logTextBox.AppendText('\r\n' + row[2] + '\r\n');
  const path = (this.workingFolder ? this.workingFolderPath + '\\' : '') + 'firmware\\' + row[4];
  const file = await openFirmwareFile(this, row[4]);
  if (!file) {
    await MessageBox.Show("Can't open file" + ' ' + path, 'Auto-Load LT-Plus', MessageBoxButtons.OK);
    return 1;
  }
  if ((await hashFromFile(file)) !== row[5]) {
    await MessageBox.Show('LT-Plus file failed MD5 hash check!', 'Flash LT-Plus', MessageBoxButtons.OK);
    return 1;
  }
  this.logTextBox.AppendText('Auto-');
  await this.LoadFirmwareFile(file, 1);
  return 0;
};

Form1.prototype.AutoLoadStockFirmware = async function (this: Form1, revChecksum: number): Promise<number> {
  // AutoLoadStockFirmware: the `firmware` folder in the working folder, as AutoLoadLtPlusFirmware.
  revChecksum >>>= 0;
  const row = STOCK.find((r) => r[0] === revChecksum);
  if (!row) {
    this.logTextBox.AppendText('\r\n' + 'Drive rev undetermined, Aborting!' + '\r\n');
    return 1;
  }
  this.logTextBox.AppendText('\r\n' + row[1] + '\r\n');
  const path = (this.workingFolder ? this.workingFolderPath + '\\' : '') + 'firmware\\' + row[2];
  const file = await openFirmwareFile(this, row[2]);
  if (!file) {
    await MessageBox.Show("Can't open file" + ' ' + path, 'Auto-Load Stock f/w', MessageBoxButtons.OK);
    return 1;
  }
  if ((await hashFromFile(file)) !== row[3]) {
    await MessageBox.Show('Orig bin file failed MD5 hash check!', 'Restore Firmware', MessageBoxButtons.OK);
    return 1;
  }
  this.logTextBox.AppendText('Auto-');
  await this.LoadFirmwareFile(file, 1);
  return 0;
};

// -----------------------------------------------------------------------------------------------------
// The sector differences

/** The tail every Find*SectorDiffs shares: the count line and the sector list box. */
function listSectors(form: Form1, sectors: number[], count: number): void {
  form.logTextBox.AppendText(String(count) + ' Sector Differences Found' + '\r\n');
  const addr = new Uint8Array(4);
  for (let i = 0; i < count; i++) {
    const s = sectors[i]! >>> 0;
    addr[3] = s & 0xff;
    addr[2] = (s & 0xff00) >>> 8;
    addr[1] = (s & 0xff0000) >>> 16;
    addr[0] = (s & 0xff000000) >>> 24;
    form.sectorListBox.Items.Add(form.BytesToHexString(addr, 4, 0));
  }
}

Form1.prototype.FindLtPlusSectorDiffs = async function (
  this: Form1,
  dump: Uint8Array,
  target: Uint8Array,
  sectors: number[],
): Promise<number> {
  // FindLtPlusSectorDiffs: sector 0x3E000 first, then the others but 0x4000 (the key sector) and 0x3E000.
  let count = 0;
  this.sectorListBox.Items.Clear();
  if (this.SectorDiffers(dump, target, 0x3e000)) {
    sectors[count] = 0x9003e000;
    count++;
  }
  for (let i = 0; i < 0x40000; i += 0x1000) {
    if (i === 0x4000 || i === 0x3e000) continue;
    if (this.SectorDiffers(dump, target, i)) {
      sectors[count] = i + 0x90000000;
      count++;
    }
  }
  listSectors(this, sectors, count);
  await Application.DoEvents();
  return count;
};

Form1.prototype.FindAllSectorDiffs = async function (
  this: Form1,
  dump: Uint8Array,
  target: Uint8Array,
  sectors: number[],
): Promise<number> {
  // FindAllSectorDiffs
  let count = 0;
  this.sectorListBox.Items.Clear();
  for (let i = 0; i < 0x40000; i += 0x1000) {
    if (this.SectorDiffers(dump, target, i)) {
      sectors[count] = i + 0x90000000;
      count++;
    }
  }
  listSectors(this, sectors, count);
  await Application.DoEvents();
  return count;
};

Form1.prototype.FindRestoreSectorDiffs = async function (
  this: Form1,
  dump: Uint8Array,
  target: Uint8Array,
  sectors: number[],
): Promise<number> {
  // FindRestoreSectorDiffs: from 0x6000 but 0x1D000, 0x24000, 0x25000 and 0x3F000; then 0x3000, 0x1D000, 0x24000,
  // 0x25000, 0x3F000 and 0x5000, in that order.
  let count = 0;
  this.sectorListBox.Items.Clear();
  for (let i = 0x6000; i < 0x40000; i += 0x1000) {
    if (i === 0x1d000 || i === 0x24000 || i === 0x25000 || i === 0x3f000) continue;
    if (this.SectorDiffers(dump, target, i)) {
      sectors[count] = i + 0x90000000;
      count++;
    }
  }
  for (const at of [0x3000, 0x1d000, 0x24000, 0x25000, 0x3f000, 0x5000]) {
    if (this.SectorDiffers(dump, target, at)) {
      sectors[count] = at + 0x90000000;
      count++;
    }
  }
  listSectors(this, sectors, count);
  await Application.DoEvents();
  return count;
};

Form1.prototype.FindFreeFlashSectorDiffs = async function (
  this: Form1,
  dump: Uint8Array,
  target: Uint8Array,
  sectors: number[],
): Promise<number> {
  // FindFreeFlashSectorDiffs: a differing key sector (0x4000) is listed only if the user says so.
  let count = 0;
  this.sectorListBox.Items.Clear();
  for (let i = 0; i < 0x40000; i += 0x1000) {
    if (i === 0x4000) {
      if (this.SectorDiffers(dump, target, i)) {
        const answer = await MessageBox.Show(
          'Key Sector shows differences, Do you want to sector 0x90004000 in the list for flashing?',
          'Free Flash Firmware',
          MessageBoxButtons.YesNo,
          MessageBoxIcon.Question,
          MessageBoxDefaultButton.Button2,
        );
        if (answer === DialogResult.Yes) {
          sectors[count] = i + 0x90000000;
          count++;
        }
      }
      continue;
    }
    if (this.SectorDiffers(dump, target, i)) {
      sectors[count] = i + 0x90000000;
      count++;
    }
  }
  listSectors(this, sectors, count);
  await Application.DoEvents();
  return count;
};

Form1.prototype.SectorDiffers = function (
  this: Form1,
  dump: Uint8Array,
  target: Uint8Array,
  offset: number,
): number {
  // SectorDiffers: 0x1000 bytes at `offset`
  for (let i = 0; i < 0x1000; i++) {
    if (dump[offset + i] !== target[offset + i]) return 1;
  }
  return 0;
};
