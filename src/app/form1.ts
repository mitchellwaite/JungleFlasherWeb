// Form1, JungleFlasher's main window. Its components come from the generated design (a field per
// control, named as in the decompilation's Form1.h); its methods are ported from Form1.h and keep their
// names. Phase 1 has what needs no drive: the settings, the log, the working folder and job, the
// views and shortcuts, opening files. Later phases add the rest, by tab.

import { FormOf } from '../forms/build';
import type { Control } from '../forms/control';
import {
  CheckState,
  Cursors,
  DataFormats,
  DialogResult,
  DragDropEffects,
  type DragEventArgs,
  type KeyEventArgs,
  Keys,
  MessageBoxButtons,
  MessageBoxIcon,
  reportError,
} from '../forms/core';
import { watchKeyboard } from '../forms/keyboard';
import { MessageBox } from '../forms/messagebox';
import { ProjectName } from '../dialogs/projectName';
import { WorkingFolder } from '../dialogs/workingFolder';
import { Form1 as generatedDesign } from '../generated/ui';
import {
  canWrite,
  createFolder,
  folderExists,
  loadFolder,
  saveFolder,
  SessionLogFile,
} from '../storage/folders';
import { memcmp } from '../firmware/mem';
import { FirmwareSlot } from '../firmware/slot';
import { Registry } from '../storage/registry';
import { sleep } from '../time';
import { convertToInt } from './convert';
import { usbState } from '../ata/ata';
import { usbBackend, type UsbDeviceLike } from '../usb/device';
import type { Pl2303 } from '../usb/pl2303';
import { openFileDialog } from './files';
import { openNotepad } from '../shell/notepad';
import { AtaChannelInfo, CommPortInfo, isKitDevice } from './structs';
import { withOptionsTab } from './optionsTab';
import { APP_TITLE } from './title';

