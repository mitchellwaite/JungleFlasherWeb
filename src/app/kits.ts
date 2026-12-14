// Form1's kit functions (Form1.h): the COM port list and its labels, the Xecuter CK3i (the PL2303's GPIO pins
// power and tray), the CK3 Pro ("CK3-CP": an LCD and buttons on a 9600-baud serial port, and the same power
// and tray), the hooks the drive flows call to power-cycle the drive, and the kit menu and CK3i buttons.
// Methods are added to Form1 (form1.ts) by module augmentation, as in ports.ts.
//
// What a browser changes (docs/PLAN.md, phase 3c):
// - There are no COM ports. A kit is a WebUSB device, listed under a short name from its USB ID ("CK3i",
//   "CK3 Pro", "CK3 Pro LCD", "PL2303"; a second one with the same name gets " 2") where the original lists
//   "COM11". That name is `portName` everywhere the original uses it. `description` is the device's USB
//   product string. FindCommPorts' kinds come from the USB IDs, as devinst.cpp's do.
// - A kit is offered only once the user has picked it in the browser's list of USB devices (a click is
//   needed): comPortComboBox and the Refresh button open it while the list is empty, and startup asks first.
// - The CK3i's IOCTLs are usb/pl2303.ts's PortioWrite54/5C/0C and PortioQuery98 (docs/PLAN.md).
// - The CK3 Pro's two threads are async loops; the button loop reads with a 200 ms timeout in place of
//   WaitCommEvent(EV_RXCHAR), and a reply awaited from the LCD (firmware version, backlight, contrast) takes
//   the read lock so the loop can't consume it (the original raced them).
//
// Dropped throughout: the Xtractors (kinds 2, 3, 8, 20: SendXt2Command, StartUsbXtractorSwitchThread, the
// xtractorSwitchPortHandle and its SetCommMask; phase 10), the CBT hook that centres a message box, and
// EnumerateUsbDevices (it served the Xtractors). The Xtractor 2's branch (kind 8) of each hook is where a
// comment says so: nothing assigns kind 8 yet.

import type { Ref } from '../ata/ata';
import {
  Application,
  CheckState,
  DialogResult,
  MessageBoxButtons,
  MessageBoxIcon,
  reportError,
} from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { Registry, type RegistryKey } from '../storage/registry';
import { sleep } from '../time';
import { usbBackend, type UsbDeviceLike } from '../usb/device';
import { usb_get_devices } from '../usb/libusb';
import {
  CK3I_PRODUCT_ID,
  CK3PRO_CK3_PRODUCT_ID,
  CK3PRO_HUB_PL2303_PRODUCT_ID,
  CK3PRO_LCD_PRODUCT_ID,
  KIT_FILTERS,
  PL2303_PRODUCT_ID,
  PROLIFIC_VENDOR_ID,
  Pl2303,
  PortioQuery98,
  PortioWrite0C,
  PortioWrite54,
  PortioWrite5C,
} from '../usb/pl2303';
import { convertToInt } from './convert';
import { Form1 } from './form1';
import { CommPortInfo, isKitDevice } from './structs';
import { APP_NAME, APP_VERSION } from './title';

/**
 * Whether OpenCk3iPort runs the PL2303's chip init (register 0 = 1, register 1 = 0, register 2 = 0x44) after
 * opening, as Prolific's driver may have at each CreateFile (docs/PLAN.md, 3b.2: unsettled until measured on
 * the hardware). JungleFlasher's EnableCk3i sets GP1's output enable once and later opens rely on it, which
 * works only if an open leaves register 1 alone: false until the hardware says the driver cleared it.
 */
export const CK3I_INIT_ON_OPEN = false;

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    requestKitDevice(): Promise<boolean>;
    chooseKitDevice(): Promise<void>;
    askForKitDevice(): Promise<void>;
    comPortComboBox_Click(): Promise<void>;
    EnumerateComPorts(): Promise<number>;
    CheckComPortStatus(): Promise<number>;
    IsComPortAvailable(): Promise<number>;
    comPortComboBox_SelectedIndexChanged(): Promise<void>;
    UpdateComDeviceInfo(): Promise<void>;
    refreshComPortsButton_Click(): Promise<void>;
    RescanComPortsSilently(): Promise<void>;
    kitFunctionsCheckBox_CheckedChanged(): Promise<void>;
    kitFunctionsCheckBox_EnabledChanged(): void;
    ShowTrayPowerControls(): Promise<void>;
    kitOpenTrayMenuItem_Click(): Promise<void>;
    kitCloseTrayMenuItem_Click(): Promise<void>;
    kitHalfTrayMenuItem_Click(): Promise<void>;
    kitPowerOnMenuItem_Click(): Promise<void>;
    kitPowerOffMenuItem_Click(): Promise<void>;
    kitPowerCycleMenuItem_Click(): Promise<void>;
    ck3iPowerOnButton_Click(): Promise<void>;
    ck3iPowerOffButton_Click(): Promise<void>;
    ck3iPowerCycleButton_Click(): Promise<void>;
    ck3iOpenTrayButton_Click(): Promise<void>;
    ck3iCloseTrayButton_Click(): Promise<void>;
    ck3iHalfTrayButton_Click(): Promise<void>;
    halfTrayDelayUpMenuItem_Click(): void;
    halfTrayDelayDownMenuItem_Click(): void;
    OpenTrayViaComDevice(): Promise<number>;
    CloseTrayViaComDevice(): Promise<number>;
    HalfTrayViaComDevice(): Promise<number>;
    PowerOnViaComDevice(): Promise<number>;
    PowerOffViaComDevice(): Promise<number>;
    PowerCycleViaComDevice(): Promise<number>;
    DelayedPowerOnViaComDevice(): Promise<void>;
    DelayedPowerCycleViaComDevice(): Promise<void>;
    IsComDevicePowerControlEnabled(): number;
    OpenCk3iPort(): Promise<number>;
    EnableCk3i(): Promise<void>;
    DisableCk3i(): Promise<void>;
    CloseCk3iPort(): Promise<void>;
    ClearCk3iGpio0(): Promise<void>;
    SetCk3iGpio0(): Promise<void>;
    PowerOnViaCk3i(): Promise<void>;
    PowerOffViaCk3i(): Promise<void>;
    OpenTrayViaCk3i(): Promise<void>;
    CloseTrayViaCk3i(): Promise<void>;
    ConnectCk3cp(): Promise<void>;
    DisconnectCk3cp(): Promise<void>;
    WriteCk3cpLcdText(): Promise<void>;
    ReadCk3cpButtons(initial?: Uint8Array): Promise<number>;
    AckCk3cpButtons(): Promise<void>;
    ShowCk3cpFirmwareVersion(): Promise<void>;
    ReadCk3cpBacklight(): Promise<void>;
    ReadCk3cpContrast(): Promise<void>;
    SetCk3cpBacklight(value: number): Promise<void>;
    SetCk3cpContrast(value: number): Promise<void>;
    WatchCk3cpButtons(): Promise<void>;
    RestoreCk3cpLcdTitleLater(): Promise<void>;
    RefreshCk3cpLcdLoop(): Promise<void>;
    SendCk3cpDriveCommand(cmd: number): Promise<void>;
    SetCk3cpMode(mode: number): Promise<void>;
    HandleCk3cpMenuButton(button: number): Promise<void>;
  }
}

/** The kind of the selected port, or -1 with none (the original indexes usbDeviceList[-1], which is garbage). */
function selectedType(form: Form1): number {
  return form.usbDeviceList[form.comPortComboBox.SelectedIndex]?.type ?? -1;
}

/** `kitFunctionsCheckBox->CheckState == CheckState::Checked`. */
function kitChecked(form: Form1): boolean {
  return form.kitFunctionsCheckBox.CheckState === CheckState.Checked;
}

/**
 * The HalfTrayDelay setting as the original reads it at each use: its value, or "250", which is then stored.
 * The key is open at the call and closed here.
 */
function readHalfTrayDelay(key: RegistryKey): string {
  const value = key.GetValue('HalfTrayDelay');
  if (value !== null) return value;
  key.SetValue('HalfTrayDelay', '250');
  return '250';
}

/** What the LCD shows when nothing else is: the program's name and version (the original's "JungleFlasherEx", "Ver 0.1.97"). */
const LCD_TITLE_1 = APP_NAME;
const LCD_TITLE_2 = `Ver ${APP_VERSION}`;

/** A C `char`: the byte as signed, for Convert::ToString(report[0]). */
function sc(byte: number | undefined): number {
  return ((byte ?? 0) << 24) >> 24;
}

// -----------------------------------------------------------------------------------------------------
// The kit list: devinst.cpp's FindCommPorts

/** The fixed names a kit is listed under (decision 1 of the brief; docs/PLAN.md, 3c). */
function kitName(device: UsbDeviceLike): string {
  if (device.vendorId === PROLIFIC_VENDOR_ID) return 'PL2303';
  switch (device.productId) {
    case CK3I_PRODUCT_ID:
      return 'CK3i';
    case CK3PRO_LCD_PRODUCT_ID:
      return 'CK3 Pro LCD';
    default:
      return 'CK3 Pro';
  }
}

