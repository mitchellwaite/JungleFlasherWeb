// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// Sleep takes no time (the half tray's, the delay's dots, the ATAPI layer's), but for the A8 sequence's wait for a
// ready drive (25 ms polls, in real time); the clock is the real one.
vi.mock('../../src/time', () => ({
  sleep: (ms: number) =>
    ms === 25 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve(),
  timeGetTime: () => performance.now(),
}));

import { CheckState } from '../../src/forms/core';
import { Pl2303 } from '../../src/usb/pl2303';
import { SIM_PHAT_KEY } from '../../src/usb/sim';
import { startForm } from './helpers';
import {
  FOLDER_PATH,
  failA8From,
  giveFolder,
  noErase,
  packetsSent,
  same,
  startExploit,
} from './exploitHelpers';

afterEach(() => {
  vi.restoreAllMocks();
});

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');

describe('the DVDKey 32 button on a simulated exploitable drive with the CK3i', () => {
  it('sends the packets, reads the frame, verifies the key and saves the five files', async () => {
    const s = await startExploit({ profile: 'liteon-phat-74850c' });
    const { form, mock, drive, ck3i } = s;
    const folder = giveFolder(form);
    const erase = noErase(form);
    await form.dvdKey32Button_Click();

    // The packets: 0x300 A8 and 0x100 FD through the adapter, the drive was powered on with the tray open.
    expect(packetsSent(mock, 0xa8)).toBe(0x300);
    expect(packetsSent(mock, 0xfd)).toBe(0x100);
    expect(drive.trayOpen).toBe(true);
    expect(ck3i!.lineCoding).toEqual({ baud: 115200, stopBits: 0, parity: 0, dataBits: 8 });
    expect(ck3i!.opened).toBe(false); // CloseHandle

    const log = form.logTextBox.Text;
    expect(log).toContain(
      'Sending DVDKey request to I/O port ' + form.keyPortAddressLabel.Text + ' and CK3i\r\n\r\n',
    );
    expect(log).toContain(' Serial Data looks ok,  key returned: ');
    expect(log).toContain('\r\nExtracted drive key passed Verification !\r\n\r\n');
    expect(form.driveKeyStatusLabel.Text).toBe('Good');
    expect(form.driveKeyLabel.Text).toBe(hex(SIM_PHAT_KEY));
    expect(log).toContain('key returned: ' + form.driveKeyLabel.Text + '\r\n');
    expect(same(form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
    expect(new TextDecoder().decode(form.slotPointers[2]!.firmwareVersion.slice(0, 16))).toBe(
      'DVDKey32 extract',
    );
    expect(form.slotPointers[2]!.firmwareVersion.slice(16).every((b) => b === 0)).toBe(true);

    expect([...folder.files.keys()].sort()).toEqual(
      ['Dummy.bin', 'Identify.bin', 'Inquiry.bin', 'Key.bin', 'Serial.bin'].sort(),
    );
    expect(same(folder.bytes('Key.bin'), SIM_PHAT_KEY)).toBe(true);
    expect(log).toContain('Key data saved to ' + FOLDER_PATH + '\\Key.bin\r\n');
    expect(log).toContain('\r\nDummy.bin file saved to ' + FOLDER_PATH + '\\Dummy.bin\r\n');
    expect(same(folder.bytes('Dummy.bin')?.slice(0xa030, 0xa040), SIM_PHAT_KEY)).toBe(true);
    expect(new TextDecoder().decode(folder.bytes('Dummy.bin')!.slice(0x5fc0, 0x5fd0))).toBe(
      'DVDKey32 extract',
    );
    // The Target key (slot 1) is empty: it doesn't verify and nothing is erased.
    expect(erase).not.toHaveBeenCalled();
    // The dummy parses as the drive's revision (the profile's INQUIRY is JungleFlasher's own table's), so loading
    // it as the Source auto-loads LT-Plus from the job folder's firmware folder, as the original does; the test
    // folder has none.
    expect(boxesOf(s)).toEqual([
      {
        text: "Can't open file " + FOLDER_PATH + '\\firmware\\LTPlus-748v1.1.bin',
        caption: 'Auto-Load iXtreme',
      },
    ]);
    expect(form.dvdKey32Button.Enabled).toBe(true);
  });

  it('with Dummy Only leaves Key.bin and the other three files out', async () => {
    const s = await startExploit();
    const folder = giveFolder(s.form);
    noErase(s.form);
    s.form.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    await s.form.dvdKey32Button_Click();
    expect([...folder.files.keys()]).toEqual(['Dummy.bin']);
    expect(s.form.driveKeyStatusLabel.Text).toBe('Good');
  });

  it('with no working folder erases nothing and asks nothing but the save dialog', async () => {
    const s = await startExploit();
    const erase = noErase(s.form);
    expect(s.form.hasBackupFolder).toBe(false);
    s.form.VerifyDriveKey = vi.fn().mockResolvedValue(1); // even a Target key that would verify
    await s.form.dvdKey32Button_Click();
    expect(erase).not.toHaveBeenCalled();
    expect(s.form.logTextBox.Text).not.toContain('Proceeding with LO-Erase');
    expect(s.form.driveKeyStatusLabel.Text).toBe('Good');
  });

  it('with a working folder and a verifying Target key goes on to Lite-On Erase (simulator only)', async () => {
    const s = await startExploit();
    giveFolder(s.form);
    const erase = noErase(s.form);
    s.form.slotPointers[1]!.key.set(SIM_PHAT_KEY);
    await s.form.dvdKey32Button_Click();
    expect(s.form.keyDvdKeyStatusLabel.Text).toBe('Verified');
    expect(s.form.mtkDvdKeyStatusLabel.Text).toBe('Verified');
    expect(s.form.mainTabControl.SelectedTab).toBe(s.form.Benq);
    expect(s.form.logTextBox.Text).toContain(
      'Target Key verified, thanks C4eva' + '\r\n' + 'Proceeding with LO-Erase' + '\r\n',
    );
    expect(erase).toHaveBeenCalledTimes(1);
  });

  it('runs the real Lite-On Erase on the simulated drive when the Target key verifies', async () => {
    const s = await startExploit();
    giveFolder(s.form);
    s.form.slotPointers[1]!.key.set(SIM_PHAT_KEY);
    await s.form.dvdKey32Button_Click();
    expect(s.form.logTextBox.Text).toContain('Proceeding with LO-Erase\r\n');
    // The simulated drive's flash is blank after the erase.
    expect(s.phat.flash.data.every((b) => b === 0xff)).toBe(true);
  });

  it('delays by Delay32 seconds with a dot every 250 ms', async () => {
    const s = await startExploit({ values: { Xswitch: '1', Delay32: '5' } });
    await s.form.dvdKey32Button_Click();
    expect(s.form.logTextBox.Text).toContain('DVDkey delayed by 5 seconds\r\n' + '.'.repeat(20) + '\r\n');
  });

  it('delays by 20 seconds at most', async () => {
    const s = await startExploit({ values: { Xswitch: '1', Delay32: '30' } });
    await s.form.dvdKey32Button_Click();
    expect(s.form.logTextBox.Text).toContain('DVDkey delayed by 30 seconds\r\n' + '.'.repeat(80) + '\r\n');
  });

  it('writes the value 0 when there is no Delay32, as the original does, and does not delay', async () => {
    const s = await startExploit();
    await s.form.dvdKey32Button_Click();
    expect(s.form.logTextBox.Text).not.toContain('delayed');
    expect(JSON.parse(localStorage.getItem('jf:HKCU\\JungleFlasher') ?? '{}')).toMatchObject({
      Delay32: '0',
    });
  });

  it('says "Serial Data is bad" when the drive sends nothing', async () => {
    // A drive that is not exploitable ignores the packets.
    const s = await startExploit({ profile: 'liteon-phat' });
    const folder = giveFolder(s.form);
    const erase = noErase(s.form);
    await s.form.dvdKey32Button_Click();
    expect(s.form.logTextBox.Text).toContain(' Serial Data is bad, \r\n');
    expect(s.form.logTextBox.Text).toContain('\r\nDVDkey files extraction aborted! \r\n\r\n');
    expect(boxesOf(s)).toEqual([{ text: '***WARNING*** Serial Data is bad', caption: 'DVDKey32' }]);
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
    expect(s.form.driveKeyLabel.Text).toBe(' ');
    expect(folder.files.size).toBe(0);
    expect(erase).not.toHaveBeenCalled();
    expect(s.ck3i!.opened).toBe(false);
  });

  it('says "Serial Data is bad" for a frame of the wrong shape, and shows the status "Bad" meanwhile', async () => {
    const s = await startExploit();
    s.phat.benq = () => ({ frame: new Uint8Array(24).fill(0x11), data: null });
    const erase = noErase(s.form);
    s.form.VerifyDriveKey = vi.fn().mockResolvedValue(1);
    await s.form.dvdKey32Button_Click();
    expect(s.form.driveKeyStatusLabel.Text).toBe(' '); // "Bad", then the caller's blank, as in the original
    expect(s.form.logTextBox.Text).toContain(' Serial Data is bad, \r\n');
    expect(s.form.VerifyDriveKey).not.toHaveBeenCalled();
    expect(erase).not.toHaveBeenCalled();
  });

  it('a key that fails verification is "bad", with its log line, and no files are saved', async () => {
    const s = await startExploit();
    const folder = giveFolder(s.form);
    noErase(s.form);
    s.form.VerifyDriveKey = vi.fn().mockResolvedValue(0);
    await s.form.dvdKey32Button_Click();
    expect(s.form.logTextBox.Text).toContain(' Serial Data looks ok,  key returned: ');
    expect(s.form.logTextBox.Text).toContain('\r\nExtracted drive key failed Verification !\r\n\r\n');
    expect(s.form.logTextBox.Text).toContain('\r\nDVDkey files extraction aborted! \r\n\r\n');
    expect(s.form.driveKeyLabel.Text).toBe(' ');
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
    expect(folder.files.size).toBe(0);
    expect(s.form.slotPointers[2]!.key.every((b) => b === 0)).toBe(true);
  });

  it("fails to open the kit port with the original's line, after the packets were sent", async () => {
    const s = await startExploit();
    const half = s.form.HalfTrayViaComDevice.bind(s.form);
    s.form.HalfTrayViaComDevice = async () => {
      const result = await half();
      vi.spyOn(Pl2303, 'open').mockResolvedValue(null);
      return result;
    };
    await s.form.dvdKey32Button_Click();
    expect(s.form.logTextBox.Text).toContain('\r\nFailed to open com port CK3i\r\n');
    expect(s.form.logTextBox.Text).toContain('\r\nDVDkey files extraction aborted! \r\n\r\n');
    expect(packetsSent(s.mock, 0xa8)).toBe(0x300);
    expect(packetsSent(s.mock, 0xfd)).toBe(0);
  });

  it('with no kit asks for the half open tray, and has no port to open', async () => {
    const s = await startExploit({ kit: false });
    await s.form.dvdKey32Button_Click();
    expect(boxesOf(s)).toEqual([{ text: 'Power on drive with tray half open.', caption: 'DVDKey32' }]);
    expect(s.form.logTextBox.Text).toContain(
      'Sending DVDKey request to I/O port ' + s.form.keyPortAddressLabel.Text + ' and \r\n\r\n',
    );
    expect(s.form.logTextBox.Text).toContain('\r\nFailed to open com port \r\n');
  });

  it('with no kit, a user who powers the drive on with the tray half open gets nothing more than the port failure', async () => {
    const s = await startExploit({
      kit: false,
      answer: (_text, drive) => {
        drive.openTray();
        drive.powerCycle();
      },
    });
    await s.form.dvdKey32Button_Click();
    expect(s.phat.exploit.armed).toBe(true);
    expect(s.form.logTextBox.Text).toContain('Failed to open com port');
  });
});

describe('the DVDKey 32 button when an A8 command fails (bug 24, a JungleFlasherWeb change)', () => {
  it('with no kit and the drive still off at OK, stops at the first A8 with its line, then the abort', async () => {
    const s = await startExploit({ kit: false });
    const a8 = failA8From(s.form, 1);
    await s.form.dvdKey32Button_Click();
    expect(a8.a8).toBe(1);
    expect(boxesOf(s)).toEqual([{ text: 'Power on drive with tray half open.', caption: 'DVDKey32' }]);
    expect(s.form.logTextBox.Text).toContain(
      ' and \r\n\r\n\r\nA8 command 1 of 768 failed! Is the drive powered on?\r\n\r\nDVDkey files extraction aborted! \r\n\r\n',
    );
    expect(s.form.logTextBox.Text).not.toContain('Failed to open com port');
    expect(packetsSent(s.mock, 0xfd)).toBe(0);
  });

  it('with the CK3i, a failure part way stops there: no FD packets, the kit port never opened', async () => {
    const s = await startExploit({ kit: true });
    const a8 = failA8From(s.form, 500);
    const open = vi.spyOn(Pl2303, 'open');
    await s.form.dvdKey32Button_Click();
    expect(a8.a8).toBe(500);
    expect(packetsSent(s.mock, 0xa8)).toBe(499);
    expect(packetsSent(s.mock, 0xfd)).toBe(0);
    // Once, by the half tray (OpenCk3iPort); ReadDriveKeyViaComPort's own open never comes.
    expect(open).toHaveBeenCalledTimes(1);
    expect(s.form.logTextBox.Text).toContain('A8 command 500 of 768 failed! Is the drive powered on?');
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
  });
});

describe('the DVDKey 32 button and a drive left off (bug 24, a JungleFlasherWeb change)', () => {
  it('with the CK3i, a drive that loses power during the FD commands: the first slow FD ends the read, the kit port closed', async () => {
    const s = await startExploit({ kit: true });
    const send = s.form.SendX360UsbCommand.bind(s.form);
    let fds = 0;
    s.form.SendX360UsbCommand = async (command: number) => {
      if (command === 10 && ++fds === 10) s.drive.setPowered(false);
      return send(command);
    };
    await s.form.dvdKey32Button_Click();
    expect(fds).toBe(10);
    expect(s.form.logTextBox.Text).toContain(
      '\r\nFD command 10 of 256 failed! Is the drive powered on?\r\n\r\nDVDkey files extraction aborted! \r\n\r\n',
    );
    expect(s.ck3i!.portOpen).toBe(false);
    s.drive.setPowered(true);
  }, 20_000);

  it('with no kit and the drive left off at OK: no A8 is sent, "Drive not ready" after 5 s, then the abort', async () => {
    const s = await startExploit({
      kit: false,
      answer: (_text, drive) => {
        drive.openTray();
        drive.setPowered(false);
      },
    });
    const start = performance.now();
    await s.form.dvdKey32Button_Click();
    expect(performance.now() - start).toBeGreaterThan(4900);
    expect(s.form.logTextBox.Text).toContain(
      '\r\nDrive not ready after 5 seconds! Is the drive powered on?\r\n\r\nDVDkey files extraction aborted! \r\n\r\n',
    );
    expect(packetsSent(s.mock, 0xa8)).toBe(0);
    expect(s.form.logTextBox.Text).not.toContain('Failed to open com port');
    s.drive.setPowered(true);
  }, 20_000);
});

describe('the DVDKey 32 button without a usable drive', () => {
  it("stops on no drive with the original's line and box", async () => {
    const s = await startForm('mock=no-drive');
    s.form.logTextBox.Text = '';
    s.boxes.length = 0;
    await s.form.dvdKey32Button_Click();
    expect(s.form.logTextBox.Text).toContain(
      '\r\nNo Drive Detected! DVDkey files extraction aborted! \r\n\r\n',
    );
    expect(s.boxes).toEqual([
      { text: '        No Drive Detected!\nDVDkey files extraction aborted! ', caption: 'DVDkey Extract' },
    ]);
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
    expect(s.form.driveKeyLabel.Text).toBe(' ');
    expect(s.form.dvdKey32Button.Enabled).toBe(true);
  });

  it('stops on a drive in vendor mode, before any packet', async () => {
    const s = await startForm('mock=liteon-phat-83850c', (mock) => {
      mock.adapters[0]!.drive.vendorStatus = 0x72;
    });
    s.form.logTextBox.Text = '';
    s.boxes.length = 0;
    await s.form.dvdKey32Button_Click();
    expect(s.form.logTextBox.Text).toContain(
      '\r\nDrive in Vendor Mode! DVDkey files extraction aborted! \r\n\r\n',
    );
    expect(s.boxes).toEqual([
      { text: '        Drive in Vendor Mode!\nDVDkey files extraction aborted! ', caption: 'DVDkey Extract' },
    ]);
    expect(packetsSent(s.mock, 0xa8)).toBe(0);
  });
});

/** The boxes shown since the test started. */
function boxesOf(s: { boxes: { text: string; caption: string }[] }): { text: string; caption: string }[] {
  return s.boxes;
}
