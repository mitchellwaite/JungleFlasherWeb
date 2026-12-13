// The Target menu's Key C/R (phase 8): the Load RGH Exports dialog (dialogs/keyCr.ts) gives a Key.bin and a C-R.bin,
// they patch an LTU (type 6) or LTU2 (type 7) Target, the image is parsed again, and the drive is asked for what
// the files don't hold: its key is verified, read back from MODE SENSE page 0x25, and, for the slim drives, the
// RAM blocks that go into the image's serial area. Then the Target is saved. Methods are added to Form1 (form1.ts)
// by module augmentation, as in ports.ts.
//
// What a browser changes:
// - The drive part runs as one queued operation (runOperation) with the dialog and the re-parse, as the desktop's
//   UI thread ran it all in turn.
// - The CBT hook lines around each MessageBox::Show are dropped, as everywhere.
// - memset(data, 0, 42) in ReadKeyFromModePage25 clears 42 bytes of a 26-byte buffer in the original, an overflow
//   onto its neighbours' stack; here the buffer is the 26 bytes and is cleared whole.
//
// The slim drives' steps (phase 11): the RAM blocks of a DG-16D4S and a DG-16D5S come from ReadDriveBlockSecure into
// the image's serial area, each with its "." in the log (GrabRamData below), and a DVD-ROM DL10N's serial block
// from ReadSlimInquirySerial. A drive that is none of those stays whole as before (the phat, types 6 and 7 on a
// DG-16D2S).
//
// The original's bugs here stay: its `return`s after a failed ReadDriveBlockSecure leave the wait cursor on and skip
// the save; a Target of another type than 6 or 7 still gets "re-parseing file" and a
// reparse of the unchanged image, and then the save; after the dialog, "Key Verification Failed !!" is logged
// only for types 6 and 7, and a key that reads back as blank (or an unread key) lets the reparse go on.

import { AtaContext, AtapiDataIn, InitAtaContext, type Ref } from '../ata/ata';
import { memcmp, memcpy, memset } from '../firmware/mem';
import { EncodeLtuKey } from '../firmware/ltu';
import { Application, Cursors, DialogResult } from '../forms/core';
import { KeyCR } from '../dialogs/keyCr';
import { ltu2Xor1, ltu2Xor2_b, ltu2Xor3_j } from '../generated/data/form1_data';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';
import './firmware';
import './keys';
import './slimsecure';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    targetKeyCrMenuItem_Click(): Promise<void>;
    ReadKeyFromModePage25(key: Uint8Array): Promise<number>;
  }
}

/** channelList[ioPortComboBox->SelectedIndex]; with nothing selected the original reads outside the list. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

/** String::Compare(text, 0, prefix, 0, prefix.length) == 0: the text starts with the prefix. */
function startsWith(text: string, prefix: string): boolean {
  return text.slice(0, prefix.length) === prefix;
}

/** One ReadDriveBlockSecure of Key C/R's "Grabbing RAM data": the 16 bytes at (area, sector, offset), `length` bytes of them from `from`, into the image at `to`. */
interface RamStep {
  readonly area: number;
  readonly sector: number;
  readonly offset: number;
  readonly to: number;
  readonly length: number;
  readonly from?: number;
}

const ram = (area: number, sector: number, offset: number, to: number, length = 16, from = 0): RamStep => ({
  area,
  sector,
  offset,
  to,
  length,
  from,
});

/** The DG-16D5S's RAM blocks for an LTU (type 6) Target: into 0x3FF00 to 0x3FFF0. */
const SLIM2_RAM_TYPE6: readonly RamStep[] = [
  ram(2, 0xb4, 0x60, 0x3ff00),
  ram(2, 0xb4, 0x70, 0x3ff10, 4),
  ram(3, 8, 0xd0, 0x3ff18, 8, 8),
  ram(3, 8, 0xe0, 0x3ff20),
  ram(3, 8, 0xf0, 0x3ff30),
  ram(3, 9, 0x00, 0x3ff40),
  ram(3, 9, 0x10, 0x3ff50),
  ram(3, 9, 0x20, 0x3ff60),
  ram(3, 9, 0x30, 0x3ff80),
  ram(3, 9, 0x40, 0x3ff90),
  ram(3, 9, 0x50, 0x3ffa0),
  ram(3, 9, 0x60, 0x3ffb0),
  ram(3, 9, 0x70, 0x3ffc0),
  ram(3, 9, 0x80, 0x3ffd0),
  ram(3, 9, 0x90, 0x3fff0),
];

