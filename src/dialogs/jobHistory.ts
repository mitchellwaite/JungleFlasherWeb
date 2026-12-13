// Job History (Job_history.h): the dates a key database record was created, updated and used by a job, from the
// registry's JF_KeyDB\<KeyNumber>.

import { FormOf } from '../forms/build';
import { Job_history as design } from '../generated/ui';
import { Registry } from '../storage/registry';

export class Job_history extends FormOf(design) {
  /** The key database record whose jobs are listed (the original's public KeyNumber). */
  KeyNumber = 0;

  // Job_history_Load
  Job_history_Load(): void {
    let i = 1;
    const record = String(this.KeyNumber);
    const key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\' + record);
    const created = key.GetValue('Created');
    if (created !== null) this.historyListBox.Items.Add('Created' + '\t\t' + created);
    for (;;) {
      const date = key.GetValue('Date' + String(i));
      if (date === null) break;
      this.historyListBox.Items.Add(String(i) + '\t\t' + date);
      i++;
    }
    const lastDate = key.GetValue('Date' + String(i - 1)) ?? '';
    const updated = key.GetValue('Updated') ?? 'x';
    // The original removes item i - 1, which is the last date only when "Created" is listed above it: kept (without
    // it, it is the wrong item, or none, which throws).
    if (lastDate === updated) this.historyListBox.Items.RemoveAt(i - 1);
    const lastUpdate = key.GetValue('Updated');
    if (lastUpdate !== null) this.historyListBox.Items.Add('Last Update' + '\t' + lastUpdate);
  }
}
