// FirmwareTool 32 for Hitachi images (phase 7d): the revision and firmware checksums, IdentifyHitachiFirmware and
// CopySourceKeyToTarget. Form1.h's methods, added to Form1. The Hitachi parts of ParseFirmwareImage,
// SaveTargetFirmware and the rest are in firmware.ts, beside the other makes' (the same methods).

import { FormatHexDump } from '../firmware/format';
import { firmwareChecksum, hitachiModel, revisionChecksum } from '../firmware/hitachi';
import { memcpy } from '../firmware/mem';
import { Form1 } from './form1';

declare module './form1' {
  interface Form1 {
    IdentifyHitachiFirmware(slot: number): number;
    CalculateRevisionChecksum(image: Uint8Array): number;
    CalculateFirmwareChecksum(image: Uint8Array): number;
    CopySourceKeyToTarget(): void;
  }
}

Form1.prototype.IdentifyHitachiFirmware = function (this: Form1, slot: number): number {
  // IdentifyHitachiFirmware: the revision checksum of the image in slotData[slot] against the 15 known (0 for none).
  return hitachiModel(this.slotData[slot]!.image);
};

Form1.prototype.CalculateRevisionChecksum = function (this: Form1, image: Uint8Array): number {
  // CalculateRevisionChecksum. The original returns an int; the value is kept unsigned.
  return revisionChecksum(image);
};

Form1.prototype.CalculateFirmwareChecksum = function (this: Form1, image: Uint8Array): number {
  // CalculateFirmwareChecksum: logs the calculated and the stored checksum (as 4 bytes, most significant first) and
  // returns the calculated one, unsigned. (The original's `diff = sum - word` is never used.)
  const sum = firmwareChecksum(image);
  const cs = new Uint8Array(4);
  cs[3] = sum & 0xff;
  cs[2] = (sum & 0xff00) >>> 8;
  cs[1] = (sum & 0xff0000) >>> 16;
  cs[0] = (sum & 0xff000000) >>> 24;
  this.logTextBox.AppendText('\r\n' + 'Calculated Checksum ' + this.BytesToHexString(cs, 4, 0) + '\r\n');
  cs[3] = image[0x3e7fc]!;
  cs[2] = image[0x3e7fd]!;
  cs[1] = image[0x3e7fe]!;
  cs[0] = image[0x3e7ff]!;
  this.logTextBox.AppendText('Actual Checksum     ' + this.BytesToHexString(cs, 4, 0) + '\r\n');
  return sum;
};

Form1.prototype.CopySourceKeyToTarget = function (this: Form1): void {
  // CopySourceKeyToTarget: the Source's key sector (0x4000, 0x1000 bytes: key and serial) into the Target's image,
  // and its key and serial into the Target's slot and boxes.
  memcpy(this.slotData[1]!.image.subarray(0x4000), this.slotData[0]!.image.subarray(0x4000), 0x1000);
  memcpy(this.slotPointers[1]!.key, this.slotPointers[0]!.key, 16);
  memcpy(this.slotPointers[1]!.serial, this.slotPointers[0]!.serial, 20);
  let text = '';
  for (let i = 0; i < 16; i++)
    text += this.slotPointers[1]!.key[i]!.toString(16).toUpperCase().padStart(2, '0');
  this.targetKeyTextBox.Text = text;
  this.advTargetKeyTextBox.Text = this.targetKeyTextBox.Text;
  this.targetSerialTextBox.Text = FormatHexDump(this.slotPointers[1]!.serial, 20, 0);
};
