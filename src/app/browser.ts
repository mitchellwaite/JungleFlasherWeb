// The browser APIs the app needs, checked at startup (docs/PLAN.md, decision 6 and the stack).

import { MessageBoxButtons, MessageBoxIcon } from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { usbBackend } from '../usb/device';

/** What this browser lacks, in words for the user. */
export function missingApis(): string[] {
  const missing: string[] = [];
  if (usbBackend() === null) missing.push('WebUSB, to reach the X360USB PRO');
  if (!('showDirectoryPicker' in window)) missing.push('the File System Access API, for the working folder');
  if (typeof indexedDB === 'undefined') missing.push('IndexedDB, for the key database');
  return missing;
}

/** Says what is missing, if anything, as a message box over the main window. */
export async function reportMissingApis(): Promise<void> {
  const missing = missingApis();
  if (!missing.length) return;
  await MessageBox.Show(
    `This browser doesn't have:\r\n\r\n${missing.map((m) => `  ${m}`).join('\r\n')}\r\n\r\nUse a recent Chrome or Edge on a computer.`,
    'JungleFlasherWeb',
    MessageBoxButtons.OK,
    MessageBoxIcon.Exclamation,
  );
}
