// @vitest-environment happy-dom
// The Options tab and the firmware folder (docs/PLAN.md, decision 10): not in the original. The folder the
// auto-loads read, its startup dialog (Ctrl+F5's, captioned Set Firmware Folder), and the registry settings the tab
// shows, each under JungleFlasher's value name.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { FirmwareFolder } from '../../src/dialogs/firmwareFolder';
import { ProjectName } from '../../src/dialogs/projectName';
import { DialogResult } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import { fwSig7485_fb } from '../../src/generated/data/form1_data';
import { Registry } from '../../src/storage/registry';
import { FakeDir } from './fakeFolder';
import { fileOf, patternKey, signatureImage } from './firmwareImages';
import { startForm, stubMessageBoxes } from './helpers';

// IndexedDB, where the browser keeps folder handles: a map here.
const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../src/storage/folders', async (original) => ({
  ...(await original<typeof import('../../src/storage/folders')>()),
  loadFolder: (key: string) => Promise.resolve(kept.get(key) ?? null),
  saveFolder: (key: string, handle: unknown) => {
    if (handle) kept.set(key, handle);
    else kept.delete(key);
    return Promise.resolve();
  },
}));

/** A folder the browser may (`granted`) or may not yet read: requestPermission is the browser asking the user. */
class PermittedDir extends FakeDir {
  granted: boolean;
  readonly asked: string[] = [];
  constructor(name: string, granted: boolean) {
    super(name);
    this.granted = granted;
  }
  queryPermission(): Promise<PermissionState> {
    return Promise.resolve(this.granted ? 'granted' : 'prompt');
  }
  requestPermission(options: { mode: string }): Promise<PermissionState> {
    this.asked.push(options.mode);
    this.granted = true;
    return Promise.resolve('granted');
  }
}

const settings = () => Registry.CurrentUser.CreateSubKey('JungleFlasher');
const LT_PLUS_47 = 'LTPlus-47-2.0.bin';
/** AutoLoadLtPlusFirmware's row for 0047 (revision checksum, stock checksum). */
const REV_47 = 0x10c5fd1;
const SUM_47 = 0x33681cb6;

/**
 * The Set Firmware Folder dialog, answered by `answer`: it sees the dialog (to pick a folder into it, or clear it)
 * and returns the button pressed. Returns what each dialog showed when it opened.
 */
function answerDialog(answer: (dialog: FirmwareFolder) => DialogResult): { caption: string; path: string }[] {
  const seen: { caption: string; path: string }[] = [];
  vi.spyOn(FirmwareFolder.prototype, 'ShowDialog').mockImplementation(function (this: FirmwareFolder) {
    seen.push({ caption: this.Text, path: this.folderPathTextBox.Text });
    return Promise.resolve(answer(this));
  });
  return seen;
}

function pick(dialog: FirmwareFolder, folder: FakeDir): DialogResult {
  dialog.selectedFolder = folder.handle;
  dialog.folderPathTextBox.Text = `${folder.name}\\`;
  return DialogResult.OK;
}

beforeEach(() => {
  kept.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
});

