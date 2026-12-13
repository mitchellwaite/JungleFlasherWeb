// Kreon images in FirmwareTool 32 (phase 8): what ParseFirmwareImage (firmware.ts) answers with 3 for a Kreon image
// (its INQUIRY at one of three offsets of a 0x3000 image), which LoadFirmwareFile and LoadFirmwareBuffer show with
// ShowSourceKreonInfo or ShowKreonTargetInfo. A Kreon image shows its strings and file only: no key, serial or
// firmware version, and the vendor label says "Samsung" (as the original's does). Methods are added to Form1
// (form1.ts) by module augmentation, as in benq.ts.
//
// The original's sprintf("%s") of the osig, file path and the model and revision fields stops at the first NUL;
// cString does the same.

import { FormatAsciiText32, FormatHexDump } from '../firmware/format';
import { cString } from '../firmware/slot';
import { Form1 } from './form1';
import './firmware';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    ShowSourceKreonInfo(): void;
    ShowKreonTargetInfo(): void;
  }
}

/** ShowSourceKreonInfo and ShowKreonTargetInfo are the same code over slot 0 and the Source's controls, or slot 1 and the Target's. */
function showKreonInfo(form: Form1, side: 'source' | 'target'): void {
  const slot = form.slotPointers[side === 'source' ? 0 : 1]!;
  const adv = side === 'source' ? ('advSource' as const) : ('advTarget' as const);
  form[`${side}OsigLabel`].Text = cString(slot.osig);
  form[`${adv}OsigLabel`].Text = form[`${side}OsigLabel`].Text;
  form[`${side}PathTextBox`].Text = cString(slot.filePath);
  form[`${adv}PathTextBox`].Text = form[`${side}PathTextBox`].Text;
  form[`${side}VendorLabel`].Text = 'Samsung';
  form[`${adv}VendorLabel`].Text = form[`${side}VendorLabel`].Text;
  // memcpy(model, &osig[16], 8) into a 16-byte buffer of zeros, and the revision's 4 bytes at 24.
  form[`${side}ModelLabel`].Text = cString(slot.osig.subarray(16, 24));
  form[`${adv}ModelLabel`].Text = form[`${side}ModelLabel`].Text;
  form[`${side}RevLabel`].Text = cString(slot.osig.subarray(24, 28));
  form[`${adv}RevLabel`].Text = form[`${side}RevLabel`].Text;
  form[`${side}FirmwareTypeLabel`].Text = FormatAsciiText32(slot.firmwareVersion);
  form[`${adv}FirmwareTypeLabel`].Text = form[`${side}FirmwareTypeLabel`].Text;
  form[`${side}InquiryTextBox`].Text = FormatHexDump(slot.inquiry, 96, 0);
  form[`${side}IdentifyTextBox`].Text = FormatHexDump(slot.identify, 0xb4, 0);
  form[`${side}ClearMenuItem`].Enabled = true;
}

Form1.prototype.ShowSourceKreonInfo = function (this: Form1): void {
  // ShowSourceKreonInfo
  showKreonInfo(this, 'source');
};

Form1.prototype.ShowKreonTargetInfo = function (this: Form1): void {
  // ShowKreonTargetInfo
  showKreonInfo(this, 'target');
};
