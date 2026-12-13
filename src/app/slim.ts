// The Lite-On slims' vendor layer, the DG-16D4S ("Slim") and the DG-16D5S ("Slim2"): the vendor bytes and SPI
// commands on the task-file registers, the X360USB packets, the vendor intro and outro, the flash chip's ID, read,
// erase, write and status, the SPI lock and the flows above them (phase 11a and 11b). Methods are added to Form1
// (form1.ts) by module augmentation, as in phat.ts. The passwords and the secure channel are in slimsecure.ts; the
// Slim Unlock button, the D4S online dump and the D4S write in slimflash.ts; SlimKey in slimkey.ts; FirmwareTool
// 32's slim key sectors in slimfw.ts.
//
// Dropped throughout: the CBT hook lines around message boxes, and the PC port branches' effects that can't exist
// (the branches stay where the original has them: channelList[index].port is always 0 for an adapter).
// UnlockSlimSpiStatus's tones (Beep, time.ts) play through Web Audio; its MessageBeep(0) calls, the system's
// default sound, are dropped: a page has no system sounds.
//
// Kept from the original, as docs/PLAN.md ("Bugs in the original") says: Erase*SlimSpiFlashChip compare the flash
// maker's label by reference, so they always send C7 (bug 3); Read*SlimVendorByte's off-by-one on a timeout (bug 4);
// ReadSlim2SpiFlashChip reads its bytes with ReadSlimVendorByte at register level; SendIntroDeviceIdSlim2 sends the
// Slim intro first; WriteSlim2Firmware verifies only when the Phat radio button is checked (bug 9).
// JungleFlasherEx's fixes are kept: the Wait*SpiStatus polls last at least 30 s as well as their count
// (`spiWait`, phat.ts), a failed erase logs "Erase did not complete!" and a failed page "Write failed at bank N,
// page N".

import {
  AtaContext,
  AtapiDataOut,
  InitAtaContext,
  PioDataIn,
  ReadReg16,
  ReadReg8,
  usbState,
  WriteReg8,
  type Ref,
} from '../ata/ata';
import {
  Application,
  Cursors,
  DialogResult,
  MessageBoxButtons,
  MessageBoxDefaultButton,
  MessageBoxIcon,
} from '../forms/core';
import { GetAsyncKeyState, VK_ESCAPE } from '../forms/keyboard';
import { MessageBox } from '../forms/messagebox';
import { Beep, sleep, timeGetTime } from '../time';
import { usb_bulk_read, usb_bulk_write } from '../usb/libusb';
import { Form1 } from './form1';
import { spiWait } from './phat';
import { AtaChannelInfo } from './structs';

type VendorWrite = (
  port: number,
  device: number,
  ready: number,
  addr: number,
  data: number,
) => Promise<number>;
type VendorRead = (port: number, device: number, ready: number, addr: number, data: Ref) => Promise<number>;
type SpiExec = (
  port: number,
  device: number,
  ready: number,
  features: number,
  count: number,
  mid: number,
  high: number,
) => Promise<number>;
type SpiWait = (port: number, device: number, ready: number, want: number) => Promise<number>;

declare module './form1' {
  interface Form1 {
    WriteSlimVendorByte: VendorWrite;
    ReadSlimVendorByte: VendorRead;
    ExecSlimSpiCommand: SpiExec;
    WaitSlimSpiStatus: SpiWait;
    WriteSlim2VendorByte: VendorWrite;
    ReadSlim2VendorByte: VendorRead;
    ExecSlim2SpiCommand: SpiExec;
    WaitSlim2SpiStatus: SpiWait;
    PromptUnlockSlimSpi(): Promise<void>;
    UpdateSlimSpiLockButton(): Promise<void>;
    UpdateSlim2SpiLockButton(): Promise<void>;
    SendSlimVendorIntro(): Promise<number>;
    SendSlim2VendorIntro(): Promise<number>;
    ReadSlimDriveKey(): Promise<number>;
    SendSlimVendorOutro(): Promise<number>;
    SendSlim2VendorOutro(): Promise<number>;
    UsbReadSlimVendorBytes(ready: number, addr: number, length: number, data: Uint8Array): Promise<number>;
    UsbReadSlimSpiPage(page: number, out: Uint8Array): Promise<number>;
    UsbReadSlimSpiPageAlt(page: number, out: Uint8Array): Promise<number>;
    UsbReadSlimKeyBlock(page: number, out: Uint8Array): Promise<number>;
    UsbWriteSlimVendorBytes(ready: number, addr: number, length: number, data: Uint8Array): Promise<number>;
    UsbWriteSlimSpiPage(page: number, data: Uint8Array): Promise<number>;
    UsbExecSlimSpiCommand(
      ready: number,
      features: number,
      count: number,
      mid: number,
      high: number,
    ): Promise<number>;
    UsbReadSlim2VendorBytes(ready: number, addr: number, length: number, data: Uint8Array): Promise<number>;
    UsbReadSlim2SpiPage(page: number, out: Uint8Array): Promise<number>;
    UsbReadSlim2SpiPageAlt(page: number, out: Uint8Array): Promise<number>;
    UsbWriteSlim2VendorBytes(ready: number, addr: number, length: number, data: Uint8Array): Promise<number>;
    UsbWriteSlim2SpiPage(page: number, data: Uint8Array): Promise<number>;
    UsbExecSlim2SpiCommand(
      ready: number,
      features: number,
      count: number,
      mid: number,
      high: number,
    ): Promise<number>;
    ReadSlimSpiFlashId(): Promise<number>;
    ReadSlim2SpiFlashId(): Promise<number>;
    ReadSlimSpiFlashChip(): Promise<number>;
    ReadSlim2SpiFlashChip(): Promise<number>;
    EraseSlimSpiFlashChip(): Promise<number>;
    EraseSlim2SpiFlashChip(): Promise<number>;
    SendSlimSpiWriteEnable(): Promise<number>;
    UnlockSlimSpiStatus(): Promise<number>;
    LockSlimSpiStatus(): Promise<number>;
    ReadSlimSpiStatus(): Promise<number>;
    ClearSlimSpiStatus(): Promise<number>;
    ReadSlim2SpiStatus(): Promise<number>;
    WriteSlimSpiFlashChip(): Promise<number>;
    WriteSlim2SpiFlashChip(): Promise<number>;
    EraseSlimSpiSector3E000(): Promise<number>;
    WriteSlimSpiSector3E000(sector: Uint8Array): Promise<number>;
    SendIntroDeviceIdSlim(): Promise<number>;
    SendIntroDeviceIdSlim2(): Promise<number>;
    DumpSlimFlashBanks(sector: Uint8Array): Promise<number>;
    EraseFlashSlim(): Promise<void>;
    EraseFlashSlim2(): Promise<void>;
    ToggleSpiLockSlim(): Promise<void>;
    WriteSlim2Firmware(): Promise<void>;
  }
}

