// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep, and a real clock.
vi.mock('../../src/time', () => ({
  sleep: () => Promise.resolve(),
  timeGetTime: () => performance.now(),
}));

import { Job_history } from '../../src/dialogs/jobHistory';
import { Keys } from '../../src/forms/core';
import { windows } from '../../src/forms/windows';
import { Notepad } from '../../src/shell/notepad';
import { Registry } from '../../src/storage/registry';
import { FakeDir } from './fakeFolder';
import { startForm, stubMessageBoxes } from './helpers';
import { Form1 } from '../../src/app/index';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A synthetic record of the key database (no real key: the text is made up). */
function addRecord(index: number, values: Record<string, string>): void {
  const root = Registry.CurrentUser.CreateSubKey('JF_KeyDB');
  root.SetValue('Index', String(index));
  const key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + String(index));
  for (const [name, value] of Object.entries(values)) key.SetValue(name, value);
}

const RECORD = {
  Key: '00112233445566778899AABBCCDDEEFF',
  KeyLoc: '0x1234',
  Vendor: 'TSSTcorp',
  Model: 'DVD-ROM',
  Rev: 'TS-H943',
  Type: 'Lite-On',
  Osig: 'ABCD',
  JobName: 'job1',
  WorkingDir: 'C:\\work\\job1',
  Created: 'Mon Jan  1 10:00:00 2024',
};

function listItems(history: Job_history): string[] {
  const items: string[] = [];
  for (let i = 0; i < history.historyListBox.Items.Count; i++)
    items.push(String(history.historyListBox.Items.get(i)));
  return items;
}

function history(number: number): Job_history {
  const dialog = new Job_history();
  dialog.KeyNumber = number;
  dialog.Job_history_Load();
  return dialog;
}

describe('Job_history_Load', () => {
  it('lists Created, the dates and Last Update, and drops the last date when it is the update', () => {
    localStorage.clear();
    addRecord(3, { ...RECORD, Date1: 'D1', Date2: 'D2', Updated: 'D2' });
    expect(listItems(history(3))).toEqual(['Created\t\t' + RECORD.Created, '1\t\tD1', 'Last Update\tD2']);
  });

  it('keeps every date when the last update is a later one', () => {
    localStorage.clear();
    addRecord(3, { ...RECORD, Date1: 'D1', Date2: 'D2', Updated: 'D3' });
    expect(listItems(history(3))).toEqual([
      'Created\t\t' + RECORD.Created,
      '1\t\tD1',
      '2\t\tD2',
      'Last Update\tD3',
    ]);
  });

  it('is empty for a record that has nothing', () => {
    localStorage.clear();
    expect(listItems(history(9))).toEqual([]);
  });

  it('throws, as the original, where the last date is removed without a Created line above it', () => {
    localStorage.clear();
    addRecord(4, { Date1: 'D1', Updated: 'D1' });
    expect(() => history(4)).toThrow(RangeError);
  });
});

describe('ShowJobHistory and the menu items', () => {
  it('ShowJobHistory does nothing for an empty Source key', async () => {
    const { form } = await startForm('mock=liteon-phat');
    form.sourceKeyTextBox.Text = '';
    const next = vi.spyOn(form, 'GetOrAddKeyDatabaseIndex');
    await form.sourceHistoryMenuItem_Click();
    expect(next).not.toHaveBeenCalled();
  });

  it('jobHistoryMenuItem_Click adds the key to the database and shows its record', async () => {
    const { form } = await startForm('mock=liteon-phat');
    form.keyDbKeyText = '00112233445566778899AABBCCDDEEFF';
    const shown = vi.spyOn(Job_history.prototype, 'ShowDialog').mockImplementation(function (
      this: Job_history,
    ) {
      expect(this.KeyNumber).toBe(1);
      return Promise.resolve(0 as never);
    });
    await form.jobHistoryMenuItem_Click();
    expect(shown).toHaveBeenCalledTimes(1);
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList').GetValue(form.keyDbKeyText)).toBe('1');
  });
});

