// @vitest-environment happy-dom
// The Hitachi tab's detection, Mode B, tray and unlock flows, end to end on the simulated GDR-3120L
// (src/usb/sim/hitachi.ts), through the buttons. The operations (RunHitachiOperation) are in hitachiOps.test.ts;
// the dump primitive is called here only to show that an unlock worked.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A clock that only the code moves: Sleep advances it by what it asks, every read of it by `tick` ms (2: a 250 ms
// timeout is 125 reads; the 79 unlock's tests use less) (so a poll with a timeout ends, and a drive's busy times and the 79 unlock's window pass by the
// number of commands sent). `onSleep` lets a test act while the code waits (power the drive on, press Escape).
const time = vi.hoisted(() => ({
  now: 0,
  tick: 2,
  slept: [] as number[],
  onSleep: null as ((ms: number, count: number) => void) | null,
}));
vi.mock('../../src/time', () => ({
  sleep: (ms: number) => {
    time.slept.push(ms);
    time.now += ms;
    time.onSleep?.(ms, time.slept.length);
    return Promise.resolve();
  },
  timeGetTime: () => (time.now += time.tick),
}));

import {
  AtaContext,
  AtapiDataIn,
  AtapiDataOut,
  AtapiNonData,
  InitAtaContext,
  type Ref,
} from '../../src/ata/ata';
import { CheckState, DialogResult, EventArgs } from '../../src/forms/core';
import { resetKeyboard, simulateKey, VK_ESCAPE } from '../../src/forms/keyboard';
import { Registry } from '../../src/storage/registry';
import { SIM_HITACHI_KEY } from '../../src/usb/sim/hitachiimage';
import { startForm } from './helpers';
import { keyHexText } from './firmwareImages';
import type { Form1 } from '../../src/app/index';

beforeEach(() => {
  time.now = 0;
  time.tick = 2;
  time.slept.length = 0;
  time.onSleep = null;
  resetKeyboard();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetKeyboard();
});

const log = (form: Form1): string => form.logTextBox.Text;

/** The waits the page's code asks for (200 ms and more), not the ATA layer's 1 to 50 ms settling. */
const waits = (): number[] => time.slept.filter((ms) => ms >= 200);

/** The page on `mock=<profile>`, its log and boxes cleared; `drive` is the simulated drive, `sim` its firmware. */
async function start(profile: string, extra = '', answer?: (text: string) => DialogResult) {
  const s = await startForm(`mock=${profile}${extra}`, undefined, answer ? { answer } : {});
  s.boxes.length = 0;
  s.form.logTextBox.Text = '';
  time.slept.length = 0;
  const drive = s.mock.adapters[0]!.drive;
  return { ...s, drive, sim: drive.hitachi! };
}
type Started = Awaited<ReturnType<typeof start>>;

/** Commands the page's own code doesn't send: what a person with a logic analyser would. */
function bus(form: Form1) {
  const channel = form.channelList[form.ioPortComboBox.SelectedIndex]!;
  const dev = channel.drive === 0xa0 ? 0 : 0x10;
  const ctx = new AtaContext();
  InitAtaContext(ctx, channel.port, 0, 1, 10000);
  const done: Ref = { value: 0 };
  const bytes = (cdb: number[]): Uint8Array =>
    Uint8Array.from([...cdb, ...new Array<number>(12 - cdb.length).fill(0)]);
  return {
    /** 1 when the drive answered with CHECK CONDITION. */
    nonData: (cdb: number[]): Promise<number> => AtapiNonData(bytes(cdb), 12, dev, 1, ctx),
    out: (cdb: number[], data: Uint8Array): Promise<number> =>
      AtapiDataOut(bytes(cdb), 12, dev, 0x200, data, done, data.length, 1, ctx),
    /** REQUEST SENSE: [key, ASC, ASCQ]. */
    async sense(): Promise<number[]> {
      const data = new Uint8Array(18);
      await AtapiDataIn(bytes([3, 0, 0, 0, 18]), 12, dev, 0x200, data, done, 18, 1, ctx);
      return [data[2]! & 15, data[12]!, data[13]!];
    },
  };
}

const TUR = [0];
const START_STOP_LOAD = [0x1b, 0, 0, 0, 3];
const START_STOP_EJECT = [0x1b, 0, 0, 0, 2];
/** MODE SELECT(10) with an 8-byte header: "execute mode on" (cdb[1] 0x10). */
const MODE_SELECT_ON = [0x55, 0x10, 0, 0, 0, 0, 0, 0, 8];
const HEADER = Uint8Array.of(0, 6, 0, 0, 0, 0, 0, 0);

/**
 * Reads the reset attention (a TEST UNIT READY that fails once after a power cycle) and the sense it left. The
 * simulated drive keeps a sense until REQUEST SENSE reads it, even past good commands (see the report: the
 * firmware's atapi_send_status builds the sense from cmd_error after every command).
 */
async function flushAttention(form: Form1): Promise<void> {
  const b = bus(form);
  await b.nonData(TUR);
  await b.sense();
}

/** A drive that has been told Mode B by the page's own button (no prompt with a working folder). */
async function inModeB(profile: string): Promise<Started> {
  const s = await start(profile);
  s.form.hasBackupFolder = true;
  await s.form.sendModeBButton_Click();
  expect(s.sim.modeB).toBe(true);
  s.form.logTextBox.Text = '';
  time.slept.length = 0;
  await flushAttention(s.form); // START STOP UNIT's refusal (06/29/00) is still the drive's sense
  return s;
}

/** Selects a revision radio and reads the options, as a click and the next operation do. */
function chooseRevision(form: Form1, revision: 32 | 36 | 47 | 59 | 79): void {
  form[`hitachiRev${revision}RadioButton`].Checked = true;
  form.ReadHitachiOptions();
}

