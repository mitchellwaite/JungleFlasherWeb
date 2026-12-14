// The Options tab and the firmware folder: not in the original (docs/PLAN.md, decision 10).
//
// JungleFlasher reads its firmware images (the LT-Plus and stock images the auto-loads load, the folder Load LT-Plus
// and the write dialog open in) from the `firmware` folder next to JungleFlasher.exe. A page has no such folder: the
// user picks one, once, with a dialog like Ctrl+F5's, and the browser keeps its handle (IndexedDB, as the Backup
// Dir's). Unset, the lookups use the working folder's `firmware` folder, as before.
//
// The tab also shows the Backup Dir and the registry settings JungleFlasher reads but has no control for: a desktop
// user set those with regedit, which a page's user can't. Each keeps JungleFlasher's value name and meaning.

import { FirmwareFolder } from '../dialogs/firmwareFolder';
import { ToolTip } from '../forms/components';
import { CheckState, DialogResult } from '../forms/core';
import { canRead, loadFolder, saveFolder } from '../storage/folders';
import { Registry } from '../storage/registry';
import { Form1 } from './form1';

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    GetFirmwareFolder(): Promise<{ folder: FileSystemDirectoryHandle | null; path: string }>;
    CheckFirmwareFolder(): Promise<void>;
    SetFirmwareFolder(): Promise<void>;
    LoadOptionsTab(): void;
    ShowOptionsFolders(): void;
    firmwareFolderButton_Click(): Promise<void>;
    writeKeyCheckBox_CheckedChanged(): void;
    noKeepDbCheckBox_CheckedChanged(): void;
    doComCheckBox_CheckedChanged(): void;
    delay79TextBox_Leave(): void;
  }
}

/** The registry value the firmware folder's path is kept under (a name JungleFlasher doesn't use). */
const FIRMWARE_FOLDER = 'FirmwareFolder';
/** The tab's controls are being set from the registry: their Changed events write nothing back. */
let loading = false;

const hasFolderPicker = (): boolean => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

Form1.prototype.GetFirmwareFolder = async function (this: Form1) {
  // The folder the original's `<JungleFlasher.exe's folder>\firmware` stands for, and that path as the "Can't open
  // file" boxes show it (ending in `\`): the firmware folder, or else the working folder's `firmware` folder.
  if (this.firmwareFolder) return { folder: this.firmwareFolder, path: this.firmwareFolderPath };
  let folder: FileSystemDirectoryHandle | null;
  try {
    folder = (await this.workingFolder?.getDirectoryHandle('firmware')) ?? null;
  } catch {
    folder = null;
  }
  return { folder, path: (this.workingFolder ? this.workingFolderPath + '\\' : '') + 'firmware\\' };
};

Form1.prototype.CheckFirmwareFolder = async function (this: Form1): Promise<void> {
  // At startup: the firmware folder kept from the last session, or the dialog when there is none. A browser that
  // can't pick folders has none to ask for (main.ts has said what it lacks). After a restart the browser may ask
  // for access to the folder again, which needs a click: the dialog's OK gives it.
  if (!hasFolderPicker()) return;
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  const path = key.GetValue(FIRMWARE_FOLDER);
  key.Close();
  const folder = path !== null ? await loadFolder(FIRMWARE_FOLDER) : null;
  if (path !== null && folder) {
    this.firmwareFolder = folder;
    this.firmwareFolderPath = path;
    if (await canRead(folder, false)) return;
  }
  await this.SetFirmwareFolder();
};

Form1.prototype.SetFirmwareFolder = async function (this: Form1): Promise<void> {
  // The Set Firmware Folder dialog (as Ctrl+F5's): a folder picked with "..." becomes the firmware folder; a box
  // cleared with Delete clears it (back to the working folder's), as Ctrl+F5's clears the Backup Dir.
  const dialog = new FirmwareFolder();
  if (this.firmwareFolder) {
    dialog.folderPathTextBox.Text = this.firmwareFolderPath;
    dialog.selectedFolder = this.firmwareFolder;
  }
  const result = await dialog.ShowDialog(this);
  if (result === DialogResult.OK && dialog.selectedFolder && dialog.folderPathTextBox.Text !== '') {
    const folder = dialog.selectedFolder;
    const path = dialog.folderPathTextBox.Text;
    // First, while the OK click still counts: the browser may ask the user for access to a folder kept from the
    // last session.
    const readable = await canRead(folder, true);
    this.firmwareFolder = folder;
    this.firmwareFolderPath = path;
    const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    key.SetValue(FIRMWARE_FOLDER, path);
    key.Close();
    await saveFolder(FIRMWARE_FOLDER, folder);
    if (readable) this.logTextBox.AppendText(`Firmware folder set as '${path}'` + '\r\n');
    else this.logTextBox.AppendText(`Firmware folder '${path}' can't be read.` + '\r\n');
  } else if (result === DialogResult.OK && this.firmwareFolder && dialog.folderPathTextBox.Text === '') {
    this.firmwareFolder = null;
    this.firmwareFolderPath = '';
    const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    key.DeleteValue(FIRMWARE_FOLDER);
    key.Close();
    await saveFolder(FIRMWARE_FOLDER, null);
    this.logTextBox.AppendText('Firmware folder cleared.' + '\r\n');
  }
  this.ShowOptionsFolders();
};

