// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';

// Sleep takes no time, but for the A8 sequence's wait for a ready drive (DRIVE_READY_POLL_MS, 25 ms), which polls
// in real time so that a drive left off is waited for without a flood of packets; the clock is the real one.
vi.mock('../../src/time', () => ({
  sleep: (ms: number) =>
    ms === 25 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve(),
  timeGetTime: () => performance.now(),
}));
// The open dialog: each test says what it answers.
const dialog = vi.hoisted(() => ({ next: null as unknown, asked: [] as unknown[][] }));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  openFileDialog: (...args: unknown[]) => {
    dialog.asked.push(args);
    return Promise.resolve(dialog.next);
  },
}));

import { CheckState, Cursors, setErrorReporter } from '../../src/forms/core';
import { liteonInq7491_u, liteonInq8505_r, liteonInq9302 } from '../../src/generated/data/form1_data';
import { SIM_LO83_IV, SIM_LO83_KEYS, SIM_PHAT_KEY, type SimDrive } from '../../src/usb/sim';
import {
  FOLDER_PATH,
  failA8From,
  giveFolder,
  noErase,
  packetsSent,
  same,
  startExploit,
} from './exploitHelpers';
import { startForm } from './helpers';
import type { Form1 } from '../../src/app/index';

afterEach(() => {
  vi.restoreAllMocks();
  dialog.next = null;
  dialog.asked.length = 0;
});

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');

const FAILED = '\r\nLO83info extraction Failed! \r\n\r\n';

/** Runs `change` on the form's ReadLiteonSecretInquiry's result: the slot's Lite-On INQUIRY as the drive "gave" it. */
function afterSecretInquiry(form: Form1, change: () => void): void {
  const original = form.ReadLiteonSecretInquiry.bind(form);
  form.ReadLiteonSecretInquiry = async () => {
    const result = await original();
    change();
    return result;
  };
}

