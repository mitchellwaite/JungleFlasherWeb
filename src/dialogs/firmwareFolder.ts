// Set Firmware Folder: not in the original (docs/PLAN.md, decision 10). The Ctrl+F5 dialog (WorkingFolder.h) with its
// own caption, for the folder the auto-loads read JungleFlasher's firmware images from: the `firmware` folder next to
// JungleFlasher.exe, which a page doesn't have. The folder is only read, so its picker asks for read access.

import { ToolTip } from '../forms/components';
import { pickFolder } from '../storage/folders';
import { WorkingFolder } from './workingFolder';

export class FirmwareFolder extends WorkingFolder {
  constructor() {
    super();
    this.Text = 'Set Firmware Folder';
    new ToolTip().SetToolTip(
      this.folderPathTextBox,
      "The folder with JungleFlasher's firmware files (LTPlus-*.bin, orig*.bin): pick it with the ... button.",
    );
  }

  // browseFolderButton_Click, as WorkingFolder's
  override async browseFolderButton_Click(): Promise<void> {
    const folder = await pickFolder(this.selectedFolder, { id: 'jf-firmware-folder', mode: 'read' });
    if (folder) {
      this.selectedFolder = folder;
      this.folderPathTextBox.Text = `${folder.name}\\`;
    }
  }
}