/** The kind devinst.cpp gives the device from its USB ID: 4 PL2303 (067B:2303, 11D4:832D), 7 LCD, 6 CK3, 9 CK3i. */
function kitKind(device: UsbDeviceLike): number {
  if (device.vendorId === PROLIFIC_VENDOR_ID && device.productId === PL2303_PRODUCT_ID) return 4;
  switch (device.productId) {
    case CK3PRO_HUB_PL2303_PRODUCT_ID:
      return 4;
    case CK3PRO_LCD_PRODUCT_ID:
      return 7;
    case CK3PRO_CK3_PRODUCT_ID:
      return 6;
    case CK3I_PRODUCT_ID:
      return 9;
    default:
      return 0;
  }
}

/** A USB string as the original shows it: without the NULs and spaces that end a descriptor's text. */
function trimString(text: string | null | undefined): string {
  return (text ?? '').replace(/[\0 ]+$/, '');
}

// FindCommPorts (devinst.cpp, smethod_118): lists the kits the page may use into ports[count] onwards while
// count < max, with their kind, and returns the new count. Not in the original: the WebUSB device is kept in
// the entry (CommPortInfo.device). The original lists COM port interfaces by their hardware IDs; here they
// are the devices the user picked in the browser's list. Dropped: the driver key, the FTDI parent walk and
// the CM status (a kit has no driver stack to ask).
export async function FindCommPorts(ports: CommPortInfo[], count: number, max: number): Promise<number> {
  const devices = (await usb_get_devices()).filter(isKitDevice);
  const used = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const name = ports[i]?.portName;
    if (name) used.set(name, (used.get(name) ?? 0) + 1);
  }
  for (const device of devices) {
    if (count >= max) break;
    const base = kitName(device);
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    const entry = new CommPortInfo();
    entry.portName = n === 1 ? base : `${base} ${n}`;
    entry.type = kitKind(device);
    entry.description = trimString(device.productName) || base;
    entry.manufacturer = trimString(device.manufacturerName);
    entry.product = trimString(device.productName);
    entry.device = device;
    ports[count] = entry;
    count++;
  }
  return count;
}

// -----------------------------------------------------------------------------------------------------
// The browser's list of USB devices, for the kits (not in the original)

// Not in the original: WebUSB offers a device only after the user has picked it in the browser's list of USB
// devices, and only a click (or a key) can open that list: comPortComboBox and the Refresh button open it
// while no kit is listed (chooseKitDevice), and startup does after a box (askForKitDevice).

/**
 * The browser's list, filtered to the kits. True when the user picked one, false when they closed the list.
 * Call it inside a click or right after one: requestDevice is called before the first await, while the
 * click's user activation lasts.
 */
Form1.prototype.requestKitDevice = async function (this: Form1): Promise<boolean> {
  const backend = usbBackend();
  if (!backend) return false;
  try {
    await backend.requestDevice({ filters: KIT_FILTERS });
    return true;
  } catch (error) {
    // NotFoundError: the user closed the list without choosing.
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) reportError(error);
    return false;
  }
};

/** The list, from a click; a picked kit is then listed as an attached one is (RescanComPortsSilently, as an operation). */
Form1.prototype.chooseKitDevice = async function (this: Form1): Promise<void> {
  if (await this.requestKitDevice()) await this.runOperation(() => this.RescanComPortsSilently());
};

/**
 * Form1_Load's first COM step, when a kit was selected at the last close: with no kit the page may use
 * attached, a box says so and its OK opens the list, so that what the user picks is listed and connected as
 * the original does at startup.
 */
Form1.prototype.askForKitDevice = async function (this: Form1): Promise<void> {
  if (!usbBackend()) return;
  if ((await usb_get_devices()).some(isKitDevice)) return;
  const answer = await MessageBox.Show(
    "No CK3i or CK3 Pro that this page may use is connected.\r\n\r\nClick OK to choose yours in the browser's list of USB devices.",
    'JungleFlasherWeb',
    MessageBoxButtons.OKCancel,
    MessageBoxIcon.Information,
  );
  // Enter and a click count as the user activation the list needs; Escape (Cancel) doesn't.
  if (answer === DialogResult.OK && (navigator.userActivation?.isActive ?? true))
    await this.requestKitDevice();
};

/** comPortComboBox's click (not in the original): with no kit listed, the browser's list. */
Form1.prototype.comPortComboBox_Click = async function (this: Form1): Promise<void> {
  if (this.comPortComboBox.Items.Count !== 0) return;
  this.comPortComboBox.DroppedDown = false;
  await this.chooseKitDevice();
};

// -----------------------------------------------------------------------------------------------------
// The COM port list

Form1.prototype.EnumerateComPorts = async function (this: Form1): Promise<number> {
  // EnumerateComPorts
  this.ck3cpFound = 0;
  const count = await FindCommPorts(this.usbDeviceList, 0, this.usbDeviceList.length);
  // EnumerateUsbDevices (the Xtractors' product strings) is dropped.
  this.comPortComboBox.Items.Clear();
  if (!count) return 0;
  for (let i = 0; i < count; i++) {
    const entry = this.usbDeviceList[i];
    if (!entry) continue;
    if (entry.type === 7) entry.type = 7;
    else if (entry.type === 6) entry.type = 6;
    else if (entry.type === 9) entry.type = 9;
    else if (entry.type === 4) {
      // The original makes a kind-4 port on hub port 2 whose parent is a kind-7 port's a kind 6 (the CK3 Pro's
      // second PL2303). WebUSB has no hub topology: a kind-4 device is a kind 6 when a kind-7 device (the
      // CK3 Pro LCD) is in the list. Otherwise the original's product-string tests.
      let hasLcd = false;
      for (let j = 0; j < count; j++) if (this.usbDeviceList[j]?.type === 7) hasLcd = true;
      if (hasLcd) entry.type = 6;
      else if (entry.product.startsWith('XECUTER CK3 PRO_USB')) entry.type = 5;
      else if (entry.product.startsWith('XECUTER CK3 PRO -USB')) entry.type = 5;
      else entry.type = 0;
    }
    // The product tests for the Xtractors ("USB Xtractor" 2, "360 Xtractor 2" 8, "360 Xtractor" 3) and the
    // Lizard ("360 Lizard" 20) can't match a kit's IDs: dropped (phase 10).
  }
  for (let i = 0; i < count; i++) this.comPortComboBox.Items.Add(this.usbDeviceList[i]?.portName ?? '');
  return count;
};

Form1.prototype.CheckComPortStatus = async function (this: Form1): Promise<number> {
  // CheckComPortStatus: CreateFile on the port is opening the device (shared with whatever has it open).
  const sel = this.comPortComboBox.SelectedIndex;
  const entry = this.usbDeviceList[sel];
  this.comPortStatusLabel.Text = 'Checking.';
  await Application.DoEvents();
  const h = entry?.device ? await Pl2303.open(entry.device) : null;
  if (!h) {
    this.comPortStatusLabel.Text = 'Checking..';
    await Application.DoEvents();
    this.comPortStatusLabel.Text = 'Checking...';
    await Application.DoEvents();
    if (entry) entry.available = 0;
    this.comPortStatusLabel.Text = 'Not available';
    return 0;
  }
  this.comPortStatusLabel.Text = 'Checking..';
  await Application.DoEvents();
  this.comPortStatusLabel.Text = 'Checking...';
  await Application.DoEvents();
  if (entry) entry.available = 1;
  // Kind 10's "Fax Modem Detected:" and "Auto-Dialing 911" texts are not ported: nothing assigns kind 10.
  await h.close();
  this.comPortStatusLabel.Text = 'Ready';
  return 1;
};

Form1.prototype.IsComPortAvailable = async function (this: Form1): Promise<number> {
  // IsComPortAvailable
  const entry = this.usbDeviceList[this.comPortComboBox.SelectedIndex];
  const h = entry?.device ? await Pl2303.open(entry.device) : null;
  if (!h) {
    if (entry) entry.available = 0;
    return 0;
  }
  await h.close();
  if (entry) entry.available = 1;
  return 1;
};

/** comPortComboBox_SelectedIndexChanged's queued run, while it waits to start (not in the original). */
const comInfoWaiting = new WeakMap<Form1, Promise<void>>();

Form1.prototype.comPortComboBox_SelectedIndexChanged = function (this: Form1): Promise<void> {
  // comPortComboBox_SelectedIndexChanged
  // The original runs UpdateComDeviceInfo here, inline on the UI thread. Its labels and kitFunctionsCheckBox's
  // Enabled are set here at once too (showComDeviceInfo): Form1_Load reads Enabled right after it sets the
  // selection. The part that opens the CK3i (on the DVDKey 32 tab) is queued to run after whatever is running
  // (runOperation), as ioPortComboBox's handler is: run at once, it could open the CK3i while an operation has
  // it open, and one would close the other's handle (ck3iPortHandle). The queued run is the whole
  // UpdateComDeviceInfo, for the selection when it starts, so a change while it waits joins it. It is
  // returned for tests; never await it inside an operation.
  this.kitStatusLabel.Text = '';
  if (!showComDeviceInfo(this) || this.mainTabControl.SelectedTab !== this.DVDKey32) return Promise.resolve();
  const waiting = comInfoWaiting.get(this);
  if (waiting) return waiting;
  const run = this.runOperation(async () => {
    comInfoWaiting.delete(this);
    await this.UpdateComDeviceInfo();
  });
  comInfoWaiting.set(this, run);
  return run;
};

Form1.prototype.UpdateComDeviceInfo = async function (this: Form1): Promise<void> {
  // UpdateComDeviceInfo, in two parts: showComDeviceInfo (the labels; it opens nothing), then, on the DVDKey 32
  // tab, checkComDevice (it opens the kit). The handler runs the first part at once (see above).
  const entry = showComDeviceInfo(this);
  if (!entry) return;
  if (this.mainTabControl.SelectedTab !== this.DVDKey32) return;
  await checkComDevice(this, entry);
};

