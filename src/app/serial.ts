// Update Serial Info (phase 8): the Source's serial repair, which opens the Update Serial Info dialog
// (dialogs/fixSerial.ts) over the Source's serial data and image and loads the fixed image it saves. Called by
// CheckSourceSerialInfo (firmware.ts) and by a double-click on the Source's serial text box. Methods are added to
// Form1 (form1.ts) by module augmentation, as in benq.ts.
//
// What a browser changes: the CBT hook lines are dropped; the malloc/free of the dialog's copies are Uint8Array
// copies; the saved image's path is the picked file's name (see the dialog).

import { FixSerial } from '../dialogs/fixSerial';
import { memcpy, memset } from '../firmware/mem';
import { DialogResult } from '../forms/core';
import { Form1 } from './form1';
import './firmware';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    sourceSerialTextBox_DoubleClick(): Promise<void>;
    RepairSourceSerial(): Promise<void>;
  }
}

Form1.prototype.sourceSerialTextBox_DoubleClick = async function (this: Form1): Promise<void> {
  // sourceSerialTextBox_DoubleClick
  await this.RepairSourceSerial();
};

Form1.prototype.RepairSourceSerial = async function (this: Form1): Promise<void> {
  // RepairSourceSerial: only Lite-On sources (types 4 and 5), whose blank 12 bytes at 64 are reset first (0xFF for
  // a phat, 0 for a slim).
  const source = this.slotPointers[0]!;
  const image = this.slotData[0]!.image;
  if (source.type !== 4 && source.type !== 5) return;
  if (source.type === 4) {
    memset(source.serial.subarray(64), 0xff, 12);
    memset(image.subarray(0x1ff40), 0xff, 12);
  } else if (source.type === 5) {
    memset(source.serial.subarray(64), 0, 12);
    memset(image.subarray(0x1ff40), 0, 12);
  }
  const fix = new FixSerial();
  fix.serialData = new Uint8Array(80);
  memcpy(fix.serialData, source.serial, 80);
  fix.firmwareImage = new Uint8Array(0x40000);
  memcpy(fix.firmwareImage, image, 0x40000);
  fix.firmwareType = source.type;
  fix.firmwareSubtype = source.subtype;
  fix.driveKeyOffset = source.keyOffset;
  if ((await fix.ShowDialog(this)) === DialogResult.OK) {
    this.logTextBox.AppendText('\r\n' + 'Loading Fixed Dummy.bin file ' + '\r\n');
    await this.LoadFirmwareBuffer(fix.savedImagePath, 0, fix.firmwareImage);
    this.mainTabControl.SelectedTab = this.Firmtools;
  }
};