Form1.prototype.LoadOptionsTab = function (this: Form1): void {
  // The tab's controls from the registry, at the end of Form1_Load. Each value is read where JungleFlasher reads it
  // (Form1_Load, ExecuteUnlock79PortIo); this only shows it, writing nothing.
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  loading = true;
  try {
    this.writeKeyCheckBox.CheckState =
      key.GetValue('WriteKey') !== null ? CheckState.Checked : CheckState.Unchecked;
    this.noKeepDbCheckBox.CheckState =
      key.GetValue('NoKeepDB') === '1' ? CheckState.Checked : CheckState.Unchecked;
    this.doComCheckBox.CheckState =
      (key.GetValue('DoCom') ?? '1') === '1' ? CheckState.Checked : CheckState.Unchecked;
    this.delay79TextBox.Text = key.GetValue('Delay79') ?? '500';
  } finally {
    loading = false;
    key.Close();
  }
  this.ShowOptionsFolders();
  const tips = new ToolTip();
  tips.SetToolTip(
    this.delay79TextBox,
    'How long the 79 Unlock plays the audio CD before pausing it, in mS (500).',
  );
  if (!hasFolderPicker()) {
    const why = "Not in this browser: it can't open folders (the File System Access API).";
    for (const button of [this.firmwareFolderButton, this.backupFolderButton]) {
      button.Enabled = false;
      tips.SetToolTip(button, why);
    }
  }
};

Form1.prototype.ShowOptionsFolders = function (this: Form1): void {
  this.firmwareFolderTextBox.Text = this.firmwareFolder ? this.firmwareFolderPath : '';
  this.backupFolderTextBox.Text = this.hasBackupFolder ? this.backupFolderPath : '';
};

Form1.prototype.firmwareFolderButton_Click = function (this: Form1): Promise<void> {
  return this.SetFirmwareFolder();
};

Form1.prototype.writeKeyCheckBox_CheckedChanged = function (this: Form1): void {
  // WriteKey: any value shows the Target menu's Write Key (Form1_Load); shown or hidden at once here.
  if (loading) return;
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  if (this.writeKeyCheckBox.Checked) key.SetValue('WriteKey', '1');
  else key.DeleteValue('WriteKey');
  key.Close();
  this.targetWriteKeyMenuItem.Visible = this.writeKeyCheckBox.Checked;
};

Form1.prototype.noKeepDbCheckBox_CheckedChanged = function (this: Form1): void {
  // NoKeepDB "1": no key is added to the key database, and the Source menu's two key database items are hidden
  // (Form1_Load). Applied at once here; every use tests isKeyDbDisabled when it runs.
  if (loading) return;
  const off = this.noKeepDbCheckBox.Checked;
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  if (off) key.SetValue('NoKeepDB', '1');
  else key.DeleteValue('NoKeepDB');
  key.Close();
  this.isKeyDbDisabled = off;
  this.sourceUpdateKeyDbMenuItem.Visible = !off;
  this.sourceOpenKeyDbMenuItem.Visible = !off;
};

Form1.prototype.doComCheckBox_CheckedChanged = function (this: Form1): void {
  // DoCom: Form1_Load looks for kits only when it is "1" (its default); read at startup only.
  if (loading) return;
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  key.SetValue('DoCom', this.doComCheckBox.Checked ? '1' : '0');
  key.Close();
};

Form1.prototype.delay79TextBox_Leave = function (this: Form1): void {
  // Delay79: read by each 79 Unlock (Convert::ToInt32, which throws on anything but a number). Only a whole number
  // of mS is kept; anything else puts the kept value back.
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  const text = this.delay79TextBox.Text.trim();
  if (/^\d{1,6}$/.test(text)) {
    const value = String(Number(text));
    key.SetValue('Delay79', value);
    this.delay79TextBox.Text = value;
  } else this.delay79TextBox.Text = key.GetValue('Delay79') ?? '500';
  key.Close();
};