/** channelList[ioPortComboBox->SelectedIndex]: with nothing selected the original reads outside the list; here an empty channel. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

/** sprintf("%02X", n). */
function hex02(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

/** sprintf("%01X", n). */
function hexX(n: number): string {
  return (n >>> 0).toString(16).toUpperCase();
}

// -----------------------------------------------------------------------------------------------------
// The vendor bytes and SPI commands on the registers

/**
 * The Slim's and Slim2's WriteXVendorByte: only the command (register 7) differs, 0x68 for the DG-16D4S and 0x52
 * for the DG-16D5S.
 */
async function writeVendorByte(
  command: number,
  port: number,
  device: number,
  ready: number,
  addr: number,
  data: number,
): Promise<number> {
  port &= 0xffff;
  device &= 0xff;
  ready &= 0xff;
  addr &= 0xffff;
  data &= 0xff;
  const timeout = port === 0 ? 0x200 : 0x50000;
  await WriteReg8(port + 6, device);
  await WriteReg8(port + 4, addr & 0xff);
  await WriteReg8(port + 5, (addr & 0xff00) >> 8);
  await WriteReg8(port + 3, data);
  await WriteReg8(port + 7, command);
  await WriteReg8(port + 6, device);
  for (let i = 0; i <= timeout; i++) {
    if (GetAsyncKeyState(VK_ESCAPE)) return 1;
    if ((await ReadReg8(port + 7)) === ready) return 0;
  }
  return 1;
}

/** The Slim's and Slim2's ReadXVendorByte (0x91 and 0x1F): 1 when the byte was read, 0 when not (the phat's is the other way round). */
async function readVendorByte(
  command: number,
  port: number,
  device: number,
  ready: number,
  addr: number,
  data: Ref,
): Promise<number> {
  port &= 0xffff;
  device &= 0xff;
  ready &= 0xff;
  addr &= 0xffff;
  const timeout = port === 0 ? 0x200 : 0x50000;
  let i: number;
  await WriteReg8(port + 6, device);
  await WriteReg8(port + 4, addr & 0xff);
  await WriteReg8(port + 5, (addr & 0xff00) >> 8);
  await WriteReg8(port + 7, command);
  await WriteReg8(port + 6, device);
  for (i = 0; i <= timeout; i++) {
    if (GetAsyncKeyState(VK_ESCAPE)) return 0;
    if ((await ReadReg8(port + 7)) === ready) break;
  }
  // The original's off-by-one stays (docs/PLAN.md, "Bugs in the original" 4): a timeout leaves i == timeout + 1.
  if (i === timeout) return 0;
  data.value = await ReadReg8(port + 3);
  return 1;
}

/** The Slim's and Slim2's ExecXSpiCommand (0x1B and 0xC2). */
async function execSpiCommand(
  command: number,
  port: number,
  device: number,
  ready: number,
  features: number,
  count: number,
  mid: number,
  high: number,
): Promise<number> {
  port &= 0xffff;
  device &= 0xff;
  ready &= 0xff;
  const timeout = port === 0 ? 0x200 : 0x50000;
  let i: number;
  await WriteReg8(port + 6, device);
  await WriteReg8(port + 1, features & 0xff);
  await WriteReg8(port + 2, count & 0xff);
  await WriteReg8(port + 3, 0);
  await WriteReg8(port + 4, mid & 0xff);
  await WriteReg8(port + 5, high & 0xff);
  await WriteReg8(port + 7, command);
  await WriteReg8(port + 6, device);
  for (i = 0; i <= timeout; i++) {
    if (GetAsyncKeyState(VK_ESCAPE)) return 1;
    if ((await ReadReg8(port + 7)) === ready) break;
  }
  if (i === timeout) return 1;
  return 0;
}

/**
 * WaitSlimSpiStatus and WaitSlim2SpiStatus: poll the status register (with the model's own primitives) until it is
 * `want`. It keeps polling for at least `spiWait.ms` as well as `timeout` times (JungleFlasherEx); unlike
 * WaitPhatSpiStatus it sleeps 1 ms between polls.
 */
async function waitSpiStatus(
  form: Form1,
  write: VendorWrite,
  exec: SpiExec,
  read: VendorRead,
  port: number,
  device: number,
  ready: number,
  want: number,
): Promise<number> {
  port &= 0xffff;
  ready &= 0xff;
  want &= 0xff;
  // `unsigned char status;` is uninitialised in the original; a read that fails leaves the last value.
  const status: Ref = { value: 0 };
  const timeout = port === 0 ? 0x200 : 0x50000;
  const start = performance.now();
  for (let i = 0; i < timeout || performance.now() - start < spiWait.ms; i++) {
    if (GetAsyncKeyState(VK_ESCAPE)) {
      form.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
      return 1;
    }
    await write(port, device, ready, 0x8800, 5);
    await exec(port, device, ready, 1, 0, 1, 0);
    await read(port, device, ready, 1, status);
    if (status.value === want) return 0;
    await sleep(1);
  }
  return 1;
}

Form1.prototype.WriteSlimVendorByte = function (this: Form1, port, device, ready, addr, data) {
  // WriteSlimVendorByte
  return writeVendorByte(0x68, port, device, ready, addr, data);
};

Form1.prototype.ReadSlimVendorByte = function (this: Form1, port, device, ready, addr, data) {
  // ReadSlimVendorByte
  return readVendorByte(0x91, port, device, ready, addr, data);
};

Form1.prototype.ExecSlimSpiCommand = function (this: Form1, port, device, ready, features, count, mid, high) {
  // ExecSlimSpiCommand
  return execSpiCommand(0x1b, port, device, ready, features, count, mid, high);
};

Form1.prototype.WaitSlimSpiStatus = function (this: Form1, port, device, ready, want) {
  // WaitSlimSpiStatus
  return waitSpiStatus(
    this,
    (...a) => this.WriteSlimVendorByte(...a),
    (...a) => this.ExecSlimSpiCommand(...a),
    (...a) => this.ReadSlimVendorByte(...a),
    port,
    device,
    ready,
    want,
  );
};

Form1.prototype.WriteSlim2VendorByte = function (this: Form1, port, device, ready, addr, data) {
  // WriteSlim2VendorByte
  return writeVendorByte(0x52, port, device, ready, addr, data);
};

Form1.prototype.ReadSlim2VendorByte = function (this: Form1, port, device, ready, addr, data) {
  // ReadSlim2VendorByte
  return readVendorByte(0x1f, port, device, ready, addr, data);
};

Form1.prototype.ExecSlim2SpiCommand = function (
  this: Form1,
  port,
  device,
  ready,
  features,
  count,
  mid,
  high,
) {
  // ExecSlim2SpiCommand
  return execSpiCommand(0xc2, port, device, ready, features, count, mid, high);
};

Form1.prototype.WaitSlim2SpiStatus = function (this: Form1, port, device, ready, want) {
  // WaitSlim2SpiStatus
  return waitSpiStatus(
    this,
    (...a) => this.WriteSlim2VendorByte(...a),
    (...a) => this.ExecSlim2SpiCommand(...a),
    (...a) => this.ReadSlim2VendorByte(...a),
    port,
    device,
    ready,
    want,
  );
};

// -----------------------------------------------------------------------------------------------------
// The SPI lock button

/** The three UpdateXSpiLockButton methods differ in the primitives only. */
async function updateSpiLockButton(
  form: Form1,
  write: VendorWrite,
  exec: SpiExec,
  read: VendorRead,
): Promise<void> {
  const channel = selectedChannel(form);
  const drv = channel.drive;
  const port = channel.port;
  const status: Ref = { value: 0 };
  await write(port, drv, 0x72, 0x8800, 5);
  await exec(port, drv, 0x72, 1, 0, 1, 0);
  await read(port, drv, 0x72, 1, status);
  form.logTextBox.AppendText('Spi Status: 0x' + hex02(status.value) + '\r\n');
  const st = status.value;
  if (st === 0x8c) {
    form.spiLockButton.Text = '0x8C';
    form.spiLockButton.Enabled = true;
    form.mainToolTip.SetToolTip(form.spiLockButton, 'Click to clear Spi status register');
  } else if (st === 0) {
    form.spiLockButton.Text = '0x00';
    form.spiLockButton.Enabled = true;
    form.mainToolTip.SetToolTip(form.spiLockButton, 'Click to lock Spi status register');
  }
}

Form1.prototype.UpdateSlimSpiLockButton = function (this: Form1): Promise<void> {
  // UpdateSlimSpiLockButton
  return updateSpiLockButton(
    this,
    (...a) => this.WriteSlimVendorByte(...a),
    (...a) => this.ExecSlimSpiCommand(...a),
    (...a) => this.ReadSlimVendorByte(...a),
  );
};

Form1.prototype.UpdateSlim2SpiLockButton = function (this: Form1): Promise<void> {
  // UpdateSlim2SpiLockButton
  return updateSpiLockButton(
    this,
    (...a) => this.WriteSlim2VendorByte(...a),
    (...a) => this.ExecSlim2SpiCommand(...a),
    (...a) => this.ReadSlim2VendorByte(...a),
  );
};

Form1.prototype.PromptUnlockSlimSpi = async function (this: Form1): Promise<void> {
  // PromptUnlockSlimSpi
  let count = 0;
  if (this.ioPortComboBox.Items.Count === 0) return;
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const status: Ref = { value: 0 };
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadSlimVendorByte(port, drv, 0x72, 1, status);
  this.logTextBox.AppendText('Spi Status: 0x' + hex02(status.value) + '\r\n');
  const st = status.value;
  if (st & 0x80) {
    const answer = await MessageBox.Show(
      'Spi Status Register is S/W protected' +
        '\n' +
        'If you wish to resend clear Spi Status Register' +
        '\n\n' +
        'Press Escape to cancel.',
      'SPI Status 0x8C',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Question,
    );
    if (answer === DialogResult.Yes) {
      this.Cursor = Cursors.AppStarting;
      while ((await this.UnlockSlimSpiStatus()) === 0) {
        await sleep(5);
        count++;
        if (GetAsyncKeyState(VK_ESCAPE)) {
          this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
          this.Cursor = Cursors.Arrow;
          return;
        }
        const mod = count % 16;
        if (mod === 0) this.logTextBox.AppendText('.');
        await Application.DoEvents();
      }
      this.Cursor = Cursors.Arrow;
    }
  }
};

// -----------------------------------------------------------------------------------------------------
// The vendor intro and outro, the drive key

Form1.prototype.SendSlimVendorIntro = async function (this: Form1): Promise<number> {
  // SendSlimVendorIntro
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  if (port) await sleep(250);
  await WriteReg8(port + 6, drive);
  await WriteReg8(port + 3, 0xd9);
  await WriteReg8(port + 7, 0x89);
  await sleep(2);
  await WriteReg8(port + 6, drive);
  const status = (await ReadReg16(port + 7)) & 0xff;
  await sleep(1);
  return status;
};

Form1.prototype.SendSlim2VendorIntro = async function (this: Form1): Promise<number> {
  // SendSlim2VendorIntro
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  if (port) await sleep(250);
  await WriteReg8(port + 6, drive);
  await WriteReg8(port + 3, 0x79);
  await WriteReg8(port + 7, 0x8d);
  await sleep(2);
  await WriteReg8(port + 6, drive);
  const status = (await ReadReg16(port + 7)) & 0xff;
  await sleep(1);
  return status;
};

Form1.prototype.SendSlimVendorOutro = async function (this: Form1): Promise<number> {
  // SendSlimVendorOutro
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  await WriteReg8(port + 6, drive);
  await WriteReg8(port + 7, 0xf0);
  await sleep(250);
  await WriteReg8(port + 6, drive);
  await WriteReg8(port + 7, 8);
  await sleep(500);
  return (await ReadReg16(port + 7)) & 0xff;
};

Form1.prototype.SendSlim2VendorOutro = async function (this: Form1): Promise<number> {
  // SendSlim2VendorOutro
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  await WriteReg8(port + 6, drive);
  await WriteReg8(port + 7, 0xbe);
  await sleep(250);
  await WriteReg8(port + 6, drive);
  await WriteReg8(port + 7, 8);
  await sleep(500);
  return (await ReadReg16(port + 7)) & 0xff;
};

Form1.prototype.ReadSlimDriveKey = async function (this: Form1): Promise<number> {
  // ReadSlimDriveKey
  const key = new Uint8Array(16);
  const buf = new Uint8Array(256);
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  await WriteReg8(port + 6, drive);
  await sleep(250);
  if (port === 0) {
    await this.UsbReadSlimKeyBlock(0x72, buf);
  } else {
    for (let i = 0; i < 256; i++) {
      await WriteReg8(port + 6, drive);
      await WriteReg8(port + 2, 3);
      await WriteReg8(port + 3, 0xd9);
      await WriteReg8(port + 4, i);
      await ReadReg8(port + 7);
      await WriteReg8(port + 7, 0x91);
      await ReadReg8(port + 7);
      await WriteReg8(port + 6, drive);
      buf[i] = (await ReadReg16(port + 3)) & 0xff;
      await ReadReg8(port + 7);
    }
  }
  let offset: number;
  if (buf[117] === 0 && buf[118] === 0 && buf[119] === 0) offset = 127;
  else offset = 117;
  if (buf[127] === buf[128] && buf[127] === buf[129] && buf[127] === buf[130] && buf[127] === buf[131])
    return 0;
  for (let i = 0; i < 16; i++) key[i] = (buf[i + offset] ?? 0) ^ i;
  this.slotPointers[2]!.key.set(key);
  return 1;
};

// -----------------------------------------------------------------------------------------------------
// The X360USB packets

/**
 * The shape the original repeats in the vendor-bytes and SPI-exec packets: up to 8 tries; `check` is the original's
 * chain of tests on the reply: 1 done, -1 try again (every other branch of the original's chain is a retry, so
 * after 8 tries the answer is 0).
 */
async function slimTransfer(
  form: Form1,
  cmd: Uint8Array,
  cmdLen: number,
  reply: Uint8Array,
  replyLen: number,
  check: () => number,
): Promise<number> {
  let tries = 0;
  for (;;) {
    if (tries === 8) return 0;
    if ((await form.TransferX360UsbPacket(cmd, cmdLen, reply, replyLen)) === 1) {
      const r = check();
      if (r >= 0) return r;
    }
    tries++;
  }
}

async function usbReadVendorBytes(
  form: Form1,
  op: number,
  ready: number,
  addr: number,
  length: number,
  data: Uint8Array,
): Promise<number> {
  ready &= 0xff;
  length &= 0xff;
  addr &= 0xffff;
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  cmd[0] = op;
  cmd[1] = ready;
  cmd[3] = length;
  cmd[4] = addr & 0xff;
  cmd[5] = (addr & 0xff00) >> 8;
  return slimTransfer(form, cmd, 6, reply, length + 6, () => {
    if (reply[0] === op && reply[2] === ready) {
      data.set(reply.subarray(6, 6 + length));
      return 1;
    }
    return -1;
  });
}

async function usbWriteVendorBytes(
  form: Form1,
  op: number,
  ready: number,
  addr: number,
  length: number,
  data: Uint8Array,
): Promise<number> {
  ready &= 0xff;
  length &= 0xff;
  addr &= 0xffff;
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  cmd[0] = op;
  cmd[1] = ready;
  cmd[3] = length;
  cmd[4] = addr & 0xff;
  cmd[5] = (addr & 0xff00) >> 8;
  cmd.set(data.subarray(0, length), 6);
  return slimTransfer(form, cmd, length + 6, reply, 6, () => {
    if (reply[0] === op && reply[2] === ready) return 1;
    return -1;
  });
}

async function usbExecSpiCommand(
  form: Form1,
  op: number,
  ready: number,
  features: number,
  count: number,
  mid: number,
  high: number,
): Promise<number> {
  ready &= 0xff;
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  cmd[0] = op;
  cmd[1] = ready;
  cmd[3] = features & 0xff;
  cmd[4] = count & 0xff;
  cmd[5] = mid & 0xff;
  cmd[6] = high & 0xff;
  return slimTransfer(form, cmd, 7, reply, 7, () => {
    if (reply[0] === op && reply[2] === ready) return 1;
    return -1;
  });
}

/** The page reads (the SPI page, its Alt and the key block) differ in the command, the reply's size and the chunk sizes. */
async function usbReadPage(
  command: number,
  respLen: number,
  chunk: number,
  last: number,
  page: number,
  out: Uint8Array,
): Promise<number> {
  const cmd = new Uint8Array(64);
  const resp = new Uint8Array(respLen);
  let tries = 0;
  page &= 0xff;
  cmd[0] = command;
  cmd[1] = page;
  for (;;) {
    if (tries === 8) return 0;
    if ((await usb_bulk_write(usbState.handle, 1, cmd, 6, 2000)) === 6) {
      const n = await usb_bulk_read(usbState.handle, 0x81, resp, respLen, 2000);
      if (n === respLen) {
        if (
          resp[2] !== page ||
          resp[66] !== page ||
          resp[130] !== page ||
          resp[194] !== page ||
          resp[258] !== page
        ) {
          tries++;
          continue;
        }
        out.set(resp.subarray(6, 6 + chunk), 0);
        out.set(resp.subarray(70, 70 + chunk), chunk);
        out.set(resp.subarray(134, 134 + chunk), 2 * chunk);
        out.set(resp.subarray(198, 198 + chunk), 3 * chunk);
        out.set(resp.subarray(262, 262 + last), 4 * chunk);
        return 1;
      }
      tries++;
      continue;
    }
    tries++;
  }
}

/** The page writes ('t' and 0x87): 262 bytes out, the 2-byte reply [command, page]. */
async function usbWritePage(command: number, page: number, data: Uint8Array): Promise<number> {
  page &= 0xff;
  const cmd = new Uint8Array(512);
  const resp = new Uint8Array(64);
  let tries = 0;
  cmd[0] = command;
  cmd[1] = page;
  cmd.set(data.subarray(0, 260), 2);
  for (;;) {
    if (tries === 8) return 0;
    if ((await usb_bulk_write(usbState.handle, 1, cmd, 262, 1000)) === 262) {
      if ((await usb_bulk_read(usbState.handle, 0x81, resp, 2, 1000)) === 2) {
        if (resp[0] === command && resp[1] === page) return 1;
        if (resp[0] !== command) {
          tries++;
          continue;
        }
        if (resp[2] !== page) {
          tries++;
          continue;
        }
      } else {
        tries++;
        continue;
      }
      break;
    } else {
      tries++;
    }
  }
  return 0;
}

Form1.prototype.UsbReadSlimVendorBytes = function (this: Form1, ready, addr, length, data) {
  // UsbReadSlimVendorBytes (0x70)
  return usbReadVendorBytes(this, 0x70, ready, addr, length, data);
};

Form1.prototype.UsbReadSlimSpiPage = function (this: Form1, page, out) {
  // UsbReadSlimSpiPage ('s')
  return usbReadPage(0x73, 286, 58, 24, page, out);
};

Form1.prototype.UsbReadSlimSpiPageAlt = function (this: Form1, page, out) {
  // UsbReadSlimSpiPageAlt (0x83)
  return usbReadPage(0x83, 294, 56, 32, page, out);
};

Form1.prototype.UsbReadSlimKeyBlock = function (this: Form1, page, out) {
  // UsbReadSlimKeyBlock (0x94)
  return usbReadPage(0x94, 286, 58, 24, page, out);
};

Form1.prototype.UsbWriteSlimVendorBytes = function (this: Form1, ready, addr, length, data) {
  // UsbWriteSlimVendorBytes (0x71)
  return usbWriteVendorBytes(this, 0x71, ready, addr, length, data);
};

Form1.prototype.UsbWriteSlimSpiPage = function (this: Form1, page, data) {
  // UsbWriteSlimSpiPage ('t')
  return usbWritePage(0x74, page, data);
};

Form1.prototype.UsbExecSlimSpiCommand = function (this: Form1, ready, features, count, mid, high) {
  // UsbExecSlimSpiCommand (0x72)
  return usbExecSpiCommand(this, 0x72, ready, features, count, mid, high);
};

Form1.prototype.UsbReadSlim2VendorBytes = function (this: Form1, ready, addr, length, data) {
  // UsbReadSlim2VendorBytes (0x80)
  return usbReadVendorBytes(this, 0x80, ready, addr, length, data);
};

Form1.prototype.UsbReadSlim2SpiPage = function (this: Form1, page, out) {
  // UsbReadSlim2SpiPage (0x85)
  return usbReadPage(0x85, 286, 58, 24, page, out);
};

Form1.prototype.UsbReadSlim2SpiPageAlt = function (this: Form1, page, out) {
  // UsbReadSlim2SpiPageAlt (0x86)
  return usbReadPage(0x86, 294, 56, 32, page, out);
};

Form1.prototype.UsbWriteSlim2VendorBytes = function (this: Form1, ready, addr, length, data) {
  // UsbWriteSlim2VendorBytes (0x81)
  return usbWriteVendorBytes(this, 0x81, ready, addr, length, data);
};

Form1.prototype.UsbWriteSlim2SpiPage = function (this: Form1, page, data) {
  // UsbWriteSlim2SpiPage (0x87)
  return usbWritePage(0x87, page, data);
};

Form1.prototype.UsbExecSlim2SpiCommand = function (this: Form1, ready, features, count, mid, high) {
  // UsbExecSlim2SpiCommand (0x82)
  return usbExecSpiCommand(this, 0x82, ready, features, count, mid, high);
};

// -----------------------------------------------------------------------------------------------------
// The flash chip

/** ReadSlimSpiFlashId and ReadSlim2SpiFlashId: the bytes are written at 0 to 3 and read at 4 and 5 (not 0x8800). */
async function readFlashId(
  form: Form1,
  write: VendorWrite,
  exec: SpiExec,
  read: VendorRead,
): Promise<number> {
  const channel = selectedChannel(form);
  const drv = channel.drive;
  const port = channel.port;
  const hi: Ref = { value: 0 };
  const lo: Ref = { value: 0 };
  await write(port, drv, 0x72, 0, 0x90);
  await write(port, drv, 0x72, 1, 0);
  await write(port, drv, 0x72, 2, 0);
  await write(port, drv, 0x72, 3, 0);
  await exec(port, drv, 0x72, 4, 0, 2, 0);
  await sleep(200);
  await read(port, drv, 0x72, 4, lo);
  await read(port, drv, 0x72, 5, hi);
  return (hi.value | (lo.value << 8)) & 0xffff;
}

Form1.prototype.ReadSlimSpiFlashId = function (this: Form1): Promise<number> {
  // ReadSlimSpiFlashId
  return readFlashId(
    this,
    (...a) => this.WriteSlimVendorByte(...a),
    (...a) => this.ExecSlimSpiCommand(...a),
    (...a) => this.ReadSlimVendorByte(...a),
  );
};

Form1.prototype.ReadSlim2SpiFlashId = function (this: Form1): Promise<number> {
  // ReadSlim2SpiFlashId
  return readFlashId(
    this,
    (...a) => this.WriteSlim2VendorByte(...a),
    (...a) => this.ExecSlim2SpiCommand(...a),
    (...a) => this.ReadSlim2VendorByte(...a),
  );
};

interface FlashChipOps {
  write: VendorWrite;
  exec: SpiExec;
  /** The register-level read: ReadSlim2SpiFlashChip's is the Slim's (ReadSlimVendorByte), as in the original. */
  read: VendorRead;
  wait: SpiWait;
  usbWriteBytes(ready: number, addr: number, length: number, data: Uint8Array): Promise<number>;
  usbExec(ready: number, features: number, count: number, mid: number, high: number): Promise<number>;
  usbReadPage(page: number, out: Uint8Array): Promise<number>;
  usbWritePage(page: number, data: Uint8Array): Promise<number>;
}

function slimOps(form: Form1): FlashChipOps {
  return {
    write: (...a) => form.WriteSlimVendorByte(...a),
    exec: (...a) => form.ExecSlimSpiCommand(...a),
    read: (...a) => form.ReadSlimVendorByte(...a),
    wait: (...a) => form.WaitSlimSpiStatus(...a),
    usbWriteBytes: (...a) => form.UsbWriteSlimVendorBytes(...a),
    usbExec: (...a) => form.UsbExecSlimSpiCommand(...a),
    usbReadPage: (...a) => form.UsbReadSlimSpiPage(...a),
    usbWritePage: (...a) => form.UsbWriteSlimSpiPage(...a),
  };
}

function slim2Ops(form: Form1): FlashChipOps {
  return {
    write: (...a) => form.WriteSlim2VendorByte(...a),
    exec: (...a) => form.ExecSlim2SpiCommand(...a),
    read: (...a) => form.ReadSlimVendorByte(...a),
    wait: (...a) => form.WaitSlim2SpiStatus(...a),
    usbWriteBytes: (...a) => form.UsbWriteSlim2VendorBytes(...a),
    usbExec: (...a) => form.UsbExecSlim2SpiCommand(...a),
    usbReadPage: (...a) => form.UsbReadSlim2SpiPage(...a),
    usbWritePage: (...a) => form.UsbWriteSlim2SpiPage(...a),
  };
}

/** ReadSlimSpiFlashChip and ReadSlim2SpiFlashChip. */
async function readFlashChip(form: Form1, o: FlashChipOps): Promise<number> {
  const channel = selectedChannel(form);
  const drv = channel.drive;
  const port = channel.port;
  const data = Uint8Array.of(3, 0, 0, 0);
  const image = new Uint8Array(0x40000);
  const buf = new Uint8Array(256);
  const one: Ref = { value: 0 };
  for (let bank = 0; bank < 4; bank++) {
    form.logTextBox.AppendText('\r\n' + 'Reading Bank ' + String(bank) + ': ');
    form.ck3cpLine1 = 'Reading Bank ' + String(bank) + ': ';
    form.ck3cpLine2 = '';
    data[1] = bank;
    for (let page = 0; page < 0x100; page++) {
      if (GetAsyncKeyState(VK_ESCAPE)) {
        form.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      data[2] = page;
      const rem = page % 16;
      if (rem === 0) {
        form.logTextBox.AppendText('.');
        form.ck3cpLine2 = form.ck3cpLine2 + '.';
        await Application.DoEvents();
      }
      if (port === 0) {
        if ((await o.usbWriteBytes(0x72, 0, 4, data)) === 0) return 1;
        if ((await o.usbExec(0x72, 4, 0, 0, 1)) === 0) return 1;
        if ((await o.usbReadPage(0x72, buf)) === 0) return 1;
      } else {
        await o.write(port, drv, 0x72, 0x8800, 3);
        await o.write(port, drv, 0x72, 0x8801, bank);
        await o.write(port, drv, 0x72, 0x8802, page);
        await o.write(port, drv, 0x72, 0x8803, 0);
        await o.exec(port, drv, 0x72, 4, 0, 0, 1);
        for (let j = 4; j < 0x104; j++) {
          await o.read(port, drv, 0x72, j + 0x8800, one);
          buf[j - 4] = one.value;
        }
      }
      image.set(buf.subarray(0, 0x100), page * 0x100 + bank * 0x10000);
    }
  }
  form.logTextBox.AppendText('\r\n');
  form.ck3cpLine1 = 'Done! ';
  form.ck3cpLine2 = '';
  form.slotData[2]!.image.set(image.subarray(0, 0x40000));
  return 0;
}

Form1.prototype.ReadSlimSpiFlashChip = function (this: Form1): Promise<number> {
  // ReadSlimSpiFlashChip
  return readFlashChip(this, slimOps(this));
};

Form1.prototype.ReadSlim2SpiFlashChip = function (this: Form1): Promise<number> {
  // ReadSlim2SpiFlashChip
  return readFlashChip(this, slim2Ops(this));
};

/**
 * EraseSlimSpiFlashChip and EraseSlim2SpiFlashChip. The original compares the flash maker's label with
 * `== "0xBF"` and `== "0x1F"`, which in Managed C++ compares references, so it is never true and the erase
 * always sends C7 (docs/PLAN.md, "Bugs in the original" 3: kept; the phat's own uses String::Compare and works).
 */
async function eraseFlashChip(form: Form1, o: FlashChipOps): Promise<number> {
  const channel = selectedChannel(form);
  const drv = channel.drive;
  const port = channel.port;
  form.logTextBox.AppendText('\r\n' + 'Sending Chip Erase to Port ' + form.keyPortAddressLabel.Text + '\r\n');
  await o.write(port, drv, 0x72, 0x8800, 6);
  await o.exec(port, drv, 0x72, 1, 0, 0, 0);
  if ((await o.wait(port, drv, 0x72, 2)) === 1) return form.ReportEraseFailure();
  await o.write(port, drv, 0x72, 0x8800, 0xc7);
  await o.exec(port, drv, 0x72, 1, 0, 0, 0);
  form.logTextBox.AppendText('Erasing:');
  form.ck3cpLine1 = 'Erasing Chip: ';
  form.ck3cpLine2 = '';
  if ((await o.wait(port, drv, 0x72, 0)) === 1) return form.ReportEraseFailure();
  form.logTextBox.AppendText('\r\n');
  return 1;
}

Form1.prototype.EraseSlimSpiFlashChip = function (this: Form1): Promise<number> {
  // EraseSlimSpiFlashChip
  return eraseFlashChip(this, slimOps(this));
};

Form1.prototype.EraseSlim2SpiFlashChip = function (this: Form1): Promise<number> {
  // EraseSlim2SpiFlashChip
  return eraseFlashChip(this, slim2Ops(this));
};

Form1.prototype.SendSlimSpiWriteEnable = async function (this: Form1): Promise<number> {
  // SendSlimSpiWriteEnable
  const data = Uint8Array.of(6, 0, 0, 0);
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  if (port === 0) {
    if ((await this.UsbWriteSlimVendorBytes(0x72, 0, 4, data)) === 0) return 1;
    if ((await this.UsbExecSlimSpiCommand(0x72, 1, 0, 0, 0)) === 0) return 1;
  } else {
    await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 6);
    await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  }
  return 0;
};

Form1.prototype.UnlockSlimSpiStatus = async function (this: Form1): Promise<number> {
  // UnlockSlimSpiStatus
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const status: Ref = { value: 0x8c };
  // The original sends the vendor intro by hand here (SendSlimVendorIntro's registers, without its 250 ms).
  await WriteReg8(port + 6, drv);
  await WriteReg8(port + 3, 0xd9);
  await WriteReg8(port + 7, 0x89);
  await sleep(2);
  await WriteReg8(port + 6, drv);
  const st = (await ReadReg16(port + 7)) & 0xff;
  if (st !== 0x72) {
    this.flashTypeLabel.Text = 'Status 0x' + hex02(status.value);
    return 0;
  }
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 6);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 1);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8801, 0);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 2, 0, 0, 0);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadSlimVendorByte(port, drv, 0x72, 1, status);
  this.flashTypeLabel.Text = 'Spi Status register 0x' + hex02(status.value);
  if ((status.value & 0x80) === 0) {
    await sleep(500);
    await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 5);
    await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
    await this.ReadSlimVendorByte(port, drv, 0x72, 1, status);
    if (status.value === 0) {
      this.logTextBox.AppendText('\r\n' + 'Spi Status: 0x00' + '\r\n');
      this.spiLockButton.Text = '0x00';
      this.spiLockButton.Enabled = true;
      this.mainToolTip.SetToolTip(this.spiLockButton, 'Click to lock Spi status register');
      // MessageBeep(0) before each Beep: dropped (see the header).
      await Beep(500, 500);
      await Beep(750, 500);
      await Beep(500, 500);
      return 1;
    }
  }
  return 0;
};

