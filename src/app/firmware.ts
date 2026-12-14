// The FirmwareTool 32 tab: opening, parsing, showing, spoofing and saving firmware images (phase 4c; the BenQ images
// and the Dump Drive button, phase 5). Methods are added to Form1 (form1.ts) by module augmentation, as in ports.ts.
//
// What a browser changes:
// - LoadFirmwareFile takes the File the picker or a drop gave (the original takes its path), and the file's name
//   stands in for its path wherever the original logs or stores one (slot.filePath, the path boxes, the log).
//   ReadFirmwareImageFile takes the file's bytes, which LoadFirmwareFile has already read to hash them.
// - Dropped: the CBT hook (SetWindowsHookEx/UnhookWindowsHookEx) that centres each message box;
//   Marshal::StringToHGlobalAnsi, GetLongPathName and Path::GetFullPath (a path is only needed to open the
//   file), and the "Memcpy failed" paths around them, which a copy of a string into a char array can't reach.
// - The save dialogs are the browser's save picker (files.ts): where the original logs the dialog's FileName (a
//   full path) the log has the picked file's name, the only part a page is given. Cancel is a null handle.
// - The firmware folder AutoLoadLtPlusTarget reads is the `firmware` folder in the working folder, as
//   docs/PLAN.md section 4c and decision 7 say, not the one next to JungleFlasher.exe.
//
// The drive's key is shown and logged as the original does ("Drive key @ ..."); nothing here prints it
// anywhere else.

