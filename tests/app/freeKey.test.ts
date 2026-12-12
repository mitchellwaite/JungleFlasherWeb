// @vitest-environment happy-dom
// Manual Spoofing: Form1's manualSpoofingButton_Click and the Manual Spoof dialog (FreeKey). The keys are
// synthetic patterns.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { FreeKey } from '../../src/dialogs/freeKey';
import { DialogResult, KeyPressEventArgs } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { cString } from '../../src/firmware/slot';
import { blk88, blk89, blk130, blk131 } from '../../src/generated/data/freekey_arrays';
import { liteonLt, liteonLtPlus } from '../../src/firmware/signatures';
import { fwSig0251_bd, fwSig7485_fb } from '../../src/generated/data/form1_data';
import { stubMessageBoxes } from './helpers';
import { KEY_SCATTER, keyHexText, patternKey, signatureImage } from './firmwareImages';

const picker = vi.hoisted(() => ({ opened: null as unknown, calls: [] as unknown[][] }));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  openFileDialog: (...args: unknown[]) => {
    picker.calls.push(args);
    return Promise.resolve(picker.opened);
  },
}));

let boxes: { text: string; caption: string }[];

beforeEach(() => {
  localStorage.clear();
  picker.opened = null;
  picker.calls = [];
  boxes = stubMessageBoxes();
});

afterEach(async () => {
  // A dialog a failed test left open (Close finishes asynchronously).
  const open = Form.ActiveForm;
  if (open instanceof FreeKey) {
    open.Close();
    await vi.waitFor(() => expect(Form.ActiveForm).not.toBe(open));
  }
  vi.restoreAllMocks();
});

const TARGET_KEY = patternKey(0x10);
const TYPED_KEY = patternKey(0xc0);

/** An LT-Plus image for the DG-16D2S 0251 (type 4, subtype 5), as the Target, with TARGET_KEY. */
async function ltPlus0251Target(form = new Form1()): Promise<Form1> {
  const image = signatureImage({ signature: fwSig0251_bd, key: TARGET_KEY });
  image.set(liteonLt, 0x1f000);
  image.set(liteonLtPlus, 0x3d4b0);
  expect(await form.LoadFirmwareBuffer('LTPlus-0251.bin', 1, image)).toBe(1);
  const target = form.slotPointers[1]!;
  expect([target.type, target.subtype, cString(target.firmwareVersion)]).toEqual([4, 5, 'LT-Plus']);
  return form;
}

/** A stock 7485 image (type 4, subtype 1) as the Target. */
async function stock7485Target(form = new Form1()): Promise<Form1> {
  const image = signatureImage({ signature: fwSig7485_fb, key: TARGET_KEY });
  expect(await form.LoadFirmwareBuffer('Lite-OFW.bin', 1, image)).toBe(1);
  expect([form.slotPointers[1]!.type, form.slotPointers[1]!.subtype]).toEqual([4, 1]);
  return form;
}

/** Clicks Manual Spoofing; resolves with the dialog once its Load has run, and the click's promise. */
async function openManualSpoof(form: Form1): Promise<{ dialog: FreeKey; closed: Promise<void> }> {
  expect(form.manualSpoofingButton.Enabled).toBe(true);
  const closed = form.manualSpoofingButton_Click();
  const dialog = await vi.waitFor(() => {
    const active = Form.ActiveForm;
    if (!(active instanceof FreeKey) || active.spoofDriveComboBox.Items.Count === 0)
      throw new Error('not open');
    return active;
  });
  return { dialog, closed };
}

/** Types `text` into the key box (a key press, then the text) and clicks Check Key. */
async function typeKey(dialog: FreeKey, text: string): Promise<void> {
  dialog.driveKeyTextBox.KeyPress.invoke(dialog.driveKeyTextBox, new KeyPressEventArgs(text[0] ?? ' '));
  dialog.driveKeyTextBox.Text = text;
  expect(dialog.okButton.Enabled).toBe(false);
  dialog.checkKeyButton.PerformClick();
  await Promise.resolve();
}

/** The key the image carries at keyOffset 0x1C000 (the synthetic images' key sector). */
function imageKey(form: Form1): Uint8Array {
  const image = form.slotData[1]!.image;
  return Uint8Array.from(KEY_SCATTER, (offset) => image[0x1c000 + offset]!);
}

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

