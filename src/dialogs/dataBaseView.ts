// Key DataBase Viewer (DataBaseView.h): the records of the key database (HKCU\JF_KeyDB, here storage/registry.ts's
// Registry) in a grid, with the selected record's properties beside it; a search by job name, a delete (a flag on
// the record), the Job History dialog, and the database's CSV export and import. Form1 opens it from the Source
// menu, the Open KeyDB button and the Source key's menu (app/keydb.ts); on OK Form1 takes fileLocationTextBox
// and jobNameTextBox.
//
// What a browser changes:
// - "Open Job File" (openJobFileButton_Click) told Form1 to load the file by sending the text box
//   "EasyToFindSource" a WM_SETTEXT (FindWindowA, FindWindowExA, SendMessageA). Those hand-off boxes are dropped
//   (docs/PLAN.md, decision 8): the dialog calls its owner, Form1, directly. A page reaches only files under the
//   working folder the user picked, so the file is found with fileAtPath (storage/folders.ts) from Form1's
//   backupFolder; where it can't be reached the original's other branches run (the folder, then nothing).
// - The OpenFileDialog and SaveFileDialog are the browser's pickers (app/files.ts). The picked file's name is
//   all a page is given, and InitialDirectory, FileName's proposal for an open dialog, DefaultExt, CheckFileExists,
//   CheckPathExists, RestoreDirectory and OverwritePrompt have no equivalent (the picker asks about overwriting
//   itself).
// - fopen on a path can't fail on a picked file; where reading or writing it fails the original's "Can't open
//   file" box is shown.
// - Dropped: the CBT hook lines around message boxes (none here), the free of the marshalled strings.
// - A save that doesn't happen is logged in Form1's log (files.ts, docs/PLAN.md decision 6).
// - The data bindings (vendorLabel->DataBindings->Add(...)) are forms/data.ts's `dataBindings`; all are read-only
//   controls, so they only show the grid's current row.
//
// Not ported: HandleJobFilterEvent (nothing hooks it; FilterByJobName is what the Enter key calls).
//
// The original's bugs here stay (docs/PLAN.md, "Bugs in the original", 25 to 28):
// - Export and import cut the registry's values apart with C's strtok, which treats a run of commas as one: an
//   empty field (a record with no Spoof) shifts the fields after it by one, so such a file imports wrongly, even
//   the one this very export wrote.
// - fgets(line, 1024): a line over 1023 characters is read as several lines.
// - A file with fewer data lines than its header says (the header counts Index, not the records) imports the
//   last line's buffer again: a record with only its first field (the ID).
// - A file that can't be opened leaves the form's cursor on AppStarting (the early return skips the reset).
// - ExportKeyDatabaseToCsv writes deleted records too, and records one by one it doesn't look at: its count is
//   the Index value, and a record missing a required value throws (NullReferenceException).
// - LoadKeyDatabase, Export and Import read `Index` only `if` it exists: without it `count` is uninitialised in
//   the original (here 0), and import writes "Lastfile" where the record's name for it is "LastFile" (the
//   registry's value names don't care about case).
// - Deleting (the grid's menu) acts on the record in recordIdLabel, which a right click on blank space leaves
//   as it was.

import { openFileDialog, saveFileDialog, writeFileHandle } from '../app/files';
import { asctime } from '../app/form1';
import { convertToInt } from '../app/convert';
import { FormOf } from '../forms/build';
import {
  Cursors,
  DialogResult,
  Keys,
  MessageBoxButtons,
  MessageBoxIcon,
  type KeyEventArgs,
  type MouseEventArgs,
} from '../forms/core';
import {
  DataGridCell,
  DataGridTableStyle,
  DataGridTextBoxColumn,
  dataBindings,
  type DataRow,
} from '../forms/data';
import { MessageBox } from '../forms/messagebox';
import { GetDirectoryName } from '../firmware/path';
import { DataBaseView as design } from '../generated/ui';
import { Registry, type RegistryKey } from '../storage/registry';
import { folderAtPath, fileAtPath, toAnsi } from '../storage/folders';
import { Job_history } from './jobHistory';

