// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep, and a real clock.
vi.mock('../../src/time', () => ({
  sleep: () => Promise.resolve(),
  timeGetTime: () => performance.now(),
}));

import { Common_Barcode } from '../../src/dialogs/commonBarcode';
import { DialogResult } from '../../src/forms/core';
import { fwSig7485_fb } from '../../src/generated/data/form1_data';
import { Registry } from '../../src/storage/registry';
import { buildPhatImage, SIM_OTHER_PHAT_KEY, SIM_PHAT_KEY } from '../../src/usb/sim/phatimage';
import { fileOf, keyHexText, signatureImage } from './firmwareImages';
import { startForm, stubMessageBoxes } from './helpers';
import { Form1 } from '../../src/app/index';

afterEach(() => {
  vi.restoreAllMocks();
});

/** The barcode the simulated phat answers INQUIRY with at byte 42. */
const BARCODE = 'D600CGSYNTHETIC00';
const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** The Source loaded from a synthetic phat image carrying `key` (no questions asked). */
async function loadSource(form: Form1, key: Uint8Array): Promise<void> {
  const image = buildPhatImage({ key });
  await form.LoadFirmwareFile(fileOf(image, 'Lite-OFW.bin'), 5);
  expect(same(form.slotPointers[0]!.key, key)).toBe(true);
  form.logTextBox.Text = '';
}

describe('ReadDriveSerialFromInquiry', () => {
  it("puts INQUIRY's 20 bytes at 42 (the barcode) in slot 2's serial", async () => {
    const { form } = await startForm('mock=liteon-phat');
    expect(await form.ReadDriveSerialFromInquiry()).toBe(1);
    const barcode = form.slotPointers[2]!.serial.subarray(0, 20);
    expect(String.fromCharCode(...barcode).startsWith(BARCODE)).toBe(true);
  });

  it('is 0 with no port in the list', async () => {
    const form = new Form1();
    expect(form.ioPortComboBox.Items.Count).toBe(0);
    expect(await form.ReadDriveSerialFromInquiry()).toBe(0);
  });
});

describe('VerifyPhatDriveKey', () => {
  it("verifies the drive's own key: MODE SELECT then MODE SENSE of page 0x3B", async () => {
    const { form } = await startForm('mock=liteon-phat');
    form.logTextBox.Text = '';
    expect(await form.VerifyPhatDriveKey(SIM_PHAT_KEY)).toBe(1);
    expect(form.logTextBox.Text).toBe('');
    expect(form.Cursor).toBe('default');
  });

  it('fails another key without a word (the original logs only a failed stage)', async () => {
    const { form } = await startForm('mock=liteon-phat');
    form.logTextBox.Text = '';
    expect(await form.VerifyPhatDriveKey(SIM_OTHER_PHAT_KEY)).toBe(0);
    expect(form.logTextBox.Text).toBe('');
  });

  it('logs "Stage 1 failed" when the drive answers neither MODE SELECT', async () => {
    const { form } = await startForm('mock=generic-atapi');
    form.logTextBox.Text = '';
    expect(await form.VerifyPhatDriveKey(SIM_PHAT_KEY)).toBe(0);
    expect(form.logTextBox.Text).toBe('\r\nStage 1 failed\r\n');
  });

  it("VerifyDriveKey is the phat's unless the drive is a DG-16D5S (phase 11)", async () => {
    const { form } = await startForm('mock=liteon-phat');
    const phat = vi.spyOn(form, 'VerifyPhatDriveKey');
    expect(await form.VerifyDriveKey(SIM_PHAT_KEY)).toBe(1);
    expect(phat).toHaveBeenCalledTimes(1);
    form.keyDriveModelLabel.Text = 'DG-16D5S        ';
    expect(await form.VerifyDriveKey(SIM_PHAT_KEY)).toBe(0);
    expect(phat).toHaveBeenCalledTimes(1);
  });
});