/**
 * The RAM upload dump of the first 0x400 bytes of the flash (block 0x244000 of 0x400 bytes: the read routine's
 * address is 0x91000000): its result, 0 when the transfers worked; the bytes are in slot 2.
 */
async function dumpStart(form: Form1): Promise<number> {
  form.slotData[2]!.image.fill(0);
  return form.DumpHitachiFlashRamUploadPortIo(0x244000, 1, 0x400, 1);
}
function dumpMatches(s: Started): boolean {
  const image = s.form.slotData[2]!.image.subarray(0, 0x400);
  return image.every((b, i) => b === s.sim.flash[i]);
}

// -----------------------------------------------------------------------------------------------------
describe('detection (hitachiRefreshDriveButton_Click)', () => {
  async function refreshed(profile: string): Promise<Started> {
    const s = await start(profile);
    await s.form.hitachiRefreshDriveButton_Click();
    return s;
  }

  // The pre-78 drives: the key read (E7 'HIT' 01) works, the drive's key verifies; the radio is the INQUIRY's.
  it.each([
    ['hitachi', '0047', 47],
    ['hitachi-32', '0032', 32],
    ['hitachi-36', '0036', 36],
    ['hitachi-40', '0040', 32],
    ['hitachi-46', '0046', 47],
    ['hitachi-58', '0058', 59],
    ['hitachi-59', '0059', 59],
    ['hitachi-47-ltplus', '0047', 47],
    ['hitachi-32-ltplus', '0032', 32],
  ] as const)(
    '%s: "Drive is Hitachi.. ", the key verified, the labels, the revision radio',
    async (profile, revision, radio) => {
      const { form } = await refreshed(profile);
      expect(log(form)).toContain('Drive is Hitachi.. \r\n');
      expect(log(form)).not.toContain('78/79');
      expect(log(form)).toContain('Key has been tested and verified, thanks C4eva ! \r\n');
      expect(form.keyDvdKeyStatusLabel.Text).toBe('Verified');
      expect(form.mtkDvdKeyStatusLabel.Text).toBe('Verified');
      for (const label of ['key', 'mtk', 'hitachi'] as const) {
        expect(form[`${label}DriveVendorLabel`].Text).toBe('HL-DT-ST');
        expect(form[`${label}DriveModelLabel`].Text).toBe('DVD-ROM GDR3120L');
        expect(form[`${label}DriveRevLabel`].Text).toBe(revision);
      }
      for (const r of [32, 36, 47, 59, 79] as const)
        expect(form[`hitachiRev${r}RadioButton`].Checked).toBe(r === radio);
    },
  );

  // 0078 and 0079 have no key read (E7 01 is removed): the drive is found by the Mode B probe.
  it.each([
    ['hitachi-78', '0078'],
    ['hitachi-79', '0079'],
    ['hitachi-79-ltplus', '0079'],
    ['hitachi-79-nokey', '0079'],
  ])(
    '%s: "Drive is Hitachi.. 78/79 ", and the probe leaves the drive in Mode B',
    async (profile, revision) => {
      const { form, sim } = await start(profile);
      await form.hitachiRefreshDriveButton_Click();
      expect(log(form)).toBe('Drive is Hitachi.. 78/79 \r\n');
      expect(form.hitachiRev79RadioButton.Checked).toBe(true);
      expect(form.hitachiDriveRevLabel.Text).toBe(revision);
      expect(form.keyDvdKeyStatusLabel.Text).toBe('Not Found');
      // E7 'HIT' 30 90 90 D0 01 is the Mode B command: a 78/79 that was only probed is in Mode B (the original's side effect).
      expect(sim.modeB).toBe(true);
    },
  );

  it('a stock 0047 is not in Mode B after detection (the key read does not need it)', async () => {
    const { sim } = await refreshed('hitachi');
    expect(sim.modeB).toBe(false);
  });

  it('a key in the key database: the record, the job, the menu items', async () => {
    const { form } = await start('hitachi');
    let key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\KeyList');
    key.SetValue(keyHexText(SIM_HITACHI_KEY), '12');
    key.Close();
    key = Registry.CurrentUser.CreateSubKey('JF_KeyDB\\12');
    key.SetValue('JobName', 'Hitachi job');
    key.SetValue('WorkingDir', 'C:\\Jobs\\H');
    key.SetValue('LastFile', 'Hit-OFW.bin');
    key.SetValue('Index', '12');
    key.Close();
    await form.hitachiRefreshDriveButton_Click();
    expect(log(form)).toContain('Key found in KeyDB at record (12 - Hitachi job)\r\n');
    expect(log(form)).toContain('Key has been tested and verified, thanks C4eva ! \r\n');
    expect(log(form)).toContain('Drive is Hitachi.. \r\n');
    expect(form.keyDbRecordIndex).toBe('12');
    expect(form.keyDbLastFile).toBe('Hit-OFW.bin');
    expect(form.keyDbWorkingDir).toBe('C:\\Jobs\\H');
    expect(form.loadLastFileMenuItem.Enabled).toBe(true);
    expect(form.openKeyDbRecordMenuItem.Enabled).toBe(true);
    expect(form.keyVerifiedPictureBox.element.hidden).toBe(false);
  });

  it('a key that is not in the database: "Key NOT in KeyDB"', async () => {
    const { form } = await refreshed('hitachi');
    expect(log(form)).toContain('Key NOT in KeyDB \r\nKey is: ' + keyHexText(SIM_HITACHI_KEY) + '\r\n');
    expect(form.openKeyDbRecordMenuItem.Enabled).toBe(false);
  });

  it('Refresh puts the revision radio back to what the drive says', async () => {
    const { form } = await start('hitachi-59');
    form.hitachiRev32RadioButton.Checked = true;
    await form.hitachiRefreshDriveButton_Click();
    expect(form.hitachiRev59RadioButton.Checked).toBe(true);
    expect(form.hitachiRev32RadioButton.Checked).toBe(false);
  });
});

