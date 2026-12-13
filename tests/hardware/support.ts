// What the hardware tests share: opening a device or failing with a message that says why, and Form1 started
// on the Node backend with real time. (The log folder and timings are in logs.ts.)

import { Form1 } from '../../src/app/index';
import { setUsbBackend, type UsbDeviceLike } from '../../src/usb/device';
import { resetUsbState, stubMessageBoxes } from '../app/helpers';
import { hardwareBackend, type HardwareBackend } from './backend';
import { recordTiming } from './logs';

export { recordTiming, summarize, writeLog, logFolderPath } from './logs';

export const XECUTER_VENDOR_ID = 0x11d4;
export const ADAPTER_PRODUCT_ID = 0x8333;
export const CK3I_PRODUCT_ID = 0x8339;

export function hex(n: number, digits = 4): string {
  return '0x' + n.toString(16).toUpperCase().padStart(digits, '0');
}

/** What to say when a device is attached but this process can't open it. */
export function cantOpenMessage(label: string, error: unknown): string {
  const why = error instanceof Error ? error.message : String(error);
  return (
    `${label} is attached but can't be opened (${why}). Close the JungleFlasherWeb page in Chrome and ` +
    `desktop JungleFlasher, which may hold it; the device must be on WinUSB (Zadig).`
  );
}

/** Opens the device, selects configuration 1 and claims interface 0, as the app does, then closes it again. */
export async function assertOpenable(device: UsbDeviceLike, label: string): Promise<void> {
  try {
    await device.open();
    try {
      await device.selectConfiguration(1);
      await device.claimInterface(0);
      await device.releaseInterface(0);
    } finally {
      await device.close();
    }
  } catch (error) {
    throw new Error(cantOpenMessage(label, error), { cause: error });
  }
}

/** The title of a test file's describe: says why it is skipped, and prints that once. */
export function titleWithSkip(title: string, reason: string | null): string {
  if (reason === null) return title;
  console.warn(`[hardware] ${title}: SKIPPED, ${reason}`);
  return `${title} (SKIPPED: ${reason})`;
}

/** Waits ms of real time. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// -----------------------------------------------------------------------------------------------------
// Form1 on the hardware

export interface HardwareForm {
  form: Form1;
  backend: HardwareBackend;
  /** Every message box the app showed (each is answered OK). */
  boxes: { text: string; caption: string }[];
  /** Puts the CK3i back in manual mode (releaseCk3i), then releases the adapter (no vendor command is sent) and the
   * backend's listeners. */
  stop(): Promise<void>;
}

/**
 * Kit Functions off, as the user leaves them when a test is done (CLAUDE.md, Safety): with the CK3i selected,
 * kitFunctionsCheckBox's handler runs DisableCk3i ("CK3i: Disabled"), which switches the drive off and hands its
 * power back to the CK3i's own controls (manual mode). Nothing to do when Kit Functions are off. Recorded in
 * timings.json as `ck3i.manualModeAtEnd`.
 */
export async function releaseCk3i(form: Form1): Promise<void> {
  if (!form.kitFunctionsCheckBox.Checked) return;
  form.kitFunctionsCheckBox.Checked = false;
  await form.runOperation(async () => {});
  recordTiming('ck3i.manualModeAtEnd', form.kitFunctionsCheckBox.Checked ? 'Kit Functions still on' : true);
}

/** The page's startup, on the Node backend and real time: as tests/app/helpers.ts's startForm does on the simulator. */
export async function startHardwareForm(): Promise<HardwareForm> {
  localStorage.clear();
  resetUsbState();
  const boxes = stubMessageBoxes();
  const backend = hardwareBackend();
  setUsbBackend(backend);
  const form = new Form1();
  await form.Form1_Load();
  return {
    form,
    backend,
    boxes,
    async stop() {
      // The CK3i back in manual mode first, whatever happened before; a failure is reported, and the adapter is
      // released all the same.
      try {
        await releaseCk3i(form);
      } catch (error) {
        recordTiming('ck3i.manualModeAtEnd', `failed: ${String(error)}`);
        console.warn('The CK3i was not put back in manual mode:', error);
      }
      await form.runOperation(async () => {
        await form.CloseX360UsbPro();
      });
      await backend.dispose();
      setUsbBackend(null);
    },
  };
}

/** The drive labels of the DVDKey 32 tab, as one line (what IdentifySelectedDrive shows). */
export function driveLabels(form: Form1): string {
  return [
    form.keyDriveVendorLabel.Text,
    form.keyDriveModelLabel.Text,
    form.keyDriveRevLabel.Text,
    form.keyDriveReservedLabel.Text,
  ].join('|');
}