/**
 * UpdateComDeviceInfo's first part: the COM port labels and kitFunctionsCheckBox's Enabled for the selected kit.
 * The selected entry, or undefined when the list is empty or nothing is selected (the original returns there,
 * or indexes usbDeviceList[-1]).
 */
function showComDeviceInfo(form: Form1): CommPortInfo | undefined {
  if (form.comPortComboBox.Items.Count === 0) {
    form.comPortNameLabel.Text = '';
    form.comPortStatusLabel.Text = '';
    form.comPortTypeLabel.Text = '';
    form.comPortDeviceNameLabel.Text = '';
    form.kitFunctionsCheckBox.Enabled = false;
    return undefined;
  }
  const sel = form.comPortComboBox.SelectedIndex;
  const entry = form.usbDeviceList[sel];
  // No selection (the original indexes usbDeviceList[-1]): nothing to show.
  if (!entry) return undefined;
  // SetCommMask(xtractorSwitchPortHandle, 0x40) is dropped (the Xtractor).
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  const model = key.GetValue(entry.portName);
  key.Close();
  // The original's value "XT2" makes the port an Xtractor 2 (kind 8): phase 10.
  if (model === 'CK3CP') entry.type = 6;
  form.comPortNameLabel.Text = entry.portName;
  // The Xtractors' kinds (2, 3, 8) keep their texts for phase 10; nothing assigns them yet.
  if (entry.type === 0) {
    form.comPortTypeLabel.Text = 'USB';
    form.kitFunctionsCheckBox.Enabled = false;
  } else if (entry.type === 1) {
    form.comPortTypeLabel.Text = 'Standard';
    form.kitFunctionsCheckBox.Enabled = false;
  } else if (entry.type === 2) {
    form.comPortTypeLabel.Text = 'Maximus - USB Xtractor';
    form.kitFunctionsCheckBox.Enabled = true;
  } else if (entry.type === 3) {
    form.comPortTypeLabel.Text = 'Maximus - 360 Xtractor';
    form.kitFunctionsCheckBox.Enabled = false;
  } else if (entry.type === 4) {
    form.comPortTypeLabel.Text = 'Xecuter CK3 Pro';
    form.kitFunctionsCheckBox.Enabled = false;
  } else if (entry.type === 5) {
    form.comPortTypeLabel.Text = 'Xecuter CK3 Pro (Rev D)';
    form.kitFunctionsCheckBox.Enabled = false;
  } else if (entry.type === 6) {
    form.comPortTypeLabel.Text = 'Xecuter CK3CP (CK3)';
    form.kitFunctionsCheckBox.Enabled = true;
  } else if (entry.type === 7) {
    form.comPortTypeLabel.Text = 'Xecuter CK3CP (LCD)';
    form.kitFunctionsCheckBox.Enabled = false;
  } else if (entry.type === 8) {
    form.comPortTypeLabel.Text = 'Maximus - 360 Xtractor 2';
    form.kitFunctionsCheckBox.Enabled = true;
  } else if (entry.type === 9) {
    form.comPortTypeLabel.Text = 'Xecuter CK3i';
    form.kitFunctionsCheckBox.Enabled = true;
  }
  form.comPortDeviceNameLabel.Text = entry.description;
  return entry;
}

/** UpdateComDeviceInfo's second part, on the DVDKey 32 tab: the port's status, and the kit enabled if ticked. */
async function checkComDevice(form: Form1, entry: CommPortInfo): Promise<void> {
  await form.CheckComPortStatus();
  if (form.kitFunctionsCheckBox.CheckState === CheckState.Checked) {
    // Phase 10: the USB Xtractor (type 2: "USB Xtractor Found on <port>", StartUsbXtractorSwitchThread).
    if (entry.type === 6) await form.SetCk3cpMode(0x11);
    if (entry.type === 9) {
      await form.ShowTrayPowerControls();
      form.kitStatusLabel.Text = 'CK3i: Enabled';
      void form.ClearComDeviceStatusLater();
      if ((await form.OpenCk3iPort()) === 1) {
        await form.EnableCk3i();
        await form.CloseCk3iPort();
      }
    }
    // Phase 10: the Xtractor 2 (type 8: "xt2: Enabled").
  }
}

Form1.prototype.refreshComPortsButton_Click = async function (this: Form1): Promise<void> {
  // refreshComPortsButton_Click
  // Not in the original: with no kit listed, the browser's list first. A kit picked there is listed by the
  // rescan it starts, and that is all; with nothing picked, the original's body below says none were found.
  if (this.comPortComboBox.Items.Count === 0 && (await this.requestKitDevice())) {
    await this.runOperation(() => this.RescanComPortsSilently());
    return;
  }
  if (await this.EnumerateComPorts()) {
    this.logTextBox.AppendText(`Found ${this.comPortComboBox.Items.Count} Com Ports.`);
    this.logTextBox.AppendText('\r\n');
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
  } else {
    this.comPortComboBox.Text = '';
    this.comPortNameLabel.Text = '';
    this.comPortStatusLabel.Text = '';
    this.comPortTypeLabel.Text = '';
    this.comPortDeviceNameLabel.Text = '';
    this.kitFunctionsCheckBox.Enabled = false;
    // Dropped: the CBT hook that centres the box (MessageBox centres itself).
    await MessageBox.Show(
      'No comports were found during enumeration!',
      'JungleFlasherEx',
      MessageBoxButtons.OK,
    );
    this.logTextBox.AppendText('Found 0 Com Ports.' + '\r\n');
  }
};

// RescanComPortsSilently: the original never calls it. Not in the original: it runs, as an operation, when
// the browser reports a kit attached or detached, and after a kit is picked in the browser's list.
Form1.prototype.RescanComPortsSilently = async function (this: Form1): Promise<void> {
  if (await this.EnumerateComPorts()) {
    this.logTextBox.AppendText(`Found ${this.comPortComboBox.Items.Count} Com Ports.`);
    this.logTextBox.AppendText('\r\n');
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
  } else {
    this.comPortComboBox.Text = '';
    this.comPortNameLabel.Text = '';
    this.comPortStatusLabel.Text = '';
    this.comPortTypeLabel.Text = '';
    this.comPortDeviceNameLabel.Text = '';
    this.kitFunctionsCheckBox.Enabled = false;
    this.logTextBox.AppendText('Found 0 Com Ports.' + '\r\n');
  }
};

Form1.prototype.kitFunctionsCheckBox_CheckedChanged = function (this: Form1): Promise<void> {
  // kitFunctionsCheckBox_CheckedChanged
  // Queued to run after whatever is running (runOperation), for the reason comPortComboBox's handler is: it
  // opens the CK3i. The queued run is returned for tests; never await it inside an operation.
  return this.runOperation(() => kitFunctionsCheckBoxChanged(this));
};

async function kitFunctionsCheckBoxChanged(form: Form1): Promise<void> {
  // kitFunctionsCheckBox_CheckedChanged's body, as an operation.
  // (With no port selected the original indexes usbDeviceList[-1]; here selectedType is -1: no kit.)
  const type = selectedType(form);
  // SetCommMask(xtractorSwitchPortHandle, 0x40) is dropped (the Xtractor).
  if (form.kitFunctionsCheckBox.CheckState === CheckState.Checked) {
    if (type === 2) {
      // Phase 10: the USB Xtractor ("X-USB: Enabled", StartUsbXtractorSwitchThread).
    } else {
      form.kitOpenTrayMenuItem.Enabled = true;
      form.kitCloseTrayMenuItem.Enabled = true;
      form.kitHalfTrayMenuItem.Enabled = true;
      form.kitPowerOnMenuItem.Enabled = true;
      form.kitPowerOffMenuItem.Enabled = true;
      form.kitPowerCycleMenuItem.Enabled = true;
      await form.ShowTrayPowerControls();
      if (type === 6) await form.SetCk3cpMode(0x11);
      // Phase 10: the Xtractor 2 (type 8: "xt2: Enabled").
      if (type === 9) {
        form.kitStatusLabel.Text = 'CK3i: Enabled';
        await form.OpenCk3iPort();
        await form.EnableCk3i();
        await form.CloseCk3iPort();
        void form.ClearComDeviceStatusLater();
      }
    }
  } else {
    form.kitOpenTrayMenuItem.Enabled = false;
    form.kitCloseTrayMenuItem.Enabled = false;
    form.kitHalfTrayMenuItem.Enabled = false;
    form.kitPowerOnMenuItem.Enabled = false;
    form.kitPowerOffMenuItem.Enabled = false;
    form.kitPowerCycleMenuItem.Enabled = false;
    form.ck3iGroupBox.Visible = false;
    if (type === 6) await form.SetCk3cpMode(0x12);
    // Phase 10: the Xtractor 2 (type 8: "xt2: Disabled").
    if (type === 9) {
      form.kitStatusLabel.Text = 'CK3i: Disabled';
      await form.OpenCk3iPort();
      await form.DisableCk3i();
      await form.CloseCk3iPort();
      void form.ClearComDeviceStatusLater();
    }
  }
}

