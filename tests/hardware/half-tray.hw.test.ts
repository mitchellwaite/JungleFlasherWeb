// @vitest-environment happy-dom
//
// Hardware test, CHANGES THE DRIVE'S POWER AND TRAY, nothing else (JF_HW_HALFTRAY=<ms>, the X360USB PRO and the
// CK3i): the CK3i's half tray, which DVDKey32 and LO83info start with, timed. It closes the tray (the CK3i's Close),
// sets Half Tray Delay (the registry value HalfTrayDelay, which the CK3i box's menu changes) to JF_HW_HALFTRAY ms,
// and clicks the CK3i's Half button as a user does: the tray line set to open, the delay, power off, 250 ms, power
// on (HalfTrayViaComDevice, the original's sequence). Every CK3i call is timestamped, so the log shows when the
// power was really cut after the open. Then it waits for the drive to come back and leaves the tray where it is:
// the drive can't report its tray's position, so the user looks (docs/PLAN.md, phase 9). Measured 2026-12-12: at
// the default 250 ms, during LO83info, the tray opened fully instead of stopping halfway.
//
// No drive command is sent but detection's (INQUIRY, IDENTIFY). JF_HW_SIM=1 runs it on the simulator, which has
// no tray position: only the timings mean anything there.

import { describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { Registry } from '../../src/storage/registry';
import { setUsbBackend } from '../../src/usb/device';
import { createMockBackend } from '../../src/usb/sim';
import { resetUsbState, stubMessageBoxes } from '../app/helpers';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  delay,
  driveIdentified,
  driveLabels,
  recordTiming,
  selectCk3i,
  startHardwareForm,
  titleWithSkip,
  waitForDrive,
  writeLog,
} from './support';

const sim = process.env['JF_HW_SIM'] === '1';
const requested = process.env['JF_HW_HALFTRAY'] ?? '';
const delayMs = /^\d+$/.test(requested) ? Number(requested) : null;
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const skipReason =
  delayMs === null
    ? 'set JF_HW_HALFTRAY=<ms> to run it (the Half Tray Delay to try; the original default is 250)'
    : sim
      ? null
      : !adapter
        ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
        : !ck3i
          ? 'the CK3i (11D4:8339) is not attached'
          : null;
const title = titleWithSkip(
  `${sim ? 'SIMULATOR: ' : ''}the CK3i's half tray at ${delayMs ?? '?'} ms (changes the drive's power and tray)`,
  skipReason,
);

/** Measured 2026-12-12: the drive is back 1.1 s after a short power cycle, but over 30 s after hours off. */
const DRIVE_BACK_MS = 90_000;
/** Long enough for the tray to close all the way (the drive can't tell). */
const TRAY_CLOSE_MS = 4000;

const CK3I_CALLS = [
  'OpenCk3iPort',
  'CloseCk3iPort',
  'OpenTrayViaCk3i',
  'CloseTrayViaCk3i',
  'PowerOffViaCk3i',
  'PowerOnViaCk3i',
] as const;

describe.skipIf(skipReason !== null)(title, () => {
  it(
    'closes the tray, then the Half button, every CK3i call timed; the drive comes back',
    async () => {
      let form: Form1;
      let stop: () => Promise<void>;
      if (sim) {
        localStorage.clear();
        resetUsbState();
        stubMessageBoxes();
        setUsbBackend(createMockBackend(new URLSearchParams('mock=liteon-phat&kit=ck3i')).backend);
        form = new Form1();
        await form.Form1_Load();
        stop = async () => {
          await form.runOperation(() => form.CloseX360UsbPro());
          setUsbBackend(null);
        };
      } else {
        const hw = await startHardwareForm();
        form = hw.form;
        stop = () => hw.stop();
      }
      const timeline: string[] = [];
      let t0 = performance.now();
      const at = (): string => (performance.now() - t0).toFixed(1).padStart(8) + ' ms';
      for (const name of CK3I_CALLS) {
        const original = form[name].bind(form);
        vi.spyOn(form, name).mockImplementation(async () => {
          timeline.push(`${at()}  ${name} start`);
          await original();
          timeline.push(`${at()}  ${name} done`);
          return 1 as never;
        });
      }
      try {
        await selectCk3i(form);
        const backMs = await waitForDrive(form, DRIVE_BACK_MS);
        recordTiming('halfTray.driveIdentifiedMs', backMs);
        expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);

        t0 = performance.now();
        timeline.push('-- Close (the CK3i box)');
        await form.ck3iCloseTrayButton_Click();
        await delay(TRAY_CLOSE_MS);

        const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
        key.SetValue('HalfTrayDelay', String(delayMs));
        key.Close();
        t0 = performance.now();
        timeline.push(`-- Half (the CK3i box), Half Tray Delay ${delayMs} ms`);
        await form.ck3iHalfTrayButton_Click();
        timeline.push(`${at()}  Half done`);

        const powerOff = timeline.find((l) => l.includes('PowerOffViaCk3i done'));
        const openDone = timeline.find((l) => l.includes('OpenTrayViaCk3i done'));
        if (powerOff && openDone) {
          recordTiming(
            `halfTray.${delayMs}.openToPowerOffMs`,
            Number(powerOff.trim().split(' ')[0]) - Number(openDone.trim().split(' ')[0]),
          );
        }
        const back = await waitForDrive(form, DRIVE_BACK_MS);
        timeline.push(`drive identified again ${back ?? 'never'} ms after Half`);
        recordTiming(`halfTray.${delayMs}.driveBackMs`, back);
        expect(back, 'the drive came back after the half tray').not.toBeNull();
      } finally {
        writeLog(`half-tray-${delayMs}ms`, timeline.join('\n') + '\n\n' + form.logTextBox.Text);
        await stop();
      }
    },
    DRIVE_BACK_MS * 2 + 60_000,
  );
});