describe('the LO83info button on a simulated exploitable drive with the CK3i', () => {
  it('sends the packets, reads the 112 bytes, decrypts and verifies the key and saves the files', async () => {
    const s = await startExploit();
    const { form, mock, drive } = s;
    const folder = giveFolder(form);
    const erase = noErase(form);
    await form.lo83InfoButton_Click();

    expect(packetsSent(mock, 0xa8)).toBe(0x300);
    expect(drive.trayOpen).toBe(true);
    const log = form.logTextBox.Text;
    expect(log).toContain(
      'Sending LO83info request to I/O port ' + form.keyPortAddressLabel.Text + '\r\n\r\n',
    );
    expect(log).toContain('\r\nExtracted drive key ' + hex(SIM_PHAT_KEY) + '\r\n');
    expect(log).toContain('Extracted drive key Passed Verification !\r\n\r\n');
    expect(form.driveKeyStatusLabel.Text).toBe('Good');
    expect(form.driveKeyLabel.Text).toBe(hex(SIM_PHAT_KEY));
    expect(same(form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
    // The 112 bytes sit in the slot from liteonKeys on: five keys, liteonIv, liteonKeyEnc.
    const slot = form.slotPointers[2]!;
    expect(same(slot.liteonKeys.slice(0, 0x50), Uint8Array.from(SIM_LO83_KEYS.flatMap((k) => [...k])))).toBe(
      true,
    );
    expect(same(slot.liteonIv.slice(0, 16), SIM_LO83_IV)).toBe(true);
    expect(new TextDecoder().decode(slot.firmwareVersion.slice(0, 16))).toBe('LO83info Extract');
    expect(slot.firmwareVersion.slice(16).every((b) => b === 0)).toBe(true);

    expect([...folder.files.keys()].sort()).toEqual(
      ['Dummy.bin', 'Identify.bin', 'Inquiry.bin', 'Key.bin', 'Serial.bin'].sort(),
    );
    expect(same(folder.bytes('Key.bin'), SIM_PHAT_KEY)).toBe(true);
    expect(same(folder.bytes('Dummy.bin')?.slice(0xa030, 0xa040), SIM_PHAT_KEY)).toBe(true);
    expect(erase).not.toHaveBeenCalled();
    // The dummy parses as the drive's revision (the profile's INQUIRY is JungleFlasher's own table's), so loading
    // it as the Source auto-loads LT-Plus from the job folder's firmware folder, as the original does; the test
    // folder has none.
    expect(s.boxes).toEqual([
      {
        text: "Can't open file " + FOLDER_PATH + '\\firmware\\LTPlus-838v1.1.bin',
        caption: 'Auto-Load iXtreme',
      },
    ]);
    expect(form.lo83InfoButton.Enabled).toBe(true);
  });

  it('with Dummy Only saves only the dummy', async () => {
    const s = await startExploit();
    const folder = giveFolder(s.form);
    noErase(s.form);
    s.form.dummyBinOnlyCheckBox.CheckState = CheckState.Checked;
    await s.form.lo83InfoButton_Click();
    expect([...folder.files.keys()]).toEqual(['Dummy.bin']);
  });

  it('with no working folder erases nothing, whatever the Target key', async () => {
    const s = await startExploit();
    const erase = noErase(s.form);
    s.form.VerifyDriveKey = vi.fn().mockResolvedValue(1);
    await s.form.lo83InfoButton_Click();
    expect(erase).not.toHaveBeenCalled();
    expect(s.form.logTextBox.Text).not.toContain('Proceeding with LO-Erase');
    expect(s.form.driveKeyStatusLabel.Text).toBe('Good');
  });

  it('with a working folder and a verifying Target key goes on to Lite-On Erase (simulator only)', async () => {
    const s = await startExploit();
    giveFolder(s.form);
    const erase = noErase(s.form);
    s.form.slotPointers[1]!.key.set(SIM_PHAT_KEY);
    await s.form.lo83InfoButton_Click();
    expect(s.form.keyDvdKeyStatusLabel.Text).toBe('Verified');
    expect(s.form.mtkDvdKeyStatusLabel.Text).toBe('Verified');
    expect(s.form.mainTabControl.SelectedTab).toBe(s.form.Benq);
    expect(s.form.logTextBox.Text).toContain(
      'Target Key verified, thanks C4eva !' + '\r\n' + 'Proceeding with LO-Erase' + '\r\n',
    );
    expect(erase).toHaveBeenCalledTimes(1);
  });

  it('with a working folder and a Target key that does not verify erases nothing', async () => {
    const s = await startExploit();
    giveFolder(s.form);
    const erase = noErase(s.form);
    await s.form.lo83InfoButton_Click();
    expect(erase).not.toHaveBeenCalled();
  });

  it('with no kit asks the user for the half open tray and the full open tray, and works if they do it', async () => {
    const s = await startExploit({
      kit: false,
      answer: (text, drive) => {
        if (text === 'Power on drive with tray half open.') {
          drive.openTray();
          drive.powerCycle();
        } else if (text === 'Move drive tray to the full open position.') {
          drive.closeTray();
          drive.openTray();
        }
      },
    });
    noErase(s.form);
    await s.form.lo83InfoButton_Click();
    expect(s.boxes).toEqual([
      { text: 'Power on drive with tray half open.', caption: 'LO83info' },
      { text: 'Move drive tray to the full open position.', caption: 'LO83info' },
      // The dummy parses (see above); with no working folder the original asks before the auto-load.
      {
        text: 'Lite-On firmware loaded to Source buffer!\nDo you wish to auto-load Lite-On LT-Plus ?',
        caption: 'Loading Source',
      },
      { text: "Can't open file firmware\\LTPlus-838v1.1.bin", caption: 'Auto-Load iXtreme' },
    ]);
    expect(s.form.driveKeyStatusLabel.Text).toBe('Good');
  });

  it('with no kit and a user who does nothing the read fails: all zero, and "Failed!"', async () => {
    const s = await startExploit({ kit: false });
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).toContain('0000: 00 00 00 00 00 00 00 00 - 00 00 00 00 00 00 00 00 ');
    expect(s.form.logTextBox.Text).toContain(FAILED);
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
    expect(s.form.driveKeyLabel.Text).toBe(' ');
    expect(s.form.slotPointers[2]!.liteonKeys.every((b) => b === 0)).toBe(true);
  });
});

describe('LO83info and a drive that is off or busy (bug 24, a JungleFlasherWeb change)', () => {
  // The simulated adapter does what the real one was measured doing: an A8 to a drive that is off or busy takes it
  // 617 ms, and it echoes the A8 anyway. These tests run in real time.
  it('with no kit and the drive left off at OK: no A8 is sent, "Drive not ready" after 5 s, and once the drive is on the next run works', async () => {
    let drive!: SimDrive;
    let leaveOff = true;
    const s = await startExploit({
      kit: false,
      answer: (text, d) => {
        drive = d;
        if (text === 'Power on drive with tray half open.') {
          d.openTray();
          if (leaveOff) d.setPowered(false);
          else d.powerCycle();
        } else if (text === 'Move drive tray to the full open position.') {
          d.closeTray();
          d.openTray();
        }
      },
    });
    noErase(s.form);
    const start = performance.now();
    await s.form.lo83InfoButton_Click();
    const ms = performance.now() - start;
    expect(ms).toBeGreaterThan(4900);
    expect(ms).toBeLessThan(8000);
    expect(s.form.logTextBox.Text).toContain(
      '\r\nDrive not ready after 5 seconds! Is the drive powered on?\r\n' + FAILED,
    );
    expect(packetsSent(s.mock, 0xa8)).toBe(0);
    expect(s.form.Cursor).toBe(Cursors.Arrow);

    // Powered on: nothing to clear, no replug; the next run works.
    drive.setPowered(true);
    leaveOff = false;
    s.form.logTextBox.Text = '';
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).not.toContain('not ready');
    expect(s.form.driveKeyStatusLabel.Text).toBe('Good');
  }, 30_000);

  it('with no kit and the drive powered on within the 5 s after OK: the A8s wait for it, and the run carries on', async () => {
    const s = await startExploit({
      kit: false,
      answer: (text, drive) => {
        if (text === 'Power on drive with tray half open.') {
          drive.openTray();
          drive.setPowered(false);
          setTimeout(() => drive.setPowered(true), 1000);
        } else if (text === 'Move drive tray to the full open position.') {
          drive.closeTray();
          drive.openTray();
        }
      },
    });
    noErase(s.form);
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).not.toContain('not ready');
    expect(s.form.logTextBox.Text).not.toContain('A8 command');
    expect(s.form.driveKeyStatusLabel.Text).toBe('Good');
  }, 20_000);

  it('with the CK3i, a drive that loses power part way: the first slow A8 ends the read', async () => {
    const s = await startExploit({ kit: true });
    const send = s.form.SendX360UsbCommand.bind(s.form);
    let a8s = 0;
    s.form.SendX360UsbCommand = async (command: number) => {
      if (command === 9 && ++a8s === 101) s.drive.setPowered(false);
      return send(command);
    };
    const close = vi.spyOn(s.form, 'CloseTrayViaComDevice');
    await s.form.lo83InfoButton_Click();
    expect(a8s).toBe(101);
    expect(close).not.toHaveBeenCalled();
    expect(s.form.logTextBox.Text).toContain(
      '\r\nA8 command 101 of 768 failed! Is the drive powered on?\r\n' + FAILED,
    );
    s.drive.setPowered(true);
  }, 20_000);

  it('an A8 the adapter does not echo ends the read with the same line', async () => {
    const s = await startExploit({ kit: false });
    const a8 = failA8From(s.form, 1);
    const atapi = vi.spyOn(await import('../../src/ata/ata'), 'AtapiDataIn');
    await s.form.lo83InfoButton_Click();
    expect(a8.a8).toBe(1);
    expect(s.boxes.map((b) => b.text)).toEqual(['Power on drive with tray half open.']);
    expect(s.form.logTextBox.Text).toContain(
      '\r\n\r\n\r\nA8 command 1 of 768 failed! Is the drive powered on?\r\n' + FAILED,
    );
    // No FD 0E 'BENQ' read (the ATAPI reads before the loop identify the drive).
    expect(atapi.mock.calls.filter((c) => c[0][0] === 0xfd)).toHaveLength(0);
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
    expect(s.form.driveKeyLabel.Text).toBe(' ');
    expect(s.form.Cursor).toBe(Cursors.Arrow);
  });

  it('a drive that goes off before the DEVICE RESET: "Drive not ready after 10 seconds", not a wait without end', async () => {
    const s = await startExploit({ kit: false });
    const read = s.form.ReadLo83InfoKeys.bind(s.form);
    s.form.ReadLo83InfoKeys = () => {
      s.drive.setPowered(false);
      return read();
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let done = false;
    const click = s.form.lo83InfoButton_Click().then(() => (done = true));
    for (let i = 0; i < 40 && !done; i++) await vi.advanceTimersByTimeAsync(500);
    vi.useRealTimers();
    await click;
    expect(s.form.logTextBox.Text).toContain(
      '\r\nDrive not ready after 10 seconds! Is the drive powered on?\r\n' + FAILED,
    );
    expect(s.boxes).toEqual([]);
    expect(packetsSent(s.mock, 0xa8)).toBe(0);
    s.drive.setPowered(true);
  });

  it('with the CK3i, an A8 the adapter does not echo part way: no tray moves after it, and "Failed!"', async () => {
    const s = await startExploit({ kit: true });
    const a8 = failA8From(s.form, 200);
    const close = vi.spyOn(s.form, 'CloseTrayViaComDevice');
    await s.form.lo83InfoButton_Click();
    expect(a8.a8).toBe(200);
    expect(packetsSent(s.mock, 0xa8)).toBe(199);
    expect(close).not.toHaveBeenCalled();
    expect(s.form.logTextBox.Text).toContain(
      '\r\nA8 command 200 of 768 failed! Is the drive powered on?\r\n' + FAILED,
    );
    expect(s.form.logTextBox.Text).not.toContain('Extracted drive key');
  });

  it('with no kit and the drive turned off at the second box: no FD read, "Drive not ready" after 5 s', async () => {
    let drive!: SimDrive;
    const s = await startExploit({
      kit: false,
      answer: (text, d) => {
        drive = d;
        if (text === 'Power on drive with tray half open.') {
          d.openTray();
          d.powerCycle();
        } else if (text === 'Move drive tray to the full open position.') {
          d.closeTray();
          d.openTray();
          d.setPowered(false);
        }
      },
    });
    const atapi = vi.spyOn(await import('../../src/ata/ata'), 'AtapiDataIn');
    const start = performance.now();
    await s.form.lo83InfoButton_Click();
    expect(performance.now() - start).toBeGreaterThan(4900);
    expect(s.boxes.map((b) => b.text)).toEqual([
      'Power on drive with tray half open.',
      'Move drive tray to the full open position.',
    ]);
    expect(s.form.logTextBox.Text).toContain(
      '\r\nDrive not ready after 5 seconds! Is the drive powered on?\r\n' + FAILED,
    );
    expect(atapi.mock.calls.filter((c) => c[0][0] === 0xfd)).toHaveLength(0);
    drive.setPowered(true);
  }, 20_000);

  /** AtapiDataIn with its first FD read failing after 1.1 s, `during` run first; the rest as they are. */
  async function slowFirstFdRead(during: () => void): Promise<void> {
    const ata = await import('../../src/ata/ata');
    const original = ata.AtapiDataIn;
    let fd = 0;
    vi.spyOn(ata, 'AtapiDataIn').mockImplementation(async (...args) => {
      if (args[0][0] === 0xfd && ++fd === 1) {
        during();
        await new Promise((resolve) => setTimeout(resolve, 1100));
        return 1;
      }
      return original(...args);
    });
  }

  it('an FD read that fails slowly with the drive still there: the drive is checked, and the reads go on', async () => {
    const s = await startExploit({ kit: true });
    noErase(s.form);
    await slowFirstFdRead(() => undefined);
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).not.toContain('not ready');
    expect(s.form.driveKeyStatusLabel.Text).toBe('Good');
  }, 20_000);

  it('an FD read that fails slowly because the drive went off: "Drive not ready" 5 s later', async () => {
    const s = await startExploit({ kit: true });
    await slowFirstFdRead(() => s.drive.setPowered(false));
    const start = performance.now();
    await s.form.lo83InfoButton_Click();
    expect(performance.now() - start).toBeGreaterThan(6000);
    expect(s.form.logTextBox.Text).toContain(
      '\r\nDrive not ready after 5 seconds! Is the drive powered on?\r\n' + FAILED,
    );
    s.drive.setPowered(true);
  }, 20_000);

  it('all 768 answered: the read goes on as before', async () => {
    const s = await startExploit({ kit: true });
    const a8 = failA8From(s.form, 769);
    noErase(s.form);
    await s.form.lo83InfoButton_Click();
    expect(a8.a8).toBe(0x300);
    expect(s.form.logTextBox.Text).not.toContain('A8 command');
    expect(s.form.logTextBox.Text).not.toContain('not ready');
    expect(s.form.driveKeyStatusLabel.Text).toBe('Good');
  });
});