Form1.prototype.kitFunctionsCheckBox_EnabledChanged = function (this: Form1): void {
  // kitFunctionsCheckBox_EnabledChanged
  if (this.kitFunctionsCheckBox.Enabled === true) {
    this.kitOpenTrayMenuItem.Visible = true;
    this.kitCloseTrayMenuItem.Visible = true;
    this.kitHalfTrayMenuItem.Visible = true;
    this.kitPowerOnMenuItem.Visible = true;
    this.kitSeparatorMenuItem.Visible = true;
    this.kitPowerOffMenuItem.Visible = true;
    this.kitPowerCycleMenuItem.Visible = true;
  } else if (!this.kitFunctionsCheckBox.Enabled) {
    this.kitOpenTrayMenuItem.Visible = false;
    this.kitCloseTrayMenuItem.Visible = false;
    this.kitHalfTrayMenuItem.Visible = false;
    this.kitPowerOnMenuItem.Visible = false;
    this.kitSeparatorMenuItem.Visible = false;
    this.kitPowerOffMenuItem.Visible = false;
    this.kitPowerCycleMenuItem.Visible = false;
  }
};

Form1.prototype.ShowTrayPowerControls = async function (this: Form1): Promise<void> {
  // ShowTrayPowerControls
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  this.ck3iGroupBox.Visible = true;
  if ((await this.OpenCk3iPort()) === 1) {
    await this.EnableCk3i();
    await this.CloseCk3iPort();
  }
  const delay = readHalfTrayDelay(key);
  this.halfTrayDelayMenuItem.Text = delay + 'mS';
  key.Close();
};

// -----------------------------------------------------------------------------------------------------
// The kit menu, the CK3i buttons and the half-tray delay menu. A click starts the hook as an operation: it
// takes the drive, as the original's blocked the window. (kitFunctions... enables and the hooks follow.)

Form1.prototype.kitOpenTrayMenuItem_Click = async function (this: Form1): Promise<void> {
  // kitOpenTrayMenuItem_Click
  await this.runOperation(() => this.OpenTrayViaComDevice());
};

Form1.prototype.kitCloseTrayMenuItem_Click = async function (this: Form1): Promise<void> {
  // kitCloseTrayMenuItem_Click
  await this.runOperation(() => this.CloseTrayViaComDevice());
};

Form1.prototype.kitHalfTrayMenuItem_Click = async function (this: Form1): Promise<void> {
  // kitHalfTrayMenuItem_Click
  await this.runOperation(() => this.HalfTrayViaComDevice());
};

Form1.prototype.kitPowerOnMenuItem_Click = async function (this: Form1): Promise<void> {
  // kitPowerOnMenuItem_Click
  await this.runOperation(() => this.PowerOnViaComDevice());
};

Form1.prototype.kitPowerOffMenuItem_Click = async function (this: Form1): Promise<void> {
  // kitPowerOffMenuItem_Click
  await this.runOperation(() => this.PowerOffViaComDevice());
};

Form1.prototype.kitPowerCycleMenuItem_Click = async function (this: Form1): Promise<void> {
  // kitPowerCycleMenuItem_Click
  await this.runOperation(() => this.PowerCycleViaComDevice());
};

Form1.prototype.ck3iPowerOnButton_Click = async function (this: Form1): Promise<void> {
  // ck3iPowerOnButton_Click
  await this.runOperation(() => this.PowerOnViaComDevice());
};

Form1.prototype.ck3iPowerOffButton_Click = async function (this: Form1): Promise<void> {
  // ck3iPowerOffButton_Click
  await this.runOperation(() => this.PowerOffViaComDevice());
};

Form1.prototype.ck3iPowerCycleButton_Click = async function (this: Form1): Promise<void> {
  // ck3iPowerCycleButton_Click
  await this.runOperation(() => this.PowerCycleViaComDevice());
};

Form1.prototype.ck3iOpenTrayButton_Click = async function (this: Form1): Promise<void> {
  // ck3iOpenTrayButton_Click
  await this.runOperation(() => this.OpenTrayViaComDevice());
};

Form1.prototype.ck3iCloseTrayButton_Click = async function (this: Form1): Promise<void> {
  // ck3iCloseTrayButton_Click
  await this.runOperation(() => this.CloseTrayViaComDevice());
};

Form1.prototype.ck3iHalfTrayButton_Click = async function (this: Form1): Promise<void> {
  // ck3iHalfTrayButton_Click
  await this.runOperation(() => this.HalfTrayViaComDevice());
};

Form1.prototype.halfTrayDelayUpMenuItem_Click = function (this: Form1): void {
  // halfTrayDelayUpMenuItem_Click
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  let delay = readHalfTrayDelay(key);
  delay = String(convertToInt(delay) + 50);
  key.SetValue('HalfTrayDelay', delay);
  this.halfTrayDelayMenuItem.Text = delay + 'mS';
};

Form1.prototype.halfTrayDelayDownMenuItem_Click = function (this: Form1): void {
  // halfTrayDelayDownMenuItem_Click
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  let delay = readHalfTrayDelay(key);
  delay = String(convertToInt(delay) - 50);
  key.SetValue('HalfTrayDelay', delay);
  this.halfTrayDelayMenuItem.Text = delay + 'mS';
};

// -----------------------------------------------------------------------------------------------------
// The hooks the drive flows call. Each returns 0 with kit functions off or no kit selected. The Xtractor 2
// (type 8: SendXt2Command) has its branch first in each in the original: phase 10.

Form1.prototype.OpenTrayViaComDevice = async function (this: Form1): Promise<number> {
  // OpenTrayViaComDevice
  const type = selectedType(this);
  // Phase 10: the Xtractor 2 (type 8).
  if (type === 6 && kitChecked(this)) {
    await this.SendCk3cpDriveCommand(1);
    return 1;
  }
  if (type === 9 && kitChecked(this)) {
    await this.OpenCk3iPort();
    await this.OpenTrayViaCk3i();
    await this.CloseCk3iPort();
    return 1;
  }
  return 0;
};

Form1.prototype.CloseTrayViaComDevice = async function (this: Form1): Promise<number> {
  // CloseTrayViaComDevice
  const type = selectedType(this);
  // Phase 10: the Xtractor 2 (type 8).
  if (type === 6 && kitChecked(this)) {
    await this.SendCk3cpDriveCommand(2);
    return 1;
  }
  if (type === 9 && kitChecked(this)) {
    await this.OpenCk3iPort();
    await this.CloseTrayViaCk3i();
    await this.CloseCk3iPort();
    return 1;
  }
  return 0;
};

Form1.prototype.HalfTrayViaComDevice = async function (this: Form1): Promise<number> {
  // HalfTrayViaComDevice
  const type = selectedType(this);
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  const delay = readHalfTrayDelay(key);
  // Phase 10: the Xtractor 2 (type 8).
  if (type === 6 && kitChecked(this)) {
    await this.SendCk3cpDriveCommand(1);
    await sleep(convertToInt(delay));
    await this.SendCk3cpDriveCommand(0x0a);
    await sleep(250);
    await this.SendCk3cpDriveCommand(0x0b);
    return 1;
  }
  if (type === 9 && kitChecked(this)) {
    await this.OpenCk3iPort();
    await this.OpenTrayViaCk3i();
    await sleep(convertToInt(delay));
    await this.PowerOffViaCk3i();
    await sleep(250);
    await this.PowerOnViaCk3i();
    await this.CloseCk3iPort();
    return 1;
  }
  return 0;
};

Form1.prototype.PowerOnViaComDevice = async function (this: Form1): Promise<number> {
  // PowerOnViaComDevice
  const type = selectedType(this);
  // Phase 10: the Xtractor 2 (type 8).
  if (type === 6 && kitChecked(this)) {
    await this.SendCk3cpDriveCommand(0x0b);
    return 1;
  }
  if (type === 9 && kitChecked(this)) {
    await this.OpenCk3iPort();
    await this.PowerOnViaCk3i();
    await this.CloseCk3iPort();
    return 1;
  }
  return 0;
};

Form1.prototype.PowerOffViaComDevice = async function (this: Form1): Promise<number> {
  // PowerOffViaComDevice
  const type = selectedType(this);
  // Phase 10: the Xtractor 2 (type 8).
  if (type === 6 && kitChecked(this)) {
    await this.SendCk3cpDriveCommand(0x0a);
    return 1;
  }
  if (type === 9 && kitChecked(this)) {
    await this.OpenCk3iPort();
    await this.PowerOffViaCk3i();
    await this.CloseCk3iPort();
    return 1;
  }
  return 0;
};

Form1.prototype.PowerCycleViaComDevice = async function (this: Form1): Promise<number> {
  // PowerCycleViaComDevice
  const type = selectedType(this);
  // Phase 10: the Xtractor 2 (type 8).
  if (type === 6 && kitChecked(this)) {
    await this.SendCk3cpDriveCommand(0x0a);
    await sleep(250);
    await this.SendCk3cpDriveCommand(0x0b);
    return 1;
  }
  if (type === 9 && kitChecked(this)) {
    await this.OpenCk3iPort();
    await this.PowerOffViaCk3i();
    await sleep(250);
    await this.PowerOnViaCk3i();
    await this.CloseCk3iPort();
    return 1;
  }
  return 0;
};

Form1.prototype.DelayedPowerOnViaComDevice = async function (this: Form1): Promise<void> {
  // DelayedPowerOnViaComDevice
  const type = selectedType(this);
  // Phase 10: the Xtractor 2 (type 8).
  if (type === 6 && kitChecked(this)) {
    await sleep(250);
    await this.SendCk3cpDriveCommand(0x0b);
  } else if (type === 9 && kitChecked(this)) {
    await this.OpenCk3iPort();
    await sleep(250);
    await this.PowerOnViaCk3i();
    await this.CloseCk3iPort();
  }
};

