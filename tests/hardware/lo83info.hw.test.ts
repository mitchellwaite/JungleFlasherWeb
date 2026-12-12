// @vitest-environment happy-dom
//
// Hardware test, read-only: DVDKey 32's LO83info on a Lite-On phat with stock 83850C (v1) firmware, through Form1
// as the user would use it. It runs only when asked (JF_HW_LO83=1), with the X360USB PRO (11D4:8333), a CK3i
// (11D4:8339, Kit Functions: the half-open tray and the tray moves) and the drive attached.
//
// LO83info reads; it erases and writes nothing. Its one path to a write is the original's ending: with a working
// folder set and a Target whose key verifies on the drive, it goes on to the Lite-On Erase. This test sets no
// working folder (so the files LO83info saves go to save dialogs, which a test cancels), loads no Target, and
// replaces SendLiteOnErase with a stub that only counts, so that ending can't reach the drive; the test fails if
// the stub was called.
//
// The pass criterion is the app's own: the key LO83info extracts passes VerifyDriveKey on the drive ("Extracted
// drive key Passed Verification !"). The key and the LO83info data are never printed: the log written to the log
// folder has every hex dump and key-like string redacted, and Key.bin (the key, JungleFlasher's 16-byte format) is
// left in the log folder, outside the repository. At the end the CK3i power-cycles the drive and the test waits
// for it, so the drive is left as it was found.
//
// JF_HW_HALFTRAY=<ms> sets Half Tray Delay (the CK3i box's menu; the original's default is 250) and closes the
// tray with the CK3i first, so LO83info's half tray starts from a closed tray as the original expects. Measured
// 2026-12-12 on the user's DG-16D2S (half-tray.hw.test.ts): at 250 ms its tray never moved before the power cut,
// at 500 ms it stopped part open. The A8 and FD commands are timed (lo83info-timeline.log).
//
// JF_HW_SIM=1 runs the same steps on the simulator (src/usb/sim, a simulated 83850C phat and CK3i).

import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { DialogResult, MessageBoxButtons } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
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
  logFolderPath,
  recordTiming,
  selectCk3i,
  startHardwareForm,
  titleWithSkip,
  waitForDrive,
  writeLog,
} from './support';

/** The simulator's 83850C v1 phat (src/usb/sim/profiles.ts). */
const SIM_PROFILE = 'liteon-phat-83850c';

const sim = process.env['JF_HW_SIM'] === '1';
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const requested = process.env['JF_HW_LO83'] === '1';
const halfTrayDelay = /^\d+$/.test(process.env['JF_HW_HALFTRAY'] ?? '')
  ? process.env['JF_HW_HALFTRAY']!
  : null;
const skipReason = sim
  ? null
  : !requested
    ? 'set JF_HW_LO83=1 to run it (a Lite-On phat with stock 83850C v1 firmware, and a CK3i)'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : null;
const title = titleWithSkip(
  sim ? 'LO83info on the SIMULATOR' : 'Lite-On phat 83850C: LO83info (read-only)',
  skipReason,
);

/** Measured 2026-12-12: the drive is back 1.1 s after a short power cycle, but over 30 s after hours off. */
const DRIVE_BACK_MS = 90_000;
/** Long enough for the tray to close all the way (the drive can't tell). */
const TRAY_CLOSE_MS = 4000;

/** Hex dumps (8 or more bytes in a row) and key-like strings, replaced: the log keeps its words only. */
function redact(text: string): string {
  return text
    .replace(/\b[0-9A-Fa-f]{32}\b/g, '<32 hex digits redacted>')
    .replace(/(?:\b[0-9A-Fa-f]{2}\b[ \t-]*){8,}/g, '<hex redacted> ');
}

/** A Form1 method by the original's name. */
function call(form: Form1, name: string, ...args: unknown[]): Promise<unknown> {
  const fn = (form as unknown as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`Form1.${name} doesn't exist yet.`);
  return Promise.resolve((fn as (...a: unknown[]) => unknown).apply(form, args));
}

