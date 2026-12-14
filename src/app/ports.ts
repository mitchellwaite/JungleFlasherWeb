// Form1's X360USB PRO and Bad Ass (Form1.cpp's DetectX360UsbPro ... SendX360UsbCommand over the libusb shim),
// the I/O port list (EnumerateIoPorts, ApplySelectedPort, the three combo boxes and Refresh buttons), WndProc's
// device-change part, and the Enable/Disable button helpers. Methods are added to Form1 (form1.ts) by module
// augmentation, so they keep `this.` and read like their source.
//
// Not ported, because nothing calls them: WriteX360UsbReg16 and ReadX360UsbReg16.
//
// Dropped throughout: the CBT hook that centres a message box on the main window (MessageBox centres itself).

import { usbState } from '../ata/ata';
import {
  Application,
  CheckState,
  DialogResult,
  MessageBoxButtons,
  MessageBoxIcon,
  reportError,
} from '../forms/core';
import { MessageBox } from '../forms/messagebox';
import { sleep } from '../time';
import {
  usbBackend,
  X360USB_BAD_ASS_PRODUCT_ID,
  X360USB_FILTERS,
  X360USB_PRO_PRODUCT_ID,
  X360USB_VENDOR_ID,
} from '../usb/device';
import {
  usb_bulk_read,
  usb_bulk_write,
  usb_claim_interface,
  usb_close,
  usb_get_devices,
  usb_open,
  usb_release_interface,
  usb_set_configuration,
  withUsbLock,
} from '../usb/libusb';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';

export { AtaChannelInfo };

declare module './form1' {
  // Merging the methods in below is the point of this file (docs/PLAN.md, "Architecture").
  interface Form1 {
    DetectX360UsbPro(): Promise<number>;
    DetectX360UsbBadAss(): Promise<number>;
    LogX360UsbProVersion(): Promise<void>;
    LogX360UsbBadAssVersion(): Promise<void>;
    ReadX360UsbProVersion(): Promise<void>;
    ReadX360UsbBadAssVersion(): Promise<void>;
    TransferX360UsbPacket(out: Uint8Array, outLen: number, in_: Uint8Array, inLen: number): Promise<number>;
    TransferX360UsbBadAssPacket(
      out: Uint8Array,
      outLen: number,
      in_: Uint8Array,
      inLen: number,
    ): Promise<number>;
    OpenX360UsbPro(): Promise<number>;
    OpenX360UsbBadAss(): Promise<number>;
    CloseX360UsbPro(): Promise<number>;
    CloseX360UsbBadAss(): Promise<number>;
    SendX360UsbCommand(command: number): Promise<number>;
    WndProc(): Promise<void>;
    keyNonIdePortsCheckBox_CheckedChanged(): void;
    keyViaPortsOnlyCheckBox_CheckedChanged(): void;
    keyUsbOnlyCheckBox_CheckedChanged(): void;
    mtkUsbOnlyCheckBox_CheckedChanged(): void;
    mtkViaPortsOnlyCheckBox_CheckedChanged(): void;
    mtkNonIdePortsCheckBox_CheckedChanged(): void;
    requestX360UsbDevice(): Promise<boolean>;
    chooseX360UsbDevice(): Promise<void>;
    askForX360UsbDevice(): Promise<void>;
    EnumerateIoPorts(): Promise<number>;
    BytesToHexString(data: Uint8Array, length: number, unused: number): string;
    ApplySelectedPort(): Promise<void>;
    ClearComDeviceStatusLater(): Promise<void>;
    ioPortComboBox_SelectedIndexChanged(): void;
    mtkIoPortComboBox_SelectedIndexChanged(): void;
    hitachiIoPortComboBox_SelectedIndexChanged(): void;
    mtkRefreshDriveButton_Click(): Promise<void>;
    keyRefreshDriveButton_Click(): Promise<void>;
    hitachiRefreshDriveButton_Click(): Promise<void>;
    DisableMtkFlashButtons(): Promise<void>;
    EnableMtkFlashButtons(): void;
    EnableHitachiOptions(): void;
    DisableHitachiOptions(): void;
    DisableDvdKeyButtons(): Promise<void>;
    EnableDvdKeyButtons(): void;
  }
}

/** A C `char`: the byte as signed, for Convert::ToString(reply[2]). */
function sc(byte: number | undefined): number {
  return ((byte ?? 0) << 24) >> 24;
}

/** The devices of the adapter's vendor and product IDs the page may use (the loop over libusb's buses). */
async function findDevices(productId: number) {
  const devices = await usb_get_devices();
  return devices.filter((d) => d.vendorId === X360USB_VENDOR_ID && d.productId === productId);
}

// -----------------------------------------------------------------------------------------------------
// Form1.cpp: the X360USB PRO and Bad Ass