/** What the viewer uses of its owner, Form1 (a duck type: the dialogs don't import the main form). */
interface SourceOwner {
  backupFolder: FileSystemDirectoryHandle | null;
  backupFolderPath: string;
  logTextBox: { AppendText(text: string): void };
  LoadFirmwareFile(file: File, slot: number): Promise<number>;
}

function isSourceOwner(owner: unknown): owner is SourceOwner {
  return (
    typeof owner === 'object' &&
    owner !== null &&
    typeof (owner as SourceOwner).LoadFirmwareFile === 'function'
  );
}

/** `key->GetValue(name)->ToString()` on a value that must be there: a missing one is a NullReferenceException. */
function must(key: RegistryKey, name: string): string {
  const value = key.GetValue(name);
  if (value === null) throw new TypeError('Object reference not set to an instance of an object.');
  return value;
}

/** The CSV's file filters, as the original's export and import dialogs have them ("KeyDb" and "KeyDB"). */
const CSV_EXPORT_FILTER = 'KeyDb Backup file (*.csv)|*.csv|All Files (*.*)|*.*';
const CSV_IMPORT_FILTER = 'KeyDB Backup file (*.csv)|*.csv|All Files (*.*)|*.*';

/** The line buffer's size in ImportKeyDatabaseFromCsv: fgets reads at most 1023 characters of a line. */
const LINE_SIZE = 1024;

/**
 * The C runtime's strtok on one string: `next(delimiters)` is `strtok(0, delimiters)`; `start(text, delimiters)` is
 * `strtok(text, delimiters)`. Leading delimiters are skipped, so a run of them separates nothing.
 */
class Strtok {
  #text = '';
  #pos = 0;

  start(text: string | null, delimiters: string): string | null {
    if (text !== null) {
      this.#text = text;
      this.#pos = 0;
    }
    return this.next(delimiters);
  }

