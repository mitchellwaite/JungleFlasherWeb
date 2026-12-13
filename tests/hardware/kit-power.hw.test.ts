// @vitest-environment happy-dom
//
// Hardware test, CHANGES THE DRIVE'S POWER AND TRAY (harmless to the drive, but it only runs when asked:
// JF_HW_KIT=1): the Xecuter CK3i (11D4:8339) switches the drive's power and tray while the X360USB PRO
// (11D4:8333) watches. Through Form1 as the user would (DVDKey 32 tab: Kit Functions checked, the CK3i picked
// in the COM port list) and its hooks PowerOffViaComDevice, PowerOnViaComDevice, OpenTrayViaComDevice and
// CloseTrayViaComDevice. The adapter side is read-only: register reads, INQUIRY, TEST UNIT READY and REQUEST SENSE.
// The drive is left powered on with the tray closed (a best-effort cleanup runs even if a step fails).
//
// docs/PLAN.md 3b.3: what the CK3i does is not yet confirmed, so every observation is written to the log
// folder, and a mismatch fails with what was observed.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  AtaContext,
  AtapiDataIn,
  AtapiNonData,
  InitAtaContext,
  UsbReadReg8,
  type Ref,
} from '../../src/ata/ata';
import type { Form1 } from '../../src/app/index';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  assertOpenable,
  delay,
  driveIdentified,
  driveLabels,
  hex,
  kitHooks,
  recordTiming,
  redetect,
  selectCk3i,
  startHardwareForm,
  titleWithSkip,
  waitForDrive,
  writeLog,
  type HardwareForm,
  type KitHooks,
} from './support';

const adapter = await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const requested = process.env['JF_HW_KIT'] === '1';
const skipReason = !requested
  ? 'set JF_HW_KIT=1 to run it (it powers the drive off and on and opens and closes the tray)'
  : !adapter
    ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
    : !ck3i
      ? 'the CK3i (11D4:8339) is not attached'
      : null;
const title = titleWithSkip('CK3i power and tray (changes the drive)', skipReason);

// Measured 2026-12-12 (PLDS DG-16D2S behind the X360USB PRO): identified again 1.1 to 1.2 s after a short power
// cycle, but 19.5 s after 5 minutes off and more than 30 s after hours off (the kit at rest has the drive off).
const DRIVE_BACK_MS = 90_000;

/** The status register as the adapter reads it (alternate status: reading it clears nothing). */
async function statusRegister(): Promise<number> {
  const ctx = new AtaContext();
  InitAtaContext(ctx, 0, 0, 1, 1000);
  return UsbReadReg8(ctx.regs.altStatus);
}

interface Sense {
  /** TEST UNIT READY failed (CHECK CONDITION): true when the unit is not ready. */
  notReady: boolean;
  key: number;
  asc: number;
  ascq: number;
}

/** TEST UNIT READY (CDB 00) and, when it fails, REQUEST SENSE (CDB 03, 18 bytes). */
async function testUnitReady(form: Form1): Promise<Sense> {
  const channel = form.channelList[form.ioPortComboBox.SelectedIndex];
  const dev = channel && channel.drive === 0xa0 ? 0 : 0x10;
  const ctx = new AtaContext();
  InitAtaContext(ctx, 0, 0, 1, 5000);
  const cdb = new Uint8Array(12);
  let sense: Sense = { notReady: false, key: 0, asc: 0, ascq: 0 };
  await form.runOperation(async () => {
    const failed = await AtapiNonData(cdb, 12, dev, 0, ctx);
    if (!failed) return;
    const sctx = new AtaContext();
    InitAtaContext(sctx, 0, 0, 1, 5000);
    const request = new Uint8Array(12);
    request[0] = 0x03;
    request[4] = 18;
    const data = new Uint8Array(18);
    const done: Ref = { value: 0 };
    if (await AtapiDataIn(request, 12, dev, 18, data, done, 18, 0, sctx)) {
      sense = { notReady: true, key: -1, asc: -1, ascq: -1 };
      return;
    }
    sense = { notReady: true, key: (data[2] ?? 0) & 0x0f, asc: data[12] ?? 0, ascq: data[13] ?? 0 };
  });
  return sense;
}

function describeSense(s: Sense): string {
  if (!s.notReady) return 'unit ready';
  if (s.key < 0) return 'CHECK CONDITION, REQUEST SENSE failed';
  return `CHECK CONDITION, sense key ${s.key}, ASC ${hex(s.asc, 2)}, ASCQ ${hex(s.ascq, 2)}`;
}

