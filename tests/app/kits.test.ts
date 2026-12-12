// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Sleep: ClearComDeviceStatusLater's 1.5 s (and RestoreCk3cpLcdTitleLater's) are held until a test lets them
// go; every other wait takes a millisecond (so the CK3 Pro's two loops still give the page its turn) and is
// recorded.
const time = vi.hoisted(() => ({ held: [] as (() => void)[], slept: [] as number[] }));
vi.mock('../../src/time', () => ({
  sleep: (ms: number) => {
    time.slept.push(ms);
    return ms === 1500
      ? new Promise<void>((resolve) => time.held.push(resolve))
      : new Promise<void>((resolve) => setTimeout(resolve, 1));
  },
  timeGetTime: () => performance.now(),
}));

import { CheckState, DialogResult, EventArgs } from '../../src/forms/core';
import { Pl2303 } from '../../src/usb/pl2303';
import { CK3PRO_VERSION, SimCk3Pro, type SimCk3ProLcd, type SimPl2303 } from '../../src/usb/sim';
import { startForm, type Started } from './helpers';
import type { Form1 } from '../../src/app/index';
import { APP_VERSION } from '../../src/app/title';

const KIT_BOX = {
  text: "No CK3i or CK3 Pro that this page may use is connected.\r\n\r\nClick OK to choose yours in the browser's list of USB devices.",
  caption: 'JungleFlasherWeb',
};
const BROWSER_LIST = '(the browser list)';

const started: Started[] = [];

beforeEach(() => {
  time.held.length = 0;
  time.slept.length = 0;
});