Form1.prototype.DetectX360UsbPro = async function (this: Form1): Promise<number> {
  // DetectX360UsbPro
  // usb_init, usb_find_busses, usb_find_devices, usb_get_busses and usb_set_debug(4) are usb_get_devices.
  if ((await findDevices(X360USB_PRO_PRODUCT_ID)).length > 0) {
    this.isUsbProAttached = true;
    usbState.proFound = 1;
    this.keyX360UsbFoundPictureBox.Visible = true;
    this.mtkX360UsbFoundPictureBox.Visible = true;
    this.keyX360UsbMissingPictureBox.Visible = false;
    this.mtkX360UsbMissingPictureBox.Visible = false;
    return 1;
  }
  this.isUsbProAttached = false;
  usbState.proFound = 0;
  usbState.proHandle = null;
  this.keyX360UsbFoundPictureBox.Visible = false;
  this.mtkX360UsbFoundPictureBox.Visible = false;
  this.keyX360UsbMissingPictureBox.Visible = true;
  this.mtkX360UsbMissingPictureBox.Visible = true;
  return 0;
};

Form1.prototype.DetectX360UsbBadAss = async function (this: Form1): Promise<number> {
  // DetectX360UsbBadAss
  if ((await findDevices(X360USB_BAD_ASS_PRODUCT_ID)).length > 0) {
    this.isUsbBadAssAttached = true;
    usbState.badAssFound = 1;
    if (!usbState.proFound) {
      this.keyX360UsbFoundPictureBox.Visible = true;
      this.mtkX360UsbFoundPictureBox.Visible = true;
      this.keyX360UsbMissingPictureBox.Visible = false;
      this.mtkX360UsbMissingPictureBox.Visible = false;
    }
    return 1;
  }
  this.isUsbBadAssAttached = false;
  usbState.badAssFound = 0;
  usbState.badAssHandle = null;
  if (!usbState.proFound) {
    this.keyX360UsbFoundPictureBox.Visible = false;
    this.mtkX360UsbFoundPictureBox.Visible = false;
    this.keyX360UsbMissingPictureBox.Visible = true;
    this.mtkX360UsbMissingPictureBox.Visible = true;
  }
  return 0;
};

Form1.prototype.LogX360UsbProVersion = async function (this: Form1): Promise<void> {
  // LogX360UsbProVersion
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  const cmdLen = 1;
  const replyLen = 4;
  cmd[0] = 0;
  if ((await this.TransferX360UsbPacket(cmd, cmdLen, reply, replyLen)) === 1) {
    // reply is a char array: Convert::ToString(reply[2]) is the signed byte in decimal.
    this.logTextBox.AppendText('Version ' + String(sc(reply[2])) + '.');
    this.logTextBox.AppendText(String(sc(reply[3])) + '\r\n');
    this.usbProVersion = String(sc(reply[2])) + '.' + String(sc(reply[3]));
  }
};

Form1.prototype.LogX360UsbBadAssVersion = async function (this: Form1): Promise<void> {
  // LogX360UsbBadAssVersion
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  const cmdLen = 1;
  const replyLen = 4;
  cmd[0] = 0;
  if ((await this.TransferX360UsbBadAssPacket(cmd, cmdLen, reply, replyLen)) === 1) {
    this.logTextBox.AppendText('Version ' + String(sc(reply[2])) + '.');
    this.logTextBox.AppendText(String(sc(reply[3])) + '\r\n');
    this.usbBadAssVersion = String(sc(reply[2])) + '.' + String(sc(reply[3]));
  }
};

Form1.prototype.ReadX360UsbProVersion = async function (this: Form1): Promise<void> {
  // ReadX360UsbProVersion
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  const cmdLen = 1;
  const replyLen = 4;
  cmd[0] = 0;
  if ((await this.TransferX360UsbPacket(cmd, cmdLen, reply, replyLen)) === 1)
    this.usbProVersion = String(sc(reply[2])) + '.' + String(sc(reply[3]));
};

Form1.prototype.ReadX360UsbBadAssVersion = async function (this: Form1): Promise<void> {
  // ReadX360UsbBadAssVersion
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  const cmdLen = 1;
  const replyLen = 4;
  cmd[0] = 0;
  if ((await this.TransferX360UsbBadAssPacket(cmd, cmdLen, reply, replyLen)) === 1)
    this.usbBadAssVersion = String(sc(reply[2])) + '.' + String(sc(reply[3]));
};

Form1.prototype.TransferX360UsbPacket = async function (
  this: Form1,
  out: Uint8Array,
  outLen: number,
  in_: Uint8Array,
  inLen: number,
): Promise<number> {
  // TransferX360UsbPacket
  // The device is opened here, before the lock: opening sends packets of its own (version, command 02), and
  // the lock is not re-entrant. Only the write and its reply are held together.
  if (!usbState.altProduct) {
    if (!usbState.proHandle) {
      await this.OpenX360UsbPro();
      usbState.handle = usbState.proHandle;
    }
  } else if (!usbState.handle) {
    await this.OpenX360UsbBadAss();
    usbState.handle = usbState.badAssHandle;
  }
  return withUsbLock(async () => {
    if ((await usb_bulk_write(usbState.handle, 1, out, outLen, 10000)) === outLen) {
      if (inLen) {
        if ((await usb_bulk_read(usbState.handle, 0x81, in_, inLen, 5000)) === inLen) return 1;
        return 0;
      }
      return 1;
    }
    return 0;
  });
};

