// @vitest-environment happy-dom
//
// Research helper beside d4s-unlock-probe.hw.test.ts, not a regression test: the CK3i alone, without the X360USB
// PRO's PortIO function. JF_HW_D4S_KIT=off turns Kit Functions on and off again, which leaves the drive switched
// off (manual mode); JF_HW_D4S_KIT=on leaves the drive switched on for JF_HW_D4S_KIT_MS (default 15 s) first.

import { describe, expect, it } from 'vitest';
import { findAttached } from './backend';
import {
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  delay,
  selectCk3i,
  startHardwareForm,
  titleWithSkip,
} from './support';

const mode = process.env['JF_HW_D4S_KIT'] ?? '';
const holdMs = Number(process.env['JF_HW_D4S_KIT_MS'] ?? '15000');
const ck3i = await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const skipReason =
  mode === '' ? 'set JF_HW_D4S_KIT to off or on' : !ck3i ? 'the CK3i (11D4:8339) is not attached' : null;

describe.skipIf(skipReason !== null)(
  titleWithSkip('CK3i alone: the drive off (or on for a while)', skipReason),
  () => {
    it('switches the drive with the CK3i and leaves it in manual mode', async () => {
      const hw = await startHardwareForm();
      try {
        await selectCk3i(hw.form);
        expect(hw.form.kitFunctionsCheckBox.Checked).toBe(true);
        if (mode === 'on') await delay(holdMs);
        else await delay(1500);
      } finally {
        await hw.stop();
      }
      expect(hw.form.kitFunctionsCheckBox.Checked).toBe(false);
    }, 120_000);
  },
);
