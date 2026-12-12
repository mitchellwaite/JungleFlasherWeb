// The Lite-On phat's vendor-mode primitives and its X360USB packets: the vendor bytes, the SPI commands, the
// flash chip's ID, read, erase, write and status (phase 4a, 4b, 4d). Methods are added to Form1 (form1.ts) by module
// augmentation, as in ports.ts.
//
// Dropped throughout: the CBT hook lines around message boxes. The PC port branches (port != 0) stay where the
// original has them, though channelList[index].port is always 0 for an adapter and ReadReg8 and WriteReg8 do
// nothing for the registers of a PC port.

import { ReadReg16, ReadReg8, usbState, WriteReg8, type Ref } from '../ata/ata';
import { Application } from '../forms/core';
import { GetAsyncKeyState, VK_ESCAPE } from '../forms/keyboard';
import { sleep } from '../time';
import { usb_bulk_read, usb_bulk_write } from '../usb/libusb';
import { Form1 } from './form1';
import { AtaChannelInfo } from './structs';

declare module './form1' {
  interface Form1 {
    WritePhatVendorByte(
      port: number,
      device: number,
      ready: number,
      addr: number,
      data: number,
    ): Promise<number>;
    ReadPhatVendorByte(port: number, device: number, ready: number, addr: number, data: Ref): Promise<number>;
    ReadPhatVendorDword(
      port: number,
      device: number,
      ready: number,
      addr: number,
      data: Uint8Array,
    ): Promise<number>;
    ExecPhatSpiCommand(
      port: number,
      device: number,
      ready: number,
      features: number,
      count: number,
      mid: number,
      high: number,
    ): Promise<number>;
    WaitPhatSpiStatus(port: number, device: number, ready: number, want: number): Promise<number>;
    PeekPhatVendorByte(port: number, device: number, ready: number, addr: number): Promise<number>;
    UsbReadPhatVendorBytes(ready: number, addr: number, length: number, data: Uint8Array): Promise<number>;
    UsbReadPhatSpiPage(page: number, out: Uint8Array): Promise<number>;
    UsbReadPhatSpiPageAlt(page: number, out: Uint8Array): Promise<number>;
    UsbReadPhatKeyBlock(page: number, out: Uint8Array): Promise<number>;
    UsbWritePhatVendorBytes(ready: number, addr: number, length: number, data: Uint8Array): Promise<number>;
    UsbWritePhatSpiPage(page: number, data: Uint8Array): Promise<number>;
    UsbWritePhatSpiPageAlt(page: number, data: Uint8Array): Promise<number>;
    UsbExecPhatSpiCommand(
      ready: number,
      features: number,
      count: number,
      mid: number,
      high: number,
    ): Promise<number>;
    ReadPhatSpiFlashId(): Promise<number>;
    ReadPhatSpiFlashChip(): Promise<number>;
    ReportEraseFailure(): number;
    ReportWriteFailure(bank: number, page: number): number;
    ErasePhatSpiFlashChip(): Promise<number>;
    LockPhatSpiStatus(): Promise<number>;
    UnlockPhatSpiStatus(): Promise<number>;
    UnprotectPhatSstFlash(): Promise<void>;
    ReadPhatSpiStatus(): Promise<number>;
    SendPhatSpiWriteEnable(): Promise<number>;
    WritePhatSpiFlashChip(): Promise<number>;
    SendPhatVendorIntro(): Promise<number>;
    SendPhatVendorOutro(): Promise<number>;
    SendCustomVendorIntro(lbaLow: number, command: number): Promise<number>;
    SendLiteonEraseAndGetStatus(): Promise<number>;
    GetPortStatus(): Promise<number>;
    UpdatePhatSpiLockButton(): Promise<void>;
  }
}

/**
 * JF_SPI_WAIT_MS (Form1.h, JungleFlasherEx): Wait*SpiStatus polls for at least this long as well as its count.
 * An object so a test can shorten it; nothing else changes it.
 */
export const spiWait = { ms: 30000 };

/** channelList[ioPortComboBox->SelectedIndex]: with nothing selected the original reads outside the list; here an empty channel. */
function selectedChannel(form: Form1): AtaChannelInfo {
  return form.channelList[form.ioPortComboBox.SelectedIndex] ?? new AtaChannelInfo();
}