Form1.prototype.LockSlimSpiStatus = async function (this: Form1): Promise<number> {
  // LockSlimSpiStatus
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const st: Ref = { value: 0 };
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadSlimVendorByte(port, drv, 0x72, 1, st);
  if (st.value === 0x8c) {
    this.logTextBox.AppendText('Spi Status: 0x8C.. Already locked !' + '\r\n');
    return 0;
  }
  if (st.value === 0x8e) {
    this.logTextBox.AppendText('Spi Status: 0x8E.. Already locked !' + '\r\n');
    return 0;
  }
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 6);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 1);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8801, 0x8c);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 2, 0, 0, 0);
  await sleep(500);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadSlimVendorByte(port, drv, 0x72, 1, st);
  if (st.value & 0x80) {
    this.logTextBox.AppendText('Spi Status: 0x8C' + '\r\n');
    return 1;
  }
  return 0;
};

Form1.prototype.ReadSlimSpiStatus = async function (this: Form1): Promise<number> {
  // ReadSlimSpiStatus
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const value: Ref = { value: 0 };
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadSlimVendorByte(port, drv, 0x72, 1, value);
  return value.value;
};

Form1.prototype.ClearSlimSpiStatus = async function (this: Form1): Promise<number> {
  // ClearSlimSpiStatus
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const st: Ref = { value: 0 };
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 6);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 1);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8801, 0);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 2, 0, 0, 0);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadSlimVendorByte(port, drv, 0x72, 1, st);
  if ((st.value & 0x80) === 0) {
    await sleep(500);
    await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 5);
    await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
    await this.ReadSlimVendorByte(port, drv, 0x72, 1, st);
    if (st.value === 0) return 1;
  }
  return 0;
};