/** asctime(localtime(now)) as the C runtime writes it, without its "\n": "Sat Dec 12 09:05:03 2026". */
export function asctime(date: Date): string {
  const day = date.toLocaleString('en-US', { weekday: 'short' });
  const month = date.toLocaleString('en-US', { month: 'short' });
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${day} ${month} ${String(date.getDate()).padStart(2, ' ')} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())} ${date.getFullYear()}`;
}

/** The log's session header (Form1_Load and Ctrl+F7). The program's own name and version is this one's. */
export function sessionHeader(now: Date): string {
  return `${'~'.repeat(93)}\r\n${APP_TITLE}\r\nSession Started ${asctime(now)}\r\n\r\n`;
}

/** Form1_KeyDown's `blank`: Ctrl+Shift+F10 repairs a Samsung Source whose key is all zero. */
const ZERO_KEY = new Uint8Array(16);

/** Form1's design: the generated one, with the Options tab (decision 10) added. */
const design = withOptionsTab(generatedDesign);

export class Form1 extends FormOf(design) {
  // Form1.h's fields (the ones phase 1 uses).
  isFormReady = false;
  savedComPortIndex = '-1';
  usbOnlySetting = '0';
  backupFolderPath = '';
  hasBackupFolder = false;
  workingFolderPath = '';
  currentJobName = '';
  hitachiOperation = 0;
  hitachiOperationText = '';
  hitachiRevision = 0;
  hitachiRevisionText = '';
  hitachiTransferMethod = 0;
  hitachiTransferMethodText = '';
  /** 0 WinAPI, 1 Port I/O (ReadHitachiOptions); the web version has only Port I/O (decision 5). */
  hitachiAccessMethod = 1;
  hitachiAccessMethodText = '';
  isHackerMode = false;
  isKeyDbDisabled = false;
  // The X360USB PRO and Bad Ass (Form1.h).
  isUsbProAttached = false;
  wasUsbProAttached = false;
  isUsbBadAssAttached = false;
  wasUsbBadAssAttached = false;
  isUsbProReleased = false;
  usbProVersion = '';
  usbBadAssVersion = '';
  selectedIoPortIndex = 0;
  /** The I/O ports the three combo boxes list (AtaChannelInfo channelList[32]). */
  channelList: AtaChannelInfo[] = Array.from({ length: 32 }, () => new AtaChannelInfo());
  // The kits (Form1.h; kits.ts): the CK3i, and the CK3 Pro ("CK3-CP").
  /** devinst.cpp's usbDeviceList[20]: the kits found, as comPortComboBox lists them. */
  usbDeviceList: CommPortInfo[] = Array.from({ length: 20 }, () => new CommPortInfo());
  /** The CK3i's open PL2303 (OpenCk3iPort .. CloseCk3iPort); null for the original's 0. */
  ck3iPortHandle: Pl2303 | null = null;
  /** Not in the original: OpenCk3iPort failed, so ck3iPortHandle is the original's INVALID_HANDLE_VALUE. */
  ck3iPortInvalid = false;
  /** The CK3 Pro's LCD controller, open from ConnectCk3cp to DisconnectCk3cp. */
  ck3cpPortHandle: Pl2303 | null = null;
  ck3cpFound = 0;
  ck3cpPortName = '';
  ck3cpLine1 = '';
  ck3cpLine2 = '';
  ck3cpShownLine1 = '';
  ck3cpShownLine2 = '';
  ck3cpMenuLevel = 0;
  ck3cpMenuIndex = 0;
  ck3cpSubMenuIndex = 0;
  ck3cpContrast = '';
  ck3cpBacklight = '';
  ck3cpDisplayThreadRunning = 0;
  ck3cpButtonThreadRunning = 0;
  /** Not in the original (its two threads): the loops' tasks, and the flag that ends them. */
  ck3cpButtonTask: Promise<void> | null = null;
  ck3cpDisplayTask: Promise<void> | null = null;
  ck3cpStopLoops = false;
  /** Not in the original: the one reader of the CK3 Pro's bulk IN at a time (the button loop, or a reply awaited). */
  ck3cpReadChain: Promise<void> = Promise.resolve();
  // What the key database says of the drive (phase 8).
  keyDbKeyText = '';
  keyDbRecordIndex = '';
  keyDbLastFile = '';
  keyDbWorkingDir = '';
  // The firmware slots (structs.h; AllocateSlotBuffers): 0 = Source, 1 = Target (what is written), 2 = what
  // is read from the drive. Two arrays, as in the original: slotPointers[i] holds a slot's information,
  // slotData[i].image its image (the original also reads slotData[3].image).
  slotPointers: FirmwareSlot[] = Array.from({ length: 4 }, () => new FirmwareSlot());
  slotData: FirmwareSlot[] = Array.from({ length: 4 }, () => new FirmwareSlot());
  /** The Target was spoofed from the Source (SpoofTargetFromSource); WriteFlashByStatus asks otherwise. */
  isTargetSpoofed = false;
  /** The Target is an 0800 image (ReportGenuineFirmware), which needs no spoof. */
  is0800FirmwareLoaded = false;

  /** The folders behind backupFolderPath and workingFolderPath (the current directory). */
  backupFolder: FileSystemDirectoryHandle | null = null;
  workingFolder: FileSystemDirectoryHandle | null = null;
  /**
   * Not in the original (decision 10): the folder the auto-loads read firmware images from, in place of the
   * `firmware` folder next to JungleFlasher.exe, and its path as shown (`<name>\`). Null: the working folder's.
   */
  firmwareFolder: FileSystemDirectoryHandle | null = null;
  firmwareFolderPath = '';
  /** jf.log in the working folder, written as the session goes (storage/folders.ts). */
  readonly sessionLog = new SessionLogFile();

  constructor() {
    super();
    // Form1(void)
    this.Cursor = Cursors.AppStarting;
    // Not in the original: GetAsyncKeyState (Escape, Control) answers from the key events the page sees.
    if (typeof window !== 'undefined') watchKeyboard(window);
    this.logTextBox.TextChanged.add(() => this.sessionLog.changed(this.logTextBox.Text));
    this.sessionLog.onError = () => {
      void MessageBox.Show(`${this.workingFolderPath}\\jf.log`, "Can't open log file", MessageBoxButtons.OK);
    };
    // Not in the original: WebUSB offers an adapter only after the user has picked it in the browser's
    // chooser, which needs a click. The four X360USB pictures are that click (with a hand cursor; their tooltips
    // stay the original's, none: the user's decision, 2026-12-14).
    for (const picture of [
      this.keyX360UsbMissingPictureBox,
      this.keyX360UsbFoundPictureBox,
      this.mtkX360UsbMissingPictureBox,
      this.mtkX360UsbFoundPictureBox,
    ]) {
      picture.Cursor = Cursors.Hand;
      picture.Click.add(() => {
        void this.chooseX360UsbDevice();
      });
    }
    // Not in the original: likewise a kit is offered only once picked in the browser's list. While
    // comPortComboBox lists none, a click on it opens that list (kits.ts).
    this.comPortComboBox.Click.add(() => {
      void this.comPortComboBox_Click();
    });
  }

  #operations: Promise<void> = Promise.resolve();
  #operationsPending = 0;

  /**
   * Not in the original: drive operations run one after another, as the desktop's blocking UI thread ran
   * them. An error goes to reportError, the wait cursor goes, and the chain goes on. Don't await it from inside
   * an operation.
   */
  runOperation(fn: () => Promise<unknown>): Promise<void> {
    this.#operationsPending++;
    const run = this.#operations.then(async () => {
      try {
        await fn();
      } catch (error) {
        this.Cursor = Cursors.Arrow;
        reportError(error);
      } finally {
        this.#operationsPending--;
      }
    });
    this.#operations = run;
    return run;
  }

  /** Whether an operation (runOperation) is running or waiting to: the reload button waits for none (dev/reload.ts). */
  get operationRunning(): boolean {
    return this.#operationsPending > 0;
  }

  // AllocateSlotBuffers
  AllocateSlotBuffers(): void {
    // The original mallocs each record and image and says so in a box if malloc fails, which can't happen
    // here: the records are cleared and each slot gets a new 256 KB image (the original frees the old one).
    for (let i = 0; i < 4; i++) {
      this.slotPointers[i]?.clear();
      const data = this.slotData[i];
      if (data) data.image = new Uint8Array(0x40000);
    }
  }

  // -------------------------------------------------------------------------------------------------
  // Startup and settings

  // Form1_Load
  async Form1_Load(): Promise<void> {
    this.Cursor = Cursors.AppStarting;
    this.isFormReady = false;
    let doCom: string;
    let doIO: string;
    let ioPort: string;
    let doDevID: string;
    // Dropped: FindWindow for the message boxes' CBT hook (MessageBox centres itself), and the window's
    // place from Left and Top (the page places it: docs/PLAN.md, decision 8).
    const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    let advView: string;
    let scsiPorts: string;
    let viaPortsOnly: string;
    let onlyDummy: string;
    let xswitch: string;
    let hitRev: string;
    let permPortIO: string | null = null;
    let hackerMode: string | null = null;
    let noKeepDB: string | null = null;
    let hitTran: string;
    let delay32: string | null = null;

    if (key.GetValue('IOPort') !== null) ioPort = key.GetValue('IOPort') ?? '';
    else {
      ioPort = '0';
      key.SetValue('IOPort', '0');
    }
    if (key.GetValue('COMPort') !== null) this.savedComPortIndex = key.GetValue('COMPort') ?? '';
    else {
      this.savedComPortIndex = '-1';
      key.SetValue('COMPort', '-1');
    }
    advView = key.GetValue('AdvView') ?? '';
    if (key.GetValue('AdvView') === null) {
      advView = '0';
      key.SetValue('AdvView', '0');
    }
    scsiPorts = key.GetValue('ScsiPorts') ?? '';
    if (key.GetValue('ScsiPorts') === null) {
      scsiPorts = '0';
      key.SetValue('ScsiPorts', '0');
    }
    viaPortsOnly = key.GetValue('ViaPortsOnly') ?? '';
    if (key.GetValue('ViaPortsOnly') === null) {
      viaPortsOnly = '1';
      key.SetValue('ViaPortsOnly', '0');
    }
    onlyDummy = key.GetValue('OnlyDummy') ?? '';
    if (key.GetValue('OnlyDummy') === null) {
      onlyDummy = '0';
      key.SetValue('OnlyDummy', '0');
    }
    xswitch = key.GetValue('Xswitch') ?? '';
    if (key.GetValue('Xswitch') === null) {
      xswitch = '0';
      key.SetValue('Xswitch', '0');
    }
    hitRev = key.GetValue('HitRev') ?? '';
    if (key.GetValue('HitRev') === null) {
      hitRev = '47';
      key.SetValue('HitRev', '47');
    }
    // HitAPi is read below as "0": there is no WinAPI mode.
    if (key.GetValue('HitAPi') === null) key.SetValue('HitAPi', '1');
    if (key.GetValue('PermPortIO') !== null) permPortIO = key.GetValue('PermPortIO');
    if (key.GetValue('HackerMode') !== null) hackerMode = key.GetValue('HackerMode');
    if (key.GetValue('NoKeepDB') !== null) noKeepDB = key.GetValue('NoKeepDB');
    hitTran = key.GetValue('HitTran') ?? '';
    if (key.GetValue('HitTran') === null) {
      hitTran = '1';
      key.SetValue('HitTran', '1');
    }
    if (key.GetValue('BackupFolder') !== null) {
      this.backupFolderPath = key.GetValue('BackupFolder') ?? '';
      this.hasBackupFolder = true;
    } else this.hasBackupFolder = false;
    doCom = key.GetValue('DoCom') ?? '';
    if (key.GetValue('DoCom') === null) {
      doCom = '1';
      key.SetValue('DoCom', '1');
    }
    doIO = key.GetValue('DoIO') ?? '';
    if (key.GetValue('DoIO') === null) {
      doIO = '1';
      key.SetValue('DoIO', '1');
    }
    // DoDrives (ListCdDvdDrives): a browser has no drive letters (decision 5).
    if (key.GetValue('DoDrives') === null) key.SetValue('DoDrives', '1');
    doDevID = key.GetValue('DoDevID') ?? '';
    if (key.GetValue('DoDevID') === null) {
      doDevID = '0';
      key.SetValue('DoDevID', '0');
    }
    if (key.GetValue('DoUSBOnly') !== null) this.usbOnlySetting = key.GetValue('DoUSBOnly') ?? '';
    else {
      this.usbOnlySetting = '0';
      key.SetValue('DoUSBOnly', '0');
    }
    if (key.GetValue('Delay32') !== null) delay32 = key.GetValue('Delay32');
    // NetBook is read and never used.
    if (key.GetValue('WriteKey') !== null) this.targetWriteKeyMenuItem.Visible = true;
    key.Close();

    // The web version reaches drives only through the X360USB PRO, with Port I/O (decision 5).
    this.usbOnlySetting = '1';
    const hitAPi: string = '0';

    // The folder behind BackupFolder: a browser keeps a handle, not a path.
    if (this.hasBackupFolder) {
      this.backupFolder = await loadFolder('BackupFolder');
      if (!this.backupFolder) this.hasBackupFolder = false;
    }

    // Dropped: the screen size and the window's position (decision 8).
    if (advView === '1') this.advancedViewCheckBox.CheckState = CheckState.Checked;
    else this.advancedViewCheckBox.CheckState = CheckState.Unchecked;
    if (scsiPorts === '1') {
      this.keyNonIdePortsCheckBox.CheckState = CheckState.Checked;
      this.mtkNonIdePortsCheckBox.CheckState = CheckState.Checked;
    } else {
      this.keyNonIdePortsCheckBox.CheckState = CheckState.Unchecked;
      this.mtkNonIdePortsCheckBox.CheckState = CheckState.Unchecked;
    }
    if (viaPortsOnly === '0') {
      this.keyViaPortsOnlyCheckBox.CheckState = CheckState.Unchecked;
      this.mtkViaPortsOnlyCheckBox.CheckState = CheckState.Unchecked;
      this.keyNonIdePortsCheckBox.Enabled = true;
      this.mtkNonIdePortsCheckBox.Enabled = true;
      this.usePortIoRadioButton.Enabled = false;
      this.useWinApiRadioButton.Checked = true;
    } else {
      this.keyViaPortsOnlyCheckBox.CheckState = CheckState.Checked;
      this.mtkViaPortsOnlyCheckBox.CheckState = CheckState.Checked;
      this.keyNonIdePortsCheckBox.Enabled = false;
      this.mtkNonIdePortsCheckBox.Enabled = false;
      this.usePortIoRadioButton.Enabled = true;
    }
    if (onlyDummy === '0') this.dummyBinOnlyCheckBox.CheckState = CheckState.Unchecked;
    else this.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    if (xswitch === '0') this.kitFunctionsCheckBox.CheckState = CheckState.Unchecked;
    else this.kitFunctionsCheckBox.CheckState = CheckState.Checked;
    if (doDevID === '1') this.doDeviceIdCheckBox.CheckState = CheckState.Checked;
    else this.doDeviceIdCheckBox.CheckState = CheckState.Unchecked;
    if (this.usbOnlySetting === '1') {
      this.keyUsbOnlyCheckBox.CheckState = CheckState.Checked;
      this.mtkUsbOnlyCheckBox.CheckState = CheckState.Checked;
      this.keyNonIdePortsCheckBox.Enabled = false;
      this.mtkNonIdePortsCheckBox.Enabled = false;
      this.keyViaPortsOnlyCheckBox.Enabled = false;
      this.mtkViaPortsOnlyCheckBox.Enabled = false;
      this.usePortIoRadioButton.Enabled = true;
      this.useWinApiRadioButton.Checked = true;
    } else {
      this.keyUsbOnlyCheckBox.CheckState = CheckState.Unchecked;
      this.mtkUsbOnlyCheckBox.CheckState = CheckState.Unchecked;
      this.keyNonIdePortsCheckBox.Enabled = true;
      this.mtkNonIdePortsCheckBox.Enabled = true;
      this.keyViaPortsOnlyCheckBox.Enabled = true;
      this.mtkViaPortsOnlyCheckBox.Enabled = true;
      this.usePortIoRadioButton.Enabled = false;
      this.useWinApiRadioButton.Checked = true;
    }
    this.hitachiOperation = 0;
    this.hitachiOperationText = 'Dump';
    this.dumpDriveRadioButton.Checked = true;
    if (hitRev === '32') {
      this.hitachiRev32RadioButton.Checked = true;
      this.hitachiRevision = 32;
      this.hitachiRevisionText = '0032/0040';
    } else if (hitRev === '36') {
      this.hitachiRev36RadioButton.Checked = true;
      this.hitachiRevision = 36;
      this.hitachiRevisionText = '0036';
    } else if (hitRev === '47') {
      this.hitachiRev47RadioButton.Checked = true;
      this.hitachiRevision = 47;
      this.hitachiRevisionText = '0046/0047';
    } else if (hitRev === '59') {
      this.hitachiRev59RadioButton.Checked = true;
      this.hitachiRevision = 59;
      this.hitachiRevisionText = '0058/0059';
    } else if (hitRev === '79') {
      this.hitachiRev79RadioButton.Checked = true;
      this.hitachiRevision = 79;
      this.hitachiRevisionText = '0078/0079';
    }
    if (hitAPi === '1') this.useWinApiRadioButton.Checked = true;
    else this.usePortIoRadioButton.Checked = true;
    if (hitTran === '0') {
      this.classicTransferRadioButton.Checked = true;
      this.hitachiTransferMethod = 0;
      this.hitachiTransferMethodText = 'Classic Ram Peek';
    } else if (hitTran === '1') {
      this.ramUploadTransferRadioButton.Checked = true;
      this.hitachiTransferMethod = 1;
      this.hitachiTransferMethodText = 'Ram Upload';
    } else if (hitTran === '2') {
      this.modeSelectTransferRadioButton.Checked = true;
      this.hitachiTransferMethod = 2;
      this.hitachiTransferMethodText = 'Mode Select';
    } else if (hitTran === '3') {
      this.ramPokeTransferRadioButton.Checked = true;
      this.hitachiTransferMethod = 3;
      this.hitachiTransferMethodText = 'Ram Poke';
    }
    this.UpdateTransferMethodOptions();
    this.logTextBox.AppendText(sessionHeader(new Date()));
    // Not in the original (decision 10): the firmware folder, asked for when it isn't set, before anything else
    // (the adapter's box, the job name).
    await this.CheckFirmwareFolder();
    // Dropped: "This is a 32 bit process running on ..." (a browser doesn't say), the port I/O driver
    // (InstallPortioDriver), and the PCI scan behind the I/O port list.
    // Not in the original: its WndProc heard WM_DEVICECHANGE; here the backend's events say an allowed
    // adapter was attached or detached. They run as operations, after whatever is running.
    const usb = usbBackend();
    usb?.addEventListener('connect', () => void this.runOperation(() => this.WndProc()));
    usb?.addEventListener('disconnect', () => void this.runOperation(() => this.WndProc()));
    // Not in the original (it never calls RescanComPortsSilently): a kit attached or detached rescans the list.
    const kitChanged = (device: UsbDeviceLike): void => {
      if (isKitDevice(device)) void this.runOperation(() => this.RescanComPortsSilently());
    };
    usb?.addEventListener('connect', kitChanged);
    usb?.addEventListener('disconnect', kitChanged);
    await this.runOperation(async () => {
      // Not in the original: the browser's list of USB devices, when no adapter the page may use is attached.
      await this.askForX360UsbDevice();
      if ((await this.DetectX360UsbPro()) === 1) {
        this.logTextBox.AppendText('X360USB PRO detected, ');
        usbState.altProduct = 0;
        await this.OpenX360UsbPro();
        await this.LogX360UsbProVersion();
        await this.CloseX360UsbPro();
        this.logTextBox.AppendText('\r\n');
      }
      if ((await this.DetectX360UsbBadAss()) === 1) {
        this.logTextBox.AppendText('X360USB BAD ASS detected, ');
        if (usbState.proFound === 1) usbState.altProduct = 0;
        else usbState.altProduct = 1;
        await this.OpenX360UsbBadAss();
        await this.LogX360UsbBadAssVersion();
        await this.CloseX360UsbBadAss();
        this.logTextBox.AppendText('\r\n');
      }
      // Dropped: InstallPortioDriver, which the original runs unless USB Only is set and an adapter was
      // found: the web version has no port I/O driver.
      if (doIO === '1') {
        if (await this.EnumerateIoPorts()) {
          this.logTextBox.AppendText(`Found ${this.ioPortComboBox.Items.Count} I/O Ports.` + '\r\n');
          // Convert::ToInt16(ioPort) throws on text that isn't a number.
          const saved = Number(ioPort);
          if (ioPort.trim() === '' || !Number.isInteger(saved))
            throw new Error('Input string was not in a correct format.');
          if (saved > this.ioPortComboBox.Items.Count - 1)
            this.ioPortComboBox.SelectedIndex = this.ioPortComboBox.Items.Count - 1;
          else if (saved < 0)
            this.ioPortComboBox.SelectedIndex = 0; // saved as -1 when no port was selected at the last close
          else {
            this.ioPortComboBox.SelectedIndex = 0;
            await sleep(200);
            this.ioPortComboBox.SelectedIndex = saved;
          }
          await this.ApplySelectedPort();
          // Dropped: UpdatePortIoOption, which the original runs only without USB Only (always on here).
        } else {
          // Dropped: the CBT hook that centres the box (MessageBox centres itself).
          await MessageBox.Show(
            'No I/O ports were found during Enumeration!',
            'JungleFlasherEx',
            MessageBoxButtons.OK,
            MessageBoxIcon.Exclamation,
          );
          this.logTextBox.AppendText('Found 0 I/O Ports.' + '\r\n');
        }
      }
    });
    if (doCom === '1') {
      // Run as an operation, after the adapter part: ConnectCk3cp and the kit's first requests are in it.
      await this.runOperation(async () => {
        // Not in the original: the browser's list of USB devices, when a kit was selected at the last close
        // (COMPort is 0 or more) and no kit the page may use is attached.
        // (Convert::ToInt16 of text that isn't a number throws in the original's tests below, as here.)
        if (Number(this.savedComPortIndex) >= 0) await this.askForKitDevice();
        if (await this.EnumerateComPorts()) {
          this.logTextBox.AppendText(`Found ${this.comPortComboBox.Items.Count} Com Ports.`);
          if (convertToInt(this.savedComPortIndex) === -1 && this.comPortComboBox.Items.Count > 0) {
            this.comPortComboBox.SelectedIndex = 0;
            await this.UpdateComDeviceInfo();
          } else if (convertToInt(this.savedComPortIndex) > this.comPortComboBox.Items.Count - 1) {
            this.comPortComboBox.SelectedIndex = 0;
            await this.UpdateComDeviceInfo();
          } else {
            this.comPortComboBox.SelectedIndex = 0;
            this.comPortComboBox.SelectedIndex = convertToInt(this.savedComPortIndex);
          }
          for (let i = 0; i < this.comPortComboBox.Items.Count; i++) {
            if (this.usbDeviceList[i]?.type === 7) {
              this.ck3cpFound = 1;
              this.ck3cpPortName = this.usbDeviceList[i]?.portName ?? '';
              this.logTextBox.AppendText(
                '\r\n' + 'CK3-CP Found on ' + (this.usbDeviceList[i]?.portName ?? '') + ': Connecting...',
              );
              await this.ConnectCk3cp();
            }
          }
          this.logTextBox.AppendText('\r\n');
          const selected = this.usbDeviceList[this.comPortComboBox.SelectedIndex];
          if (selected?.type === 6 && this.kitFunctionsCheckBox.CheckState === CheckState.Checked)
            await this.SetCk3cpMode(0x11);
          // Phase 10: the Xtractor 2 (type 8, "xt2: Enabled"), which is never assigned yet.
          if (
            this.kitFunctionsCheckBox.Enabled === true &&
            this.kitFunctionsCheckBox.CheckState === CheckState.Checked
          )
            await this.ShowTrayPowerControls();
        } else this.logTextBox.AppendText('Found 0 Com Ports.' + '\r\n');
      });
    }
    this.AllocateSlotBuffers();
    // JungleFlasherWeb change (the user's decision of 2026-12-12, docs/PLAN.md decision 9): a browser has no
    // command-line arguments, and the Welcome splash the original shows then is dropped.
    if (this.hasBackupFolder) {
      this.currentJobName = '';
      this.workingFolderPath = this.backupFolderPath;
      this.workingFolder = this.backupFolder;
      const project = new ProjectName();
      const result = await project.ShowDialog(this);
      // The click on OK or Cancel lets the browser ask for the folder again after a restart.
      const writable = await this.#canWriteBackupFolder();
      if (!writable) this.workingFolder = null;
      if (result === DialogResult.OK) {
        this.currentJobName = project.jobNameTextBox.Text;
        this.workingFolderPath = this.backupFolderPath + this.currentJobName;
        if (writable) {
          if (project.jobNameTextBox.Text !== '') {
            if (await this.#jobFolderExists(this.currentJobName)) {
              await MessageBox.Show(
                `The folder ${this.workingFolderPath} already exists!`,
                'Enter Job Name',
                MessageBoxButtons.OK,
              );
              this.logTextBox.AppendText(`Working folder '${this.workingFolderPath}' re-opened.` + '\r\n');
            } else {
              await this.#createJobFolder(this.currentJobName);
              this.logTextBox.AppendText(`Working folder '${this.workingFolderPath}' created.` + '\r\n');
            }
          }
          await this.#setCurrentDirectory(this.currentJobName);
        }
      }
    }
    if (hitAPi === '1') this.useWinApiRadioButton.Checked = true;
    else this.usePortIoRadioButton.Checked = true;
    if (!this.usePortIoRadioButton.Enabled) this.useWinApiRadioButton.Checked = true;
    if (permPortIO === '1') {
      this.usePortIoRadioButton.Checked = true;
      this.usePortIoRadioButton.Enabled = true;
    }
    if (this.usbOnlySetting === '1') {
      this.usePortIoRadioButton.Enabled = true;
      this.useWinApiRadioButton.Checked = true;
    }
    if (hackerMode === '1') this.isHackerMode = true;
    else this.isHackerMode = false;
    if (noKeepDB === '1') {
      this.isKeyDbDisabled = true;
      this.sourceUpdateKeyDbMenuItem.Visible = false;
      this.sourceOpenKeyDbMenuItem.Visible = false;
    }
    // Dropped: the smaller window for 600-line screens.
    this.isFormReady = true;
    if (delay32 === '0') this.dvdKey32NoDelayMenuItem.Enabled = false;
    else if (delay32 === '5') this.dvdKey32Delay5MenuItem.Enabled = false;
    else if (delay32 === '10') this.dvdKey32Delay10MenuItem.Enabled = false;
    else if (delay32 === '15') this.dvdKey32Delay15MenuItem.Enabled = false;
    else if (delay32 === '20') this.dvdKey32Delay20MenuItem.Enabled = false;
    this.slim2CommandsRadioButton.Visible = true;
    this.Cursor = Cursors.Arrow;

    this.disableWhatABrowserCantDo();
    this.LoadOptionsTab();
    await this.sessionLog.start(this.hasBackupFolder ? this.workingFolder : null, this.logTextBox.Text);
  }

  /**
   * Not in the original: the controls for what a browser can't do stay where they are, disabled (docs/PLAN.md,
   * decision 5). Their tooltips stay the original's, so they read as they did if one is ever enabled again (the
   * user's decision, 2026-12-14). Port I/O is always the Hitachi tab's transfer.
   */
  disableWhatABrowserCantDo(): void {
    const disable = (...controls: Control[]): void => {
      for (const c of controls) c.Enabled = false;
    };
    // Via Ports Only: Form1_Load checks it when the registry has no ViaPortsOnly yet, and EnumerateIoPorts unchecks
    // it when its scan finds no VIA port ("No VIA ports were found!"), as on most PCs after the first run. A
    // browser has no PC ports to scan, so it is unchecked here, before USB Only's handler runs.
    this.keyViaPortsOnlyCheckBox.Checked = false;
    this.mtkViaPortsOnlyCheckBox.Checked = false;
    this.keyUsbOnlyCheckBox.Checked = true;
    this.mtkUsbOnlyCheckBox.Checked = true;
    disable(this.keyUsbOnlyCheckBox, this.mtkUsbOnlyCheckBox);
    disable(
      this.keyViaPortsOnlyCheckBox,
      this.mtkViaPortsOnlyCheckBox,
      this.keyNonIdePortsCheckBox,
      this.mtkNonIdePortsCheckBox,
    );
    this.usePortIoRadioButton.Enabled = true;
    this.usePortIoRadioButton.Checked = true;
    disable(this.useWinApiRadioButton);
    disable(
      this.driveLetterComboBox,
      this.refreshDriveLettersButton,
      this.queryDriveButton,
      this.scanHardwareButton,
      this.usModeBButton,
    );
    this.UpdateTransferMethodOptions();
  }

  // SaveSettingsAndSessionLog
  async SaveSettingsAndSessionLog(): Promise<void> {
    const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    // Dropped: Left and Top (the window's place, decision 8).
    if (this.advancedViewCheckBox.CheckState === CheckState.Checked) key.SetValue('AdvView', '1');
    else key.SetValue('AdvView', '0');
    if (this.keyNonIdePortsCheckBox.CheckState === CheckState.Checked) key.SetValue('ScsiPorts', '1');
    else key.SetValue('ScsiPorts', '0');
    if (this.keyViaPortsOnlyCheckBox.CheckState === CheckState.Checked) key.SetValue('ViaPortsOnly', '1');
    else key.SetValue('ViaPortsOnly', '0');
    if (this.dummyBinOnlyCheckBox.CheckState === CheckState.Checked) key.SetValue('OnlyDummy', '1');
    else key.SetValue('OnlyDummy', '0');
    if (this.kitFunctionsCheckBox.CheckState === CheckState.Checked) key.SetValue('Xswitch', '1');
    else key.SetValue('Xswitch', '0');
    if (this.keyUsbOnlyCheckBox.CheckState === CheckState.Checked) key.SetValue('DoUSBOnly', '1');
    else key.SetValue('DoUSBOnly', '0');
    if (this.hitachiRev32RadioButton.Checked) key.SetValue('HitRev', '32');
    else if (this.hitachiRev36RadioButton.Checked) key.SetValue('HitRev', '36');
    else if (this.hitachiRev47RadioButton.Checked) key.SetValue('HitRev', '47');
    else if (this.hitachiRev59RadioButton.Checked) key.SetValue('HitRev', '59');
    else if (this.hitachiRev79RadioButton.Checked) key.SetValue('HitRev', '79');
    if (this.useWinApiRadioButton.Checked) key.SetValue('HitAPi', '1');
    else key.SetValue('HitAPi', '0');
    if (this.classicTransferRadioButton.Checked) key.SetValue('HitTran', '0');
    else if (this.modeSelectTransferRadioButton.Checked) key.SetValue('HitTran', '2');
    else if (this.ramUploadTransferRadioButton.Checked) key.SetValue('HitTran', '1');
    else if (this.ramPokeTransferRadioButton.Checked) key.SetValue('HitTran', '3');
    key.SetValue('ioport', String(this.ioPortComboBox.SelectedIndex));
    key.SetValue('COMPort', String(this.comPortComboBox.SelectedIndex));
    key.Close();
    if (this.ck3cpDisplayThreadRunning === 1 || this.ck3cpButtonThreadRunning !== 0)
      await this.DisconnectCk3cp();
    // usbDeviceList[sel] with sel = -1 reads memory before the array in the original: no kit here.
    const sel = this.comPortComboBox.SelectedIndex;
    if (this.usbDeviceList[sel]?.type === 9 && this.kitFunctionsCheckBox.CheckState === CheckState.Checked) {
      await this.OpenCk3iPort();
      await this.DisableCk3i();
      await this.CloseCk3iPort();
    }
    // The session log is in jf.log already (SessionLogFile); without a working folder the original asked
    // for a file with a SaveFileDialog, which a closing page can't show.
    await this.sessionLog.flush();
  }

  // Form1_Closing
  Form1_Closing(): void {
    // Dropped: the Xtractor switch's COM port and the port I/O driver. The kits' DisconnectCk3cp and DisableCk3i
    // are in SaveSettingsAndSessionLog, which Form1_Closed starts: a closing page can't wait for them either.
    // A closing page can't wait: the original's calls run un-awaited, as a best effort. This is the only
    // place command 01 (release the drive to Windows) is sent (CLAUDE.md).
    if (usbState.proFound === 1) {
      void (async () => {
        if ((await this.SendX360UsbCommand(1)) === 1) {
          await sleep(250);
          await this.CloseX360UsbPro();
        }
      })().catch(reportError);
    }
  }

  // Form1_Closed
  Form1_Closed(): void {
    this.isFormReady = false;
    void this.SaveSettingsAndSessionLog();
  }

  // -------------------------------------------------------------------------------------------------
  // The working folder: the browser's folder handles behind JungleFlasher's paths

  async #canWriteBackupFolder(): Promise<boolean> {
    if (this.backupFolder && (await canWrite(this.backupFolder))) return true;
    this.logTextBox.AppendText(`Working folder '${this.backupFolderPath}' can't be opened.` + '\r\n');
    return false;
  }

  /** Directory::Exists(backupFolderPath + name). */
  async #jobFolderExists(name: string): Promise<boolean> {
    return name === '' || (this.backupFolder !== null && (await folderExists(this.backupFolder, name)));
  }

  /** Directory::CreateDirectory(backupFolderPath + name). */
  async #createJobFolder(name: string): Promise<void> {
    if (this.backupFolder && name !== '') await createFolder(this.backupFolder, name);
  }

  /** Directory::SetCurrentDirectory(backupFolderPath + name): where the job's files go. */
  async #setCurrentDirectory(name: string): Promise<void> {
    if (!this.backupFolder) return;
    this.workingFolder = name === '' ? this.backupFolder : await createFolder(this.backupFolder, name);
  }

  // -------------------------------------------------------------------------------------------------
  // Views, links, the log

  // advancedViewCheckBox_CheckedChanged
  advancedViewCheckBox_CheckedChanged(): void {
    if (this.advancedViewCheckBox.CheckState === CheckState.Unchecked) {
      this.sourceTabControl.Visible = true;
      this.targetTabControl.Visible = true;
      this.advSourceTabControl.Visible = false;
      this.advTargetTabControl.Visible = false;
    } else {
      this.sourceTabControl.Visible = false;
      this.targetTabControl.Visible = false;
      this.advSourceTabControl.Visible = true;
      this.advTargetTabControl.Visible = true;
    }
  }

  // UpdateTransferMethodOptions
  UpdateTransferMethodOptions(): void {
    if (this.hitachiRev79RadioButton.Checked) {
      this.classicTransferRadioButton.Enabled = false;
      this.ramUploadTransferRadioButton.Checked = true;
      this.modeSelectTransferRadioButton.Enabled = false;
      this.ramPokeTransferRadioButton.Enabled = false;
    } else if (!this.hitachiRev79RadioButton.Checked && this.useWinApiRadioButton.Checked) {
      if (this.dumpDriveRadioButton.Checked) {
        this.classicTransferRadioButton.Enabled = true;
        if (!this.ramUploadTransferRadioButton.Checked) this.classicTransferRadioButton.Checked = true;
        this.modeSelectTransferRadioButton.Enabled = true;
        if (this.freeFlashRadioButton.Enabled) this.ramPokeTransferRadioButton.Enabled = true;
      } else {
        this.classicTransferRadioButton.Enabled = false;
        this.ramUploadTransferRadioButton.Checked = true;
        this.modeSelectTransferRadioButton.Enabled = true;
        if (this.freeFlashRadioButton.Enabled) this.ramPokeTransferRadioButton.Enabled = true;
      }
    } else if (!this.hitachiRev79RadioButton.Checked && this.usePortIoRadioButton.Checked) {
      if (this.dumpDriveRadioButton.Checked) {
        this.classicTransferRadioButton.Enabled = true;
        this.ramUploadTransferRadioButton.Checked = true;
        this.modeSelectTransferRadioButton.Enabled = false;
        this.ramPokeTransferRadioButton.Enabled = false;
      } else {
        this.classicTransferRadioButton.Enabled = false;
        this.ramUploadTransferRadioButton.Checked = true;
        this.modeSelectTransferRadioButton.Enabled = false;
        this.ramPokeTransferRadioButton.Enabled = false;
      }
    }
  }

  // mainTabControl_SelectedIndexChanged
  mainTabControl_SelectedIndexChanged(): void {
    // Dropped: the Xtractor switch's COM port, and releasing the X360USB PRO to Windows for the Hitachi
    // tab's WinAPI mode, which the web version doesn't have (decision 5).
  }

  /** Process::Start(url) for the link labels; a failure shows as the original showed it. */
  #openLink(url: string): void {
    try {
      window.open(url, '_blank', 'noopener');
    } catch (error) {
      void MessageBox.Show(
        error instanceof Error ? error.message : String(error),
        this.Text,
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
    }
  }

  // userGuideLinkLabel_LinkClicked
  userGuideLinkLabel_LinkClicked(): void {
    this.userGuideLinkLabel.LinkVisited = true;
    this.#openLink('https://consolemods.org/wiki/Xbox_360:Drive_Flashing');
  }

  // activateIsoLinkLabel_LinkClicked
  activateIsoLinkLabel_LinkClicked(): void {
    this.activateIsoLinkLabel.LinkVisited = true;
    this.#openLink('https://consolemods.org/wiki/Xbox_360:Drive_Flashing');
  }

  // unlock79CdLinkLabel_LinkClicked
  unlock79CdLinkLabel_LinkClicked(): void {
    this.unlock79CdLinkLabel.LinkVisited = true;
    this.#openLink('https://consolemods.org/wiki/Xbox_360:Drive_Flashing');
  }

  // logTextBox_DoubleClick
  logTextBox_DoubleClick(): void {
    // Notepad, titled and filled with the log: the desktop's Notepad (shell/notepad.ts, docs/PLAN.md decision 12)
    // in place of the Process, FindWindow and WM_SETTEXT calls.
    openNotepad(`JungleFlasherEx log - ${this.currentJobName}`, this.logTextBox.Text);
  }

  // -------------------------------------------------------------------------------------------------
  // Shortcuts

  // Form1_KeyDown
  async Form1_KeyDown(_sender: unknown, e: KeyEventArgs): Promise<void> {
    const ctrl = e.Modifiers === Keys.Control;
    // Ctrl+F1, Ctrl+F2: the Explorer verbs for .bin files (RegisterBinFileVerbs): dropped (decision 8).
    if (ctrl && e.KeyCode === Keys.F3) {
      this.mainTabControl.SelectedTab = this.Benq;
      await this.runOperation(() => this.SendBasicVendorIntro());
    }
    // Ctrl+F4 closes the browser's tab before the page sees it: OpenLtPlusFirmwareFile is on the
    // Target menu's "Load LT-Plus" as well.
    if (ctrl && e.KeyCode === Keys.F5) {
      await this.#setWorkingFolder();
      this.ShowOptionsFolders();
    }
    if (ctrl && e.KeyCode === Keys.F6) {
      if (this.intelChipsetCheckBox.CheckState === CheckState.Unchecked) {
        this.intelChipsetCheckBox.CheckState = CheckState.Checked;
      } else this.intelChipsetCheckBox.CheckState = CheckState.Unchecked;
    }
    if (ctrl && e.KeyCode === Keys.F7) await this.#newSession();
    if (ctrl && e.KeyCode === Keys.F8) {
      this.freeFlashRadioButton.Enabled = true;
      if (this.modeSelectTransferRadioButton.Enabled) this.ramPokeTransferRadioButton.Enabled = true;
      else this.ramPokeTransferRadioButton.Enabled = false;
    }
    // Ctrl+F9: LastPciBus, the PCI scan: dropped.
    if (ctrl && e.KeyCode === Keys.F10 && this.isKeyDbDisabled !== true) await this.AddSourceKeyToDatabase();
    if (ctrl && e.KeyCode === Keys.F12) this.ShowKeyDatabaseInNotepad();
    if (e.Shift && e.Control && e.KeyCode === Keys.F1)
      await this.runOperation(() => this.SaveSamsungDriveKey());
    if (e.Shift && e.Control && e.KeyCode === Keys.F9)
      await this.runOperation(() => this.SendBlankSlimPassword());
    if (e.Shift && e.Control && e.KeyCode === Keys.F10) {
      if (this.slotPointers[0]!.type !== 1) return;
      if (memcmp(this.slotPointers[0]!.key, ZERO_KEY, 16) === 0) {
        this.ListSamsungKeySectorKeys();
        await this.RepairSamsungKeySector();
      } else if (this.sourceKeyTextBox.Text === '') {
        this.ListSamsungKeySectorKeys();
        await this.RepairSamsungKeySector();
      } else this.ListSamsungKeySectorKeys();
    }
    if (e.Shift && e.Control && e.KeyCode === Keys.F12) this.usePortIoRadioButton.Enabled = true;
    if (e.Shift && e.Control && e.KeyCode === Keys.F11)
      await this.runOperation(() => this.LockSlimSpiStatus());
  }

  /** Not in the original (decision 10): the Options tab's Backup Dir button does what Ctrl+F5 does. */
  async backupFolderButton_Click(): Promise<void> {
    await this.#setWorkingFolder();
    this.ShowOptionsFolders();
  }

  /** Ctrl+F5: the working folder ("Backup Dir") and a job in it. */
  async #setWorkingFolder(): Promise<void> {
    const folder = new WorkingFolder();
    if (this.hasBackupFolder) {
      folder.folderPathTextBox.Text = this.backupFolderPath;
      folder.selectedFolder = this.backupFolder;
    }
    if ((await folder.ShowDialog(this)) !== DialogResult.OK) return;
    this.backupFolderPath = folder.folderPathTextBox.Text;
    if (folder.folderPathTextBox.Text !== '' && folder.selectedFolder) {
      this.logTextBox.AppendText(`Backup Dir set as '${this.backupFolderPath}` + '\r\n');
      const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
      key.SetValue('BackupFolder', this.backupFolderPath);
      this.hasBackupFolder = true;
      key.Close();
      this.backupFolder = folder.selectedFolder;
      await saveFolder('BackupFolder', this.backupFolder);
      const project = new ProjectName();
      if ((await project.ShowDialog(this)) === DialogResult.OK) {
        this.workingFolderPath = this.backupFolderPath + project.jobNameTextBox.Text;
        this.currentJobName = project.jobNameTextBox.Text;
        if (project.jobNameTextBox.Text === '') return;
        if (!(await this.#canWriteBackupFolder())) return;
        if (await this.#jobFolderExists(this.currentJobName)) {
          await MessageBox.Show(
            `The folder ${this.workingFolderPath} already exists!`,
            'Enter Job Name',
            MessageBoxButtons.OK,
          );
          this.logTextBox.AppendText(`Working folder '${this.workingFolderPath}' re-opened.` + '\r\n');
        } else {
          await this.#createJobFolder(this.currentJobName);
          this.logTextBox.AppendText(`Working folder '${this.workingFolderPath}' created.` + '\r\n');
        }
        await this.#setCurrentDirectory(this.currentJobName);
        await this.sessionLog.move(this.workingFolder, this.logTextBox.Text);
      }
    } else {
      this.logTextBox.AppendText('Removing Backup Dir from Registry' + '\r\n');
      const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
      key.DeleteValue('BackupFolder');
      this.hasBackupFolder = false;
      key.Close();
      this.backupFolder = null;
      await saveFolder('BackupFolder', null);
      // At the end of the session the original would no longer write jf.log in the old folder.
      await this.sessionLog.move(null, this.logTextBox.Text);
    }
  }

  /** Ctrl+F7: a new session, in a new job folder. */
  async #newSession(): Promise<void> {
    this.slotPointers[0]?.clear();
    this.slotPointers[1]?.clear();
    this.ClearSourceFirmwareInfo();
    this.ClearTargetFields();
    await this.runOperation(() => this.ApplySelectedPort());
    this.driveKeyLabel.Text = '';
    this.driveKeyStatusLabel.Text = '';
    if (!this.hasBackupFolder) return;
    // The session's log stays in jf.log; the new session starts a new part.
    await this.sessionLog.end();
    this.logTextBox.Clear();
    this.logTextBox.AppendText(sessionHeader(new Date()));
    const project = new ProjectName();
    if ((await project.ShowDialog(this)) === DialogResult.OK) {
      this.workingFolderPath = this.backupFolderPath + project.jobNameTextBox.Text;
      this.currentJobName = project.jobNameTextBox.Text;
      if (project.jobNameTextBox.Text !== '' && (await this.#canWriteBackupFolder())) {
        if (await this.#jobFolderExists(this.currentJobName)) {
          await MessageBox.Show(
            `The folder ${this.workingFolderPath} already exists!`,
            'Enter Job Name',
            MessageBoxButtons.OK,
          );
          this.logTextBox.AppendText(`Working folder '${this.workingFolderPath}' re-opened.` + '\r\n');
        } else {
          await this.#createJobFolder(this.currentJobName);
          this.logTextBox.AppendText(`Working folder '${this.workingFolderPath}' created.` + '\r\n');
        }
        await this.#setCurrentDirectory(this.currentJobName);
      }
    }
    await this.sessionLog.start(this.workingFolder, this.logTextBox.Text);
  }

  // -------------------------------------------------------------------------------------------------
  // Opening firmware files (LoadFirmwareFile, which parses them, is firmware.ts's)

  // OpenSource_Click
  async OpenSource_Click(): Promise<void> {
    await this.OpenSourceFirmwareFile(0);
  }

  // sourceLoadFirmwareMenuItem_Click
  async sourceLoadFirmwareMenuItem_Click(): Promise<void> {
    await this.OpenSourceFirmwareFile(0);
  }

  // OpenSourceFirmwareFile
  async OpenSourceFirmwareFile(slot: number): Promise<void> {
    this.ClearSourceFirmwareInfo();
    const opened = await openFileDialog(
      'Firmware file (*.bin)|*.bin|All Files (*.*)|*.*',
      this.hasBackupFolder ? this.workingFolder : null,
    );
    if (opened) await this.LoadFirmwareFile(opened.file, slot);
  }

  // OpeniXtreme_Click
  async OpeniXtreme_Click(): Promise<void> {
    await this.OpenTargetFirmwareFile();
  }

  // targetLoadFirmwareMenuItem_Click
  async targetLoadFirmwareMenuItem_Click(): Promise<void> {
    await this.OpenTargetFirmwareFile();
  }

  // OpenTargetFirmwareFile
  async OpenTargetFirmwareFile(): Promise<void> {
    const opened = await openFileDialog(
      'Firmware file (*.bin)|*.bin|All Files (*.*)|*.*',
      this.hasBackupFolder ? this.workingFolder : null,
    );
    if (opened) await this.LoadFirmwareFile(opened.file, 1);
  }

  // targetLoadIXtremeMenuItem_Click
  async targetLoadIXtremeMenuItem_Click(): Promise<void> {
    await this.OpenLtPlusFirmwareFile();
  }

  // OpenLtPlusFirmwareFile
  async OpenLtPlusFirmwareFile(): Promise<void> {
    // The original starts in the "firmware" folder next to JungleFlasher.exe; here the picker starts in the
    // firmware folder (decision 10), or in the working folder where there is none.
    const start = (await this.GetFirmwareFolder()).folder ?? this.workingFolder;
    const opened = await openFileDialog('LTPlus files |LTPlus-*.bin;LT-*.bin|All Files (*.*)|*.*', start);
    if (opened) await this.LoadFirmwareFile(opened.file, 1);
  }

  // sourceSerialTabPage_DragEnter (the Source pages' DragEnter)
  sourceSerialTabPage_DragEnter(_sender: unknown, e: DragEventArgs): void {
    if (e.Data.GetDataPresent(DataFormats.FileDrop)) e.Effect = DragDropEffects.All;
    else e.Effect = DragDropEffects.None;
    const files = e.Data.GetData(DataFormats.FileDrop);
    // While dragging, the browser lists no files (it shows them on the drop): only a count above one is known.
    if (Array.isArray(files) && files.length > 1) e.Effect = DragDropEffects.None;
  }

  // sourceSerialTabPage_DragDrop (the Source pages' DragDrop)
  async sourceSerialTabPage_DragDrop(_sender: unknown, e: DragEventArgs): Promise<void> {
    this.ClearSourceFirmwareInfo();
    const files = e.Data.GetData(DataFormats.FileDrop);
    const file = Array.isArray(files) ? files[0] : undefined;
    if (file) await this.LoadFirmwareFile(file, 0);
  }

  // targetSerialTabPage_DragEnter (the Target pages' DragEnter)
  targetSerialTabPage_DragEnter(sender: unknown, e: DragEventArgs): void {
    this.sourceSerialTabPage_DragEnter(sender, e);
  }

  // targetSerialTabPage_DragDrop (the Target pages' DragDrop)
  async targetSerialTabPage_DragDrop(_sender: unknown, e: DragEventArgs): Promise<void> {
    const files = e.Data.GetData(DataFormats.FileDrop);
    const file = Array.isArray(files) ? files[0] : undefined;
    if (file) await this.LoadFirmwareFile(file, 1);
  }
}