/** The DG-16D5S's for an LTU2 (type 7) Target: into 0x1FF00 to 0x1FF40. */
const SLIM2_RAM_TYPE7: readonly RamStep[] = [
  ram(2, 0xb4, 0x60, 0x1ff00),
  ram(2, 0xb4, 0x70, 0x1ff10, 4),
  ram(3, 8, 0xd0, 0x1ff18, 8, 8),
  ram(3, 8, 0xe0, 0x1ff20),
  ram(3, 8, 0xf0, 0x1ff30),
  ram(3, 9, 0x00, 0x1ff40),
];

/** The DG-16D4S's, for either type: into 0x1FF00 to 0x1FF40; between the second and third read the original clears 0x1FF11 to 0x1FF13 and sets 0x1FF14 to 0x1FF17 to 0xFF. */
const SLIM_RAM: readonly RamStep[] = [
  ram(2, 0xb5, 0x60, 0x1ff00),
  ram(2, 0xb5, 0x70, 0x1ff10, 4),
  ram(3, 8, 0xee, 0x1ff18, 8),
  ram(3, 8, 0xf6, 0x1ff20),
  ram(3, 9, 0x06, 0x1ff30),
  ram(3, 9, 0x16, 0x1ff40),
];

/**
 * The "Grabbing RAM data" the three slim branches share: the line, then each step's read (a failed one ends the
 * grab: false, and the caller returns as the original does, leaving the wait cursor on and skipping the save), its
 * bytes into the image and a "." in the log (the last one with "\r\n").
 */
async function GrabRamData(form: Form1, image: Uint8Array, steps: readonly RamStep[]): Promise<boolean> {
  const buf = new Uint8Array(16);
  form.logTextBox.AppendText('Grabbing RAM data ' + '\r\n');
  for (let n = 0; n < steps.length; n++) {
    const step = steps[n]!;
    if ((await form.ReadDriveBlockSecure(step.area, step.sector, step.offset, buf)) === 0) return false;
    memcpy(image.subarray(step.to), buf.subarray(step.from ?? 0), step.length);
    form.logTextBox.AppendText(n === steps.length - 1 ? '.' + '\r\n' : '.');
    await Application.DoEvents();
    // The DG-16D4S's: after its second block (0x1FF10) and before the third.
    if (steps === SLIM_RAM && n === 1) {
      memset(image.subarray(0x1ff11), 0, 3);
      memset(image.subarray(0x1ff14), 0xff, 4);
    }
  }
  return true;
}