  next(delimiters: string): string | null {
    while (this.#pos < this.#text.length && delimiters.includes(this.#text[this.#pos]!)) this.#pos++;
    if (this.#pos >= this.#text.length) return null;
    const begin = this.#pos;
    while (this.#pos < this.#text.length && !delimiters.includes(this.#text[this.#pos]!)) this.#pos++;
    const token = this.#text.slice(begin, this.#pos);
    if (this.#pos < this.#text.length) this.#pos++;
    return token;
  }
}

/** A text-mode file as `fgets` reads it: CRLF becomes LF, Ctrl+Z ends it, and a line is cut at LINE_SIZE - 1. */
function fgetsReader(bytes: Uint8Array): () => string | null {
  let text = new TextDecoder('windows-1252').decode(bytes);
  const eof = text.indexOf('\x1a');
  if (eof >= 0) text = text.slice(0, eof);
  text = text.replace(/\r\n/g, '\n');
  let pos = 0;
  return () => {
    if (pos >= text.length) return null;
    const newline = text.indexOf('\n', pos);
    const end = Math.min(newline < 0 ? text.length : newline + 1, pos + LINE_SIZE - 1);
    const line = text.slice(pos, end);
    pos = end;
    return line;
  };
}

export class DataBaseView extends FormOf(design) {
  /** The record to show alone, from Form1 (the original's public initialRecordId): 0 shows them all. */
  initialRecordId = 0;

  /** Form1, when the dialog was shown over it. */
  #owner(): SourceOwner | null {
    return isSourceOwner(this.Owner) ? this.Owner : null;
  }

  // LoadKeyDatabase
  LoadKeyDatabase(): void {
    let count = 0;
    const dbKey = Registry.CurrentUser.CreateSubKey('JF_KeyDB');
    const index = dbKey.GetValue('Index');
    if (index !== null) count = convertToInt(index) + 1;
    dbKey.Close();
    for (let i = 1; i < count; i++) {
      const key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + String(i));
      if (key.GetValue('Key') !== null) {
        if (key.GetValue('Deleted') !== null) continue;
        const keyText = must(key, 'Key');
        const keyLoc = must(key, 'KeyLoc');
        const vendor = must(key, 'Vendor');
        const model = must(key, 'Model');
        const rev = must(key, 'Rev');
        const driveType = must(key, 'Type');
        const jobName = must(key, 'JobName');
        const created = must(key, 'Created');
        const spoof = key.GetValue('Spoof') !== null ? must(key, 'Spoof') : '';
        const updated = key.GetValue('Updated') !== null ? must(key, 'Updated') : '';
        const osig = must(key, 'Osig');
        let fileLoc: string;
        if (key.GetValue('LastFile') !== null) fileLoc = must(key, 'LastFile');
        else fileLoc = must(key, 'WorkingDir') + '\\';
        key.Close();
        const row: DataRow = this.recordsDataTable.NewRow();
        row.set('ID', String(i));
        row.set('Job_Name', jobName);
        row.set('Key', keyText);
        row.set('Model', model);
        row.set('Rev', rev);
        row.set('Vendor', vendor);
        row.set('FileLoc', fileLoc);
        row.set('KeyLoc', keyLoc);
        row.set('Type', driveType);
        row.set('Spoof', spoof);
        row.set('Osig', osig);
        row.set('Created', created);
        row.set('Updated', updated);
        this.recordsDataTable.addRow(row);
      }
    }
  }

  // DataBaseView_Load
  async DataBaseView_Load(): Promise<void> {
    this.LoadKeyDatabase();
    this.recordsDataGrid.DataSource = this.keyDatabaseDataSet.Tables.Item('Table1');
    const tableStyle = new DataGridTableStyle();
    tableStyle.MappingName = 'Table1';
    const colId = new DataGridTextBoxColumn();
    const colJobName = new DataGridTextBoxColumn();
    const colKey = new DataGridTextBoxColumn();
    const colVendor = new DataGridTextBoxColumn();
    const colModel = new DataGridTextBoxColumn();
    const colRev = new DataGridTextBoxColumn();
    colId.MappingName = 'ID';
    colId.HeaderText = 'ID';
    colId.Width = 30;
    tableStyle.GridColumnStyles.Add(colId);
    colJobName.MappingName = 'Job_Name';
    colJobName.HeaderText = 'Job Name';
    colJobName.Width = 65;
    tableStyle.GridColumnStyles.Add(colJobName);
    colKey.MappingName = 'Key';
    colKey.HeaderText = 'Key';
    colKey.Width = 235;
    tableStyle.GridColumnStyles.Add(colKey);
    colVendor.MappingName = 'Vendor';
    colVendor.HeaderText = 'Vendor';
    colVendor.Width = 65;
    tableStyle.GridColumnStyles.Add(colVendor);
    colModel.MappingName = 'Model';
    colModel.HeaderText = 'Model';
    colModel.Width = 60;
    tableStyle.GridColumnStyles.Add(colModel);
    colRev.MappingName = 'Rev';
    colRev.HeaderText = 'Rev';
    colRev.Width = 44;
    tableStyle.RowHeadersVisible = false;
    tableStyle.GridColumnStyles.Add(colRev);
    this.recordsDataGrid.TableStyles.Add(tableStyle);
    const table = this.recordsDataTable;
    dataBindings(this.vendorLabel).Add('Text', table, 'Vendor');
    dataBindings(this.modelLabel).Add('Text', table, 'Model');
    dataBindings(this.revLabel).Add('Text', table, 'Rev');
    dataBindings(this.createdLabel).Add('Text', table, 'Created');
    dataBindings(this.lastUpdatedLabel).Add('Text', table, 'Updated');
    dataBindings(this.recordIdLabel).Add('Text', table, 'ID');
    dataBindings(this.firmwareTypeLabel).Add('Text', table, 'Type');
    dataBindings(this.keyLocationLabel).Add('Text', table, 'KeyLoc');
    dataBindings(this.spoofedAsLabel).Add('Text', table, 'Spoof');
    dataBindings(this.osigLabel).Add('Text', table, 'Osig');
    dataBindings(this.jobNameTextBox).Add('Text', table, 'Job_Name');
    dataBindings(this.dvdKeyTextBox).Add('Text', table, 'Key');
    dataBindings(this.fileLocationTextBox).Add('Text', table, 'FileLoc');
    if (this.initialRecordId > 0) {
      await this.FilterByRecordId(this.initialRecordId);
      this.recordsDataGrid.CurrentRowIndex = 0;
      this.recordsDataGrid.Select(this.recordsDataGrid.CurrentRowIndex);
    }
  }

  // jobHistoryButton_Click
  async jobHistoryButton_Click(): Promise<void> {
    const history = new Job_history();
    history.KeyNumber = convertToInt(this.recordIdLabel.Text);
    await history.ShowDialog(this);
  }

  // deleteRecordMenuItem_Click
  deleteRecordMenuItem_Click(): void {
    // CreateSubKey("JF_KeyDB\\" + "") opens JF_KeyDB itself, as the registry does with a trailing backslash.
    const text = this.recordIdLabel.Text;
    const key = Registry.CurrentUser.CreateSubKey(text === '' ? 'JF_KeyDB' : 'JF_KeyDB\\' + text);
    key.SetValue('Deleted', '1');
    key.Close();
    this.recordsDataTable.Clear();
    this.LoadKeyDatabase();
  }

  // recordsDataGrid_MouseUp
  recordsDataGrid_MouseUp(_sender: unknown, e: MouseEventArgs): void {
    if (e.Button === 'Left') this.recordsDataGrid.Select(this.recordsDataGrid.CurrentRowIndex);
  }

  // recordsDataGrid_CurrentCellChanged
  recordsDataGrid_CurrentCellChanged(): void {
    this.recordsDataGrid.Select(this.recordsDataGrid.CurrentRowIndex);
  }

  // recordsDataGrid_MouseDown
  recordsDataGrid_MouseDown(_sender: unknown, e: MouseEventArgs): void {
    if (e.Button === 'Right') {
      this.recordsDataGrid.UnSelect(this.recordsDataGrid.CurrentRowIndex);
      const hit = this.recordsDataGrid.HitTest(e.X, e.Y);
      const cell = new DataGridCell();
      cell.RowNumber = hit.Row;
      cell.ColumnNumber = hit.Column;
      this.recordsDataGrid.CurrentCell = cell;
      this.recordsDataGrid.CurrentRowIndex = hit.Row;
      this.recordsDataGrid.Select(this.recordsDataGrid.CurrentRowIndex);
    }
  }

  // FilterByJobName
  async FilterByJobName(): Promise<void> {
    const view = this.keyDatabaseDataSet.Tables.Item('Table1')!.DefaultView;
    view.RowFilter = `Job_Name like '${this.jobSearchTextBox.Text}%'`;
    if (view.Count === 0) {
      await MessageBox.Show(
        'No matching Jobs Found',
        'Filter',
        MessageBoxButtons.OK,
        MessageBoxIcon.Asterisk,
      );
      view.RowFilter = '';
    }
  }

  // FilterByRecordId
  async FilterByRecordId(recordId: number): Promise<void> {
    const view = this.keyDatabaseDataSet.Tables.Item('Table1')!.DefaultView;
    view.RowFilter = `ID = ${String(recordId)}`;
    if (view.Count === 0) {
      await MessageBox.Show(
        'No matching Jobs Found',
        'Filter',
        MessageBoxButtons.OK,
        MessageBoxIcon.Asterisk,
      );
      view.RowFilter = '';
    }
  }

  // jobSearchTextBox_KeyDown
  async jobSearchTextBox_KeyDown(_sender: unknown, e: KeyEventArgs): Promise<void> {
    if (e.KeyCode === Keys.Enter) await this.FilterByJobName();
  }

  // recordsDataGrid_DoubleClick
  async recordsDataGrid_DoubleClick(): Promise<void> {
    const history = new Job_history();
    history.KeyNumber = convertToInt(this.recordIdLabel.Text);
    await history.ShowDialog(this);
  }

  // openJobFileButton_Click
  async openJobFileButton_Click(): Promise<void> {
    // Dropped: FindWindowA/FindWindowExA for Form1's "EasyToFindSource" box and the WM_SETTEXT to it. Form1's
    // sourceCommandTextBox_TextChanged answered it with LoadFirmwareFile(path, 0), called here.
    const owner = this.#owner();
    const path = this.fileLocationTextBox.Text;
    const file = owner ? await fileAtPath(owner.backupFolder, owner.backupFolderPath, path) : null;
    if (owner && file) {
      await owner.LoadFirmwareFile(file, 0);
      this.DialogResult = DialogResult.OK;
      this.Close();
      return;
    }
    // Directory::Exists(Path::GetDirectoryName(path))
    const folder = owner
      ? await folderAtPath(owner.backupFolder, owner.backupFolderPath, GetDirectoryName(path))
      : null;
    if (folder) {
      // The dialog's InitialDirectory was the text box's text (a file's path); the page starts in the folder.
      const opened = await openFileDialog('Firmware file (*.bin)|*.bin|All Files (*.*)|*.*', folder);
      if (opened) {
        await owner?.LoadFirmwareFile(opened.file, 0);
        this.DialogResult = DialogResult.OK;
        this.Close();
      }
    }
  }

  // ExportKeyDatabaseToCsv
  async ExportKeyDatabaseToCsv(): Promise<void> {
    let count = 0;
    const dbKey = Registry.CurrentUser.CreateSubKey('JF_KeyDB');
    const indexText = dbKey.GetValue('Index');
    if (indexText !== null) count = convertToInt(indexText) + 1;
    dbKey.Close();
    const serList = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList');
    const serCount = serList.ValueCount;
    const serNames = serList.GetValueNames();
    let csv = ',,JungleFlasher Key Database,';
    // asctime(localtime(&now)) without its newline, then Substring(0, 24).
    csv += asctime(new Date()).substring(0, 24);
    csv += ',' + (indexText ?? '') + ' keys present!' + '\n';
    for (let i = 1; i < count; i++) {
      const key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + String(i));
      if (key.GetValue('Key') !== null) {
        const keyText = must(key, 'Key');
        const keyLoc = must(key, 'KeyLoc');
        const vendor = must(key, 'Vendor');
        const model = must(key, 'Model');
        const rev = must(key, 'Rev');
        const driveType = must(key, 'Type');
        const jobName = must(key, 'JobName');
        const created = must(key, 'Created');
        const spoof = key.GetValue('Spoof') !== null ? must(key, 'Spoof') : '';
        const updated = key.GetValue('Updated') !== null ? must(key, 'Updated') : '';
        const osig = must(key, 'Osig');
        const workingDir = must(key, 'WorkingDir');
        const lastFile = key.GetValue('LastFile') !== null ? must(key, 'LastFile') : '';
        key.Close();
        let serial = '';
        for (let j = 0; j < serCount; j++) {
          if (serList.GetValue(serNames[j]!) === String(i)) {
            serial = serNames[j]!;
            break;
          }
        }
        csv += String(i) + ',';
        csv += jobName + ',';
        csv += created + ',';
        csv += workingDir + ',';
        csv += osig + ',';
        csv += spoof + ',';
        csv += vendor + ',';
        csv += model + ',';
        csv += rev + ',';
        csv += driveType + ',';
        csv += keyText + ',';
        csv += keyLoc + ',';
        csv += updated !== '' ? updated + ',' : 'n/a,';
        csv += lastFile !== '' ? lastFile + ',' : 'n/a,';
        csv += serial !== '' ? serial + '\n' : 'n/a\n';
      }
    }
    serList.Close();
    const handle = await saveFileDialog({
      filter: CSV_EXPORT_FILTER,
      fileName: 'KeyDB.csv',
      log: this.#owner()?.logTextBox ?? null,
    });
    if (handle) {
      // fopen(name, "w+") is a text-mode stream: each "\n" is written as "\r\n". fputs writes ANSI.
      const written = await writeFileHandle(handle, toAnsi(csv.replace(/\n/g, '\r\n')));
      if (!written) {
        await MessageBox.Show(handle.name, "Can't open file", MessageBoxButtons.OK);
        return;
      }
    }
  }

  // ImportKeyDatabaseFromCsv
  async ImportKeyDatabaseFromCsv(): Promise<void> {
    const opened = await openFileDialog(CSV_IMPORT_FILTER);
    if (!opened) return;
    this.Cursor = Cursors.AppStarting;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await opened.file.arrayBuffer());
    } catch {
      await MessageBox.Show(opened.file.name, "Can't open file", MessageBoxButtons.OK);
      return;
    }
    const fgets = fgetsReader(bytes);
    const strtok = new Strtok();
    // fgets leaves `line` as it was at the end of the file; strtok has cut it into tokens with NULs, so what is
    // left to read from it is its first token.
    let line = fgets() ?? '';
    strtok.start(line, ',');
    strtok.next(',');
    const third = strtok.next(',');
    const countToken = third === null ? strtok.next(' ') : strtok.start(third, ' ');
    const countText = countToken ?? '';
    const rowCount = convertToInt(countText);
    if (rowCount < 0) throw new RangeError('Arithmetic operation resulted in an overflow.');
    const table: string[][] = [];
    let rest = line;
    for (let i = 0; i < rowCount; i++) {
      const next = fgets();
      if (next !== null) line = next;
      else line = new Strtok().start(rest, ',') ?? '';
      rest = line;
      const cells = [strtok.start(line, ',') ?? ''];
      for (let j = 1; j < 15; j++) {
        cells.push(strtok.next(',\n') ?? '');
      }
      table.push(cells);
    }
    let key = Registry.CurrentUser.CreateSubKey('JF_KeyDB');
    const indexText = key.GetValue('Index') !== null ? must(key, 'Index') : '0';
    const first = convertToInt(indexText);
    key.SetValue('Index', String(rowCount + first));
    key.Close();
    for (let i = 0; i < rowCount; i++) {
      const cells = table[i]!;
      key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + String(i + 1 + first));
      key.SetValue('Index', String(i + 1 + first));
      key.SetValue('JobName', cells[1]!);
      key.SetValue('Created', cells[2]!);
      key.SetValue('WorkingDir', cells[3]!);
      key.SetValue('Osig', cells[4]!);
      key.SetValue('Spoof', cells[5]!);
      key.SetValue('Vendor', cells[6]!);
      key.SetValue('Model', cells[7]!);
      key.SetValue('Rev', cells[8]!);
      key.SetValue('Type', cells[9]!);
      key.SetValue('Key', cells[10]!);
      key.SetValue('KeyLoc', cells[11]!);
      key.SetValue('Updated', cells[12]!);
      key.SetValue('Lastfile', cells[13]!);
      key.Close();
    }
    for (let i = 0; i < rowCount; i++) {
      key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList');
      key.SetValue(table[i]![10]!, String(i + 1 + first));
      key.Close();
    }
    for (let i = 0; i < rowCount; i++) {
      if (table[i]![14] !== 'n/a') {
        key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\SerList');
        key.SetValue(table[i]![14]!, String(i + 1 + first));
        key.Close();
      }
    }
    this.Cursor = Cursors.Arrow;
  }

  // importCsvButton_Click
  async importCsvButton_Click(): Promise<void> {
    await this.ImportKeyDatabaseFromCsv();
    this.recordsDataTable.Clear();
    this.LoadKeyDatabase();
  }

  // exportCsvButton_Click
  async exportCsvButton_Click(): Promise<void> {
    await this.ExportKeyDatabaseToCsv();
  }

  // jobSearchTextBox_TextChanged: empty in the original (the search runs on Enter).
  jobSearchTextBox_TextChanged(): void {}
}
