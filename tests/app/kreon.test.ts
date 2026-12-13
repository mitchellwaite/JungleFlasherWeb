// @vitest-environment happy-dom
// Kreon images in FirmwareTool 32: ParseFirmwareImage's Kreon branch (answer 3) and ShowSourceKreonInfo and
// ShowKreonTargetInfo. The image is a synthetic one: filler, an INQUIRY and an IDENTIFY block at the offsets the
// parser looks for.

import { beforeEach, describe, expect, it } from 'vitest';
import { Form1 } from '../../src/app/index';
import { FormatHexDump } from '../../src/firmware/format';
import { cString } from '../../src/firmware/slot';
import { stubMessageBoxes } from './helpers';
import { filler } from './firmwareImages';

let boxes: { text: string; caption: string }[];

beforeEach(() => {
  localStorage.clear();
  boxes = stubMessageBoxes();
});

function put(bytes: Uint8Array, at: number, value: string): void {
  for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i);
}

/** The 28-byte osig of a Kreon drive: vendor, product (the model at 8) and revision. */
const OSIG = 'SAMSUNG DVD-ROM SH-D162C1.00';

/**
 * A Kreon image: no zero bytes in the filler (so no INQUIRY candidate before `inquiryAt`), the INQUIRY (05 80 00 32
 * ... with the osig at 8) at `inquiryAt` and the IDENTIFY block (C0 85 00 00 00 00) at `identifyAt`.
 */
function kreonImage(inquiryAt = 0x113e4, identifyAt = 0x11800): Uint8Array {
  const image = filler(7);
  image.set([0x05, 0x80, 0x00, 0x32, 0x5b, 0x00, 0x02, 0x00], inquiryAt);
  put(image, inquiryAt + 8, OSIG.slice(0, 28));
  image.set([0xc0, 0x85, 0x00, 0x00, 0x00, 0x00], identifyAt);
  return image;
}

