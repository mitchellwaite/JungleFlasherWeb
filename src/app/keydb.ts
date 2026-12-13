// The Key DataBase Viewer's Form1 side (phase 8): the Source menu's Open KeyDB item, the Open KeyDB button and the
// Source key's "Open KeyDB record" menu item show the viewer (dialogs/dataBaseView.ts). When it closes with OK
// (its Open Job File button loaded the record's file as the Source) the working folder and the job name become the
// record's. Methods are added to Form1 (form1.ts) by module augmentation, as in samsung.ts.
//
// What a browser changes: the original sets only workingFolderPath, the path new files are saved under. A page
// saves through a folder handle, so the handle follows the path: the record's folder where it is under the folder
// the user picked (storage/folders.ts's folderAtPath, as the viewer's file lookup), otherwise none, and a save then
// goes to the save dialog, as the original's fopen into a folder that isn't there does.

import { DataBaseView } from '../dialogs/dataBaseView';
import { DialogResult } from '../forms/core';
import { GetDirectoryName } from '../firmware/path';
import { folderAtPath } from '../storage/folders';
import { Form1 } from './form1';
import './keys';

declare module './form1' {
  interface Form1 {
    sourceOpenKeyDbMenuItem_Click(): Promise<void>;
    openKeyDbButton_Click(): Promise<void>;
    openKeyDbRecordMenuItem_Click(): Promise<void>;
  }
}

/** What the three handlers do with the viewer's answer: the record's folder and job become the current ones. */
async function takeRecord(form: Form1, view: DataBaseView): Promise<void> {
  form.workingFolderPath = GetDirectoryName(view.fileLocationTextBox.Text);
  form.currentJobName = view.jobNameTextBox.Text;
  form.workingFolder = await folderAtPath(form.backupFolder, form.backupFolderPath, form.workingFolderPath);
}

Form1.prototype.sourceOpenKeyDbMenuItem_Click = async function (this: Form1): Promise<void> {
  // sourceOpenKeyDbMenuItem_Click
  const view = new DataBaseView();
  view.initialRecordId = 0;
  if ((await view.ShowDialog(this)) === DialogResult.OK) await takeRecord(this, view);
};

Form1.prototype.openKeyDbButton_Click = async function (this: Form1): Promise<void> {
  // openKeyDbButton_Click
  const view = new DataBaseView();
  view.initialRecordId = 0;
  if ((await view.ShowDialog(this)) === DialogResult.OK) await takeRecord(this, view);
};

Form1.prototype.openKeyDbRecordMenuItem_Click = async function (this: Form1): Promise<void> {
  // openKeyDbRecordMenuItem_Click: the viewer shows the record of the Source's key (added if there is none).
  const view = new DataBaseView();
  view.initialRecordId = await this.GetOrAddKeyDatabaseIndex(this.keyDbKeyText);
  if ((await view.ShowDialog(this)) === DialogResult.OK) await takeRecord(this, view);
};