describe.skipIf(skipReason !== null)(title, () => {
  let hw: HardwareForm | undefined;
  let form: Form1;
  let kit: KitHooks;
  const observed: string[] = [];
  const note = (line: string) => {
    observed.push(line);
    console.log(`[hardware] ${line}`);
  };

  beforeAll(async () => {
    if (!adapter || !ck3i) return;
    await assertOpenable(adapter, 'The X360USB PRO (11D4:8333)');
    await assertOpenable(ck3i, 'The Xecuter CK3i (11D4:8339)');
    hw = await startHardwareForm();
    form = hw.form;
    kit = kitHooks(form);
    await selectCk3i(form);
    // EnableCk3i switches the drive's power on: the CK3i rests in DisableCk3i's state (register 0x0D = 3,
    // measured), which may have the drive off, so give it time to spin up and link.
    if (!driveIdentified(form)) {
      const took = await waitForDrive(form, DRIVE_BACK_MS);
      note(`after Kit Functions on: drive identified after ${took ?? `more than ${DRIVE_BACK_MS}`} ms`);
      recordTiming('kitEnableToIdentifiedMs', took);
    }
    expect(driveIdentified(form), `no drive is identified before the test: ${driveLabels(form)}`).toBe(true);
    note(`before: ${driveLabels(form)}`);
  });

  afterEach((ctx) => {
    if (hw) writeLog(`kit-power - ${ctx.task.name}`, form.logTextBox.Text);
  });

  afterAll(async () => {
    if (hw) {
      // The tray closed, whatever happened; stop() then puts the CK3i back in manual mode, which switches the drive
      // off and hands its power to the kit's own controls.
      try {
        await kit.PowerOnViaComDevice();
        await kit.CloseTrayViaComDevice();
      } catch (error) {
        note(`cleanup failed: ${String(error)}`);
      }
      await hw.stop();
    }
    writeLog('kit-power - observations', observed.join('\r\n') + '\r\n');
  });

  it('power off stops the drive answering; power on brings it back', async () => {
    const before = driveLabels(form);
    expect(await kit.PowerOffViaComDevice(), 'PowerOffViaComDevice').toBe(1);
    await delay(2000);
    const status = await statusRegister();
    await redetect(form);
    const afterOff = driveLabels(form);
    note(`power off: status register ${hex(status, 2)}, labels ${JSON.stringify(afterOff)}`);
    recordTiming('kitPowerOff', { status: hex(status, 2), labels: afterOff });
    const gone = !driveIdentified(form) || status === 0xff || status === 0x7f;
    expect(
      gone,
      `after power off the drive should stop answering; observed status register ${hex(status, 2)} and labels ${JSON.stringify(afterOff)}`,
    ).toBe(true);

    expect(await kit.PowerOnViaComDevice(), 'PowerOnViaComDevice').toBe(1);
    const took = await waitForDrive(form, DRIVE_BACK_MS);
    note(`power on: drive identified again after ${took ?? `more than ${DRIVE_BACK_MS}`} ms`);
    recordTiming('kitPowerOnToIdentifiedMs', took);
    expect(took, `the drive was not identified within ${DRIVE_BACK_MS / 1000} s of power on`).not.toBeNull();
    expect(driveLabels(form)).toBe(before);
  });

  // What the PLDS DG-16D2S (Lite-On slim, rev 0251) did, measured 2026-12-12 with no disc: it supports neither
  // MECHANISM STATUS nor GET EVENT STATUS NOTIFICATION, and reports "medium not present" as 3A/00 whether the
  // tray is open or closed, so TEST UNIT READY can't tell the tray's position. What it does show: after each
  // tray command one 05/81/00 (illegal request, vendor ASC), and after a close "becoming ready" (02/04/01) for
  // about 3 s while it checks for a disc, then 3A/00 (or ready, with a disc). That disc check is the proof:
  // only a tray that was open and then closed makes it.
  it('open tray then close tray: the drive checks for a disc after the close (becoming ready)', async () => {
    // A power cycle (the previous test) leaves a unit attention (06/29/00) for the first command: clear it.
    let first = await testUnitReady(form);
    for (let i = 0; i < 5 && first.key === 6; i++) first = await testUnitReady(form);
    note(`before the tray: ${describeSense(first)}`);

    const poll = async (label: string, ms: number, stop?: (s: Sense) => boolean): Promise<Sense[]> => {
      const seen: Sense[] = [];
      const start = performance.now();
      while (performance.now() - start < ms) {
        await delay(1000);
        const s = await testUnitReady(form);
        seen.push(s);
        note(`${label} +${Math.round((performance.now() - start) / 1000)}s: ${describeSense(s)}`);
        if (stop?.(s)) break;
      }
      return seen;
    };
    const becomingReady = (s: Sense) => s.key === 2 && s.asc === 0x04 && s.ascq === 0x01;

    expect(await kit.OpenTrayViaComDevice(), 'OpenTrayViaComDevice').toBe(1);
    const opened = await poll('tray open', 6000);
    recordTiming('kitTrayOpen', opened.map(describeSense));

    expect(await kit.CloseTrayViaComDevice(), 'CloseTrayViaComDevice').toBe(1);
    // Until the disc check has come and gone: "becoming ready" seen, then anything else.
    let checked = false;
    const closed = await poll('tray close', 20_000, (s) => {
      if (becomingReady(s)) checked = true;
      return checked && !becomingReady(s);
    });
    recordTiming('kitTrayClose', closed.map(describeSense));

    const last = opened[opened.length - 1];
    expect(last?.notReady, `after open tray: ${last ? describeSense(last) : 'nothing'}`).toBe(true);
    expect(
      closed.some(becomingReady),
      `after close tray the drive never reported "becoming ready" (02/04/01): ${closed.map(describeSense).join('; ')}`,
    ).toBe(true);
  });
});