/** Waits for the operations queued so far (a handler that queues returns before its work is done). */
async function settle(form: Form1): Promise<void> {
  await form.runOperation(async () => {});
}

interface Lo83Form {
  form: Form1;
  stop(): Promise<void>;
}

/** The page's startup on the simulator: the 83850C phat and a CK3i. */
async function startSimulatedForm(): Promise<Lo83Form> {
  localStorage.clear();
  resetUsbState();
  stubMessageBoxes();
  setUsbBackend(createMockBackend(new URLSearchParams(`mock=${SIM_PROFILE}&kit=ck3i`)).backend);
  const form = new Form1();
  await form.Form1_Load();
  return {
    form,
    async stop() {
      await form.runOperation(async () => {
        await form.CloseX360UsbPro();
      });
      setUsbBackend(null);
    },
  };
}

describe.skipIf(skipReason !== null)(title, () => {
  let hw: Lo83Form;
  let form: Form1;
  const boxes: { caption: string; text: string }[] = [];
  let eraseCalls = 0;
  let failedEchoes = 0;
  const timeline: string[] = [];
  let t0 = performance.now();
  const at = (): string => (performance.now() - t0).toFixed(1).padStart(9) + ' ms';
  let safeToGoOn = true;
  let logStart = 0;

  const log = (): string => form.logTextBox.Text;
  const stepLog = (): string => log().slice(logStart);
  const has = (text: string): boolean => stepLog().includes(text);
  function saveLogs(): void {
    writeLog('lo83info', redact(log()));
    writeLog('lo83info-timeline', timeline.join('\n'));
    writeLog('lo83info-boxes', redact(boxes.map((b) => `[${b.caption}]\n${b.text}\n`).join('\n')));
  }
  function step(name: string, fn: () => Promise<void>, timeout: number) {
    it(
      name,
      async (ctx) => {
        if (!safeToGoOn) ctx.skip();
        logStart = log().length;
        safeToGoOn = false;
        try {
          await fn();
          safeToGoOn = true;
        } finally {
          saveLogs();
        }
      },
      timeout,
    );
  }

  beforeAll(async () => {
    hw = sim ? await startSimulatedForm() : await startHardwareForm();
    form = hw.form;
    // LO83info's own boxes are OK-only. A question is answered No: the one expected is the Source's "auto-load
    // Lite-On LT-Plus ?" when the Dummy.bin is loaded (no working folder), which No leaves alone.
    vi.spyOn(MessageBox, 'Show').mockImplementation(
      (text: string, caption?: string, buttons?: MessageBoxButtons) => {
        boxes.push({ caption: caption ?? '', text });
        const question = buttons === MessageBoxButtons.YesNo || buttons === MessageBoxButtons.YesNoCancel;
        return Promise.resolve(question ? DialogResult.No : DialogResult.OK);
      },
    );
    // The original's only way from LO83info to a write: never reaches the drive here.
    vi.spyOn(form, 'SendLiteOnErase').mockImplementation(() => {
      eraseCalls++;
      return Promise.resolve();
    });
    // When the kit's calls and the adapter's A8 (9) and FD (10) commands went out, from the click.
    const timed = ['HalfTrayViaComDevice', 'CloseTrayViaComDevice', 'OpenTrayViaComDevice'] as const;
    for (const name of timed) {
      const original = form[name].bind(form);
      vi.spyOn(form, name).mockImplementation(async () => {
        timeline.push(`${at()}  ${name} start`);
        const result = await original();
        timeline.push(`${at()}  ${name} done`);
        return result;
      });
    }
    const send = form.SendX360UsbCommand.bind(form);
    const counts = new Map<number, number>();
    vi.spyOn(form, 'SendX360UsbCommand').mockImplementation(async (command: number) => {
      const n = (counts.get(command) ?? 0) + 1;
      counts.set(command, n);
      const result = await send(command);
      if (command === 9 || command === 10) {
        const last = (command === 9 && n === 0x300) || (command === 10 && n === 0x100);
        if (n === 1 || last)
          timeline.push(`${at()}  command ${command} #${n} ${result === 1 ? 'echoed' : 'NOT echoed'}`);
        if (result !== 1) failedEchoes++;
      }
      return result;
    });
    await selectCk3i(form);
    const ms = await waitForDrive(form, DRIVE_BACK_MS);
    recordTiming('lo83info.driveIdentifiedMs', ms);
  }, DRIVE_BACK_MS + 30_000);

  afterAll(async () => {
    if (form) saveLogs();
    await hw?.stop();
  });

  step(
    'the drive is a Lite-On phat (DG-16D2S); no working folder and no Target',
    async () => {
      writeLog('lo83info-drive-before', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(form.keyDriveModelLabel.Text, `drive labels: ${driveLabels(form)}`).toMatch(/DG-16D2S/);
      expect(form.hasBackupFolder, 'no working folder').toBe(false);
      expect(form.slotPointers[1]?.type ?? 0, 'no Target').toBe(0);
    },
    10_000,
  );

  step(
    'DVDKey 32: LO83info extracts the key and it passes verification on the drive',
    async () => {
      form.mainTabControl.SelectedTab = form.DVDKey32;
      if (halfTrayDelay !== null) {
        const key = Registry.CurrentUser.CreateSubKey('JungleFlasher');
        key.SetValue('HalfTrayDelay', halfTrayDelay);
        key.Close();
        recordTiming('lo83info.halfTrayDelay', Number(halfTrayDelay));
        t0 = performance.now();
        timeline.push('-- Close (the CK3i box), then ' + TRAY_CLOSE_MS + ' ms');
        await form.ck3iCloseTrayButton_Click();
        await delay(TRAY_CLOSE_MS);
      }
      t0 = performance.now();
      timeline.push('-- LO83info clicked');
      const start = performance.now();
      await call(form, 'lo83InfoButton_Click');
      await settle(form);
      recordTiming('lo83info.ms', Math.round(performance.now() - start));
      recordTiming(
        'lo83info.boxes',
        boxes.map((b) => b.caption + ': ' + b.text.replace(/\s+/g, ' ')),
      );
      recordTiming('lo83info.failedEchoes', failedEchoes);
      expect(eraseCalls, 'SendLiteOnErase was never called').toBe(0);
      expect(has('Sending LO83info request to I/O port'), 'the request was sent').toBe(true);
      expect(has('LO83info extraction Failed!'), 'no "LO83info extraction Failed!"').toBe(false);
      expect(has('LO83info extraction aborted!'), 'no "LO83info extraction aborted!"').toBe(false);
      expect(has('Extracted drive key failed Verification !'), 'no failed verification').toBe(false);
      expect(has('Extracted drive key Passed Verification !'), 'the key passed verification').toBe(true);
      expect(form.driveKeyStatusLabel.Text, 'the key status label').toBe('Good');
      writeFileSync(join(logFolderPath(), 'Key.bin'), form.slotPointers[2]!.key.slice(0, 16));
      // The INQUIRY's first 8 bytes (no key in them): byte 3 is 0x32 in JungleFlasher's tables and the simulator.
      recordTiming(
        'lo83info.inquiryHead',
        [...form.slotPointers[2]!.inquiry.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join(' '),
      );
    },
    300_000,
  );

  step(
    'the CK3i power-cycles the drive and it comes back',
    async () => {
      await form.runOperation(() => form.PowerCycleViaComDevice());
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('lo83info.identifiedAfterPowerCycleMs', ms);
      writeLog('lo83info-drive-after', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(eraseCalls, 'SendLiteOnErase was never called').toBe(0);
    },
    DRIVE_BACK_MS + 30_000,
  );
});