/** sprintf("%02X", n). */
function hex02(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

Form1.prototype.WritePhatVendorByte = async function (
  this: Form1,
  port: number,
  device: number,
  ready: number,
  addr: number,
  data: number,
): Promise<number> {
  // WritePhatVendorByte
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
  await WriteReg8(port + 7, 1);
  await WriteReg8(port + 6, device);
  for (let i = 0; i <= timeout; i++) {
    if (GetAsyncKeyState(VK_ESCAPE)) return 1;
    if ((await ReadReg8(port + 7)) === ready) return 0;
  }
  return 1;
};

Form1.prototype.ReadPhatVendorByte = async function (
  this: Form1,
  port: number,
  device: number,
  ready: number,
  addr: number,
  data: Ref,
): Promise<number> {
  // ReadPhatVendorByte
  port &= 0xffff;
  device &= 0xff;
  ready &= 0xff;
  addr &= 0xffff;
  const timeout = port === 0 ? 0x200 : 0x50000;
  let i: number;
  await WriteReg8(port + 6, device);
  await WriteReg8(port + 4, addr & 0xff);
  await WriteReg8(port + 5, (addr & 0xff00) >> 8);
  await WriteReg8(port + 7, 0);
  await WriteReg8(port + 6, device);
  for (i = 0; i <= timeout; i++) {
    if (GetAsyncKeyState(VK_ESCAPE)) return 1;
    if ((await ReadReg8(port + 7)) === ready) break;
  }
  // The original's off-by-one stays (docs/PLAN.md, "Bugs in the original" 4): a timeout leaves i == timeout + 1.
  if (i === timeout) return 1;
  data.value = await ReadReg8(port + 3);
  return 0;
};

Form1.prototype.ReadPhatVendorDword = async function (
  this: Form1,
  port: number,
  device: number,
  _ready: number,
  addr: number,
  data: Uint8Array,
): Promise<number> {
  // ReadPhatVendorDword
  port &= 0xffff;
  device &= 0xff;
  addr &= 0xffff;
  await WriteReg8(port + 6, device);
  await WriteReg8(port + 4, addr & 0xff);
  await WriteReg8(port + 5, (addr & 0xff00) >> 8);
  await WriteReg8(port + 7, 2);
  while ((await ReadReg8(port + 7)) & 0x80);
  let value = (await ReadReg16(port)) & 0xffff;
  data[0] = value & 0xff;
  data[1] = (value & 0xff00) >> 8;
  while ((await ReadReg8(port + 7)) & 0x80);
  value = (await ReadReg16(port)) & 0xffff;
  data[2] = value & 0xff;
  data[3] = (value & 0xff00) >> 8;
  return 0;
};

Form1.prototype.ExecPhatSpiCommand = async function (
  this: Form1,
  port: number,
  device: number,
  ready: number,
  features: number,
  count: number,
  mid: number,
  high: number,
): Promise<number> {
  // ExecPhatSpiCommand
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
  await WriteReg8(port + 7, 4);
  await WriteReg8(port + 6, device);
  // The first wait is 0x50000 polls whatever the port: kept (docs/PLAN.md, "Bugs in the original" 2).
  for (i = 0; i <= 0x50000; i++) {
    if (GetAsyncKeyState(VK_ESCAPE)) return 1;
    if ((await ReadReg8(port + 7)) === ready) break;
  }
  if (i === 0x50000) return 1;
  await WriteReg8(port + 6, device);
  await WriteReg8(port + 7, 5);
  for (i = 0; i <= timeout; i++) {
    if (GetAsyncKeyState(VK_ESCAPE)) return 1;
    if ((await ReadReg8(port + 7)) === ready) return 0;
  }
  return 1;
};

Form1.prototype.WaitPhatSpiStatus = async function (
  this: Form1,
  port: number,
  device: number,
  ready: number,
  want: number,
): Promise<number> {
  // WaitPhatSpiStatus
  port &= 0xffff;
  ready &= 0xff;
  want &= 0xff;
  // `unsigned char status;` is uninitialised in the original; a read that fails leaves the last value.
  const status: Ref = { value: 0 };
  const timeout = port === 0 ? 0x200 : 0x50000;
  const start = performance.now();
  if (ready === 0x73) {
    for (let i = 0; i <= timeout || performance.now() - start < spiWait.ms; i++) {
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      await this.WritePhatVendorByte(port, device, ready, 0, 5);
      await this.ExecPhatSpiCommand(port, device, ready, 0, 1, 0, 1);
      await this.ReadPhatVendorByte(port, device, ready, 1, status);
      if (status.value === want) return 0;
    }
    return 1;
  }
  if (ready === 0x72) {
    for (let j = 0; j <= timeout || performance.now() - start < spiWait.ms; j++) {
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      await this.WritePhatVendorByte(port, device, ready, 0x8800, 5);
      await this.ExecPhatSpiCommand(port, device, ready, 1, 0, 1, 0);
      await this.ReadPhatVendorByte(port, device, ready, 1, status);
      if (status.value === want) return 0;
    }
    return 1;
  }
  return 1;
};

Form1.prototype.PeekPhatVendorByte = async function (
  this: Form1,
  port: number,
  device: number,
  ready: number,
  addr: number,
): Promise<number> {
  // PeekPhatVendorByte
  port &= 0xffff;
  device &= 0xff;
  ready &= 0xff;
  addr &= 0xffff;
  await WriteReg8(port + 6, device);
  await WriteReg8(port + 4, addr & 0xff);
  await WriteReg8(port + 5, (addr & 0xff00) >> 8);
  await WriteReg8(port + 7, 0);
  await WriteReg8(port + 6, device);
  for (let i = 0; i <= 0x50000; i++) {
    if ((await ReadReg8(port + 7)) === ready) break;
  }
  return ReadReg8(port + 3);
};

Form1.prototype.UpdatePhatSpiLockButton = async function (this: Form1): Promise<void> {
  // UpdatePhatSpiLockButton
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const status: Ref = { value: 0 };
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadPhatVendorByte(port, drv, 0x72, 1, status);
  this.logTextBox.AppendText('Spi Status: 0x' + hex02(status.value) + '\r\n');
  const st = status.value;
  if (st === 0x8c) {
    this.spiLockButton.Text = '0x8C';
    this.spiLockButton.Enabled = true;
    this.mainToolTip.SetToolTip(this.spiLockButton, 'Click to clear Spi status register');
  } else if (st === 0) {
    this.spiLockButton.Text = '0x00';
    this.spiLockButton.Enabled = true;
    this.mainToolTip.SetToolTip(this.spiLockButton, 'Click to lock Spi status register');
  }
};

Form1.prototype.SendPhatVendorIntro = async function (this: Form1): Promise<number> {
  // SendPhatVendorIntro
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  if (port) {
    await WriteReg8(port + 6, drive);
    await sleep(250);
    await WriteReg8(port + 6, drive);
  }
  await WriteReg8(port + 3, 0x2a);
  await WriteReg8(port + 7, 0x80);
  await sleep(2);
  if (port) await WriteReg8(port + 6, drive);
  const status = (await ReadReg16(port + 7)) & 0xff;
  await sleep(1);
  return status;
};

Form1.prototype.SendCustomVendorIntro = async function (
  this: Form1,
  lbaLow: number,
  command: number,
): Promise<number> {
  // SendCustomVendorIntro
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  if (port) await sleep(250);
  await WriteReg8(port + 6, drive);
  await WriteReg8(port + 3, lbaLow & 0xff);
  await WriteReg8(port + 7, command & 0xff);
  await sleep(2);
  await WriteReg8(port + 6, drive);
  const status = (await ReadReg16(port + 7)) & 0xff;
  await sleep(1);
  return status;
};

Form1.prototype.SendLiteonEraseAndGetStatus = async function (this: Form1): Promise<number> {
  // SendLiteonEraseAndGetStatus
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  await WriteReg8(port + 6, drive);
  await sleep(250);
  await WriteReg8(port + 6, drive);
  await WriteReg8(port + 3, 0x2e);
  await WriteReg8(port + 7, 0x80);
  await sleep(2);
  await WriteReg8(port + 6, drive);
  const status = (await ReadReg16(port + 7)) & 0xff;
  await sleep(1);
  return status;
};

Form1.prototype.SendPhatVendorOutro = async function (this: Form1): Promise<number> {
  // SendPhatVendorOutro
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  let status: number;
  if (port === 0) {
    await WriteReg8(port + 7, 0x81);
    await WriteReg8(port + 8, 4);
    await sleep(1);
    await WriteReg8(port + 8, 0);
    await sleep(100);
    status = await ReadReg8(7);
  } else {
    await WriteReg8(port + 6, drive);
    await WriteReg8(port + 7, 0x81);
    await WriteReg8(port + 6, drive);
    await WriteReg8(port + 7, 8);
    status = (await ReadReg16(port + 7)) & 0xff;
  }
  await sleep(350);
  return status;
};

Form1.prototype.GetPortStatus = async function (this: Form1): Promise<number> {
  // GetPortStatus
  const channel = selectedChannel(this);
  const drive = channel.drive;
  const port = channel.port;
  this.logTextBox.AppendText('\r\n' + 'Getting Status from port ' + this.keyPortAddressLabel.Text + '\r\n');
  await WriteReg8(port + 6, drive);
  await sleep(20);
  const status = (await ReadReg16(port + 7)) & 0xff;
  await sleep(1);
  return status;
};

/**
 * The shape the original repeats in UsbReadPhatVendorBytes, UsbWritePhatVendorBytes and UsbExecPhatSpiCommand: up
 * to 8 tries; `check` is the original's chain of tests on the reply: 1 done, 0 give up (a fall out of the loop,
 * with the retry label not taken), -1 try again.
 */
async function phatTransfer(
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

Form1.prototype.UsbReadPhatVendorBytes = async function (
  this: Form1,
  ready: number,
  addr: number,
  length: number,
  data: Uint8Array,
): Promise<number> {
  // UsbReadPhatVendorBytes
  ready &= 0xff;
  length &= 0xff;
  addr &= 0xffff;
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  cmd[0] = 0x50;
  cmd[1] = ready;
  cmd[3] = length;
  cmd[4] = addr & 0xff;
  cmd[5] = (addr & 0xff00) >> 8;
  return phatTransfer(this, cmd, 6, reply, length + 6, () => {
    if (reply[0] === 0x50 && reply[2] === ready) {
      data.set(reply.subarray(6, 6 + length));
      return 1;
    }
    // The original tests the echo against 0x51 (docs/PLAN.md, "Bugs in the original" 5): the net effect is a retry.
    if (reply[0] !== 0x51) return -1;
    if (reply[2] !== ready) return -1;
    return 0;
  });
};

/** The three page reads ('S', 'c' and the key block 0x93) differ in the command, the reply's size and the chunk sizes. */
async function usbReadPhatPage(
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

Form1.prototype.UsbReadPhatSpiPage = function (this: Form1, page: number, out: Uint8Array): Promise<number> {
  // UsbReadPhatSpiPage ('S'; the page argument is the drive's ready status, as ReadPhatSpiFlashChip passes it)
  return usbReadPhatPage(0x53, 286, 58, 24, page, out);
};

Form1.prototype.UsbReadPhatSpiPageAlt = function (
  this: Form1,
  page: number,
  out: Uint8Array,
): Promise<number> {
  // UsbReadPhatSpiPageAlt ('c')
  return usbReadPhatPage(0x63, 294, 56, 32, page, out);
};

Form1.prototype.UsbReadPhatKeyBlock = function (this: Form1, page: number, out: Uint8Array): Promise<number> {
  // UsbReadPhatKeyBlock (0x93)
  return usbReadPhatPage(0x93, 286, 58, 24, page, out);
};

Form1.prototype.UsbWritePhatVendorBytes = async function (
  this: Form1,
  ready: number,
  addr: number,
  length: number,
  data: Uint8Array,
): Promise<number> {
  // UsbWritePhatVendorBytes
  ready &= 0xff;
  length &= 0xff;
  addr &= 0xffff;
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  cmd[0] = 0x51;
  cmd[1] = ready;
  cmd[3] = length;
  cmd[4] = addr & 0xff;
  cmd[5] = (addr & 0xff00) >> 8;
  cmd.set(data.subarray(0, length), 6);
  return phatTransfer(this, cmd, length + 6, reply, 6, () => {
    if (reply[0] === 0x51 && reply[2] === ready) return 1;
    if (reply[0] !== 0x51) return -1;
    if (reply[2] !== ready) return -1;
    return 0;
  });
};

Form1.prototype.UsbWritePhatSpiPage = async function (
  this: Form1,
  page: number,
  data: Uint8Array,
): Promise<number> {
  // UsbWritePhatSpiPage ('T')
  page &= 0xff;
  const cmd = new Uint8Array(512);
  const resp = new Uint8Array(64);
  let tries = 0;
  cmd[0] = 0x54;
  cmd[1] = page;
  cmd.set(data.subarray(0, 260), 2);
  for (;;) {
    if (tries === 8) return 0;
    if ((await usb_bulk_write(usbState.handle, 1, cmd, 262, 1000)) === 262) {
      if ((await usb_bulk_read(usbState.handle, 0x81, resp, 2, 1000)) === 2) {
        if (resp[0] === 0x54 && resp[1] === page) return 1;
        if (resp[0] !== 0x54) {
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
};

Form1.prototype.UsbWritePhatSpiPageAlt = async function (
  this: Form1,
  page: number,
  data: Uint8Array,
): Promise<number> {
  // UsbWritePhatSpiPageAlt ('d')
  page &= 0xff;
  const cmd = new Uint8Array(512);
  const resp = new Uint8Array(64);
  let tries = 0;
  cmd[0] = 0x64;
  cmd[1] = page;
  cmd[2] = 0;
  cmd[3] = 0;
  cmd.set(data.subarray(0, 260), 4);
  for (;;) {
    if (tries === 8) return 0;
    if ((await usb_bulk_write(usbState.handle, 1, cmd, 264, 5000)) === 264) {
      if ((await usb_bulk_read(usbState.handle, 0x81, resp, 6, 5000)) === 6) {
        if (resp[0] === 0x64 && resp[1] === 0x58) return 1;
        if (resp[0] !== 0x64) {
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
};

Form1.prototype.UsbExecPhatSpiCommand = async function (
  this: Form1,
  ready: number,
  features: number,
  count: number,
  mid: number,
  high: number,
): Promise<number> {
  // UsbExecPhatSpiCommand
  ready &= 0xff;
  const cmd = new Uint8Array(64);
  const reply = new Uint8Array(64);
  cmd[0] = 0x52;
  cmd[1] = ready;
  cmd[3] = features & 0xff;
  cmd[4] = count & 0xff;
  cmd[5] = mid & 0xff;
  cmd[6] = high & 0xff;
  return phatTransfer(this, cmd, 7, reply, 7, () => {
    if (reply[0] === 0x52 && reply[2] === ready) return 1;
    // The original tests against 0x51 here (docs/PLAN.md, "Bugs in the original" 5): the net effect is a retry.
    if (reply[0] !== 0x51) return -1;
    if (reply[2] !== ready) return -1;
    return 0;
  });
};

Form1.prototype.ReadPhatSpiFlashId = async function (this: Form1): Promise<number> {
  // ReadPhatSpiFlashId
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const hi: Ref = { value: 0 };
  const lo: Ref = { value: 0 };
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 0x90);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8801, 0);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8802, 0);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8803, 0);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 4, 0, 2, 0);
  await sleep(200);
  await this.ReadPhatVendorByte(port, drv, 0x72, 0x8804, lo);
  await this.ReadPhatVendorByte(port, drv, 0x72, 0x8805, hi);
  return (hi.value | (lo.value << 8)) & 0xffff;
};

Form1.prototype.ReadPhatSpiFlashChip = async function (this: Form1): Promise<number> {
  // ReadPhatSpiFlashChip
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const data = Uint8Array.of(3, 0, 0, 0);
  const image = new Uint8Array(0x40000);
  const buf = new Uint8Array(256);
  const one: Ref = { value: 0 };
  for (let bank = 0; bank < 4; bank++) {
    this.logTextBox.AppendText('\r\n' + 'Reading Bank ' + String(bank) + ': ');
    this.ck3cpLine1 = 'Reading Bank ' + String(bank) + ': ';
    this.ck3cpLine2 = '';
    data[1] = bank;
    for (let page = 0; page < 0x100; page++) {
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      data[2] = page;
      const rem = page % 16;
      if (rem === 0) {
        this.logTextBox.AppendText('.');
        this.ck3cpLine2 = this.ck3cpLine2 + '.';
        await Application.DoEvents();
      }
      if (port === 0) {
        if ((await this.UsbWritePhatVendorBytes(0x72, 0, 4, data)) === 0) return 1;
        if ((await this.UsbExecPhatSpiCommand(0x72, 4, 0, 0, 1)) === 0) return 1;
        if ((await this.UsbReadPhatSpiPage(0x72, buf)) === 0) return 1;
      } else {
        await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 3);
        await this.WritePhatVendorByte(port, drv, 0x72, 0x8801, bank);
        await this.WritePhatVendorByte(port, drv, 0x72, 0x8802, page);
        await this.WritePhatVendorByte(port, drv, 0x72, 0x8803, 0);
        await this.ExecPhatSpiCommand(port, drv, 0x72, 4, 0, 0, 1);
        for (let j = 4; j < 0x104; j++) {
          await this.ReadPhatVendorByte(port, drv, 0x72, j + 0x8800, one);
          buf[j - 4] = one.value;
        }
      }
      image.set(buf.subarray(0, 0x100), page * 0x100 + bank * 0x10000);
    }
  }
  this.logTextBox.AppendText('\r\n');
  this.ck3cpLine1 = 'Done! ';
  this.ck3cpLine2 = '';
  this.slotData[2]!.image.set(image.subarray(0, 0x40000));
  return 0;
};

Form1.prototype.ReportEraseFailure = function (this: Form1): number {
  // ReportEraseFailure (JungleFlasherEx)
  this.logTextBox.AppendText('\r\n' + 'Erase did not complete!' + '\r\n');
  return 0;
};

Form1.prototype.ReportWriteFailure = function (this: Form1, bank: number, page: number): number {
  // ReportWriteFailure (JungleFlasherEx)
  this.logTextBox.AppendText(
    '\r\n' + 'Write failed at bank ' + String(bank) + ', page ' + String(page) + '\r\n',
  );
  return 1;
};

Form1.prototype.ErasePhatSpiFlashChip = async function (this: Form1): Promise<number> {
  // ErasePhatSpiFlashChip
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  this.logTextBox.AppendText('\r\n' + 'Sending Chip Erase to Port ' + this.keyPortAddressLabel.Text + '\r\n');
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 6);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  if ((await this.WaitPhatSpiStatus(port, drv, 0x72, 2)) === 1) return this.ReportEraseFailure();
  if (this.flashVendorIdLabel.Text === '0xBF') await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 0x60);
  else if (this.flashVendorIdLabel.Text === '0x1F')
    await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 0x62);
  else await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 0xc7);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  this.logTextBox.AppendText('Erasing:');
  this.ck3cpLine1 = 'Erasing Chip: ';
  this.ck3cpLine2 = '';
  if ((await this.WaitPhatSpiStatus(port, drv, 0x72, 0)) === 1) return this.ReportEraseFailure();
  this.logTextBox.AppendText('\r\n');
  return 1;
};

Form1.prototype.LockPhatSpiStatus = async function (this: Form1): Promise<number> {
  // LockPhatSpiStatus
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const st: Ref = { value: 0 };
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadPhatVendorByte(port, drv, 0x72, 1, st);
  if (st.value === 0x8c) {
    this.logTextBox.AppendText('Spi Status: 0x8C.. Already locked !' + '\r\n');
    return 0;
  }
  if (st.value === 0x8e) {
    this.logTextBox.AppendText('Spi Status: 0x8E.. Already locked !' + '\r\n');
    return 0;
  }
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 6);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 1);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8801, 0x8c);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 2, 0, 0, 0);
  await sleep(500);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadPhatVendorByte(port, drv, 0x72, 1, st);
  if (st.value & 0x80) {
    this.logTextBox.AppendText('Spi Status: 0x8C' + '\r\n');
    return 1;
  }
  return 0;
};