Form1.prototype.DelayedPowerCycleViaComDevice = async function (this: Form1): Promise<void> {
  // DelayedPowerCycleViaComDevice
  const type = selectedType(this);
  // Phase 10: the Xtractor 2 (type 8).
  if (type === 6 && kitChecked(this)) {
    await this.SendCk3cpDriveCommand(0x0a);
    await sleep(500);
    await this.SendCk3cpDriveCommand(0x0b);
  } else if (type === 9 && kitChecked(this)) {
    await sleep(250);
    await this.OpenCk3iPort();
    await this.PowerOffViaCk3i();
    await sleep(500);
    await this.PowerOnViaCk3i();
    await this.CloseCk3iPort();
  }
};

Form1.prototype.IsComDevicePowerControlEnabled = function (this: Form1): number {
  // IsComDevicePowerControlEnabled
  const type = selectedType(this);
  // Phase 10: the Xtractor 2 (type 8: 1).
  if (type === 6 && kitChecked(this)) return 1;
  if (type === 9 && kitChecked(this)) return 1;
  return 0;
};

// -----------------------------------------------------------------------------------------------------
// The CK3i: its GPIO pins through the PL2303's registers (usb/pl2303.ts)

Form1.prototype.OpenCk3iPort = async function (this: Form1): Promise<number> {
  // OpenCk3iPort: CreateFile on the COM port is opening the PL2303. A handle still open (an earlier open
  // that was never closed: the original leaks it) is closed first.
  const index = this.comPortComboBox.SelectedIndex;
  const entry = this.usbDeviceList[index];
  if (entry?.type === 9) {
    if (this.ck3iPortHandle) await this.ck3iPortHandle.close();
    const h = entry.device ? await Pl2303.open(entry.device) : null;
    if (h) {
      this.ck3iPortHandle = h;
      this.ck3iPortInvalid = false;
      // Whether Prolific's driver reruns the chip init at each open is unsettled (docs/PLAN.md, 3b.2).
      if (CK3I_INIT_ON_OPEN) await h.initChip();
    } else {
      this.ck3iPortHandle = null;
      this.ck3iPortInvalid = true;
    }
  }
  if (this.ck3iPortInvalid) {
    this.logTextBox.AppendText('Failed to open com port ' + (entry?.portName ?? '') + '\r\n');
    return 0;
  }
  return 1;
};

Form1.prototype.EnableCk3i = async function (this: Form1): Promise<void> {
  // EnableCk3i
  await PortioWrite54(this.ck3iPortHandle, 1);
  await this.PowerOnViaCk3i();
  await this.ClearCk3iGpio0();
};

Form1.prototype.DisableCk3i = async function (this: Form1): Promise<void> {
  // DisableCk3i
  await PortioWrite54(this.ck3iPortHandle, 0);
  await this.PowerOffViaCk3i();
  await this.SetCk3iGpio0();
};

Form1.prototype.CloseCk3iPort = async function (this: Form1): Promise<void> {
  // CloseCk3iPort
  const h = this.ck3iPortHandle;
  this.ck3iPortHandle = null;
  this.ck3iPortInvalid = false;
  if (h) await h.close();
};

// ClearCk3iGpio0, SetCk3iGpio0, PowerOnViaCk3i and PowerOffViaCk3i read register 0x0D (PortioQuery98) into a
// byte the original leaves uninitialised when the query fails: 0 here. A value above 3 is written back as read.

Form1.prototype.ClearCk3iGpio0 = async function (this: Form1): Promise<void> {
  // ClearCk3iGpio0
  const value: Ref = { value: 0 };
  await PortioQuery98(this.ck3iPortHandle, value);
  if (value.value === 0) value.value = 0;
  else if (value.value === 1) value.value = 0;
  else if (value.value === 2) value.value = 2;
  else if (value.value === 3) value.value = 2;
  await PortioWrite0C(this.ck3iPortHandle, value.value);
};

Form1.prototype.SetCk3iGpio0 = async function (this: Form1): Promise<void> {
  // SetCk3iGpio0
  const value: Ref = { value: 0 };
  await PortioQuery98(this.ck3iPortHandle, value);
  if (value.value === 0) value.value = 1;
  else if (value.value === 1) value.value = 1;
  else if (value.value === 2) value.value = 3;
  else if (value.value === 3) value.value = 3;
  await PortioWrite0C(this.ck3iPortHandle, value.value);
};

Form1.prototype.PowerOnViaCk3i = async function (this: Form1): Promise<void> {
  // PowerOnViaCk3i
  const value: Ref = { value: 0 };
  await PortioQuery98(this.ck3iPortHandle, value);
  if (value.value === 0) value.value = 0;
  else if (value.value === 1) value.value = 1;
  else if (value.value === 2) value.value = 0;
  else if (value.value === 3) value.value = 1;
  await PortioWrite0C(this.ck3iPortHandle, value.value);
};

Form1.prototype.PowerOffViaCk3i = async function (this: Form1): Promise<void> {
  // PowerOffViaCk3i
  const value: Ref = { value: 0 };
  await PortioQuery98(this.ck3iPortHandle, value);
  if (value.value === 0) value.value = 2;
  else if (value.value === 1) value.value = 3;
  else if (value.value === 2) value.value = 2;
  else if (value.value === 3) value.value = 3;
  await PortioWrite0C(this.ck3iPortHandle, value.value);
};

Form1.prototype.OpenTrayViaCk3i = async function (this: Form1): Promise<void> {
  // OpenTrayViaCk3i
  await PortioWrite5C(this.ck3iPortHandle, 1);
};

Form1.prototype.CloseTrayViaCk3i = async function (this: Form1): Promise<void> {
  // CloseTrayViaCk3i
  await PortioWrite5C(this.ck3iPortHandle, 0);
};

// -----------------------------------------------------------------------------------------------------
// The CK3 Pro ("CK3-CP"): the LCD controller's serial port, at 9600 baud 8N1

/**
 * Runs fn as the only reader of the LCD's bulk IN (not in the original). The button loop's waiting read and a
 * reply awaited from the LCD (firmware version, backlight, contrast) each take it in turn, so the loop can't
 * consume a reply. A button report fn's caller handles is handled after the lock is released.
 */