describe('the Options tab', () => {
  it("is mainTabControl's last tab, after the Hitachi tab, which is unchanged", () => {
    const form = new Form1();
    const tabs = [...form.mainTabControl.Controls].map((c) => c.Name);
    expect(tabs).toEqual(['Firmtools', 'DVDKey32', 'Benq', 'Hitachi', 'Options']);
    expect(form.Options.Text).toBe('  Options  ');
    expect(form.Options.Size).toEqual(form.Hitachi.Size);
    expect([...form.optionsFoldersGroupBox.Controls].map((c) => c.Name)).toContain('firmwareFolderButton');
  });

  it('shows the registry settings JungleFlasher has no control for, with their defaults', async () => {
    const { form } = await startForm('mock=hitachi');
    expect(form.writeKeyCheckBox.Checked).toBe(false);
    expect(form.noKeepDbCheckBox.Checked).toBe(false);
    expect(form.doComCheckBox.Checked).toBe(true);
    expect(form.delay79TextBox.Text).toBe('500');
    // Showing them writes nothing: Form1_Load's defaults only.
    expect(settings().GetValue('WriteKey')).toBeNull();
    expect(settings().GetValue('NoKeepDB')).toBeNull();
    expect(settings().GetValue('Delay79')).toBeNull();
    // A browser without the folder picker (happy-dom) can't pick folders: the buttons say so.
    expect(form.firmwareFolderButton.Enabled).toBe(false);
    expect(form.backupFolderButton.Enabled).toBe(false);
  });

  it('reads the values as Form1_Load does', async () => {
    const { form } = await startForm('mock=hitachi');
    settings().SetValue('WriteKey', '');
    settings().SetValue('NoKeepDB', '1');
    settings().SetValue('DoCom', '0');
    settings().SetValue('Delay79', '700');
    form.LoadOptionsTab();
    // WriteKey: any value, even an empty one.
    expect(form.writeKeyCheckBox.Checked).toBe(true);
    expect(form.noKeepDbCheckBox.Checked).toBe(true);
    expect(form.doComCheckBox.Checked).toBe(false);
    expect(form.delay79TextBox.Text).toBe('700');
    expect(settings().GetValue('WriteKey')).toBe('');
  });

  it("WriteKey shows and hides the Target menu's Write Key at once", async () => {
    const { form } = await startForm('mock=hitachi');
    expect(form.targetWriteKeyMenuItem.Visible).toBe(false);
    form.writeKeyCheckBox.Checked = true;
    expect(settings().GetValue('WriteKey')).toBe('1');
    expect(form.targetWriteKeyMenuItem.Visible).toBe(true);
    form.writeKeyCheckBox.Checked = false;
    expect(settings().GetValue('WriteKey')).toBeNull();
    expect(form.targetWriteKeyMenuItem.Visible).toBe(false);
  });

  it("NoKeepDB turns the key database off and hides the Source menu's two items, and back", async () => {
    const { form } = await startForm('mock=hitachi');
    form.noKeepDbCheckBox.Checked = true;
    expect(settings().GetValue('NoKeepDB')).toBe('1');
    expect(form.isKeyDbDisabled).toBe(true);
    expect(form.sourceUpdateKeyDbMenuItem.Visible).toBe(false);
    expect(form.sourceOpenKeyDbMenuItem.Visible).toBe(false);
    form.noKeepDbCheckBox.Checked = false;
    expect(settings().GetValue('NoKeepDB')).toBeNull();
    expect(form.isKeyDbDisabled).toBe(false);
    expect(form.sourceUpdateKeyDbMenuItem.Visible).toBe(true);
  });

  it('DoCom is written as "1" or "0" for the next startup', async () => {
    const { form } = await startForm('mock=hitachi');
    form.doComCheckBox.Checked = false;
    expect(settings().GetValue('DoCom')).toBe('0');
    form.doComCheckBox.Checked = true;
    expect(settings().GetValue('DoCom')).toBe('1');
  });

  it('Delay79 keeps a whole number of mS, and puts the kept value back for anything else', async () => {
    const { form } = await startForm('mock=hitachi');
    form.delay79TextBox.Text = ' 0750 ';
    form.delay79TextBox_Leave();
    expect(settings().GetValue('Delay79')).toBe('750');
    expect(form.delay79TextBox.Text).toBe('750');
    form.delay79TextBox.Text = '1.5s';
    form.delay79TextBox_Leave();
    expect(settings().GetValue('Delay79')).toBe('750');
    expect(form.delay79TextBox.Text).toBe('750');
  });

  it('shows the Backup Dir and the firmware folder', async () => {
    const { form } = await startForm('mock=hitachi');
    form.hasBackupFolder = true;
    form.backupFolderPath = 'Backups\\';
    form.firmwareFolder = new FakeDir('JF firmware').handle;
    form.firmwareFolderPath = 'JF firmware\\';
    form.ShowOptionsFolders();
    expect(form.backupFolderTextBox.Text).toBe('Backups\\');
    expect(form.firmwareFolderTextBox.Text).toBe('JF firmware\\');
  });
});