Form1.prototype.UnlockPhatSpiStatus = async function (this: Form1): Promise<number> {
  // UnlockPhatSpiStatus
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const st: Ref = { value: 0x8c };
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 6);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 1);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8801, 0);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 2, 0, 0, 0);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadPhatVendorByte(port, drv, 0x72, 1, st);
  this.flashTypeLabel.Text = 'Spi Status register 0x' + hex02(st.value);
  if ((st.value & 0x80) === 0) {
    await sleep(500);
    await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 5);
    await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
    await this.ReadPhatVendorByte(port, drv, 0x72, 1, st);
    if (st.value === 0) {
      this.logTextBox.AppendText('.' + '\r\n' + 'Spi Status: 0x00' + '\r\n');
      this.spiLockButton.Text = '0x00';
      this.spiLockButton.Enabled = true;
      this.mainToolTip.SetToolTip(this.spiLockButton, 'Click to lock Spi status register');
      return 1;
    }
  }
  return 0;
};

Form1.prototype.UnprotectPhatSstFlash = async function (this: Form1): Promise<void> {
  // UnprotectPhatSstFlash
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 0x50);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 1);
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8801, 0);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 2, 0, 0, 0);
};

Form1.prototype.ReadPhatSpiStatus = async function (this: Form1): Promise<number> {
  // ReadPhatSpiStatus
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  const value: Ref = { value: 0 };
  await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 5);
  await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 1, 0);
  await this.ReadPhatVendorByte(port, drv, 0x72, 1, value);
  return value.value;
};

