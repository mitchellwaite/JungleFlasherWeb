// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asctime, Form1, sessionHeader } from '../../src/app/index';
import { CheckState } from '../../src/forms/core';
import { windows } from '../../src/forms/windows';
import { Notepad } from '../../src/shell/notepad';
import { toAnsi } from '../../src/storage/folders';
import { Registry } from '../../src/storage/registry';
import { startForm } from './helpers';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('Registry', () => {
  it('keeps values per key, with case-insensitive names', () => {
    const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    expect(key.GetValue('IOPort')).toBeNull();
    key.SetValue('IOPort', '0');
    key.SetValue('ioport', '2');
    const again = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    expect(again.GetValue('IOPORT')).toBe('2');
    expect(again.GetValueNames()).toEqual(['IOPort']);
    again.DeleteValue('iopOrt');
    expect(Registry.CurrentUser.CreateSubKey('JungleFlasher').GetValue('IOPort')).toBeNull();
  });

  it('keeps an empty value, which the original tests as present', () => {
    Registry.CurrentUser.CreateSubKey('JungleFlasher').SetValue('BackupFolder', '');
    expect(Registry.CurrentUser.CreateSubKey('JungleFlasher').GetValue('BackupFolder')).toBe('');
  });
});

describe('the session log', () => {
  it('dates a session as asctime does', () => {
    expect(asctime(new Date(2026, 11, 5, 9, 3, 7))).toBe('Sat Dec  5 09:03:07 2026');
    expect(asctime(new Date(2026, 11, 12, 21, 30, 0))).toBe('Sat Dec 12 21:30:00 2026');
  });

  it('starts with the session header', () => {
    const header = sessionHeader(new Date(2026, 11, 12, 21, 30, 0)).split('\r\n');
    expect(header[0]).toBe('~'.repeat(93));
    expect(header[1]).toMatch(/^JungleFlasherWeb /);
    expect(header.slice(2)).toEqual(['Session Started Sat Dec 12 21:30:00 2026', '', '']);
  });

  it('is written in Windows-1252, as StringToHGlobalAnsi wrote it', () => {
    expect([...toAnsi('a\r\né€™一')]).toEqual([0x61, 0x0d, 0x0a, 0xe9, 0x80, 0x99, 0x3f]);
  });
});

describe('Form1', () => {
  it('switches the Source and Target views with Advanced View', () => {
    const form = new Form1();
    form.advancedViewCheckBox.CheckState = CheckState.Checked;
    expect(form.advSourceTabControl.element.hidden).toBe(false);
    expect(form.sourceTabControl.element.hidden).toBe(true);
    form.advancedViewCheckBox.CheckState = CheckState.Unchecked;
    expect(form.advSourceTabControl.element.hidden).toBe(true);
    expect(form.advTargetTabControl.element.hidden).toBe(true);
    expect(form.targetTabControl.element.hidden).toBe(false);
  });

  it('saves its settings under the original value names', async () => {
    const form = new Form1();
    form.advancedViewCheckBox.Checked = true;
    form.hitachiRev59RadioButton.Checked = true;
    form.usePortIoRadioButton.Checked = true;
    form.ramUploadTransferRadioButton.Checked = true;
    await form.SaveSettingsAndSessionLog();
    const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    expect(key.GetValue('AdvView')).toBe('1');
    expect(key.GetValue('HitRev')).toBe('59');
    expect(key.GetValue('HitAPi')).toBe('0');
    expect(key.GetValue('HitTran')).toBe('1');
    expect(key.GetValue('ioport')).toBe('-1');
  });

  it("disables what a browser cannot do, keeping the original's tooltips", () => {
    const form = new Form1();
    form.disableWhatABrowserCantDo();
    expect(form.keyUsbOnlyCheckBox.Checked).toBe(true);
    expect(form.keyUsbOnlyCheckBox.Enabled).toBe(false);
    expect(form.useWinApiRadioButton.Enabled).toBe(false);
    expect(form.usePortIoRadioButton.Checked).toBe(true);
    // InitializeComponent's tooltips, word for word (USB Only's is Via Ports Only's, in the original too).
    const tip = (c: Parameters<typeof form.mainToolTip.GetToolTip>[0]) => form.mainToolTip.GetToolTip(c);
    const via = 'List only Via ports, may help if Mobo has unfriendly chipset';
    expect(tip(form.keyUsbOnlyCheckBox)).toBe(via);
    expect(tip(form.mtkUsbOnlyCheckBox)).toBe(via);
    expect(tip(form.keyViaPortsOnlyCheckBox)).toBe(via);
    expect(tip(form.mtkViaPortsOnlyCheckBox)).toBe(via);
    expect(tip(form.keyNonIdePortsCheckBox)).toBe(' IO ports in the SCSIAdapter Device Class');
    expect(tip(form.useWinApiRadioButton)).toBe('Communicate with drive via windows Drive letter');
    expect(tip(form.queryDriveButton)).toBe('Inquire drive letter.');
    expect(tip(form.refreshDriveLettersButton)).toBe('Refresh Windows Drive list');
    expect(tip(form.scanHardwareButton)).toBe('Scan for Hardware Changes');
    expect(tip(form.driveLetterComboBox)).toBe('');
    expect(tip(form.usModeBButton)).toBe('');
    expect(tip(form.comPortComboBox)).toBe('');
    // The kit controls are the original's now (kits.ts): enabled.
    expect(form.comPortComboBox.Enabled).toBe(true);
    expect(form.kitFunctionsCheckBox.Enabled).toBe(true);
    expect(form.refreshComPortsButton.Enabled).toBe(true);
    // The Port I/O transfer methods follow (UpdateTransferMethodOptions).
    expect(form.modeSelectTransferRadioButton.Enabled).toBe(false);
  });

  it('leaves Via Ports Only unchecked: a browser has no VIA port to find', async () => {
    // A first run: no ViaPortsOnly in the registry, so Form1_Load checks the box, as the original does; the
    // original's port scan unchecks it again when it finds no VIA port.
    const { form } = await startForm('mock=liteon-phat');
    expect(form.keyViaPortsOnlyCheckBox.Checked).toBe(false);
    expect(form.mtkViaPortsOnlyCheckBox.Checked).toBe(false);
    expect(form.keyViaPortsOnlyCheckBox.Enabled).toBe(false);
    expect(form.keyNonIdePortsCheckBox.Enabled).toBe(false);
    expect(form.keyUsbOnlyCheckBox.Checked).toBe(true);
    await form.SaveSettingsAndSessionLog();
    expect(Registry.CurrentUser.CreateSubKey('JungleFlasher').GetValue('ViaPortsOnly')).toBe('0');
  });

  it('opens the log in Notepad on a double-click, titled as the original titled Notepad', async () => {
    const { form } = await startForm('mock=liteon-phat');
    form.currentJobName = 'job1';
    form.logTextBox_DoubleClick();
    const notepad = windows().find((w) => w instanceof Notepad);
    expect(notepad?.Text).toBe('JungleFlasherEx log - job1');
    expect((notepad as Notepad).textBox.Text).toBe(form.logTextBox.Text);
    notepad?.Close();
  });

  it('unchecks Via Ports Only that an earlier session saved checked', async () => {
    const { form } = await startForm('mock=liteon-phat', () => {
      Registry.CurrentUser.CreateSubKey('JungleFlasher').SetValue('ViaPortsOnly', '1');
    });
    expect(form.keyViaPortsOnlyCheckBox.Checked).toBe(false);
    expect(form.mtkViaPortsOnlyCheckBox.Checked).toBe(false);
  });
});