describe('the firmware folder at startup', () => {
  const withPicker = () => {
    (window as unknown as Record<string, unknown>).showDirectoryPicker = vi.fn();
  };

  it('is not asked for in a browser that cannot pick folders', async () => {
    const seen = answerDialog(() => DialogResult.Cancel);
    const { form } = await startForm('mock=hitachi');
    expect(seen).toEqual([]);
    expect(form.firmwareFolder).toBeNull();
  });

  it("comes first: before the adapter's box and the job name", async () => {
    withPicker();
    const order: string[] = [];
    const firmware = new PermittedDir('JF firmware', true);
    vi.spyOn(FirmwareFolder.prototype, 'ShowDialog').mockImplementation(function (this: FirmwareFolder) {
      order.push(`firmware (${vi.mocked(MessageBox.Show).mock.calls.length} boxes before)`);
      return Promise.resolve(pick(this, firmware));
    });
    vi.spyOn(ProjectName.prototype, 'ShowDialog').mockImplementation(() => {
      order.push('job name');
      return Promise.resolve(DialogResult.Cancel);
    });
    // A Backup Dir is set, so Form1_Load asks for the job name; no adapter is allowed, so it asks for one.
    const { form, shown } = await startForm('mock=hitachi&granted=0', () => {
      settings().SetValue('BackupFolder', 'Backups\\');
      kept.set('BackupFolder', new PermittedDir('Backups', true));
    });
    expect(order).toEqual(['firmware (0 boxes before)', 'job name']);
    expect(shown[0]).toContain('No X360USB PRO or Bad Ass that this page may use is connected.');
    expect(form.firmwareFolder).toBe(firmware.handle);
    // Its log line follows the session header, ahead of the adapter's.
    const log = form.logTextBox.Text;
    expect(log.indexOf("Firmware folder set as 'JF firmware\\'")).toBeGreaterThan(
      log.indexOf('Session Started'),
    );
  });

  it('is asked for when unset: the folder picked is kept, under FirmwareFolder', async () => {
    withPicker();
    const folder = new PermittedDir('JF firmware', true);
    const seen = answerDialog((dialog) => pick(dialog, folder));
    const { form } = await startForm('mock=hitachi');
    expect(seen).toEqual([{ caption: 'Set Firmware Folder', path: '' }]);
    expect(form.firmwareFolder).toBe(folder.handle);
    expect(form.firmwareFolderPath).toBe('JF firmware\\');
    expect(settings().GetValue('FirmwareFolder')).toBe('JF firmware\\');
    expect(kept.get('FirmwareFolder')).toBe(folder);
    expect(form.logTextBox.Text).toContain("Firmware folder set as 'JF firmware\\'\r\n");
    expect(form.firmwareFolderTextBox.Text).toBe('JF firmware\\');
  });

  it('is asked for again at the next startup when the dialog was cancelled', async () => {
    withPicker();
    const seen = answerDialog(() => DialogResult.Cancel);
    const { form } = await startForm('mock=hitachi');
    expect(seen).toHaveLength(1);
    expect(form.firmwareFolder).toBeNull();
    expect(settings().GetValue('FirmwareFolder')).toBeNull();
  });

  it('is not asked for when the kept folder can be read', async () => {
    withPicker();
    const folder = new PermittedDir('JF firmware', true);
    const seen = answerDialog(() => DialogResult.Cancel);
    // startForm clears localStorage, so the value is set as Form1_Load starts (before CheckFirmwareFolder).
    const { form } = await startForm('mock=hitachi', () => {
      settings().SetValue('FirmwareFolder', 'JF firmware\\');
      kept.set('FirmwareFolder', folder);
    });
    expect(seen).toEqual([]);
    expect(form.firmwareFolder).toBe(folder.handle);
    expect(form.firmwareFolderPath).toBe('JF firmware\\');
  });

  it("after a restart the browser asks for the kept folder again: the dialog's OK click lets it", async () => {
    withPicker();
    const folder = new PermittedDir('JF firmware', false);
    const seen = answerDialog(() => DialogResult.OK);
    const { form } = await startForm('mock=hitachi', () => {
      settings().SetValue('FirmwareFolder', 'JF firmware\\');
      kept.set('FirmwareFolder', folder);
    });
    expect(seen).toEqual([{ caption: 'Set Firmware Folder', path: 'JF firmware\\' }]);
    expect(folder.asked).toEqual(['read']);
    expect(form.firmwareFolder).toBe(folder.handle);
  });

  it("the Options tab's button changes it, and a cleared box clears it", async () => {
    const { form } = await startForm('mock=hitachi');
    const first = new PermittedDir('first', true);
    let seen = answerDialog((dialog) => pick(dialog, first));
    await form.firmwareFolderButton_Click();
    expect(form.firmwareFolder).toBe(first.handle);
    expect(seen).toEqual([{ caption: 'Set Firmware Folder', path: '' }]);
    vi.restoreAllMocks();
    stubMessageBoxes();
    seen = answerDialog((dialog) => {
      dialog.folderPathTextBox.Text = '';
      dialog.selectedFolder = null;
      return DialogResult.OK;
    });
    await form.firmwareFolderButton_Click();
    expect(seen).toEqual([{ caption: 'Set Firmware Folder', path: 'first\\' }]);
    expect(form.firmwareFolder).toBeNull();
    expect(settings().GetValue('FirmwareFolder')).toBeNull();
    expect(kept.has('FirmwareFolder')).toBe(false);
    expect(form.logTextBox.Text).toContain('Firmware folder cleared.\r\n');
    expect(form.firmwareFolderTextBox.Text).toBe('');
  });
});

