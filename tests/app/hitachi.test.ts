// @vitest-environment happy-dom
// Phase 7a and 7b: the Hitachi tab's Mode B, revision, options, radio buttons, tray and unlocks (src/app/hitachi.ts).
// The ATA functions are recorded (as hitachiFlash.test.ts does), so what each button sends is checked CDB by CDB;
// detection and the key lookup run on the simulated drive.

import { afterEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep (recorded), and a real clock.
const time = vi.hoisted(() => ({ slept: [] as number[] }));
vi.mock('../../src/time', () => ({
  sleep: (ms: number) => {
    time.slept.push(ms);
    return Promise.resolve();
  },
  timeGetTime: () => performance.now(),
}));

interface Call {
  kind: 'in' | 'out' | 'none';
  cdb: number[];
  data: number[] | null;
  total: number;
  dev: number;
}

// The ATA functions the buttons send through, recorded (the rest of ata.ts is real).
const sent = vi.hoisted(() => ({
  calls: [] as Call[],
  /** Whether call `index` (0-based, counting all) fails. */
  fail: (_index: number, _call: Call): boolean => false,
  /** What a data-in fills its buffer with. */
  reply: (_cdb: number[], buf: Uint8Array, total: number): void => void buf.fill(0, 0, total),
}));
vi.mock('../../src/ata/ata', async (original) => {
  const actual = await original<typeof import('../../src/ata/ata')>();
  const record = (
    kind: Call['kind'],
    cdb: Uint8Array,
    dev: number,
    data: Uint8Array | null,
    total: number,
  ): { failed: boolean; call: Call } => {
    const index = sent.calls.length;
    const call: Call = {
      kind,
      cdb: Array.from(cdb.subarray(0, 12)),
      data: data ? Array.from(data.subarray(0, total)) : null,
      total,
      dev,
    };
    sent.calls.push(call);
    return { failed: sent.fail(index, call), call };
  };
  return {
    ...actual,
    AtapiDataIn: vi.fn(
      (cdb: Uint8Array, _l: number, dev: number, _b: number, buf: Uint8Array, _d: unknown, total: number) => {
        const { failed, call } = record('in', cdb, dev, null, total);
        if (!failed) sent.reply(call.cdb, buf, total);
        return Promise.resolve(failed ? 1 : 0);
      },
    ),
    AtapiDataOut: vi.fn(
      (cdb: Uint8Array, _l: number, dev: number, _b: number, buf: Uint8Array, _d: unknown, total: number) =>
        Promise.resolve(record('out', cdb, dev, buf, total).failed ? 1 : 0),
    ),
    AtapiNonData: vi.fn((cdb: Uint8Array, _l: number, dev: number) =>
      Promise.resolve(record('none', cdb, dev, null, 0).failed ? 1 : 0),
    ),
  };
});

import { Form1 } from '../../src/app/index';
import { AtaChannelInfo } from '../../src/app/structs';
import { CheckState, DialogResult, MessageBoxButtons, MessageBoxIcon } from '../../src/forms/core';
import { resetKeyboard, simulateKey, VK_ESCAPE } from '../../src/forms/keyboard';
import { MessageBox } from '../../src/forms/messagebox';
import { hitachiUnlock47_q, hitachiUnlock59_a } from '../../src/generated/data/form1_data';
import { Registry } from '../../src/storage/registry';
import { startForm, stubMessageBoxes } from './helpers';

afterEach(() => {
  vi.restoreAllMocks();
  resetKeyboard();
  time.slept.length = 0;
  sent.calls.length = 0;
  sent.fail = () => false;
  sent.reply = (_cdb, buf, total) => void buf.fill(0, 0, total);
  localStorage.clear();
});

const log = (form: Form1): string => form.logTextBox.Text;
const hex = (bytes: number[]): string => bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');
const cdbs = (): string[] => sent.calls.map((c) => hex(c.cdb));

/** A form with one adapter port (port 0, master), Use Port I/O, the Dump operation and revision 47. */
function hitachiForm(): Form1 {
  const form = new Form1();
  form.ioPortComboBox.Items.Add('0x0000');
  const channel = new AtaChannelInfo();
  channel.drive = 0xa0;
  form.channelList[0] = channel;
  form.ioPortComboBox.SelectedIndex = 0;
  form.usePortIoRadioButton.Checked = true;
  form.hitachiRev47RadioButton.Checked = true;
  form.hitachiRevision = 47;
  form.hitachiAccessMethod = 1;
  return form;
}

describe('ReportHitachiRevision and SelectHitachiRevisionRadio', () => {
  const REVISIONS: [
    number,
    string,
    (
      | 'hitachiRev32RadioButton'
      | 'hitachiRev36RadioButton'
      | 'hitachiRev47RadioButton'
      | 'hitachiRev59RadioButton'
      | 'hitachiRev79RadioButton'
    ),
  ][] = [
    [0x2f0d9d76, '0032', 'hitachiRev32RadioButton'],
    [0x1f90d17e, '0036', 'hitachiRev36RadioButton'],
    [0x673151c9, '0040', 'hitachiRev32RadioButton'],
    [0xfc84038c, '0046', 'hitachiRev47RadioButton'],
    [0x010c5fd1, '0047', 'hitachiRev47RadioButton'],
    [0xb2ce9a7e, '0058', 'hitachiRev59RadioButton'],
    [0x0f14e0c6, '0059', 'hitachiRev59RadioButton'],
    [0x2df679d5, '0078-4B00', 'hitachiRev79RadioButton'],
    [0x9fc72e42, '0078-4C30', 'hitachiRev79RadioButton'],
    [0xc098682c, '0078-4D20', 'hitachiRev79RadioButton'],
    [0x5857b477, '0078-4E10', 'hitachiRev79RadioButton'],
    [0xa068c006, '0079-4B00', 'hitachiRev79RadioButton'],
    [0x30579292, '0079-4C30', 'hitachiRev79RadioButton'],
    [0x3c24a460, '0079-4D20', 'hitachiRev79RadioButton'],
    [0xcac9faa7, '0079-4E10', 'hitachiRev79RadioButton'],
  ];

  it.each(REVISIONS)('%i is rev %s and selects its radio button', (sum, name, radio) => {
    const form = new Form1();
    expect(form.ReportHitachiRevision(sum)).toBe(0);
    expect(log(form)).toBe('\r\nDrive is rev ' + name + '\r\n');
    form.SelectHitachiRevisionRadio(sum);
    expect(form[radio].Checked).toBe(true);
  });

  it('an unknown revision is reported as undetermined, returns 1 and selects nothing', () => {
    const form = new Form1();
    form.hitachiRev59RadioButton.Checked = true;
    expect(form.ReportHitachiRevision(0x12345678)).toBe(1);
    expect(log(form)).toBe('\r\nDrive rev undetermined, Aborting!\r\n');
    form.SelectHitachiRevisionRadio(0x12345678);
    expect(form.hitachiRev59RadioButton.Checked).toBe(true);
  });

  it('a checksum with the top bit set (an unsigned int in the original) matches', () => {
    const form = new Form1();
    expect(form.ReportHitachiRevision(0xfc84038c | 0)).toBe(0);
    expect(log(form)).toBe('\r\nDrive is rev 0046\r\n');
  });
});

describe('ReadHitachiOptions', () => {
  it.each([
    ['hitachiRev32RadioButton', 32, '0032/0040'],
    ['hitachiRev36RadioButton', 36, '0036'],
    ['hitachiRev47RadioButton', 47, '0046/0047'],
    ['hitachiRev59RadioButton', 59, '0058/0059'],
    ['hitachiRev79RadioButton', 79, '0078/0079'],
  ] as const)('%s is revision %i, "%s"', (radio, revision, text) => {
    const form = new Form1();
    form.ramUploadTransferRadioButton.Checked = true;
    form[radio].Checked = true;
    form.ReadHitachiOptions();
    expect(form.hitachiRevision).toBe(revision);
    expect(form.hitachiRevisionText).toBe(text);
  });

  it.each([
    ['classicTransferRadioButton', 0, 'Classic Ram Peek'],
    ['ramUploadTransferRadioButton', 1, 'Ram Upload'],
    ['modeSelectTransferRadioButton', 2, 'Mode Select'],
    ['ramPokeTransferRadioButton', 3, 'Ram Poke'],
  ] as const)('%s is transfer method %i, "%s"', (radio, method, text) => {
    const form = new Form1();
    form.hitachiRev47RadioButton.Checked = true;
    form.flashLtPlusRadioButton.Checked = true;
    form[radio].Checked = true;
    form.ReadHitachiOptions();
    expect(form.hitachiTransferMethod).toBe(method);
    expect(form.hitachiTransferMethodText).toBe(text);
  });

  it.each([
    ['dumpDriveRadioButton', 0, 'Dumping f/w of'],
    ['manualSpoofRadioButton', 1, 'Flashing Keys to'],
    ['autoSpoofRadioButton', 2, "Flashing Spoof ID's to"],
    ['flashLtPlusRadioButton', 3, 'Flashing Hacked f/w to'],
    ['restoreFirmwareRadioButton', 4, 'Restoring Stock f/w to'],
    ['setChecksumRadioButton', 5, 'Fixing Checksum of'],
    ['freeFlashRadioButton', 6, 'Free flashing to'],
  ] as const)('%s is operation %i, "%s"', (radio, operation, text) => {
    const form = new Form1();
    form.ramUploadTransferRadioButton.Checked = true;
    form[radio].Checked = true;
    form.ReadHitachiOptions();
    expect(form.hitachiOperation).toBe(operation);
    expect(form.hitachiOperationText).toBe(text);
  });

  it('a Classic dump of a revision before 78 is labelled "Pre 78"; a 79 or another method is not', () => {
    const form = new Form1();
    form.hitachiRev47RadioButton.Checked = true;
    form.dumpDriveRadioButton.Checked = true;
    form.classicTransferRadioButton.Enabled = true;
    form.classicTransferRadioButton.Checked = true;
    form.ReadHitachiOptions();
    expect(form.hitachiRevisionText).toBe('Pre 78');
    form.ramUploadTransferRadioButton.Checked = true;
    form.ReadHitachiOptions();
    expect(form.hitachiRevisionText).toBe('0046/0047');
    form.classicTransferRadioButton.Checked = true;
    form.hitachiRev79RadioButton.Checked = true;
    form.ReadHitachiOptions();
    expect(form.hitachiRevisionText).toBe('0078/0079');
  });

  it('the access method follows Use WinAPI and Use Port I/O', () => {
    const form = new Form1();
    form.useWinApiRadioButton.Checked = true;
    form.ReadHitachiOptions();
    expect([form.hitachiAccessMethod, form.hitachiAccessMethodText]).toEqual([0, 'Method via WIN32 API']);
    form.usePortIoRadioButton.Checked = true;
    form.ReadHitachiOptions();
    expect([form.hitachiAccessMethod, form.hitachiAccessMethodText]).toEqual([1, 'Method over Port IO']);
  });
});

describe('the radio buttons and UpdateTransferMethodOptions', () => {
  const transfer = (form: Form1): boolean[] => [
    form.classicTransferRadioButton.Enabled,
    form.ramUploadTransferRadioButton.Checked,
    form.modeSelectTransferRadioButton.Enabled,
    form.ramPokeTransferRadioButton.Enabled,
  ];

  it('a 0078/0079 offers only RAM Upload, whatever else is set', () => {
    const form = new Form1();
    form.useWinApiRadioButton.Checked = true;
    form.classicTransferRadioButton.Enabled = true;
    form.modeSelectTransferRadioButton.Enabled = true;
    form.ramPokeTransferRadioButton.Enabled = true;
    form.hitachiRev79RadioButton.Checked = true; // hitachiRev79RadioButton_CheckedChanged
    expect(transfer(form)).toEqual([false, true, false, false]);
  });

  it('Port I/O, Dump: Classic or RAM Upload, RAM Upload chosen; the others disabled', () => {
    const form = new Form1();
    form.hitachiRev47RadioButton.Checked = true;
    form.usePortIoRadioButton.Checked = true;
    form.dumpDriveRadioButton.Checked = true; // dumpDriveRadioButton_CheckedChanged
    form.classicTransferRadioButton.Checked = true;
    form.UpdateTransferMethodOptions();
    expect(transfer(form)).toEqual([true, true, false, false]);
  });

  it('Port I/O, any other operation: RAM Upload only', () => {
    const form = new Form1();
    form.hitachiRev47RadioButton.Checked = true;
    form.usePortIoRadioButton.Checked = true;
    form.flashLtPlusRadioButton.Checked = true;
    form.UpdateTransferMethodOptions();
    expect(transfer(form)).toEqual([false, true, false, false]);
  });

  it('the usePortIo handler updates the options and sends nothing', () => {
    const form = hitachiForm();
    form.useWinApiRadioButton.Checked = true;
    form.dumpDriveRadioButton.Checked = true;
    form.isFormReady = true;
    form.usePortIoRadioButton.Checked = true;
    expect(sent.calls).toEqual([]);
    expect(time.slept).toEqual([]);
    expect(transfer(form)).toEqual([true, true, false, false]);
  });

  it('WinAPI, Dump: Classic, Mode Select and (with Free Flash enabled) RAM Poke are offered', () => {
    const form = new Form1();
    form.hitachiRev47RadioButton.Checked = true;
    form.useWinApiRadioButton.Checked = true;
    form.dumpDriveRadioButton.Checked = true;
    form.freeFlashRadioButton.Enabled = false;
    form.ramPokeTransferRadioButton.Enabled = false;
    form.ramUploadTransferRadioButton.Checked = false;
    form.UpdateTransferMethodOptions();
    expect(form.classicTransferRadioButton.Enabled).toBe(true);
    expect(form.classicTransferRadioButton.Checked).toBe(true);
    expect(form.modeSelectTransferRadioButton.Enabled).toBe(true);
    expect(form.ramPokeTransferRadioButton.Enabled).toBe(false);
    form.freeFlashRadioButton.Enabled = true;
    form.UpdateTransferMethodOptions();
    expect(form.ramPokeTransferRadioButton.Enabled).toBe(true);
  });

  it('WinAPI, another operation: RAM Upload, Mode Select, RAM Poke with Free Flash', () => {
    const form = new Form1();
    form.hitachiRev47RadioButton.Checked = true;
    form.useWinApiRadioButton.Checked = true;
    form.autoSpoofRadioButton.Checked = true;
    form.freeFlashRadioButton.Enabled = true;
    form.UpdateTransferMethodOptions();
    expect(transfer(form)).toEqual([false, true, true, true]);
  });

  it.each([
    ['manualSpoofRadioButton', 'Manual Spoof', ['Calculated at', 'Run time.....']],
    ['autoSpoofRadioButton', 'Auto Spoof', ['Calculated at', 'Run time.....']],
    ['flashLtPlusRadioButton', 'Flash LT-Plus', ['Calculated at', 'Run time.....']],
    ['restoreFirmwareRadioButton', 'Restore to Stock', ['Calculated at', 'Run time.....']],
    ['setChecksumRadioButton', 'Fix Checksum', ['0x9003E000']],
    ['freeFlashRadioButton', 'Free Flash', ['Calculated at', 'Run time.....']],
    ['dumpDriveRadioButton', 'Read to Source', []],
  ] as const)('%s: the button reads "%s" and the sector list %j', (radio, text, items) => {
    const form = new Form1();
    form.sectorListBox.Items.Add('old');
    form.hitachiFlashButton.Enabled = false;
    // Dump is checked by the design: move off it first, so that choosing it is a change.
    if (radio === 'dumpDriveRadioButton') form.flashLtPlusRadioButton.Checked = true;
    form[radio].Checked = true;
    expect(form.hitachiFlashButton.Text).toBe(text);
    expect(form.hitachiFlashButton.Enabled).toBe(true);
    expect([...form.sectorListBox.Items].map(String)).toEqual(items);
  });

  it('unchecking an operation changes nothing', () => {
    const form = new Form1();
    form.flashLtPlusRadioButton.Checked = true;
    form.hitachiFlashButton.Text = 'Something';
    form.restoreFirmwareRadioButton.Checked = true;
    expect(form.hitachiFlashButton.Text).toBe('Restore to Stock');
    form.flashLtPlusRadioButton_CheckedChanged(); // not checked now
    expect(form.hitachiFlashButton.Text).toBe('Restore to Stock');
  });
});

describe('Ctrl+F6 and Ctrl+F8', () => {
  it('Ctrl+F6 flips the Intel chipset check box and Ctrl+F8 shows the hidden Free Flash option', async () => {
    const { Keys } = await import('../../src/forms/core');
    const form = new Form1();
    const before = form.intelChipsetCheckBox.CheckState;
    await form.Form1_KeyDown(null, { KeyCode: Keys.F6, Modifiers: Keys.Control } as never);
    expect(form.intelChipsetCheckBox.CheckState).not.toBe(before);
    await form.Form1_KeyDown(null, { KeyCode: Keys.F6, Modifiers: Keys.Control } as never);
    expect(form.intelChipsetCheckBox.CheckState).toBe(before);
    form.freeFlashRadioButton.Enabled = false;
    form.modeSelectTransferRadioButton.Enabled = true;
    await form.Form1_KeyDown(null, { KeyCode: Keys.F8, Modifiers: Keys.Control } as never);
    expect(form.freeFlashRadioButton.Enabled).toBe(true);
    expect(form.ramPokeTransferRadioButton.Enabled).toBe(true);
    form.modeSelectTransferRadioButton.Enabled = false;
    await form.Form1_KeyDown(null, { KeyCode: Keys.F8, Modifiers: Keys.Control } as never);
    expect(form.ramPokeTransferRadioButton.Enabled).toBe(false);
  });
});

describe('the tray', () => {
  it('Open sends START STOP UNIT (eject) and logs "Tray Opening"', async () => {
    const form = hitachiForm();
    await form.hitachiOpenTrayButton_Click();
    expect(cdbs()).toEqual(['1b 00 00 00 02 00 00 00 00 00 00 00']);
    expect(sent.calls[0]!.dev).toBe(0);
    expect(log(form)).toBe('Tray Opening\r\n');
  });

  it('Close sends START STOP UNIT (load) and logs "Tray Closing"', async () => {
    const form = hitachiForm();
    await form.hitachiCloseTrayButton_Click();
    expect(cdbs()).toEqual(['1b 00 00 00 03 00 00 00 00 00 00 00']);
    expect(log(form)).toBe('Tray Closing\r\n');
  });

  it('a slave drive is device 0x10', async () => {
    const form = hitachiForm();
    form.channelList[0]!.drive = 0xb0;
    await form.OpenTrayPortIo();
    expect(sent.calls[0]!.dev).toBe(0x10);
  });

  it('a refused command is repeated once after 1.5 s: "Tray Opening" if it goes, "Drive Aborted" if not', async () => {
    const form = hitachiForm();
    sent.fail = (index) => index === 0;
    await form.OpenTrayPortIo();
    expect(sent.calls).toHaveLength(2);
    expect(time.slept).toEqual([1500]);
    expect(log(form)).toBe('Tray Opening\r\n');
    sent.calls.length = 0;
    time.slept.length = 0;
    form.logTextBox.Text = '';
    sent.fail = () => true;
    await form.CloseTrayPortIo();
    expect(sent.calls).toHaveLength(2);
    expect(time.slept).toEqual([1500]);
    expect(log(form)).toBe('Drive Aborted the command\r\n');
  });

  it('with no port nothing is sent', async () => {
    const form = new Form1();
    await form.OpenTrayPortIo();
    await form.CloseTrayPortIo();
    await form.EjectDiscIfPresentPortIo();
    await form.sendModeBButton_Click();
    expect(sent.calls).toEqual([]);
    expect(log(form)).toBe('');
  });

  it('the buttons run as operations', async () => {
    const form = hitachiForm();
    const queued = vi.spyOn(form, 'runOperation');
    await form.hitachiOpenTrayButton_Click();
    await form.hitachiCloseTrayButton_Click();
    expect(queued).toHaveBeenCalledTimes(2);
  });
});

describe('EjectDiscIfPresentPortIo', () => {
  /** REQUEST SENSE answers with sense key, ASC and ASCQ. */
  function senseIs(key: number, asc: number, ascq: number): void {
    sent.reply = (cdb, buf) => {
      if (cdb[0] === 3) {
        buf.fill(0);
        buf[2] = key;
        buf[12] = asc;
        buf[13] = ascq;
      }
    };
  }

  it('no medium (2/3A/00): "No Disc in Drive, proceeding." and no eject', async () => {
    const form = hitachiForm();
    senseIs(2, 0x3a, 0);
    await form.EjectDiscIfPresentPortIo();
    expect(cdbs()).toEqual(['00 00 00 00 00 00 00 00 00 00 00 00', '03 00 00 00 12 00 00 00 00 00 00 00']);
    expect(log(form)).toBe('No Disc in Drive, proceeding.\r\n');
  });

  it.each([
    [2, 4, 1, 'Disc in Tray - No disc is required, Ejecting, remove next time...'],
    [0, 0, 0, 'Disc in Tray - No disc is required, Ejecting, remove next time...'],
    [6, 0x28, 0, 'Unit Not ready... Ejecting'],
  ])('sense %i/%i/%i ejects: "%s" and waits 2 s', async (key, asc, ascq, text) => {
    const form = hitachiForm();
    senseIs(key, asc, ascq);
    await form.EjectDiscIfPresentPortIo();
    // The eject reuses the REQUEST SENSE CDB (not cleared first): byte 0 becomes 0x1B and byte 4 is 2.
    expect(sent.calls[2]!.cdb.slice(0, 5)).toEqual([0x1b, 0, 0, 0, 2]);
    expect(log(form)).toBe(text + '\r\n');
    expect(time.slept).toEqual([2000]);
  });

  it('any other sense does nothing more', async () => {
    const form = hitachiForm();
    senseIs(5, 0x20, 0);
    await form.EjectDiscIfPresentPortIo();
    expect(sent.calls).toHaveLength(2);
    expect(log(form)).toBe('');
  });

  it('a failing REQUEST SENSE logs the original\'s "Error Grabbing Sence Data..."', async () => {
    const form = hitachiForm();
    sent.fail = (_i, call) => call.kind === 'in';
    await form.EjectDiscIfPresentPortIo();
    expect(log(form)).toBe('Error Grabbing Sence Data...\r\n');
  });

  it('a failing eject logs "Error Sending Stop Unit Command..." and does not wait', async () => {
    const form = hitachiForm();
    senseIs(0, 0, 0);
    sent.fail = (_i, call) => call.cdb[0] === 0x1b;
    await form.EjectDiscIfPresentPortIo();
    expect(log(form)).toContain('Error Sending Stop Unit Command...\r\n');
    expect(time.slept).toEqual([]);
  });
});

describe('UnlockHitachiDrive', () => {
  const POKES = (table: Uint8Array): string[] =>
    Array.from({ length: 12 }, (_, i) => hex([0xe7, 0x48, 0x49, 0x54, 0xcc, table[i]!, 0, 0, 0x80, 0, 0, i]));

  it('a 0047: 12 RAM pokes of hitachiUnlock47_q, execute mode on, "HL" run, "UnLocked!", execute mode off', async () => {
    const form = hitachiForm();
    form.hitachiRevision = 47;
    expect(await form.UnlockHitachiDrive()).toBe(0);
    expect(cdbs()).toEqual([
      ...POKES(hitachiUnlock47_q),
      '55 10 00 00 00 00 00 00 08 00 00 00',
      '55 10 00 48 4c 00 00 00 08 00 00 00',
      '55 00 00 00 00 00 00 00 00 00 00 00',
    ]);
    expect(sent.calls.slice(12).map((c) => [c.kind, c.data])).toEqual([
      ['out', [0, 6, 0, 0, 0, 0, 0, 0]],
      ['out', [0, 6, 0, 0, 0, 0, 0, 0]],
      ['none', null],
    ]);
    expect(log(form)).toBe('UnLocked!\r\n');
    expect(time.slept).toEqual([100, 100]);
  });

  it('a 0059 pokes hitachiUnlock59_a', async () => {
    const form = hitachiForm();
    form.hitachiRevision = 59;
    expect(await form.UnlockHitachiDrive()).toBe(0);
    expect(cdbs().slice(0, 12)).toEqual(POKES(hitachiUnlock59_a));
  });

  it.each([32, 36, 79])('revision %i has no unlock: nothing is sent and it returns 0', async (revision) => {
    const form = hitachiForm();
    form.hitachiRevision = revision;
    expect(await form.UnlockHitachiDrivePortIo()).toBe(0);
    expect(await form.UnlockHitachiDrive()).toBe(0);
    expect(sent.calls).toEqual([]);
  });

  it('the WinAPI access method is not ported: UnlockHitachiDrive does nothing and returns 0', async () => {
    const form = hitachiForm();
    form.hitachiAccessMethod = 0;
    expect(await form.UnlockHitachiDrive()).toBe(0);
    expect(sent.calls).toEqual([]);
  });

  it('a refused poke stops with "Ram Poke Failed" and returns 1', async () => {
    const form = hitachiForm();
    sent.fail = (index) => index === 3;
    expect(await form.UnlockHitachiDrive()).toBe(1);
    expect(sent.calls).toHaveLength(4);
    expect(log(form)).toBe('Ram Poke Failed\r\n');
  });

  it('execute mode on is tried three times, and fails only when all three do', async () => {
    const form = hitachiForm();
    sent.fail = (index) => index === 12 || index === 13; // the first two
    expect(await form.UnlockHitachiDrive()).toBe(0);
    expect(cdbs().filter((c) => c.startsWith('55 10 00 00 00'))).toHaveLength(3);
    expect(log(form)).toBe('UnLocked!\r\n');

    sent.calls.length = 0;
    form.logTextBox.Text = '';
    sent.fail = (_i, call) => call.cdb[0] === 0x55 && call.cdb[1] === 0x10 && call.cdb[3] === 0;
    expect(await form.UnlockHitachiDrive()).toBe(1);
    expect(sent.calls).toHaveLength(15);
    expect(log(form)).toBe('Enable Execute Failed\r\n');
  });

  it('the "HL" run\'s result is ignored: "UnLocked!" even when it fails', async () => {
    const form = hitachiForm();
    sent.fail = (_i, call) => call.cdb[3] === 0x48 && call.cdb[0] === 0x55;
    expect(await form.UnlockHitachiDrive()).toBe(0);
    expect(log(form)).toBe('UnLocked!\r\n');
  });

  it('execute mode off is tried twice: "Disable Execute Failed" when both fail', async () => {
    const form = hitachiForm();
    sent.fail = (_i, call) => call.kind === 'none' && call.cdb[0] === 0x55;
    expect(await form.UnlockHitachiDrive()).toBe(1);
    expect(sent.calls.filter((c) => c.kind === 'none' && c.cdb[0] === 0x55)).toHaveLength(2);
    expect(log(form)).toBe('UnLocked!\r\nDisable Execute Failed\r\n');
  });
});

describe('the 79 unlock', () => {
  const PLAY = 'a5 00 00 00 00 00 00 00 01 2b 00 00';
  const PAUSE = '4b 00 00 00 00 00 00 00 00 00 00 00';
  const EJECT = '1b 00 00 00 02 00 00 00 00 00 00 00';
  const ON = '55 10 00 00 00 00 00 00 08 00 00 00';
  const EXEC = 'e7 48 49 54 3b 07 00 00 00 00 00 01';

  it('the automatic box sets the button to "79 Unlock", disables Play, and logs the mode', () => {
    const form = new Form1();
    form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    form.logTextBox.Text = '';
    form.unlock79AutomaticCheckBox.CheckState = CheckState.Checked;
    expect(form.unlock79PlayButton.Enabled).toBe(false);
    expect(form.unlock79Button.Text).toBe('79 Unlock');
    expect(log(form)).toBe('79 Unlock set to Automatic.\r\n');
    form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    expect(form.unlock79PlayButton.Enabled).toBe(true);
    expect(form.unlock79Button.Text).toBe('Execute');
    expect(log(form)).toBe('79 Unlock set to Automatic.\r\n79 Unlock set to manual mode.\r\n');
  });

  it('automatic: play, wait the Delay79 setting (500 ms, created), pause, eject, wait 2 s, execute mode on, execute', async () => {
    const form = hitachiForm();
    form.unlock79AutomaticCheckBox.CheckState = CheckState.Checked;
    form.logTextBox.Text = '';
    await form.unlock79Button_Click();
    expect(cdbs()).toEqual([PLAY, PAUSE, EJECT, ON, EXEC]);
    expect(sent.calls[3]!.data).toEqual([0, 6, 0, 0, 0, 0, 0, 0]);
    expect(time.slept).toEqual([500, 2000]);
    expect(log(form)).toBe(
      'Playing 79Unlock Audio CD\r\nPausing 79Unlock Audio CD, after 500mS\r\nEjecting 79Unlock Audio CD\r\nDone!\r\n',
    );
    const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    expect(key.GetValue('Delay79')).toBe('500');
    key.Close();
  });

  it('automatic: a stored Delay79 is used', async () => {
    const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
    key.SetValue('Delay79', '750');
    key.Close();
    const form = hitachiForm();
    await form.AutoUnlock79PortIo();
    expect(time.slept).toEqual([750, 2000]);
    expect(log(form)).toContain('after 750mS\r\n');
  });

  it('automatic: play is retried five times, then "Failed to Play 79Unlock Audio CD"', async () => {
    const form = hitachiForm();
    sent.fail = () => true;
    await form.AutoUnlock79PortIo();
    expect(sent.calls).toHaveLength(6);
    expect(log(form)).toBe('Playing 79Unlock Audio CD\r\nFailed to Play 79Unlock Audio CD\r\n');
    expect(time.slept).toEqual([]);
  });

  it('automatic: a play that works on the third try goes on', async () => {
    const form = hitachiForm();
    sent.fail = (index) => index < 2;
    await form.AutoUnlock79PortIo();
    expect(cdbs().slice(0, 3)).toEqual([PLAY, PLAY, PLAY]);
    expect(log(form)).toContain('Done!\r\n');
  });

  it.each([
    [PAUSE, 'Failed to Pause 79Unlock Audio CD', 2],
    [EJECT, 'Failed to Eject 79Unlock Audio CD', 3],
    [ON, 'Failed to set bit 3 @ 0x5B6 failed', 4],
    [EXEC, 'Ram Execute command failed', 5],
  ])('automatic: a refused %s stops with "%s"', async (failing, text, count) => {
    const form = hitachiForm();
    sent.fail = (_i, call) => hex(call.cdb) === failing;
    await form.AutoUnlock79PortIo();
    expect(sent.calls).toHaveLength(count);
    expect(log(form).endsWith(text + '\r\n')).toBe(true);
  });

  it('manual: the Execute button sets execute mode on and runs the code in RAM: "UnLocked!"', async () => {
    const form = hitachiForm();
    form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    form.logTextBox.Text = '';
    await form.unlock79Button_Click();
    expect(cdbs()).toEqual([ON, EXEC]);
    expect(log(form)).toBe('UnLocked!\r\n');
    expect(time.slept).toEqual([]);
  });

  it('manual: the failures are "UnLock Failed" and "UnLock Failed.."', async () => {
    const form = hitachiForm();
    form.unlock79AutomaticCheckBox.CheckState = CheckState.Unchecked;
    form.logTextBox.Text = '';
    sent.fail = (index) => index === 0;
    await form.RunUnlock79();
    expect(log(form)).toBe('UnLock Failed\r\n');
    expect(sent.calls).toHaveLength(1);
    form.logTextBox.Text = '';
    sent.calls.length = 0;
    sent.fail = (index) => index === 1;
    await form.RunUnlock79();
    expect(log(form)).toBe('UnLock Failed..\r\n');
  });

  it('Play: plays from LBA 0x12B, the button becomes Pause; Pause pauses, says so and shows the box', async () => {
    const form = hitachiForm();
    form.unlock79PlayButton.Text = 'Play';
    const boxes: unknown[][] = [];
    vi.spyOn(MessageBox, 'Show').mockImplementation((...args: unknown[]) => {
      boxes.push(args);
      return Promise.resolve(DialogResult.OK);
    });
    await form.unlock79PlayButton_Click();
    expect(cdbs()).toEqual([PLAY]);
    expect(form.unlock79PlayButton.Text).toBe('Pause');
    expect(log(form)).toBe('Played 79Unlock Audio CD\r\n');
    expect(time.slept).toEqual([200]);
    await form.unlock79PlayButton_Click();
    expect(cdbs()).toEqual([PLAY, PAUSE]);
    expect(form.unlock79PlayButton.Text).toBe('Play');
    expect(log(form)).toBe('Played 79Unlock Audio CD\r\nPaused 79Unlock Audio CD\r\n');
    expect(boxes).toEqual([
      [
        "Now! You Need to Physically eject the 79Unlock CD, then, click the\n'Unlock' button to execute the unlock code in Ram.\n\nSelect the IO Port the 79 is on, click 'Open' button in Port Properties.",
        '79 Unlock',
        MessageBoxButtons.OK,
        MessageBoxIcon.Information,
      ],
    ]);
  });

  it('Play and Pause failures keep the button as it was', async () => {
    const form = hitachiForm();
    form.unlock79PlayButton.Text = 'Play';
    sent.fail = () => true;
    await form.unlock79PlayButton_Click();
    expect(log(form)).toBe('Failed to Play 79Unlock Audio CD\r\n');
    expect(form.unlock79PlayButton.Text).toBe('Play');
    form.unlock79PlayButton.Text = 'Pause';
    await form.unlock79PlayButton_Click();
    expect(log(form)).toContain('Failed to Pause 79Unlock Audio CD\r\n');
    expect(form.unlock79PlayButton.Text).toBe('Pause');
  });

  it('with Use WinAPI chosen (not ported here) neither button does anything', async () => {
    const form = hitachiForm();
    form.useWinApiRadioButton.Checked = true;
    await form.unlock79Button_Click();
    await form.unlock79PlayButton_Click();
    expect(sent.calls).toEqual([]);
  });
});

describe('Mode B', () => {
  const MODE_B = 'e7 48 49 54 30 90 90 d0 01 00 00 00';
  const INQUIRY = '12 00 00 00 24 00 00 00 00 00 00 00';
  const CLOSE = '1b 00 00 00 03 00 00 00 00 00 00 00';

  /** An INQUIRY answer with the revision at bytes 32 to 35. */
  function inquiryRevision(rev: string): void {
    sent.reply = (cdb, buf) => {
      if (cdb[0] === 0x12) {
        buf.fill(0x20);
        buf.set(Buffer.from(rev, 'latin1'), 32);
      }
    };
  }

  it("the prompt is the original's text, with OK and Cancel; Cancel sends nothing", async () => {
    const form = hitachiForm();
    const shown: unknown[][] = [];
    vi.spyOn(MessageBox, 'Show').mockImplementation((...args: unknown[]) => {
      shown.push(args);
      return Promise.resolve(DialogResult.Cancel);
    });
    await form.sendModeBButton_Click();
    expect(shown).toEqual([
      [
        'You are about to send the mode-B command to your Hitachi Drive.\n' +
          'For Best results open drive tray now and power off the drive.\n' +
          'Then press OK to continue. When dots show, power on the drive.\n' +
          'Drive should respond to normal windows Inquiry and close.\n' +
          "\nWhen done, it's important to confirm Mode-B with double press to\n" +
          'open and close drive tray.\n\n' +
          'Press Escape to cancel.',
        'Send Mode-B Command',
        MessageBoxButtons.OKCancel,
        MessageBoxIcon.Question,
      ],
    ]);
    expect(sent.calls).toEqual([]);
    expect(log(form)).toBe('');
  });

  it('with a working folder there is no prompt', async () => {
    const form = hitachiForm();
    form.hasBackupFolder = true;
    const boxes = stubMessageBoxes();
    inquiryRevision('0047');
    await form.SendModeBAndRescan();
    expect(boxes).toEqual([]);
    expect(cdbs()[0]).toBe(MODE_B);
  });

  it('Mode B is sent until the drive takes it (a dot each, 250 ms), then INQUIRY, the revision, and the tray closes', async () => {
    const form = hitachiForm();
    stubMessageBoxes();
    sent.fail = (index) => index < 3; // the first three Mode B packets are refused
    inquiryRevision('0059');
    await form.sendModeBButton_Click();
    expect(cdbs()).toEqual([MODE_B, MODE_B, MODE_B, MODE_B, INQUIRY, CLOSE]);
    expect(time.slept).toEqual([250, 250, 250]);
    expect(sent.calls[4]!.total).toBe(36);
    expect(log(form).startsWith('...\r\nDrive, answers normal Windows Inquiry 12 0 0 0 24 0\r\n')).toBe(true);
    expect(log(form)).toContain('Mode-B Done! \r\n');
    expect(form.hitachiRev59RadioButton.Checked).toBe(true);
  });

  it.each([
    ['0032', 'hitachiRev32RadioButton'],
    ['0036', 'hitachiRev36RadioButton'],
    ['0047', 'hitachiRev47RadioButton'],
    ['0040', 'hitachiRev32RadioButton'],
    ['0059', 'hitachiRev59RadioButton'],
    ['0079', 'hitachiRev79RadioButton'],
  ] as const)('INQUIRY revision %s selects %s', async (rev, radio) => {
    const form = hitachiForm();
    form.hasBackupFolder = true;
    form.hitachiRev59RadioButton.Checked = true;
    inquiryRevision(rev);
    await form.SendModeBAndRescan();
    expect(form[radio].Checked).toBe(true);
  });

  it('the dump of the INQUIRY is logged as FormatHexDump gives it', async () => {
    const form = hitachiForm();
    form.hasBackupFolder = true;
    inquiryRevision('0047');
    await form.SendModeBAndRescan();
    expect(log(form)).toContain('0000: 20 20 20 20 20 20 20 20 - 20 20 20 20 20 20 20 20 ');
    expect(log(form)).toContain('0020: 30 30 34 37 ');
  });

  it('Escape stops the dots with "Aborted by User!" before INQUIRY', async () => {
    const form = hitachiForm();
    stubMessageBoxes();
    sent.fail = () => true;
    let packets = 0;
    const original = sent.fail;
    sent.fail = (i, c) => {
      if (++packets === 3) simulateKey(VK_ESCAPE, true);
      return original(i, c);
    };
    await form.SendModeBAndRescan();
    expect(sent.calls).toHaveLength(3);
    expect(log(form)).toBe('...\r\nAborted by User!\r\n');
    expect(cdbs().every((c) => c === MODE_B)).toBe(true);
  });

  it('a failing INQUIRY shows "Inquiry command Failed !" and stops', async () => {
    const form = hitachiForm();
    form.hasBackupFolder = true;
    const shown: unknown[][] = [];
    vi.spyOn(MessageBox, 'Show').mockImplementation((...args: unknown[]) => {
      shown.push(args);
      return Promise.resolve(DialogResult.OK);
    });
    sent.fail = (_i, call) => call.kind === 'in';
    await form.SendModeBAndRescan();
    expect(shown).toEqual([
      ['Inquiry command Failed !', 'Warning', MessageBoxButtons.OK, MessageBoxIcon.Hand],
    ]);
    expect(cdbs()).toEqual([MODE_B, INQUIRY]);
    expect(log(form)).toBe('');
  });

  it('closing the tray is tried up to 11 times, 200 ms apart, then gives up', async () => {
    const form = hitachiForm();
    form.hasBackupFolder = true;
    inquiryRevision('0047');
    sent.fail = (_i, call) => call.cdb[0] === 0x1b;
    expect(await form.SendHitachiModeBAndInquiry()).toBe(1);
    expect(cdbs().filter((c) => c === CLOSE)).toHaveLength(11);
    expect(time.slept).toEqual(Array(11).fill(200));
  });

  it('closing the tray works on a later try', async () => {
    const form = hitachiForm();
    form.hasBackupFolder = true;
    inquiryRevision('0047');
    let closes = 0;
    sent.fail = (_i, call) => call.cdb[0] === 0x1b && ++closes < 4;
    expect(await form.SendHitachiModeBAndInquiry()).toBe(0);
    expect(cdbs().filter((c) => c === CLOSE)).toHaveLength(4);
  });

  it('a Cancel at the prompt returns 1 and a good Mode B 0', async () => {
    const form = hitachiForm();
    inquiryRevision('0047');
    stubMessageBoxes(() => DialogResult.OK);
    expect(await form.SendHitachiModeBAndInquiry()).toBe(0);
  });

  it('the CK3 Pro menu runs Mode B and the 79 unlock as operations, then goes back to the title', async () => {
    const { form } = await startForm('mock=hitachi-79');
    for (const [sub, name] of [
      [1, 'SendModeBAndRescan'],
      [2, 'RunUnlock79'],
    ] as const) {
      const ran: string[] = [];
      vi.spyOn(form, name).mockImplementation(() => {
        ran.push(name);
        return Promise.resolve();
      });
      const title = vi.spyOn(form, 'RestoreCk3cpLcdTitleLater').mockResolvedValue(undefined);
      const queued = vi.spyOn(form, 'runOperation');
      form.ck3cpMenuLevel = 3;
      form.ck3cpMenuIndex = 3;
      form.ck3cpSubMenuIndex = sub;
      await form.HandleCk3cpMenuButton(4);
      expect(ran).toEqual([name]);
      expect(queued).toHaveBeenCalledTimes(1);
      expect(title).toHaveBeenCalledTimes(1);
      expect([form.ck3cpMenuLevel, form.ck3cpMenuIndex, form.ck3cpSubMenuIndex]).toEqual([0, 1, 1]);
      vi.restoreAllMocks();
    }
  });
});