// -----------------------------------------------------------------------------------------------------
describe('the revision radio buttons and the options', () => {
  it.each([
    [32, '0032/0040'],
    [36, '0036'],
    [47, '0046/0047'],
    [59, '0058/0059'],
    [79, '0078/0079'],
  ] as const)('revision %i: ReadHitachiOptions', async (revision, text) => {
    const { form } = await start('hitachi');
    form.ramUploadTransferRadioButton.Checked = true;
    chooseRevision(form, revision);
    expect(form.hitachiRevision).toBe(revision);
    expect(form.hitachiRevisionText).toBe(text);
    expect(form.hitachiTransferMethod).toBe(1);
    expect(form.hitachiAccessMethod).toBe(1);
    expect(form.hitachiAccessMethodText).toBe('Method over Port IO');
  });

  it('a Classic dump of a pre-78 drive says "Pre 78"', async () => {
    const { form } = await start('hitachi');
    form.classicTransferRadioButton.Checked = true;
    form.dumpDriveRadioButton.Checked = true;
    chooseRevision(form, 47);
    expect(form.hitachiTransferMethodText).toBe('Classic Ram Peek');
    expect(form.hitachiRevisionText).toBe('Pre 78');
    chooseRevision(form, 79);
    expect(form.hitachiRevisionText).toBe('0078/0079');
  });
});

// -----------------------------------------------------------------------------------------------------
describe('Mode B (sendModeBButton_Click)', () => {
  const PROMPT =
    'You are about to send the mode-B command to your Hitachi Drive.\n' +
    'For Best results open drive tray now and power off the drive.\n' +
    'Then press OK to continue. When dots show, power on the drive.\n' +
    'Drive should respond to normal windows Inquiry and close.\n' +
    '\n' +
    "When done, it's important to confirm Mode-B with double press to\n" +
    'open and close drive tray.\n\n' +
    'Press Escape to cancel.';

  it('asks first; Cancel sends nothing', async () => {
    const s = await start('hitachi', '', () => DialogResult.Cancel);
    await s.form.sendModeBButton_Click();
    expect(s.boxes).toEqual([{ text: PROMPT, caption: 'Send Mode-B Command' }]);
    expect(log(s.form)).toBe('');
    expect(s.sim.modeB).toBe(false);
    expect(waits()).toEqual([]);
  });

  it('with a working folder there is no prompt', async () => {
    const s = await start('hitachi');
    s.form.hasBackupFolder = true;
    await s.form.sendModeBButton_Click();
    expect(s.boxes).toEqual([]);
    expect(s.sim.modeB).toBe(true);
  });

  it('OK, power off with the tray open, power on while the dots run: INQUIRY, the revision, the tray closed', async () => {
    const s = await start('hitachi-59');
    s.drive.openTray();
    s.drive.setPowered(false);
    time.onSleep = (_ms, n) => {
      if (n === 3) s.drive.setPowered(true);
    };
    expect(s.drive.trayOpen).toBe(true);
    await s.form.sendModeBButton_Click();
    expect(s.boxes).toEqual([{ text: PROMPT, caption: 'Send Mode-B Command' }]);
    const text = log(s.form);
    // One dot for each Mode B command the powered-off drive did not take.
    expect(text.startsWith('...\r\nDrive, answers normal Windows Inquiry 12 0 0 0 24 0\r\n')).toBe(true);
    expect(text).toContain('HL-DT-ST');
    expect(text.endsWith('Mode-B Done! \r\n')).toBe(true);
    expect(s.sim.modeB).toBe(true);
    expect(s.form.hitachiRev59RadioButton.Checked).toBe(true);
    // The tray is closed by the START STOP UNIT that follows; the reset attention refuses the first one, so
    // JungleFlasher waits 200 ms and sends it again.
    expect(waits()).toEqual([250, 250, 250, 200]);
    expect(s.drive.trayOpen).toBe(false);
    expect(s.drive.trayState).toBe('closed');
  });

  it.each([
    ['hitachi-32', 32],
    ['hitachi-36', 36],
    ['hitachi', 47],
    ['hitachi-59', 59],
    ['hitachi-79', 79],
  ] as const)('%s: the revision radio comes from the INQUIRY', async (profile, expected) => {
    const s = await start(profile);
    s.form.hasBackupFolder = true;
    s.form.hitachiRev32RadioButton.Checked = true;
    s.form.hitachiRev79RadioButton.Checked = profile === 'hitachi-32'; // something else to move away from
    await s.form.sendModeBButton_Click();
    for (const r of [32, 36, 47, 59, 79] as const)
      expect(s.form[`hitachiRev${r}RadioButton`].Checked).toBe(r === expected);
  });

  it('Escape while the dots run: "Aborted by User!", no Mode B', async () => {
    const s = await start('hitachi');
    s.form.hasBackupFolder = true;
    s.drive.openTray();
    s.drive.setPowered(false);
    time.onSleep = (_ms, n) => {
      if (n === 2) simulateKey(VK_ESCAPE, true);
    };
    await s.form.sendModeBButton_Click();
    expect(log(s.form)).toBe('..\r\nAborted by User!\r\n');
    expect(waits()).toEqual([250, 250]);
    s.drive.setPowered(true);
    expect(s.sim.modeB).toBe(false);
  });

  it('Mode B is confirmed on the drive: what it refused before it takes now', async () => {
    const s = await start('hitachi');
    const b = bus(s.form);
    await b.nonData(TUR); // the reset attention
    await b.sense();
    // Before: START STOP UNIT and "execute mode on" are refused.
    expect(await b.nonData(START_STOP_EJECT)).toBe(1);
    expect((await b.sense())[0]).toBe(5);
    // "Execute mode on" is refused too, but the refusal comes after the data phase, and JungleFlasher's data-out
    // call (PioDataOut) doesn't read the status after the last byte: it reports success. Only the drive's flag shows.
    expect(await b.out(MODE_SELECT_ON, HEADER)).toBe(0);
    expect(s.sim.uploadValid).toBe(false);
    expect(s.drive.trayOpen).toBe(false);
    s.form.hasBackupFolder = true;
    await s.form.sendModeBButton_Click();
    expect(await b.nonData(START_STOP_EJECT)).toBe(0);
    expect(s.drive.trayOpen).toBe(true);
    expect(await b.nonData(START_STOP_LOAD)).toBe(0);
    expect(s.drive.trayOpen).toBe(false);
    expect(await b.out(MODE_SELECT_ON, HEADER)).toBe(0);
    expect(s.sim.uploadValid).toBe(true);
  });

  it('an INQUIRY that fails shows "Inquiry command Failed !"', async () => {
    const s = await start('hitachi');
    s.form.hasBackupFolder = true;
    // The drive takes the Mode B command and then refuses the INQUIRY (a bad opcode: CHECK CONDITION at once).
    const real = s.drive.writeData.bind(s.drive);
    vi.spyOn(s.drive, 'writeData').mockImplementation((data: Uint8Array) => {
      real(data[0] === 0x12 ? Uint8Array.of(0xfe, ...data.subarray(1)) : data);
    });
    await s.form.sendModeBButton_Click();
    expect(s.boxes).toEqual([{ text: 'Inquiry command Failed !', caption: 'Warning' }]);
    expect(log(s.form)).toBe('');
  });

  it('the CK3 Pro menu entry (menu 3, entry 1) runs it as an operation', async () => {
    const s = await start('hitachi');
    s.form.hasBackupFolder = true;
    vi.spyOn(s.form, 'RestoreCk3cpLcdTitleLater').mockResolvedValue(undefined);
    s.form.ck3cpMenuLevel = 3;
    s.form.ck3cpMenuIndex = 3;
    s.form.ck3cpSubMenuIndex = 1;
    await s.form.HandleCk3cpMenuButton(4);
    expect(s.sim.modeB).toBe(true);
    expect(log(s.form)).toContain('Mode-B Done! \r\n');
  });
});

