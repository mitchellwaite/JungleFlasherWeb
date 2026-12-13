// @vitest-environment happy-dom
// The Key DataBase Viewer (DataBaseView) and Form1's three ways to open it (app/keydb.ts). The records are
// synthetic: the "keys" are labelled texts, not key bytes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { DataBaseView } from '../../src/dialogs/dataBaseView';
import { DialogResult, KeyEventArgs, Keys, MouseEventArgs } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { Registry } from '../../src/storage/registry';
import { FakeDir } from './fakeFolder';
import { stubMessageBoxes } from './helpers';

const picker = vi.hoisted(() => ({
  open: [] as unknown[],
  openCalls: [] as unknown[][],
  save: [] as unknown[],
  saveCalls: [] as unknown[][],
}));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  openFileDialog: (...args: unknown[]) => {
    picker.openCalls.push(args);
    return Promise.resolve(picker.open.shift() ?? null);
  },
  saveFileDialog: (...args: unknown[]) => {
    picker.saveCalls.push(args);
    return Promise.resolve(picker.save.shift() ?? null);
  },
}));

let boxes: { text: string; caption: string }[];

beforeEach(() => {
  localStorage.clear();
  picker.open = [];
  picker.openCalls = [];
  picker.save = [];
  picker.saveCalls = [];
  boxes = stubMessageBoxes();
});

