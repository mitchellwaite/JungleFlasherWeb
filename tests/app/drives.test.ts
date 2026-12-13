// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep (ClearComDeviceStatusLater's wait included), and a real clock.
vi.mock('../../src/time', () => ({
  sleep: () => Promise.resolve(),
  timeGetTime: () => performance.now(),
}));

import { Cursors } from '../../src/forms/core';
import { Registry } from '../../src/storage/registry';
import { SIM_OTHER_PHAT_KEY, SIM_PHAT_KEY } from '../../src/usb/sim/phatimage';
import { keyHexText } from './firmwareImages';
import { createMockBackend, getProfile, SimDrive, SimX360Device, type DriveProfile } from '../../src/usb/sim';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

afterEach(() => {
  vi.restoreAllMocks();
});

/** The drive labels of the three tabs. */
function driveLabels(form: Form1): string[][] {
  return (['key', 'mtk', 'hitachi'] as const).map((p) => [
    form[`${p}DriveVendorLabel`].Text,
    form[`${p}DriveModelLabel`].Text,
    form[`${p}DriveRevLabel`].Text,
    form[`${p}DriveReservedLabel`].Text,
  ]);
}

/** The page's own startup, then Refresh, now that the form is ready: DetectDriveMake logs its line. */
async function refreshed(query: string, show = false): Promise<Form1> {
  const { form } = await startForm(query, undefined, { show });
  expect(form.isFormReady).toBe(true);
  await form.keyRefreshDriveButton_Click();
  return form;
}

describe('the drive is identified at startup', () => {
  it.each([
    ['liteon-phat', 'PLDS    ', 'DG-16D2S        ', '7485'],
    ['liteon-slim', 'PLDS    ', 'DG-16D4S        ', '9504'],
    ['liteon-slim2', 'PLDS    ', 'DG-16D5S        ', '1175'],
    ['benq', 'PBDS    ', 'VAD6038         ', '0442'],
    ['samsung', 'TSSTcorp', 'DVD-ROM TS-H943A', 'ms28'],
    ['hitachi', 'HL-DT-ST', 'DVD-ROM GDR3120L', '0047'],
  ])(
    '%s: vendor, model and firmware on the three tabs, no "Drive is" line while loading',
    async (profile, ...labels) => {
      const { form } = await startForm(`mock=${profile}`);
      expect(driveLabels(form)).toEqual([
        [...labels, expect.any(String)],
        [...labels, expect.any(String)],
        [...labels, expect.any(String)],
      ]);
      expect(form.logTextBox.Text).not.toContain('Drive is');
      expect(form.logTextBox.Text).not.toContain('Un-determined');
      expect(form.Cursor).toBe(Cursors.Arrow);
    },
  );
});

describe('DetectDriveMake', () => {
  it('knows a Samsung', async () => {
    const form = await refreshed('mock=samsung');
    expect(form.logTextBox.Text).toContain('Drive is Samsung.. \r\n');
    expect(form.phatCommandsRadioButton.Checked).toBe(true);
  });

  it('knows a BenQ', async () => {
    const form = await refreshed('mock=benq');
    expect(form.logTextBox.Text).toContain('Drive is Benq.. \r\n');
    expect(form.phatCommandsRadioButton.Checked).toBe(true);
  });

  it('knows the Slim Lite-On DG-16D4S', async () => {
    const form = await refreshed('mock=liteon-slim');
    expect(form.logTextBox.Text).toContain('Drive is Slim Lite-On.. \r\n');
  });

  it('knows the Slim Lite-On DG-16D5S, and picks its commands when its radio button is shown', async () => {
    const form = await refreshed('mock=liteon-slim2', true);
    expect(form.logTextBox.Text).toContain('Drive is Slim Lite-On.. \r\n');
    expect(form.slim2CommandsRadioButton.Visible).toBe(true);
    expect(form.slim2CommandsRadioButton.Checked).toBe(true);
  });

  it('leaves the DG-16D5S radio button alone when it is not shown, as the original does', async () => {
    const form = await refreshed('mock=liteon-slim2');
    expect(form.slim2CommandsRadioButton.Visible).toBe(false);
    expect(form.slim2CommandsRadioButton.Checked).toBe(false);
  });

  it('knows a Phat Lite-On', async () => {
    const form = await refreshed('mock=liteon-phat');
    expect(form.logTextBox.Text).toContain('Drive is Lite-On.. \r\n');
    expect(form.phatCommandsRadioButton.Checked).toBe(true);
  });

  it('knows a Hitachi by its key read, and selects the firmware radio button from the revision', async () => {
    const form = await refreshed('mock=hitachi');
    expect(form.logTextBox.Text).toContain('Drive is Hitachi.. \r\n');
    expect(form.logTextBox.Text).not.toContain('78/79');
    expect(form.hitachiRev47RadioButton.Checked).toBe(true);
    // The key is not verified yet (phase 7): nothing about it is logged.
    expect(form.logTextBox.Text).not.toContain('Drive key');
    expect(form.logTextBox.Text).not.toContain('Key ');
  });

  it('knows a Hitachi 0078/0079 by the Mode B probe', async () => {
    const form = await refreshed('mock=hitachi-79');
    expect(form.logTextBox.Text).toContain('Drive is Hitachi.. 78/79 \r\n');
    expect(form.hitachiRev79RadioButton.Checked).toBe(true);
    expect(form.keyDriveRevLabel.Text).toBe('0079');
  });

  it('shows "Not Found" for the key and keeps the Verified pictures hidden', async () => {
    const form = await refreshed('mock=liteon-phat');
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Not Found');
    expect(form.mtkDvdKeyStatusLabel.Text).toBe('Not Found');
    expect(form.keyVerifiedPictureBox.element.hidden).toBe(true);
    expect(form.keyNotFoundPictureBox.element.hidden).toBe(false);
    expect(form.keyDbKeyText).toBe('');
    expect(form.keyDbRecordIndex).toBe('');
    expect(form.openKeyDbRecordMenuItem.Enabled).toBe(false);
    expect(form.Cursor).toBe(Cursors.Arrow);
  });
});

