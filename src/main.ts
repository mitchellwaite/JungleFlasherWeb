import './forms/theme.css';
import { reportMissingApis } from './app/browser';
import { Form1 } from './app/index';
import { APP_NAME, APP_TITLE } from './app/title';
import {
  CancelEventArgs,
  EventArgs,
  MessageBoxButtons,
  MessageBoxIcon,
  reportError,
  setErrorReporter,
} from './forms/core';
import { blockStrayDrops, type Form } from './forms/form';
import { MessageBox } from './forms/messagebox';
import { Common_Barcode } from './dialogs/commonBarcode';
import { DataBaseView } from './dialogs/dataBaseView';
import { DumpFile } from './dialogs/dumpFile';
import { FixSerial } from './dialogs/fixSerial';
import { FreeKey } from './dialogs/freeKey';
import { Job_history } from './dialogs/jobHistory';
import { KeyCR } from './dialogs/keyCr';
import { ProjectName } from './dialogs/projectName';
import { WorkingFolder } from './dialogs/workingFolder';
import { startShell, type ShellItem } from './shell';
import { NOTEPAD_ICON, TEXT_DOCUMENT_ICON, WEB_LINK_ICON, WINDOW_ICON } from './shell/icons';
import { openNotepad } from './shell/notepad';
import { initKeyDb } from './storage/keydb';
import { setUsbBackend } from './usb/device';

/** `?dialog=FreeKey` opens a dialog over the main window once it is up: for checking the forms' looks. */
const DIALOGS: Record<string, () => Form> = {
  Common_Barcode: () => new Common_Barcode(),
  DataBaseView: () => new DataBaseView(),
  DumpFile: () => new DumpFile(),
  FixSerial: () => new FixSerial(),
  FreeKey: () => new FreeKey(),
  Job_history: () => new Job_history(),
  KeyCR: () => new KeyCR(),
  ProjectName: () => new ProjectName(),
  WorkingFolder: () => new WorkingFolder(),
};

// An exception that escapes a handler: shown, as WinForms' unhandled-exception dialog showed it.
setErrorReporter((error) => {
  console.error(error);
  const message = error instanceof Error ? error.message : String(error);
  void MessageBox.Show(message, APP_TITLE, MessageBoxButtons.OK, MessageBoxIcon.Hand);
});

// `?mock=liteon-phat` (or another profile: usb/sim) replaces WebUSB with a simulated adapter and drive, for
// trying the app without hardware; `window.jfSim` holds it for the console.
const params = new URLSearchParams(location.search);
if (params.has('mock')) {
  try {
    const { createMockBackend } = await import('./usb/sim');
    const mock = createMockBackend(params);
    setUsbBackend(mock.backend);
    (window as unknown as { jfSim?: unknown }).jfSim = mock;
  } catch (error) {
    reportError(error);
  }
}

// The key database (HKCU\JF_KeyDB) is loaded from IndexedDB into memory before anything reads it.
await initKeyDb();

const form = new Form1();
form.Text = APP_TITLE;
document.title = APP_TITLE;
if (form.Icon) {
  const favicon = document.createElement('link');
  favicon.rel = 'icon';
  favicon.href = form.Icon;
  document.head.append(favicon);
}
blockStrayDrops();

// The desktop (shell/, docs/PLAN.md decision 12): JungleFlasher's window and Notepad's on it, its icons, the taskbar
// and the Start menu. JungleFlasher can't be closed and started again (it closes with the page), so its icon and
// Start menu line bring its window up. The key database stays in JungleFlasher's window, with nothing for it on the
// desktop or in the Start menu (the user, 2026-12-16).
const jungleFlasher: ShellItem = {
  name: APP_NAME,
  icon: form.Icon ?? WINDOW_ICON,
  open: () => form.Activate(),
};
const notepad: ShellItem = { name: 'Notepad', icon: NOTEPAD_ICON, open: () => void openNotepad() };
const sessionLog: ShellItem = {
  name: 'Session Log',
  icon: TEXT_DOCUMENT_ICON,
  open: () => form.logTextBox_DoubleClick(),
};
// The page the original's three wiki links open (unlock79CdLinkLabel_LinkClicked and the others).
const flashingGuide: ShellItem = {
  name: 'Drive Flashing Guide',
  icon: WEB_LINK_ICON,
  open: () => void window.open('https://consolemods.org/wiki/Xbox_360:Drive_Flashing', '_blank', 'noopener'),
};
startShell(
  {
    user: { name: APP_NAME, picture: form.Icon },
    programs: [jungleFlasher, notepad],
    places: [sessionLog, 'separator', flashingGuide],
    desktop: [jungleFlasher, notepad, flashingGuide],
  },
  reportError,
);

// Closing the page is closing the window: Form1_Closing, then Form1_Closed.
window.addEventListener('pagehide', () => {
  form.Closing.invoke(form, new CancelEventArgs());
  form.Closed.invoke(form, EventArgs.Empty);
});

// npm run dev: the page doesn't reload itself when the code changes; a reload button shows (dev/reload.ts).
if (import.meta.hot) {
  const { watchForNewCode } = await import('./dev/reload');
  watchForNewCode(form, import.meta.hot);
}

await form.showMain();
const dialog = params.get('dialog');
if (dialog && DIALOGS[dialog]) await DIALOGS[dialog]().ShowDialog(form);
await reportMissingApis();