afterEach(async () => {
  const open = Form.ActiveForm;
  if (open instanceof DataBaseView) {
    open.Close();
    await vi.waitFor(() => expect(Form.ActiveForm).not.toBe(open));
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface KeyRecord {
  JobName: string;
  Key: string;
  KeyLoc: string;
  Vendor: string;
  Model: string;
  Rev: string;
  Type: string;
  Created: string;
  Osig: string;
  WorkingDir: string;
  Spoof?: string;
  Updated?: string;
  LastFile?: string;
  Deleted?: string;
}

function record(n: number, more: Partial<KeyRecord> = {}): KeyRecord {
  return {
    JobName: `job${n}`,
    Key: `SYNTHETIC-KEY-000${n}`,
    KeyLoc: `KeyLoc${n}`,
    Vendor: 'LITEON',
    Model: `DG-16D${n}S`,
    Rev: `rev${n}`,
    Type: 'Phat',
    Created: `Sat Dec 12 08:0${n}:00 2026`,
    Osig: 'Xtreme',
    WorkingDir: `C:\\JF\\job${n}`,
    ...more,
  };
}

/** Writes the records as JungleFlasher keeps them: records 1.. under JF_KeyDB, its Index the count. */
function seed(records: KeyRecord[], serials: Record<string, number> = {}): void {
  const db = Registry.CurrentUser.CreateSubKey('JF_KeyDB');
  db.SetValue('Index', String(records.length));
  records.forEach((r, i) => {
    const key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + String(i + 1));
    for (const [name, value] of Object.entries(r)) key.SetValue(name, value);
    Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList').SetValue(r.Key, String(i + 1));
  });
  const ser = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList');
  for (const [serial, id] of Object.entries(serials)) ser.SetValue(serial, String(id));
}

function valuesOf(path: string): Record<string, string> {
  const key = Registry.CurrentUser.CreateSubKey(path);
  return Object.fromEntries(key.GetValueNames().map((n) => [n, key.GetValue(n)!]));
}

async function loaded(initialRecordId = 0): Promise<DataBaseView> {
  const view = new DataBaseView();
  view.initialRecordId = initialRecordId;
  await view.DataBaseView_Load();
  await Promise.resolve();
  return view;
}

const rowTexts = (view: DataBaseView): string[] =>
  [...view.recordsDataGrid.element.querySelectorAll('tbody tr')].map((tr) => tr.textContent ?? '');

/** The CSV's file handle: what the app's writeFileHandle writes into it is `bytes`. */
function csvTarget(): { handle: unknown; bytes: () => Uint8Array } {
  let written: Uint8Array | null = null;
  const handle = {
    name: 'KeyDB.csv',
    createWritable: () =>
      Promise.resolve({
        write: (data: Uint8Array) => {
          written = new Uint8Array(data);
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      }),
  };
  return { handle, bytes: () => written! };
}

const latin1 = (bytes: Uint8Array): string => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const csvFile = (text: string): { file: File; handle: null } => ({
  file: new File([Uint8Array.from(text, (c) => c.charCodeAt(0))], 'KeyDB.csv'),
  handle: null,
});

const NOW = new Date(2026, 11, 12, 9, 5, 3);

/** What ExportKeyDatabaseToCsv writes for seedThree(), derived from its code (see the export test). */
const THREE_CSV =
  ',,JungleFlasher Key Database,Sat Dec 12 09:05:03 2026,3 keys present!\r\n' +
  '1,job1,Sat Dec 12 08:01:00 2026,C:\\JF\\job1,Xtreme,DG-16D4S,LITEON,DG-16D1S,rev1,Phat,SYNTHETIC-KEY-0001,KeyLoc1,Sun Dec 13 10:00:00 2026,C:\\JF\\job1\\Orig.bin,D608CG73880800349\r\n' +
  '2,job2,Sat Dec 12 08:02:00 2026,C:\\JF\\job2,Xtreme,,LITEON,DG-16D2S,rev2,Phat,SYNTHETIC-KEY-0002,KeyLoc2,n/a,n/a,n/a\r\n' +
  '3,job3,Sat Dec 12 08:03:00 2026,C:\\JF\\job3,Xtreme,,LITEON,DG-16D3S,rev3,Phat,SYNTHETIC-KEY-0003,KeyLoc3,n/a,n/a,n/a\r\n';

/** Record 1 complete, 2 with no optional value, 3 deleted. */
function seedThree(): void {
  seed(
    [
      record(1, {
        Spoof: 'DG-16D4S',
        Updated: 'Sun Dec 13 10:00:00 2026',
        LastFile: 'C:\\JF\\job1\\Orig.bin',
      }),
      record(2),
      record(3, { Deleted: '1' }),
    ],
    { D608CG73880800349: 1 },
  );
}

describe('DataBaseView: the records', () => {
  it('lists the records, not the deleted ones, in the table style, and shows the current one', async () => {
    seedThree();
    const view = await loaded();
    expect(rowTexts(view)).toEqual([
      '1job1SYNTHETIC-KEY-0001LITEONDG-16D1Srev1',
      '2job2SYNTHETIC-KEY-0002LITEONDG-16D2Srev2',
    ]);
    expect(
      [...view.recordsDataGrid.element.querySelectorAll('thead th')].map((th) => th.textContent),
    ).toEqual(['ID', 'Job Name', 'Key', 'Vendor', 'Model', 'Rev']);
    expect(view.recordIdLabel.Text).toBe('1');
    expect(view.jobNameTextBox.Text).toBe('job1');
    expect(view.dvdKeyTextBox.Text).toBe('SYNTHETIC-KEY-0001');
    expect(view.vendorLabel.Text).toBe('LITEON');
    expect(view.modelLabel.Text).toBe('DG-16D1S');
    expect(view.revLabel.Text).toBe('rev1');
    expect(view.firmwareTypeLabel.Text).toBe('Phat');
    expect(view.keyLocationLabel.Text).toBe('KeyLoc1');
    expect(view.spoofedAsLabel.Text).toBe('DG-16D4S');
    expect(view.osigLabel.Text).toBe('Xtreme');
    expect(view.createdLabel.Text).toBe('Sat Dec 12 08:01:00 2026');
    expect(view.lastUpdatedLabel.Text).toBe('Sun Dec 13 10:00:00 2026');
    // LastFile when there is one; else WorkingDir and a backslash.
    expect(view.fileLocationTextBox.Text).toBe('C:\\JF\\job1\\Orig.bin');
    view.recordsDataGrid.CurrentRowIndex = 1;
    expect(view.fileLocationTextBox.Text).toBe('C:\\JF\\job2\\');
    expect(view.spoofedAsLabel.Text).toBe('');
    expect(view.recordsDataGrid.IsSelected(1)).toBe(true);
  });

  it('has no rows without an Index, and throws for a record missing a value, as the original does', async () => {
    Registry.CurrentUser.CreateSubKey('JF_KeyDB\\1').SetValue('Key', 'SYNTHETIC-KEY-0001');
    const view = await loaded();
    expect(rowTexts(view)).toEqual([]);
    expect(view.recordIdLabel.Text).toBe('');
    seed([record(1)]);
    Registry.CurrentUser.CreateSubKey('JF_KeyDB\\1').DeleteValue('Osig');
    expect(() => view.LoadKeyDatabase()).toThrow(/Object reference/);
  });

  it('filters by job name on Enter, and says so when none match', async () => {
    seed([record(1, { JobName: 'Alpha' }), record(2, { JobName: 'alpine' }), record(3, { JobName: 'Beta' })]);
    const view = await loaded();
    view.jobSearchTextBox.Text = 'al';
    await view.jobSearchTextBox_KeyDown(view.jobSearchTextBox, new KeyEventArgs(Keys.A));
    expect(rowTexts(view)).toHaveLength(3);
    await view.jobSearchTextBox_KeyDown(view.jobSearchTextBox, new KeyEventArgs(Keys.Enter));
    await Promise.resolve();
    expect(rowTexts(view).map((t) => t[0])).toEqual(['1', '2']);
    expect(boxes).toEqual([]);
    view.jobSearchTextBox.Text = 'zzz';
    await view.jobSearchTextBox_KeyDown(view.jobSearchTextBox, new KeyEventArgs(Keys.Enter));
    await Promise.resolve();
    expect(boxes).toEqual([{ text: 'No matching Jobs Found', caption: 'Filter' }]);
    expect(rowTexts(view)).toHaveLength(3);
    expect(view.keyDatabaseDataSet.Tables.Item('Table1')!.DefaultView.RowFilter).toBe('');
  });

  it('shows only the record Form1 asks for, and all of them where there is none', async () => {
    seed([record(1), record(2), record(3)]);
    let view = await loaded(2);
    expect(rowTexts(view).map((t) => t[0])).toEqual(['2']);
    expect(view.recordIdLabel.Text).toBe('2');
    expect(view.recordsDataGrid.IsSelected(0)).toBe(true);
    view = await loaded(9);
    expect(boxes).toEqual([{ text: 'No matching Jobs Found', caption: 'Filter' }]);
    expect(rowTexts(view)).toHaveLength(3);
  });

  it('moves the current record with a left click and the grid asks for the right-clicked one', async () => {
    seed([record(1), record(2), record(3)]);
    const view = await loaded();
    const grid = view.recordsDataGrid;
    // Rows are 17 px high under a 17 px header inside the grid's 2 px border.
    grid.MouseDown.invoke(grid, new MouseEventArgs('Right', 1, 20, 2 + 17 + 17 * 2 + 3));
    expect(view.recordIdLabel.Text).toBe('3');
    expect([grid.IsSelected(0), grid.IsSelected(2)]).toEqual([false, true]);
    // Left: the viewer's handler does nothing; MouseUp selects the current row.
    grid.MouseDown.invoke(grid, new MouseEventArgs('Left', 1, 20, 2 + 17 + 3));
    grid.UnSelect(2);
    grid.MouseUp.invoke(grid, new MouseEventArgs('Left', 1, 20, 2 + 17 + 3));
    expect(grid.IsSelected(2)).toBe(true);
    // Blank space is no row: the record shown stays.
    grid.MouseDown.invoke(grid, new MouseEventArgs('Right', 1, 20, 2 + 17 + 17 * 5));
    expect(view.recordIdLabel.Text).toBe('3');
  });

  it('flags the selected record deleted and reloads', async () => {
    seed([record(1), record(2), record(3)]);
    const view = await loaded();
    view.recordsDataGrid.CurrentRowIndex = 1;
    view.deleteRecordMenuItem_Click();
    await Promise.resolve();
    expect(valuesOf('JF_KeyDB\\2')['Deleted']).toBe('1');
    expect(rowTexts(view).map((t) => t[0])).toEqual(['1', '3']);
    // The table was cleared and refilled: the current row is the first.
    expect(view.recordIdLabel.Text).toBe('1');
    expect(view.recordsDataGrid.IsSelected(0)).toBe(true);
  });

  it('opens Job History for the record, from the button and from a double click', async () => {
    seed([record(1), record(2)]);
    const view = await loaded();
    const shown: number[] = [];
    vi.spyOn(Form.prototype, 'ShowDialog').mockImplementation(function (this: Form) {
      shown.push((this as unknown as { KeyNumber: number }).KeyNumber);
      return Promise.resolve(DialogResult.Cancel);
    });
    view.recordsDataGrid.CurrentRowIndex = 1;
    await view.jobHistoryButton_Click();
    await view.recordsDataGrid_DoubleClick();
    expect(shown).toEqual([2, 2]);
  });
});

describe('DataBaseView: Open Job File', () => {
  /** A working folder JF with job1\Orig.bin, a viewer over a stand-in for Form1 that loads into `loaded`. */
  async function withOwner(
    files: string[],
  ): Promise<{ view: DataBaseView; loaded: File[]; dir: FakeDir; owner: Form }> {
    seed([
      record(1, { LastFile: 'C:\\JF\\job1\\Orig.bin' }),
      record(2, { WorkingDir: 'C:\\Elsewhere\\job2' }),
    ]);
    const dir = new FakeDir('JF');
    const job = dir.addDir('job1');
    for (const f of files) job.addFile(f, new Uint8Array([1, 2, 3]));
    const loadedFiles: File[] = [];
    const owner = Object.assign(new Form(), {
      backupFolder: dir.handle,
      backupFolderPath: 'C:\\JF',
      logTextBox: { AppendText: () => undefined },
      LoadFirmwareFile: (file: File, slot: number): Promise<number> => {
        expect(slot).toBe(0);
        loadedFiles.push(file);
        return Promise.resolve(1);
      },
    });
    const view = await loaded();
    view.Owner = owner;
    return { view, loaded: loadedFiles, dir, owner };
  }

  it('loads the record file as the Source and answers OK, with no picker', async () => {
    const { view, loaded: files } = await withOwner(['Orig.bin']);
    await view.openJobFileButton_Click();
    expect(files.map((f) => f.name)).toEqual(['Orig.bin']);
    expect(view.DialogResult).toBe(DialogResult.OK);
    expect(picker.openCalls).toEqual([]);
  });

  it('asks for the file when only its folder is there, and loads the one picked', async () => {
    const { view, loaded: files, dir } = await withOwner(['Other.bin']);
    picker.open.push({ file: new File([new Uint8Array(3)], 'Other.bin'), handle: null });
    await view.openJobFileButton_Click();
    expect(picker.openCalls).toEqual([
      ['Firmware file (*.bin)|*.bin|All Files (*.*)|*.*', dir.dirs.get('job1')],
    ]);
    expect(files.map((f) => f.name)).toEqual(['Other.bin']);
    expect(view.DialogResult).toBe(DialogResult.OK);
  });

  it('does nothing when the picker is cancelled, or neither the file nor its folder can be reached', async () => {
    const { view, loaded: files } = await withOwner(['Other.bin']);
    await view.openJobFileButton_Click();
    expect(picker.openCalls).toHaveLength(1);
    view.recordsDataGrid.CurrentRowIndex = 1;
    await view.openJobFileButton_Click();
    expect(picker.openCalls).toHaveLength(1);
    expect(files).toEqual([]);
    expect(view.DialogResult).toBe(DialogResult.None);
    expect(boxes).toEqual([]);
  });
});

describe('DataBaseView: CSV', () => {
  it('exports what ExportKeyDatabaseToCsv builds, byte for byte', async () => {
    // Derived from DataBaseView.h's ExportKeyDatabaseToCsv: the header ",,JungleFlasher Key Database," + the
    // first 24 characters of asctime(localtime(now)) + "," + the value of Index + " keys present!" + "\n"; then,
    // for each record 1..Index that has a Key value (deleted ones too), its number, JobName, Created, WorkingDir,
    // Osig, Spoof (empty text when there is none), Vendor, Model, Rev, Type, Key, KeyLoc, Updated ("n/a" when
    // there is none), LastFile ("n/a" when there is none) and the SerList value name that holds the record's
    // number ("n/a" when there is none), each followed by ",", and the last by "\n". fopen(name, "w+") writes
    // each "\n" as "\r\n".
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    seedThree();
    const view = await loaded();
    const target = csvTarget();
    picker.save.push(target.handle);
    await view.exportCsvButton_Click();
    expect(picker.saveCalls).toHaveLength(1);
    expect(picker.saveCalls[0]![0]).toMatchObject({
      filter: 'KeyDb Backup file (*.csv)|*.csv|All Files (*.*)|*.*',
      fileName: 'KeyDB.csv',
    });
    expect(latin1(target.bytes())).toBe(THREE_CSV);
  });

  it('writes nothing when the save dialog is cancelled', async () => {
    seedThree();
    const view = await loaded();
    await view.ExportKeyDatabaseToCsv();
    expect(picker.saveCalls).toHaveLength(1);
    expect(boxes).toEqual([]);
  });

  it("says Can't open file when the file can't be written", async () => {
    seedThree();
    const view = await loaded();
    picker.save.push({
      name: 'KeyDB.csv',
      createWritable: () => Promise.reject(new DOMException('no', 'NotAllowedError')),
    });
    await view.ExportKeyDatabaseToCsv();
    expect(boxes).toEqual([{ text: 'KeyDB.csv', caption: "Can't open file" }]);
  });

  it('writes Windows-1252 text', async () => {
    seed([record(1, { JobName: 'J\u00f6b\u20ac', Spoof: 'S' })]);
    const view = await loaded();
    const target = csvTarget();
    picker.save.push(target.handle);
    await view.ExportKeyDatabaseToCsv();
    const bytes = [...target.bytes()];
    expect(bytes).toContain(0xf6);
    expect(bytes).toContain(0x80);
  });

  it('imports a file desktop JungleFlasher wrote (CRLF lines) into the registry', async () => {
    // Derived from ImportKeyDatabaseFromCsv: the count is the first word of the header's third comma-separated
    // token, each following line gives 15 fields, record k of the file becomes JF_KeyDB\(Index + k), its
    // fields go to JobName, Created, WorkingDir, Osig, Spoof, Vendor, Model, Rev, Type, Key, KeyLoc, Updated
    // and Lastfile; KeyList maps each Key to the number, and SerList each serial but "n/a".
    seed([record(7)]);
    const text =
      ',,JungleFlasher Key Database,Sat Dec 12 09:05:03 2026,2 keys present!\r\n' +
      '1,jobA,Created A,C:\\JF\\jobA,Xtreme,SpoofA,LITEON,ModelA,RevA,Phat,SYNTHETIC-KEY-00A,KeyLocA,UpdA,C:\\JF\\jobA\\Orig.bin,SERIAL-A\r\n' +
      '2,jobB,Created B,C:\\JF\\jobB,Xtreme,SpoofB,BENQ,ModelB,RevB,Slim,SYNTHETIC-KEY-00B,KeyLocB,n/a,n/a,n/a\r\n';
    picker.open.push(csvFile(text));
    const view = await loaded();
    expect(rowTexts(view)).toHaveLength(1);
    await view.importCsvButton_Click();
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB').GetValue('Index')).toBe('3');
    expect(valuesOf('JF_KeyDB\\2')).toEqual({
      Index: '2',
      JobName: 'jobA',
      Created: 'Created A',
      WorkingDir: 'C:\\JF\\jobA',
      Osig: 'Xtreme',
      Spoof: 'SpoofA',
      Vendor: 'LITEON',
      Model: 'ModelA',
      Rev: 'RevA',
      Type: 'Phat',
      Key: 'SYNTHETIC-KEY-00A',
      KeyLoc: 'KeyLocA',
      Updated: 'UpdA',
      Lastfile: 'C:\\JF\\jobA\\Orig.bin',
    });
    expect(valuesOf('JF_KeyDB\\3')['Updated']).toBe('n/a');
    expect(valuesOf('JF_KeyDB\\KeyList')).toMatchObject({
      'SYNTHETIC-KEY-00A': '2',
      'SYNTHETIC-KEY-00B': '3',
    });
    expect(valuesOf('JF_KeyDB\\SerList')).toEqual({ 'SERIAL-A': '2' });
    // The viewer reloaded: three records, and a record reads Lastfile as LastFile.
    expect(rowTexts(view).map((t) => t[0])).toEqual(['1', '2', '3']);
    view.recordsDataGrid.CurrentRowIndex = 1;
    expect(view.fileLocationTextBox.Text).toBe('C:\\JF\\jobA\\Orig.bin');
    expect(view.Cursor).toBe('default');
  });

  it('reads LF-only files too', async () => {
    picker.open.push(
      csvFile(
        ',,JungleFlasher Key Database,Sat Dec 12 09:05:03 2026,1 keys present!\n' +
          '1,jobA,C,W,Xtreme,Sp,V,M,R,T,SYNTHETIC-KEY-00A,KL,U,L,n/a\n',
      ),
    );
    const view = await loaded();
    await view.importCsvButton_Click();
    expect(valuesOf('JF_KeyDB\\1')['JobName']).toBe('jobA');
    expect(valuesOf('JF_KeyDB\\SerList')).toEqual({});
  });

  it('round-trips: what is exported imports into an empty database and exports again the same', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    seed(
      [
        record(1, {
          Spoof: 'DG-16D4S',
          Updated: 'Sun Dec 13 10:00:00 2026',
          LastFile: 'C:\\JF\\job1\\Orig.bin',
        }),
        record(2, { Spoof: 'DG-16D5S' }),
      ],
      { D608CG73880800349: 1, D608CG73880800350: 2 },
    );
    let view = await loaded();
    const first = csvTarget();
    picker.save.push(first.handle);
    await view.ExportKeyDatabaseToCsv();
    const exported = latin1(first.bytes());
    expect(exported.split('\r\n')).toHaveLength(4);

    localStorage.clear();
    picker.open.push(csvFile(exported));
    view = await loaded();
    expect(rowTexts(view)).toEqual([]);
    await view.importCsvButton_Click();
    expect(rowTexts(view).map((t) => t[0])).toEqual(['1', '2']);
    const second = csvTarget();
    picker.save.push(second.handle);
    await view.ExportKeyDatabaseToCsv();
    expect(latin1(second.bytes())).toBe(exported);
  });

  it('appends an import to the records already there, and each file starts at the next number', async () => {
    seed([record(1), record(2)]);
    const line = (n: string): string =>
      `${n},job${n},C,W,Xtreme,Sp,V,M,R,T,SYNTHETIC-KEY-0${n}9,KL,U,L,n/a\n`;
    const file = ',,JungleFlasher Key Database,Sat Dec 12 09:05:03 2026,1 keys present!\n' + line('1');
    picker.open.push(csvFile(file), csvFile(file));
    const view = await loaded();
    await view.importCsvButton_Click();
    await view.importCsvButton_Click();
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB').GetValue('Index')).toBe('4');
    expect(valuesOf('JF_KeyDB\\3')['JobName']).toBe('job1');
    expect(valuesOf('JF_KeyDB\\4')['JobName']).toBe('job1');
  });

  it('leaves the database alone when the open dialog is cancelled', async () => {
    seed([record(1)]);
    const view = await loaded();
    await view.importCsvButton_Click();
    expect(Registry.CurrentUser.CreateSubKey('JF_KeyDB').GetValue('Index')).toBe('1');
    expect(rowTexts(view)).toHaveLength(1);
  });

  it("keeps the original's strtok: an empty field shifts the ones after it, even in its own export", async () => {
    // Record 2 of THREE_CSV has no Spoof, so its line has ",," after Osig; strtok reads that as one comma.
    picker.open.push(csvFile(THREE_CSV));
    const view = await loaded();
    await view.importCsvButton_Click();
    const second = valuesOf('JF_KeyDB\\2');
    expect([second['Spoof'], second['Vendor'], second['Key'], second['Updated'], second['Lastfile']]).toEqual(
      ['LITEON', 'DG-16D2S', 'KeyLoc2', 'n/a', 'n/a'],
    );
  });

  it('repeats the last line when the file has fewer lines than its header counts, as fgets leaves its buffer', async () => {
    // With no line to read, fgets leaves `line`, which strtok has cut at the first field: only the number is left.
    picker.open.push(
      csvFile(
        ',,JungleFlasher Key Database,Sat Dec 12 09:05:03 2026,2 keys present!\n' +
          '9,jobA,C,W,Xtreme,Sp,V,M,R,T,SYNTHETIC-KEY-00A,KL,U,L,n/a\n',
      ),
    );
    const view = await loaded();
    await view.importCsvButton_Click();
    expect(valuesOf('JF_KeyDB\\1')['JobName']).toBe('jobA');
    expect(valuesOf('JF_KeyDB\\2')).toMatchObject({ Index: '2', JobName: '', Key: '', Created: '' });
  });

  it('cuts a line at 1023 characters, as fgets with a 1024-byte buffer does', async () => {
    const long = 'x'.repeat(1100);
    picker.open.push(
      csvFile(
        ',,JungleFlasher Key Database,Sat Dec 12 09:05:03 2026,1 keys present!\n' +
          `1,${long},C,W,Xtreme,Sp,V,M,R,T,SYNTHETIC-KEY-00A,KL,U,L,n/a\n`,
      ),
    );
    const view = await loaded();
    await view.importCsvButton_Click();
    expect(valuesOf('JF_KeyDB\\1')['JobName']).toBe('x'.repeat(1021));
    expect(valuesOf('JF_KeyDB\\1')['Created']).toBe('');
  });
});

describe("Form1's ways in", () => {
  /** Form1 over a working folder JF (C:\JF) with job1\Orig.bin, and the records of seedThree. */
  function form1(): { form: Form1; dir: FakeDir; loaded: File[] } {
    const form = new Form1();
    const dir = new FakeDir('JF');
    dir.addDir('job1').addFile('Orig.bin', new Uint8Array([1, 2, 3]));
    dir.addDir('job2');
    form.backupFolder = dir.handle;
    form.backupFolderPath = 'C:\\JF';
    form.workingFolderPath = 'C:\\JF';
    form.workingFolder = dir.handle;
    const files: File[] = [];
    form.LoadFirmwareFile = (file: File) => {
      files.push(file);
      return Promise.resolve(1);
    };
    seedThree();
    return { form, dir, loaded: files };
  }

  const shownView = async (): Promise<DataBaseView> => {
    await vi.waitFor(() => expect(Form.ActiveForm).toBeInstanceOf(DataBaseView));
    const view = Form.ActiveForm as DataBaseView;
    await vi.waitFor(() => expect(view.recordIdLabel.Text).not.toBe(''));
    return view;
  };

  it('the Open KeyDB button and the Source menu item take the record the viewer was closed on', async () => {
    for (const open of ['openKeyDbButton_Click', 'sourceOpenKeyDbMenuItem_Click'] as const) {
      const { form, dir, loaded: files } = form1();
      const done = form[open]();
      const view = await shownView();
      expect(view.initialRecordId).toBe(0);
      await view.openJobFileButton_Click();
      await done;
      expect(files.map((f) => f.name)).toEqual(['Orig.bin']);
      expect(form.workingFolderPath).toBe('C:\\JF\\job1');
      expect(form.currentJobName).toBe('job1');
      expect(form.workingFolder).toBe(dir.dirs.get('job1')!.handle);
    }
  });

  it('leaves the working folder and job as they were when the viewer is cancelled', async () => {
    const { form } = form1();
    form.currentJobName = 'before';
    const done = form.openKeyDbButton_Click();
    (await shownView()).Close();
    await done;
    expect([form.workingFolderPath, form.currentJobName]).toEqual(['C:\\JF', 'before']);
  });

  it("the Source key's menu item opens the viewer on the record of its key", async () => {
    const { form } = form1();
    form.keyDbKeyText = 'SYNTHETIC-KEY-0002';
    const done = form.openKeyDbRecordMenuItem_Click();
    const view = await shownView();
    expect(view.initialRecordId).toBe(2);
    expect(view.recordIdLabel.Text).toBe('2');
    view.Close();
    await done;
  });
});