import { DialogResult, MessageBoxButtons, MessageBoxDefaultButton, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { getDigestFromBuffer, getHashFromBuffer } from '../crypto/md5';
import { FreeKey } from '../dialogs/freeKey';
import { FormatAsciiText, FormatAsciiText32, FormatHexDump } from '../firmware/format';
import { DecryptHitachiFirmware, EncryptHitachiFirmware } from '../crypto/hitachi';
import { HITACHI_MODELS } from '../firmware/hitachi';
import { GENUINE_FIRMWARE } from '../firmware/genuine';
import { findLtPlusFile, ltPlusImageFor } from '../firmware/ltplus';
import { DecodeLtuKey, EncodeLtuKey } from '../firmware/ltu';
import { memcmp, memcpy, memset } from '../firmware/mem';
import { GetFileName } from '../firmware/path';
import { cString, FIRMWARE_IMAGE_SIZE, setCString, type FirmwareSlot } from '../firmware/slot';
import {
  fwSig0225,
  fwSig0251_bd,
  fwSig0272_dg,
  fwSig0401_v,
  fwSig1071_je,
  fwSig7485_fb,
  fwSig8385_ms,
  fwSig8385b_sm,
  fwSig9302,
  fwSig9302b_am,
  fwSig9345_a,
  fwSig9504_c,
  id0225_fy,
  id0251_ql,
  id0272,
  id0401,
  id1071_aw,
  id1175_bq,
  id1532_bg,
  id7485_aa,
  id8385_o,
  id9345_hw,
  id9504_gy,
  idDl10n0500_h,
  idDl10n0502_b,
  idGdr0032_j,
  idGdr0036_w,
  idGdr0040_is,
  idGdr0046_fl,
  idGdr0047_k,
  idGdr0058_aj,
  idGdr0059_r,
  idGdr0078_i,
  idGdr0079_m,
  idMs25_ks,
  idMs28_r,
  idSata6243_by,
  idVad6038_n,
  inq0225_m,
  inq0251_cf,
  inq0272_x,
  inq0401_f,
  inq1071,
  inq1175_am,
  inq1532_c,
  inq7485_l,
  inq8385_cd,
  inq9345,
  inq9504_w,
  inqDl10n0500_as,
  inqDl10n0502,
  inqGdr0032_ev,
  inqGdr0036_ay,
  inqGdr0040_b,
  inqGdr0046_j,
  inqGdr0047_t,
  inqGdr0058_bm,
  inqGdr0059,
  inqGdr0078_m,
  inqGdr0079_ah,
  inqMs25_dp,
  inqMs28_de,
  inqSata6243_l,
  inqVad6038_an,
  liteonInq0225_d,
  liteonInq0251_n,
  liteonInq0272_ag,
  liteonInq0401,
  liteonInq1071_dz,
  liteonInq1175_f,
  liteonInq1532_d,
  liteonInq7491_u,
  liteonInq8505_r,
  liteonInq9302,
  liteonInq9504_d,
  ltu2Sig0225_bk,
  ltu2Sig0272_dn,
  ltu2Sig0401_et,
  ltu2Sig1071_q,
  ltu2Sig1175_d,
  ltu2Sig1532_o,
  ltu2Xor1,
  ltu2Xor2_b,
  ltu2Xor3_j,
  ltuSig0225_bn,
  ltuSig0401_z,
  ltuSig1071_bl,
  ltuSig1175_kb,
  ltuSig1532_dh,
  ltuSigDl10n,
  spoofBlockLt_q,
  spoofGdr0032_f,
  spoofGdr0036_x,
  spoofGdr0040_w,
  spoofGdr0046_rt,
  spoofGdr0047_u,
  spoofGdr0058_bs,
  spoofGdr0059_f,
  spoofGdr0078_k,
  spoofGdr0079_y,
  spoofMs25_bz,
  spoofMs28,
  spoofSata6243_fp,
  spoofVad6038_qw,
} from '../generated/data/form1_data';
import {
  encHitachi,
  ix150,
  ix151,
  ix160,
  ix161,
  keyAt1A000,
  keyAt1B000,
  keyAt1C000,
  keyAt1E000,
  liteonAp25,
  liteonIxLt,
  liteonIxLt11,
  liteonLt,
  liteonLt19,
  liteonLtPlus,
  liteonLtPlus2,
  liteonStock,
  stockLiteon1,
  stockLiteon2,
  samsungIxLt,
  samsungLt19,
  stockLiteon3,
  stockLiteon4,
  stockLiteon5,
  stockLiteon6,
  stockLiteon7,
  vad0442Lt19,
  vad0442Lt191,
  vad0442Lt20,
  vadIxLt,
  vadLt,
  vadLtPlus,
  vadLtPlus11,
} from '../firmware/signatures';
import { Form1 } from './form1';
import { saveFileDialog, writeFileHandle } from './files';
import './keys';

declare module './form1' {
  interface Form1 {
    ParseFirmwareImage(slot: number): Promise<number>;
    LoadFirmwareFile(file: File, slot: number): Promise<number>;
    LoadFirmwareBuffer(firmwarePath: string, slot: number, data: Uint8Array): Promise<number>;
    ReadFirmwareImageFile(data: Uint8Array, slot: number): Promise<number>;
    ReportGenuineFirmware(hash: string): Promise<number>;
    ShowSourceFirmwareInfo(): void;
    ShowTargetFirmwareInfo(): void;
    ClearSourceFirmwareInfo(): void;
    ClearTargetFields(): void;
    SpoofTargetFromSource(): Promise<number>;
    ApplyTargetInfoToImage(): number;
    CheckSourceSerialInfo(): Promise<void>;
    AutoLoadLtPlusTarget(): Promise<number>;
    sourceClearMenuItem_Click(): void;
    sourceAutoLtPlusMenuItem_Click(): Promise<void>;
    targetClearMenuItem_Click(): void;
    targetSaveDummyMenuItem_Click(): Promise<void>;
    targetKeyTextBox_TextChanged(): Promise<void>;
    spoofSourceToTargetButton_Click(): Promise<void>;
    manualSpoofingButton_Click(): Promise<void>;
    SaveTarget_Click(): Promise<void>;
    DumpDrive_Click(): Promise<void>;
    SaveTargetFirmware(): Promise<void>;
    SaveDummyFromLiteonTarget(): Promise<void>;
  }
}

/** The Lite-On, BenQ, Samsung and Hitachi dummy and spoof-osig tables ParseFirmwareImage ends with. */
const SPOOF_OSIGS: readonly (readonly [osig: string, type: number, subtype: number])[] = [
  ['TSSTcorpDVD-ROM TS-H943Ams25', 1, 1],
  ['TSSTcorpDVD-ROM TS-H943Ams28', 1, 2],
  ['HL-DT-STDVD-ROM GDR3120L0032', 2, 1],
  ['HL-DT-STDVD-ROM GDR3120L0036', 2, 2],
  ['HL-DT-STDVD-ROM GDR3120L0040', 2, 3],
  ['HL-DT-STDVD-ROM GDR3120L0046', 2, 4],
  ['HL-DT-STDVD-ROM GDR3120L0047', 2, 5],
  ['HL-DT-STDVD-ROM GDR3120L0058', 2, 6],
  ['HL-DT-STDVD-ROM GDR3120L0059', 2, 7],
  ['HL-DT-STDVD-ROM GDR3120L0078', 2, 8],
  ['HL-DT-STDVD-ROM GDR3120L0079', 2, 12],
  ['SATA    DVD-ROM         6243', 3, 1],
  ['PBDS    VAD6038-64930C      ', 3, 2],
  ['PLDS    DG-16D2S        7485', 4, 1],
  ['PLDS    DG-16D2S        8385', 4, 2],
  ['PLDS    DG-16D2S        9345', 4, 4],
  ['PLDS    DG-16D2S        0251', 4, 5],
  ['PLDS    DG-16D4S        9504', 5, 1],
  ['PLDS    DG-16D4S        0225', 5, 2],
  ['PLDS    DG-16D4S        0401', 5, 3],
  ['PLDS    DG-16D4S        0272', 5, 4],
  ['PLDS    DG-16D5S        1175', 6, 1],
  ['PLDS    DG-16D5S        1532', 6, 2],
  ['HL-DT-STDVD-ROM DL10N   0500', 8, 1],
  ['HL-DT-STDVD-ROM DL10N   0502', 8, 2],
];

/** sprintf("%04X", n). */
function hex4(n: number): string {
  return (n >>> 0).toString(16).toUpperCase().padStart(4, '0');
}

/** The hex digits of 16 key bytes, sprintf("%.2X") each, as the original builds keyText. */
function keyHex(key: Uint8Array): string {
  let text = '';
  for (let j = 0; j < 16; j++) text += (key[j] ?? 0).toString(16).toUpperCase().padStart(2, '0');
  return text;
}

function ch(c: string): number {
  return c.charCodeAt(0);
}

/** memset(blank, 0xFF, 16): an erased row of flash. */
const BLANK_ROW = new Uint8Array(16).fill(0xff);
/** ParseFirmwareImage's `keyMarker`: the first blank (20 x 0xFF) Samsung key record ends the list. */
const SAMSUNG_KEY_MARKER = new Uint8Array(20).fill(0xff);
const ZERO_KEY = new Uint8Array(16);

/**
 * ParseFirmwareImage's version test for the BenQ 62430C and 64930C (subtypes 1 and 2), the same in both branches: an
 * iXtreme version text at 0x5FE0, else the LT markers, else "Stock".
 */
function benqVersionLt(sl: FirmwareSlot, img: Uint8Array): void {
  if (img[0x5fe0] !== 0) memcpy(sl.firmwareVersion, img.subarray(0x5fe0), 32);
  else if (memcmp(vadLt, img.subarray(0xfab0), 16) === 0) {
    if (memcmp(vadIxLt, img.subarray(0x16580), 16) === 0) {
      memcpy(sl.firmwareVersion, 'iXtreme LT', 10);
      if (img[0x1d006] === ch('C')) memcpy(sl.firmwareVersion, 'iXtreme LT 1.2', 14);
      else if (img[0xf678] === ch('T')) memcpy(sl.firmwareVersion, 'iXtreme LT 1.1', 14);
    }
    if (memcmp(vadLtPlus, img.subarray(0x16580), 16) === 0) memcpy(sl.firmwareVersion, 'LT-Plus', 7);
    if (memcmp(vadLtPlus11, img.subarray(0x16580), 16) === 0) memcpy(sl.firmwareVersion, 'LT-Plus 1.1', 11);
  } else memcpy(sl.firmwareVersion, 'Stock', 5);
}

/**
 * What ParseFirmwareImage's three BenQ branches end with, the same in each: the key, the last 16 bytes before the
 * first blank row (from the third) of the first block from 0xA000 to 0xEFFF, but 0xD000, whose last row is blank (the
 * box "Drive Key not found" and false when none is); IDENTIFY byte-swapped; the 80-byte serial at 0xFF00.
 */
async function benqKeyAndSerial(sl: FirmwareSlot, img: Uint8Array): Promise<boolean> {
  let block: number;
  let n: number;
  for (block = 0xa000; block < 0xf000; block += 0x1000) {
    if (block === 0xd000) continue;
    if (memcmp(img.subarray(block + 0xff0), BLANK_ROW, 16) !== 0) continue;
    for (n = 32; n < 0x1000; n += 16) {
      if (memcmp(img.subarray(block + n + 16), BLANK_ROW, 16) === 0) {
        sl.keyOffset = block + n;
        memcpy(sl.key, img.subarray(block + n), 16);
        break;
      }
    }
    if (n < 0x1000) break;
  }
  if (block === 0xf000) {
    await MessageBox.Show(
      'Drive Key not found',
      'Parse Firmware',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    return false;
  }
  const ident = sl.identify.slice(0, 180);
  for (let k = 20; k < 93; k += 2) {
    sl.identify[k] = ident[k + 1]!;
    sl.identify[k + 1] = ident[k]!;
  }
  memcpy(sl.serial, img.subarray(0xff00), 80);
  sl.serialOffset = 0xff00;
  return true;
}

// -------------------------------------------------------------------------------------------------
// ParseFirmwareImage

Form1.prototype.ParseFirmwareImage = async function (this: Form1, slot: number): Promise<number> {
  // ParseFirmwareImage: identifies the image in slotData[slot] (a Lite-On family's by its INQUIRY or its 256-byte
  // signature), fills slotPointers[slot] and logs what it found. Returns 0 for an image it can't parse, 2 to be
  // called again (an encrypted Hitachi image, decrypted in place), 3 for a Kreon image, else 1.
  const sl = this.slotPointers[slot]!;
  // Bug 10 (docs/PLAN.md, "Bugs in the original"): the LT fix-up near the end tests the Target slot, whichever slot
  // is being parsed, so loading a dump after an LT-Plus target patches the dump in memory.
  const target = this.slotPointers[1]!;
  const img = this.slotData[slot]!.image;
  const ident = new Uint8Array(180);
  let i: number;
  let j: number;
  let k: number;
  for (i = 0x2000; i < 0x3000; i++) {
    if (
      img[i] === 5 &&
      img[i + 1] === 0x80 &&
      img[i + 2] === 0 &&
      img[i + 3] === 0x32 &&
      img[i + 5] === 0 &&
      img[i + 7] === 0
    )
      break;
  }
  if (i !== 0x3000) {
    memcpy(sl.inquiry, img.subarray(i), 96);
    memcpy(sl.spoofOsig, img.subarray(i + 8), 28);
    sl.inquiryOffset = i;
    this.logTextBox.AppendText('Inquiry string found' + '\r\n');
  }
  for (j = 0x2000; j < 0x3000; j++) {
    if (
      img[j] === 0xc0 &&
      img[j + 1] === 0x85 &&
      img[j + 2] === 0 &&
      img[j + 3] === 0 &&
      img[j + 4] === 0 &&
      img[j + 5] === 0
    )
      break;
  }
  if (j !== 0x3000) {
    memcpy(sl.identify, img.subarray(j), 180);
    sl.identifyOffset = j;
    this.logTextBox.AppendText('Identify string found' + '\r\n');
  }
  if (i === 0x20b4) {
    sl.type = 1;
    if (img[0x868] === 0xe6 && img[0x869] === 0xa0 && img[0x86e] === 0xbd) {
      sl.subtype = 1;
      memcpy(sl.osig, 'TSSTcorpDVD-ROM TS-H943Ams25', 28);
    } else {
      sl.subtype = 2;
      memcpy(sl.osig, 'TSSTcorpDVD-ROM TS-H943Ams28', 28);
    }
    if (img[0xffe0] !== 0 && img[0xffe0] !== 0xff) memcpy(sl.firmwareVersion, img.subarray(0xffe0), 32);
    else if (memcmp(samsungIxLt, img.subarray(0x2380), 16) === 0)
      memcpy(sl.firmwareVersion, 'iXtreme LT', 10);
    else if (memcmp(samsungLt19, img.subarray(0x2380), 16) === 0) {
      memcpy(sl.firmwareVersion, 'LT v1.9   ', 10);
      if (img[0x5000] === 2) memcpy(sl.firmwareVersion, 'LT v2.0   ', 10);
      if (img[0x5d4b] === 0x16) memcpy(sl.firmwareVersion, 'LT v2.01  ', 10);
    } else memcpy(sl.firmwareVersion, 'Stock', 5);
    // The key records, 42 bytes from 0x4016: the key is 4 bytes into the record before the first blank one.
    let n: number;
    for (n = 0x4016; n < 0x5000; n += 42) {
      if (memcmp(img.subarray(n), SAMSUNG_KEY_MARKER, 20) === 0) {
        sl.keyOffset = n - 42 + 4;
        memcpy(sl.key, img.subarray(n - 42 + 4), 16);
        break;
      }
    }
    if (n > 0x49e0) {
      await MessageBox.Show(
        'Drive Key not found',
        'Parse Firmware',
        MessageBoxButtons.OK,
        MessageBoxIcon.Exclamation,
      );
      return 0;
    }
    if (slot === 0 && memcmp(sl.key, ZERO_KEY, 16) === 0) {
      this.ListSamsungKeySectorKeys();
      await this.RepairSamsungKeySector();
    }
  } else if (i === 0x20b2) {
    // The Hitachi GDR3120L: the INQUIRY and IDENTIFY are looked for again at 0x3C000 (the scan above, from 0x2000,
    // found the INQUIRY only for the 0x20B2 test).
    sl.type = 2;
    for (i = 0x3c000; i < 0x3e000; i++) {
      if (
        img[i] === 5 &&
        img[i + 1] === 0x80 &&
        img[i + 2] === 0 &&
        img[i + 3] === 0x32 &&
        img[i + 5] === 0 &&
        img[i + 7] === 0
      )
        break;
    }
    if (i === 0x3e000) {
      await MessageBox.Show(
        'Inquiry string not found',
        'Parse Firmware',
        MessageBoxButtons.OK,
        MessageBoxIcon.Exclamation,
      );
      return 0;
    }
    sl.inquiryOffset = i;
    for (j = 0x3c000; j < 0x3e000; j++) {
      if (
        img[j] === 0xc0 &&
        img[j + 1] === 0x85 &&
        img[j + 2] === 0 &&
        img[j + 3] === 0 &&
        img[j + 4] === 0 &&
        img[j + 5] === 0
      )
        break;
    }
    if (j === 0x3e000) {
      await MessageBox.Show(
        'Identify string not found',
        'Parse Firmware',
        MessageBoxButtons.OK,
        MessageBoxIcon.Exclamation,
      );
      return 0;
    }
    sl.identifyOffset = j;
    memcpy(sl.inquiry, img.subarray(i), 96);
    memcpy(sl.spoofOsig, img.subarray(i + 8), 28);
    memcpy(sl.identify, img.subarray(j), 180);
    // An image that is none of the 15 revisions fails without a box (and the log's "Parse Failed !").
    const model = this.IdentifyHitachiFirmware(slot);
    if (model === 0) return 0;
    sl.subtype = model;
    const [hitOsig, hitKeyOffset] = HITACHI_MODELS[model - 1]!;
    memcpy(sl.osig, hitOsig, 28);
    sl.keyOffset = hitKeyOffset;
    memcpy(sl.key, img.subarray(hitKeyOffset), 16);
    memcpy(sl.serial, img.subarray(0x4f80), 20);
    sl.serialOffset = 0x4f80;
    sl.fwChecksum =
      ((img[0x3e7ff]! << 24) | (img[0x3e7fe]! << 16) | (img[0x3e7fd]! << 8) | img[0x3e7fc]!) >>> 0;
    if (img[0x37f0] !== 0xff) memcpy(sl.firmwareVersion, img.subarray(0x37f0), 32);
    else if (img[0x3474] === 0xff) memcpy(sl.firmwareVersion, 'Stock', 5);
    else if (img[0x3474] === 0) memcpy(sl.firmwareVersion, 'LT-Plus 3.0 ', 12);
    else if (img[0x3445] === 0xfc) memcpy(sl.firmwareVersion, 'LT-Plus 2.0 ', 12);
    else if (img[0x36b0] !== 0xff) memcpy(sl.firmwareVersion, 'LT-Plus 1.91', 12);
    else if (img[0x3800] !== 0xff) memcpy(sl.firmwareVersion, 'LT-Plus 1.1 ', 12);
    else if (img[0x3474] !== 0) memcpy(sl.firmwareVersion, 'LT-Plus 1.1 ', 12);
    else memcpy(sl.firmwareVersion, 'Stock', 5);
  } else if (i === 0x2e00) {
    sl.type = 4;
    if (memcmp(img.subarray(0x2e00), inq7485_l, 36) === 0) {
      sl.subtype = 1;
      memcpy(sl.osig, 'PLDS    DG-16D2S        7485', 28);
    } else if (memcmp(img.subarray(0x2e00), inq8385_cd, 36) === 0) {
      sl.subtype = 2;
      memcpy(sl.osig, 'PLDS    DG-16D2S        8385', 28);
      if (memcmp(img.subarray(0x2f00), liteonInq9302, 36) === 0) sl.subtype = 3;
    } else if (memcmp(img.subarray(0x2e00), inq9345, 36) === 0) {
      sl.subtype = 4;
      memcpy(sl.osig, 'PLDS    DG-16D2S        9345', 28);
    } else if (memcmp(img.subarray(0x2e00), inq0251_cf, 36) === 0) {
      sl.subtype = 5;
      memcpy(sl.osig, 'PLDS    DG-16D2S        0251', 28);
    } else if (memcmp(img.subarray(0x2e00), inq9504_w, 36) === 0) {
      sl.type = 5;
      sl.subtype = 1;
      if (this.VerifySourceKeySector9504() === 0) {
        await MessageBox.Show(
          'Key sector area is incomplete or invalid !',
          'Parse Firmware',
          MessageBoxButtons.OK,
          MessageBoxIcon.Exclamation,
        );
        return 0;
      }
      memcpy(sl.osig, 'PLDS    DG-16D4S        9504', 28);
    } else if (memcmp(img.subarray(0x2e00), inq0225_m, 36) === 0) {
      sl.type = 5;
      sl.subtype = 2;
      if (this.VerifySourceKeySector0225() === 0) {
        await MessageBox.Show(
          'Key sector area is incomplete or invalid !',
          'Parse Firmware',
          MessageBoxButtons.OK,
          MessageBoxIcon.Exclamation,
        );
        return 0;
      }
      memcpy(sl.osig, 'PLDS    DG-16D4S        0225', 28);
    } else if (memcmp(img.subarray(0x2e00), inq0401_f, 36) === 0) {
      sl.type = 5;
      sl.subtype = 3;
      if (this.VerifySourceKeySector0401() === 0) {
        await MessageBox.Show(
          'Key sector area is incomplete or invalid !',
          'Parse Firmware',
          MessageBoxButtons.OK,
          MessageBoxIcon.Exclamation,
        );
        return 0;
      }
      memcpy(sl.osig, 'PLDS    DG-16D4S        0401', 28);
    } else if (memcmp(img.subarray(0x2e00), inq0272_x, 36) === 0) {
      sl.type = 5;
      sl.subtype = 4;
      if (this.VerifySourceKeySector9504() === 0) {
        await MessageBox.Show(
          'Key sector area is incomplete or invalid !',
          'Parse Firmware',
          MessageBoxButtons.OK,
          MessageBoxIcon.Exclamation,
        );
        return 0;
      }
      memcpy(sl.osig, 'PLDS    DG-16D4S        0272', 28);
    } else if (memcmp(img.subarray(0x2e00), inq1071, 36) === 0) {
      sl.type = 5;
      sl.subtype = 5;
      if (this.VerifySourceKeySector1071() === 0) {
        await MessageBox.Show(
          'Key sector area is incomplete or invalid !',
          'Parse Firmware',
          MessageBoxButtons.OK,
          MessageBoxIcon.Exclamation,
        );
        return 0;
      }
      memcpy(sl.osig, 'PLDS    DG-16D4S        1071', 28);
    } else if (memcmp(img.subarray(0x2e00), inqMs25_dp, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 1;
      sl.spoofSubtype = 1;
      memcpy(sl.osig, 'TSSTcorpDVD-ROM TS-H943Ams25', 28);
    } else if (memcmp(img.subarray(0x2e00), inqMs28_de, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 1;
      sl.spoofSubtype = 2;
      memcpy(sl.osig, 'TSSTcorpDVD-ROM TS-H943Ams28', 28);
    } else if (memcmp(img.subarray(0x2e00), inqGdr0032_ev, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 2;
      sl.spoofSubtype = 1;
      memcpy(sl.osig, 'HL-DT-STDVD-ROM GDR3120L0032', 28);
    } else if (memcmp(img.subarray(0x2e00), inqGdr0036_ay, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 2;
      sl.spoofSubtype = 2;
      memcpy(sl.osig, 'HL-DT-STDVD-ROM GDR3120L0036', 28);
    } else if (memcmp(img.subarray(0x2e00), inqGdr0040_b, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 2;
      sl.spoofSubtype = 3;
      memcpy(sl.osig, 'HL-DT-STDVD-ROM GDR3120L0040', 28);
    } else if (memcmp(img.subarray(0x2e00), inqGdr0046_j, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 2;
      sl.spoofSubtype = 4;
      memcpy(sl.osig, 'HL-DT-STDVD-ROM GDR3120L0046', 28);
    } else if (memcmp(img.subarray(0x2e00), inqGdr0047_t, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 2;
      sl.spoofSubtype = 5;
      memcpy(sl.osig, 'HL-DT-STDVD-ROM GDR3120L0047', 28);
    } else if (memcmp(img.subarray(0x2e00), inqGdr0058_bm, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 2;
      sl.spoofSubtype = 6;
      memcpy(sl.osig, 'HL-DT-STDVD-ROM GDR3120L0058', 28);
    } else if (memcmp(img.subarray(0x2e00), inqGdr0059, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 2;
      sl.spoofSubtype = 7;
      memcpy(sl.osig, 'HL-DT-STDVD-ROM GDR3120L0059', 28);
    } else if (memcmp(img.subarray(0x2e00), inqGdr0078_m, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 2;
      sl.spoofSubtype = 8;
      memcpy(sl.osig, 'HL-DT-STDVD-ROM GDR3120L0078', 28);
    } else if (memcmp(img.subarray(0x2e00), inqGdr0079_ah, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 2;
      sl.spoofSubtype = 12;
      memcpy(sl.osig, 'HL-DT-STDVD-ROM GDR3120L0079', 28);
    } else if (memcmp(img.subarray(0x2e00), inqSata6243_l, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 3;
      sl.spoofSubtype = 1;
      memcpy(sl.osig, 'SATA    DVD-ROM         6243', 28);
    } else if (memcmp(img.subarray(0x2e00), inqVad6038_an, 36) === 0) {
      sl.subtype = 1;
      sl.spoofType = 3;
      sl.spoofSubtype = 2;
      memcpy(sl.osig, 'PBDS    VAD6038-64930C      ', 28);
    } else return 0;
    memcpy(sl.firmwareVersion, img.subarray(0x5fc0), 32);
    sl.keyOffset = 0xa030;
    memcpy(sl.key, img.subarray(0xa030), 16);
    memcpy(ident, sl.identify, 180);
    for (k = 46; k < 93; k += 2) {
      sl.identify[k] = ident[k + 1]!;
      sl.identify[k + 1] = ident[k]!;
    }
    // The original's test is two assignments (= for ==), so it is always true.
    {
      for (k = 20; k < 40; k += 2) {
        sl.identify[k] = ident[k + 1]!;
        sl.identify[k + 1] = ident[k]!;
      }
    }
    memcpy(sl.serial, img.subarray(0x1ff00), 224);
    sl.serialOffset = 0x1ff00;
    if (slot === 1) {
      await MessageBox.Show(
        'Dummy files are not suitable for flashing.',
        'Parse Firmware',
        MessageBoxButtons.OK,
        MessageBoxIcon.Exclamation,
      );
      return 0;
    }
  } else if (i === 0x253a || i === 0x2d57 || i === 0x26a0) {
    sl.type = 3;
    sl.subtype = 1;
    memcpy(sl.osig, 'SATA    DVD-ROM         6243', 28);
    benqVersionLt(sl, img);
    if (!(await benqKeyAndSerial(sl, img))) return 0;
  } else if (i === 0x26a5 || i === 0x2d5c) {
    sl.type = 3;
    sl.subtype = 2;
    memcpy(sl.osig, 'PBDS    VAD6038-64930C      ', 28);
    benqVersionLt(sl, img);
    if (!(await benqKeyAndSerial(sl, img))) return 0;
  } else if (i === 0x26dc) {
    sl.type = 3;
    sl.subtype = 3;
    memcpy(sl.osig, 'PBDS    VAD6038         0442', 28);
    if (img[0x5fe0] !== 0) memcpy(sl.firmwareVersion, img.subarray(0x5fe0), 32);
    else if (img[0xd200] === ch('~')) memcpy(sl.firmwareVersion, 'LT-Plus 3.0', 11);
    else if (memcmp(vad0442Lt20, img.subarray(0x15000), 16) === 0)
      memcpy(sl.firmwareVersion, 'LT-Plus 2.0', 11);
    else if (memcmp(vad0442Lt191, img.subarray(0xd160), 16) === 0)
      memcpy(sl.firmwareVersion, 'LT-Plus 1.91', 12);
    else if (memcmp(vad0442Lt19, img.subarray(0xd000), 16) === 0)
      memcpy(sl.firmwareVersion, 'LT-Plus 1.9', 11);
    else memcpy(sl.firmwareVersion, 'Stock', 5);
    if (!(await benqKeyAndSerial(sl, img))) return 0;
  } else if (i === 0x3000) {
    for (i = 0x11000; i < 0x15000; i++) {
      if (
        img[i] === 5 &&
        img[i + 1] === 0x80 &&
        img[i + 2] === 0 &&
        img[i + 3] === 0x32 &&
        img[i + 5] === 0 &&
        img[i + 7] === 0
      )
        break;
    }
    if (i === 0x113e4 || i === 0x11ef8 || i === 0x14166) {
      this.logTextBox.AppendText('Kreon Inquiry found' + '\r\n');
      memcpy(sl.inquiry, img.subarray(i), 96);
      memcpy(sl.osig, img.subarray(i + 8), 28);
      sl.inquiryOffset = i;
      // The original's scan runs to 0x155000, past the 256 KB image (a miss reads zeros there).
      for (j = 0x11000; j < 0x155000; j++) {
        if (
          img[j] === 0xc0 &&
          img[j + 1] === 0x85 &&
          img[j + 2] === 0 &&
          img[j + 3] === 0 &&
          img[j + 4] === 0 &&
          img[j + 5] === 0
        )
          break;
      }
      memcpy(sl.identify, img.subarray(j), 180);
      sl.identifyOffset = j;
      sl.type = 9;
      return 3;
    }
    if (memcmp(encHitachi, img, 32) === 0) {
      // The drive's own firmware cipher (src/crypto/hitachi.ts). Slot 2's image is the scratch the original decrypts
      // into (it is the dump's slot, so a dump held there is lost, as in the original).
      this.logTextBox.AppendText('Encrypted Hitachi f/w detected' + '\r\n');
      const img2 = this.slotData[2]!.image;
      DecryptHitachiFirmware(img, img2, 0x40000);
      memcpy(img, img2, 0x40000);
      this.logTextBox.AppendText('DeCrypting ' + '\r\n');
      return 2;
    }
    if (memcmp(img.subarray(0x14100), fwSig7485_fb, 0x100) === 0) {
      sl.type = 4;
      sl.subtype = 1;
      memcpy(sl.osig, 'PLDS    DG-16D2S        7485', 28);
      memcpy(sl.inquiry, inq7485_l, 96);
      memcpy(sl.liteonInquiry, liteonInq7491_u, 96);
      memcpy(sl.identify, id7485_aa, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14100), fwSig8385_ms, 0x100) === 0) {
      sl.type = 4;
      sl.subtype = 2;
      memcpy(sl.osig, 'PLDS    DG-16D2S        8385', 28);
      memcpy(sl.inquiry, inq8385_cd, 96);
      memcpy(sl.liteonInquiry, liteonInq8505_r, 96);
      memcpy(sl.identify, id8385_o, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14100), fwSig9302, 0x100) === 0) {
      sl.type = 4;
      sl.subtype = 3;
      memcpy(sl.osig, 'PLDS    DG-16D2S        8385', 28);
      memcpy(sl.inquiry, inq8385_cd, 96);
      memcpy(sl.liteonInquiry, liteonInq9302, 96);
      memcpy(sl.identify, id8385_o, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14100), fwSig9345_a, 0x100) === 0) {
      sl.type = 4;
      sl.subtype = 4;
      memcpy(sl.osig, 'PLDS    DG-16D2S        9345', 28);
      memcpy(sl.inquiry, inq9345, 96);
      memcpy(sl.liteonInquiry, liteonInq7491_u, 96);
      memcpy(sl.identify, id9345_hw, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14100), fwSig0251_bd, 0x100) === 0) {
      sl.type = 4;
      sl.subtype = 5;
      memcpy(sl.osig, 'PLDS    DG-16D2S        0251', 28);
      memcpy(sl.inquiry, inq0251_cf, 96);
      memcpy(sl.liteonInquiry, liteonInq0251_n, 96);
      memcpy(sl.identify, id0251_ql, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14100), fwSig8385b_sm, 0x100) === 0) {
      sl.type = 4;
      sl.subtype = 2;
      memcpy(sl.osig, 'PLDS    DG-16D2S        8385', 28);
      memcpy(sl.inquiry, inq8385_cd, 96);
      memcpy(sl.liteonInquiry, liteonInq8505_r, 96);
      memcpy(sl.identify, id8385_o, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14100), fwSig9302b_am, 0x100) === 0) {
      sl.type = 4;
      sl.subtype = 3;
      memcpy(sl.osig, 'PLDS    DG-16D2S        8385', 28);
      memcpy(sl.inquiry, inq8385_cd, 96);
      memcpy(sl.liteonInquiry, liteonInq9302, 96);
      memcpy(sl.identify, id8385_o, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14000), fwSig9504_c, 0x100) === 0) {
      sl.type = 5;
      sl.subtype = 1;
      memcpy(sl.osig, 'PLDS    DG-16D4S        9504', 28);
      memcpy(sl.inquiry, inq9504_w, 96);
      memcpy(sl.liteonInquiry, liteonInq9504_d, 96);
      memcpy(sl.identify, id9504_gy, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14000), fwSig0225, 0x100) === 0) {
      sl.type = 5;
      sl.subtype = 2;
      memcpy(sl.osig, 'PLDS    DG-16D4S        0225', 28);
      memcpy(sl.inquiry, inq0225_m, 96);
      memcpy(sl.liteonInquiry, liteonInq0225_d, 96);
      memcpy(sl.identify, id0225_fy, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14000), fwSig0401_v, 0x100) === 0) {
      sl.type = 5;
      sl.subtype = 3;
      memcpy(sl.osig, 'PLDS    DG-16D4S        0401', 28);
      memcpy(sl.inquiry, inq0401_f, 96);
      memcpy(sl.liteonInquiry, liteonInq0401, 96);
      memcpy(sl.identify, id0401, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14000), fwSig0272_dg, 0x100) === 0) {
      sl.type = 5;
      sl.subtype = 4;
      memcpy(sl.osig, 'PLDS    DG-16D4S        0272', 28);
      memcpy(sl.inquiry, inq0272_x, 96);
      memcpy(sl.liteonInquiry, liteonInq0272_ag, 96);
      memcpy(sl.identify, id0272, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
      // (The original tests fwSig0401_v a second time here, after fwSig0272_dg; it can never match.)
    } else if (memcmp(img.subarray(0x14000), fwSig1071_je, 0x100) === 0) {
      sl.type = 5;
      sl.subtype = 5;
      memcpy(sl.osig, 'PLDS    DG-16D4S        1071', 28);
      memcpy(sl.inquiry, inq1071, 96);
      memcpy(sl.liteonInquiry, liteonInq1071_dz, 96);
      memcpy(sl.identify, id1071_aw, 180);
      memcpy(sl.firmwareVersion, 'Stock', 5);
    } else if (memcmp(img.subarray(0x14000), ltuSig1175_kb, 0x100) === 0) {
      sl.type = 6;
      sl.subtype = 1;
      memcpy(sl.osig, 'PLDS    DG-16D5S        1175', 28);
      memcpy(sl.inquiry, inq1175_am, 96);
      memcpy(sl.liteonInquiry, liteonInq1175_f, 96);
      memcpy(sl.identify, id1175_bq, 180);
      memcpy(sl.firmwareVersion, 'LTU v1.0', 8);
    } else if (memcmp(img.subarray(0x14000), ltuSigDl10n, 0x100) === 0) {
      if (img[0x1e430] === 0x5d) {
        sl.type = 6;
        sl.subtype = 3;
        memcpy(sl.osig, 'HL-DT-STDVD-ROM DL10N   0500', 28);
        memcpy(sl.inquiry, inqDl10n0500_as, 96);
        memcpy(sl.identify, idDl10n0500_h, 180);
        memcpy(sl.firmwareVersion, 'LTU v1.0', 8);
      } else if (img[0x1e430] === 0x55) {
        sl.type = 6;
        sl.subtype = 4;
        memcpy(sl.osig, 'HL-DT-STDVD-ROM DL10N   0502', 28);
        memcpy(sl.inquiry, inqDl10n0500_as, 96);
        memcpy(sl.identify, idDl10n0500_h, 180);
        memcpy(sl.firmwareVersion, 'LTU v1.0', 8);
      }
    } else if (memcmp(img.subarray(0x14000), ltuSig0225_bn, 0x100) === 0) {
      sl.type = 6;
      sl.subtype = 5;
      memcpy(sl.osig, 'PLDS    DG-16D4S        0225', 28);
      memcpy(sl.inquiry, inq0225_m, 96);
      memcpy(sl.liteonInquiry, liteonInq0225_d, 96);
      memcpy(sl.identify, id0225_fy, 180);
      memcpy(sl.firmwareVersion, 'LTU v1.0', 8);
    } else if (memcmp(img.subarray(0x14000), ltuSig0401_z, 0x100) === 0) {
      sl.type = 6;
      sl.subtype = 6;
      memcpy(sl.osig, 'PLDS    DG-16D4S        0401', 28);
      memcpy(sl.inquiry, inq0401_f, 96);
      memcpy(sl.liteonInquiry, liteonInq0401, 96);
      memcpy(sl.identify, id0401, 180);
      memcpy(sl.firmwareVersion, 'LTU v1.0', 8);
    } else if (memcmp(img.subarray(0x14000), ltuSig1071_bl, 0x100) === 0) {
      sl.type = 6;
      sl.subtype = 7;
      memcpy(sl.osig, 'PLDS    DG-16D4S        1071', 28);
      memcpy(sl.inquiry, inq1071, 96);
      memcpy(sl.liteonInquiry, liteonInq1071_dz, 96);
      memcpy(sl.identify, id1071_aw, 180);
      memcpy(sl.firmwareVersion, 'LTU v1.0', 8);
    } else if (memcmp(img.subarray(0x14000), ltuSig1532_dh, 0x100) === 0) {
      sl.type = 6;
      sl.subtype = 2;
      memcpy(sl.osig, 'PLDS    DG-16D5S        1532', 28);
      memcpy(sl.inquiry, inq1532_c, 96);
      memcpy(sl.liteonInquiry, liteonInq1532_d, 96);
      memcpy(sl.identify, id1532_bg, 180);
      memcpy(sl.firmwareVersion, 'LTU v1.0', 8);
    } else if (memcmp(img.subarray(0x14100), ltu2Sig1175_d, 0x100) === 0) {
      sl.type = 7;
      sl.subtype = 1;
      memcpy(sl.osig, 'PLDS    DG-16D5S        1175', 28);
      memcpy(sl.inquiry, inq1175_am, 96);
      memcpy(sl.liteonInquiry, liteonInq1175_f, 96);
      memcpy(sl.identify, id1175_bq, 180);
      memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
      if (img[0x13930] === 3) {
        memcpy(sl.osig, 'HL-DT-STDVD-ROM DL10N   0500', 28);
        memcpy(sl.inquiry, inqDl10n0500_as, 96);
        memcpy(sl.identify, idDl10n0500_h, 180);
        sl.subtype = 3;
      }
      if (img[0x13930] === 0x0b) {
        memcpy(sl.osig, 'HL-DT-STDVD-ROM DL10N   0502', 28);
        memcpy(sl.inquiry, inqDl10n0502, 96);
        memcpy(sl.identify, idDl10n0502_b, 180);
        sl.subtype = 4;
      }
    } else if (memcmp(img.subarray(0x14100), ltu2Sig1532_o, 0x100) === 0) {
      sl.type = 7;
      sl.subtype = 2;
      memcpy(sl.osig, 'PLDS    DG-16D5S        1532', 28);
      memcpy(sl.inquiry, inq1532_c, 96);
      memcpy(sl.liteonInquiry, liteonInq1175_f, 96);
      memcpy(sl.identify, id1532_bg, 180);
      memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    } else if (memcmp(img.subarray(0x14100), ltu2Sig0272_dn, 0x100) === 0) {
      sl.type = 7;
      sl.subtype = 5;
      memcpy(sl.osig, 'PLDS    DG-16D4S        0272', 28);
      memcpy(sl.inquiry, inq0272_x, 96);
      memcpy(sl.liteonInquiry, liteonInq0272_ag, 96);
      memcpy(sl.identify, id0272, 180);
      memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    } else if (memcmp(img.subarray(0x14100), ltu2Sig0225_bk, 0x100) === 0) {
      sl.type = 7;
      sl.subtype = 6;
      memcpy(sl.osig, 'PLDS    DG-16D4S        0225', 28);
      memcpy(sl.inquiry, inq0225_m, 96);
      memcpy(sl.liteonInquiry, liteonInq0225_d, 96);
      memcpy(sl.identify, id0225_fy, 180);
      memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    } else if (memcmp(img.subarray(0x14100), ltu2Sig0401_et, 0x100) === 0) {
      sl.type = 7;
      sl.subtype = 7;
      memcpy(sl.osig, 'PLDS    DG-16D4S        0401', 28);
      memcpy(sl.inquiry, inq0401_f, 96);
      memcpy(sl.liteonInquiry, liteonInq0401, 96);
      memcpy(sl.identify, id0401, 180);
      memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    } else if (memcmp(img.subarray(0x14100), ltu2Sig1071_q, 0x100) === 0) {
      sl.type = 7;
      sl.subtype = 8;
      memcpy(sl.osig, 'PLDS    DG-16D4S        1071', 28);
      memcpy(sl.inquiry, inq1071, 96);
      memcpy(sl.liteonInquiry, liteonInq1071_dz, 96);
      memcpy(sl.identify, id1071_aw, 180);
      memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    } else return 0;
    sl.keyOffset = 0x1c000;
    if (memcmp(keyAt1A000, img.subarray(0x1d000), 6) === 0) sl.keyOffset = 0x1a000;
    else if (memcmp(keyAt1C000, img.subarray(0x1d000), 6) === 0) sl.keyOffset = 0x1c000;
    else if (memcmp(keyAt1E000, img.subarray(0x1d000), 6) === 0) sl.keyOffset = 0x1e000;
    else if (memcmp(keyAt1B000, img.subarray(0x1d000), 6) === 0) sl.keyOffset = 0x1b000;
    else if (sl.type === 5 && sl.subtype === 1) sl.keyOffset = 0x2a000;
    else if (sl.type === 5 && sl.subtype === 2) sl.keyOffset = 0x2a000;
    else if (sl.type === 5 && sl.subtype === 3) sl.keyOffset = 0x2a000;
    else if (sl.type === 5 && sl.subtype === 4) sl.keyOffset = 0x2a000;
    else if (sl.type === 5 && sl.subtype === 5) sl.keyOffset = 0x2a000;
    else if (sl.type === 6 && sl.subtype === 1) sl.keyOffset = 0x1eff0;
    else if (sl.type === 6 && sl.subtype === 2) sl.keyOffset = 0x1eff0;
    else if (sl.type === 6 && sl.subtype === 3) sl.keyOffset = 0x1eff0;
    else if (sl.type === 6 && sl.subtype === 4) sl.keyOffset = 0x1eff0;
    else if (sl.type === 6 && sl.subtype === 5) sl.keyOffset = 0x1eff0;
    else if (sl.type === 6 && sl.subtype === 6) sl.keyOffset = 0x1eff0;
    else if (sl.type === 6 && sl.subtype === 7) sl.keyOffset = 0x1eff0;
    else if (sl.type === 7 && sl.subtype === 1) sl.keyOffset = 0x1c000;
    else if (sl.type === 7 && sl.subtype === 2) sl.keyOffset = 0x1c000;
    else if (sl.type === 7 && sl.subtype === 3) sl.keyOffset = 0x1c000;
    else if (sl.type === 7 && sl.subtype === 4) sl.keyOffset = 0x1c000;
    else {
      await MessageBox.Show(
        'Drive Key not found',
        'Parse Firmware',
        MessageBoxButtons.OK,
        MessageBoxIcon.Exclamation,
      );
      return 0;
    }
    sl.key[0] = img[sl.keyOffset + 0x138]!;
    sl.key[1] = img[sl.keyOffset + 0xaec]!;
    sl.key[2] = img[sl.keyOffset + 0x742]!;
    sl.key[3] = img[sl.keyOffset + 0x680]!;
    sl.key[4] = img[sl.keyOffset + 0xecd]!;
    sl.key[5] = img[sl.keyOffset + 0xb34]!;
    sl.key[6] = img[sl.keyOffset + 0x83f]!;
    sl.key[7] = img[sl.keyOffset + 0x725]!;
    sl.key[8] = img[sl.keyOffset + 0x52a]!;
    sl.key[9] = img[sl.keyOffset + 0x201]!;
    sl.key[10] = img[sl.keyOffset + 0x9df]!;
    sl.key[11] = img[sl.keyOffset + 0x23]!;
    sl.key[12] = img[sl.keyOffset + 0x4a0]!;
    sl.key[13] = img[sl.keyOffset + 0x59a]!;
    sl.key[14] = img[sl.keyOffset + 0x3fe]!;
    sl.key[15] = img[sl.keyOffset + 0xf49]!;
    if (sl.type === 5 && sl.subtype === 2) this.DecryptKeySector0225(slot);
    if (sl.type === 5 && sl.subtype === 3) this.DecryptKeySector0401(slot);
    if (sl.type === 5 && sl.subtype === 5) this.DecryptKeySector1071(slot);
    if (sl.type === 6 && sl.subtype === 1) DecodeLtuKey(img.subarray(0x1eff0), sl.key);
    if (sl.type === 6 && sl.subtype === 2) DecodeLtuKey(img.subarray(0x1eff0), sl.key);
    if (sl.type === 6 && sl.subtype === 3) DecodeLtuKey(img.subarray(0x1eff0), sl.key);
    if (sl.type === 6 && sl.subtype === 4) DecodeLtuKey(img.subarray(0x1eff0), sl.key);
    if (sl.type === 6 && sl.subtype === 5) DecodeLtuKey(img.subarray(0x1eff0), sl.key);
    if (sl.type === 6 && sl.subtype === 6) DecodeLtuKey(img.subarray(0x1eff0), sl.key);
    if (sl.type === 6 && sl.subtype === 7) DecodeLtuKey(img.subarray(0x1eff0), sl.key);
    if (memcmp(ix150, img.subarray(0x13fe0), 18) === 0) memcpy(sl.firmwareVersion, 'iXtreme v1.50-12X', 17);
    else if (memcmp(ix151, img.subarray(0x13fe0), 18) === 0)
      memcpy(sl.firmwareVersion, 'iXtreme v1.51-12X', 17);
    else if (memcmp(ix160, img.subarray(0x13fe0), 18) === 0)
      memcpy(sl.firmwareVersion, 'iXtreme v1.60-12X-FINAL-DG-16D2S', 32);
    else if (memcmp(liteonAp25, img.subarray(0x13fe0), 18) === 0)
      memcpy(sl.firmwareVersion, 'LITEON-AP25V3.0         DG-16D2S', 32);
    else if (memcmp(ix161, img.subarray(0x13fe0), 18) === 0)
      memcpy(sl.firmwareVersion, 'iXtreme v1.61-12X-FINAL-DG-16D2S', 32);
    else if (sl.type === 7 && sl.subtype === 1) memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    else if (sl.type === 7 && sl.subtype === 2) memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    else if (sl.type === 7 && sl.subtype === 3) memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    else if (sl.type === 7 && sl.subtype === 4) memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    else if (sl.type === 7 && sl.subtype === 5) memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    else if (sl.type === 7 && sl.subtype === 6) memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    else if (sl.type === 7 && sl.subtype === 7) memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    else if (sl.type === 7 && sl.subtype === 8) memcpy(sl.firmwareVersion, 'LTU2 v1.0', 9);
    else if (memcmp(liteonLt, img.subarray(0x1f000), 16) === 0) {
      if (memcmp(liteonIxLt, img.subarray(0x3d4b0), 16) === 0) memcpy(sl.firmwareVersion, 'iXtreme LT', 10);
      else if (memcmp(liteonIxLt11, img.subarray(0x3d4b0), 16) === 0) {
        memcpy(sl.firmwareVersion, 'iXtreme LT 1.1', 14);
        if (img[0x1b733] === 0xb2) {
          memcpy(sl.firmwareVersion, 'LT-Plus 1.1   ', 14);
          if (img[0x3d4e0] === 0x69) {
            memcpy(sl.firmwareVersion, 'LT-Plus 1.9   ', 14);
            if (img[0x1f39c] === 0x50) memcpy(sl.firmwareVersion, 'LT-Plus 1.91  ', 14);
          }
          if (img[0x3d000] === 0x4a) memcpy(sl.firmwareVersion, 'LT-Plus 2.0   ', 14);
        }
        if (img[0x1b693] === 0x3a) memcpy(sl.firmwareVersion, 'LT-Plus 3.0   ', 14);
      } else if (memcmp(liteonLtPlus, img.subarray(0x3d4b0), 16) === 0)
        memcpy(sl.firmwareVersion, 'LT-Plus', 7);
    } else if (memcmp(stockLiteon1, img.subarray(0x13fe0), 18) === 0) memcpy(sl.firmwareVersion, 'Stock', 5);
    else if (memcmp(stockLiteon2, img.subarray(0x13fe0), 18) === 0) memcpy(sl.firmwareVersion, 'Stock', 5);
    else if (memcmp(stockLiteon3, img.subarray(0x13fe0), 18) === 0) memcpy(sl.firmwareVersion, 'Stock', 5);
    else if (memcmp(stockLiteon4, img.subarray(0x13fe0), 18) === 0) memcpy(sl.firmwareVersion, 'Stock', 5);
    else if (memcmp(stockLiteon5, img.subarray(0x13fe0), 18) === 0) memcpy(sl.firmwareVersion, 'Stock', 5);
    else if (memcmp(stockLiteon6, img.subarray(0x13fe0), 18) === 0) memcpy(sl.firmwareVersion, 'Stock', 5);
    else if (memcmp(stockLiteon7, img.subarray(0x13fe0), 18) === 0) memcpy(sl.firmwareVersion, 'Stock', 5);
    else if (memcmp(liteonLtPlus2, img.subarray(0x243e0), 16) === 0) memcpy(sl.firmwareVersion, 'LT-Plus', 7);
    else if (memcmp(liteonStock, img.subarray(0x243e0), 16) === 0) memcpy(sl.firmwareVersion, 'Stock', 5);
    else if (memcmp(liteonLt19, img.subarray(0x243e0), 16) === 0) {
      memcpy(sl.firmwareVersion, 'LT-Plus 1.9', 11);
      if (img[0x2fd77] === 0xf7 && img[0x2fd78] === 0x53) memcpy(sl.firmwareVersion, 'LT-Plus 1.91', 12);
      if (img[0x2fdef] === 0xff && img[0x2fdf0] === 0xd0) memcpy(sl.firmwareVersion, 'LT-Plus 1.92  ', 14);
      if (img[0x3f0bb] === 0x12 && img[0x3f0bc] === 0xbe) memcpy(sl.firmwareVersion, 'LT-Plus 2.0   ', 14);
      if (img[0x2d577] === 0x76 && img[0x2d578] === 0xfb) memcpy(sl.firmwareVersion, 'LT-Plus 3.0   ', 14);
      if (img[0x2d0dd] === 0x10 && img[0x2d0de] === 0x89) memcpy(sl.firmwareVersion, 'LT-Plus 3.0   ', 14);
    }
    if (memcmp(target.firmwareVersion, 'iXtreme LT', 10) === 0 && target.type === 4) {
      memcpy(img.subarray(0x13e00), spoofBlockLt_q, 0x114);
      memset(sl.spoofOsig, 0, 32);
      for (k = 0; k < 20; k++) {
        sl.inquiry[k + 42] = img[k + 0x1ff00]!;
        sl.identify[k + 20] = img[k + 0x1ff00]!;
      }
      for (k = 0; k < 2; k++) {
        sl.inquiry[k + 38] = img[k + 0x1ff28]!;
        sl.inquiry[k + 40] = img[k + 0x1ff4c]!;
      }
    } else if (memcmp(target.firmwareVersion, 'LT-Plus', 7) === 0 && target.type === 4) {
      memcpy(img.subarray(0x13e00), spoofBlockLt_q, 0x114);
      memset(sl.spoofOsig, 0, 32);
      for (k = 0; k < 20; k++) {
        sl.inquiry[k + 42] = img[k + 0x1ff00]!;
        sl.identify[k + 20] = img[k + 0x1ff00]!;
      }
      for (k = 0; k < 2; k++) {
        sl.inquiry[k + 38] = img[k + 0x1ff28]!;
        sl.inquiry[k + 40] = img[k + 0x1ff4c]!;
      }
    } else if (memcmp(spoofMs25_bz, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'TSSTcorpDVD-ROM TS-H943Ams25', 28);
      memcpy(sl.inquiry, inqMs25_dp, 96);
      memcpy(sl.identify, idMs25_ks, 180);
    } else if (memcmp(spoofMs28, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'TSSTcorpDVD-ROM TS-H943Ams28', 28);
      memcpy(sl.inquiry, inqMs28_de, 96);
      memcpy(sl.identify, idMs28_r, 180);
    } else if (memcmp(spoofSata6243_fp, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'SATA    DVD-ROM         6243', 28);
      memcpy(sl.inquiry, inqSata6243_l, 96);
      memcpy(sl.identify, idSata6243_by, 180);
    } else if (memcmp(spoofVad6038_qw, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'PBDS    VAD6038-64930C      ', 28);
      memcpy(sl.inquiry, inqVad6038_an, 96);
      memcpy(sl.identify, idVad6038_n, 180);
    } else if (memcmp(spoofGdr0032_f, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'HL-DT-STDVD-ROM GDR3120L0032', 28);
      memcpy(sl.inquiry, inqGdr0032_ev, 96);
      memcpy(sl.identify, idGdr0032_j, 180);
    } else if (memcmp(spoofGdr0036_x, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'HL-DT-STDVD-ROM GDR3120L0036', 28);
      memcpy(sl.inquiry, inqGdr0036_ay, 96);
      memcpy(sl.identify, idGdr0036_w, 180);
    } else if (memcmp(spoofGdr0040_w, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'HL-DT-STDVD-ROM GDR3120L0040', 28);
      memcpy(sl.inquiry, inqGdr0040_b, 96);
      memcpy(sl.identify, idGdr0040_is, 180);
    } else if (memcmp(spoofGdr0046_rt, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'HL-DT-STDVD-ROM GDR3120L0046', 28);
      memcpy(sl.inquiry, inqGdr0046_j, 96);
      memcpy(sl.identify, idGdr0046_fl, 180);
    } else if (memcmp(spoofGdr0047_u, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'HL-DT-STDVD-ROM GDR3120L0047', 28);
      memcpy(sl.inquiry, inqGdr0047_t, 96);
      memcpy(sl.identify, idGdr0047_k, 180);
    } else if (memcmp(spoofGdr0058_bs, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'HL-DT-STDVD-ROM GDR3120L0058', 28);
      memcpy(sl.inquiry, inqGdr0058_bm, 96);
      memcpy(sl.identify, idGdr0058_aj, 180);
    } else if (memcmp(spoofGdr0059_f, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'HL-DT-STDVD-ROM GDR3120L0059', 28);
      memcpy(sl.inquiry, inqGdr0059, 96);
      memcpy(sl.identify, idGdr0059_r, 180);
    } else if (memcmp(spoofGdr0078_k, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'HL-DT-STDVD-ROM GDR3120L0078', 28);
      memcpy(sl.inquiry, inqGdr0078_m, 96);
      memcpy(sl.identify, idGdr0078_i, 180);
    } else if (memcmp(spoofGdr0079_y, img.subarray(0x13e00), 0x114) === 0) {
      memcpy(sl.spoofOsig, 'HL-DT-STDVD-ROM GDR3120L0079', 28);
      memcpy(sl.inquiry, inqGdr0079_ah, 96);
      memcpy(sl.identify, idGdr0079_m, 180);
    } else {
      memset(sl.spoofOsig, 0, 32);
      if (sl.type === 4) {
        for (k = 0; k < 20; k++) {
          sl.inquiry[k + 42] = img[k + 0x1ff00]!;
          sl.identify[k + 20] = img[k + 0x1ff00]!;
        }
        for (k = 0; k < 2; k++) {
          sl.inquiry[k + 38] = img[k + 0x1ff28]!;
          sl.inquiry[k + 40] = img[k + 0x1ff4c]!;
        }
      } else if (sl.type === 5) {
        for (k = 0; k < 20; k++) {
          sl.inquiry[k + 96] = img[k + 0x1ff00]!;
          sl.identify[k + 20] = img[k + 0x1ff00]!;
        }
        for (k = 0; k < 2; k++) {
          sl.inquiry[k + 52] = img[k + 0x1ff28]!;
          sl.inquiry[k + 54] = img[k + 0x1ff4c]!;
        }
      } else if (sl.type === 6) {
        if (
          sl.subtype === 1 ||
          sl.subtype === 2 ||
          sl.subtype === 5 ||
          sl.subtype === 6 ||
          sl.subtype === 7
        ) {
          for (k = 0; k < 20; k++) sl.inquiry[k + 96] = img[k + 0x3ff00]!;
          for (k = 0; k < 20; k += 2) {
            sl.identify[k + 20] = img[k + 0x3ff01]!;
            sl.identify[k + 21] = img[k + 0x3ff00]!;
          }
          for (k = 0; k < 2; k++) {
            sl.inquiry[k + 52] = img[k + 0x3ff28]!;
            sl.inquiry[k + 54] = img[k + 0x3ff4c]!;
          }
        } else {
          for (k = 0; k < 20; k++) sl.inquiry[k + 96] = img[k + 0x3ff00]!;
        }
      } else if (sl.type === 7) {
        if (sl.subtype === 1 || sl.subtype === 2) {
          for (k = 0; k < 20; k++) sl.inquiry[k + 96] = img[k + 0x1ff00]!;
          for (k = 0; k < 20; k += 2) {
            sl.identify[k + 20] = img[k + 0x1ff01]!;
            sl.identify[k + 21] = img[k + 0x1ff00]!;
          }
          for (k = 0; k < 2; k++) {
            sl.inquiry[k + 52] = img[k + 0x1ff28]!;
            sl.inquiry[k + 54] = img[k + 0x1ff4c]!;
          }
        } else {
          for (k = 0; k < 20; k++) sl.inquiry[k + 96] = img[k + 0x1ff00]!;
        }
      }
    }
    memcpy(sl.serial, img.subarray(0x1ff00), 224);
    sl.serialOffset = 0x1ff00;
    if (sl.type === 6) {
      memcpy(sl.serial, img.subarray(0x3ff00), 0x100);
      sl.serialOffset = 0x3ff00;
    }
    if (sl.type === 7) {
      memcpy(sl.serial, img.subarray(0x1ff00), 80);
      sl.serialOffset = 0x1ff00;
    }
  }

  // The original's chain of memcmp(spoofOsig, "...", 28) tests, in the table's order.
  for (const [osig, type, subtype] of SPOOF_OSIGS) {
    if (memcmp(sl.spoofOsig, osig, 28) === 0) {
      sl.spoofType = type;
      sl.spoofSubtype = subtype;
      break;
    }
  }
  if (memcmp(sl.osig, sl.spoofOsig, 28) === 0) {
    memset(sl.spoofOsig, 0, 32);
    sl.spoofType = 0;
    sl.spoofSubtype = 0;
  }
  let offset = '0x' + hex4(sl.keyOffset);
  if (
    sl.keyOffset === 0x1c000 ||
    sl.keyOffset === 0x1e000 ||
    sl.keyOffset === 0x1b000 ||
    sl.keyOffset === 0x1a000 ||
    sl.keyOffset === 0x2a000
  )
    offset = 'n/a';
  const keyText = keyHex(sl.key);
  this.logTextBox.AppendText('Drive key @ ' + offset + ' ' + keyText + '\r\n');
  this.logTextBox.AppendText('Firmware Osig: [' + cString(sl.osig) + ']' + '\r\n');
  if (sl.spoofType !== 0) {
    this.logTextBox.AppendText('Spoofed As:' + '    [' + cString(sl.spoofOsig) + ']' + '\r\n');
  }
  return 1;
};

// -------------------------------------------------------------------------------------------------
// Opening and loading

Form1.prototype.LoadFirmwareFile = async function (this: Form1, file: File, slot: number): Promise<number> {
  // LoadFirmwareFile
  let load = 1;
  if (slot === 5) {
    slot = 0;
    load = 0;
  }
  const sp = this.slotPointers[slot]!;
  sp.clear();
  // The original turns the path into a long path name and its file name; the file's name stands for both.
  const path = file.name;
  setCString(sp.filePath, path);
  setCString(sp.fileName, path);
  this.logTextBox.AppendText('Loading firmware file ' + path + '\r\n');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = getHashFromBuffer(bytes, bytes.length);
  sp.fileMd5.set(getDigestFromBuffer(bytes, bytes.length));
  this.logTextBox.AppendText('MD5 hash:  ' + hash + '\r\n');
  await this.ReportGenuineFirmware(hash);
  // The result is not tested: a file that isn't 256 KB is reported and the slot's old image is parsed.
  await this.ReadFirmwareImageFile(bytes, slot);
  let parsed = await this.ParseFirmwareImage(slot);
  if (parsed === 2) parsed = await this.ParseFirmwareImage(slot);
  if (parsed === 3) {
    if (slot === 0) {
      this.ClearSourceFirmwareInfo();
      this.ShowSourceKreonInfo();
      this.mainTabControl.SelectedTab = this.Firmtools;
      return 0;
    }
    if (slot === 1) {
      this.ClearTargetFields();
      this.ShowKreonTargetInfo();
      this.mainTabControl.SelectedTab = this.Firmtools;
      return 0;
    }
  }
  if (parsed === 0) {
    if (slot === 0) this.ClearSourceFirmwareInfo();
    if (slot === 1) this.ClearTargetFields();
    this.logTextBox.AppendText('Parse Failed !' + '\r\n\r\n');
    return 0;
  }
  this.logTextBox.AppendText('Firmware is:  ' + FormatAsciiText32(sp.firmwareVersion) + '\r\n');
  if (slot === 0) {
    this.ClearSourceFirmwareInfo();
    this.ShowSourceFirmwareInfo();
    if (this.slotPointers[0]!.type === 4 && load === 1) await this.CheckSourceSerialInfo();
    if (load === 1) {
      this.mainTabControl.SelectedTab = this.Firmtools;
      if ((await this.AutoLoadLtPlusTarget()) === 1) {
        await this.SpoofTargetFromSource();
        this.ApplyTargetInfoToImage();
        this.ShowTargetFirmwareInfo();
      }
    }
  } else if (slot === 1) {
    this.ClearTargetFields();
    this.ShowTargetFirmwareInfo();
  }
  if (this.slotPointers[0]!.type && this.slotPointers[1]!.type) this.spoofSourceToTargetButton.Enabled = true;
  this.mainTabControl.SelectedTab = this.Firmtools;
  return 1;
};

Form1.prototype.LoadFirmwareBuffer = async function (
  this: Form1,
  firmwarePath: string,
  slot: number,
  data: Uint8Array,
): Promise<number> {
  // LoadFirmwareBuffer
  let load = 1;
  if (slot === 5) {
    slot = 0;
    load = 0;
  }
  this.logTextBox.AppendText('Loading firmware from buffer' + '\r\n');
  const sp = this.slotPointers[slot]!;
  sp.clear();
  if (firmwarePath !== '') {
    setCString(sp.filePath, firmwarePath);
    setCString(sp.fileName, GetFileName(firmwarePath));
  }
  this.slotData[slot]!.image.set(data.subarray(0, FIRMWARE_IMAGE_SIZE));
  const parsed = await this.ParseFirmwareImage(slot);
  if (parsed === 3) {
    if (slot === 0) {
      this.ClearSourceFirmwareInfo();
      this.ShowSourceKreonInfo();
      this.mainTabControl.SelectedTab = this.Firmtools;
      return 0;
    }
    if (slot === 1) {
      this.ClearTargetFields();
      this.ShowKreonTargetInfo();
      this.mainTabControl.SelectedTab = this.Firmtools;
      return 0;
    }
  }
  if (parsed === 0) {
    if (slot === 0) this.ClearSourceFirmwareInfo();
    if (slot === 1) this.ClearTargetFields();
    this.logTextBox.AppendText('Parse Failed !' + '\r\n\r\n');
    return 0;
  }
  this.logTextBox.AppendText('Firmware is:  ' + FormatAsciiText32(sp.firmwareVersion) + '\r\n');
  if (slot === 0) {
    this.ClearSourceFirmwareInfo();
    this.ShowSourceFirmwareInfo();
    if (this.isKeyDbDisabled !== true) await this.AddSourceKeyToDatabase();
    if (this.slotPointers[0]!.type === 4) await this.CheckSourceSerialInfo();
    if (load === 1) {
      this.mainTabControl.SelectedTab = this.Firmtools;
      if ((await this.AutoLoadLtPlusTarget()) === 1) {
        await this.SpoofTargetFromSource();
        this.ApplyTargetInfoToImage();
        this.ShowTargetFirmwareInfo();
      }
    }
  } else if (slot === 1) {
    this.ClearTargetFields();
    this.ShowTargetFirmwareInfo();
  }
  if (this.slotPointers[0]!.type && this.slotPointers[1]!.type) this.spoofSourceToTargetButton.Enabled = true;
  this.mainTabControl.SelectedTab = this.Firmtools;
  return 1;
};

Form1.prototype.ReadFirmwareImageFile = async function (
  this: Form1,
  data: Uint8Array,
  slot: number,
): Promise<number> {
  // ReadFirmwareImageFile. Dropped: the box "Firmware file not found" (fopen fails) and "Firmware file should be
  // 256Kbytes" (fread comes up short): the file was opened and read whole by the caller.
  if (data.length !== FIRMWARE_IMAGE_SIZE) {
    await MessageBox.Show(
      'Firmware file must be 256Kb',
      'Parse Firmware',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    return 0;
  }
  this.slotData[slot]!.image.set(data);
  return 1;
};

Form1.prototype.ReportGenuineFirmware = async function (this: Form1, hash: string): Promise<number> {
  // ReportGenuineFirmware (the original's if-chain on each hash is the table's rows, in order)
  for (const [known, text, is0800, result] of GENUINE_FIRMWARE) {
    if (hash !== known) continue;
    this.logTextBox.AppendText(text + '\r\n');
    if (is0800) {
      await MessageBox.Show(
        '0800 f/w should not be used in a console, it is for external use only',
        'Warning',
        MessageBoxButtons.OK,
      );
      this.is0800FirmwareLoaded = true;
    }
    return result;
  }
  return 0;
};

// -------------------------------------------------------------------------------------------------
// Showing and clearing a slot's information

/** The names the original's revision labels take for each type: [vendor, model, rev by subtype]. */
const REVISIONS: Readonly<Record<number, readonly [string, string, Readonly<Record<number, string>>]>> = {
  1: ['Samsung', 'TS-H943A', { 1: 'MS25', 2: 'MS28' }],
  2: [
    'Hitachi',
    'GDR3120L',
    {
      1: '0032',
      2: '0036',
      3: '0040',
      4: '0046',
      5: '0047',
      6: '0058',
      7: '0059',
      8: '0078',
      9: '0078',
      10: '0078',
      11: '0078',
      12: '0079',
      13: '0079',
      14: '0079',
      15: '0079',
    },
  ],
  3: ['Benq', 'VAD6038', { 1: '62430C', 2: '64930C', 3: '04421C' }],
  4: ['Lite-On', 'DG-16D2S', { 1: '74850C', 2: '83850C', 3: '83850Cv2', 4: '93450C', 5: '02510C' }],
  5: ['Lite-On', 'DG-16D4S', { 1: '9504', 2: '0225', 3: '0401', 4: '0272', 5: '1071' }],
  6: ['Lite-On', 'DG-16D5S', { 1: '1175', 2: '1532', 3: '0500', 4: '0502', 5: '0225', 6: '0401', 7: '1071' }],
  7: [
    'Xecuter',
    'LTU2',
    { 1: '1175', 2: '1532', 3: '0500', 4: '0502', 5: '0272', 6: '0225', 7: '0401', 8: '1071' },
  ],
};

/**
 * What ShowSourceFirmwareInfo and ShowTargetFirmwareInfo set alike: the same code over slot 0 and the Source's
 * controls, or slot 1 and the Target's (and their advanced-view copies).
 */
function showSlotInfo(form: Form1, side: 'source' | 'target'): void {
  const slot = form.slotPointers[side === 'source' ? 0 : 1]!;
  const adv = side === 'source' ? ('advSource' as const) : ('advTarget' as const);
  if (slot.type === slot.spoofType && slot.subtype === slot.spoofSubtype) {
    memset(slot.spoofOsig, 0, 28);
    slot.spoofType = 0;
    slot.spoofSubtype = 0;
  }
  form[`${side}KeyOffsetLabel`].Text = hex4(slot.keyOffset);
  if (
    slot.keyOffset === 0x1c000 ||
    slot.keyOffset === 0x1e000 ||
    slot.keyOffset === 0x1a000 ||
    slot.keyOffset === 0x1b000 ||
    slot.keyOffset === 0x2a000
  )
    form[`${side}KeyOffsetLabel`].Text = 'n/a';
  form[`${adv}KeyOffsetLabel`].Text = form[`${side}KeyOffsetLabel`].Text;
  form[`${side}KeyTextBox`].Text = keyHex(slot.key);
  form[`${adv}KeyTextBox`].Text = form[`${side}KeyTextBox`].Text;
  form[`${side}OsigLabel`].Text = '[' + cString(slot.osig) + ']';
  form[`${adv}OsigLabel`].Text = form[`${side}OsigLabel`].Text;
  if (slot.type === 2) {
    form[`${side}ChecksumLabel`].Text = '0x' + slot.fwChecksum.toString(16).toUpperCase().padStart(8, '0');
    form[`${adv}ChecksumLabel`].Text = form[`${side}ChecksumLabel`].Text;
  }
  form[`${side}SpoofOsigLabel`].Text = '[' + cString(slot.spoofOsig) + ']';
  form[`${adv}SpoofOsigLabel`].Text = form[`${side}SpoofOsigLabel`].Text;
  const spoofed = slot.spoofSubtype !== 0;
  form[`${adv}SpoofCaptionLabel`].Visible = spoofed;
  form[`${side}SpoofCaptionLabel`].Visible = spoofed;
  form[`${side}SpoofOsigLabel`].Visible = spoofed;
  form[`${adv}SpoofOsigLabel`].Visible = spoofed;
  form[`${side}PathTextBox`].Text = cString(slot.filePath);
  form[`${adv}PathTextBox`].Text = form[`${side}PathTextBox`].Text;
  const names = REVISIONS[slot.type];
  if (names) {
    form[`${side}VendorLabel`].Text = names[0];
    form[`${side}ModelLabel`].Text = names[1];
    // A subtype with no name leaves the revision label as it was.
    const rev = names[2][slot.subtype];
    if (rev !== undefined) form[`${side}RevLabel`].Text = rev;
  }
  form[`${adv}VendorLabel`].Text = form[`${side}VendorLabel`].Text;
  form[`${adv}ModelLabel`].Text = form[`${side}ModelLabel`].Text;
  form[`${adv}RevLabel`].Text = form[`${side}RevLabel`].Text;
  form[`${side}FirmwareTypeLabel`].Text = FormatAsciiText32(slot.firmwareVersion);
  form[`${adv}FirmwareTypeLabel`].Text = form[`${side}FirmwareTypeLabel`].Text;
  form[`${side}InquiryTextBox`].Text = FormatHexDump(slot.inquiry, 96, 0);
  if (slot.type === 6 || slot.type === 5 || slot.type === 7)
    form[`${side}InquiryTextBox`].Text = FormatHexDump(slot.inquiry, 116, 0);
  form[`${side}IdentifyTextBox`].Text = FormatHexDump(slot.identify, 0xb4, 0);
  let serial = '';
  if (slot.type === 3 || slot.type === 4) serial = FormatHexDump(slot.serial, 80, 0);
  else if (slot.type === 5) serial = FormatHexDump(slot.serial, 0xe0, 0);
  else if (slot.type === 6) serial = FormatHexDump(slot.serial, 96, 0);
  else if (slot.type === 7) serial = FormatHexDump(slot.serial, 96, 0);
  else if (slot.type === 2) serial = FormatHexDump(slot.serial, 20, 0);
  form[`${side}SerialTextBox`].Text = serial;
}

Form1.prototype.ShowSourceFirmwareInfo = function (this: Form1): void {
  // ShowSourceFirmwareInfo (with ShowTargetFirmwareInfo, over showSlotInfo)
  showSlotInfo(this, 'source');
  this.DumpDrive.Enabled = true;
  this.sourceClearMenuItem.Enabled = true;
  this.sourceUpdateKeyDbMenuItem.Enabled = true;
  this.sourceHistoryMenuItem.Enabled = true;
  this.sourceVerifyKeyMenuItem.Enabled = true;
  this.sourceAutoLtPlusMenuItem.Enabled = true;
};

Form1.prototype.ClearSourceFirmwareInfo = function (this: Form1): void {
  // ClearSourceFirmwareInfo
  this.advSourceKeyTextBox.Text = '';
  this.sourceInquiryTextBox.Text = '';
  this.sourceKeyTextBox.Text = '';
  this.sourceIdentifyTextBox.Text = '';
  this.sourceSerialTextBox.Text = '';
  this.sourcePathTextBox.Text = '';
  this.advSourcePathTextBox.Text = '';
  this.sourceVendorLabel.Text = '';
  this.sourceModelLabel.Text = '';
  this.sourceRevLabel.Text = '';
  this.sourceFirmwareTypeLabel.Text = '';
  this.advSourceFirmwareTypeLabel.Text = '';
  this.advSourceRevLabel.Text = '';
  this.advSourceModelLabel.Text = '';
  this.advSourceVendorLabel.Text = '';
  this.sourceKeyOffsetLabel.Text = '';
  this.advSourceKeyOffsetLabel.Text = '';
  this.advSourceSpoofOsigLabel.Text = '';
  this.sourceSpoofOsigLabel.Text = '';
  this.sourceOsigLabel.Text = '';
  this.advSourceOsigLabel.Text = '';
  this.sourceChecksumLabel.Text = '';
  this.advSourceChecksumLabel.Text = '';
  this.spoofSourceToTargetButton.Enabled = false;
  this.isTargetSpoofed = false;
  this.DumpDrive.Enabled = false;
  this.sourceClearMenuItem.Enabled = false;
  this.sourceUpdateKeyDbMenuItem.Enabled = false;
  this.sourceHistoryMenuItem.Enabled = false;
  this.sourceVerifyKeyMenuItem.Enabled = false;
  this.sourceAutoLtPlusMenuItem.Enabled = false;
};

Form1.prototype.ShowTargetFirmwareInfo = function (this: Form1): void {
  // ShowTargetFirmwareInfo (with ShowSourceFirmwareInfo, over showSlotInfo)
  showSlotInfo(this, 'target');
  this.manualSpoofingButton.Enabled = true;
  this.SaveTarget.Enabled = true;
  this.targetClearMenuItem.Enabled = true;
  if (this.slotPointers[1]!.type === 4) this.targetSaveDummyMenuItem.Enabled = true;
  this.targetVerifyKeyMenuItem.Enabled = true;
  this.targetWriteKeyMenuItem.Enabled = true;
  if (this.slotPointers[1]!.type === 6 || this.slotPointers[1]!.type === 7) {
    this.targetKeyCrMenuItem.Enabled = true;
    this.targetKeyCrMenuItem.Visible = true;
  }
};

Form1.prototype.ClearTargetFields = function (this: Form1): void {
  // ClearTargetFields
  this.advTargetKeyTextBox.Text = '';
  this.targetInquiryTextBox.Text = '';
  this.targetIdentifyTextBox.Text = '';
  this.targetKeyTextBox.Text = '';
  this.targetSerialTextBox.Text = '';
  this.targetPathTextBox.Text = '';
  this.advTargetPathTextBox.Text = '';
  this.advTargetFirmwareTypeLabel.Text = '';
  this.targetRevLabel.Text = '';
  this.targetModelLabel.Text = '';
  this.targetVendorLabel.Text = '';
  this.targetFirmwareTypeLabel.Text = '';
  this.advTargetRevLabel.Text = '';
  this.advTargetModelLabel.Text = '';
  this.advTargetVendorLabel.Text = '';
  this.targetOsigLabel.Text = '';
  this.targetSpoofOsigLabel.Text = '';
  this.advTargetOsigLabel.Text = '';
  this.advTargetSpoofOsigLabel.Text = '';
  this.targetKeyOffsetLabel.Text = '';
  this.advTargetKeyOffsetLabel.Text = '';
  this.targetChecksumLabel.Text = '';
  this.advTargetChecksumLabel.Text = '';
  this.SaveTarget.Enabled = false;
  this.spoofSourceToTargetButton.Enabled = false;
  this.manualSpoofingButton.Enabled = false;
  this.targetClearMenuItem.Enabled = false;
  this.targetSaveDummyMenuItem.Enabled = false;
  this.targetVerifyKeyMenuItem.Enabled = false;
  this.targetWriteKeyMenuItem.Enabled = false;
  this.targetKeyCrMenuItem.Enabled = false;
  this.targetKeyCrMenuItem.Visible = false;
  this.isTargetSpoofed = false;
  this.is0800FirmwareLoaded = false;
};

// -------------------------------------------------------------------------------------------------
// Spoofing

/** Where the 16 bytes of a Lite-On drive key are scattered in the key sector, from the key offset. */
const KEY_SCATTER = [
  0x138, 0xaec, 0x742, 0x680, 0xecd, 0xb34, 0x83f, 0x725, 0x52a, 0x201, 0x9df, 0x23, 0x4a0, 0x59a, 0x3fe,
  0xf49,
];

Form1.prototype.SpoofTargetFromSource = async function (this: Form1): Promise<number> {
  // SpoofTargetFromSource: slot 0 is the Source and slot 1 the Target.
  const source = this.slotPointers[0]!;
  const target = this.slotPointers[1]!;
  const sourceImage = this.slotData[0]!.image;
  const targetImage = this.slotData[1]!.image;
  if (source.type === 0) {
    await MessageBox.Show(
      'No Source f/w loaded',
      'Spoof Target',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    return 0;
  }
  if (target.type === 0) {
    await MessageBox.Show(
      'No Target f/w loaded',
      'Spoof Target',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    return 0;
  }
  this.logTextBox.AppendText('Spoofing Target' + '\r\n');
  if (memcmp(target.key, source.key, 16)) {
    memcpy(target.key, source.key, 16);
    this.logTextBox.AppendText('DVD Key copied to target' + '\r\n');
  } else this.logTextBox.AppendText('DVD Key already matches' + '\r\n');
  if (target.type === 5) {
    memcpy(targetImage.subarray(0x2a000), sourceImage.subarray(0x2a000), 0x1000);
    this.logTextBox.AppendText('Key Sector copied from Source to Target' + '\r\n');
  }
  if (source.type === 6) {
    if (target.type === 6) {
      memcpy(targetImage.subarray(0xf400), sourceImage.subarray(0xf400), 0xbf3);
      memcpy(targetImage.subarray(0x1f200), sourceImage.subarray(0x1f200), 0xdf4);
      memcpy(targetImage.subarray(0x2f200), sourceImage.subarray(0x2f200), 0xb5b);
    }
    if (target.type === 7) {
      for (let i = 0; i < 0xbf3; i++) targetImage[i + 0x2d900] = sourceImage[i + 0xf400]! ^ ltu2Xor1[i]!;
      for (let i = 0; i < 0xdf4; i++) targetImage[i + 0x2e4f3] = sourceImage[i + 0x1f200]! ^ ltu2Xor2_b[i]!;
      for (let i = 0; i < 0xb5b; i++) targetImage[i + 0x2f2e7] = sourceImage[i + 0x2f200]! ^ ltu2Xor3_j[i]!;
      memcpy(targetImage.subarray(0x1ff00), sourceImage.subarray(0x3ff00), 80);
      memcpy(target.serial, source.serial, 80);
    }
  }
  if (source.type === 7) {
    if (target.type === 7) memcpy(targetImage.subarray(0x2d900), sourceImage.subarray(0x2d900), 0x2542);
    if (target.type === 6) {
      for (let i = 0; i < 0xbf3; i++) targetImage[i + 0xf400] = sourceImage[i + 0x2d900]! ^ ltu2Xor1[i]!;
      for (let i = 0; i < 0xdf4; i++) targetImage[i + 0x1f200] = sourceImage[i + 0x2e4f3]! ^ ltu2Xor2_b[i]!;
      for (let i = 0; i < 0xb5b; i++) targetImage[i + 0x2f200] = sourceImage[i + 0x2f2e7]! ^ ltu2Xor3_j[i]!;
      memcpy(targetImage.subarray(0x3ff00), sourceImage.subarray(0x1ff00), 80);
      memcpy(target.serial, source.serial, 80);
    }
  }
  if (source.spoofType === 0) {
    memcpy(target.spoofOsig, source.osig, 28);
    target.spoofType = source.type;
    target.spoofSubtype = source.subtype;
  } else {
    memcpy(target.spoofOsig, source.spoofOsig, 28);
    target.spoofType = source.spoofType;
    target.spoofSubtype = source.spoofSubtype;
  }
  if (target.type === 4 && memcmp(target.firmwareVersion, 'iXtreme LT', 10) === 0)
    this.logTextBox.AppendText('Target is LT - ID strings not copied to Target' + '\r\n');
  else if (target.type === 4 && memcmp(target.firmwareVersion, 'LT-Plus', 7) === 0)
    this.logTextBox.AppendText('Target is LT - ID strings not copied to Target' + '\r\n');
  else if (target.type === 4 && target.subtype === 5)
    this.logTextBox.AppendText('Target is LT - ID strings not copied to Target' + '\r\n');
  else if (target.type === 5)
    this.logTextBox.AppendText('Target is LT - ID strings not copied to Target' + '\r\n');
  else if (target.type === 3 && target.subtype === 3)
    this.logTextBox.AppendText('Target is LT - ID strings not copied to Target' + '\r\n');
  else if (memcmp(target.inquiry, source.inquiry, 96)) {
    memcpy(target.inquiry, source.inquiry, 96);
    this.logTextBox.AppendText('Inquiry string copied to Target' + '\r\n');
    memcpy(target.identify, source.identify, 0xb4);
    this.logTextBox.AppendText('Identify string copied to Target' + '\r\n');
  } else if (memcmp(target.inquiry, source.inquiry, 116)) {
    memcpy(target.inquiry, source.inquiry, 116);
    this.logTextBox.AppendText('Inquiry string copied to Target' + '\r\n');
    memcpy(target.identify, source.identify, 0xb4);
    this.logTextBox.AppendText('Identify string copied to Target' + '\r\n');
  } else this.logTextBox.AppendText('ID strings already match' + '\r\n');
  if (source.type === target.type && memcmp(target.serial, source.serial, 80)) {
    if (target.type === 2) memcpy(target.serial, source.serial, 20);
    else if (target.type === 3 && target.subtype !== 3) memcpy(target.serial, source.serial, 80);
    else if (target.type === 4 && target.subtype !== 5) memcpy(target.serial, source.serial, 80);
    else if (target.type === 5) {
      memcpy(target.serial, source.serial, 80);
      if (source.serial[0x80]) memcpy(target.serial, source.serial, 0x90);
      if (source.serial[0x9f]) memcpy(target.serial, source.serial, 0xe0);
    } else if (target.type === 6) memcpy(target.serial, source.serial, 0x100);
    else if (target.type === 7) memcpy(target.serial, source.serial, 80);
    if (target.type !== 1 && target.type === 4 && target.subtype !== 5)
      this.logTextBox.AppendText('Serial data copied from Source to Target' + '\r\n');
  } else if (memcmp(target.serial, source.serial, 80) === 0 && target.type !== 1)
    this.logTextBox.AppendText('Serial data already matches' + '\r\n');
  this.logTextBox.AppendText('\r\n');
  const clearSpoof = (): void => {
    memset(target.spoofOsig, 0, 32);
    target.spoofType = 0;
    target.spoofSubtype = 0;
  };
  if (memcmp(target.osig, target.spoofOsig, 28) === 0) clearSpoof();
  if (target.type === 4 && target.spoofType === 4) clearSpoof();
  if (target.type === 4 && memcmp(target.firmwareVersion, 'iXtreme LT', 10) === 0) clearSpoof();
  if (target.type === 4 && memcmp(target.firmwareVersion, 'LT-Plus', 7) === 0) clearSpoof();
  if (target.type === 5) clearSpoof();
  if (target.type === 4 && target.subtype === 5) clearSpoof();
  if (target.type === 3 && target.subtype === 3) clearSpoof();
  this.isTargetSpoofed = true;
  return 1;
};

Form1.prototype.ApplyTargetInfoToImage = function (this: Form1): number {
  // ApplyTargetInfoToImage: the Target's information (its INQUIRY, IDENTIFY, key, serial) written into its image.
  const target = this.slotPointers[1]!;
  const img = this.slotData[1]!.image;
  const ident = new Uint8Array(180);
  if (target.type === 1) {
    memcpy(img.subarray(target.inquiryOffset), target.inquiry, 96);
    memcpy(img.subarray(target.identifyOffset), target.identify, 0xb4);
    memcpy(img.subarray(target.keyOffset), target.key, 16);
  }
  if (target.type === 2) {
    memcpy(img.subarray(target.inquiryOffset), target.inquiry, 96);
    memcpy(img.subarray(target.identifyOffset), target.identify, 0xb4);
    memcpy(img.subarray(target.keyOffset), target.key, 16);
    memcpy(img.subarray(target.serialOffset), target.serial, 20);
    img[0x3e7fc] = target.fwChecksum & 0xff;
    img[0x3e7fd] = (target.fwChecksum & 0xff00) >>> 8;
    img[0x3e7fe] = (target.fwChecksum & 0xff0000) >>> 16;
    img[0x3e7ff] = (target.fwChecksum & 0xff000000) >>> 24;
  }
  if (target.type === 3) {
    memcpy(img.subarray(target.inquiryOffset), target.inquiry, 96);
    memcpy(img.subarray(target.inquiryOffset + 0x10000), target.inquiry, 96);
    memcpy(img.subarray(target.inquiryOffset + 0x20000), target.inquiry, 96);
    memcpy(img.subarray(target.inquiryOffset + 0x30000), target.inquiry, 96);
    memcpy(ident, target.identify, 0xb4);
    for (let i = 20; i < 93; i += 2) {
      ident[i + 1] = target.identify[i]!;
      ident[i] = target.identify[i + 1]!;
    }
    memcpy(img.subarray(target.identifyOffset), ident, 0xb4);
    memcpy(img.subarray(target.identifyOffset + 0x10000), ident, 0xb4);
    memcpy(img.subarray(target.identifyOffset + 0x20000), ident, 0xb4);
    memcpy(img.subarray(target.identifyOffset + 0x30000), ident, 0xb4);
    memcpy(img.subarray(target.keyOffset), target.key, 16);
    memcpy(img.subarray(target.serialOffset), target.serial, 80);
  }
  if (target.type === 4) {
    for (let n = 0; n < 16; n++) img[target.keyOffset + KEY_SCATTER[n]!] = target.key[n]!;
    if (target.subtype === 5) {
      this.logTextBox.AppendText('Target rev is LT 02510C, serial info not copied' + '\r\n');
      return 1;
    }
    memcpy(img.subarray(target.serialOffset), target.serial, 80);
    if (memcmp(target.firmwareVersion, 'iXtreme LT', 10) === 0) {
      memset(target.spoofOsig, 0, 32);
      target.spoofType = 0;
      target.spoofSubtype = 0;
      for (let i = 0; i < 20; i++) {
        target.inquiry[i + 42] = img[i + 0x1ff00]!;
        target.identify[i + 20] = img[i + 0x1ff00]!;
      }
      for (let i = 0; i < 2; i++) {
        target.inquiry[i + 38] = img[i + 0x1ff28]!;
        target.inquiry[i + 40] = img[i + 0x1ff4c]!;
      }
    } else if (memcmp(target.firmwareVersion, 'LT-Plus', 7) === 0) {
      memset(target.spoofOsig, 0, 32);
      target.spoofType = 0;
      target.spoofSubtype = 0;
      for (let i = 0; i < 20; i++) {
        target.inquiry[i + 42] = img[i + 0x1ff00]!;
        target.identify[i + 20] = img[i + 0x1ff00]!;
      }
      for (let i = 0; i < 2; i++) {
        target.inquiry[i + 38] = img[i + 0x1ff28]!;
        target.inquiry[i + 40] = img[i + 0x1ff4c]!;
      }
    } else if (target.spoofType === 1) {
      if (target.spoofSubtype === 1) memcpy(img.subarray(0x13e00), spoofMs25_bz, 0x114);
      else if (target.spoofSubtype === 2) memcpy(img.subarray(0x13e00), spoofMs28, 0x114);
    } else if (target.spoofType === 2) {
      // Subtypes 8 to 11 are the 0078 spoof block, 12 to 15 the 0079 one.
      if (target.spoofSubtype === 1) memcpy(img.subarray(0x13e00), spoofGdr0032_f, 0x114);
      else if (target.spoofSubtype === 2) memcpy(img.subarray(0x13e00), spoofGdr0036_x, 0x114);
      else if (target.spoofSubtype === 3) memcpy(img.subarray(0x13e00), spoofGdr0040_w, 0x114);
      else if (target.spoofSubtype === 4) memcpy(img.subarray(0x13e00), spoofGdr0046_rt, 0x114);
      else if (target.spoofSubtype === 5) memcpy(img.subarray(0x13e00), spoofGdr0047_u, 0x114);
      else if (target.spoofSubtype === 6) memcpy(img.subarray(0x13e00), spoofGdr0058_bs, 0x114);
      else if (target.spoofSubtype === 7) memcpy(img.subarray(0x13e00), spoofGdr0059_f, 0x114);
      else if (target.spoofSubtype >= 8 && target.spoofSubtype <= 11)
        memcpy(img.subarray(0x13e00), spoofGdr0078_k, 0x114);
      else if (target.spoofSubtype >= 12 && target.spoofSubtype <= 15)
        memcpy(img.subarray(0x13e00), spoofGdr0079_y, 0x114);
    } else if (target.spoofType === 3) {
      if (target.spoofSubtype === 1) memcpy(img.subarray(0x13e00), spoofSata6243_fp, 0x114);
      else if (target.spoofSubtype === 2) memcpy(img.subarray(0x13e00), spoofVad6038_qw, 0x114);
    } else if (target.spoofType === 0) {
      for (let i = 0; i < 20; i++) {
        target.inquiry[i + 42] = img[i + 0x1ff00]!;
        target.identify[i + 20] = img[i + 0x1ff00]!;
      }
      for (let i = 0; i < 2; i++) {
        target.inquiry[i + 38] = img[i + 0x1ff28]!;
        target.inquiry[i + 40] = img[i + 0x1ff4c]!;
      }
    }
  }
  if (target.type === 5) {
    if (target.subtype === 1) {
      target.serial[0x11] = 0;
      target.serial[0x12] = 0;
      target.serial[0x13] = 0;
    } else if (target.subtype === 2 && img[0x1f000] === 0x60) {
      target.serial[0x11] = 0;
      target.serial[0x12] = 0;
      target.serial[0x13] = 0;
    } else {
      target.serial[0x11] = 32;
      target.serial[0x12] = 32;
      target.serial[0x13] = 32;
    }
    memcpy(img.subarray(target.serialOffset), target.serial, 80);
    if (target.serial[0x80]) memcpy(img.subarray(target.serialOffset), target.serial, 0x90);
    if (target.serial[0x9f]) memcpy(img.subarray(target.serialOffset), target.serial, 0xe0);
    const source = this.slotData[0]!.image;
    const targetImage = this.slotData[1]!.image;
    if (source[0x3f000]) {
      targetImage[0x3f000] = source[0x3f000];
      targetImage[0x3f001] = source[0x3f001]!;
      if (source[0x3f002] !== 0xe5 && targetImage[0x3f002] !== 0xe5 && source[0x3f002]) {
        targetImage[0x3f002] = source[0x3f002];
        targetImage[0x3f003] = source[0x3f003]!;
        if (source[0x3f004] !== 0xe5 && targetImage[0x3f004] !== 0xe5 && source[0x3f004]) {
          targetImage[0x3f004] = source[0x3f004];
          targetImage[0x3f005] = source[0x3f005]!;
        }
      }
    }
  }
  if (target.type === 6) {
    EncodeLtuKey(target.key, this.slotData[1]!.image.subarray(0x1eff0));
    memcpy(img.subarray(target.serialOffset), target.serial, 0x100);
    if (target.subtype === 1 || target.subtype === 2) {
      for (let i = 0; i < 20; i++) target.inquiry[i + 96] = target.serial[i]!;
      for (let i = 0; i < 20; i += 2) {
        target.identify[i + 20] = target.serial[i + 1]!;
        target.identify[i + 21] = target.serial[i]!;
      }
      for (let i = 0; i < 2; i++) {
        target.inquiry[i + 52] = target.serial[i + 40]!;
        target.inquiry[i + 54] = target.serial[i + 76]!;
      }
    } else {
      for (let i = 0; i < 20; i++) target.inquiry[i + 96] = target.serial[i]!;
    }
  }
  if (target.type === 7) {
    for (let n = 0; n < 16; n++) img[target.keyOffset + KEY_SCATTER[n]!] = target.key[n]!;
    memcpy(img.subarray(target.serialOffset), target.serial, 80);
    if (target.subtype === 1 || target.subtype === 2) {
      for (let i = 0; i < 20; i++) target.inquiry[i + 96] = target.serial[i]!;
      for (let i = 0; i < 20; i += 2) {
        target.identify[i + 20] = target.serial[i + 1]!;
        target.identify[i + 21] = target.serial[i]!;
      }
      for (let i = 0; i < 2; i++) {
        target.inquiry[i + 52] = target.serial[i + 40]!;
        target.inquiry[i + 54] = target.serial[i + 76]!;
      }
    } else {
      for (let i = 0; i < 20; i++) target.inquiry[i + 96] = target.serial[i]!;
    }
  }
  return 1;
};

Form1.prototype.CheckSourceSerialInfo = async function (this: Form1): Promise<void> {
  // CheckSourceSerialInfo
  const source = this.slotPointers[0]!;
  if (source.type === 4 && source.subtype === 5) return;
  const serial = source.serial;
  if (
    serial[24] === serial[25] &&
    serial[24] === serial[26] &&
    serial[24] === serial[27] &&
    serial[44] === serial[45] &&
    serial[44] === serial[46] &&
    serial[44] === serial[47]
  ) {
    let msg = cString(source.fileName) + ' is missing some drive specific information.     ' + '\n\n';
    msg += 'If this is an old dummy.bin that predates ix1.5 then' + '\n';
    msg += 'if possible you should re-extract your drive info again' + '\n';
    msg += 'with the latest tools..' + '\n';
    msg += '        1. JungleFlasherEx, this tool - DVDKey32 Tab' + '\n';
    msg += '        2. Dosflash 1.7+' + '\n';
    msg += '        3. DVDKey32 0.7+' + '\n';
    msg += 'You can rebuild the serial info if you have the original' + '\n';
    msg += 'drive available. Tick advanced view, select the Serial' + '\n';
    msg += 'sub-tab in the Source tab. Double-click the serial data' + '\n\n';
    msg += 'For some newer drives this info is blank by default, if' + '\n';
    msg += 'you are happy that this is the case then there is no' + '\n';
    msg += 'need to repair the serial info.' + '\n\n';
    msg += 'Do you wish to proceed anyway ?' + '\n';
    const answer = await MessageBox.Show(
      msg,
      'Loading Dummy.bin',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) {
      this.logTextBox.AppendText('Dummy.bin not loaded' + '\r\n');
      this.ClearSourceFirmwareInfo();
      return;
    }
    msg = '';
    msg += 'Do you wish to repair the serial from drive barcodes ?' + '\n';
    const repair = await MessageBox.Show(
      msg,
      'Loading Dummy.bin',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (repair === DialogResult.Yes) await this.RepairSourceSerial();
  }
};

Form1.prototype.AutoLoadLtPlusTarget = async function (this: Form1): Promise<number> {
  // AutoLoadLtPlusTarget: the original reads firmware\<name> next to JungleFlasher.exe; here it is the `firmware`
  // folder in the working folder, by the original's name and then by MD5 (docs/PLAN.md, section 4c).
  const source = this.slotPointers[0]!;
  const wanted = ltPlusImageFor(source.type, source.subtype, this.slotData[0]!.image);
  if (!wanted) return 0;
  if (!this.hasBackupFolder) {
    const msg =
      this.sourceVendorLabel.Text +
      ' firmware loaded to Source buffer!' +
      '\n' +
      'Do you wish to auto-load ' +
      this.sourceVendorLabel.Text +
      ' LT-Plus ?';
    const answer = await MessageBox.Show(
      msg,
      'Loading Source',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Question,
      MessageBoxDefaultButton.Button1,
    );
    if (answer === DialogResult.No) return 0;
  }
  let folder: FileSystemDirectoryHandle | null;
  try {
    folder = (await this.workingFolder?.getDirectoryHandle('firmware')) ?? null;
  } catch {
    folder = null;
  }
  const path = (this.workingFolder ? this.workingFolderPath + '\\' : '') + 'firmware\\' + wanted.fileName;
  const found = await findLtPlusFile(folder, wanted.fileName, wanted.expected);
  if (!found.file) {
    if (found.wrongHash)
      await MessageBox.Show('iXtreme file failed MD5 hash check!', 'Load iXtreme', MessageBoxButtons.OK);
    else await MessageBox.Show("Can't open file" + ' ' + path, 'Auto-Load iXtreme', MessageBoxButtons.OK);
    return 0;
  }
  this.logTextBox.AppendText('Auto-');
  await this.LoadFirmwareFile(found.file, 1);
  return 1;
};

// -------------------------------------------------------------------------------------------------
// The Source and Target menus and buttons

Form1.prototype.sourceClearMenuItem_Click = function (this: Form1): void {
  // sourceClearMenuItem_Click
  this.slotPointers[0]!.clear();
  this.ClearSourceFirmwareInfo();
};

Form1.prototype.sourceAutoLtPlusMenuItem_Click = async function (this: Form1): Promise<void> {
  // sourceAutoLtPlusMenuItem_Click
  const saved = this.hasBackupFolder;
  this.hasBackupFolder = true;
  if ((await this.AutoLoadLtPlusTarget()) === 1) {
    await this.SpoofTargetFromSource();
    this.ApplyTargetInfoToImage();
    this.ShowTargetFirmwareInfo();
  }
  this.hasBackupFolder = saved;
};

Form1.prototype.targetClearMenuItem_Click = function (this: Form1): void {
  // targetClearMenuItem_Click
  this.slotPointers[1]!.clear();
  this.ClearTargetFields();
};

Form1.prototype.targetSaveDummyMenuItem_Click = async function (this: Form1): Promise<void> {
  // targetSaveDummyMenuItem_Click
  await this.SaveDummyFromLiteonTarget();
};

/** The keys of two bad LO83info files: loaded as a Target, each is refused (targetKeyTextBox_TextChanged). */
export const BAD_LO83INFO_KEYS = ['140F0F1011B5223D79587717FFD9EC3A', 'A79A2F73EC6B1F204BAECB0E8B763018'];

Form1.prototype.targetKeyTextBox_TextChanged = async function (this: Form1): Promise<void> {
  // targetKeyTextBox_TextChanged
  for (const bad of BAD_LO83INFO_KEYS) {
    if (this.targetKeyTextBox.Text === bad) {
      await MessageBox.Show(
        'This key is from a bad LO83info file, try redumping.',
        'Spoofing iXtreme',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      this.ClearTargetFields();
    }
  }
};

Form1.prototype.spoofSourceToTargetButton_Click = async function (this: Form1): Promise<void> {
  // spoofSourceToTargetButton_Click
  await this.SpoofTargetFromSource();
  this.ApplyTargetInfoToImage();
  this.ShowTargetFirmwareInfo();
  this.isTargetSpoofed = true;
};

Form1.prototype.manualSpoofingButton_Click = async function (this: Form1): Promise<void> {
  // manualSpoofingButton_Click: the Target's key, INQUIRY and IDENTIFY, and what it is spoofed as, from the Manual
  // Spoof dialog (dialogs/freeKey.ts). The working folder's path goes with its handle, where the dialog's file
  // pickers start.
  const target = this.slotPointers[1]!;
  const freeKey = new FreeKey();
  if (this.hasBackupFolder) {
    freeKey.workingFolder = this.workingFolderPath;
    freeKey.workingFolderHandle = this.workingFolder;
    freeKey.useWorkingFolder = this.hasBackupFolder;
  }
  freeKey.keyFamily = target.type;
  freeKey.keyModel = target.subtype;
  freeKey.driveFamily = target.spoofType;
  freeKey.driveModel = target.spoofSubtype;
  freeKey.driveKeyTextBox.Text = this.targetKeyTextBox.Text;
  freeKey.dvdKeyData = target.key.slice(0, 16);
  freeKey.inquiryData = target.inquiry.slice(0, 96);
  freeKey.identifyData = target.identify.slice(0, 0xb4);
  if (target.spoofType === 4) {
    freeKey.liteonBarcodeTextBox.Text = FormatAsciiText(target.inquiry.subarray(42), 20);
    freeKey.liteonBarcode = new Uint8Array(20).fill(32);
    freeKey.liteonBarcode.set(target.inquiry.subarray(42, 62));
  }
  if ((await freeKey.ShowDialog(this)) === DialogResult.OK) {
    if (memcmp(target.key, freeKey.dvdKeyData, 16)) {
      memcpy(target.key, freeKey.dvdKeyData, 16);
      this.logTextBox.AppendText('DVD Key copied to target' + '\r\n');
    } else this.logTextBox.AppendText('DVD Key already matches' + '\r\n');
    if (memcmp(target.firmwareVersion, 'iXtreme LT', 10) === 0 && target.type === 4)
      this.logTextBox.AppendText('Target is LT - ID strings not copied to Target' + '\r\n');
    if (memcmp(target.firmwareVersion, 'LT-Plus', 7) === 0 && target.type === 4)
      this.logTextBox.AppendText('Target is LT - ID strings not copied to Target' + '\r\n');
    // As in the original, only the third test has the else: an LT-Plus phat (type 4) still gets the INQUIRY
    // compare below, and its copy if the dialog changed the strings.
    if (memcmp(target.firmwareVersion, 'LT-Plus', 7) === 0 && target.type === 5)
      this.logTextBox.AppendText('Target is LT - ID strings not copied to Target' + '\r\n');
    else if (memcmp(target.inquiry, freeKey.inquiryData, 96)) {
      memcpy(target.inquiry, freeKey.inquiryData, 96);
      memcpy(target.spoofOsig, target.inquiry.subarray(8), 28);
      this.logTextBox.AppendText('Inquiry string copied to Target' + '\r\n');
      memcpy(target.identify, freeKey.identifyData, 0xb4);
      this.logTextBox.AppendText('Identify string copied to Target' + '\r\n');
    } else this.logTextBox.AppendText('ID strings already match' + '\r\n');
    if (target.spoofType === 2) {
      this.logTextBox.AppendText('Setting Master Checksum.');
      target.fwChecksum = 0;
    }
    target.spoofType = freeKey.driveFamily;
    target.spoofSubtype = freeKey.driveModel;
    this.isTargetSpoofed = true;
    this.ApplyTargetInfoToImage();
    this.ShowTargetFirmwareInfo();
  }
};

Form1.prototype.SaveTarget_Click = async function (this: Form1): Promise<void> {
  // SaveTarget_Click
  await this.SaveTargetFirmware();
};

Form1.prototype.DumpDrive_Click = async function (this: Form1): Promise<void> {
  // DumpDrive_Click: the Source's key, INQUIRY and IDENTIFY as Key.bin, Inquiry.bin and Identify.bin, one save
  // dialog each. The original logs the dialog's FileName (a full path) before it writes; here the picked file's
  // name, once it is written ("Can't open file" otherwise, as when the original's fopen fails).
  const source = this.slotPointers[0]!;
  const save = async (fileName: string, bytes: Uint8Array, line: string): Promise<boolean> => {
    const handle = await saveFileDialog({
      filter: FIRMWARE_FILTER,
      fileName,
      startIn: this.hasBackupFolder ? this.workingFolder : null,
      log: this.logTextBox,
    });
    if (!handle) return true;
    if (!(await writeFileHandle(handle, bytes))) {
      await MessageBox.Show(handle.name, "Can't open file", MessageBoxButtons.OK);
      return false;
    }
    this.logTextBox.AppendText(line + handle.name + '\r\n\r\n');
    return true;
  };
  if (!(await save('Key.bin', source.key.slice(0, 16), 'Key data saved to '))) return;
  const inquiryLength = source.type === 7 || source.type === 6 || source.type === 5 ? 116 : 96;
  if (!(await save('Inquiry.bin', source.inquiry.slice(0, inquiryLength), 'Inquiry data saved to '))) return;
  await save('Identify.bin', source.identify.slice(0, 0xb4), 'Identify data saved to ');
};

const FIRMWARE_FILTER = 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*';

Form1.prototype.SaveTargetFirmware = async function (this: Form1): Promise<void> {
  // SaveTargetFirmware
  const target = this.slotPointers[1]!;
  if (!this.isTargetSpoofed)
    await MessageBox.Show(
      "Target hasn't been Spoofed",
      'Saving Target',
      MessageBoxButtons.OK,
      MessageBoxIcon.Asterisk,
    );
  let fileName = '';
  if (target.type === 2) fileName = 'Hit_CFW.bin';
  else if (target.type === 3) fileName = 'Benq_CFW.bin';
  else if (target.type === 1) fileName = 'Sam_CFW.bin';
  else if (target.type === 4) fileName = 'Lite_CFW.bin';
  const handle = await saveFileDialog({
    filter: FIRMWARE_FILTER,
    fileName,
    startIn: this.hasBackupFolder ? this.workingFolder : null,
    log: this.logTextBox,
  });
  if (handle) {
    const name = handle.name;
    if (!(await writeFileHandle(handle, this.slotData[1]!.image))) {
      await MessageBox.Show(name, "Can't open file", MessageBoxButtons.OK);
      return;
    }
    this.logTextBox.AppendText('\r\n' + 'Target f/w saved as: ' + name + '\r\n');
    this.targetPathTextBox.Text = name;
    this.advTargetPathTextBox.Text = name;
  }
  if (target.type === 2) {
    // The box comes up whether or not the save above was done or cancelled.
    const answer = await MessageBox.Show(
      'Do you wish to save an Encrypted copy?',
      'Save Target',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Question,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.Yes) {
      const encHandle = await saveFileDialog({
        filter: FIRMWARE_FILTER,
        fileName: 'Hit_CFW.e.bin',
        startIn: this.hasBackupFolder ? this.workingFolder : null,
        log: this.logTextBox,
      });
      if (encHandle) {
        const encName = encHandle.name;
        // The original opens the file first, then encrypts the Target's image into slot 3's image and writes that.
        EncryptHitachiFirmware(this.slotData[1]!.image, this.slotData[3]!.image, 0x40000);
        if (!(await writeFileHandle(encHandle, this.slotData[3]!.image))) {
          await MessageBox.Show(encName, "Can't open file", MessageBoxButtons.OK);
          return;
        }
        this.logTextBox.AppendText('EnCrypted target f/w saved as: ' + encName + '\r\n');
      }
    }
  }
};

Form1.prototype.SaveDummyFromLiteonTarget = async function (this: Form1): Promise<void> {
  // SaveDummyFromLiteonTarget: a Dummy.bin built from the Target's key and serial and the stock strings of its
  // revision.
  const target = this.slotPointers[1]!;
  const header = Uint8Array.of(
    0x7f,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0,
    0x11,
    0x22,
    0x33,
    0x44,
    0x55,
    0x66,
    0x77,
    0x88,
    0x99,
    0xaa,
    0xbb,
    0xcc,
    0xdd,
    0xee,
    0xfa,
  );
  const name = new Uint8Array(32);
  memcpy(name, 'Dummy from Encrtypted f/w', 25); // sic: the original's spelling
  const identify = new Uint8Array(512);
  const swapped = new Uint8Array(512);
  const inquiry = new Uint8Array(96);
  const liteonInquiry = new Uint8Array(96);
  if (target.subtype === 1) {
    memcpy(inquiry, inq7485_l, 96);
    memcpy(liteonInquiry, liteonInq7491_u, 96);
    memcpy(identify, id7485_aa, 0xb4);
    memcpy(swapped, id7485_aa, 0xb4);
  } else if (target.subtype === 2) {
    memcpy(inquiry, inq8385_cd, 96);
    memcpy(liteonInquiry, liteonInq8505_r, 96);
    memcpy(identify, id8385_o, 0xb4);
    memcpy(swapped, id8385_o, 0xb4);
  } else if (target.subtype === 3) {
    memcpy(inquiry, inq8385_cd, 96);
    memcpy(liteonInquiry, liteonInq9302, 96);
    memcpy(identify, id8385_o, 0xb4);
    memcpy(swapped, id8385_o, 0xb4);
  } else if (target.subtype === 4) {
    memcpy(inquiry, inq9345, 96);
    memcpy(liteonInquiry, liteonInq7491_u, 96);
    memcpy(identify, id9345_hw, 0xb4);
    memcpy(swapped, id9345_hw, 0xb4);
  }
  for (let i = 20; i < 93; i += 2) {
    identify[i] = swapped[i + 1]!;
    identify[i + 1] = swapped[i]!;
  }
  const image = new Uint8Array(FIRMWARE_IMAGE_SIZE);
  const blank = new Uint8Array(0x1000).fill(0xff);
  memcpy(image.subarray(0x2c00), identify, 0x200);
  memcpy(image.subarray(0x2e00), inquiry, 96);
  memcpy(image.subarray(0x2f00), liteonInquiry, 96);
  memcpy(image.subarray(0x5fc0), name, 32);
  memcpy(image.subarray(0xa000), blank, 0x1000);
  memcpy(image.subarray(0xa000), header, 48);
  memcpy(image.subarray(0xa030), target.key, 16);
  memcpy(image.subarray(0x1ff00), target.serial, 0xe0);
  memcpy(image.subarray(0x2c14), target.serial, 20);
  memcpy(image.subarray(0x2e2a), target.serial, 20);
  const handle = await saveFileDialog({
    filter: FIRMWARE_FILTER,
    fileName: 'Dummy.bin',
    startIn: this.hasBackupFolder ? this.workingFolder : null,
    log: this.logTextBox,
  });
  if (handle) {
    this.lastSavedFilePath = handle.name;
    if (!(await writeFileHandle(handle, image))) {
      await MessageBox.Show(handle.name, "Can't open file", MessageBoxButtons.OK);
    } else {
      this.logTextBox.AppendText('Dummy from Lite-On f/w saved as: ' + handle.name + '\r\n');
    }
  }
};