// -----------------------------------------------------------------------------------------------------
describe('Mode B at power-on: the half tray (LT-Plus) and the pin', () => {
  /** What the CK3i's Half Tray does, by the drive's own power: open, wait, power off, power on. */
  function halfTray(s: Started): void {
    s.drive.trayOpenMs = 1000;
    s.drive.openTray();
    time.now += 250;
    expect(s.drive.trayState).toBe('half');
    s.drive.setPowered(false);
    s.drive.setPowered(true);
  }

  it('LT-Plus 0047 powers on in Mode B with the tray half open', async () => {
    const s = await start('hitachi-47-ltplus');
    expect(s.sim.modeB).toBe(false);
    halfTray(s);
    expect(s.sim.modeB).toBe(true);
    // It is Mode B without the page's command: START STOP UNIT is taken at once.
    const b = bus(s.form);
    await b.nonData(TUR); // the reset attention
    expect(await b.nonData(START_STOP_LOAD)).toBe(0);
    expect(s.drive.trayState).toBe('closed');
  });

  it('LT-Plus 0079 powers on in Mode B with the tray half open, and the upload is armed (power_flags 0x10)', async () => {
    const s = await start('hitachi-79-ltplus');
    halfTray(s);
    expect(s.sim.modeB).toBe(true);
    expect(s.sim.uploadAllowed).toBe(true);
  });

  it.each(['hitachi', 'hitachi-59', 'hitachi-79'])(
    'stock %s does not: a half tray is not Mode B',
    async (profile) => {
      const s = await start(profile);
      halfTray(s);
      expect(s.sim.modeB).toBe(false);
    },
  );

  it('the stock drive with the Mode B pin low (a 0047 powering on in Mode B) is in Mode B', async () => {
    const s = await start('hitachi-47-modeb');
    expect(s.sim.modeB).toBe(true);
    expect(s.sim.uploadAllowed).toBe(false); // the 47/59 unlock is what arms the upload
  });

  it('0078/0079: the pin alone is not enough with a key in the slot; a blank slot is Mode B', async () => {
    const s = await start('hitachi-79-nokey');
    expect(s.sim.keyPresent).toBe(false);
    expect(s.sim.modeB).toBe(true);
  });

  it('through the CK3i: Half Tray then makes an LT-Plus drive Mode B', async () => {
    const s = await startForm('mock=hitachi-47-ltplus&kit=ck3i', () =>
      localStorage.setItem('jf:HKCU\\JungleFlasher', JSON.stringify({ Xswitch: '1' })),
    );
    const drive = s.mock.adapters[0]!.drive;
    await s.form.runOperation(async () => {}); // the kit's startup
    drive.trayOpenMs = 1000;
    s.form.ck3iHalfTrayButton.Click.invoke(s.form.ck3iHalfTrayButton, EventArgs.Empty);
    await s.form.runOperation(async () => {});
    expect(drive.powered).toBe(true);
    expect(drive.trayState).toBe('half');
    expect(drive.hitachi!.modeB).toBe(true);
    // Back to the kit's own controls, as every hardware test ends: Kit Functions off.
    s.form.kitFunctionsCheckBox.CheckState = CheckState.Unchecked;
    await s.form.runOperation(async () => {});
    expect(drive.powered).toBe(false); // DisableCk3i hands the drive's power back to the kit's controls
  });

  it("a stock drive in Mode B at power-on (the pin) takes the page's Mode B command with no dots", async () => {
    const s = await start('hitachi-47-modeb');
    s.form.hasBackupFolder = true;
    await s.form.sendModeBButton_Click();
    expect(log(s.form)).toContain('Mode-B Done! \r\n');
    expect(log(s.form).startsWith('\r\nDrive, answers')).toBe(true);
  });
});