Form1.prototype.ReadSlim2SpiStatus = async function (this: Form1): Promise<number> {
  // ReadSlim2SpiStatus
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const value: Ref = { value: 0 };
  await this.WriteSlim2VendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecSlim2SpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadSlim2VendorByte(port, drv, 0x72, 1, value);
  return value.value;
};

/** WriteSlimSpiFlashChip and WriteSlim2SpiFlashChip. */
async function writeFlashChip(form: Form1, o: FlashChipOps): Promise<number> {
  const data = new Uint8Array(260);
  const image = new Uint8Array(0x40000);
  data[0] = 2;
  image.set(form.slotData[1]!.image.subarray(0, 0x40000));
  const channel = selectedChannel(form);
  const drv = channel.drive;
  const port = channel.port;
  for (let bank = 0; bank < 4; bank++) {
    form.logTextBox.AppendText('Writing Bank ' + String(bank) + ': ');
    form.ck3cpLine1 = 'Writing Bank ' + String(bank) + ': ';
    form.ck3cpLine2 = '';
    data[1] = bank;
    for (let page = 0; page < 0x100; page++) {
      if (GetAsyncKeyState(VK_ESCAPE)) {
        form.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      const rem = page % 16;
      if (rem === 0) {
        form.logTextBox.AppendText('.');
        form.ck3cpLine2 = form.ck3cpLine2 + '.';
        await Application.DoEvents();
      }
      if (port === 0) {
        data[2] = page;
        const at = page * 0x100 + bank * 0x10000;
        data.set(image.subarray(at, at + 0x100), 4);
        if ((await o.usbWritePage(0x72, data)) === 0) return form.ReportWriteFailure(bank, page);
      } else {
        await o.write(port, drv, 0x72, 0x8800, 6);
        await o.exec(port, drv, 0x72, 1, 0, 0, 0);
        if ((await o.wait(port, drv, 0x72, 2)) === 1) return form.ReportWriteFailure(bank, page);
        await o.write(port, drv, 0x72, 0x8800, 2);
        await o.write(port, drv, 0x72, 0x8801, bank);
        await o.write(port, drv, 0x72, 0x8802, page);
        await o.write(port, drv, 0x72, 0x8803, 0);
        for (let j = 0; j < 0x100; j++)
          await o.write(port, drv, 0x72, j + 0x8804, image[j + page * 0x100 + bank * 0x10000]!);
        await o.exec(port, drv, 0x72, 4, 1, 0, 0);
        if ((await o.wait(port, drv, 0x72, 0)) === 1) return form.ReportWriteFailure(bank, page);
      }
    }
    form.logTextBox.AppendText('\r\n');
    form.ck3cpLine1 = 'Done! ';
    form.ck3cpLine2 = '';
  }
  return 0;
}

Form1.prototype.WriteSlimSpiFlashChip = function (this: Form1): Promise<number> {
  // WriteSlimSpiFlashChip
  return writeFlashChip(this, slimOps(this));
};

Form1.prototype.WriteSlim2SpiFlashChip = function (this: Form1): Promise<number> {
  // WriteSlim2SpiFlashChip
  return writeFlashChip(this, slim2Ops(this));
};

Form1.prototype.EraseSlimSpiSector3E000 = async function (this: Form1): Promise<number> {
  // EraseSlimSpiSector3E000
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  this.logTextBox.AppendText(
    '\r\n' + 'Sending Sector Erase to Port ' + this.keyPortAddressLabel.Text + '\r\n',
  );
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 6);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  if ((await this.WaitSlimSpiStatus(port, drv, 0x72, 2)) === 1) return 0;
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 0x20);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8801, 3);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8802, 0xe0);
  await this.WriteSlimVendorByte(port, drv, 0x72, 0x8803, 0);
  await this.ExecSlimSpiCommand(port, drv, 0x72, 4, 0, 0, 0);
  if ((await this.WaitSlimSpiStatus(port, drv, 0x72, 0)) === 1) return 0;
  this.logTextBox.AppendText('Erasing: 0x3E000');
  this.ck3cpLine1 = 'Erasing:  0x3E000';
  this.ck3cpLine2 = '';
  this.logTextBox.AppendText('\r\n');
  return 1;
};