Form1.prototype.TransferX360UsbBadAssPacket = async function (
  this: Form1,
  out: Uint8Array,
  outLen: number,
  in_: Uint8Array,
  inLen: number,
): Promise<number> {
  // TransferX360UsbBadAssPacket
  if (!usbState.badAssHandle) await this.OpenX360UsbBadAss();
  return withUsbLock(async () => {
    if ((await usb_bulk_write(usbState.badAssHandle, 1, out, outLen, 10000)) === outLen) {
      if (inLen) {
        if ((await usb_bulk_read(usbState.badAssHandle, 0x81, in_, inLen, 5000)) === inLen) return 1;
        return 0;
      }
      return 1;
    }
    return 0;
  });
};

Form1.prototype.OpenX360UsbPro = async function (this: Form1): Promise<number> {
  // OpenX360UsbPro
  if (!usbState.proFound) return 0;
  // The original opens every adapter of that ID it finds and keeps the last handle.
  for (const dev of await findDevices(X360USB_PRO_PRODUCT_ID)) {
    usbState.proHandle = await usb_open(dev);
    usbState.handle = usbState.proHandle;
  }
  if (!usbState.proHandle) {
    await MessageBox.Show(
      'error: device not found!',
      'LibUSB',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    return 0;
  }
  if ((await usb_set_configuration(usbState.proHandle, 1)) < 0) {
    await MessageBox.Show(
      'error: setting config failed',
      'LibUSB',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    await usb_close(usbState.handle);
    usbState.proHandle = null;
    return 0;
  }
  if ((await usb_claim_interface(usbState.proHandle, 0)) < 0) {
    await MessageBox.Show(
      'error: claiming interface failed',
      'LibUSB',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    await usb_close(usbState.proHandle);
    usbState.proHandle = null;
    return 0;
  }
  await this.ReadX360UsbProVersion();
  await this.SendX360UsbCommand(2);
  this.isUsbProReleased = false;
  return 1;
};

Form1.prototype.OpenX360UsbBadAss = async function (this: Form1): Promise<number> {
  // OpenX360UsbBadAss
  if (!usbState.badAssFound) return 0;
  for (const dev of await findDevices(X360USB_BAD_ASS_PRODUCT_ID)) {
    usbState.badAssHandle = await usb_open(dev);
    usbState.handle = usbState.badAssHandle;
  }
  if (!usbState.badAssHandle) {
    await MessageBox.Show(
      'error: device not found!',
      'LibUSB',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    return 0;
  }
  if ((await usb_set_configuration(usbState.badAssHandle, 1)) < 0) {
    await MessageBox.Show(
      'error: setting config failed',
      'LibUSB',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    await usb_close(usbState.badAssHandle);
    usbState.badAssHandle = null;
    return 0;
  }
  if ((await usb_claim_interface(usbState.badAssHandle, 0)) < 0) {
    await MessageBox.Show(
      'error: claiming interface failed',
      'LibUSB',
      MessageBoxButtons.OK,
      MessageBoxIcon.Exclamation,
    );
    await usb_close(usbState.badAssHandle);
    usbState.badAssHandle = null;
    return 0;
  }
  await this.ReadX360UsbBadAssVersion();
  return 1;
};

Form1.prototype.CloseX360UsbPro = async function (this: Form1): Promise<number> {
  // CloseX360UsbPro
  if (!usbState.proFound) return 1;
  // (The original tests !proHandle twice in a row; the second test can't be reached.)
  if (!usbState.proHandle) {
    usbState.handle = null;
    return 1;
  }
  if ((await usb_release_interface(usbState.proHandle, 0)) < 0) return 0;
  if ((await usb_close(usbState.proHandle)) < 0) return 0;
  usbState.proHandle = null;
  usbState.handle = null;
  return 1;
};

Form1.prototype.CloseX360UsbBadAss = async function (this: Form1): Promise<number> {
  // CloseX360UsbBadAss
  if (!usbState.badAssFound) return 1;
  if (!usbState.badAssHandle) {
    usbState.handle = null;
    return 1;
  }
  if ((await usb_release_interface(usbState.badAssHandle, 0)) < 0) return 0;
  if ((await usb_close(usbState.badAssHandle)) < 0) return 0;
  usbState.badAssHandle = null;
  usbState.handle = null;
  return 1;
};

Form1.prototype.SendX360UsbCommand = async function (this: Form1, command: number): Promise<number> {
  // SendX360UsbCommand
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  const cmdLen = 1;
  const replyLen = 1;
  if (command === 1) cmd[0] = 1;
  else if (command === 2) cmd[0] = 2;
  else if (command === 5) cmd[0] = 5;
  else if (command === 6) cmd[0] = 6;
  else if (command === 7) cmd[0] = 7;
  else if (command === 8) cmd[0] = 8;
  else if (command === 88) cmd[0] = 9;
  else if (command === 9) cmd[0] = 0xa8;
  else if (command === 10) cmd[0] = 0xfd;
  else if (command === 11) cmd[0] = 0xfe;
  else return 0;
  if ((await this.TransferX360UsbPacket(cmd, cmdLen, reply, replyLen)) === 1) {
    if (replyLen === 1 && reply[0] === cmd[0]) return 1;
    return 0;
  }
  return 0;
};

// -----------------------------------------------------------------------------------------------------
// WndProc, and the chooser

Form1.prototype.WndProc = async function (this: Form1): Promise<void> {
  // WndProc, the WM_DEVICECHANGE part for the X360USB PRO and Bad Ass: here run after the backend's connect
  // and disconnect events, and after the chooser. Dropped: the DBT_DEVICEARRIVAL and DBT_DEVICEREMOVECOMPLETE
  // volume part (RefreshCdDvdDriveList, ScanForHitachiDrive): a browser has no drive letters.
  if (this.isUsbProAttached === true) this.wasUsbProAttached = true;
  else this.wasUsbProAttached = false;
  await this.DetectX360UsbPro();
  if (this.wasUsbProAttached !== this.isUsbProAttached) {
    if (this.isUsbProAttached === true) {
      this.logTextBox.AppendText('XECUTER X360USB PRO attached.' + '\r\n\r\n');
      await this.EnumerateIoPorts();
    } else {
      this.logTextBox.AppendText('XECUTER X360USB PRO removed.' + '\r\n\r\n');
      await this.CloseX360UsbPro();
      await this.EnumerateIoPorts();
    }
  }
  if (this.isUsbBadAssAttached === true) this.wasUsbBadAssAttached = true;
  else this.wasUsbBadAssAttached = false;
  await this.DetectX360UsbBadAss();
  if (this.wasUsbBadAssAttached !== this.isUsbBadAssAttached) {
    if (this.isUsbBadAssAttached === true) {
      this.logTextBox.AppendText('XECUTER X360USB BAD ASS attached.' + '\r\n\r\n');
      await this.EnumerateIoPorts();
    } else {
      this.logTextBox.AppendText('XECUTER X360USB BAD ASS removed.' + '\r\n\r\n');
      await this.CloseX360UsbBadAss();
      await this.EnumerateIoPorts();
    }
  }
};

// Not in the original: WebUSB offers an adapter only after the user has picked it in the browser's list of USB
// devices, and only a click (or a key) can open that list. The X360USB pictures and the Refresh buttons open it
// (chooseX360UsbDevice), and so does startup, after a box (askForX360UsbDevice).

/**
 * The browser's list, filtered to the X360USB PRO and Bad Ass. True when the user picked one, false when they
 * closed the list. Call it inside a click or right after one: requestDevice is called before the first await,
 * while the click's user activation lasts.
 */
Form1.prototype.requestX360UsbDevice = async function (this: Form1): Promise<boolean> {
  const backend = usbBackend();
  if (!backend) return false;
  try {
    await backend.requestDevice({ filters: X360USB_FILTERS });
    return true;
  } catch (error) {
    // NotFoundError: the user closed the list without choosing.
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) reportError(error);
    return false;
  }
};

/** The list, from a click; a picked adapter is then found as an attached one is (WndProc, as an operation). */
Form1.prototype.chooseX360UsbDevice = async function (this: Form1): Promise<void> {
  if (await this.requestX360UsbDevice()) await this.runOperation(() => this.WndProc());
};

/**
 * Form1_Load's first step: with no adapter the page may use attached (none picked yet, or the one picked is
 * unplugged), a box says so and its OK opens the list, so that what the user picks is detected and logged as
 * the original does at startup. "No I/O ports were found during Enumeration!" then comes only if nothing was.
 */
Form1.prototype.askForX360UsbDevice = async function (this: Form1): Promise<void> {
  if (!usbBackend()) return;
  if ((await findDevices(X360USB_PRO_PRODUCT_ID)).length > 0) return;
  if ((await findDevices(X360USB_BAD_ASS_PRODUCT_ID)).length > 0) return;
  const answer = await MessageBox.Show(
    "No X360USB PRO or Bad Ass that this page may use is connected.\r\n\r\nClick OK to choose yours in the browser's list of USB devices.",
    'JungleFlasherWeb',
    MessageBoxButtons.OKCancel,
    MessageBoxIcon.Information,
  );
  // Enter and a click count as the user activation the list needs; Escape (Cancel) doesn't.
  if (answer === DialogResult.OK && (navigator.userActivation?.isActive ?? true))
    await this.requestX360UsbDevice();
};

// -----------------------------------------------------------------------------------------------------
// The I/O port list

Form1.prototype.EnumerateIoPorts = async function (this: Form1): Promise<number> {
  // EnumerateIoPorts
  let n = 0;
  // (max, found and the three unused counters are only the PCI scan's.)
  for (let j = 0; j < 32; j++) this.channelList[j] = new AtaChannelInfo(); // memset(&channelList[j], 0, 72)
  // The original's `rescan` label is reached only from the "No VIA ports were found!" and "No VIA or SATA
  // Class ports were found!" boxes after the PCI scan, which a browser doesn't have: dropped.
  this.ioPortComboBox.Items.Clear();
  this.mtkIoPortComboBox.Items.Clear();
  this.hitachiIoPortComboBox.Items.Clear();
  if (usbState.proHandle) await this.CloseX360UsbPro();
  if (usbState.badAssHandle) await this.CloseX360UsbBadAss();
  await this.DetectX360UsbPro();
  await this.DetectX360UsbBadAss();
  if (usbState.proFound === 1) {
    const channel = this.channelList[n] as AtaChannelInfo;
    channel.port = 0;
    channel.portType = 2;
    channel.secondary = 0;
    channel.drive = 0xa0;
    channel.description = 'TX-360USB-Pro';
    n++;
  }
  if (usbState.badAssFound === 1) {
    const channel = this.channelList[n] as AtaChannelInfo;
    channel.port = 0;
    channel.portType = 2;
    channel.secondary = 1;
    channel.drive = 0xa0;
    channel.description = 'TX-360USB-Bad-Ass';
    n++;
  }
  if (usbState.proFound === 1) {
    usbState.altProduct = 0;
    // Dropped: enabling the USB Only check boxes (they are always on and disabled: decision 5).
  } else if (usbState.badAssFound === 1) {
    usbState.altProduct = 1;
  }
  // Dropped: disabling the USB Only check boxes when there is no adapter (same reason).
  if (this.usbOnlySetting === '1') {
    if (n === 1) {
      this.ioPortComboBox.Items.Add('0x0000');
      this.mtkIoPortComboBox.Items.Add('0x0000');
      this.hitachiIoPortComboBox.Items.Add('0x0000');
    }
    if (n === 2) {
      this.ioPortComboBox.Items.Add('0x0000');
      this.mtkIoPortComboBox.Items.Add('0x0000');
      this.hitachiIoPortComboBox.Items.Add('0x0000');
      this.ioPortComboBox.Items.Add('0x0000');
      this.mtkIoPortComboBox.Items.Add('0x0000');
      this.hitachiIoPortComboBox.Items.Add('0x0000');
    }
    if (n) {
      this.ioPortComboBox.SelectedIndex = 0;
      this.mtkIoPortComboBox.SelectedIndex = 0;
      this.hitachiIoPortComboBox.SelectedIndex = 0;
      // Dropped: disabling the Non-IDE Ports and Via Ports Only boxes, enabling Use Port I/O and checking
      // Use WinAPI (decision 5: the web version always uses Port I/O, and disableWhatABrowserCantDo has the boxes).
      return 1;
    }
    // Dropped: re-enabling the Non-IDE Ports and Via Ports Only boxes (they stay as disableWhatABrowserCantDo
    // leaves them).
  }
  // Dropped: FindPciSataChannels and FindPciAtaChannels, the "No VIA ports were found!" and "No VIA or SATA
  // Class ports were found!" boxes, and the list of PCI ports (a browser can't reach the PC's ports,
  // decision 5). With no adapter there is no port.
  return 0;
};

Form1.prototype.BytesToHexString = function (
  this: Form1,
  data: Uint8Array,
  length: number,
  _unused: number,
): string {
  // BytesToHexString
  let text = '';
  for (let i = 0; i < length; i++) text += (data[i] ?? 0).toString(16).toUpperCase().padStart(2, '0');
  return '0x' + text;
};

Form1.prototype.ApplySelectedPort = async function (this: Form1): Promise<void> {
  // ApplySelectedPort
  // (The original's four threads for ClearComDeviceStatusLater are un-awaited async calls.)
  const sel = this.ioPortComboBox.SelectedIndex;
  if (sel === -1) return;
  this.mtkIoPortComboBox.SelectedIndex = sel;
  this.hitachiIoPortComboBox.SelectedIndex = sel;
  this.flashVendorIdLabel.Text = '';
  this.flashDeviceIdLabel.Text = '';
  this.flashNameLabel.Text = '';
  this.flashSizeLabel.Text = '';
  this.flashTypeLabel.Text = '';
  this.mtkDvdKeyStatusLabel.Text = '';
  this.keyDvdKeyStatusLabel.Text = '';
  if (usbState.proHandle) await this.CloseX360UsbPro();
  if (usbState.badAssHandle) await this.CloseX360UsbBadAss();
  const channel = this.channelList[sel] as AtaChannelInfo;
  // Every port is an adapter (port 0): the original's else branch, for a PC port (releasing the adapter with
  // command 01 and "X360USB PRO: Closed", "X360USB BADASS: Closed"), is dropped.
  if (!channel.port) {
    if (!channel.secondary) {
      usbState.altProduct = 0;
      if (usbState.proHandle) await this.CloseX360UsbPro();
      if ((await this.OpenX360UsbPro()) === 1) {
        this.kitStatusLabel.Text = 'X360USB PRO: Opened';
        await Application.DoEvents();
        void this.ClearComDeviceStatusLater();
      }
    } else {
      usbState.altProduct = 1;
      if (usbState.badAssHandle) await this.CloseX360UsbBadAss();
      if ((await this.OpenX360UsbBadAss()) === 1) {
        this.kitStatusLabel.Text = 'X360USB BADASS: Opened';
        await Application.DoEvents();
        void this.ClearComDeviceStatusLater();
      }
    }
  }
  if (channel.portType === 1) {
    this.keyPortTypeLabel.Text = 'SATA';
    this.mtkPortTypeLabel.Text = 'SATA';
  } else if (channel.portType === 2) {
    this.keyPortTypeLabel.Text = 'USB ';
    this.mtkPortTypeLabel.Text = 'USB ';
  } else {
    this.keyPortTypeLabel.Text = 'IDE ';
    this.mtkPortTypeLabel.Text = 'IDE ';
  }
  if (channel.secondary) {
    this.keyPortChannelLabel.Text = 'Secondary';
    this.mtkPortChannelLabel.Text = 'Secondary';
  } else {
    this.keyPortChannelLabel.Text = 'Primary  ';
    this.mtkPortChannelLabel.Text = 'Primary  ';
  }
  if (channel.drive === 0xa0) {
    this.keyPortPositionLabel.Text = 'Master';
    this.mtkPortPositionLabel.Text = 'Master';
  } else {
    this.keyPortPositionLabel.Text = 'Slave ';
    this.mtkPortPositionLabel.Text = 'Slave ';
  }
  // Every port is an adapter: the original's else branch (the PC port's description) is dropped.
  if (!channel.secondary) {
    this.keyPortDeviceLabel.Text = 'XECUTER X360USB PRO' + '\r\n' + '( Ver ' + this.usbProVersion + ' )';
    this.mtkPortDeviceLabel.Text = 'XECUTER X360USB PRO' + '\r\n' + '( Ver ' + this.usbProVersion + ' )';
  } else {
    this.keyPortDeviceLabel.Text =
      'XECUTER X360USB BAD ASS' + '\r\n' + '( Ver ' + this.usbBadAssVersion + ' )';
    this.mtkPortDeviceLabel.Text =
      'XECUTER X360USB BAD ASS' + '\r\n' + '( Ver ' + this.usbBadAssVersion + ' )';
  }
  const portBytes = new Uint8Array(2);
  portBytes[1] = channel.port & 0xff;
  portBytes[0] = (channel.port & 0xff00) >> 8;
  this.keyPortAddressLabel.Text = this.BytesToHexString(portBytes, 2, 0);
  this.mtkPortAddressLabel.Text = this.BytesToHexString(portBytes, 2, 0);
  this.EnableMtkFlashButtons();
  this.EnableDvdKeyButtons();
  this.EnableHitachiOptions();
  this.mtkVerifiedPictureBox.Visible = false;
  this.keyVerifiedPictureBox.Visible = false;
  this.loadLastFileMenuItem.Enabled = false;
  this.openJobFolderMenuItem.Enabled = false;
  this.jobHistoryMenuItem.Enabled = false;
  this.openKeyDbRecordMenuItem.Enabled = false;
  await Application.DoEvents();
  await this.IdentifySelectedDrive();
};

Form1.prototype.ClearComDeviceStatusLater = async function (this: Form1): Promise<void> {
  // ClearComDeviceStatusLater: the original runs it on a worker thread; here it is an un-awaited call.
  const status = this.kitStatusLabel.Text;
  await sleep(1500);
  if (status === this.kitStatusLabel.Text) this.kitStatusLabel.Text = '';
};

Form1.prototype.ioPortComboBox_SelectedIndexChanged = function (this: Form1): void {
  // ioPortComboBox_SelectedIndexChanged
  if (!this.isFormReady) return;
  // The original calls ApplySelectedPort here; it blocks the UI thread, so here it is queued to run after
  // whatever is running (runOperation). selectedIoPortIndex is set after it, as in the original.
  if (this.isFormReady === true) {
    void this.runOperation(async () => {
      await this.ApplySelectedPort();
      this.selectedIoPortIndex = this.ioPortComboBox.SelectedIndex;
    });
  }
};

Form1.prototype.mtkIoPortComboBox_SelectedIndexChanged = function (this: Form1): void {
  // mtkIoPortComboBox_SelectedIndexChanged
  const index = this.mtkIoPortComboBox.SelectedIndex;
  this.ioPortComboBox.SelectedIndex = index;
  this.hitachiIoPortComboBox.SelectedIndex = index;
};

Form1.prototype.hitachiIoPortComboBox_SelectedIndexChanged = function (this: Form1): void {
  // hitachiIoPortComboBox_SelectedIndexChanged
  const index = this.hitachiIoPortComboBox.SelectedIndex;
  this.ioPortComboBox.SelectedIndex = index;
  this.mtkIoPortComboBox.SelectedIndex = index;
};

// Not in the original: with no port listed, the Refresh buttons (the "..." beside each I/O Port box) open the
// browser's adapter list, as the X360USB pictures do. The original's ApplySelectedPort does nothing then.

Form1.prototype.mtkRefreshDriveButton_Click = async function (this: Form1): Promise<void> {
  // mtkRefreshDriveButton_Click
  if (this.ioPortComboBox.Items.Count === 0) return this.chooseX360UsbDevice();
  await this.runOperation(() => this.ApplySelectedPort());
};

Form1.prototype.keyRefreshDriveButton_Click = async function (this: Form1): Promise<void> {
  // keyRefreshDriveButton_Click
  if (this.ioPortComboBox.Items.Count === 0) return this.chooseX360UsbDevice();
  await this.runOperation(() => this.ApplySelectedPort());
};

Form1.prototype.hitachiRefreshDriveButton_Click = async function (this: Form1): Promise<void> {
  // hitachiRefreshDriveButton_Click
  if (this.ioPortComboBox.Items.Count === 0) return this.chooseX360UsbDevice();
  await this.runOperation(() => this.ApplySelectedPort());
  // Dropped: the original's WinAPI branch (when Use WinAPI is selected and the port is an adapter: command 01,
  // 10 ms, command 05, 25 ms, command 07, and isUsbProReleased = true), which hands the drive to Windows as a
  // USB mass-storage device. Use WinAPI is never selected here, so it can't run; 05 and 07 are never sent
  // (CLAUDE.md). The original's `index`, `count` and `port` locals are only that branch's.
};

// -----------------------------------------------------------------------------------------------------
// Enable and disable the tabs' buttons

Form1.prototype.DisableMtkFlashButtons = async function (this: Form1): Promise<void> {
  // DisableMtkFlashButtons
  // `unsigned int index`: with no port selected (-1) the original reads outside channelList; here that is no port.
  const index = this.ioPortComboBox.SelectedIndex;
  const channel = this.channelList[index];
  if (channel && channel.port === 0 && channel.secondary === 0) await this.SendX360UsbCommand(2);
  this.liteOnEraseButton.Enabled = false;
  this.mtkWriteFlashButton.Enabled = false;
  this.mtkEraseFlashButton.Enabled = false;
  this.mtkReadFlashButton.Enabled = false;
  this.mtkOutroButton.Enabled = false;
  this.mtkIntroButton.Enabled = false;
  this.benqUnlockButton.Enabled = false;
  this.samsungUnlockButton.Enabled = false;
  this.slimUnlockButton.Enabled = false;
  this.spiLockButton.Enabled = false;
};

Form1.prototype.EnableMtkFlashButtons = function (this: Form1): void {
  // EnableMtkFlashButtons
  this.liteOnEraseButton.Enabled = true;
  this.mtkOutroButton.Enabled = true;
  this.mtkIntroButton.Enabled = true;
  this.benqUnlockButton.Enabled = true;
  this.samsungUnlockButton.Enabled = true;
  this.slimUnlockButton.Enabled = true;
  this.mtkEraseFlashButton.Enabled = true;
  this.mtkWriteFlashButton.Enabled = true;
  this.mtkReadFlashButton.Enabled = true;
  if (this.spiLockButton.Text !== '') this.spiLockButton.Enabled = true;
};

Form1.prototype.EnableHitachiOptions = function (this: Form1): void {
  // EnableHitachiOptions
  this.flashingOptionsGroupBox.Enabled = true;
  this.hitachiPortGroupBox.Enabled = true;
  this.unlock79GroupBox.Enabled = true;
};

Form1.prototype.DisableHitachiOptions = function (this: Form1): void {
  // DisableHitachiOptions
  this.flashingOptionsGroupBox.Enabled = false;
  this.hitachiPortGroupBox.Enabled = false;
  this.unlock79GroupBox.Enabled = false;
};

Form1.prototype.DisableDvdKeyButtons = async function (this: Form1): Promise<void> {
  // DisableDvdKeyButtons
  const index = this.ioPortComboBox.SelectedIndex;
  const channel = this.channelList[index];
  if (channel && channel.port === 0 && channel.secondary === 0) await this.SendX360UsbCommand(2);
  this.lo83InfoButton.Enabled = false;
  this.dummyGenButton.Enabled = false;
  this.importKeyFileButton.Enabled = false;
  this.dvdKey32Button.Enabled = false;
  this.dummyFromIXtremeButton.Enabled = false;
  this.dummyFromKeyDbButton.Enabled = false;
  this.phatKeyButton.Enabled = false;
  this.slimKeyButton.Enabled = false;
  await Application.DoEvents();
};

Form1.prototype.EnableDvdKeyButtons = function (this: Form1): void {
  // EnableDvdKeyButtons
  this.lo83InfoButton.Enabled = true;
  this.dummyGenButton.Enabled = true;
  this.importKeyFileButton.Enabled = true;
  this.dvdKey32Button.Enabled = true;
  this.dummyFromIXtremeButton.Enabled = true;
  this.dummyFromKeyDbButton.Enabled = true;
  this.phatKeyButton.Enabled = true;
  this.slimKeyButton.Enabled = true;
};

// -------------------------------------------------------------------------------------------------
// The port options on DVDKey 32 and MTK Flash 32: Non IDE Ports, Via Ports Only and USB Only.
//
// They choose which of the PC's own ports JungleFlasher scans and whether its PortIO driver is loaded. The web
// version has neither: the boxes are disabled with their original tooltips, USB Only checked and Via Ports Only
// unchecked (form1.ts, disableWhatABrowserCantDo, decision 5). Each handler keeps the original's form-ready test, the copy to the other
// tab's box and the enabling of the other boxes; dropped with the driver and the PC ports (decision 8) are
// ClosePortio, RemoveDriver, InstallPortioDriver and the "PortIO unloaded." line, usbOnlySetting (the setting is
// saved from the box itself, SaveSettingsAndSessionLog), the WinAPI radio button (always off here), and the
// CloseX360UsbPro and EnumerateIoPorts that followed: the port list here is the X360USB PRO's channels whatever
// the boxes say, so there is nothing to scan again.

Form1.prototype.keyNonIdePortsCheckBox_CheckedChanged = function (this: Form1): void {
  // keyNonIdePortsCheckBox_CheckedChanged
  if (!this.isFormReady) return;
  this.mtkNonIdePortsCheckBox.CheckState = this.keyNonIdePortsCheckBox.CheckState;
};

Form1.prototype.keyViaPortsOnlyCheckBox_CheckedChanged = function (this: Form1): void {
  // keyViaPortsOnlyCheckBox_CheckedChanged; UpdatePortIoOptionAndWarn (Via Ports Only checked) is dropped too.
  if (!this.isFormReady) return;
  this.mtkViaPortsOnlyCheckBox.CheckState = this.keyViaPortsOnlyCheckBox.CheckState;
  if (this.keyViaPortsOnlyCheckBox.CheckState === CheckState.Checked) {
    this.mtkViaPortsOnlyCheckBox.CheckState = CheckState.Checked;
    this.keyNonIdePortsCheckBox.Enabled = false;
    this.mtkNonIdePortsCheckBox.Enabled = false;
    this.keyUsbOnlyCheckBox.Enabled = false;
    this.mtkUsbOnlyCheckBox.Enabled = false;
    this.ramUploadTransferRadioButton.Checked = true;
  } else {
    this.mtkViaPortsOnlyCheckBox.CheckState = CheckState.Unchecked;
    this.keyNonIdePortsCheckBox.Enabled = true;
    this.mtkNonIdePortsCheckBox.Enabled = true;
    if (this.isUsbProAttached) {
      this.keyUsbOnlyCheckBox.Enabled = true;
      this.mtkUsbOnlyCheckBox.Enabled = true;
    }
  }
};

Form1.prototype.keyUsbOnlyCheckBox_CheckedChanged = function (this: Form1): void {
  // keyUsbOnlyCheckBox_CheckedChanged
  if (!this.isFormReady) return;
  this.mtkUsbOnlyCheckBox.CheckState = this.keyUsbOnlyCheckBox.CheckState;
  if (this.keyUsbOnlyCheckBox.CheckState === CheckState.Checked) {
    this.mtkUsbOnlyCheckBox.CheckState = CheckState.Checked;
    this.keyNonIdePortsCheckBox.Enabled = false;
    this.mtkNonIdePortsCheckBox.Enabled = false;
    this.keyViaPortsOnlyCheckBox.Enabled = false;
    this.mtkViaPortsOnlyCheckBox.Enabled = false;
  } else {
    this.mtkUsbOnlyCheckBox.CheckState = CheckState.Unchecked;
    this.keyNonIdePortsCheckBox.Enabled = true;
    this.mtkNonIdePortsCheckBox.Enabled = true;
    this.keyViaPortsOnlyCheckBox.Enabled = true;
    this.mtkViaPortsOnlyCheckBox.Enabled = true;
  }
};

Form1.prototype.mtkUsbOnlyCheckBox_CheckedChanged = function (this: Form1): void {
  // mtkUsbOnlyCheckBox_CheckedChanged
  this.keyUsbOnlyCheckBox.CheckState = this.mtkUsbOnlyCheckBox.CheckState;
};

Form1.prototype.mtkViaPortsOnlyCheckBox_CheckedChanged = function (this: Form1): void {
  // mtkViaPortsOnlyCheckBox_CheckedChanged
  this.keyViaPortsOnlyCheckBox.CheckState = this.mtkViaPortsOnlyCheckBox.CheckState;
};

Form1.prototype.mtkNonIdePortsCheckBox_CheckedChanged = function (this: Form1): void {
  // mtkNonIdePortsCheckBox_CheckedChanged
  this.keyNonIdePortsCheckBox.CheckState = this.mtkNonIdePortsCheckBox.CheckState;
};
