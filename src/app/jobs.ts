// Job History and the job folder menu items (phase 8): the Source menu's Job History (ShowJobHistory), the Key DB
// menu's Load Last File, Open Job Folder and Job History, and the key database's text dump (Ctrl+F12). Methods are
// added to Form1 (form1.ts) by module augmentation, as in ports.ts.
//
// What a browser changes:
// - File::Exists(keyDbLastFile) and Directory::Exists(...) can only be answered for what is under the working
//   folder the user picked (the Backup Dir): fileAtPath and folderAtPath (storage/folders.ts) answer for the key
//   database's paths, which are made of that folder's path and job folder names. A path outside it is "not found".
// - The Open Job Folder dialog's start folder is the job folder's handle, when it has one; Path::GetFullPath of the
//   picked file is the file itself.
// - ShowKeyDatabaseInNotepad opens the text in the desktop's Notepad (shell/notepad.ts, docs/PLAN.md, decision 12),
//   in place of the Process, FindWindow and WM_SETTEXT calls.
// - The CBT hook lines around each MessageBox::Show are dropped.
//
// Kept from the original: Open Job Folder tests the folder that holds the WorkingDir, not the WorkingDir;
// ShowKeyDatabaseInNotepad throws where a record lacks KeyLoc, Vendor, Model, Rev, Type, JobName, Created, Osig or
// WorkingDir (a null .ToString()) and, with no "Index" value, reads an unset count (here: no records).

import { Job_history } from '../dialogs/jobHistory';
import { GetDirectoryName } from '../firmware/path';
import { MessageBoxButtons, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { fileAtPath, folderAtPath } from '../storage/folders';
import { Registry } from '../storage/registry';
import { convertToInt } from './convert';
import { openFileDialog } from './files';
import { openNotepad } from '../shell/notepad';
import { asctime, Form1 } from './form1';
import './firmware';
import './keys';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    ShowJobHistory(): Promise<void>;
    ShowKeyDatabaseInNotepad(): void;
    /** The text ShowKeyDatabaseInNotepad shows (its `report`). */
    KeyDatabaseReport(): string;
    sourceHistoryMenuItem_Click(): Promise<void>;
    loadLastFileMenuItem_Click(): Promise<void>;
    openJobFolderMenuItem_Click(): Promise<void>;
    jobHistoryMenuItem_Click(): Promise<void>;
  }
}

/** key->GetValue(name)->ToString(): the original dereferences a missing value, which throws. */
function required(value: string | null): string {
  if (value === null) throw new TypeError('Object reference not set to an instance of an object.');
  return value;
}

/** String::Insert(index, value): throws where index is beyond the string, as .NET does. */
function insert(text: string, index: number, value: string): string {
  if (index > text.length) throw new RangeError('Index must be within the bounds of the String.');
  return text.slice(0, index) + value + text.slice(index);
}

Form1.prototype.ShowJobHistory = async function (this: Form1): Promise<void> {
  // ShowJobHistory
  if (this.sourceKeyTextBox.Text === '') return;
  const job = await this.GetOrAddKeyDatabaseIndex(this.sourceKeyTextBox.Text);
  const history = new Job_history();
  history.KeyNumber = job;
  await history.ShowDialog(this);
};

Form1.prototype.sourceHistoryMenuItem_Click = async function (this: Form1): Promise<void> {
  // sourceHistoryMenuItem_Click
  await this.ShowJobHistory();
};