describe('Load Last File and Open Job Folder', () => {
  it('Load Last File says when the file is not there', async () => {
    const { form } = await startForm('mock=liteon-phat');
    const boxes = stubMessageBoxes();
    form.keyDbLastFile = 'C:\\work\\job1\\missing.bin';
    await form.loadLastFileMenuItem_Click();
    expect(boxes).toEqual([
      { text: 'LastFile was not found in the specified location.', caption: 'Load Last File' },
    ]);
  });

  it('Load Last File loads the file below the working folder as the Source', async () => {
    const { form } = await startForm('mock=liteon-phat');
    const root = new FakeDir('work');
    root.addDir('job1').addFile('last.bin', Uint8Array.of(1, 2, 3));
    form.backupFolder = root as unknown as FileSystemDirectoryHandle;
    form.backupFolderPath = 'C:\\work\\';
    form.keyDbLastFile = 'C:\\work\\job1\\last.bin';
    const load = vi.spyOn(form, 'LoadFirmwareFile').mockResolvedValue(1);
    await form.loadLastFileMenuItem_Click();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]![0].name).toBe('last.bin');
    expect(load.mock.calls[0]![1]).toBe(0);
  });

  it('Open Job Folder says when the folder is not there', async () => {
    const { form } = await startForm('mock=liteon-phat');
    const boxes = stubMessageBoxes();
    form.keyDbWorkingDir = 'C:\\elsewhere\\job1';
    await form.openJobFolderMenuItem_Click();
    expect(boxes).toEqual([{ text: 'Job Folder was not found.', caption: 'Open Job Folder' }]);
  });
});

describe('the key database as text', () => {
  it('lists each record as the original does', async () => {
    localStorage.clear();
    addRecord(1, { ...RECORD, Spoof: 'EFGH', Updated: 'Tue Feb  2 11:00:00 2024' });
    const form = new Form1();
    const lines = form.KeyDatabaseReport().split('\r\n');
    const rule = '~'.repeat(70);
    // Each Insert shifts the rest of the 58 spaces right.
    let driveLine = ' '.repeat(58);
    for (const [at, text] of [
      [0, 'TSSTcorp'],
      [9, 'DVD-ROM'],
      [19, 'TS-H943'],
      [27, 'Lite-On'],
    ] as const)
      driveLine = driveLine.slice(0, at) + text + driveLine.slice(at);
    expect(lines[0]).toMatch(/^JungleFlasherEx Key Database - dumped at .{24}$/);
    expect(lines.slice(1)).toEqual([
      '1 keys present!',
      rule,
      '',
      '  1\tJob: job1\t Created: ' + RECORD.Created,
      '',
      '  C:\\work\\job1',
      '',
      '  Osig:  [ABCD]',
      '  Spoof: [EFGH]',
      '',
      '  ' + driveLine,
      '',
      '  Key: ' + RECORD.Key + ' @ 0x1234',
      '',
      '  Last Updated: Tue Feb  2 11:00:00 2024',
      '',
      rule,
      '',
    ]);
  });

  it('Ctrl+F12 opens it in Notepad, titled as the original titled Notepad; other modifiers do not', async () => {
    localStorage.clear();
    addRecord(1, RECORD);
    const { form } = await startForm('mock=liteon-phat');
    addRecord(1, RECORD);
    const notepads = (): Notepad[] => windows().filter((w): w is Notepad => w instanceof Notepad);
    const down = (modifiers: Keys, shift = false): Promise<void> =>
      form.Form1_KeyDown(null, {
        Modifiers: modifiers,
        KeyCode: Keys.F12,
        Shift: shift,
        Control: (modifiers & Keys.Control) !== 0,
      } as never);
    await down(Keys.Control | Keys.Shift, true);
    expect(notepads()).toHaveLength(0);
    await down(Keys.Control);
    expect(notepads()).toHaveLength(1);
    const notepad = notepads()[0]!;
    expect(notepad.Text).toBe('JungleFlasherEx Key Database');
    expect(notepad.textBox.Text.startsWith('JungleFlasherEx Key Database - dumped at ')).toBe(true);
    notepad.Close();
  });
});