async function withCk3cpReadLock<T>(form: Form1, fn: () => Promise<T>): Promise<T> {
  const previous = form.ck3cpReadChain;
  let release: () => void = () => {};
  form.ck3cpReadChain = new Promise<void>((resolve) => (release = resolve));
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

/**
 * The request/reply the original does with ReadFile (issued first) and WriteFile: sends `request` and reads
 * 10 bytes of the reply, as the original's comm timeouts (20 ms + 20 ms a byte) allow 220 ms. A byte left
 * unread from before (a button report) is discarded first, which the original can't tell from the reply. An
 * absent reply is zeros, where the original's buffer is uninitialised.
 */
async function ck3cpRequestReply(form: Form1, request: Uint8Array): Promise<Uint8Array> {
  const report = new Uint8Array(10);
  const port = form.ck3cpPortHandle;
  if (!port) return report;
  return withCk3cpReadLock(form, async () => {
    await port.read(64, 0);
    await port.write(request);
    report.set((await port.read(10, 220)).subarray(0, 10));
    return report;
  });
}

/** A C string from a report: up to its first NUL, one character a byte. */
function cString(bytes: Uint8Array): string {
  let text = '';
  for (const b of bytes) {
    if (b === 0) break;
    text += String.fromCharCode(b);
  }
  return text;
}

Form1.prototype.ConnectCk3cp = async function (this: Form1): Promise<void> {
  // ConnectCk3cp
  this.ck3cpMenuLevel = 0;
  this.ck3cpMenuIndex = 1;
  this.ck3cpSubMenuIndex = 1;
  this.ck3cpDisplayThreadRunning = 0;
  this.ck3cpButtonThreadRunning = 0;
  // CreateFile on the port: the LCD controller found at startup under ck3cpPortName.
  const entry = this.usbDeviceList.find((p) => p.type === 7 && p.portName === this.ck3cpPortName);
  const handle = entry?.device ? await Pl2303.open(entry.device) : null;
  if (!handle) {
    this.ck3cpPortHandle = null;
    this.logTextBox.AppendText(this.ck3cpPortName + ': Not Available' + '\r\n');
    return;
  }
  this.ck3cpPortHandle = handle;
  // GetCommState, SetCommState: 9600 baud, 8 data bits, no parity, 1 stop bit. SetCommTimeouts (20 ms) has no
  // USB request: the reads and writes below have their own timeouts.
  await handle.setLineCoding(9600, 8, 0, 0);
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  const cont = key.GetValue('CK3CP_Cont');
  if (cont !== null) this.ck3cpContrast = cont;
  else {
    key.SetValue('CK3CP_Cont', '0');
    this.ck3cpContrast = '0';
  }
  const back = key.GetValue('CK3CP_Back');
  if (back !== null) this.ck3cpBacklight = back;
  else {
    key.SetValue('CK3CP_Back', '75');
    this.ck3cpBacklight = '75';
  }
  key.Close();
  await this.SetCk3cpBacklight(convertToInt(this.ck3cpBacklight));
  await this.SetCk3cpContrast(convertToInt(this.ck3cpContrast));
  this.ck3cpLine1 = LCD_TITLE_1;
  this.ck3cpLine2 = LCD_TITLE_2;
  // The two threads: async loops, ended by ck3cpStopLoops (DisconnectCk3cp).
  this.ck3cpStopLoops = false;
  this.ck3cpButtonTask = this.WatchCk3cpButtons().catch(reportError);
  this.ck3cpDisplayTask = this.RefreshCk3cpLcdLoop().catch(reportError);
};

Form1.prototype.DisconnectCk3cp = async function (this: Form1): Promise<void> {
  // DisconnectCk3cp
  await this.SetCk3cpMode(0x12);
  const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
  key.SetValue('CK3CP_Cont', this.ck3cpContrast);
  key.SetValue('CK3CP_Back', this.ck3cpBacklight);
  key.Close();
  this.ck3cpLine1 = '';
  this.ck3cpLine2 = '';
  this.ck3cpLine1 = ' XECUTER CK3-CP ';
  await sleep(400);
  // while (ck3cpDisplayThreadRunning == 1): the display loop ends itself once it has written that line.
  await this.ck3cpDisplayTask;
  // while (ck3cpButtonThreadRunning == 1) SetCommMask(EV_BREAK): the button loop is told to end.
  this.ck3cpStopLoops = true;
  await this.ck3cpButtonTask;
  await sleep(400);
  // Thread.Abort is dropped: both loops have ended.
  const handle = this.ck3cpPortHandle;
  this.ck3cpPortHandle = null;
  if (handle) await handle.close();
};

Form1.prototype.WriteCk3cpLcdText = async function (this: Form1): Promise<void> {
  // WriteCk3cpLcdText
  const port = this.ck3cpPortHandle;
  if (!port) return;
  const report = new Uint8Array(36).fill(0x20);
  report[0] = 0xfe;
  report[1] = 0;
  report[18] = 0xff;
  report[19] = 0xc0;
  // memcpy(report + 2, name1, strlen(name1)) and (report + 20, name2, ...): a longer line runs on into the
  // next bytes, as in the original (past the end of the report it would overwrite the stack: cut here).
  const put = (at: number, text: string): void => {
    for (let i = 0; i < text.length && at + i < report.length; i++)
      report[at + i] = text.charCodeAt(i) & 0xff;
  };
  put(2, this.ck3cpLine1);
  put(20, this.ck3cpLine2);
  await port.write(report);
};

Form1.prototype.ReadCk3cpButtons = async function (this: Form1, initial?: Uint8Array): Promise<number> {
  // ReadCk3cpButtons: ReadFile of 10 bytes. `initial` is the report WatchCk3cpButtons's wait already read (the
  // original's wait, WaitCommEvent, leaves the byte to be read here); a button the original's request/reply
  // buffer holds uninitialised when nothing arrives is zeros.
  let report = initial;
  if (!report) {
    const port = this.ck3cpPortHandle;
    report = port ? await withCk3cpReadLock(this, () => port.read(10, 220)) : new Uint8Array(0);
  }
  const bits = report[0] ?? 0;
  if (bits & 1) {
    await this.HandleCk3cpMenuButton(3);
    return 1;
  }
  if (bits & 2) {
    await this.HandleCk3cpMenuButton(4);
    return 1;
  }
  if (bits & 4) {
    await this.HandleCk3cpMenuButton(1);
    return 1;
  }
  if (bits & 8) {
    await this.HandleCk3cpMenuButton(2);
    return 1;
  }
  return 0;
};

Form1.prototype.AckCk3cpButtons = async function (this: Form1): Promise<void> {
  // AckCk3cpButtons
  await this.ck3cpPortHandle?.write(Uint8Array.of(0xfe, 0x0a));
};

Form1.prototype.ShowCk3cpFirmwareVersion = async function (this: Form1): Promise<void> {
  // ShowCk3cpFirmwareVersion: the reply to FE 05. (The original starts the read before the write and leaves the
  // button thread to race it; here the button loop waits: ck3cpRequestReply.)
  const report = await ck3cpRequestReply(this, Uint8Array.of(0xfe, 5));
  this.ck3cpLine1 = '' + cString(report);
  this.ck3cpLine2 = '';
};

Form1.prototype.ReadCk3cpBacklight = async function (this: Form1): Promise<void> {
  // ReadCk3cpBacklight: the reply to FE 04 (nothing calls it in the original).
  const report = await ck3cpRequestReply(this, Uint8Array.of(0xfe, 4));
  this.ck3cpBacklight = '' + String(sc(report[0]));
};

Form1.prototype.ReadCk3cpContrast = async function (this: Form1): Promise<void> {
  // ReadCk3cpContrast: the reply to FE 03 (nothing calls it in the original).
  const report = await ck3cpRequestReply(this, Uint8Array.of(0xfe, 3));
  this.ck3cpContrast = '' + String(sc(report[0]));
};

Form1.prototype.SetCk3cpBacklight = async function (this: Form1, value: number): Promise<void> {
  // SetCk3cpBacklight
  await this.ck3cpPortHandle?.write(Uint8Array.of(0xfe, 2, value & 0xff));
};

Form1.prototype.SetCk3cpContrast = async function (this: Form1, value: number): Promise<void> {
  // SetCk3cpContrast
  await this.ck3cpPortHandle?.write(Uint8Array.of(0xfe, 1, value & 0xff));
};

Form1.prototype.WatchCk3cpButtons = async function (this: Form1): Promise<void> {
  // WatchCk3cpButtons: the thread, as a loop. SetCommMask(EV_RXCHAR) is dropped, and WaitCommEvent is a read
  // of up to 10 bytes with a 200 ms timeout (so the loop can end); what it reads is the first report.
  const port = this.ck3cpPortHandle;
  if (!port) return;
  while (!this.ck3cpStopLoops && !port.closed) {
    const first = await withCk3cpReadLock(this, () => port.read(10, 200));
    if (this.ck3cpStopLoops) break;
    // EV_BREAK (the original's way out) is ck3cpStopLoops.
    if (first.length > 0) {
      let initial: Uint8Array | undefined = first;
      while ((await this.ReadCk3cpButtons(initial)) === 1) {
        initial = undefined;
        await sleep(200);
        await this.AckCk3cpButtons();
      }
    }
    await sleep(200);
  }
};

Form1.prototype.RestoreCk3cpLcdTitleLater = async function (this: Form1): Promise<void> {
  // RestoreCk3cpLcdTitleLater
  const name = this.ck3cpLine1;
  await sleep(1500);
  if (name === this.ck3cpLine1) {
    this.ck3cpLine1 = LCD_TITLE_1;
    this.ck3cpLine2 = LCD_TITLE_2;
  }
};

Form1.prototype.RefreshCk3cpLcdLoop = async function (this: Form1): Promise<void> {
  // RefreshCk3cpLcdLoop: the thread, as a loop (it also ends when ck3cpStopLoops is set).
  this.ck3cpDisplayThreadRunning = 1;
  while (!this.ck3cpStopLoops) {
    await sleep(200);
    if (' XECUTER CK3-CP ' === this.ck3cpLine1) {
      await this.WriteCk3cpLcdText();
      await sleep(200);
      this.ck3cpDisplayThreadRunning = 0;
      return;
    }
    if (this.ck3cpLine1 !== this.ck3cpShownLine1 || this.ck3cpLine2 !== this.ck3cpShownLine2) {
      await this.WriteCk3cpLcdText();
      this.ck3cpShownLine1 = this.ck3cpLine1;
      this.ck3cpShownLine2 = this.ck3cpLine2;
    }
  }
  this.ck3cpDisplayThreadRunning = 0;
};

Form1.prototype.SendCk3cpDriveCommand = async function (this: Form1, cmd: number): Promise<void> {
  // SendCk3cpDriveCommand
  const report = Uint8Array.of(0xfe, 0, 0);
  await this.AckCk3cpButtons();
  if (cmd === 1) {
    this.kitStatusLabel.Text = 'CK3-CP: Opening';
    await Application.DoEvents();
    report[1] = 7;
    report[2] = 4;
  } else if (cmd === 2) {
    this.kitStatusLabel.Text = 'CK3-CP: Closing';
    await Application.DoEvents();
    report[1] = 6;
    report[2] = 4;
  } else if (cmd === 0x0a) {
    this.kitStatusLabel.Text = 'CK3-CP: Power Off';
    await Application.DoEvents();
    report[1] = 6;
    report[2] = 3;
  } else if (cmd === 0x0b) {
    this.kitStatusLabel.Text = 'CK3-CP: Power On';
    await Application.DoEvents();
    report[1] = 7;
    report[2] = 3;
  } else return;
  await this.ck3cpPortHandle?.write(report);
  void this.ClearComDeviceStatusLater();
};

Form1.prototype.SetCk3cpMode = async function (this: Form1, mode: number): Promise<void> {
  // SetCk3cpMode
  const report = Uint8Array.of(0xfe, 0x0b);
  if (mode === 0x11) {
    report[1] = 0x0b;
    this.kitStatusLabel.Text = 'CK3-CP: Software Mode';
    await Application.DoEvents();
  } else if (mode === 0x12) {
    report[1] = 0x0c;
    this.kitStatusLabel.Text = 'CK3-CP: Manual mode';
    await Application.DoEvents();
  } else return;
  await this.ck3cpPortHandle?.write(report);
  void this.ClearComDeviceStatusLater();
};

Form1.prototype.HandleCk3cpMenuButton = async function (this: Form1, button: number): Promise<void> {
  // HandleCk3cpMenuButton: button 1 is Quit (back), 2 OK (in), 3 up, 4 down.
  let level: number;
  const mtkFlash = 'MTK-Flash';
  const benqUnlock = 'Benq-UnLock';
  const sammyUnlock = 'Sammy-UnLock';
  const liteonErase = 'LiteOn-Erase';
  const introDevId = 'Intro-DevID';
  const badFlash = 'Bad-Flash';
  const outro = 'Outro';
  const dvdKey32 = 'DVD-Key32';
  const dvdKey = 'DVD-Key';
  const lo83Info = 'LO83info';
  const dummyIx = 'dummy <- iX';
  const dummyDb = 'dummy <- DB';
  const hitachi = 'Hitachi';
  const modeB = 'Mode-B';
  const unlock79 = '79 Unlock';
  const restore = 'Restore';
  const flashIx = 'Flash-IX';
  const ck3Cp = 'CK3-CP';
  const backlight = 'Backlight';
  const contrast = 'Contrast';
  const fwVer = 'F/w Ver';
  const openTray = 'Open Tray';
  const closeTray = 'Close Tray';
  const halfTray = 'Half Tray';
  const powerOn = 'Power On';
  const powerOff = 'Power Off';
  const powerCycle = 'Power Cycle';
  // A menu entry that starts a drive operation: the original runs it here, on the button thread, then goes back
  // to the title. Here it goes through runOperation, awaited so the title waits for it as it did; those of later
  // phases are a comment naming each. The menu goes back to the top either way.
  const backToTitle = async (): Promise<void> => {
    this.ck3cpMenuLevel = 0;
    this.ck3cpMenuIndex = 1;
    this.ck3cpSubMenuIndex = 1;
    await this.RestoreCk3cpLcdTitleLater();
  };
  if (button === 1) this.ck3cpMenuLevel--;
  else if (button === 2) this.ck3cpMenuLevel++;
  else if (button === 3) {
    if (this.ck3cpMenuLevel === 1) this.ck3cpMenuIndex--;
    else if (this.ck3cpMenuLevel === 2) this.ck3cpSubMenuIndex--;
    else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 4 && this.ck3cpSubMenuIndex === 1) {
      level = convertToInt(this.ck3cpBacklight);
      level--;
      if (level < 0) level = 0;
      this.ck3cpBacklight = String(level);
      await this.SetCk3cpBacklight(level);
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 4 && this.ck3cpSubMenuIndex === 2) {
      level = convertToInt(this.ck3cpContrast);
      level--;
      if (level < 0) level = 0;
      this.ck3cpContrast = String(level);
      await this.SetCk3cpContrast(level);
    }
  } else if (button === 4) {
    if (this.ck3cpMenuLevel === 1) this.ck3cpMenuIndex++;
    else if (this.ck3cpMenuLevel === 2) this.ck3cpSubMenuIndex++;
    else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 1 && this.ck3cpSubMenuIndex === 1) {
      // The menu's thread ran it at once; here it waits its turn as an operation, as a button's click does.
      await this.runOperation(() => this.UnlockBenqDrive());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 1 && this.ck3cpSubMenuIndex === 2) {
      // The menu's thread ran it at once; here it waits its turn as an operation, as a button's click does.
      await this.runOperation(() => this.UnlockSamsungDrive());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 1 && this.ck3cpSubMenuIndex === 3) {
      // The menu's thread ran it at once; here it waits its turn as an operation, as a button's click does.
      await this.runOperation(() => this.SendLiteOnErase());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 1 && this.ck3cpSubMenuIndex === 4) {
      await this.runOperation(() => this.SendBasicVendorIntro());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 1 && this.ck3cpSubMenuIndex === 5) {
      this.ck3cpMenuLevel = 0;
      this.ck3cpMenuIndex = 1;
      this.ck3cpSubMenuIndex = 1;
      // The original sends the text "DoBadFlash" to its hidden "EasyToFindSource" box (the single-instance
      // hand-off, dropped: docs/PLAN.md, decision 8), whose TextChanged runs SendVendorIntroAndDeviceId on the
      // window's thread and only then lets SendMessage return. Here that call is made directly, as an operation.
      await this.runOperation(() => this.SendVendorIntroAndDeviceId());
      await this.RestoreCk3cpLcdTitleLater();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 1 && this.ck3cpSubMenuIndex === 6) {
      await this.runOperation(() => this.SendVendorOutro());
      this.ck3cpMenuLevel = 0;
      this.ck3cpMenuIndex = 1;
      this.ck3cpSubMenuIndex = 1;
      this.ck3cpLine1 = this.keyDriveVendorLabel.Text + ' ' + this.keyDriveRevLabel.Text;
      this.ck3cpLine2 = this.keyDriveModelLabel.Text;
      await this.RestoreCk3cpLcdTitleLater();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 2 && this.ck3cpSubMenuIndex === 1) {
      await this.runOperation(() => this.ExtractDvdKey32Files());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 2 && this.ck3cpSubMenuIndex === 2) {
      await this.runOperation(() => this.RunLo83InfoExtraction());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 2 && this.ck3cpSubMenuIndex === 3) {
      await this.runOperation(() => this.CreateDummyFromIxtreme());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 2 && this.ck3cpSubMenuIndex === 4) {
      await this.runOperation(() => this.CreateDummyFromKeyDb());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 3 && this.ck3cpSubMenuIndex === 1) {
      await this.runOperation(() => this.SendModeBAndRescan());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 3 && this.ck3cpSubMenuIndex === 2) {
      await this.runOperation(() => this.RunUnlock79());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 3 && this.ck3cpSubMenuIndex === 3) {
      this.restoreFirmwareRadioButton.Checked = true;
      await this.runOperation(() => this.RunHitachiOperation());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 3 && this.ck3cpSubMenuIndex === 4) {
      this.flashLtPlusRadioButton.Checked = true;
      await this.runOperation(() => this.RunHitachiOperation());
      await backToTitle();
      return;
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 4 && this.ck3cpSubMenuIndex === 1) {
      level = convertToInt(this.ck3cpBacklight);
      level++;
      if (level > 100) level = 100;
      this.ck3cpBacklight = String(level);
      await this.SetCk3cpBacklight(level);
    } else if (this.ck3cpMenuLevel === 3 && this.ck3cpMenuIndex === 4 && this.ck3cpSubMenuIndex === 2) {
      level = convertToInt(this.ck3cpContrast);
      level++;
      if (level > 100) level = 100;
      this.ck3cpContrast = String(level);
      await this.SetCk3cpContrast(level);
    }
  }
  if (this.ck3cpMenuLevel < 1) {
    this.ck3cpMenuLevel = 0;
    this.ck3cpMenuIndex = 1;
    this.ck3cpSubMenuIndex = 1;
  }
  if (this.ck3cpMenuLevel > 3) this.ck3cpMenuLevel = 3;
  if (this.ck3cpMenuLevel === 1) {
    if (this.ck3cpMenuIndex < 1) this.ck3cpMenuIndex = 4;
    else if (this.ck3cpMenuIndex > 4) this.ck3cpMenuIndex = 1;
    this.ck3cpSubMenuIndex = 1;
  }
  if (this.ck3cpMenuLevel === 2) {
    if (this.ck3cpMenuIndex === 1) {
      if (this.ck3cpSubMenuIndex < 1) this.ck3cpSubMenuIndex = 6;
      else if (this.ck3cpSubMenuIndex > 6) this.ck3cpSubMenuIndex = 1;
    }
    if (this.ck3cpMenuIndex === 2) {
      if (this.ck3cpSubMenuIndex < 1) this.ck3cpSubMenuIndex = 4;
      else if (this.ck3cpSubMenuIndex > 4) this.ck3cpSubMenuIndex = 1;
    }
    if (this.ck3cpMenuIndex === 3) {
      if (this.ck3cpSubMenuIndex < 1) this.ck3cpSubMenuIndex = 4;
      else if (this.ck3cpSubMenuIndex > 4) this.ck3cpSubMenuIndex = 1;
    }
    if (this.ck3cpMenuIndex === 4) {
      if (this.ck3cpSubMenuIndex < 1) this.ck3cpSubMenuIndex = 9;
      else if (this.ck3cpSubMenuIndex > 9) this.ck3cpSubMenuIndex = 1;
    }
  }
  if (this.ck3cpMenuLevel === 0) {
    this.ck3cpLine1 = LCD_TITLE_1;
    this.ck3cpLine2 = LCD_TITLE_2;
  } else if (this.ck3cpMenuLevel === 1) {
    if (this.ck3cpMenuIndex === 1) {
      this.ck3cpLine1 = '1.' + mtkFlash;
      this.ck3cpLine2 = '';
    } else if (this.ck3cpMenuIndex === 2) {
      this.ck3cpLine1 = '2.' + dvdKey32;
      this.ck3cpLine2 = '';
    } else if (this.ck3cpMenuIndex === 3) {
      this.ck3cpLine1 = '3.' + hitachi;
      this.ck3cpLine2 = '';
    } else if (this.ck3cpMenuIndex === 4) {
      this.ck3cpLine1 = '4.' + ck3Cp;
      this.ck3cpLine2 = '';
    }
  } else if (this.ck3cpMenuLevel === 2) {
    if (this.ck3cpMenuIndex === 1) {
      if (this.ck3cpSubMenuIndex === 1) {
        this.ck3cpLine1 = '1.' + mtkFlash;
        this.ck3cpLine2 = ' 1.' + benqUnlock;
      }
      if (this.ck3cpSubMenuIndex === 2) {
        this.ck3cpLine1 = '1.' + mtkFlash;
        this.ck3cpLine2 = ' 2.' + sammyUnlock;
      }
      if (this.ck3cpSubMenuIndex === 3) {
        this.ck3cpLine1 = '1.' + mtkFlash;
        this.ck3cpLine2 = ' 3.' + liteonErase;
      }
      if (this.ck3cpSubMenuIndex === 4) {
        this.ck3cpLine1 = '1.' + mtkFlash;
        this.ck3cpLine2 = ' 4.' + introDevId;
      }
      if (this.ck3cpSubMenuIndex === 5) {
        this.ck3cpLine1 = '1.' + mtkFlash;
        this.ck3cpLine2 = ' 5.' + badFlash;
      }
      if (this.ck3cpSubMenuIndex === 6) {
        this.ck3cpLine1 = '1.' + mtkFlash;
        this.ck3cpLine2 = ' 6.' + outro;
      }
      this.mainTabControl.SelectedTab = this.Benq;
    } else if (this.ck3cpMenuIndex === 2) {
      if (this.ck3cpSubMenuIndex === 1) {
        this.ck3cpLine1 = '2.' + dvdKey32;
        this.ck3cpLine2 = ' 1.' + dvdKey;
      }
      if (this.ck3cpSubMenuIndex === 2) {
        this.ck3cpLine1 = '2.' + dvdKey32;
        this.ck3cpLine2 = ' 2.' + lo83Info;
      }
      if (this.ck3cpSubMenuIndex === 3) {
        this.ck3cpLine1 = '2.' + dvdKey32;
        this.ck3cpLine2 = ' 3.' + dummyIx;
      }
      if (this.ck3cpSubMenuIndex === 4) {
        this.ck3cpLine1 = '2.' + dvdKey32;
        this.ck3cpLine2 = ' 4.' + dummyDb;
      }
      this.mainTabControl.SelectedTab = this.DVDKey32;
    } else if (this.ck3cpMenuIndex === 3) {
      if (this.ck3cpSubMenuIndex === 1) {
        this.ck3cpLine1 = '3.' + hitachi;
        this.ck3cpLine2 = ' 1.' + modeB;
      }
      if (this.ck3cpSubMenuIndex === 2) {
        this.ck3cpLine1 = '3.' + hitachi;
        this.ck3cpLine2 = ' 2.' + unlock79;
      }
      if (this.ck3cpSubMenuIndex === 3) {
        this.ck3cpLine1 = '3.' + hitachi;
        this.ck3cpLine2 = ' 3.' + restore;
      }
      if (this.ck3cpSubMenuIndex === 4) {
        this.ck3cpLine1 = '3.' + hitachi;
        this.ck3cpLine2 = ' 4.' + flashIx;
      }
      this.mainTabControl.SelectedTab = this.Hitachi;
    } else if (this.ck3cpMenuIndex === 4) {
      if (this.ck3cpSubMenuIndex === 1) {
        this.ck3cpLine1 = '4.' + ck3Cp;
        this.ck3cpLine2 = ' 1.' + backlight;
      }
      if (this.ck3cpSubMenuIndex === 2) {
        this.ck3cpLine1 = '4.' + ck3Cp;
        this.ck3cpLine2 = ' 2.' + contrast;
      }
      if (this.ck3cpSubMenuIndex === 3) {
        this.ck3cpLine1 = '4.' + ck3Cp;
        this.ck3cpLine2 = ' 3.' + fwVer;
      }
      if (this.ck3cpSubMenuIndex === 4) {
        this.ck3cpLine1 = '4.' + ck3Cp;
        this.ck3cpLine2 = ' 4.' + openTray;
      }
      if (this.ck3cpSubMenuIndex === 5) {
        this.ck3cpLine1 = '4.' + ck3Cp;
        this.ck3cpLine2 = ' 5.' + closeTray;
      }
      if (this.ck3cpSubMenuIndex === 6) {
        this.ck3cpLine1 = '4.' + ck3Cp;
        this.ck3cpLine2 = ' 6.' + halfTray;
      }
      if (this.ck3cpSubMenuIndex === 7) {
        this.ck3cpLine1 = '4.' + ck3Cp;
        this.ck3cpLine2 = ' 7.' + powerOn;
      }
      if (this.ck3cpSubMenuIndex === 8) {
        this.ck3cpLine1 = '4.' + ck3Cp;
        this.ck3cpLine2 = ' 8.' + powerOff;
      }
      if (this.ck3cpSubMenuIndex === 9) {
        this.ck3cpLine1 = '4.' + ck3Cp;
        this.ck3cpLine2 = ' 9.' + powerCycle;
      }
      this.mainTabControl.SelectedTab = this.Firmtools;
    }
  } else if (this.ck3cpMenuLevel === 3) {
    const quitOk = ' ^ Quit    OK > ';
    if (this.ck3cpMenuIndex === 1) {
      if (this.ck3cpSubMenuIndex === 1) {
        this.ck3cpLine1 = ' 1.' + benqUnlock;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 2) {
        this.ck3cpLine1 = ' 2.' + sammyUnlock;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 3) {
        this.ck3cpLine1 = ' 3.' + liteonErase;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 4) {
        this.ck3cpLine1 = ' 4.' + introDevId;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 5) {
        this.ck3cpLine1 = ' 5.' + badFlash;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 6) {
        this.ck3cpLine1 = ' 6.' + outro;
        this.ck3cpLine2 = quitOk;
      }
    } else if (this.ck3cpMenuIndex === 2) {
      if (this.ck3cpSubMenuIndex === 1) {
        this.ck3cpLine1 = ' 1.' + dvdKey;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 2) {
        this.ck3cpLine1 = ' 2.' + lo83Info;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 3) {
        this.ck3cpLine1 = ' 3.' + dummyIx;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 4) {
        this.ck3cpLine1 = ' 4.' + dummyDb;
        this.ck3cpLine2 = quitOk;
      }
    } else if (this.ck3cpMenuIndex === 3) {
      if (this.ck3cpSubMenuIndex === 1) {
        this.ck3cpLine1 = ' 1.' + modeB;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 2) {
        this.ck3cpLine1 = ' 2.' + unlock79;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 3) {
        this.ck3cpLine1 = ' 3.' + restore;
        this.ck3cpLine2 = quitOk;
      }
      if (this.ck3cpSubMenuIndex === 4) {
        this.ck3cpLine1 = ' 4.' + flashIx;
        this.ck3cpLine2 = quitOk;
      }
    } else if (this.ck3cpMenuIndex === 4) {
      if (this.ck3cpSubMenuIndex === 1) {
        this.ck3cpLine1 = ' 1.' + backlight;
        if (convertToInt(this.ck3cpBacklight) === 100) this.ck3cpLine2 = '<<<   100    >>>';
        else if (convertToInt(this.ck3cpBacklight) < 10)
          this.ck3cpLine2 = '<<<     ' + this.ck3cpBacklight + '    >>>';
        else this.ck3cpLine2 = '<<<    ' + this.ck3cpBacklight + '    >>>';
      }
      if (this.ck3cpSubMenuIndex === 2) {
        this.ck3cpLine1 = ' 2.' + contrast;
        if (convertToInt(this.ck3cpContrast) === 100) this.ck3cpLine2 = '<<<   100    >>>';
        else if (convertToInt(this.ck3cpContrast) < 10)
          this.ck3cpLine2 = '<<<     ' + this.ck3cpContrast + '    >>>';
        else this.ck3cpLine2 = '<<<    ' + this.ck3cpContrast + '    >>>';
      }
      if (this.ck3cpSubMenuIndex === 3) await this.ShowCk3cpFirmwareVersion();
      if (this.ck3cpSubMenuIndex === 4) {
        this.ck3cpLine1 = ' 4.' + openTray;
        this.ck3cpLine2 = '  Opening';
        await this.SendCk3cpDriveCommand(1);
      }
      if (this.ck3cpSubMenuIndex === 5) {
        this.ck3cpLine1 = ' 5.' + closeTray;
        this.ck3cpLine2 = '  Closing';
        await this.SendCk3cpDriveCommand(2);
      }
      if (this.ck3cpSubMenuIndex === 6) {
        this.ck3cpLine1 = ' 5.' + halfTray;
        const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
        const delay = readHalfTrayDelay(key);
        this.ck3cpLine2 = '  Opening';
        await this.SendCk3cpDriveCommand(1);
        await sleep(convertToInt(delay));
        this.ck3cpLine2 = '  Power Off';
        await this.SendCk3cpDriveCommand(0x0a);
        await sleep(250);
        this.ck3cpLine2 = '  Power On';
        await this.SendCk3cpDriveCommand(0x0b);
      }
      if (this.ck3cpSubMenuIndex === 7) {
        this.ck3cpLine1 = ' 5.' + powerOn;
        this.ck3cpLine2 = '  Power On';
        await this.SendCk3cpDriveCommand(0x0b);
      }
      if (this.ck3cpSubMenuIndex === 8) {
        this.ck3cpLine1 = ' 5.' + powerOff;
        this.ck3cpLine2 = '  Power Off';
        await this.SendCk3cpDriveCommand(0x0a);
      }
      if (this.ck3cpSubMenuIndex === 9) {
        this.ck3cpLine1 = ' 5.' + powerCycle;
        this.ck3cpLine2 = '  Power Off';
        await this.SendCk3cpDriveCommand(0x0a);
        await sleep(250);
        this.ck3cpLine2 = '  Power On';
        await this.SendCk3cpDriveCommand(0x0b);
      }
    }
  }
};