// -----------------------------------------------------------------------------------------------------
describe('the tray buttons', () => {
  it('in Mode B: "Tray Opening" and "Tray Closing" (the reset attention costs the 1.5 s retry once)', async () => {
    const s = await inModeB('hitachi');
    // SendHitachiModeBAndInquiry has used up the attention (its START STOP UNIT retry).
    await s.form.hitachiOpenTrayButton_Click();
    expect(log(s.form)).toBe('Tray Opening\r\n');
    expect(s.drive.trayOpen).toBe(true);
    await s.form.hitachiCloseTrayButton_Click();
    expect(log(s.form)).toBe('Tray Opening\r\nTray Closing\r\n');
    expect(s.drive.trayOpen).toBe(false);
    expect(waits()).toEqual([]);
  });

  it('the first command after a power cycle is refused (06/29/00): one 1.5 s wait, then it goes', async () => {
    const s = await start('hitachi-47-modeb');
    s.drive.powerCycle();
    await s.form.hitachiOpenTrayButton_Click();
    expect(log(s.form)).toBe('Tray Opening\r\n');
    expect(waits()).toEqual([1500]);
    expect(s.drive.trayOpen).toBe(true);
  });

  it('outside Mode B the drive refuses both tries: "Drive Aborted the command"', async () => {
    const s = await start('hitachi');
    await s.form.hitachiOpenTrayButton_Click();
    await s.form.hitachiCloseTrayButton_Click();
    expect(log(s.form)).toBe('Drive Aborted the command\r\nDrive Aborted the command\r\n');
    expect(waits()).toEqual([1500, 1500]);
    expect(s.drive.trayOpen).toBe(false);
  });

  it('a drive that is off: "Drive Aborted the command"', async () => {
    const s = await start('hitachi-47-modeb');
    s.drive.setPowered(false);
    await s.form.hitachiCloseTrayButton_Click();
    expect(log(s.form)).toBe('Drive Aborted the command\r\n');
  });
});

// -----------------------------------------------------------------------------------------------------
describe('EjectDiscIfPresentPortIo', () => {
  async function ready(): Promise<Started> {
    const s = await inModeB('hitachi-47-modeb');
    return s;
  }

  it('no disc: "No Disc in Drive, proceeding."', async () => {
    const s = await ready();
    await s.form.EjectDiscIfPresentPortIo();
    expect(log(s.form)).toBe('No Disc in Drive, proceeding.\r\n');
    expect(waits()).toEqual([]);
  });

  it('the first call after a power cycle only reads the reset attention (6/29/00) and logs nothing', async () => {
    const s = await start('hitachi-47-modeb');
    s.drive.powerCycle();
    await s.form.EjectDiscIfPresentPortIo();
    expect(log(s.form)).toBe('');
    await s.form.EjectDiscIfPresentPortIo();
    expect(log(s.form)).toBe('No Disc in Drive, proceeding.\r\n');
  });

  it('a disc that is ready: ejected, then the 2 s wait', async () => {
    const s = await ready();
    s.sim.insertDisc('audio');
    await s.form.EjectDiscIfPresentPortIo();
    expect(log(s.form)).toBe('Disc in Tray - No disc is required, Ejecting, remove next time...\r\n');
    expect(s.drive.trayOpen).toBe(true);
    expect(waits()).toEqual([2000]);
  });

  it('a disc that is becoming ready (2/04/01): the same line, ejected', async () => {
    const s = await ready();
    s.drive.openTray();
    s.sim.insertDisc('audio');
    s.sim.options.becomingReadyMs = 100000;
    s.drive.closeTray();
    // Closing a tray on a disc raises the medium change; the drive says "becoming ready" first.
    await flushAttention(s.form);
    await s.form.EjectDiscIfPresentPortIo();
    expect(log(s.form)).toBe('Disc in Tray - No disc is required, Ejecting, remove next time...\r\n');
    expect(s.drive.trayOpen).toBe(true);
  });

  it('a medium change (6/28/00): "Unit Not ready... Ejecting"', async () => {
    const s = await ready();
    s.drive.openTray();
    s.sim.insertDisc('audio');
    s.drive.closeTray(); // the disc comes in: the next command gets the medium change
    await s.form.EjectDiscIfPresentPortIo();
    expect(log(s.form)).toBe('Unit Not ready... Ejecting\r\n');
    expect(s.drive.trayOpen).toBe(true);
    expect(waits()).toEqual([2000]);
  });

  it('the eject refused (outside Mode B): "Error Sending Stop Unit Command..."', async () => {
    const s = await start('hitachi');
    s.sim.insertDisc('audio');
    await flushAttention(s.form);
    await s.form.EjectDiscIfPresentPortIo();
    expect(log(s.form)).toBe(
      'Disc in Tray - No disc is required, Ejecting, remove next time...\r\nError Sending Stop Unit Command...\r\n',
    );
    expect(waits()).toEqual([]);
  });

  it('a drive that is off: "Error Grabbing Sence Data..."', async () => {
    const s = await ready();
    s.drive.setPowered(false);
    await s.form.EjectDiscIfPresentPortIo();
    expect(log(s.form)).toBe('Error Grabbing Sence Data...\r\n');
  });
});