Form1.prototype.loadLastFileMenuItem_Click = async function (this: Form1): Promise<void> {
  // loadLastFileMenuItem_Click
  const file = await fileAtPath(this.backupFolder, this.backupFolderPath, this.keyDbLastFile);
  if (file) await this.LoadFirmwareFile(file, 0);
  else
    await MessageBox.Show(
      'LastFile was not found in the specified location.',
      'Load Last File',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
};

Form1.prototype.openJobFolderMenuItem_Click = async function (this: Form1): Promise<void> {
  // openJobFolderMenuItem_Click
  const parent = await folderAtPath(
    this.backupFolder,
    this.backupFolderPath,
    GetDirectoryName(this.keyDbWorkingDir),
  );
  if (parent) {
    // InitialDirectory = keyDbWorkingDir; the dialog's FileName "ix16.bin" and DefaultExt are the picker's to
    // ignore. The picker starts in the job folder, or in the folder above it when that is the one that exists.
    const start =
      (await folderAtPath(this.backupFolder, this.backupFolderPath, this.keyDbWorkingDir)) ?? parent;
    const opened = await openFileDialog('Firmware file (*.bin)|*.bin|All Files (*.*)|*.*', start);
    if (opened) await this.LoadFirmwareFile(opened.file, 0);
  } else
    await MessageBox.Show(
      'Job Folder was not found.',
      'Open Job Folder',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
};

Form1.prototype.jobHistoryMenuItem_Click = async function (this: Form1): Promise<void> {
  // jobHistoryMenuItem_Click
  const job = await this.GetOrAddKeyDatabaseIndex(this.keyDbKeyText);
  const history = new Job_history();
  history.KeyNumber = job;
  await history.ShowDialog(this);
};

const RULE = '~'.repeat(70);

Form1.prototype.KeyDatabaseReport = function (this: Form1): string {
  // ShowKeyDatabaseInNotepad: the report.
  const rootKey = Registry.CurrentUser.CreateSubKey('JF_KeyDB');
  let indexText = '';
  let count = 0;
  const last = rootKey.GetValue('Index');
  if (last !== null) {
    indexText = last;
    count = convertToInt(indexText) + 1;
  }
  rootKey.Close();
  let report = 'JungleFlasherEx Key Database - dumped at ';
  report += asctime(new Date()).slice(0, 24) + '\r\n';
  report += indexText + ' keys present!' + '\r\n';
  for (let i = 1; i < count; i++) {
    const key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + String(i));
    if (key.GetValue('Key') !== null) {
      const keyText = required(key.GetValue('Key'));
      const keyLoc = required(key.GetValue('KeyLoc'));
      const vendor = required(key.GetValue('Vendor'));
      const model = required(key.GetValue('Model'));
      const rev = required(key.GetValue('Rev'));
      const type = required(key.GetValue('Type'));
      const jobName = required(key.GetValue('JobName'));
      const created = required(key.GetValue('Created'));
      const spoof = key.GetValue('Spoof') ?? '';
      const updated = key.GetValue('Updated') ?? '';
      const osig = required(key.GetValue('Osig'));
      const workingDir = required(key.GetValue('WorkingDir'));
      key.Close();
      report += RULE + '\r\n\r\n';
      report += '  ' + String(i) + '\t' + 'Job: ' + jobName + '\t' + ' Created: ' + created + '\r\n\r\n';
      report += '  ' + workingDir + '\r\n\r\n';
      report += '  Osig:  [' + osig + ']' + '\r\n';
      if (spoof !== '') report += '  Spoof: [' + spoof + ']' + '\r\n';
      report += '\r\n';
      let line = ' '.repeat(58);
      line = insert(line, 0, vendor);
      line = insert(line, 9, model);
      line = insert(line, 19, rev);
      line = insert(line, 27, type);
      report += '  ' + line + '\r\n\r\n';
      report += '  Key: ' + keyText + ' @ ' + keyLoc + '\r\n\r\n';
      if (updated !== '') report += '  Last Updated: ' + updated + '\r\n\r\n';
    }
  }
  report += RULE + '\r\n';
  return report;
};

Form1.prototype.ShowKeyDatabaseInNotepad = function (this: Form1): void {
  // ShowKeyDatabaseInNotepad: the report in Notepad, titled as the original titles it.
  openNotepad('JungleFlasherEx Key Database', this.KeyDatabaseReport());
};