Form1.prototype.WriteSlimSpiSector3E000 = async function (this: Form1, sector: Uint8Array): Promise<number> {
  // WriteSlimSpiSector3E000
  const data = new Uint8Array(260);
  const buf = new Uint8Array(0x1000);
  data[0] = 2;
  buf.set(sector.subarray(0, 0x1000));
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  this.logTextBox.AppendText('Writing: 0x3E000 ');
  this.ck3cpLine1 = 'Writing: 0x3E000 ';
  this.ck3cpLine2 = '';
  const bank = 3;
  data[1] = bank;
  for (let page = 0xe0; page < 0xf0; page++) {
    if (GetAsyncKeyState(VK_ESCAPE)) {
      this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
      return 0;
    }
    if (port === 0) {
      data[2] = page;
      data.set(buf.subarray((page - 0xe0) * 0x100, (page - 0xe0) * 0x100 + 0x100), 4);
      if ((await this.UsbWriteSlimSpiPage(0x72, data)) === 0) return 0;
    } else {
      await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 6);
      await this.ExecSlimSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
      if ((await this.WaitSlimSpiStatus(port, drv, 0x72, 2)) === 1) return 0;
      await this.WriteSlimVendorByte(port, drv, 0x72, 0x8800, 2);
      await this.WriteSlimVendorByte(port, drv, 0x72, 0x8801, bank);
      await this.WriteSlimVendorByte(port, drv, 0x72, 0x8802, page);
      await this.WriteSlimVendorByte(port, drv, 0x72, 0x8803, 0);
      for (let i = 0; i < 0x100; i++)
        await this.WriteSlimVendorByte(port, drv, 0x72, i + 0x8804, buf[i + (page - 0xe0) * 0x100]!);
      await this.ExecSlimSpiCommand(port, drv, 0x72, 4, 1, 0, 0);
      if ((await this.WaitSlimSpiStatus(port, drv, 0x72, 0)) === 1) return 0;
    }
  }
  this.logTextBox.AppendText('\r\n');
  this.ck3cpLine1 = 'Done! ';
  this.ck3cpLine2 = '';
  return 1;
};