Form1.prototype.SendPhatSpiWriteEnable = async function (this: Form1): Promise<number> {
  // SendPhatSpiWriteEnable
  const data = Uint8Array.of(6, 0, 0, 0);
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  if (port === 0) {
    if ((await this.UsbWritePhatVendorBytes(0x72, 0, 4, data)) === 0) return 1;
    if ((await this.UsbExecPhatSpiCommand(0x72, 1, 0, 0, 0)) === 0) return 1;
  } else {
    await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 6);
    await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
  }
  return 0;
};

Form1.prototype.WritePhatSpiFlashChip = async function (this: Form1): Promise<number> {
  // WritePhatSpiFlashChip
  const data = new Uint8Array(260);
  const image = new Uint8Array(0x40000);
  data[0] = 2;
  image.set(this.slotData[1]!.image.subarray(0, 0x40000));
  const channel = selectedChannel(this);
  const drv = channel.drive;
  const port = channel.port;
  for (let bank = 0; bank < 4; bank++) {
    this.logTextBox.AppendText('Writing Bank ' + String(bank) + ': ');
    this.ck3cpLine1 = 'Writing Bank ' + String(bank) + ': ';
    this.ck3cpLine2 = '';
    data[1] = bank;
    for (let page = 0; page < 0x100; page++) {
      if (GetAsyncKeyState(VK_ESCAPE)) {
        this.logTextBox.AppendText('\r\n' + 'Aborted by User!' + '\r\n');
        return 1;
      }
      const rem = page % 16;
      if (rem === 0) {
        this.logTextBox.AppendText('.');
        this.ck3cpLine2 = this.ck3cpLine2 + '.';
        await Application.DoEvents();
      }
      if (port === 0) {
        data[2] = page;
        const at = page * 0x100 + bank * 0x10000;
        data.set(image.subarray(at, at + 0x100), 4);
        if ((await this.UsbWritePhatSpiPage(0x72, data)) === 0) return this.ReportWriteFailure(bank, page);
      } else {
        await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 6);
        await this.ExecPhatSpiCommand(port, drv, 0x72, 1, 0, 0, 0);
        if ((await this.WaitPhatSpiStatus(port, drv, 0x72, 2)) === 1)
          return this.ReportWriteFailure(bank, page);
        await this.WritePhatVendorByte(port, drv, 0x72, 0x8800, 2);
        await this.WritePhatVendorByte(port, drv, 0x72, 0x8801, bank);
        await this.WritePhatVendorByte(port, drv, 0x72, 0x8802, page);
        await this.WritePhatVendorByte(port, drv, 0x72, 0x8803, 0);
        for (let j = 0; j < 0x100; j++)
          await this.WritePhatVendorByte(
            port,
            drv,
            0x72,
            j + 0x8804,
            image[j + page * 0x100 + bank * 0x10000]!,
          );
        await this.ExecPhatSpiCommand(port, drv, 0x72, 4, 1, 0, 0);
        if ((await this.WaitPhatSpiStatus(port, drv, 0x72, 0)) === 1)
          return this.ReportWriteFailure(bank, page);
      }
    }
    this.logTextBox.AppendText('\r\n');
    this.ck3cpLine1 = 'Done! ';
    this.ck3cpLine2 = '';
  }
  return 0;
};
