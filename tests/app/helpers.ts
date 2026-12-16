// What the port's tests share: a form started on the simulated adapter, as main.ts starts it with ?mock=.

import { vi } from 'vitest';
import { usbState } from '../../src/ata/ata';
import { Form1 } from '../../src/app/index';
import { DialogResult } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import { setUsbBackend } from '../../src/usb/device';
import { createMockBackend, type MockBackend, type SimSpiFlash } from '../../src/usb/sim';

/** The libusb handles are module state: each test starts without any. */
export function resetUsbState(): void {
  usbState.handle = null;
  usbState.proHandle = null;
  usbState.badAssHandle = null;
  usbState.proFound = 0;
  usbState.badAssFound = 0;
  usbState.altProduct = 0;
}

/** Every message box the app shows, with the caption; none waits for a click, each is answered by `answer`. */
export function stubMessageBoxes(
  answer: (text: string) => DialogResult = () => DialogResult.OK,
): { text: string; caption: string }[] {
  const shown: { text: string; caption: string }[] = [];
  vi.spyOn(MessageBox, 'Show').mockImplementation((text: string, caption?: string) => {
    shown.push({ text, caption: caption ?? '' });
    return Promise.resolve(answer(text));
  });
  return shown;
}

/** The box Load shows, before detection, when no adapter the page may use is attached. */
export const ASK_FOR_ADAPTER = {
  text: "No X360USB PRO or Bad Ass that this page may use is connected.\r\n\r\nClick OK to choose yours in the browser's list of USB devices.",
  caption: 'JungleFlasherWeb',
};

export interface Started {
  form: Form1;
  mock: MockBackend;
  boxes: { text: string; caption: string }[];
  /** What Load showed, in order: each box's text, and BROWSER_LIST for each opening of the browser's list. */
  shown: string[];
}

/** In Started.shown: the browser's list of USB devices was opened. */
export const BROWSER_LIST = '(the browser list)';

/**
 * The page at `?<query>`: the simulated backend set, then Form1 created and loaded. `before` runs between
 * (to set a drive's vendor mode, say). With show the form is shown (showMain) rather than just loaded. After
 * this isFormReady is true, as when the page is up.
 *
 * With no adapter allowed (`granted=0`), Load asks for one (ASK_FOR_ADAPTER) and opens the browser's list,
 * which is closed without a choice unless `pick` is set: then the simulated user picks the adapter, as the
 * simulator's list does. `answer` answers the message boxes (OK by default).
 */
export async function startForm(
  query: string,
  before?: (mock: MockBackend) => void,
  options: { show?: boolean; pick?: boolean; answer?: (text: string) => DialogResult } = {},
): Promise<Started> {
  localStorage.clear();
  resetUsbState();
  const shown: string[] = [];
  const boxes = stubMessageBoxes((text) => {
    shown.push(text);
    return options.answer?.(text) ?? DialogResult.OK;
  });
  const mock = createMockBackend(new URLSearchParams(query));
  before?.(mock);
  setUsbBackend(mock.backend);
  const pick = mock.backend.requestDevice.bind(mock.backend);
  const requested = vi.spyOn(mock.backend, 'requestDevice').mockImplementation((requestOptions) => {
    shown.push(BROWSER_LIST);
    if (options.pick) return pick(requestOptions);
    return Promise.reject(new DOMException('No device selected.', 'NotFoundError'));
  });
  const form = new Form1();
  if (options.show) {
    // As main.ts: the form is on screen when Load runs, with the MTK Flash 32 tab in front, so controls on
    // that tab report Visible (a control's Visible is false while its tab or form is not shown).
    form.mainTabControl.SelectedIndex = 2;
    await form.showMain();
  } else await form.Form1_Load();
  requested.mockRestore();
  return { form, mock, boxes, shown };
}

/**
 * Makes the next erase of `flash` last exactly `polls` status polls of the SPI wait, however fast the machine polls
 * (a timed erase outlasts fewer polls on a slow CI runner than here). `write` is the form's vendor byte write the
 * wait polls with: each poll writes RDSR (5) to 0x8800. Returns the count of polls made while the chip was busy.
 */
export function eraseForPolls(
  form: Form1,
  write: 'WritePhatVendorByte' | 'WriteSlimVendorByte' | 'WriteSlim2VendorByte',
  flash: SimSpiFlash,
  polls: number,
): { polls: number } {
  flash.eraseMs = Infinity;
  const seen = { polls: 0 };
  const original = form[write].bind(form);
  form[write] = (port, device, ready, addr, data) => {
    if (addr === 0x8800 && data === 5 && flash.busy && ++seen.polls === polls) flash.waitIdle(Infinity);
    return original(port, device, ready, addr, data);
  };
  return seen;
}