describe('the early exits of LO83info', () => {
  it('stops on a version 2 drive with its box, and reads nothing more', async () => {
    const s = await startExploit();
    afterSecretInquiry(s.form, () => s.form.slotPointers[2]!.liteonInquiry.set(liteonInq9302.slice(0, 96)));
    await s.form.lo83InfoButton_Click();
    expect(s.boxes).toEqual([
      {
        text: 'Drive responds as Lite-On 83 version 2\n\nLO83info is only for Lite-On 83 version 1',
        caption: 'LO83info',
      },
    ]);
    expect(packetsSent(s.mock, 0xa8)).toBe(0);
  });

  it('stops on a drive that is not an 83 (the 7491) with its box', async () => {
    const s = await startExploit();
    afterSecretInquiry(s.form, () => s.form.slotPointers[2]!.liteonInquiry.set(liteonInq7491_u.slice(0, 96)));
    await s.form.lo83InfoButton_Click();
    expect(s.boxes).toEqual([
      {
        text: 'LO83info is only for Lite-On 83 version 1\n\n           Drive is not Lite-On 83',
        caption: 'LO83info',
      },
    ]);
    expect(packetsSent(s.mock, 0xa8)).toBe(0);
  });

  it('stops on the wrong version text (a 74850C) after reading the keys', async () => {
    const s = await startExploit({ profile: 'liteon-phat-74850c' });
    const folder = giveFolder(s.form);
    const erase = noErase(s.form);
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).toContain(FAILED);
    expect(packetsSent(s.mock, 0xa8)).toBe(0x300);
    expect(s.form.driveKeyStatusLabel.Text).not.toBe('Good');
    // Inquiry.bin was saved before the version check.
    expect([...folder.files.keys()]).toEqual(['Inquiry.bin']);
    expect(erase).not.toHaveBeenCalled();
  });

  it('stops when the serial block byte 15 differs from INQUIRY byte 57', async () => {
    const s = await startExploit();
    const erase = noErase(s.form);
    const inquiry = s.drive.profile.inquiry!;
    const original = s.form.ReadAndSaveIdentify.bind(s.form);
    s.form.ReadAndSaveIdentify = async () => {
      inquiry[57] = (inquiry[57]! + 1) & 0xff; // the drive's next INQUIRY differs
      return original();
    };
    try {
      await s.form.lo83InfoButton_Click();
    } finally {
      inquiry[57] = (inquiry[57]! - 1) & 0xff;
    }
    expect(s.form.logTextBox.Text).toContain(FAILED);
    expect(s.form.driveKeyStatusLabel.Text).not.toBe('Good');
    expect(erase).not.toHaveBeenCalled();
  });

  it('stops when the key fails verification, after the key was kept in slot 2', async () => {
    const s = await startExploit();
    giveFolder(s.form);
    const erase = noErase(s.form);
    s.form.VerifyDriveKey = vi.fn().mockResolvedValue(0);
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).toContain(
      '\r\nExtracted drive key failed Verification !\r\n\r\n' + FAILED,
    );
    expect(same(s.form.slotPointers[2]!.key.slice(0, 16), SIM_PHAT_KEY)).toBe(true);
    expect(s.form.driveKeyStatusLabel.Text).not.toBe('Good');
    expect(erase).not.toHaveBeenCalled();
  });

  /** The drive answers the 112 bytes with `data` once armed. */
  function answers(drive: SimDrive, data: Uint8Array): void {
    drive.phat!.benq = () => ({ frame: null, data });
  }

  it('fails on data that is all zero', async () => {
    const s = await startExploit();
    answers(s.drive, new Uint8Array(112));
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).toContain(FAILED);
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
    expect(s.form.slotPointers[2]!.liteonKeys.every((b) => b === 0)).toBe(true);
  });

  it("fails on data that is the request echoed back (FD 0E 'BENQ' repeated)", async () => {
    const s = await startExploit();
    const echo = new Uint8Array(112);
    for (let k = 0; k < 14; k++) echo.set([0xfd, 0x0e, 0x42, 0x45, 0x4e, 0x51, 0, 0], k * 8);
    answers(s.drive, echo);
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).toContain('0000: FD 0E 42 45 4E 51 00 00 - FD 0E 42 45 4E 51 00 00 ');
    expect(s.form.logTextBox.Text).toContain(FAILED);
    expect(s.form.slotPointers[2]!.liteonKeys.every((b) => b === 0)).toBe(true);
  });

  it('fails on data whose first 8 bytes are zero', async () => {
    const s = await startExploit();
    answers(
      s.drive,
      Uint8Array.from({ length: 112 }, (_, i) => (i < 8 ? 0 : i)),
    );
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).toContain(FAILED);
    expect(s.form.slotPointers[2]!.liteonKeys.every((b) => b === 0)).toBe(true);
  });

  it('keeps the first read that works: the loop stops at once, not after 256 tries', async () => {
    const s = await startExploit();
    let calls = 0;
    const original = s.phat.benq.bind(s.phat);
    s.phat.benq = (inquiry) => {
      calls++;
      return original(inquiry);
    };
    await s.form.lo83InfoButton_Click();
    expect(calls).toBe(1);
  });

  it('with the Nforce590 value set takes the unported branch: Failed!, no packets, no erase', async () => {
    const s = await startExploit({ values: { Xswitch: '1', Nforce590: '1' } });
    giveFolder(s.form);
    const erase = noErase(s.form);
    const read = vi.spyOn(s.form, 'ReadLo83InfoKeys');
    await s.form.lo83InfoButton_Click();
    expect(read).not.toHaveBeenCalled();
    expect(s.form.logTextBox.Text).toContain(FAILED);
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
    expect(s.form.driveKeyLabel.Text).toBe(' ');
    expect(packetsSent(s.mock, 0xa8)).toBe(0);
    expect(erase).not.toHaveBeenCalled();
    expect(s.form.lo83InfoButton.Enabled).toBe(true);
  });

  it("stops on no drive with the original's line and box", async () => {
    const s = await startForm('mock=no-drive');
    s.form.logTextBox.Text = '';
    s.boxes.length = 0;
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).toContain('\r\nNo Drive Detected! LO83info extraction aborted! \r\n\r\n');
    expect(s.boxes).toEqual([
      { text: '        No Drive Detected!\nLO83info extraction aborted! ', caption: 'LO83info' },
    ]);
    expect(s.form.driveKeyStatusLabel.Text).toBe(' ');
  });

  it('stops on a drive in vendor mode', async () => {
    const s = await startForm('mock=liteon-phat-83850c', (mock) => {
      mock.adapters[0]!.drive.vendorStatus = 0x72;
    });
    s.form.logTextBox.Text = '';
    s.boxes.length = 0;
    await s.form.lo83InfoButton_Click();
    expect(s.form.logTextBox.Text).toContain(
      '\r\nDrive in Vendor Mode! LO83info extraction aborted! \r\n\r\n',
    );
    expect(s.boxes).toEqual([
      { text: '        Drive in Vendor Mode!\nLO83info extraction aborted! ', caption: 'LO83info' },
    ]);
    expect(packetsSent(s.mock, 0xa8)).toBe(0);
  });
});