// -----------------------------------------------------------------------------------------------------
// The flows

/**
 * SendIntroDeviceIdSlim and SendIntroDeviceIdSlim2: the same flow, with these differences: the first intro of both
 * is SendSlimVendorIntro (the Slim2's too: kept), the retry sends the model's own, and the Slim2 checks the radio
 * button is visible before checking it. The original's `String* all` is never assigned, so it adds nothing to the
 * status text; `sel10` (comPortComboBox's index) is read and unused.
 */
async function sendIntroDeviceId(form: Form1, slim2: boolean): Promise<number> {
  let id = 0;
  form.flashVendorIdLabel.Text = '';
  form.flashDeviceIdLabel.Text = '';
  form.flashNameLabel.Text = '';
  form.flashSizeLabel.Text = '';
  form.flashTypeLabel.Text = '';
  form.logTextBox.AppendText('Sending Vendor Intro to port ' + form.keyPortAddressLabel.Text + '\r\n');
  let st = (await form.SendSlimVendorIntro()) & 0xff;
  form.vendorIntroFlag = false;
  const readId = (): Promise<number> => (slim2 ? form.ReadSlim2SpiFlashId() : form.ReadSlimSpiFlashId());
  if (st === 0x72) {
    form.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x72' + '\r\n');
    form.flashTypeLabel.Text = 'Serial flash with status 0x72';
    form.logTextBox.AppendText(
      '\r\n' + 'Sending Device ID request to port ' + form.keyPortAddressLabel.Text + '\r\n',
    );
    await sleep(100);
    if (!slim2) form.slimCommandsRadioButton.Checked = true;
    else if (form.slim2CommandsRadioButton.Visible === true) form.slim2CommandsRadioButton.Checked = true;
    id = await readId();
  } else {
    let answer: DialogResult;
    form.logTextBox.AppendText('Status 0x' + hex02(st) + '\r\n');
    if ((await form.PowerOffViaComDevice()) === 1) {
      answer = DialogResult.Yes;
      void form.DelayedPowerOnViaComDevice();
    } else {
      answer = await MessageBox.Show(
        'If you wish to resend the command you should click Yes.' +
          '\n' +
          'Power off the drive and then back on (within 1 second).' +
          '\n\n' +
          'Press Escape to cancel.',
        'MTK Vendor Intro failed',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
      );
    }
    if (answer === DialogResult.Yes) {
      form.logTextBox.AppendText('Re-sending Vendor Intro: ' + '\r\n');
      const start = timeGetTime();
      while (st !== 0x72) {
        const now = timeGetTime();
        if (now - start >= 10000) {
          form.logTextBox.AppendText('\r\n' + 'Device Intro failed!' + '\r\n');
          return 0;
        }
        if (GetAsyncKeyState(VK_ESCAPE)) {
          form.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
          return 0;
        }
        st = ((slim2 ? await form.SendSlim2VendorIntro() : await form.SendSlimVendorIntro()) & 0xff) >>> 0;
        form.flashTypeLabel.Text = 'Status 0x' + hexX(st);
        await Application.DoEvents();
        form.logTextBox.AppendText('.');
        if (st === 0x72) {
          form.logTextBox.AppendText('\r\n' + 'Serial flash found with Status 0x72' + '\r\n');
          form.flashTypeLabel.Text = 'Serial flash with status 0x72';
          form.logTextBox.AppendText(
            '\r\n' + 'Sending Device ID request to port ' + form.keyPortAddressLabel.Text + '\r\n',
          );
          await sleep(100);
          id = await readId();
          break;
        }
        await sleep(250);
      }
    } else {
      return 0;
    }
  }
  if (await form.IdentifyFlashChip(id)) return 0;
  return 1;
}