describe('the Verify Key menu items', () => {
  it('Source: a key the drive accepts but the database lacks is "NOT in KeyDB"', async () => {
    const { form } = await startForm('mock=liteon-phat', undefined, { answer: () => DialogResult.No });
    await loadSource(form, SIM_PHAT_KEY);
    await form.sourceVerifyKeyMenuItem_Click();
    const text = keyHexText(SIM_PHAT_KEY);
    expect(form.logTextBox.Text).toBe(
      'Attempting to verify Source Key to drive on port ' +
        form.mtkIoPortComboBox.Text +
        '\r\n' +
        '\r\nKey NOT in KeyDB \r\nKey is: ' +
        text +
        '\r\nKey has been tested and verified, thanks C4eva ! \r\n',
    );
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Verified');
    expect(form.mtkDvdKeyStatusLabel.Text).toBe('Verified');
    expect(form.keyVerifiedPictureBox.element.hidden).toBe(false);
    expect(form.keyNotFoundPictureBox.element.hidden).toBe(true);
    expect(form.keyDbKeyText).toBe(text);
  });

  it("Source: a key in the database says which record, and enables the record's menu items", async () => {
    const { form } = await startForm('mock=liteon-phat', undefined, { answer: () => DialogResult.No });
    await loadSource(form, SIM_PHAT_KEY);
    await form.sourceUpdateKeyDbMenuItem_Click();
    form.logTextBox.Text = '';
    await form.sourceVerifyKeyMenuItem_Click();
    const text = keyHexText(SIM_PHAT_KEY);
    expect(form.logTextBox.Text).toBe(
      'Attempting to verify Source Key to drive on port ' +
        form.mtkIoPortComboBox.Text +
        '\r\n' +
        '\r\nKey found in KeyDB at record (1 - )\r\nKey is: ' +
        text +
        '\r\nKey has been tested and verified, thanks C4eva ! \r\n',
    );
    expect(form.keyDbRecordIndex).toBe('1');
    expect(form.keyDbLastFile).toBe('Lite-OFW.bin');
    expect(form.openKeyDbRecordMenuItem.Enabled).toBe(true);
    expect(form.loadLastFileMenuItem.Enabled).toBe(true);
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList').GetValue(text)).toBe('1');
  });

  it('Source: a key the drive refuses is "not verified"', async () => {
    const { form } = await startForm('mock=liteon-phat', undefined, { answer: () => DialogResult.No });
    await loadSource(form, SIM_OTHER_PHAT_KEY);
    await form.sourceVerifyKeyMenuItem_Click();
    expect(form.logTextBox.Text).toBe(
      'Attempting to verify Source Key to drive on port ' +
        form.mtkIoPortComboBox.Text +
        '\r\n' +
        '\r\nSource Key not verified against drive.\r\n',
    );
    expect(form.keyDvdKeyStatusLabel.Text).not.toBe('Verified');
  });

  it("Target: the same, for the Target's key", async () => {
    const { form } = await startForm('mock=liteon-phat', undefined, { answer: () => DialogResult.No });
    await form.LoadFirmwareFile(fileOf(buildPhatImage({ key: SIM_PHAT_KEY, seed: 4 }), 'b.bin'), 1);
    form.logTextBox.Text = '';
    await form.targetVerifyKeyMenuItem_Click();
    expect(form.logTextBox.Text).toContain('Attempting to verify Target Key to drive on port ');
    expect(form.logTextBox.Text).toContain('Key has been tested and verified, thanks C4eva ! \r\n');
    expect(form.mtkDvdKeyStatusLabel.Text).toBe('Verified');
    await form.LoadFirmwareFile(
      fileOf(signatureImage({ signature: fwSig7485_fb, key: SIM_OTHER_PHAT_KEY, seed: 4 }), 'c.bin'),
      1,
    );
    form.logTextBox.Text = '';
    await form.targetVerifyKeyMenuItem_Click();
    expect(form.logTextBox.Text.endsWith('\r\nTarget Key not verified against drive.\r\n')).toBe(true);
  });

  it("says there is no drive when INQUIRY can't be read", async () => {
    const form = new Form1();
    form.logTextBox.Text = '';
    await form.sourceVerifyKeyMenuItem_Click();
    expect(form.logTextBox.Text).toBe('No drive present on port ' + form.mtkIoPortComboBox.Text + '\r\n\r\n');
  });
});

describe('GetOrAddKeyDatabaseIndex with the common Lite-On barcode', () => {
  const COMMON = 'D608CG73880800348';

  /** A Source of type 4 (the Lite-On phat) whose serial is `serial`. */
  async function sourceWithSerial(
    answer: DialogResult,
  ): Promise<{ form: Form1; boxes: { text: string; caption: string }[] }> {
    const { form } = await startForm('mock=liteon-phat');
    const boxes = stubMessageBoxes(() => answer);
    form.slotPointers[0]!.type = 4;
    form.slotPointers[0]!.serial.fill(0);
    form.slotPointers[0]!.serial.set(Array.from(COMMON, (c) => c.charCodeAt(0)));
    return { form, boxes };
  }

  it('asks and, on Yes, lists the cover barcode as a second entry', async () => {
    const { form, boxes } = await sourceWithSerial(DialogResult.Yes);
    vi.spyOn(Common_Barcode.prototype, 'ShowDialog').mockImplementation(function (this: Common_Barcode) {
      this.coverBarcodeTextBox.Text = 'D600CGCOVERCODE01   ';
      return Promise.resolve(DialogResult.OK);
    });
    const job = await form.GetOrAddKeyDatabaseIndex('00112233445566778899AABBCCDDEEFF');
    expect(boxes).toEqual([
      {
        text:
          'Barcode is common to all Lite-On DG-16D2S following the 13146 System update\n' +
          'Do you wish to enter the actual barcode as a second Key DB Barcode entry\n' +
          'Click YES to manually enter and include the Case Barcode.',
        caption: 'PhatKey',
      },
    ]);
    const list = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList');
    expect(list.GetValue(COMMON)).toBe(String(job));
    expect(list.GetValue('D600CGCOVERCODE01')).toBe(String(job));
  });

  it('adds nothing more on No', async () => {
    const { form, boxes } = await sourceWithSerial(DialogResult.No);
    await form.GetOrAddKeyDatabaseIndex('00112233445566778899AABBCCDDEEFF');
    expect(boxes).toHaveLength(1);
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList').GetValueNames()).toEqual([COMMON]);
  });
});
