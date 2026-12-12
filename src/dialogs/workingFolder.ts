// Set Working Folder (WorkingFolder.h): Ctrl+F5's dialog for the folder job folders go in.

import { FormOf } from '../forms/build';
import { ToolTip } from '../forms/components';
import { Keys } from '../forms/core';
import { WorkingFolder as design } from '../generated/ui';
import { pickFolder } from '../storage/folders';

export class WorkingFolder extends FormOf(design) {
  /** The folder picked, or the one shown when the dialog opened: the browser's handle for the path. */
  selectedFolder: FileSystemDirectoryHandle | null = null;

  constructor() {
    super();
    // A browser can't open a folder from a typed path: the folder comes from the "..." button. Clearing
    // the box still removes the working folder, as in the original.
    this.folderPathTextBox.ReadOnly = true;
    this.folderPathTextBox.BackColor = '#ffffff';
    new ToolTip().SetToolTip(this.folderPathTextBox, 'Pick the folder with the ... button.');
    this.folderPathTextBox.KeyDown.add((_s, e) => {
      if (e.KeyCode === Keys.Delete || e.KeyCode === Keys.Back) {
        this.folderPathTextBox.Text = '';
        this.selectedFolder = null;
      }
    });
  }

  // browseFolderButton_Click
  async browseFolderButton_Click(): Promise<void> {
    // FolderBrowserDialog; the path is the folder's name (a browser doesn't give the full path).
    const folder = await pickFolder(this.selectedFolder);
    if (folder) {
      this.selectedFolder = folder;
      this.folderPathTextBox.Text = `${folder.name}\\`;
    }
  }

  // WorkingFolder_Load
  WorkingFolder_Load(): void {}
}