// -----------------------------------------------------------------------------------------------------
describe('the 47/59 unlock (UnlockHitachiDrive)', () => {
  it.each([
    ['hitachi-47-modeb', 47],
    ['hitachi-59', 59],
  ] as const)(
    '%s with the %i radio: the RAM upload dump is refused before and works after',
    async (profile, revision) => {
      const s = await inModeB(profile);
      chooseRevision(s.form, revision);
      // Before: the drive takes no upload (E7 3B 06 gets no data phase, since power_flags bit 0x10 is clear), and
      // the execute that follows is refused (nothing valid was uploaded).
      expect(s.sim.uploadAllowed).toBe(false);
      expect(await dumpStart(s.form)).toBe(1);
      expect(log(s.form)).toContain('Ram Upload - Execute Failed\r\n');
      s.form.logTextBox.Text = '';
      expect(await s.form.UnlockHitachiDrive()).toBe(0);
      expect(log(s.form)).toBe('UnLocked!\r\n');
      expect(s.sim.uploadAllowed).toBe(true);
      // "Execute mode off" came last: the upload's valid flag is clear again.
      expect(s.sim.uploadValid).toBe(false);
      expect(await dumpStart(s.form)).toBe(0);
      expect(dumpMatches(s)).toBe(true);
    },
  );

  it.each([
    ['hitachi-46', 47],
    ['hitachi-58', 59],
  ] as const)(
    '%s needs no unlock for the dump: its firmware does not gate the upload (the unlock is harmless)',
    async (profile, revision) => {
      const s = await inModeB(profile);
      chooseRevision(s.form, revision);
      expect(await dumpStart(s.form)).toBe(0);
      expect(dumpMatches(s)).toBe(true);
      expect(await s.form.UnlockHitachiDrive()).toBe(0);
      expect(await dumpStart(s.form)).toBe(0);
      expect(dumpMatches(s)).toBe(true);
    },
  );

  it.each([
    [32, 'hitachi-32'],
    [36, 'hitachi-36'],
    [79, 'hitachi-79'],
  ] as const)('the %i radio does nothing: no commands, nothing logged', async (revision, profile) => {
    const s = await inModeB(profile);
    chooseRevision(s.form, revision);
    const send = vi.spyOn(s.drive, 'writeData');
    expect(await s.form.UnlockHitachiDrive()).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(log(s.form)).toBe('');
    expect(s.sim.uploadAllowed).toBe(false);
  });

  it('a 0059 with the 47 radio (the wrong revision): the 47 code sets the wrong flag, the upload stays refused', async () => {
    const s = await inModeB('hitachi-59');
    chooseRevision(s.form, 47);
    // The 12 bytes are not 0059's: the code runs but never ends the command (it stores to 0047's cmd_phase), so the
    // drive hangs until a power cycle; JungleFlasher doesn't check the 'HL' run, and its "execute mode off" then
    // times out on the hung drive.
    const result = await s.form.UnlockHitachiDrive();
    expect(s.sim.uploadAllowed).toBe(false);
    expect(log(s.form)).toContain('UnLocked!\r\n');
    expect(result).toBe(1);
    expect(log(s.form)).toContain('Disable Execute Failed\r\n');
    expect(s.sim.hangs).toBe(true);
    s.drive.powerCycle();
    expect(s.sim.hangs).toBe(false);
  }, 20000);

  it('outside Mode B nothing is armed, but JungleFlasher sees no failure: the refusal comes after the data phase', async () => {
    const s = await start('hitachi');
    chooseRevision(s.form, 47);
    expect(s.sim.modeB).toBe(false);
    // The first MODE SELECT meets the reset attention before its data phase, so it is the one that counts as failed
    // and is sent again (three tries); the next one is refused only at its end, which PioDataOut does not read.
    expect(await s.form.UnlockHitachiDrive()).toBe(0);
    expect(log(s.form)).toBe('UnLocked!\r\n');
    expect(s.sim.uploadAllowed).toBe(false);
    expect(await dumpStart(s.form)).toBe(1);
  });

  it('a drive that is off: "Ram Poke Failed"', async () => {
    const s = await inModeB('hitachi-47-modeb');
    chooseRevision(s.form, 47);
    s.drive.setPowered(false);
    expect(await s.form.UnlockHitachiDrive()).toBe(1);
    expect(log(s.form)).toBe('Ram Poke Failed\r\n');
  });

  it('the stale page byte: execute-on right after a key verification arms nothing until a REQUEST SENSE intervenes', async () => {
    // The key check (VerifyDriveKey: MODE SELECT page 3B, MODE SENSE page 3B) leaves 0x3B in the drive's response
    // buffer byte 8; a header-only "execute mode on" (page byte read from that buffer) is then silently ignored.
    const s = await inModeB('hitachi-47-modeb');
    chooseRevision(s.form, 47);
    expect(await s.form.VerifyDriveKey(s.sim.key)).toBe(1);
    const b = bus(s.form);
    expect(await b.out(MODE_SELECT_ON, HEADER)).toBe(0);
    expect(s.sim.uploadValid).toBe(false);
    await b.sense(); // REQUEST SENSE rewrites the buffer
    expect(await b.out(MODE_SELECT_ON, HEADER)).toBe(0);
    expect(s.sim.uploadValid).toBe(true);
  });

  it('with an EjectDiscIfPresentPortIo in between, as every operation starts, the unlock works after a key verification', async () => {
    const s = await inModeB('hitachi-47-modeb');
    chooseRevision(s.form, 47);
    expect(await s.form.VerifyDriveKey(s.sim.key)).toBe(1);
    await s.form.EjectDiscIfPresentPortIo(); // TEST UNIT READY and REQUEST SENSE: the buffer is rewritten
    expect(await s.form.UnlockHitachiDrive()).toBe(0);
    expect(s.sim.uploadAllowed).toBe(true);
  });

  it('the unlock right after a key verification, nothing in between: "UnLocked!" but nothing armed (the stale buffer)', async () => {
    const s = await inModeB('hitachi-47-modeb');
    chooseRevision(s.form, 47);
    expect(await s.form.VerifyDriveKey(s.sim.key)).toBe(1);
    expect(await s.form.UnlockHitachiDrive()).toBe(0);
    expect(log(s.form)).toContain('UnLocked!\r\n');
    expect(s.sim.uploadAllowed).toBe(false);
  });
});