Form1.prototype.SendIntroDeviceIdSlim = function (this: Form1): Promise<number> {
  // SendIntroDeviceIdSlim
  return sendIntroDeviceId(this, false);
};

Form1.prototype.SendIntroDeviceIdSlim2 = function (this: Form1): Promise<number> {
  // SendIntroDeviceIdSlim2
  return sendIntroDeviceId(this, true);
};

Form1.prototype.DumpSlimFlashBanks = async function (this: Form1, sector: Uint8Array): Promise<number> {
  // DumpSlimFlashBanks
  const zero = new Uint8Array(16);
  const image = new Uint8Array(0x40000);
  const done: Ref = { value: 0 };
  const cdb = new Uint8Array(12);
  const block = new Uint8Array(0x1000);
  const ctx = new AtaContext();
  if (this.ioPortComboBox.Items.Count === 0) return 0;
  const channel = selectedChannel(this);
  const port = channel.port;
  const dev = channel.drive === 0xa0 ? 0 : 0x10;
  this.Cursor = Cursors.WaitCursor;
  const start = Math.trunc(performance.now());
  InitAtaContext(ctx, port, 0, 1, 10000);
  for (let bank = 0; bank < 4; bank++) {
    this.logTextBox.AppendText('\r\n' + 'Reading Bank ' + String(bank) + ': ');
    this.ck3cpLine1 = 'Reading Bank ' + String(bank) + ': ';
    this.ck3cpLine2 = '';
    for (let half = 0; half < 2; half++) {
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 0;
      }
      block.fill(0);
      cdb.fill(0);
      cdb[0] = 0xfd;
      cdb[1] = 0x0f;
      cdb[2] = 0x50; // 'P'
      cdb[3] = 0x4c; // 'L'
      cdb[4] = 0x44; // 'D'
      cdb[5] = 0x53; // 'S'
      cdb[6] = (bank * 16 + half * 8) & 0xff;
      cdb[7] = 0;
      cdb[8] = 16;
      if (await AtapiDataOut(cdb, 12, dev, 0x200, zero, done, 16, 1, ctx)) {
        this.logTextBox.AppendText('Dump Failed' + '\r\n');
        this.Cursor = Cursors.Arrow;
        return 0;
      }
      for (let blk = 0; blk < 8; blk++) {
        this.logTextBox.AppendText('.');
        this.ck3cpLine2 = this.ck3cpLine2 + '.';
        await Application.DoEvents();
        if (await PioDataIn(block, done, 0x1000, 0x200, ctx)) return 0;
        image.set(block, bank * 0x10000 + half * 0x8000 + blk * 0x1000);
      }
    }
  }
  if (sector[0]) image.set(sector.subarray(0, 0x1000), 0x3e000);
  const end = Math.trunc(performance.now());
  const elapsed = end - start;
  this.logTextBox.AppendText('\r\n' + 'Dumped in ' + String(elapsed) + 'mS' + '\r\n');
  this.logTextBox.AppendText('\r\n');
  this.ck3cpLine1 = 'Done! ';
  this.ck3cpLine2 = '';
  block.fill(0);
  cdb.fill(0);
  cdb[0] = 0xfd;
  cdb[1] = 0x0f;
  cdb[2] = 0x50; // 'P'
  cdb[3] = 0x4c; // 'L'
  cdb[4] = 0x44; // 'D'
  cdb[5] = 0x53; // 'S'
  cdb[6] = 0x77; // 'w'
  cdb[7] = 0;
  cdb[8] = 16;
  if (await AtapiDataOut(cdb, 12, dev, 0x200, zero, done, 16, 1, ctx)) {
    this.logTextBox.AppendText('Dump Failed' + '\r\n');
    this.Cursor = Cursors.Arrow;
    return 0;
  }
  this.Cursor = Cursors.Arrow;
  this.slotData[2]!.image.set(image);
  return 1;
};