describe('Import Key File', () => {
  /** A 304-byte file of synthetic bytes, which the form's slot takes from liteonKeys on. */
  function keyFile(first = 0x31): Uint8Array {
    return Uint8Array.from({ length: 0x130 }, (_, i) => (i === 0 ? first : (i * 7 + 3) & 0xff));
  }

  function pick(bytes: Uint8Array | 'unreadable', name = 'Sim.bin.key'): void {
    const file =
      bytes === 'unreadable'
        ? { name, arrayBuffer: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) }
        : new File([new Uint8Array(bytes)], name);
    dialog.next = { file, handle: { name } };
  }

  async function start() {
    const s = await startForm('mock=liteon-phat');
    s.form.logTextBox.Text = '';
    s.boxes.length = 0;
    return s;
  }

  it("asks with the original's filter, starting in the working folder", async () => {
    const s = await start();
    const folder = giveFolder(s.form);
    await s.form.importKeyFileButton_Click();
    await s.form.importKeyFileButton_Click();
    expect(dialog.asked[0]).toEqual(['LO83info file (*.key)|*.key|All Files (*.*)|*.*', folder.handle]);
    expect(s.form.importKeyFileButton.Enabled).toBe(true);
    s.form.hasBackupFolder = false;
    await s.form.importKeyFileButton_Click();
    expect(dialog.asked[2]).toEqual(['LO83info file (*.key)|*.key|All Files (*.*)|*.*', null]);
    expect(s.boxes).toEqual([]); // Cancel: nothing
  });

  it('refuses a file that is not 304 bytes', async () => {
    const s = await start();
    for (const size of [0x12f, 0x131, 0]) {
      pick(new Uint8Array(size).fill(1));
      await s.form.importKeyFileButton_Click();
    }
    expect(s.boxes).toEqual(
      Array(3).fill({ text: 'LO83info file should be 304 bytes', caption: 'Loading File' }),
    );
    expect(s.form.slotPointers[2]!.liteonKeys.every((b) => b === 0)).toBe(true);
    expect(s.form.logTextBox.Text).toBe('');
  });

  it('refuses a file whose first 16 bytes are zero', async () => {
    const s = await start();
    const bytes = keyFile();
    bytes.fill(0, 0, 16);
    pick(bytes);
    await s.form.importKeyFileButton_Click();
    expect(s.boxes).toEqual([
      { text: 'LO83info file looks incorrect, try redumping.', caption: 'Loading File' },
    ]);
    expect(s.form.slotPointers[2]!.liteonKeys.every((b) => b === 0)).toBe(true);
  });

  it('accepts a file whose first 16 bytes are not all zero (a single byte is enough)', async () => {
    const s = await start();
    const bytes = keyFile();
    bytes.fill(0, 0, 16);
    bytes[15] = 1;
    pick(bytes);
    await s.form.importKeyFileButton_Click();
    expect(s.boxes).toEqual([]);
  });

  it("says \"Can't open file\" with the file's name when it can't be read", async () => {
    const s = await start();
    pick('unreadable', 'Locked.key');
    await s.form.importKeyFileButton_Click();
    expect(s.boxes).toEqual([{ text: 'Locked.key', caption: "Can't open file" }]);
  });

  it('copies the 0x130 bytes into slot 2 from liteonKeys on and saves the dummy it builds', async () => {
    const s = await start();
    const folder = giveFolder(s.form);
    const bytes = keyFile();
    pick(bytes);
    await s.form.importKeyFileButton_Click();
    const slot = s.form.slotPointers[2]!;
    expect(same(slot.bytes.slice(0x3c4, 0x3c4 + 0x130), bytes)).toBe(true);
    expect(same(slot.lo83Key.slice(0, 16), bytes.slice(0x120, 0x130))).toBe(true);
    expect(same(slot.lo83Serial.slice(0, 80), bytes.slice(0xd0, 0x120))).toBe(true);
    expect(same(slot.lo83Inquiry.slice(0, 96), bytes.slice(0x70, 0xd0))).toBe(true);

    const dummy = folder.bytes('Dummy.bin')!;
    expect(dummy.length).toBe(0x40000);
    expect(same(dummy.slice(0x2e00, 0x2e60), bytes.slice(0x70, 0xd0))).toBe(true);
    expect(same(dummy.slice(0x2f00, 0x2f60), liteonInq8505_r.slice(0, 96))).toBe(true);
    expect(new TextDecoder().decode(dummy.slice(0x5fc0, 0x5fdb))).toBe('Dummy from LO83info.bin.key');
    expect(dummy.slice(0x5fdb, 0x5fe0).every((b) => b === 0)).toBe(true);
    expect(dummy[0xa000]).toBe(0x7f);
    expect(dummy.slice(0xa001, 0xa020).every((b) => b === 0xff)).toBe(true);
    expect(same(dummy.slice(0xa030, 0xa040), bytes.slice(0x120, 0x130))).toBe(true);
    expect(dummy.slice(0xa040, 0xb000).every((b) => b === 0xff)).toBe(true);
    expect(same(dummy.slice(0x1ff00, 0x1ff50), bytes.slice(0xd0, 0x120))).toBe(true);
    // The IDENTIFY sector carries the serial's first 20 bytes at 20 (before the name's swapped pairs, 46 to 93).
    expect(same(dummy.slice(0x2c00 + 20, 0x2c00 + 40), bytes.slice(0xd0, 0xd0 + 20))).toBe(true);
    // Everything not laid out is zero.
    const covered = [
      [0x2c00, 0x2e00],
      [0x2e00, 0x2e60],
      [0x2f00, 0x2f60],
      [0x5fc0, 0x5fe0],
      [0xa000, 0xb000],
      [0x1ff00, 0x1ff50],
    ] as const;
    let stray = 0;
    dummy.forEach((b, i) => {
      if (b !== 0 && !covered.some(([from, to]) => i >= from && i < to)) stray++;
    });
    expect(stray).toBe(0);
    expect(s.form.logTextBox.Text).toContain(
      '\r\nDummy.bin file saved to ' + FOLDER_PATH + '\\Dummy.bin\r\n',
    );
  });
});

describe('a DVDKey 32 operation that throws (a JungleFlasherWeb change)', () => {
  it('brings back the buttons and the arrow cursor, and reports the error', async () => {
    const s = await startExploit({ kit: true });
    const reported: unknown[] = [];
    setErrorReporter((error) => reported.push(error));
    try {
      // As Edge refuses a file picker without a click.
      s.form.ReadLo83InfoKeys = async function (this: Form1) {
        this.Cursor = Cursors.WaitCursor;
        await Promise.resolve();
        throw new DOMException('User activation required.', 'NotAllowedError');
      };
      await s.form.lo83InfoButton_Click();
      expect(reported).toHaveLength(1);
      expect(s.form.lo83InfoButton.Enabled).toBe(true);
      expect(s.form.dvdKey32Button.Enabled).toBe(true);
      expect(s.form.Cursor).toBe(Cursors.Arrow);
    } finally {
      setErrorReporter((error) => console.error(error));
    }
  });
});