// -----------------------------------------------------------------------------------------------------
describe('the 79 unlock (unlock79Button_Click, unlock79PlayButton_Click)', () => {
  const AUTOMATIC =
    'Playing 79Unlock Audio CD\r\nPausing 79Unlock Audio CD, after 500mS\r\nEjecting 79Unlock Audio CD\r\nDone!\r\n';

  /** The 79 with the unlock CD, in Mode B (the detection's probe), reading what its dump works with. */
  async function unlockCd(profile = 'hitachi-79-unlockcd'): Promise<Started> {
    const s = await start(profile);
    expect(s.sim.modeB).toBe(true);
    chooseRevision(s.form, 79);
    s.form.ramUploadTransferRadioButton.Checked = true;
    chooseRevision(s.form, 79);
    time.tick = 0.05; // the window after PLAY AUDIO is 100 to 1500 ms: let the Delay79 setting decide
    return s;
  }

  it('the check box texts', async () => {
    const s = await start('hitachi-79-unlockcd');
    expect(s.form.unlock79AutomaticCheckBox.CheckState).toBe(CheckState.Checked);
    s.form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    expect(log(s.form)).toBe('79 Unlock set to manual mode.\r\n');
    expect(s.form.unlock79Button.Text).toBe('Execute');
    expect(s.form.unlock79PlayButton.Enabled).toBe(true);
    s.form.unlock79AutomaticCheckBox.CheckState = CheckState.Checked;
    expect(log(s.form)).toBe('79 Unlock set to manual mode.\r\n79 Unlock set to Automatic.\r\n');
    expect(s.form.unlock79Button.Text).toBe('79 Unlock');
    expect(s.form.unlock79PlayButton.Enabled).toBe(false);
  });

  it('automatic: Delay79 is created at 500; the pause lands in the window; a RAM upload dump then works', async () => {
    const s = await unlockCd();
    expect(Registry.CurrentUser.CreateSubKey('JungleFlasher').GetValue('Delay79')).toBeNull();
    expect(await dumpStart(s.form)).toBe(1); // refused before: 0079's upload needs power_flags bit 0x10
    s.form.logTextBox.Text = '';
    time.slept.length = 0;
    await s.form.unlock79Button_Click();
    expect(log(s.form)).toBe(AUTOMATIC);
    expect(Registry.CurrentUser.CreateSubKey('JungleFlasher').GetValue('Delay79')).toBe('500');
    expect(waits()).toEqual([500, 2000]);
    expect(s.drive.trayOpen).toBe(true); // ejected
    expect(s.sim.uploadAllowed).toBe(true);
    expect(await dumpStart(s.form)).toBe(0);
    expect(dumpMatches(s)).toBe(true);
  });

  it.each([
    ['0', false],
    ['50', false],
    ['300', true],
    ['1400', true],
    ['2500', false],
  ])('automatic with Delay79 %s mS: unlocked %s', async (delay, unlocked) => {
    const s = await unlockCd();
    const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    key.SetValue('Delay79', delay);
    key.Close();
    await s.form.unlock79Button_Click();
    // The command sequence is the same whatever the delay: "Done!" is logged even when the code was never there.
    expect(log(s.form)).toBe(AUTOMATIC.replace('after 500mS', `after ${delay}mS`));
    expect(s.sim.uploadAllowed).toBe(unlocked);
    // Without the code the dump's execute still runs (the unlock's MODE SELECT armed it): it answers zeros.
    await dumpStart(s.form);
    expect(dumpMatches(s)).toBe(unlocked);
  });

  it('automatic on a drive that has been through the disc once: the second run on a stock 0079 plays again', async () => {
    const s = await unlockCd();
    await s.form.unlock79Button_Click();
    expect(s.sim.uploadAllowed).toBe(true);
    s.form.logTextBox.Text = '';
    await s.form.hitachiCloseTrayButton_Click();
    expect(log(s.form)).toBe('Tray Closing\r\n');
  });

  it('automatic without the CD: PLAY AUDIO is refused (no medium) six times, then "Failed to Play 79Unlock Audio CD"', async () => {
    const s = await unlockCd('hitachi-79');
    const writes = vi.spyOn(s.drive, 'writeData');
    await s.form.unlock79Button_Click();
    expect(log(s.form)).toBe('Playing 79Unlock Audio CD\r\nFailed to Play 79Unlock Audio CD\r\n');
    expect(writes.mock.calls.filter(([cdb]) => cdb[0] === 0xa5)).toHaveLength(6);
    expect(s.sim.uploadAllowed).toBe(false);
  });

  it('automatic with an ordinary audio CD: plays, pauses, ejects, executes nothing', async () => {
    const s = await unlockCd('hitachi-79');
    s.sim.insertDisc('audio');
    s.drive.openTray();
    s.drive.closeTray();
    await s.form.unlock79Button_Click();
    expect(log(s.form)).toBe(AUTOMATIC);
    expect(s.sim.uploadAllowed).toBe(false);
  });

  it('automatic outside Mode B: PLAY AUDIO is not a normal-mode opcode', async () => {
    const s = await unlockCd();
    s.drive.powerCycle();
    expect(s.sim.modeB).toBe(false);
    await s.form.unlock79Button_Click();
    expect(log(s.form)).toBe('Playing 79Unlock Audio CD\r\nFailed to Play 79Unlock Audio CD\r\n');
    expect(s.sim.uploadAllowed).toBe(false);
  });

  it('manual: the first Play press meets the reset attention: "Failed to Play", the second plays', async () => {
    const s = await unlockCd();
    s.form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    s.form.logTextBox.Text = '';
    await s.form.unlock79PlayButton_Click();
    expect(log(s.form)).toBe('Failed to Play 79Unlock Audio CD\r\n');
    expect(s.form.unlock79PlayButton.Text).toBe('Play');
    await s.form.unlock79PlayButton_Click();
    expect(s.form.unlock79PlayButton.Text).toBe('Pause');
  });

  it('manual: Play, Pause (with its box), eject by hand, Execute', async () => {
    const s = await unlockCd();
    await flushAttention(s.form);
    s.form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    s.form.logTextBox.Text = '';
    expect(s.form.unlock79PlayButton.Text).toBe('Play');
    await s.form.unlock79PlayButton_Click();
    expect(log(s.form)).toBe('Played 79Unlock Audio CD\r\n');
    expect(s.form.unlock79PlayButton.Text).toBe('Pause');
    expect(waits()).toEqual([200]);
    time.now += 300; // the person takes their time (inside the window)
    await s.form.unlock79PlayButton_Click();
    expect(log(s.form)).toBe('Played 79Unlock Audio CD\r\nPaused 79Unlock Audio CD\r\n');
    expect(s.form.unlock79PlayButton.Text).toBe('Play');
    expect(s.boxes).toEqual([
      {
        text:
          'Now! You Need to Physically eject the 79Unlock CD, then, click the\n' +
          "'Unlock' button to execute the unlock code in Ram.\n\n" +
          "Select the IO Port the 79 is on, click 'Open' button in Port Properties.",
        caption: '79 Unlock',
      },
    ]);
    expect(s.sim.uploadAllowed).toBe(false);
    expect(await bus(s.form).nonData(START_STOP_EJECT)).toBe(0); // the person presses the drive's eject button
    await s.form.unlock79Button_Click();
    expect(log(s.form)).toContain('UnLocked!\r\n');
    expect(s.sim.uploadAllowed).toBe(true);
    expect(await dumpStart(s.form)).toBe(0);
    expect(dumpMatches(s)).toBe(true);
  });

  it('manual, paused too late (past the window): the execute runs nothing', async () => {
    const s = await unlockCd();
    await flushAttention(s.form);
    s.form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    await s.form.unlock79PlayButton_Click();
    time.now += 5000;
    await s.form.unlock79PlayButton_Click();
    await s.form.unlock79Button_Click();
    expect(log(s.form)).toContain('UnLocked!\r\n'); // as the original: the execute's result says nothing of the code
    expect(s.sim.uploadAllowed).toBe(false);
  });

  it('manual without the CD: "Failed to Play 79Unlock Audio CD", the button stays "Play"', async () => {
    const s = await unlockCd('hitachi-79');
    s.form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    s.form.logTextBox.Text = '';
    await s.form.unlock79PlayButton_Click();
    expect(log(s.form)).toBe('Failed to Play 79Unlock Audio CD\r\n');
    expect(s.form.unlock79PlayButton.Text).toBe('Play');
  });

  it('manual Pause with nothing playing: "Failed to Pause 79Unlock Audio CD"', async () => {
    const s = await unlockCd();
    await flushAttention(s.form);
    s.form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    s.form.logTextBox.Text = '';
    s.form.unlock79PlayButton.Text = 'Pause';
    await s.form.unlock79PlayButton_Click();
    expect(log(s.form)).toBe('Failed to Pause 79Unlock Audio CD\r\n');
    expect(s.form.unlock79PlayButton.Text).toBe('Pause');
    expect(s.boxes).toEqual([]);
  });

  it('manual Execute outside Mode B: the unlock code is not there, nothing is armed', async () => {
    const s = await unlockCd();
    s.form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    s.form.logTextBox.Text = '';
    s.drive.powerCycle();
    await s.form.unlock79Button_Click();
    // E7 3B 07 is in the normal opcode table too, but with the execute mode not armed it is refused: "UnLock Failed.."
    expect(log(s.form)).toMatch(/UnLock Failed\.?\.?\r\n/);
    expect(s.sim.uploadAllowed).toBe(false);
  });

  it('the CK3 Pro menu entry (menu 3, entry 2) runs the automatic unlock as an operation', async () => {
    const s = await unlockCd();
    vi.spyOn(s.form, 'RestoreCk3cpLcdTitleLater').mockResolvedValue(undefined);
    s.form.ck3cpMenuLevel = 3;
    s.form.ck3cpMenuIndex = 3;
    s.form.ck3cpSubMenuIndex = 2;
    await s.form.HandleCk3cpMenuButton(4);
    expect(log(s.form)).toContain('Done!\r\n');
    expect(s.sim.uploadAllowed).toBe(true);
  });
});