describe('where the auto-loads look', () => {
  /** A form whose working folder is a job folder with no firmware folder of its own (the user's case). */
  function jobForm(): Form1 {
    const form = new Form1();
    const job = new FakeDir('Job');
    form.workingFolder = job.handle;
    form.workingFolderPath = 'D:\\Backups\\Job';
    form.hasBackupFolder = true;
    vi.spyOn(form, 'LoadFirmwareFile').mockResolvedValue(1);
    return form;
  }

  it('GetFirmwareFolder: the firmware folder, else the working folder\'s "firmware", else nothing', async () => {
    const form = jobForm();
    expect(await form.GetFirmwareFolder()).toEqual({ folder: null, path: 'D:\\Backups\\Job\\firmware\\' });
    const inJob = new FakeDir('Job');
    const sub = inJob.addDir('firmware');
    form.workingFolder = inJob.handle;
    expect(await form.GetFirmwareFolder()).toEqual({ folder: sub, path: 'D:\\Backups\\Job\\firmware\\' });
    const firmware = new FakeDir('JF firmware');
    form.firmwareFolder = firmware.handle;
    form.firmwareFolderPath = 'JF firmware\\';
    expect(await form.GetFirmwareFolder()).toEqual({ folder: firmware, path: 'JF firmware\\' });
    form.firmwareFolder = null;
    form.workingFolder = null;
    expect(await form.GetFirmwareFolder()).toEqual({ folder: null, path: 'firmware\\' });
  });

  it("Flash LT-Plus's auto-load reads the firmware folder, whatever job is open", async () => {
    const form = jobForm();
    const firmware = new FakeDir('JF firmware');
    form.firmwareFolder = firmware.handle;
    form.firmwareFolderPath = 'JF firmware\\';
    let boxes = stubMessageBoxes();
    expect(await form.AutoLoadLtPlusFirmware(REV_47, SUM_47)).toBe(1);
    expect(boxes).toEqual([
      { text: `Can't open file JF firmware\\${LT_PLUS_47}`, caption: 'Auto-Load LT-Plus' },
    ]);
    // The file is there (a synthetic one, so its MD5 is refused: the box says it was read from that folder).
    firmware.addFile(LT_PLUS_47, new Uint8Array(0x40000).fill(7));
    vi.restoreAllMocks();
    boxes = stubMessageBoxes();
    expect(await form.AutoLoadLtPlusFirmware(REV_47, SUM_47)).toBe(1);
    expect(boxes).toEqual([{ text: 'LT-Plus file failed MD5 hash check!', caption: 'Flash LT-Plus' }]);
  });

  it("Restore Firmware's auto-load reads it too", async () => {
    const form = jobForm();
    form.firmwareFolder = new FakeDir('JF firmware').handle;
    form.firmwareFolderPath = 'JF firmware\\';
    const boxes = stubMessageBoxes();
    expect(await form.AutoLoadStockFirmware(REV_47)).toBe(1);
    expect(boxes).toEqual([
      { text: "Can't open file JF firmware\\orig47.bin", caption: 'Auto-Load Stock f/w' },
    ]);
  });

  it('the Lite-On LT-Plus auto-load (a Source loaded) reads it too', async () => {
    const form = new Form1();
    form.workingFolder = new FakeDir('Job').handle;
    form.workingFolderPath = 'D:\\Backups\\Job';
    form.hasBackupFolder = true;
    form.firmwareFolder = new FakeDir('JF firmware').handle;
    form.firmwareFolderPath = 'JF firmware\\';
    const boxes = stubMessageBoxes(() => DialogResult.Yes);
    await form.LoadFirmwareFile(
      fileOf(signatureImage({ signature: fwSig7485_fb, key: patternKey(0xa0) }), 'Orig.bin'),
      0,
    );
    expect(boxes).toEqual([
      { text: "Can't open file JF firmware\\LTPlus-748v1.1.bin", caption: 'Auto-Load iXtreme' },
    ]);
  });
});