afterEach(async () => {
  // A held wait would keep the button loop from ending.
  for (const release of time.held.splice(0)) release();
  // The CK3 Pro's two loops end with DisconnectCk3cp.
  for (const { form } of started.splice(0)) if (form.ck3cpPortHandle) await form.DisconnectCk3cp();
  for (const release of time.held.splice(0)) release();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The page at `?<query>` with the registry values set before Load runs. */
async function start(
  query: string,
  values: Record<string, string> = {},
  options: Parameters<typeof startForm>[2] = {},
): Promise<Started> {
  const s = await startForm(
    query,
    () => {
      if (Object.keys(values).length) localStorage.setItem('jf:HKCU\\JungleFlasher', JSON.stringify(values));
    },
    options,
  );
  started.push(s);
  // The page's startup is done when what it queued has run (the kit handlers queue their work).
  await s.form.runOperation(async () => {});
  return s;
}

/** Runs the operations queued so far. */
async function settle(form: Form1): Promise<void> {
  await form.runOperation(async () => {});
}

const hex = (n: number, width: number): string => n.toString(16).toUpperCase().padStart(width, '0');

/** A PL2303's control requests as "in 0081" and "out 0001/20" (value, then the index of a write). */
function requests(sim: SimPl2303): string[] {
  return sim.requestLog.map((e) =>
    e.direction === 'in' ? `in ${hex(e.value, 4)}` : `out ${hex(e.value, 4)}/${hex(e.index, 2)}`,
  );
}

/** Waits the code asked for: not the loops' 200 ms, nor ClearComDeviceStatusLater's 1.5 s. */
const waits = (): number[] => time.slept.filter((ms) => ms !== 200 && ms !== 1500);

/** The value a test knows is there. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}

const QUIT_OK = ' ^ Quit    OK >';

const ENABLE_FIRST = ['in 0081', 'out 0001/20', 'in 8D8D', 'out 000D/01', 'in 8D8D', 'out 000D/00'];
const ENABLE_AGAIN = ['in 0081', 'out 0001/20', 'in 8D8D', 'out 000D/00', 'in 8D8D', 'out 000D/00'];

/** Sets the check box and waits for the handler it starts. */
async function setKitFunctions(form: Form1, checked: boolean): Promise<void> {
  const handler = vi.spyOn(form, 'kitFunctionsCheckBox_CheckedChanged');
  form.kitFunctionsCheckBox.CheckState = checked ? CheckState.Checked : CheckState.Unchecked;
  expect(handler).toHaveBeenCalledTimes(1);
  await handler.mock.results[0]?.value;
  handler.mockRestore();
}

describe('the kit list', () => {
  it('lists the CK3i', async () => {
    const { form } = await start('mock=liteon-phat&kit=ck3i');
    expect(form.logTextBox.Text).toContain('Found 1 Com Ports.\r\n');
    expect(form.comPortComboBox.Items.Count).toBe(1);
    expect(form.comPortComboBox.SelectedIndex).toBe(0);
    expect(form.comPortComboBox.Text).toBe('CK3i');
    expect(form.comPortNameLabel.Text).toBe('CK3i');
    expect(form.comPortTypeLabel.Text).toBe('Xecuter CK3i');
    expect(form.comPortDeviceNameLabel.Text).toBe('XECUTER CK3i');
    expect(form.kitFunctionsCheckBox.Enabled).toBe(true);
    expect(form.usbDeviceList[0]?.type).toBe(9);
    expect(form.kitOpenTrayMenuItem.Visible).toBe(true);
    // The check box is off (Xswitch 0): nothing was sent to the kit.
    expect(form.kitFunctionsCheckBox.CheckState).toBe(CheckState.Unchecked);
    expect(form.ck3iGroupBox.element.hidden).toBe(true);
  });

  it('lists the CK3 Pro: its LCD is connected, its second PL2303 is the one that is used', async () => {
    const { form, mock } = await start('mock=liteon-phat&kit=ck3pro');
    expect(form.logTextBox.Text).toContain(
      'Found 2 Com Ports.\r\nCK3-CP Found on CK3 Pro LCD: Connecting...\r\n',
    );
    expect([...form.comPortComboBox.Items]).toEqual(['CK3 Pro LCD', 'CK3 Pro']);
    expect(form.usbDeviceList.slice(0, 2).map((p) => p.type)).toEqual([7, 6]);
    expect(form.ck3cpFound).toBe(1);
    expect(form.ck3cpPortName).toBe('CK3 Pro LCD');
    // The LCD (the first) is selected: it can't switch the drive.
    expect(form.comPortTypeLabel.Text).toBe('Xecuter CK3CP (LCD)');
    expect(form.kitFunctionsCheckBox.Enabled).toBe(false);
    expect(form.kitOpenTrayMenuItem.Visible).toBe(false);
    form.comPortComboBox.SelectedIndex = 1;
    await settle(form); // the handler's UpdateComDeviceInfo is queued
    expect(form.comPortNameLabel.Text).toBe('CK3 Pro');
    expect(form.comPortTypeLabel.Text).toBe('Xecuter CK3CP (CK3)');
    expect(form.comPortDeviceNameLabel.Text).toBe('XECUTER CK3 PRO');
    expect(form.kitFunctionsCheckBox.Enabled).toBe(true);
    expect(form.kitPowerCycleMenuItem.Visible).toBe(true);
    expect(mock.kits.ck3proLcd?.lineCoding).toEqual({ baud: 9600, stopBits: 0, parity: 0, dataBits: 8 });
  });

  it('lists both kits, and a second device of a name gets a number', async () => {
    const { form, mock } = await start('mock=liteon-phat&kit=both');
    expect([...form.comPortComboBox.Items]).toEqual(['CK3i', 'CK3 Pro LCD', 'CK3 Pro']);
    expect(form.usbDeviceList.slice(0, 3).map((p) => p.type)).toEqual([9, 7, 6]);
    mock.backend.attach(new SimCk3Pro());
    await settle(form);
    expect([...form.comPortComboBox.Items]).toEqual(['CK3i', 'CK3 Pro LCD', 'CK3 Pro', 'CK3 Pro 2']);
    expect(form.logTextBox.Text).toContain('Found 4 Com Ports.\r\n');
  });

  it('makes a kind-4 PL2303 a CK3 Pro when the LCD is there, else by its product string', async () => {
    const { form, mock } = await start('mock=liteon-phat&kit=ck3i');
    const hub = new SimCk3Pro();
    Object.defineProperty(hub, 'productId', { value: 0x832d });
    mock.backend.attach(hub);
    await settle(form);
    // No LCD: "XECUTER CK3 PRO" matches neither test.
    expect(form.usbDeviceList[1]?.type).toBe(0);
    expect(form.usbDeviceList[1]?.portName).toBe('CK3 Pro');
    form.comPortComboBox.SelectedIndex = 1;
    await settle(form);
    expect(form.comPortTypeLabel.Text).toBe('USB');
    expect(form.kitFunctionsCheckBox.Enabled).toBe(false);
    Object.defineProperty(hub, 'productName', { value: 'XECUTER CK3 PRO_USB' });
    await form.RescanComPortsSilently();
    expect(form.usbDeviceList[1]?.type).toBe(5);
    form.comPortComboBox.SelectedIndex = 1;
    await settle(form);
    expect(form.comPortTypeLabel.Text).toBe('Xecuter CK3 Pro (Rev D)');
    // With an LCD in the list it is the CK3 Pro's second port.
    const lcd = new SimCk3Pro();
    Object.defineProperty(lcd, 'productId', { value: 0x832e });
    mock.backend.attach(lcd);
    await settle(form);
    expect(form.usbDeviceList.slice(0, 3).map((p) => p.type)).toEqual([9, 6, 7]);
  });

  it('lists nothing when no kit is allowed', async () => {
    const { form, boxes } = await start('mock=liteon-phat&kit=ck3i&kitgranted=0');
    expect(form.logTextBox.Text).toContain('Found 0 Com Ports.\r\n');
    expect(form.comPortComboBox.Items.Count).toBe(0);
    // COMPort is -1 (none selected at the last close): no box.
    expect(boxes).toEqual([]);
  });
});

describe('the browser list for the kits', () => {
  it('asks at startup when a kit was selected at the last close and none is allowed', async () => {
    const { form, shown } = await start(
      'mock=liteon-phat&kit=ck3i&kitgranted=0',
      { COMPort: '0' },
      { pick: true },
    );
    expect(shown).toEqual([KIT_BOX.text, BROWSER_LIST]);
    expect(form.logTextBox.Text).toContain('Found 1 Com Ports.\r\n');
    expect(form.comPortComboBox.Text).toBe('CK3i');
  });

  it('shows the box with the original caption, and Cancel opens no list', async () => {
    const { form, boxes, shown } = await start(
      'mock=liteon-phat&kit=ck3i&kitgranted=0',
      { COMPort: '0' },
      { answer: () => DialogResult.Cancel },
    );
    expect(boxes).toEqual([KIT_BOX]);
    expect(shown).toEqual([KIT_BOX.text]);
    expect(form.logTextBox.Text).toContain('Found 0 Com Ports.\r\n');
  });

  it('asks nothing when a kit is already allowed, or none was selected', async () => {
    expect((await start('mock=liteon-phat&kit=ck3i', { COMPort: '0' })).shown).toEqual([]);
    expect((await start('mock=liteon-phat&kit=ck3i&kitgranted=0', { COMPort: '-1' })).shown).toEqual([]);
    // Nothing attached at all: the box still says so.
    expect((await start('mock=liteon-phat', { COMPort: '0' })).shown).toEqual([KIT_BOX.text, BROWSER_LIST]);
  });

  it('opens from a click on the empty combo box, then lists the kit that was picked', async () => {
    const { form, mock } = await start('mock=liteon-phat&kit=ck3i&kitgranted=0');
    const requested = vi
      .spyOn(mock.backend, 'requestDevice')
      .mockRejectedValue(new DOMException('No device selected.', 'NotFoundError'));
    form.comPortComboBox.Click.invoke(form.comPortComboBox, EventArgs.Empty);
    expect(requested).toHaveBeenCalledTimes(1);
    expect(requested.mock.calls[0]?.[0].filters).toHaveLength(5);
    await settle(form);
    expect(form.comPortComboBox.Items.Count).toBe(0);
    requested.mockRestore();
    form.comPortComboBox.Click.invoke(form.comPortComboBox, EventArgs.Empty);
    await vi.waitFor(() => expect(form.comPortComboBox.Items.Count).toBe(1));
    await settle(form);
    expect(form.logTextBox.Text.match(/Found 1 Com Ports/g)).toHaveLength(1);
    expect(form.comPortTypeLabel.Text).toBe('Xecuter CK3i');
    // With a kit listed a click opens nothing.
    const again = vi.spyOn(mock.backend, 'requestDevice');
    form.comPortComboBox.Click.invoke(form.comPortComboBox, EventArgs.Empty);
    await settle(form);
    expect(again).not.toHaveBeenCalled();
  });

  it('opens from the Refresh button while the list is empty, and says so when nothing is picked', async () => {
    const { form, mock, boxes } = await start('mock=liteon-phat&kit=ck3i&kitgranted=0');
    const requested = vi
      .spyOn(mock.backend, 'requestDevice')
      .mockRejectedValue(new DOMException('No device selected.', 'NotFoundError'));
    await form.refreshComPortsButton_Click();
    expect(requested).toHaveBeenCalledTimes(1);
    // The original's body: its box and the log line.
    expect(boxes).toEqual([
      { text: 'No comports were found during enumeration!', caption: 'JungleFlasherEx' },
    ]);
    expect(form.kitFunctionsCheckBox.Enabled).toBe(false);
    requested.mockRestore();
    await form.refreshComPortsButton_Click();
    await settle(form);
    expect(form.comPortComboBox.Items.Count).toBe(1);
    expect(boxes).toHaveLength(1);
    // With a kit listed, Refresh only lists again.
    const again = vi.spyOn(mock.backend, 'requestDevice');
    await form.refreshComPortsButton_Click();
    expect(again).not.toHaveBeenCalled();
    expect(form.logTextBox.Text.match(/Found 1 Com Ports/g)).toHaveLength(2);
  });

  it('rescans when a kit is attached or detached', async () => {
    const { form, mock } = await start('mock=liteon-phat&kit=ck3i');
    const ck3i = must(mock.kits.ck3i);
    mock.backend.detach(ck3i);
    await settle(form);
    expect(form.comPortComboBox.Items.Count).toBe(0);
    expect(form.kitFunctionsCheckBox.Enabled).toBe(false);
    expect(form.comPortNameLabel.Text).toBe('');
    expect(form.logTextBox.Text).toContain('Found 0 Com Ports.\r\n');
    mock.backend.attach(ck3i);
    await settle(form);
    expect(form.comPortComboBox.Items.Count).toBe(1);
    expect(form.comPortTypeLabel.Text).toBe('Xecuter CK3i');
    expect(form.kitFunctionsCheckBox.Enabled).toBe(true);
  });

  it('checks the selected kit on the DVD Key 32 tab and enables the CK3i there', async () => {
    const { form, mock } = await start('mock=liteon-phat&kit=ck3i', { Xswitch: '1' });
    const sim = mock.kits.ck3i as SimPl2303;
    sim.clearLog();
    form.mainTabControl.SelectedTab = form.DVDKey32;
    form.comPortComboBox.SelectedIndex = -1;
    form.comPortComboBox.SelectedIndex = 0;
    await settle(form); // the handler's UpdateComDeviceInfo is queued
    expect(form.comPortStatusLabel.Text).toBe('Ready');
    expect(form.kitStatusLabel.Text).toBe('CK3i: Enabled');
    expect(requests(sim)).toEqual([...ENABLE_AGAIN, ...ENABLE_AGAIN]);
    expect(form.usbDeviceList[0]?.available).toBe(1);
    expect(await form.IsComPortAvailable()).toBe(1);
  });
});

describe('the CK3i', () => {
  it('is enabled at startup with kit functions on, and sends the original requests in order', async () => {
    const { form, mock } = await start('mock=liteon-phat&kit=ck3i', { Xswitch: '1' });
    const sim = mock.kits.ck3i as SimPl2303;
    expect(form.ck3iGroupBox.element.hidden).toBe(false);
    expect(form.halfTrayDelayMenuItem.Text).toBe('250mS');
    // OpenCk3iPort sends nothing (CK3I_INIT_ON_OPEN is false); EnableCk3i: GP1's output enable, power on, GPIO 0.
    expect(requests(sim)).toEqual(ENABLE_FIRST);
    expect(sim.register(1)).toBe(0x20);
    expect(sim.opened).toBe(false);
    expect(mock.adapters[0]?.drive.powered).toBe(true);
  });

  it('is enabled and disabled by the check box', async () => {
    const { form, mock } = await start('mock=liteon-phat&kit=ck3i');
    const sim = mock.kits.ck3i as SimPl2303;
    const drive = mock.adapters[0]?.drive;
    await setKitFunctions(form, true);
    expect(form.kitStatusLabel.Text).toBe('CK3i: Enabled');
    expect(form.ck3iGroupBox.element.hidden).toBe(false);
    expect(form.kitPowerOnMenuItem.Enabled).toBe(true);
    // ShowTrayPowerControls enables, then the handler does.
    expect(requests(sim)).toEqual([...ENABLE_FIRST, ...ENABLE_AGAIN]);
    sim.clearLog();
    await setKitFunctions(form, false);
    expect(form.kitStatusLabel.Text).toBe('CK3i: Disabled');
    expect(form.ck3iGroupBox.element.hidden).toBe(true);
    expect(form.kitPowerOnMenuItem.Enabled).toBe(false);
    // DisableCk3i: GP1's output off, power off, GPIO 0 set.
    expect(requests(sim)).toEqual([
      'in 0081',
      'out 0001/00',
      'in 8D8D',
      'out 000D/02',
      'in 8D8D',
      'out 000D/03',
    ]);
    // 0x03 has the drive off, as measured on the real CK3i: disabling kit functions switches the drive off.
    expect(drive?.powered).toBe(false);
    // The status clears after 1.5 s if nothing else was said.
    for (const release of time.held.splice(0)) release();
    await vi.waitFor(() => expect(form.kitStatusLabel.Text).toBe(''));
  });

  it('enables the CK3i at startup when Kit Functions and the CK3i were saved, which switches the drive on', async () => {
    // Form1_Load sets the selection, then reads kitFunctionsCheckBox.Enabled for ShowTrayPowerControls: the
    // handler must set Enabled at once even though it queues the part that opens the kit.
    const { mock } = await start('mock=liteon-phat&kit=ck3i', { Xswitch: '1', COMPort: '0' });
    const sim = mock.kits.ck3i as SimPl2303;
    expect(sim.register(0x0d)).toBe(0x00);
    expect(sim.register(1) & 0x20).toBe(0x20);
    expect(mock.adapters[0]?.drive.powered).toBe(true);
  });

  describe('with kit functions on', () => {
    async function ready() {
      const s = await start('mock=liteon-phat&kit=ck3i', { Xswitch: '1' });
      const sim = s.mock.kits.ck3i as SimPl2303;
      sim.clearLog();
      time.slept.length = 0;
      return { ...s, sim, drive: must(s.mock.adapters[0]).drive };
    }

    it.each([
      ['Power Off', 'ck3iPowerOffButton', ['in 8D8D', 'out 000D/02'], false],
      ['Power On', 'ck3iPowerOnButton', ['in 8D8D', 'out 000D/00'], true],
    ] as const)('%s', async (_name, button, expected, powered) => {
      const { form, sim, drive } = await ready();
      if (powered) drive.setPowered(false);
      sim.clearLog();
      form[button].Click.invoke(form[button], EventArgs.Empty);
      await settle(form);
      expect(requests(sim)).toEqual(expected);
      expect(drive.powered).toBe(powered);
      expect(sim.opened).toBe(false);
    });

    it('Power Cycle waits 250 ms between off and on', async () => {
      const { form, sim, drive } = await ready();
      form.ck3iPowerCycleButton.Click.invoke(form.ck3iPowerCycleButton, EventArgs.Empty);
      await settle(form);
      expect(requests(sim)).toEqual(['in 8D8D', 'out 000D/02', 'in 8D8D', 'out 000D/00']);
      expect(time.slept).toEqual([250]);
      expect(drive.powered).toBe(true);
    });

    it('opens and closes the tray', async () => {
      const { form, sim, drive } = await ready();
      form.ck3iOpenTrayButton.Click.invoke(form.ck3iOpenTrayButton, EventArgs.Empty);
      await settle(form);
      expect(requests(sim)).toEqual(['in 0081', 'out 0001/A0']);
      expect(drive.trayOpen).toBe(true);
      sim.clearLog();
      form.ck3iCloseTrayButton.Click.invoke(form.ck3iCloseTrayButton, EventArgs.Empty);
      await settle(form);
      expect(requests(sim)).toEqual(['in 0081', 'out 0001/20']);
      expect(drive.trayOpen).toBe(false);
    });

    it('Half Tray opens, waits the delay, powers off, waits 250 ms and powers on', async () => {
      const { form, sim, drive } = await ready();
      form.ck3iHalfTrayButton.Click.invoke(form.ck3iHalfTrayButton, EventArgs.Empty);
      await settle(form);
      expect(requests(sim)).toEqual([
        'in 0081',
        'out 0001/A0',
        'in 8D8D',
        'out 000D/02',
        'in 8D8D',
        'out 000D/00',
      ]);
      expect(time.slept).toEqual([250, 250]);
      expect(drive.trayOpen).toBe(true);
      expect(drive.powered).toBe(true);
    });

    it('the delay menu changes the Half Tray delay by 50 ms and keeps it in HalfTrayDelay', async () => {
      const { form } = await ready();
      form.halfTrayDelayUpMenuItem.Click.invoke(form.halfTrayDelayUpMenuItem, EventArgs.Empty);
      expect(form.halfTrayDelayMenuItem.Text).toBe('300mS');
      expect(JSON.parse(localStorage.getItem('jf:HKCU\\JungleFlasher') ?? '{}')).toMatchObject({
        HalfTrayDelay: '300',
      });
      form.ck3iHalfTrayButton.Click.invoke(form.ck3iHalfTrayButton, EventArgs.Empty);
      await settle(form);
      expect(time.slept).toEqual([300, 250]);
      form.halfTrayDelayDownMenuItem.Click.invoke(form.halfTrayDelayDownMenuItem, EventArgs.Empty);
      form.halfTrayDelayDownMenuItem.Click.invoke(form.halfTrayDelayDownMenuItem, EventArgs.Empty);
      expect(form.halfTrayDelayMenuItem.Text).toBe('200mS');
    });

    it('the kit menu does the same as the buttons', async () => {
      const { form, sim, drive } = await ready();
      const click = async (item: Form1['kitOpenTrayMenuItem']) => {
        sim.clearLog();
        item.Click.invoke(item, EventArgs.Empty);
        await settle(form);
        return requests(sim);
      };
      expect(await click(form.kitOpenTrayMenuItem)).toEqual(['in 0081', 'out 0001/A0']);
      expect(drive.trayOpen).toBe(true);
      expect(await click(form.kitCloseTrayMenuItem)).toEqual(['in 0081', 'out 0001/20']);
      expect(drive.trayOpen).toBe(false);
      expect(await click(form.kitPowerOffMenuItem)).toEqual(['in 8D8D', 'out 000D/02']);
      expect(drive.powered).toBe(false);
      expect(await click(form.kitPowerOnMenuItem)).toEqual(['in 8D8D', 'out 000D/00']);
      expect(drive.powered).toBe(true);
      expect(await click(form.kitPowerCycleMenuItem)).toEqual([
        'in 8D8D',
        'out 000D/02',
        'in 8D8D',
        'out 000D/00',
      ]);
      expect(await click(form.kitHalfTrayMenuItem)).toHaveLength(6);
      expect(drive.trayOpen).toBe(true);
    });

    it('the delayed hooks wait before and between', async () => {
      const { form, sim, drive } = await ready();
      drive.setPowered(false);
      await form.DelayedPowerOnViaComDevice();
      expect(time.slept).toEqual([250]);
      expect(drive.powered).toBe(true);
      time.slept.length = 0;
      sim.clearLog();
      await form.DelayedPowerCycleViaComDevice();
      expect(time.slept).toEqual([250, 500]);
      expect(requests(sim)).toEqual(['in 8D8D', 'out 000D/02', 'in 8D8D', 'out 000D/00']);
      expect(drive.powered).toBe(true);
    });

    it('reports power control as enabled and the hooks return 1', async () => {
      const { form } = await ready();
      expect(form.IsComDevicePowerControlEnabled()).toBe(1);
      expect(await form.PowerOnViaComDevice()).toBe(1);
      expect(await form.PowerOffViaComDevice()).toBe(1);
      expect(await form.PowerCycleViaComDevice()).toBe(1);
      expect(await form.OpenTrayViaComDevice()).toBe(1);
      expect(await form.CloseTrayViaComDevice()).toBe(1);
      expect(await form.HalfTrayViaComDevice()).toBe(1);
    });

    it('disables the CK3i when the session is saved', async () => {
      const { form, sim } = await ready();
      await form.SaveSettingsAndSessionLog();
      expect(requests(sim)).toEqual([
        'in 0081',
        'out 0001/00',
        'in 8D8D',
        'out 000D/02',
        'in 8D8D',
        'out 000D/03',
      ]);
      expect(sim.register(1)).toBe(0x00);
      expect(JSON.parse(localStorage.getItem('jf:HKCU\\JungleFlasher') ?? '{}')).toMatchObject({
        COMPort: '0',
      });
    });
  });

  it('does nothing with kit functions off or no kit, and the hooks return 0', async () => {
    for (const query of ['mock=liteon-phat&kit=ck3i', 'mock=liteon-phat']) {
      const { form, mock } = await start(query);
      time.slept.length = 0;
      expect(form.IsComDevicePowerControlEnabled()).toBe(0);
      expect(await form.PowerOnViaComDevice()).toBe(0);
      expect(await form.PowerOffViaComDevice()).toBe(0);
      expect(await form.PowerCycleViaComDevice()).toBe(0);
      expect(await form.OpenTrayViaComDevice()).toBe(0);
      expect(await form.CloseTrayViaComDevice()).toBe(0);
      expect(await form.HalfTrayViaComDevice()).toBe(0);
      await form.DelayedPowerOnViaComDevice();
      await form.DelayedPowerCycleViaComDevice();
      expect(mock.kits.ck3i?.requestLog ?? []).toEqual([]);
      expect(time.slept).toEqual([]);
    }
  });

  it('says so when the CK3i cannot be opened', async () => {
    const { form } = await start('mock=liteon-phat&kit=ck3i', { Xswitch: '1' });
    vi.spyOn(Pl2303, 'open').mockResolvedValue(null);
    // The hooks go on as the original's do: they report 1 and log the failure.
    expect(await form.PowerOffViaComDevice()).toBe(1);
    expect(form.logTextBox.Text).toContain('Failed to open com port CK3i\r\n');
    expect(form.ck3iPortHandle).toBeNull();
  });
});

describe('the CK3 Pro', () => {
  const lcdOf = (s: Started): SimCk3ProLcd => s.mock.kits.ck3proLcd as SimCk3ProLcd;

  /** The CK3 Pro's CK3 port selected, kit functions on, as when the page was closed with it in use. */
  const ck3pro = async (values: Record<string, string> = {}): Promise<Started> => {
    const s = await start('mock=liteon-phat&kit=ck3pro', { COMPort: '1', Xswitch: '1', ...values });
    // The display loop has written the title.
    await vi.waitFor(() => expect(lcdOf(s).line1.trimEnd()).toBe('JungleFlasherWeb'));
    return s;
  };

  /** The text on the LCD line (without its padding). */
  const shown = (lcd: SimCk3ProLcd) => [lcd.line1.trimEnd(), lcd.line2.trimEnd()];

  it('connects: line coding, backlight and contrast from the settings, and the title on the LCD', async () => {
    const s = await ck3pro({ CK3CP_Back: '50', CK3CP_Cont: '20' });
    const lcd = lcdOf(s);
    expect(lcd.lineCoding).toEqual({ baud: 9600, stopBits: 0, parity: 0, dataBits: 8 });
    expect(lcd.commands.slice(0, 2).map((c) => [...c])).toEqual([
      [0xfe, 2, 50],
      [0xfe, 1, 20],
    ]);
    expect(s.form.ck3cpBacklight).toBe('50');
    expect(s.form.ck3cpContrast).toBe('20');
    await vi.waitFor(() => expect(shown(lcd)).toEqual(['JungleFlasherWeb', `Ver ${APP_VERSION}`]));
    expect(lcd.line1).toHaveLength(16);
    // The status and mode after the selection (SetCk3cpMode(0x11)) and ShowTrayPowerControls.
    expect(s.form.kitStatusLabel.Text).toBe('CK3-CP: Software Mode');
    expect(lcd.mode).toBe('software');
    expect(s.form.ck3iGroupBox.element.hidden).toBe(false);
    expect(s.form.ck3cpDisplayThreadRunning).toBe(1);
  });

  it('stores the default backlight and contrast when there are none', async () => {
    const s = await ck3pro();
    expect(lcdOf(s).backlight).toBe(75);
    expect(lcdOf(s).contrast).toBe(0);
    expect(JSON.parse(localStorage.getItem('jf:HKCU\\JungleFlasher') ?? '{}')).toMatchObject({
      CK3CP_Back: '75',
      CK3CP_Cont: '0',
    });
  });

  it('SetCk3cpMode: texts and bytes', async () => {
    const s = await ck3pro();
    const lcd = lcdOf(s);
    lcd.commands.length = 0;
    await s.form.SetCk3cpMode(0x12);
    expect(s.form.kitStatusLabel.Text).toBe('CK3-CP: Manual mode');
    expect(lcd.mode).toBe('manual');
    await s.form.SetCk3cpMode(0x11);
    expect(s.form.kitStatusLabel.Text).toBe('CK3-CP: Software Mode');
    expect(lcd.mode).toBe('software');
    await s.form.SetCk3cpMode(0x13);
    expect(lcd.commands.map((c) => [...c])).toEqual([
      [0xfe, 0x0c],
      [0xfe, 0x0b],
    ]);
  });

  it.each([
    [1, 'CK3-CP: Opening', [0xfe, 7, 4]],
    [2, 'CK3-CP: Closing', [0xfe, 6, 4]],
    [0x0a, 'CK3-CP: Power Off', [0xfe, 6, 3]],
    [0x0b, 'CK3-CP: Power On', [0xfe, 7, 3]],
  ])(
    'SendCk3cpDriveCommand(%i): the status text and the bytes after an acknowledge',
    async (cmd, text, bytes) => {
      const s = await ck3pro();
      const lcd = lcdOf(s);
      lcd.commands.length = 0;
      await s.form.SendCk3cpDriveCommand(cmd);
      expect(s.form.kitStatusLabel.Text).toBe(text);
      expect(lcd.commands.map((c) => [...c])).toEqual([[0xfe, 0x0a], bytes]);
      // Another command leaves it alone.
      await s.form.SendCk3cpDriveCommand(99);
      expect(lcd.commands).toHaveLength(3);
    },
  );

  it('the hooks act on the drive through the LCD', async () => {
    const s = await ck3pro();
    const { form } = s;
    const drive = must(s.mock.adapters[0]).drive;
    const lcd = lcdOf(s);
    expect(form.IsComDevicePowerControlEnabled()).toBe(1);
    expect(await form.PowerOffViaComDevice()).toBe(1);
    expect(drive.powered).toBe(false);
    expect(await form.PowerOnViaComDevice()).toBe(1);
    expect(drive.powered).toBe(true);
    expect(await form.OpenTrayViaComDevice()).toBe(1);
    expect(drive.trayOpen).toBe(true);
    expect(await form.CloseTrayViaComDevice()).toBe(1);
    expect(drive.trayOpen).toBe(false);
    lcd.commands.length = 0;
    time.slept.length = 0;
    expect(await form.PowerCycleViaComDevice()).toBe(1);
    expect(waits()).toEqual([250]);
    expect(lcd.commands.filter((c) => c[1] !== 0 && c[1] !== 0x0a).map((c) => [...c])).toEqual([
      [0xfe, 6, 3],
      [0xfe, 7, 3],
    ]);
    time.slept.length = 0;
    expect(await form.HalfTrayViaComDevice()).toBe(1);
    expect(waits()).toEqual([250, 250]);
    expect(drive.trayOpen).toBe(true);
    expect(drive.powered).toBe(true);
    time.slept.length = 0;
    await form.DelayedPowerCycleViaComDevice();
    expect(waits()).toEqual([500]);
    time.slept.length = 0;
    await form.DelayedPowerOnViaComDevice();
    expect(waits()).toEqual([250]);
  });

  it('the kit menu items use the LCD', async () => {
    const s = await ck3pro();
    const drive = must(s.mock.adapters[0]).drive;
    s.form.kitPowerOffMenuItem.Click.invoke(s.form.kitPowerOffMenuItem, EventArgs.Empty);
    await settle(s.form);
    expect(drive.powered).toBe(false);
    s.form.ck3iPowerOnButton.Click.invoke(s.form.ck3iPowerOnButton, EventArgs.Empty);
    await settle(s.form);
    expect(drive.powered).toBe(true);
  });

  describe('the buttons and the menu', () => {
    // The four buttons as the LCD reports them (bits 1, 2, 4, 8) and as JungleFlasher names them.
    const BUTTON = { up: 1, down: 2, quit: 4, ok: 8 } as const;

    /** Presses a button, waits until it is acknowledged, and until the LCD shows what the form says. */
    async function press(s: Started, name: keyof typeof BUTTON): Promise<string[]> {
      const lcd = lcdOf(s);
      lcd.pressButton(BUTTON[name]);
      await vi.waitFor(() => expect(lcd.buttons).toBe(0));
      await vi.waitFor(() =>
        expect(shown(lcd)).toEqual([s.form.ck3cpLine1.trimEnd(), s.form.ck3cpLine2.trimEnd()]),
      );
      return shown(lcd);
    }

    /** Presses `names` in turn. */
    async function walk(s: Started, ...names: (keyof typeof BUTTON)[]): Promise<string[]> {
      let last: string[] = [];
      for (const name of names) last = await press(s, name);
      return last;
    }

    it('walks the first level, wrapping around', async () => {
      const s = await ck3pro();
      expect(await press(s, 'ok')).toEqual(['1.MTK-Flash', '']);
      expect(await press(s, 'down')).toEqual(['2.DVD-Key32', '']);
      expect(await press(s, 'down')).toEqual(['3.Hitachi', '']);
      expect(await press(s, 'down')).toEqual(['4.CK3-CP', '']);
      expect(await press(s, 'down')).toEqual(['1.MTK-Flash', '']);
      expect(await press(s, 'up')).toEqual(['4.CK3-CP', '']);
      expect(await press(s, 'quit')).toEqual(['JungleFlasherWeb', `Ver ${APP_VERSION}`]);
      expect([s.form.ck3cpMenuLevel, s.form.ck3cpMenuIndex, s.form.ck3cpSubMenuIndex]).toEqual([0, 1, 1]);
    });

    it('walks the second level of each entry, selecting its tab', async () => {
      const s = await ck3pro();
      expect(await walk(s, 'ok', 'ok')).toEqual(['1.MTK-Flash', ' 1.Benq-UnLock']);
      expect(s.form.mainTabControl.SelectedTab).toBe(s.form.Benq);
      expect(await press(s, 'up')).toEqual(['1.MTK-Flash', ' 6.Outro']);
      expect(await press(s, 'down')).toEqual(['1.MTK-Flash', ' 1.Benq-UnLock']);
      expect(await walk(s, 'down', 'down')).toEqual(['1.MTK-Flash', ' 3.LiteOn-Erase']);
      expect(await walk(s, 'quit', 'down', 'ok')).toEqual(['2.DVD-Key32', ' 1.DVD-Key']);
      expect(s.form.mainTabControl.SelectedTab).toBe(s.form.DVDKey32);
      expect(await walk(s, 'down', 'down', 'down')).toEqual(['2.DVD-Key32', ' 4.dummy <- DB']);
      expect(await press(s, 'down')).toEqual(['2.DVD-Key32', ' 1.DVD-Key']);
      expect(await walk(s, 'quit', 'down', 'ok')).toEqual(['3.Hitachi', ' 1.Mode-B']);
      expect(s.form.mainTabControl.SelectedTab).toBe(s.form.Hitachi);
      expect(await press(s, 'up')).toEqual(['3.Hitachi', ' 4.Flash-IX']);
      expect(await walk(s, 'quit', 'down', 'ok')).toEqual(['4.CK3-CP', ' 1.Backlight']);
      expect(s.form.mainTabControl.SelectedTab).toBe(s.form.Firmtools);
      expect(await press(s, 'up')).toEqual(['4.CK3-CP', ' 9.Power Cycle']);
      expect(await press(s, 'down')).toEqual(['4.CK3-CP', ' 1.Backlight']);
    });

    it('shows the third level, and a drive entry returns to the title after 1.5 s', async () => {
      const s = await ck3pro();
      expect(await walk(s, 'ok', 'ok', 'ok')).toEqual([' 1.Benq-UnLock', QUIT_OK]);
      expect(await press(s, 'quit')).toEqual(['1.MTK-Flash', ' 1.Benq-UnLock']);
      await walk(s, 'down', 'down', 'down', 'down', 'down', 'ok');
      expect(shown(lcdOf(s))).toEqual([' 6.Outro', QUIT_OK]);
      // OK on the entry: its operation, SendVendorOutro, whose own 1.5 s wait is let go here; then the title
      // waits 1.5 s and comes back.
      const before = time.held.length;
      lcdOf(s).pressButton(BUTTON.down);
      await vi.waitFor(() => expect(time.held.length).toBeGreaterThan(before));
      time.held.splice(before, 1)[0]?.();
      await vi.waitFor(() => expect(s.form.ck3cpMenuLevel).toBe(0));
      await vi.waitFor(() => expect(time.held.length).toBeGreaterThan(before));
      expect(s.form.logTextBox.Text).toContain('Sending Vendor Outro to port ');
      expect([s.form.ck3cpMenuLevel, s.form.ck3cpMenuIndex, s.form.ck3cpSubMenuIndex]).toEqual([0, 1, 1]);
      // The Outro entry shows the drive while it waits.
      expect(s.form.ck3cpLine1).toBe('PLDS     7485');
      expect(s.form.ck3cpLine2).toBe('DG-16D2S        ');
      for (const release of time.held.splice(0)) release();
      await vi.waitFor(() => expect(shown(lcdOf(s))).toEqual(['JungleFlasherWeb', `Ver ${APP_VERSION}`]));
    });

    it('sets the backlight and contrast, 0 to 100', async () => {
      const s = await ck3pro({ CK3CP_Back: '1', CK3CP_Cont: '99' });
      const lcd = lcdOf(s);
      expect(await walk(s, 'ok', 'up', 'ok', 'ok')).toEqual([' 1.Backlight', '<<<     1    >>>']);
      expect(await press(s, 'up')).toEqual([' 1.Backlight', '<<<     0    >>>']);
      expect(await press(s, 'up')).toEqual([' 1.Backlight', '<<<     0    >>>']);
      expect(lcd.backlight).toBe(0);
      expect(await press(s, 'down')).toEqual([' 1.Backlight', '<<<     1    >>>']);
      for (let i = 0; i < 9; i++) await press(s, 'down');
      expect(await press(s, 'down')).toEqual([' 1.Backlight', '<<<    11    >>>']);
      expect(lcd.backlight).toBe(11);
      expect(s.form.ck3cpBacklight).toBe('11');
      // Contrast: 99, then 100 (clamped).
      expect(await walk(s, 'quit', 'down', 'ok')).toEqual([' 2.Contrast', '<<<    99    >>>']);
      expect(await press(s, 'down')).toEqual([' 2.Contrast', '<<<   100    >>>']);
      expect(await press(s, 'down')).toEqual([' 2.Contrast', '<<<   100    >>>']);
      expect(lcd.contrast).toBe(100);
      expect(await press(s, 'up')).toEqual([' 2.Contrast', '<<<    99    >>>']);
      // The values are saved when the kit is disconnected.
      await s.form.DisconnectCk3cp();
      expect(JSON.parse(localStorage.getItem('jf:HKCU\\JungleFlasher') ?? '{}')).toMatchObject({
        CK3CP_Back: '11',
        CK3CP_Cont: '99',
      });
    });

    it('shows the firmware version the LCD reports', async () => {
      const s = await ck3pro();
      expect(await walk(s, 'ok', 'up', 'ok', 'down', 'down', 'ok')).toEqual([CK3PRO_VERSION, '']);
      expect(s.form.ck3cpLine1).toBe(CK3PRO_VERSION);
    });

    it('its Power and Tray entries act on the drive', async () => {
      const s = await ck3pro();
      const drive = must(s.mock.adapters[0]).drive;
      await walk(s, 'ok', 'up', 'ok');
      // Sub 4: Open Tray.
      await walk(s, 'down', 'down', 'down', 'down');
      expect(shown(lcdOf(s))).toEqual(['4.CK3-CP', ' 5.Close Tray']);
      await press(s, 'up');
      expect(await press(s, 'ok')).toEqual([' 4.Open Tray', '  Opening']);
      expect(drive.trayOpen).toBe(true);
      expect(s.form.kitStatusLabel.Text).toBe('CK3-CP: Opening');
      await press(s, 'quit');
      expect(await walk(s, 'down', 'ok')).toEqual([' 5.Close Tray', '  Closing']);
      expect(drive.trayOpen).toBe(false);
      // Sub 8: Power Off, then sub 7: Power On.
      await press(s, 'quit');
      await walk(s, 'down', 'down', 'down');
      expect(await press(s, 'ok')).toEqual([' 5.Power Off', '  Power Off']);
      expect(drive.powered).toBe(false);
      await press(s, 'quit');
      await press(s, 'up');
      expect(await press(s, 'ok')).toEqual([' 5.Power On', '  Power On']);
      expect(drive.powered).toBe(true);
      // Sub 9: Power Cycle.
      await press(s, 'quit');
      await walk(s, 'down', 'down');
      time.slept.length = 0;
      expect(await press(s, 'ok')).toEqual([' 5.Power Cycle', '  Power On']);
      expect(drive.powered).toBe(true);
      expect(time.slept.filter((ms) => ms === 250)).toHaveLength(1);
      // Sub 6: Half Tray.
      await press(s, 'quit');
      await walk(s, 'up', 'up', 'up');
      time.slept.length = 0;
      expect(await press(s, 'ok')).toEqual([' 5.Half Tray', '  Power On']);
      expect(drive.trayOpen).toBe(true);
      expect(drive.powered).toBe(true);
      expect(waits()).toEqual([250, 250]);
    });

    it('acknowledges a button before the next, and ignores a quit at the top', async () => {
      const s = await ck3pro();
      const lcd = lcdOf(s);
      lcd.commands.length = 0;
      expect(await press(s, 'quit')).toEqual(['JungleFlasherWeb', `Ver ${APP_VERSION}`]);
      expect(lcd.commands.some((c) => c[1] === 0x0a)).toBe(true);
    });
  });

  it('DisconnectCk3cp: manual mode, the settings saved, " XECUTER CK3-CP " on the LCD last, the port closed', async () => {
    const s = await ck3pro({ CK3CP_Back: '40', CK3CP_Cont: '30' });
    const lcd = lcdOf(s);
    await s.form.DisconnectCk3cp();
    expect(lcd.mode).toBe('manual');
    expect(lcd.line1).toBe(' XECUTER CK3-CP ');
    expect(lcd.line2).toBe(' '.repeat(16));
    const lastLcdText = [...lcd.commands].reverse().find((c) => c[1] === 0);
    expect(lastLcdText).toBeDefined();
    expect(lcd.commands.at(-1)).toBe(lastLcdText);
    expect(JSON.parse(localStorage.getItem('jf:HKCU\\JungleFlasher') ?? '{}')).toMatchObject({
      CK3CP_Back: '40',
      CK3CP_Cont: '30',
    });
    expect(s.form.ck3cpPortHandle).toBeNull();
    expect(lcd.opened).toBe(false);
    expect(s.form.ck3cpDisplayThreadRunning).toBe(0);
  });

  it('saving the session disconnects it', async () => {
    const s = await ck3pro();
    await s.form.SaveSettingsAndSessionLog();
    expect(lcdOf(s).line1).toBe(' XECUTER CK3-CP ');
    expect(lcdOf(s).mode).toBe('manual');
    expect(JSON.parse(localStorage.getItem('jf:HKCU\\JungleFlasher') ?? '{}')).toMatchObject({
      COMPort: '1',
    });
  });

  it('says so when the LCD cannot be opened', async () => {
    const s = await ck3pro();
    await s.form.DisconnectCk3cp();
    s.mock.backend.detach(must(s.mock.kits.ck3proLcd));
    await settle(s.form);
    s.form.ck3cpPortName = 'CK3 Pro LCD';
    await s.form.ConnectCk3cp();
    expect(s.form.logTextBox.Text).toContain('CK3 Pro LCD: Not Available\r\n');
    expect(s.form.ck3cpPortHandle).toBeNull();
  });
});