describe('a Kreon image', () => {
  it('as the Source: logs it, fills the slot as a type 9 and shows its strings', async () => {
    const form = new Form1();
    const image = kreonImage();
    expect(await form.LoadFirmwareBuffer('kreon.bin', 0, image)).toBe(0);
    const source = form.slotPointers[0]!;
    expect(source.type).toBe(9);
    expect(source.inquiryOffset).toBe(0x113e4);
    expect(source.identifyOffset).toBe(0x11800);
    expect(source.inquiry.subarray(0, 96)).toEqual(image.subarray(0x113e4, 0x113e4 + 96));
    expect(source.identify.subarray(0, 180)).toEqual(image.subarray(0x11800, 0x11800 + 180));
    expect(cString(source.osig)).toBe(OSIG.slice(0, 28));
    expect(form.logTextBox.Text).toBe('Loading firmware from buffer\r\nKreon Inquiry found\r\n');
    // No "Firmware is:" line and no Parse Failed: the Kreon answer ends the load.
    expect(boxes).toEqual([]);

    expect(form.sourceOsigLabel.Text).toBe(OSIG.slice(0, 28));
    expect(form.advSourceOsigLabel.Text).toBe(OSIG.slice(0, 28));
    expect(form.sourcePathTextBox.Text).toBe('kreon.bin');
    expect(form.advSourcePathTextBox.Text).toBe('kreon.bin');
    expect(form.sourceVendorLabel.Text).toBe('Samsung');
    expect(form.advSourceVendorLabel.Text).toBe('Samsung');
    expect(form.sourceModelLabel.Text).toBe('SH-D162C');
    expect(form.advSourceModelLabel.Text).toBe('SH-D162C');
    expect(form.sourceRevLabel.Text).toBe('1.00');
    expect(form.advSourceRevLabel.Text).toBe('1.00');
    expect(form.sourceFirmwareTypeLabel.Text).toBe(' '.repeat(32));
    expect(form.sourceInquiryTextBox.Text).toBe(FormatHexDump(source.inquiry, 96, 0));
    expect(form.sourceIdentifyTextBox.Text).toBe(FormatHexDump(source.identify, 0xb4, 0));
    expect(form.sourceClearMenuItem.Enabled).toBe(true);
    // Nothing a Lite-On Source's first look sets: no key, serial, Dump Drive.
    expect(form.sourceKeyTextBox.Text).toBe('');
    expect(form.sourceSerialTextBox.Text).toBe('');
    expect(form.DumpDrive.Enabled).toBe(false);
    expect(form.mainTabControl.SelectedTab).toBe(form.Firmtools);
  });

  it('as the Target: the same, in the Target boxes', async () => {
    const form = new Form1();
    expect(await form.LoadFirmwareBuffer('kreon-target.bin', 1, kreonImage(0x11ef8, 0x12100))).toBe(0);
    const target = form.slotPointers[1]!;
    expect(target.type).toBe(9);
    expect(target.inquiryOffset).toBe(0x11ef8);
    expect(target.identifyOffset).toBe(0x12100);
    expect(form.targetOsigLabel.Text).toBe(OSIG.slice(0, 28));
    expect(form.advTargetOsigLabel.Text).toBe(OSIG.slice(0, 28));
    expect(form.targetPathTextBox.Text).toBe('kreon-target.bin');
    expect(form.advTargetPathTextBox.Text).toBe('kreon-target.bin');
    expect(form.targetVendorLabel.Text).toBe('Samsung');
    expect(form.advTargetVendorLabel.Text).toBe('Samsung');
    expect(form.targetModelLabel.Text).toBe('SH-D162C');
    expect(form.targetRevLabel.Text).toBe('1.00');
    expect(form.advTargetRevLabel.Text).toBe('1.00');
    expect(form.targetInquiryTextBox.Text).toBe(FormatHexDump(target.inquiry, 96, 0));
    expect(form.targetIdentifyTextBox.Text).toBe(FormatHexDump(target.identify, 0xb4, 0));
    expect(form.targetClearMenuItem.Enabled).toBe(true);
    expect(form.manualSpoofingButton.Enabled).toBe(false);
    expect(form.mainTabControl.SelectedTab).toBe(form.Firmtools);
  });

  it('is recognised at the third offset too, and an INQUIRY anywhere else is not a Kreon', async () => {
    const form = new Form1();
    expect(await form.LoadFirmwareBuffer('kreon.bin', 0, kreonImage(0x14166, 0x14400))).toBe(0);
    expect(form.slotPointers[0]!.type).toBe(9);
    expect(form.slotPointers[0]!.inquiryOffset).toBe(0x14166);

    const other = new Form1();
    expect(await other.LoadFirmwareBuffer('other.bin', 0, kreonImage(0x12000, 0x12400))).toBe(0);
    expect(other.slotPointers[0]!.type).toBe(0);
    expect(other.logTextBox.Text).not.toContain('Kreon Inquiry found');
  });

  it("with no IDENTIFY block takes the scan's end, past the image: zeros", async () => {
    const form = new Form1();
    const image = kreonImage();
    // Break the IDENTIFY marker.
    image[0x11800] = 0x30;
    expect(await form.LoadFirmwareBuffer('kreon.bin', 0, image)).toBe(0);
    const source = form.slotPointers[0]!;
    expect(source.type).toBe(9);
    expect(source.identifyOffset).toBe(0x155000);
    expect(source.identify.subarray(0, 180)).toEqual(new Uint8Array(180));
  });

  it('replaces what an earlier Source showed', async () => {
    const form = new Form1();
    form.sourceKeyTextBox.Text = 'left over';
    form.sourceSerialTextBox.Text = 'left over';
    expect(await form.LoadFirmwareBuffer('kreon.bin', 0, kreonImage())).toBe(0);
    expect(form.sourceKeyTextBox.Text).toBe('');
    expect(form.sourceSerialTextBox.Text).toBe('');
  });
});