/** A drive is identified when its vendor label isn't one of the "nothing here" texts. */
export function driveIdentified(form: Form1): boolean {
  const vendor = form.keyDriveVendorLabel.Text;
  return vendor !== '' && vendor !== 'No Drive Detected!' && vendor !== 'Drive in Vendor Mode!';
}

/** ApplySelectedPort (reopens the adapter and identifies the drive), as an operation. */
export async function redetect(form: Form1): Promise<void> {
  await form.runOperation(() => form.ApplySelectedPort());
}

/**
 * ApplySelectedPort every 500 ms until the drive is identified, at most `limitMs`. Returns the ms it took
 * (from the call) or null if it never was.
 */
export async function waitForDrive(form: Form1, limitMs: number): Promise<number | null> {
  const start = performance.now();
  for (;;) {
    await redetect(form);
    if (driveIdentified(form)) return Math.round(performance.now() - start);
    if (performance.now() - start >= limitMs) return null;
    await delay(500);
  }
}

/**
 * The drive answering after Kit Functions on (selectCk3i), from cold as often as not (the CK3i is left in manual
 * mode, the drive off, after each test): up to `firstMs` for it to boot, then at most `cycles` CK3i power cycles,
 * `cycleMs` each. A cold drive can take 20 to 30 s or more; the user's LTU2 drive, power-cycled 20 s after a cold
 * power-on, stayed unanswering for 90 s until the next cycle (2026-12-13), so the first wait is long. Each attempt
 * goes into timings.json under `<key>.attempts`; returns the ms from the call, or null.
 */
export async function bringDriveUp(
  form: Form1,
  key: string,
  { firstMs = 60_000, cycleMs = 90_000, cycles = 2 } = {},
): Promise<number | null> {
  const start = performance.now();
  const attempts: { after: string; identifiedMs: number | null }[] = [];
  let ms = await waitForDrive(form, firstMs);
  attempts.push({ after: 'Kit Functions on', identifiedMs: ms });
  for (let n = 1; ms === null && n <= cycles; n++) {
    await form.runOperation(() => form.PowerCycleViaComDevice());
    ms = await waitForDrive(form, cycleMs);
    attempts.push({ after: `CK3i power cycle ${n}`, identifiedMs: ms });
  }
  recordTiming(`${key}.attempts`, attempts);
  return ms === null ? null : Math.round(performance.now() - start);
}

/** The longest bringDriveUp can take with its defaults, for a beforeAll's timeout. */
export const BRING_UP_MS = 60_000 + 2 * (90_000 + 15_000);

// -----------------------------------------------------------------------------------------------------
// The kit, through Form1 as the user would use it

/**
 * Form1's kit hooks (phase 3c, src/app/kits.ts, the decompilation's names); each returns 1 when done. A narrow
 * interface, so this file compiles whether or not the module has been written.
 */
export interface KitHooks {
  PowerOffViaComDevice(): Promise<number>;
  PowerOnViaComDevice(): Promise<number>;
  PowerCycleViaComDevice(): Promise<number>;
  OpenTrayViaComDevice(): Promise<number>;
  CloseTrayViaComDevice(): Promise<number>;
}

export function kitHooks(form: Form1): KitHooks {
  const hooks = form as unknown as Partial<KitHooks>;
  for (const name of [
    'PowerOffViaComDevice',
    'PowerOnViaComDevice',
    'PowerCycleViaComDevice',
    'OpenTrayViaComDevice',
    'CloseTrayViaComDevice',
  ] as const) {
    if (typeof hooks[name] !== 'function') {
      throw new Error(`Form1.${name} doesn't exist yet (src/app/kits.ts, docs/PLAN.md phase 3c).`);
    }
  }
  return form as unknown as KitHooks;
}

/**
 * The DVDKey 32 tab's kit controls, as the user sets them: Kit Functions checked, the CK3i picked in the COM port
 * list, which runs UpdateComDeviceInfo and EnableCk3i. Fails with what the list holds if the CK3i isn't in it.
 */
export async function selectCk3i(form: Form1): Promise<void> {
  form.kitFunctionsCheckBox.Checked = true;
  await form.runOperation(async () => {});
  const items = [...form.comPortComboBox.Items].map(String);
  const index = items.findIndex((text) => /ck3i/i.test(text));
  if (index < 0) {
    const listed = items.length ? items.map((t) => `"${t}"`).join(', ') : 'nothing';
    throw new Error(`The COM port list has no CK3i (11D4:8339). It lists: ${listed}.`);
  }
  form.comPortComboBox.SelectedIndex = index;
  await form.runOperation(async () => {});
}