/** EraseFlashSlim and EraseFlashSlim2: the same flow with the model's own chip erase. */
async function eraseFlashModel(form: Form1, erase: () => Promise<number>): Promise<void> {
  if (form.flashNameLabel.Text === 'Unknown type') {
    form.logTextBox.AppendText('Unknown flash type Erase aborted !' + '\r\n');
    return;
  }
  const answer = await MessageBox.Show(
    'You are about to Erase your flash,' + '\n' + 'Are you sure you wish to proceed ?',
    'Erase Flash',
    MessageBoxButtons.YesNo,
    MessageBoxIcon.Hand,
    MessageBoxDefaultButton.Button2,
  );
  if (answer === DialogResult.No) return;
  const st = (await form.GetPortStatus()) >>> 0;
  const hex = '0x' + hexX(st);
  if (st === 0x72) {
    form.logTextBox.AppendText('SPi flash found with Status 0x72' + '\r\n');
    form.Cursor = Cursors.WaitCursor;
    if (await erase()) form.logTextBox.AppendText('Done !' + '\r\n');
    form.Cursor = Cursors.Arrow;
  } else {
    form.logTextBox.AppendText('Invalid Status ' + hex + '\r\n');
    await MessageBox.Show(
      'Drive returned Invalid Status!',
      'Flash Erase',
      MessageBoxButtons.OK,
      MessageBoxIcon.Asterisk,
    );
  }
}

Form1.prototype.EraseFlashSlim = function (this: Form1): Promise<void> {
  // EraseFlashSlim
  return eraseFlashModel(this, () => this.EraseSlimSpiFlashChip());
};

Form1.prototype.EraseFlashSlim2 = function (this: Form1): Promise<void> {
  // EraseFlashSlim2
  return eraseFlashModel(this, () => this.EraseSlim2SpiFlashChip());
};

Form1.prototype.ToggleSpiLockSlim = async function (this: Form1): Promise<void> {
  // ToggleSpiLockSlim
  let count = 0;
  this.Cursor = Cursors.WaitCursor;
  if (this.spiLockButton.Text === '0x00') {
    // JungleFlasherWeb change (the user, 2026-12-13): Cancel is the box's default button (the original's is OK).
    const answer = await MessageBox.Show(
      '***' +
        ' '.repeat(33) +
        'Warning' +
        ' '.repeat(37) +
        '***' +
        '\r\n\r\n' +
        'This lock can be quite permanent... You should stop if: ' +
        '\r\n' +
        'You do not have a Sputnik or Russian type hack for MXIC.' +
        '\r\n' +
        ' '.repeat(38) +
        '-OR-' +
        '  ' +
        '\r\n' +
        'Cannot do a Kamikaze hack on Winbond.',
      'SPi Lock',
      MessageBoxButtons.OKCancel,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.Cancel) {
      this.Cursor = Cursors.Arrow;
      return;
    }
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Spi Lock request to Port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    if ((await this.LockSlimSpiStatus()) === 1) {
      this.spiLockButton.Text = '0x8C';
      this.mainToolTip.SetToolTip(this.spiLockButton, 'Click to clear Spi status register');
    } else this.logTextBox.AppendText('Lock Failed !' + '\r\n' + 'Spi Status: 0x00' + '\r\n');
  } else if (this.spiLockButton.Text === '0x8C') {
    this.logTextBox.AppendText(
      '\r\n' + 'Sending Spi UnLock request to Port ' + this.keyPortAddressLabel.Text + '\r\n',
    );
    if ((await this.UnlockSlimSpiStatus()) === 1) {
      this.spiLockButton.Text = '0x00';
      this.mainToolTip.SetToolTip(this.spiLockButton, 'Click to lock Spi status register');
    } else {
      const answer = await MessageBox.Show(
        'Spi Status Register is H/W protected' +
          '\n' +
          'If you wish to resend clear Spi Status Register' +
          '\n\n' +
          'Press Escape to cancel.',
        'SPI Status 0x8C',
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Question,
      );
      if (answer === DialogResult.Yes) {
        this.Cursor = Cursors.AppStarting;
        while ((await this.UnlockSlimSpiStatus()) === 0) {
          await sleep(5);
          count++;
          if (GetAsyncKeyState(VK_ESCAPE)) {
            this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
            this.Cursor = Cursors.Arrow;
            return;
          }
          const rem = count % 16;
          if (rem === 0) this.logTextBox.AppendText('.');
          await Application.DoEvents();
        }
        this.Cursor = Cursors.Arrow;
      }
    }
  }
  this.Cursor = Cursors.Arrow;
};

Form1.prototype.WriteSlim2Firmware = async function (this: Form1): Promise<void> {
  // WriteSlim2Firmware
  if (this.flashNameLabel.Text === 'Unknown type') {
    this.logTextBox.AppendText('Unknown flash type Write aborted !' + '\r\n');
    return;
  }
  const st = (await this.GetPortStatus()) >>> 0;
  const status = '0x' + hexX(st);
  const target = this.slotPointers[1]!;
  if (target.type === 0) {
    await MessageBox.Show(
      'No Firmware is loaded to Target buffer',
      'F/W Write',
      MessageBoxButtons.OK,
      MessageBoxIcon.Hand,
    );
    return;
  }
  if (this.isTargetSpoofed === false && this.is0800FirmwareLoaded === false) {
    const answer = await MessageBox.Show(
      'Target has not been spoofed,' + '\n' + 'Are you sure you wish to proceed ?',
      'F/W Write',
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Hand,
      MessageBoxDefaultButton.Button2,
    );
    if (answer === DialogResult.No) return;
  }
  await Application.DoEvents();
  if (st === 0x72) {
    this.logTextBox.AppendText('SPi flash found with Status 0x72' + '\r\n');
    const id = await this.ReadSlim2SpiStatus();
    if (id === 0x8c) {
      this.logTextBox.AppendText('Spi is locked, Aborting!' + '\r\n');
      return;
    }
    if (id === 0x8e) {
      this.logTextBox.AppendText('Spi is locked, Aborting!' + '\r\n');
      return;
    }
    if (target.type !== 6) {
      await MessageBox.Show(
        'Firmware in Target buffer is not Lite-On, write aborted',
        'F/W Write',
        MessageBoxButtons.OK,
        MessageBoxIcon.Hand,
      );
      return;
    }
    this.Cursor = Cursors.WaitCursor;
    if ((await this.EraseSlim2SpiFlashChip()) === 0) {
      this.Cursor = Cursors.Arrow;
      return;
    }
    this.logTextBox.AppendText('Writing target buffer to flash' + '\r\n');
    if ((await this.WriteSlim2SpiFlashChip()) === 1) {
      this.Cursor = Cursors.Arrow;
      return;
    }
    this.Cursor = Cursors.Arrow;
    // The verify is gated on the Phat radio button, which is never checked with the Slim2 selected, so a D5S write
    // is never verified (docs/PLAN.md, "Bugs in the original" 9: kept).
    if (this.phatCommandsRadioButton.Checked === true) {
      await sleep(500);
      this.Cursor = Cursors.WaitCursor;
      this.logTextBox.AppendText('\r\n' + 'Flash Verification Test !');
      await this.ReadSlim2SpiFlashChip();
      this.Cursor = Cursors.Arrow;
      const read = this.slotData[2]!.image;
      const written = this.slotData[1]!.image;
      for (let i = 0; i < 0x40000; i++) {
        if (read[i] !== written[i]) {
          this.logTextBox.AppendText('Write Verify Failed !' + '\r\n');
          return;
        }
      }
      this.logTextBox.AppendText('Write verified OK !' + '\r\n\r\n');
      this.ck3cpLine1 = 'Write verified !';
      this.ck3cpLine2 = 'OK';
    }
  } else {
    this.logTextBox.AppendText('Invalid Status ' + status + '\r\n');
    await MessageBox.Show(
      'Drive returned Invalid Status!',
      'F/W Write',
      MessageBoxButtons.OK,
      MessageBoxIcon.Asterisk,
    );
  }
};