describe('a drive that is not an optical drive', () => {
  it('shows a hard disk by its IDENTIFY data', async () => {
    const { form } = await startForm('mock=hdd');
    // The original reuses its counters i and j for the model and then the serial number, and labels the
    // vendor and model with the serial number's: a serial number that starts with a letter has i = 0 and
    // j = 20, so the vendor label is empty and the model label is the part after the first space, 20 wide.
    expect(driveLabels(form)).toEqual(
      Array(3).fill(['', 'HD-1000             ', 'SIM1.00 ', 'SIM-SERIAL-0000001  ']),
    );
    // The tabs' buttons are disabled for a hard disk.
    expect(form.mtkReadFlashButton.Enabled).toBe(false);
    expect(form.phatKeyButton.Enabled).toBe(false);
    expect(form.hitachiPortGroupBox.Enabled).toBe(false);
    expect(form.usePortIoCheckBox.Checked).toBe(false);
    expect(form.Cursor).toBe(Cursors.Arrow);
  });

  it('splits a hard disk at the first space when the serial number is padded on the left', async () => {
    const profile: DriveProfile = {
      ...getProfile('hdd'),
      hdd: { model: 'SIM HD-1000', serial: '   ABC', firmware: 'SIM1.00' },
    };
    const { form } = await startForm('mock=hdd', (mock) => {
      mock.backend.detach(mock.adapters[0] as SimX360Device);
      mock.backend.attach(new SimX360Device({ drive: new SimDrive(profile) }));
    });
    // i = 3 (the serial's spaces) and j = 17: vendor "SIM", model "HD-1000" in 17 characters.
    expect(driveLabels(form)[0]).toEqual(['SIM', 'HD-1000          ', 'SIM1.00 ', 'ABC                 ']);
  });

  it('shows no drive on an empty channel', async () => {
    const { form } = await startForm('mock=no-drive');
    expect(driveLabels(form)).toEqual(Array(3).fill(['No Drive Detected!', '', '', '']));
    expect(form.Cursor).toBe(Cursors.Arrow);
    expect(form.logTextBox.Text).not.toContain('Drive is');
  });

  it('shows a drive in vendor mode', async () => {
    const { form } = await startForm('mock=liteon-phat', (mock) => {
      (mock.adapters[0] as SimX360Device).drive.vendorStatus = 0x72;
    });
    expect(driveLabels(form)).toEqual(Array(3).fill(['Drive in Vendor Mode!', '', '', '']));
    expect(form.Cursor).toBe(Cursors.Arrow);
    // Nothing more was asked of the drive: no hard disk or vendor probes.
    expect(form.logTextBox.Text).not.toContain('Drive is');
  });
});

