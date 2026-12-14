// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// An instant Sleep, and a real clock: the ATA layer's timeouts still run out in real time.
const time = vi.hoisted(() => ({ held: [] as (() => void)[] }));
vi.mock('../../src/time', () => ({
  // ClearComDeviceStatusLater's 1.5 s wait is held until a test lets it go; every other sleep is instant.
  sleep: (ms: number) =>
    ms === 1500 ? new Promise<void>((resolve) => time.held.push(resolve)) : Promise.resolve(),
  timeGetTime: () => performance.now(),
}));

import { usbState } from '../../src/ata/ata';
import { Cursors, DialogResult, EventArgs, setErrorReporter } from '../../src/forms/core';
import { X360USB_BAD_ASS_PRODUCT_ID } from '../../src/usb/device';
import { getProfile, SimDrive, SimX360Device } from '../../src/usb/sim';
import { ASK_FOR_ADAPTER, BROWSER_LIST, startForm } from './helpers';

afterEach(() => {
  time.held.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Runs the operations queued so far (the ones a connect event or a selection queued). */
async function settle(form: { runOperation(fn: () => Promise<unknown>): Promise<void> }): Promise<void> {
  await form.runOperation(async () => {});
}

describe('startup with a simulated Lite-On', () => {
  it('detects the adapter, lists its port and shows the drive', async () => {
    const { form, boxes } = await startForm('mock=liteon-phat');
    const log = form.logTextBox.Text;
    expect(log).toContain('X360USB PRO detected, Version 1.0\r\n\r\n');
    expect(log).toContain('Found 1 I/O Ports.\r\n');
    expect(boxes).toEqual([]);
    // The order of the original: the adapter, then the I/O ports, then the COM ports.
    expect(log.indexOf('detected')).toBeLessThan(log.indexOf('Found 1 I/O Ports.'));
    expect(log.indexOf('Found 1 I/O Ports.')).toBeLessThan(log.indexOf('Found 0 Com Ports.'));
    // isFormReady is false during Load: DetectDriveMake's line is not logged.
    expect(log).not.toContain('Drive is');

    expect(form.ioPortComboBox.Items.Count).toBe(1);
    expect(form.ioPortComboBox.SelectedIndex).toBe(0);
    expect(form.mtkIoPortComboBox.Text).toBe('0x0000');
    expect(form.hitachiIoPortComboBox.Text).toBe('0x0000');
    for (const prefix of ['key', 'mtk'] as const) {
      expect(form[`${prefix}PortTypeLabel`].Text).toBe('USB ');
      expect(form[`${prefix}PortChannelLabel`].Text).toBe('Primary  ');
      expect(form[`${prefix}PortPositionLabel`].Text).toBe('Master');
      expect(form[`${prefix}PortDeviceLabel`].Text).toBe('XECUTER X360USB PRO\r\n( Ver 1.0 )');
      expect(form[`${prefix}PortAddressLabel`].Text).toBe('0x0000');
    }
    for (const prefix of ['key', 'mtk', 'hitachi'] as const) {
      expect(form[`${prefix}DriveVendorLabel`].Text).toBe('PLDS    ');
      expect(form[`${prefix}DriveModelLabel`].Text).toBe('DG-16D2S        ');
      expect(form[`${prefix}DriveRevLabel`].Text).toBe('7485');
    }
    expect(form.keyX360UsbFoundPictureBox.element.hidden).toBe(false);
    expect(form.mtkX360UsbFoundPictureBox.element.hidden).toBe(false);
    expect(form.keyX360UsbMissingPictureBox.element.hidden).toBe(true);
    expect(form.mtkX360UsbMissingPictureBox.element.hidden).toBe(true);
    expect(form.keyDvdKeyStatusLabel.Text).toBe('Not Found');
    expect(form.Cursor).toBe(Cursors.Arrow);
    expect(form.kitStatusLabel.Text).toBe('X360USB PRO: Opened');
    expect(usbState.proHandle).not.toBeNull();
  });

  it('lists both adapters when both are attached', async () => {
    const { form } = await startForm('mock=liteon-phat&adapter=both');
    const log = form.logTextBox.Text;
    expect(log).toContain('X360USB PRO detected, Version 1.0\r\n\r\n');
    expect(log).toContain('X360USB BAD ASS detected, Version 1.0\r\n\r\n');
    expect(log).toContain('Found 2 I/O Ports.\r\n');
    expect(form.channelList[0]?.description).toBe('TX-360USB-Pro');
    expect(form.channelList[1]?.description).toBe('TX-360USB-Bad-Ass');
    expect(form.channelList[1]?.secondary).toBe(1);
    expect(form.channelList[2]?.description).toBe('');
    expect(form.ioPortComboBox.SelectedIndex).toBe(0);
  });
});

describe('the saved I/O port', () => {
  const saved = (ioPort: string) => () =>
    localStorage.setItem('jf:HKCU\\JungleFlasher', JSON.stringify({ IOPort: ioPort }));

  it.each([
    ['1', 1],
    ['7', 1],
    ['-1', 0],
    ['0', 0],
  ])('IOPort %s selects port %i of two', async (ioPort, selected) => {
    const { form } = await startForm('mock=liteon-phat&adapter=both', saved(ioPort));
    expect(form.ioPortComboBox.SelectedIndex).toBe(selected);
    expect(form.mtkIoPortComboBox.SelectedIndex).toBe(selected);
    expect(form.hitachiIoPortComboBox.SelectedIndex).toBe(selected);
    expect(form.keyPortChannelLabel.Text).toBe(selected ? 'Secondary' : 'Primary  ');
    // The selection was made while Load ran: nothing was queued for it.
    await settle(form);
    expect(form.logTextBox.Text.match(/Found 2 I\/O Ports/g)).toHaveLength(1);
  });

  it('saves the selection for the next time', async () => {
    const { form } = await startForm('mock=liteon-phat&adapter=both', saved('1'));
    await form.SaveSettingsAndSessionLog();
    expect(JSON.parse(localStorage.getItem('jf:HKCU\\JungleFlasher') ?? '{}')).toMatchObject({ IOPort: '1' });
  });
});

describe('the kit status label', () => {
  it('shows that the adapter was opened, then clears it if nothing else was said', async () => {
    const { form } = await startForm('mock=liteon-phat');
    expect(form.kitStatusLabel.Text).toBe('X360USB PRO: Opened');
    for (const release of time.held.splice(0)) release();
    await Promise.resolve();
    expect(form.kitStatusLabel.Text).toBe('');
  });

  it('keeps a status that changed meanwhile', async () => {
    const { form } = await startForm('mock=liteon-phat');
    form.kitStatusLabel.Text = 'CK3-CP: Software Mode';
    for (const release of time.held.splice(0)) release();
    await Promise.resolve();
    expect(form.kitStatusLabel.Text).toBe('CK3-CP: Software Mode');
  });
});

describe('without an adapter', () => {
  it('asks for one and opens the browser list; with none chosen, says no I/O ports were found', async () => {
    const { form, boxes, shown } = await startForm('mock=liteon-phat&granted=0');
    expect(shown).toEqual([
      ASK_FOR_ADAPTER.text,
      BROWSER_LIST,
      'No I/O ports were found during Enumeration!',
    ]);
    expect(boxes).toEqual([
      ASK_FOR_ADAPTER,
      { text: 'No I/O ports were found during Enumeration!', caption: 'JungleFlasherEx' },
    ]);
    await settle(form);
    expect(form.logTextBox.Text).toContain('Found 0 I/O Ports.\r\n');
    expect(form.logTextBox.Text).not.toContain('detected');
    expect(form.logTextBox.Text).not.toContain('attached');
    expect(form.keyX360UsbMissingPictureBox.element.hidden).toBe(false);
    expect(form.keyX360UsbFoundPictureBox.element.hidden).toBe(true);
    expect(form.ioPortComboBox.Items.Count).toBe(0);
  });

  it('detects the adapter the user picks there as one found at startup, with no I/O port box', async () => {
    const { form, shown } = await startForm('mock=liteon-phat&granted=0', undefined, { pick: true });
    expect(shown).toEqual([ASK_FOR_ADAPTER.text, BROWSER_LIST]);
    const log = form.logTextBox.Text;
    expect(log).toContain('X360USB PRO detected, Version 1.0\r\n\r\n');
    expect(log).toContain('Found 1 I/O Ports.\r\n');
    expect(log).not.toContain('attached');
    expect(form.ioPortComboBox.Items.Count).toBe(1);
    expect(form.keyDriveModelLabel.Text).toBe('DG-16D2S        ');
    await settle(form);
    expect(form.logTextBox.Text.match(/Found 1 I\/O Ports/g)).toHaveLength(1);
  });

  it('opens no list when the user answers Cancel', async () => {
    const { shown } = await startForm('mock=liteon-phat&granted=0', undefined, {
      answer: (text) => (text === ASK_FOR_ADAPTER.text ? DialogResult.Cancel : DialogResult.OK),
    });
    expect(shown).toEqual([ASK_FOR_ADAPTER.text, 'No I/O ports were found during Enumeration!']);
  });

  it.each(['mock=liteon-phat', 'mock=liteon-phat&adapter=badass'])(
    'asks for nothing when an allowed adapter is attached (%s)',
    async (query) => {
      const { shown } = await startForm(query);
      expect(shown).toEqual([]);
    },
  );

  it('opens the list from a Refresh button while no port is listed', async () => {
    const { form, mock } = await startForm('mock=liteon-phat&granted=0');
    for (const button of [
      form.keyRefreshDriveButton,
      form.mtkRefreshDriveButton,
      form.hitachiRefreshDriveButton,
    ]) {
      const requested = vi
        .spyOn(mock.backend, 'requestDevice')
        .mockRejectedValue(new DOMException('No device selected.', 'NotFoundError'));
      button.Click.invoke(button, EventArgs.Empty);
      expect(requested).toHaveBeenCalledTimes(1);
      requested.mockRestore();
    }
    form.keyRefreshDriveButton.Click.invoke(form.keyRefreshDriveButton, EventArgs.Empty);
    await vi.waitFor(() => expect(form.logTextBox.Text).toContain('XECUTER X360USB PRO attached.\r\n\r\n'));
    await settle(form);
    expect(form.keyDriveModelLabel.Text).toBe('DG-16D2S        ');
  });

  it('does not open the list from a Refresh button with an adapter listed', async () => {
    const { form, mock } = await startForm('mock=liteon-phat');
    const requested = vi.spyOn(mock.backend, 'requestDevice');
    form.keyRefreshDriveButton.Click.invoke(form.keyRefreshDriveButton, EventArgs.Empty);
    await settle(form);
    expect(requested).not.toHaveBeenCalled();
  });

  it('finds the adapter once the user has chosen it in the browser list', async () => {
    const { form, mock } = await startForm('mock=liteon-phat&granted=0');
    const requested = vi.spyOn(mock.backend, 'requestDevice');
    // The click on the picture asks the browser for the device at once, inside the click.
    const picture = form.keyX360UsbMissingPictureBox;
    picture.Click.invoke(picture, EventArgs.Empty);
    expect(requested).toHaveBeenCalledTimes(1);
    expect(requested.mock.calls[0]?.[0].filters).toHaveLength(2);
    await vi.waitFor(() => expect(form.logTextBox.Text).toContain('XECUTER X360USB PRO attached.\r\n\r\n'));
    await settle(form);
    expect(form.ioPortComboBox.Items.Count).toBe(1);
    expect(form.keyX360UsbFoundPictureBox.element.hidden).toBe(false);
    expect(form.keyDriveModelLabel.Text).toBe('DG-16D2S        ');
  });

  it('ignores the user closing the list without choosing', async () => {
    const { form, mock } = await startForm('mock=liteon-phat&granted=0');
    const errors: unknown[] = [];
    setErrorReporter((e) => errors.push(e));
    vi.spyOn(mock.backend, 'requestDevice').mockRejectedValue(
      new DOMException('No device selected.', 'NotFoundError'),
    );
    await form.chooseX360UsbDevice();
    expect(errors).toEqual([]);
    expect(form.logTextBox.Text).not.toContain('attached');
  });

  it('has hand cursors and a tool tip on the four pictures', async () => {
    const { form } = await startForm('mock=liteon-phat');
    for (const picture of [
      form.keyX360UsbMissingPictureBox,
      form.keyX360UsbFoundPictureBox,
      form.mtkX360UsbMissingPictureBox,
      form.mtkX360UsbFoundPictureBox,
    ]) {
      expect(picture.Cursor).toBe(Cursors.Hand);
      expect(form.mainToolTip.GetToolTip(picture)).toMatch(/^Click to choose the X360USB PRO or Bad Ass/);
    }
  });
});

describe('attach and detach after load', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('logs the removal and the attachment, and shows the pictures and the port list', async () => {
    const { form, mock } = await startForm('mock=liteon-phat');
    const adapter = mock.adapters[0] as SimX360Device;

    mock.backend.detach(adapter);
    await settle(form);
    expect(form.logTextBox.Text).toContain('XECUTER X360USB PRO removed.\r\n\r\n');
    expect(form.keyX360UsbFoundPictureBox.element.hidden).toBe(true);
    expect(form.keyX360UsbMissingPictureBox.element.hidden).toBe(false);
    expect(form.mtkX360UsbMissingPictureBox.element.hidden).toBe(false);
    expect(form.ioPortComboBox.Items.Count).toBe(0);
    expect(form.isUsbProAttached).toBe(false);
    expect(usbState.proHandle).toBeNull();

    mock.backend.attach(adapter);
    await settle(form);
    expect(form.logTextBox.Text).toContain('XECUTER X360USB PRO attached.\r\n\r\n');
    expect(form.keyX360UsbFoundPictureBox.element.hidden).toBe(false);
    expect(form.keyX360UsbMissingPictureBox.element.hidden).toBe(true);
    expect(form.ioPortComboBox.Items.Count).toBe(1);
    expect(form.mtkIoPortComboBox.Items.Count).toBe(1);
    expect(form.hitachiIoPortComboBox.Items.Count).toBe(1);
    // Selecting the port queued ApplySelectedPort, which ran after WndProc: the drive is read again.
    await settle(form);
    expect(form.keyDriveModelLabel.Text).toBe('DG-16D2S        ');
    expect(form.isUsbProAttached).toBe(true);
    // The drive is logged now that the form is ready.
    expect(form.logTextBox.Text).toContain('Drive is Lite-On.. \r\n');
  });

  it('logs the Bad Ass the same way', async () => {
    const { form, mock } = await startForm('mock=liteon-phat');
    const badAss = new SimX360Device({
      productId: X360USB_BAD_ASS_PRODUCT_ID,
      drive: new SimDrive(getProfile('liteon-phat')),
    });
    mock.backend.attach(badAss);
    await settle(form);
    await settle(form);
    expect(form.logTextBox.Text).toContain('XECUTER X360USB BAD ASS attached.\r\n\r\n');
    expect(form.ioPortComboBox.Items.Count).toBe(2);
    mock.backend.detach(badAss);
    await settle(form);
    expect(form.logTextBox.Text).toContain('XECUTER X360USB BAD ASS removed.\r\n\r\n');
    expect(form.ioPortComboBox.Items.Count).toBe(1);
    // The port list was rebuilt, which queued ApplySelectedPort: let it finish before the next test.
    await settle(form);
  });
});

describe('the Bad Ass', () => {
  it('is detected and reset before the drive is identified', async () => {
    const { form, mock } = await startForm('mock=generic-atapi&adapter=badass');
    expect(form.logTextBox.Text).toContain('X360USB BAD ASS detected, Version 1.0\r\n\r\n');
    expect(form.logTextBox.Text).not.toContain('X360USB PRO detected');
    expect(form.keyPortDeviceLabel.Text).toBe('XECUTER X360USB BAD ASS\r\n( Ver 1.0 )');
    expect(form.keyPortChannelLabel.Text).toBe('Secondary');
    expect(form.kitStatusLabel.Text).toBe('X360USB BADASS: Opened');
    expect(usbState.altProduct).toBe(1);
    const adapter = mock.adapters[0] as SimX360Device;
    // SendAtapiDeviceReset: DEVICE RESET (08) to the command register (0x10 + 7) ...
    const outs = adapter.log.filter((e) => e.direction === 'out').map((e) => [...e.data]);
    const reset = outs.findIndex((p) => p[0] === 0x17 && p[1] === 0x08);
    expect(reset).toBeGreaterThanOrEqual(0);
    // ... before the first INQUIRY (PACKET, A0).
    const packet = outs.findIndex((p) => p[0] === 0x17 && p[1] === 0xa0);
    expect(packet).toBeGreaterThan(reset);
    // OpenX360UsbBadAss sends no `02`, unlike the PRO's.
    expect(adapter.lastCommand).toBeNull();
  });
});

describe('one operation at a time', () => {
  it('keeps three Refresh clicks from interleaving', async () => {
    const { form } = await startForm('mock=liteon-phat');
    const events: string[] = [];
    const apply = form.ApplySelectedPort.bind(form);
    vi.spyOn(form, 'ApplySelectedPort').mockImplementation(async () => {
      events.push('start');
      await apply();
      events.push('end');
    });
    const clicks = [
      form.keyRefreshDriveButton_Click(),
      form.mtkRefreshDriveButton_Click(),
      form.hitachiRefreshDriveButton_Click(),
    ];
    await Promise.all(clicks);
    expect(events).toEqual(['start', 'end', 'start', 'end', 'start', 'end']);
  });

  it('goes on after an operation that fails', async () => {
    const { form } = await startForm('mock=liteon-phat');
    const errors: unknown[] = [];
    setErrorReporter((e) => errors.push(e));
    const ran: string[] = [];
    void form.runOperation(() => Promise.reject(new Error('boom')));
    await form.runOperation(async () => {
      ran.push('after');
    });
    expect(errors).toHaveLength(1);
    expect(ran).toEqual(['after']);
  });
});

describe('a missing reply', () => {
  it('ends the operation instead of hanging', async () => {
    const { form, mock } = await startForm('mock=liteon-phat');
    const adapter = mock.adapters[0] as SimX360Device;
    // Only the timers the transfers race against are faked: the clock the ATA layer reads stays real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Refresh closes the adapter and opens it again: its first packet, the version request, gets no answer.
    adapter.inject({ kind: 'no-reply', count: 1 });
    let finished = false;
    const refresh = form.keyRefreshDriveButton_Click().then(() => (finished = true));
    await vi.advanceTimersByTimeAsync(6000);
    await vi.waitFor(() => expect(finished).toBe(true));
    await refresh;
    // The version request timed out (the version label keeps the first read), the drive was still read, and
    // no stale reply is left to be taken for the next request's.
    expect(form.keyPortDeviceLabel.Text).toBe('XECUTER X360USB PRO\r\n( Ver 1.0 )');
    expect(form.keyDriveModelLabel.Text).toBe('DG-16D2S        ');
    expect(adapter.pending).toEqual({ replies: 0, waiters: 0 });
    expect(adapter.log.some((e) => e.fault === 'no-reply')).toBe(true);
  });
});

describe('closing', () => {
  it('releases the drive with command 01 and closes the adapter', async () => {
    const { form, mock } = await startForm('mock=liteon-phat');
    const adapter = mock.adapters[0] as SimX360Device;
    expect(adapter.released).toBe(false);
    form.Form1_Closing();
    await vi.waitFor(() => expect(adapter.released).toBe(true));
    await vi.waitFor(() => expect(usbState.proHandle).toBeNull());
    expect(adapter.opened).toBe(false);
  });

  it('sends nothing when there was no adapter', async () => {
    const { form, mock } = await startForm('mock=liteon-phat&granted=0');
    form.Form1_Closing();
    expect((mock.adapters[0] as SimX360Device).log).toHaveLength(0);
  });
});