describe('Manual Spoofing on an LT-Plus 0251 Target', () => {
  it('opens with the Target key and nothing to spoof as, OK enabled', async () => {
    const form = await ltPlus0251Target();
    const { dialog, closed } = await openManualSpoof(form);
    expect(dialog.driveKeyTextBox.Text).toBe(keyHexText(TARGET_KEY));
    expect(dialog.keyFamily).toBe(4);
    expect(dialog.keyModel).toBe(5);
    expect(dialog.driveFamily).toBe(0);
    expect(dialog.spoofDriveComboBox.Items.Count).toBe(17);
    expect(dialog.spoofDriveComboBox.SelectedIndex).toBe(-1);
    // FreeKey_Load names the 7485, 8385 and 9345 only: a 0251 leaves the label empty.
    expect(dialog.currentDriveLabel.Text).toBe('');
    expect(dialog.liteonBarcodeGroupBox.Enabled).toBe(false);
    expect(dialog.okButton.Enabled).toBe(true);
    expect(dialog.checkKeyButton.Enabled).toBe(false);
    dialog.cancelDialogButton.PerformClick();
    await closed;
  });

  it('OK with a typed key spoofs the Target: the key in its record and in the image', async () => {
    const form = await ltPlus0251Target();
    const logBefore = form.logTextBox.Text.length;
    const { dialog, closed } = await openManualSpoof(form);
    await typeKey(dialog, keyHexText(TYPED_KEY).toLowerCase());
    await vi.waitFor(() => expect(dialog.okButton.Enabled).toBe(true));
    // ApplyTypedDriveKey writes the key back in upper case.
    expect(dialog.driveKeyTextBox.Text).toBe(keyHexText(TYPED_KEY));
    expect(dialog.checkKeyButton.Enabled).toBe(false);
    dialog.okButton.PerformClick();
    await closed;

    const target = form.slotPointers[1]!;
    expect(same(target.key, TYPED_KEY)).toBe(true);
    expect(same(imageKey(form), TYPED_KEY)).toBe(true);
    expect(form.isTargetSpoofed).toBe(true);
    expect(form.targetKeyTextBox.Text).toBe(keyHexText(TYPED_KEY));
    expect(form.logTextBox.Text.slice(logBefore)).toBe(
      'DVD Key copied to target\r\n' +
        'Target is LT - ID strings not copied to Target\r\n' +
        'ID strings already match\r\n' +
        'Target rev is LT 02510C, serial info not copied\r\n',
    );
    expect(boxes).toEqual([]);
  });

  it('OK with the Target key unchanged says so', async () => {
    const form = await ltPlus0251Target();
    const { dialog, closed } = await openManualSpoof(form);
    dialog.okButton.PerformClick();
    await closed;
    expect(form.logTextBox.Text).toContain('DVD Key already matches\r\n');
    expect(same(form.slotPointers[1]!.key, TARGET_KEY)).toBe(true);
    expect(form.isTargetSpoofed).toBe(true);
  });

  it('Cancel changes nothing', async () => {
    const form = await ltPlus0251Target();
    const logBefore = form.logTextBox.Text;
    const { dialog, closed } = await openManualSpoof(form);
    await typeKey(dialog, keyHexText(TYPED_KEY));
    dialog.cancelDialogButton.PerformClick();
    await closed;
    expect(same(form.slotPointers[1]!.key, TARGET_KEY)).toBe(true);
    expect(same(imageKey(form), TARGET_KEY)).toBe(true);
    expect(form.isTargetSpoofed).toBe(false);
    expect(form.logTextBox.Text).toBe(logBefore);
  });

  it.each([
    ['too short', '0123456789ABCDEF0123456789ABCD', 'Key must be 16 Bytes (32 chars)'],
    ['not hex', '0123456789ABCDEF0123456789ABCDEG', 'Key must be Hexdecimal, [0 - 9, A - F]'],
  ])('refuses a typed key %s, and OK stays disabled', async (_name, text, message) => {
    const form = await ltPlus0251Target();
    const { dialog, closed } = await openManualSpoof(form);
    await typeKey(dialog, text);
    await vi.waitFor(() => expect(boxes.map((b) => b.text)).toEqual([message]));
    expect(boxes[0]!.caption).toBe('Edit DVD key');
    expect(dialog.okButton.Enabled).toBe(false);
    expect(dialog.ok0).toBe(false);
    dialog.cancelDialogButton.PerformClick();
    await closed;
  });

  it('loads Key.bin: a 16-byte file fills the key; another size is refused', async () => {
    const form = await ltPlus0251Target();
    const { dialog, closed } = await openManualSpoof(form);
    picker.opened = { file: new File([new Uint8Array(15)], 'Key.bin'), handle: {} };
    await dialog.loadKeyButton_Click();
    expect(boxes.map((b) => [b.caption, b.text])).toEqual([['Loading File', 'Key file should be 16 bytes']]);
    // As in the original: ok0 is cleared but UpdateButton isn't called, so OK stays as it was.
    expect(dialog.ok0).toBe(false);
    expect(dialog.okButton.Enabled).toBe(true);
    expect(dialog.keyFileTextBox.Text).toBe('');
    picker.opened = { file: new File([new Uint8Array(TYPED_KEY)], 'Key.bin'), handle: {} };
    await dialog.loadKeyButton_Click();
    expect(dialog.keyFileTextBox.Text).toBe('Key.bin');
    expect(dialog.driveKeyTextBox.Text).toBe(keyHexText(TYPED_KEY));
    expect(dialog.okButton.Enabled).toBe(true);
    expect(picker.calls[0]![0]).toBe('Key file (*.bin)|*.bin|All Files (*.*)|*.*');
    dialog.okButton.PerformClick();
    await closed;
    expect(same(form.slotPointers[1]!.key, TYPED_KEY)).toBe(true);
  });
});