describe('IdentifySelectedDrive keeps the original', () => {
  it('leaves the wait cursor on when a Slim answers its second INQUIRY with nothing', async () => {
    const profile = getProfile('liteon-slim');
    const inquiry = profile.inquiry as Uint8Array;
    const saved = [inquiry[96], inquiry[97]] as const;
    try {
      // `if (data[96] == 0xFF && data[97] == 0xFF) return 0;` returns before the cursor is set back.
      inquiry[96] = 0xff;
      inquiry[97] = 0xff;
      const { form } = await startForm('mock=liteon-slim');
      expect(await form.IdentifySelectedDrive()).toBe(0);
      expect(form.Cursor).toBe(Cursors.WaitCursor);
    } finally {
      inquiry[96] = saved[0] ?? 0;
      inquiry[97] = saved[1] ?? 0;
    }
  });

  it('is only started with a port: nothing selected means nothing asked', async () => {
    const { form } = await startForm('mock=liteon-phat&granted=0');
    expect(await form.IdentifySelectedDrive()).toBe(0);
    expect(await form.DetectAtaHardDisk()).toBe(0);
    expect(await form.SendAtapiDeviceReset()).toBe(0);
  });

  it('reads the ASCII of a buffer, a space for the rest', async () => {
    const { form } = await startForm('mock=liteon-phat');
    expect(form.BytesToAsciiString(Uint8Array.of(0x41, 0x1f, 0x7f, 0x7e, 0x20), 5)).toBe('A  ~ ');
    expect(form.BytesToAsciiString(Uint8Array.of(0x41), 0)).toBe('');
    expect(form.BytesToHexString(Uint8Array.of(0x0a, 0xff), 2, 0)).toBe('0x0AFF');
  });

  it('is what createMockBackend builds on', () => {
    expect(createMockBackend(new URLSearchParams('mock=samsung')).adapters).toHaveLength(1);
  });
});

describe('the barcode is looked up in the key database', () => {
  const BARCODE = 'D600CGSYNTHETIC00';

  it('finds the record, verifies its key and enables the key database menu items', async () => {
    const { form } = await startForm('mock=liteon-phat');
    const list = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList');
    list.SetValue(BARCODE, '7');
    const record = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\7');
    record.SetValue('Key', keyHexText(SIM_PHAT_KEY));
    record.SetValue('JobName', 'job7');
    record.SetValue('WorkingDir', 'C:\\work\\job7');
    record.SetValue('LastFile', 'C:\\work\\job7\\last.bin');
    form.logTextBox.Text = '';
    expect(await form.IdentifySelectedDrive()).toBe(2);
    const key = keyHexText(SIM_PHAT_KEY);
    expect(form.keyVerifiedPictureBox.element.hidden).toBe(false);
    expect(form.keyNotFoundPictureBox.element.hidden).toBe(true);
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Verified');
    expect(form.loadLastFileMenuItem.Enabled).toBe(true);
    expect(form.openJobFolderMenuItem.Enabled).toBe(true);
    expect(form.jobHistoryMenuItem.Enabled).toBe(true);
    expect(form.openKeyDbRecordMenuItem.Enabled).toBe(true);
    expect(form.keyDbRecordIndex).toBe('7');
    expect(form.keyDbKeyText).toBe(key);
    expect(form.keyDbLastFile).toBe('C:\\work\\job7\\last.bin');
    expect(form.keyDbWorkingDir).toBe('C:\\work\\job7');
    expect(form.logTextBox.Text).toContain(
      '\r\nKey found in KeyDB at record (7 - job7)\r\nKey is: ' +
        key +
        '\r\nKey has been tested and verified, thanks C4eva ! \r\n',
    );
    expect(form.Cursor).toBe(Cursors.Arrow);
  });

  it('answers 1 with the drive not verified when the record holds another key', async () => {
    const { form } = await startForm('mock=liteon-phat');
    Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList').SetValue(BARCODE, '7');
    Registry.CurrentUser.CreateSubKey('JF_KeyDB\\7').SetValue('Key', keyHexText(SIM_OTHER_PHAT_KEY));
    expect(await form.IdentifySelectedDrive()).toBe(1);
    expect(form.keyDvdKeyStatusLabel.Text).not.toBe('Verified');
    expect(form.keyVerifiedPictureBox.element.hidden).toBe(true);
  });

  it('shows Not Found for a barcode that is not listed', async () => {
    const { form } = await startForm('mock=liteon-phat');
    expect(await form.IdentifySelectedDrive()).toBe(1);
    expect(form.keyNotFoundPictureBox.element.hidden).toBe(false);
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Not Found');
    expect(form.jobHistoryMenuItem.Enabled).toBe(false);
  });
});