Form1.prototype.targetKeyCrMenuItem_Click = function (this: Form1): Promise<void> {
  // targetKeyCrMenuItem_Click
  return this.runOperation(async () => {
    const key = new Uint8Array(16);
    const ltSector = new Uint8Array(0x2542);
    const dlg = new KeyCR();
    dlg.useWorkingFolder = this.hasBackupFolder;
    dlg.workingFolder = this.workingFolderPath;
    // The folder behind workingFolder, where the dialog's file pickers start.
    if (this.hasBackupFolder) dlg.workingFolderHandle = this.workingFolder;
    const image = this.slotData[1]!.image.slice(0, 0x40000);
    if ((await dlg.ShowDialog(this)) === DialogResult.OK) {
      const orig = dlg.rghImage!.slice(0, 0x40000);
      if (this.slotPointers[1]!.type === 6) {
        EncodeLtuKey(orig.subarray(0x1eff0), image.subarray(0x1eff0));
        for (let i = 0; i < 0xbf3; i++) ltSector[i] = orig[i + 0x2d900]! ^ ltu2Xor1[i]!;
        for (let i = 0; i < 0xdf4; i++) ltSector[i + 0xbf3] = orig[i + 0x2e4f3]! ^ ltu2Xor2_b[i]!;
        for (let i = 0; i < 0xb5b; i++) ltSector[i + 0x19e7] = orig[i + 0x2f2e7]! ^ ltu2Xor3_j[i]!;
        image.set(ltSector.subarray(0, 0xbf3), 0xf400);
        image.set(ltSector.subarray(0xbf3, 0xbf3 + 0xdf4), 0x1f200);
        image.set(ltSector.subarray(0x19e7, 0x19e7 + 0xb5b), 0x2f200);
      }
      if (this.slotPointers[1]!.type === 7) {
        image.set(orig.subarray(0x2d900, 0x2d900 + 0x2542), 0x2d900);
        // The key's sixteen bytes, scattered over the key sector at 0x1C000.
        const scatter = [
          0x1c138, 0x1caec, 0x1c742, 0x1c680, 0x1cecd, 0x1cb34, 0x1c83f, 0x1c725, 0x1c52a, 0x1c201, 0x1c9df,
          0x1c023, 0x1c4a0, 0x1c59a, 0x1c3fe, 0x1cf49,
        ];
        scatter.forEach((at, i) => {
          image[at] = orig[0x1eff0 + i]!;
        });
      }
      this.logTextBox.AppendText('\r\n' + 're-parseing file ' + '\r\n');
      await this.LoadFirmwareBuffer('', 1, image);
      this.isTargetSpoofed = true;
      this.mainTabControl.SelectedTab = this.Firmtools;
      await Application.DoEvents();
    } else return;

    this.Cursor = Cursors.WaitCursor;
    if (this.slotPointers[1]!.type === 6) {
      if ((await this.VerifyDriveKey(this.slotPointers[1]!.key)) === 1) {
        this.logTextBox.AppendText('Key Verified ' + '\r\n');
        if ((await this.ReadKeyFromModePage25(key)) === 1) {
          const model = this.keyDriveModelLabel.Text;
          if (startsWith(model, 'DG-16D5S')) {
            if (!(await GrabRamData(this, image, SLIM2_RAM_TYPE6))) return;
          } else if (startsWith(model, 'DG-16D4S')) {
            if (!(await GrabRamData(this, image, SLIM_RAM))) return;
          } else if (startsWith(model, 'DVD-ROM DL10N')) {
            image.set(key, 0x3fff0);
            await this.ReadSlimInquirySerial(image.subarray(0x3ff00));
          }
        }
        this.logTextBox.AppendText('\r\n' + 're-parseing file ' + '\r\n');
        await this.LoadFirmwareBuffer('', 1, image);
        this.isTargetSpoofed = true;
        this.mainTabControl.SelectedTab = this.Firmtools;
      } else {
        this.logTextBox.AppendText('Key Verification Failed !! ' + '\r\n');
        this.logTextBox.AppendText('Additional extracts not completed. ' + '\r\n');
      }
    }
    if (this.slotPointers[1]!.type === 7) {
      if ((await this.VerifyDriveKey(this.slotPointers[1]!.key)) === 1) {
        if ((await this.ReadKeyFromModePage25(key)) === 1) {
          const model = this.keyDriveModelLabel.Text;
          if (startsWith(model, 'DG-16D5S')) {
            if (!(await GrabRamData(this, image, SLIM2_RAM_TYPE7))) return;
          } else if (startsWith(model, 'DG-16D4S')) {
            if (!(await GrabRamData(this, image, SLIM_RAM))) return;
          } else if (startsWith(model, 'DVD-ROM DL10N')) {
            await this.ReadSlimInquirySerial(image.subarray(0x1ff00));
          }
        }
        this.logTextBox.AppendText('\r\n' + 're-parseing file ' + '\r\n');
        await this.LoadFirmwareBuffer('', 1, image);
        this.isTargetSpoofed = true;
        this.mainTabControl.SelectedTab = this.Firmtools;
      } else {
        this.logTextBox.AppendText('Key Verification Failed !! ' + '\r\n');
        this.logTextBox.AppendText('Additional extracts not completed. ' + '\r\n');
      }
    }
    this.Cursor = Cursors.Arrow;
    await this.SaveTargetFirmware();
  });
};

Form1.prototype.ReadKeyFromModePage25 = async function (this: Form1, key: Uint8Array): Promise<number> {
  // ReadKeyFromModePage25: MODE SENSE(10), page 0x25, 26 bytes; the drive's key is at 10 unless it is all 0xFF.
  const done: Ref = { value: 0 };
  const cdb = new Uint8Array(12);
  const data = new Uint8Array(26);
  const ctx = new AtaContext();
  const blank = new Uint8Array(16).fill(0xff);

  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  const drv = channel.drive;
  const dev = drv === 0xa0 ? 0 : 0x10;
  InitAtaContext(ctx, port, 0, 1, 10000);
  cdb[0] = 0x5a;
  cdb[2] = 0x25;
  cdb[8] = 26;
  if (await AtapiDataIn(cdb, 12, dev, 0x200, data, done, 26, 1, ctx)) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  if (memcmp(blank, data.subarray(10), 16) === 0) {
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  key.set(data.subarray(10, 26));
  this.Cursor = Cursors.Arrow;
  return 1;
};