describe('Manual Spoofing: the drive to spoof as', () => {
  it('names a stock 7485 Target and keeps its barcode group closed', async () => {
    const form = await stock7485Target();
    const { dialog, closed } = await openManualSpoof(form);
    expect(dialog.currentDriveLabel.Text).toBe('PLDS    DG-16D2S        7485');
    expect(dialog.liteonBarcodeGroupBox.Enabled).toBe(false);
    dialog.cancelDialogButton.PerformClick();
    await closed;
  });

  it('refuses another Lite-On revision: cross spoofing between versions is not supported', async () => {
    const form = await stock7485Target();
    const { dialog, closed } = await openManualSpoof(form);
    dialog.spoofDriveComboBox.SelectedIndex = 14;
    await vi.waitFor(() => expect(boxes.map((b) => b.caption)).toContain('Spoofing iXtreme'));
    expect(boxes.find((b) => b.caption === 'Spoofing iXtreme')!.text).toBe(
      'Cross spoofing between versions of Lite-On encrypted\niXtreme is not supported.\n\nPlease load correct version.',
    );
    expect(dialog.spoofDriveComboBox.SelectedIndex).toBe(16);
    expect(dialog.spoofedAsLabel.Text).toBe('');
    // The 8385's strings were copied in before the refusal, as in the original, with the barcode and H/W revision
    // boxes' text (the designer's "D608CG833907010F0   " and "A0A1") over them.
    const barcode = Uint8Array.from('D608CG833907010F0   ', (c) => c.charCodeAt(0));
    const rev = Uint8Array.from('A0A1', (c) => c.charCodeAt(0));
    const inquiry = blk89.slice();
    inquiry.set(barcode, 42);
    inquiry.set(rev, 38);
    const identify = blk88.slice();
    identify.set(barcode, 20);
    expect(same(dialog.inquiryData, inquiry)).toBe(true);
    expect(same(dialog.identifyData, identify)).toBe(true);
    dialog.cancelDialogButton.PerformClick();
    await closed;
  });

  it('spoofs as a Samsung MS25: its INQUIRY and IDENTIFY go to the Target', async () => {
    const form = await stock7485Target();
    const { dialog, closed } = await openManualSpoof(form);
    dialog.spoofDriveComboBox.SelectedIndex = 0;
    await vi.waitFor(() => expect(dialog.driveFamily).toBe(1));
    expect(dialog.spoofedAsLabel.Text).toBe('TSSTcorpDVD-ROM TS-H943Ams25');
    expect(dialog.driveModel).toBe(1);
    expect(dialog.okButton.Enabled).toBe(true);
    dialog.okButton.PerformClick();
    await closed;
    const target = form.slotPointers[1]!;
    expect(form.logTextBox.Text).toContain(
      'DVD Key already matches\r\nInquiry string copied to Target\r\nIdentify string copied to Target\r\n',
    );
    expect(same(target.inquiry.subarray(0, 96), blk130)).toBe(true);
    expect(same(target.identify.subarray(0, 180), blk131)).toBe(true);
    expect(cString(target.spoofOsig)).toBe('TSSTcorpDVD-ROM TS-H943Ams25');
    expect(form.isTargetSpoofed).toBe(true);
  });

  it('answers OK with DialogResult.OK only from the OK button', () => {
    const dialog = new FreeKey();
    expect(dialog.okButton.DialogResult).toBe(DialogResult.OK);
    expect(dialog.cancelDialogButton.DialogResult).toBe(DialogResult.Cancel);
  });
});
