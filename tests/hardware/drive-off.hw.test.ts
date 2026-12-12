// @vitest-environment happy-dom
//
// Hardware test, CHANGES THE DRIVE'S POWER, nothing else (JF_HW_DRIVEOFF=1, the X360USB PRO and the CK3i): what the
// adapter does with the drive off, measured. LO83info and DVDKey32 without a kit ask the user to power the drive on
// with the tray half open and click OK; clicked with the drive still off, LO83info's 768 A8 commands went on and
// on (the user's runs, 2026-12-12, docs/PLAN.md bug 24). Every exchange below is timed, through the app's own
// calls (SendX360UsbCommand, ReadReg8), with their timeouts:
//
// 1. Drive on: the status register, A8 commands and the adapter's version request, as a baseline.
// 2. The CK3i cuts the power (PowerOffViaComDevice; the tray line is left alone); 2 s later the same exchanges,
//    the A8s for at most DRIVE_OFF_BUDGET_MS.
// 3. The CK3i powers the drive on; the status register every 50 ms and A8 commands back to back for 3 s, as
//    LO83info sends them after its half tray.
// 4. The drive is identified again, then power-cycled by the CK3i so it is left as it was found.
//
// The A8 command is MMC's READ (12) of zero blocks, what LO83info sends; nothing else reaches the drive but
// detection's INQUIRY and IDENTIFY. The timings go to drive-off.log in the log folder. JF_HW_SIM=1 runs it on the
// simulator, where only the shape of the log means anything.

import { describe, expect, it } from 'vitest';
import { Form1 } from '../../src/app/index';
import { AtaContext, InitAtaContext, ReadReg8 } from '../../src/ata/ata';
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
const requested = process.env['JF_HW_DRIVEOFF'] === '1';
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const skipReason = !requested
  ? 'set JF_HW_DRIVEOFF=1 to run it (the X360USB PRO and the CK3i; it switches the drive off and on)'
  : sim
    ? null
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : null;
const title = titleWithSkip(
  `${sim ? 'SIMULATOR: ' : ''}the adapter with the drive off, timed (changes the drive's power)`,
  skipReason,
);

/** Measured 2026-12-12: the drive is back 1.1 s after a short power cycle, but over 30 s after hours off. */
const DRIVE_BACK_MS = 90_000;
/** The most time the A8s with the drive off may take, and the most of them. */
const DRIVE_OFF_BUDGET_MS = 60_000;
const DRIVE_OFF_A8S = 20;

describe.skipIf(skipReason !== null)(title, () => {
  it(
    'times the status register, A8 and the version request with the drive on, off, and coming back',
    async () => {
      let form: Form1;
      let stop: () => Promise<void>;
      if (sim) {
        localStorage.clear();
        resetUsbState();
        stubMessageBoxes();
        setUsbBackend(createMockBackend(new URLSearchParams('mock=liteon-phat-83850c&kit=ck3i')).backend);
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
      const lines: string[] = [];
      let t0 = performance.now();
      const at = (): string => (performance.now() - t0).toFixed(1).padStart(9) + ' ms';
      const note = (text: string): void => {
        lines.push(`${at()}  ${text}`);
      };
      const ctx = new AtaContext();
      InitAtaContext(ctx, 0, 0, 1, 10000);

      const status = async (label: string): Promise<number> => {
        const start = performance.now();
        const value = await ReadReg8(ctx.regs.status);
        note(
          `${label} status ${value.toString(16).padStart(2, '0')} (${(performance.now() - start).toFixed(1)} ms)`,
        );
        return value;
      };
      const a8 = async (label: string): Promise<{ ok: boolean; ms: number }> => {
        const start = performance.now();
        const ok = (await form.SendX360UsbCommand(9)) === 1;
        const ms = performance.now() - start;
        note(`${label} A8 ${ok ? 'echoed' : 'FAILED'} (${ms.toFixed(1)} ms)`);
        return { ok, ms };
      };
      const version = async (label: string): Promise<void> => {
        const start = performance.now();
        const ok = (await form.SendX360UsbCommand(2)) === 1;
        note(
          `${label} command 02 ${ok ? 'echoed' : 'FAILED'} (${(performance.now() - start).toFixed(1)} ms)`,
        );
      };

      try {
        await selectCk3i(form);
        const backMs = await waitForDrive(form, DRIVE_BACK_MS);
        recordTiming('driveOff.driveIdentifiedMs', backMs);
        expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);

        await form.runOperation(async () => {
          t0 = performance.now();
          lines.push('-- 1. drive on');
          for (let i = 0; i < 3; i++) await status('on');
          for (let i = 0; i < 8; i++) await a8('on');
          await version('on');

          lines.push('-- 2. power off (CK3i), then 2 s');
          await form.PowerOffViaComDevice();
          note('power off done');
          await delay(2000);
          for (let i = 0; i < 3; i++) await status('off');
          const offStart = performance.now();
          const offTimes: number[] = [];
          let offFailed = 0;
          for (let i = 0; i < DRIVE_OFF_A8S && performance.now() - offStart < DRIVE_OFF_BUDGET_MS; i++) {
            const r = await a8('off');
            offTimes.push(Math.round(r.ms));
            if (!r.ok) offFailed++;
          }
          recordTiming('driveOff.a8Ms', offTimes);
          recordTiming('driveOff.a8Failed', offFailed);
          await version('off');
          for (let i = 0; i < 2; i++) await status('off');

          lines.push('-- 3. power on (CK3i): status every 50 ms and A8s back to back for 3 s');
          await form.PowerOnViaComDevice();
          note('power on done');
          const onStart = performance.now();
          let last = -1;
          const onTimes: number[] = [];
          while (performance.now() - onStart < 3000) {
            const value = await ReadReg8(ctx.regs.status);
            if (value !== last) note(`status now ${value.toString(16).padStart(2, '0')}`);
            last = value;
            const r = await a8('up');
            onTimes.push(Math.round(r.ms));
            await delay(50);
          }
          recordTiming('driveOff.a8AfterPowerOnMs', onTimes);
          await version('up');
        });

        lines.push('-- 4. identified again, then a power cycle (CK3i)');
        const again = await waitForDrive(form, DRIVE_BACK_MS);
        note(`identified again: ${again ?? 'never'} ms`);
        await form.runOperation(() => form.PowerCycleViaComDevice());
        const after = await waitForDrive(form, DRIVE_BACK_MS);
        note(`identified after the power cycle: ${after ?? 'never'} ms`);
        recordTiming('driveOff.identifiedAfterPowerCycleMs', after);
        expect(after, 'the drive came back after the power cycle').not.toBeNull();
      } finally {
        writeLog('drive-off', lines.join('\n') + '\n\n' + form.logTextBox.Text);
        await stop();
      }
    },
    DRIVE_OFF_BUDGET_MS + 3 * DRIVE_BACK_MS + 60_000,
  );
});
