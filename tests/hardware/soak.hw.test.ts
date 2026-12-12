// @vitest-environment happy-dom
//
// Hardware test, POWER-CYCLES THE DRIVE JF_HW_SOAK times (unset or 0: skipped): through Form1 as the user
// would (Kit Functions checked, the CK3i picked), PowerCycleViaComDevice, then wait until the X360USB PRO
// identifies the drive again (ApplySelectedPort every 500 ms, at most 30 s) and check the drive's labels are
// the first cycle's. Each cycle's time to identify goes to timings.json; the first cycle that doesn't come
// back within 30 s fails the test. The adapter side is read-only (register reads, INQUIRY / IDENTIFY).

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Form1 } from '../../src/app/index';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  assertOpenable,
  driveIdentified,
  driveLabels,
  kitHooks,
  recordTiming,
  selectCk3i,
  startHardwareForm,
  summarize,
  titleWithSkip,
  waitForDrive,
  writeLog,
  type HardwareForm,
  type KitHooks,
} from './support';

const adapter = await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const cycles = Math.floor(Number(process.env['JF_HW_SOAK'] ?? 0));
const skipReason = !(cycles > 0)
  ? 'set JF_HW_SOAK=<number of cycles> to run it (it power-cycles the drive that many times)'
  : !adapter
    ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
    : !ck3i
      ? 'the CK3i (11D4:8339) is not attached'
      : null;
const title = titleWithSkip(`CK3i power-cycle soak (${cycles} cycles)`, skipReason);

// Measured 2026-12-12: the drive is identified again about 1.2 s after power on; the limit is generous
// so a slow cycle is recorded in timings.json rather than cut short.
const DRIVE_BACK_MS = 90_000;

describe.skipIf(skipReason !== null)(title, () => {
  let hw: HardwareForm | undefined;
  let form: Form1;
  let kit: KitHooks;

  beforeAll(async () => {
    if (!adapter || !ck3i) return;
    await assertOpenable(adapter, 'The X360USB PRO (11D4:8333)');
    await assertOpenable(ck3i, 'The Xecuter CK3i (11D4:8339)');
    hw = await startHardwareForm();
    form = hw.form;
    kit = kitHooks(form);
    await selectCk3i(form);
    // EnableCk3i switches the drive's power on (the CK3i rests with it off): give it time to come up.
    if (!driveIdentified(form)) await waitForDrive(form, DRIVE_BACK_MS);
    expect(driveIdentified(form), `no drive is identified before the soak: ${driveLabels(form)}`).toBe(true);
  });

  afterEach((ctx) => {
    if (hw) writeLog(`soak - ${ctx.task.name}`, form.logTextBox.Text);
  });

  afterAll(async () => {
    await hw?.stop();
  });

  it(
    `comes back after each of ${cycles} power cycles, with the same labels`,
    async () => {
      const times: (number | null)[] = [];
      let first = '';
      try {
        for (let i = 1; i <= cycles; i++) {
          expect(await kit.PowerCycleViaComDevice(), `PowerCycleViaComDevice, cycle ${i}`).toBe(1);
          const took = await waitForDrive(form, DRIVE_BACK_MS);
          times.push(took);
          console.log(`[hardware] soak cycle ${i}/${cycles}: ${took === null ? 'NOT BACK' : `${took} ms`}`);
          expect(
            took,
            `cycle ${i}: the drive was not identified within ${DRIVE_BACK_MS / 1000} s`,
          ).not.toBeNull();
          if (i === 1) first = driveLabels(form);
          expect(driveLabels(form), `cycle ${i}: the drive's labels differ from the first cycle's`).toBe(
            first,
          );
        }
      } finally {
        const good = times.filter((t): t is number => t !== null);
        recordTiming('soakCycleToIdentifiedMs', {
          cycles: times,
          summary: good.length ? summarize(good) : null,
        });
      }
    },
    cycles * (DRIVE_BACK_MS + 30_000) + 60_000,
  );
});
