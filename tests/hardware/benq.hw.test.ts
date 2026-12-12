// @vitest-environment happy-dom
//
// Hardware test, read-only: a BenQ VAD6038 through Form1 as the user would use it (phase 5). It runs only when
// asked (JF_HW_BENQ=1), with the X360USB PRO (11D4:8333), a CK3i (11D4:8339) and the drive attached.
//
// The CK3i controls the drive's power, as the user's setup does: the test turns Kit Functions on (which switches
// the drive on) and waits for the drive; at the end it power-cycles the drive with the CK3i, whatever happened
// before, so a drive left in vendor mode (or half unlocked) is back to normal. It doesn't move the tray.
//
// The steps: detection; the Benq button (the unlock: 49 magic key blocks, then the vendor intro, status 0x73, and
// the flash ID); MTK Flash 32's Read (the dump, loaded as the Source); a second read, compared with the first; the
// outro, after which the drive is identified again. Nothing is erased or written: no working folder is set (so the
// unlock doesn't go on to AutoFlashBenq), no Target is loaded, and AutoFlashBenq, EraseSpi73FlashChip and
// WriteSpi73FlashChip are replaced by stubs that only count; the test fails if any was called.
//
// The drive key is never printed: the logs written to the log folder have every hex dump and key-like string
// redacted, and timings.json has the dump's MD5, not its bytes. The dump itself is left in the log folder as
// BENQ-OFW.bin (outside the repository), a backup of the drive's firmware.
//
// JF_HW_SIM=1 runs the same steps on the simulator (src/usb/sim, the `benq` profile and a CK3i).

import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { cString } from '../../src/firmware/slot';
import { DialogResult, MessageBoxButtons } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import { setUsbBackend } from '../../src/usb/device';
import { createMockBackend } from '../../src/usb/sim';
import { resetUsbState, stubMessageBoxes } from '../app/helpers';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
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

const sim = process.env['JF_HW_SIM'] === '1';
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const requested = process.env['JF_HW_BENQ'] === '1';
const skipReason = sim
  ? null
  : !requested
    ? 'set JF_HW_BENQ=1 to run it (a BenQ VAD6038 on the X360USB PRO, its power on a CK3i)'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : null;
const title = titleWithSkip(
  sim
    ? 'BenQ on the SIMULATOR'
    : 'BenQ VAD6038: unlock, flash ID, read twice, outro, power cycle (read-only; the CK3i powers the drive)',
  skipReason,
);

/** Measured 2026-12-12 on the DG-16D2S: back 1.1 s after a short power cycle, but over 30 s after hours off. */
const DRIVE_BACK_MS = 90_000;

/** Hex dumps (8 or more bytes in a row) and key-like strings, replaced: the log keeps its words only. */
function redact(text: string): string {
  return text
    .replace(/\b[0-9A-Fa-f]{32}\b/g, '<32 hex digits redacted>')
    .replace(/(?:\b[0-9A-Fa-f]{2}\b[ \t-]*){8,}/g, '<hex redacted> ');
}

/** Waits for the operations queued so far (a handler that queues returns before its work is done). */
async function settle(form: Form1): Promise<void> {
  await form.runOperation(async () => {});
}

interface BenqForm {
  form: Form1;
  stop(): Promise<void>;
}

async function startSimulatedForm(): Promise<BenqForm> {
  localStorage.clear();
  resetUsbState();
  stubMessageBoxes();
  setUsbBackend(createMockBackend(new URLSearchParams('mock=benq&kit=ck3i')).backend);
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
  let hw: BenqForm;
  let form: Form1;
  const boxes: { caption: string; text: string }[] = [];
  const forbidden = { AutoFlashBenq: 0, EraseSpi73FlashChip: 0, WriteSpi73FlashChip: 0 };
  let safeToGoOn = true;
  let logStart = 0;
  let firstDump: Uint8Array | null = null;

  const log = (): string => form.logTextBox.Text;
  const stepLog = (): string => log().slice(logStart);
  const has = (text: string): boolean => stepLog().includes(text);
  const noWrites = (): void => {
    expect(forbidden, 'no erase, write or auto-flash was called').toEqual({
      AutoFlashBenq: 0,
      EraseSpi73FlashChip: 0,
      WriteSpi73FlashChip: 0,
    });
  };
  // Every detection call, its result and its time from the start, and anything sent to the console's error and
  // warning streams: what the drive did when a step's log doesn't say.
  const trace: string[] = [];
  const t0 = performance.now();
  const at = (): string => (performance.now() - t0).toFixed(0).padStart(7) + ' ms';
  function saveLogs(): void {
    writeLog('benq', redact(log()));
    writeLog('benq-boxes', redact(boxes.map((b) => `[${b.caption}]\n${b.text}\n`).join('\n')));
    writeLog('benq-trace', redact(trace.join('\n')));
  }
  /** Records each call of Form1's method `name` (its result and how long it took) in the trace. */
  function traced(name: string): void {
    const methods = form as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const original = methods[name]!.bind(form);
    vi.spyOn(methods, name).mockImplementation(async (...args: unknown[]) => {
      const start = performance.now();
      trace.push(`${at()}  ${name} start (isFormReady ${String(form.isFormReady)})`);
      try {
        const result = await original(...args);
        trace.push(`${at()}  ${name} -> ${String(result)} (${(performance.now() - start).toFixed(0)} ms)`);
        return result;
      } catch (error) {
        trace.push(`${at()}  ${name} THREW ${String(error)}`);
        throw error;
      }
    });
  }
  function step(name: string, fn: () => Promise<void>, timeout: number, always = false) {
    it(
      name,
      async (ctx) => {
        if (!safeToGoOn && !always) ctx.skip();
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
    // A question is answered No: the one expected is the Source's "auto-load Benq LT-Plus ?" after the dump is
    // loaded (no working folder), which No leaves alone.
    vi.spyOn(MessageBox, 'Show').mockImplementation(
      (text: string, caption?: string, buttons?: MessageBoxButtons) => {
        boxes.push({ caption: caption ?? '', text });
        const question = buttons === MessageBoxButtons.YesNo || buttons === MessageBoxButtons.YesNoCancel;
        return Promise.resolve(question ? DialogResult.No : DialogResult.OK);
      },
    );
    // The only ways from these steps to the drive's flash: never reach it here.
    vi.spyOn(form, 'AutoFlashBenq').mockImplementation(() => {
      forbidden.AutoFlashBenq++;
      return Promise.resolve();
    });
    vi.spyOn(form, 'EraseSpi73FlashChip').mockImplementation(() => {
      forbidden.EraseSpi73FlashChip++;
      return Promise.resolve(0);
    });
    vi.spyOn(form, 'WriteSpi73FlashChip').mockImplementation(() => {
      forbidden.WriteSpi73FlashChip++;
      return Promise.resolve(1);
    });
    for (const name of [
      'IdentifySelectedDrive',
      'DetectAtaHardDisk',
      'DetectDriveMake',
      'DetectHitachiAndCheckKeyDb',
      'DetectHitachi78Or79',
      'DetectSamsungAndCheckKeyDb',
      'DetectBenqDrive',
      'DetectSlimDG16D4S',
      'DetectSlimDG16D5S',
      'DetectLiteOnDrive',
      'SendPhatVendorIntro',
      'ReadSpi73FlashId',
    ])
      traced(name);
    for (const level of ['error', 'warn'] as const) {
      const original = console[level].bind(console);
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        trace.push(
          `${at()}  console.${level}: ${args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ')}`,
        );
        original(...args);
      });
    }
    // Kit Functions on and the CK3i selected: the drive is switched on.
    trace.push(`${at()}  Kit Functions on, the CK3i selected`);
    await selectCk3i(form);
    trace.push(`${at()}  waiting for the drive`);
    const ms = await waitForDrive(form, DRIVE_BACK_MS);
    recordTiming('benq.driveIdentifiedMs', ms);
  }, DRIVE_BACK_MS + 30_000);

  afterAll(async () => {
    if (form) saveLogs();
    await hw?.stop();
  });

  step(
    'the drive is a BenQ; no working folder and no Target',
    async () => {
      writeLog('benq-drive-before', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      // The detection that found the drive (startup, or the wait for it) named the make.
      expect(log().includes('Drive is Benq.. '), '"Drive is Benq.. " in the log so far').toBe(true);
      // One more, as the unlock's own IdentifySelectedDrive will be: recorded, not required (the trace says what
      // it did; on 2026-12-12 one logged no make at all).
      trace.push(`${at()}  -- step 1: IdentifySelectedDrive again`);
      await form.runOperation(() => form.IdentifySelectedDrive());
      recordTiming('benq.secondDetectionNamedBenq', has('Drive is Benq.. '));
      recordTiming('benq.labels', driveLabels(form));
      expect(form.hasBackupFolder, 'no working folder').toBe(false);
      expect(form.slotPointers[1]?.type ?? 0, 'no Target').toBe(0);
    },
    30_000,
  );

  step(
    'the Benq button unlocks the drive: status 0x73 and the flash identified',
    async () => {
      const start = performance.now();
      trace.push(`${at()}  -- step 2: the Benq button`);
      await form.benqUnlockButton_Click();
      await settle(form);
      recordTiming('benq.unlockMs', Math.round(performance.now() - start));
      recordTiming(
        'benq.unlockBoxes',
        boxes.map((b) => b.caption + ': ' + b.text.replace(/\s+/g, ' ')),
      );
      noWrites();
      expect(boxes, 'no box (no drive, vendor mode, a refused block)').toEqual([]);
      expect(has('Sending Magic Keys to Drive on port'), 'the keys were sent').toBe(true);
      expect(has('\r\nDone!\r\n'), 'all 49 blocks taken').toBe(true);
      expect(has('Vendor Intro Failed'), 'no "Vendor Intro Failed"').toBe(false);
      expect(has('Requesting Device ID'), 'the intro got 0x73').toBe(true);
      recordTiming('benq.flash', {
        vendor: form.flashVendorIdLabel.Text,
        device: form.flashDeviceIdLabel.Text,
        name: form.flashNameLabel.Text,
        size: form.flashSizeLabel.Text,
        type: form.flashTypeLabel.Text,
      });
      expect(form.flashNameLabel.Text, 'a flash chip JungleFlasher knows').not.toBe('Unknown type');
      let status = 0;
      await form.runOperation(async () => {
        status = await form.GetPortStatus();
      });
      expect(status, 'status 0x73').toBe(0x73);
    },
    60_000,
  );

  step(
    "MTK Flash 32's Read dumps the flash and loads it as a BenQ Source",
    async () => {
      const start = performance.now();
      await form.mtkReadFlashButton_Click();
      await settle(form);
      recordTiming('benq.readMs', Math.round(performance.now() - start));
      noWrites();
      expect(has('Serial flash found with Status 0x73'), 'the read started').toBe(true);
      expect(has('Aborted by User!'), 'not aborted').toBe(false);
      expect(has('Reading Bank 3: ................'), 'all four banks read').toBe(true);
      const dump = form.slotData[2]!.image.slice(0, 0x40000);
      firstDump = dump;
      writeFileSync(join(logFolderPath(), 'BENQ-OFW.bin'), dump);
      const source = form.slotPointers[0]!;
      recordTiming('benq.dump', {
        md5: getHashFromBuffer(dump, dump.length),
        type: source.type,
        subtype: source.subtype,
        osig: cString(source.osig),
        version: cString(source.firmwareVersion).trimEnd(),
        keyOffset: '0x' + source.keyOffset.toString(16),
        blank: dump.every((b) => b === 0xff),
      });
      expect(
        dump.every((b) => b === 0xff),
        'the dump is not blank',
      ).toBe(false);
      expect(source.type, `the Source parsed as a BenQ (log: ${redact(stepLog()).slice(-400)})`).toBe(3);
    },
    300_000,
  );

  step(
    'a second read gives the same bytes',
    async () => {
      const start = performance.now();
      let result = -1;
      await form.runOperation(async () => {
        result = await form.ReadSpi73FlashChip();
      });
      recordTiming('benq.secondReadMs', Math.round(performance.now() - start));
      expect(result, 'the read completed').toBe(0);
      const second = form.slotData[2]!.image.slice(0, 0x40000);
      let differ = 0;
      for (let i = 0; i < second.length; i++) if (second[i] !== firstDump![i]) differ++;
      recordTiming('benq.secondReadDifferingBytes', differ);
      expect(differ, 'bytes that differ between the two reads').toBe(0);
      noWrites();
    },
    300_000,
  );

  step(
    'the outro takes the drive out of vendor mode and it is identified again',
    async () => {
      await form.mtkOutroButton_Click();
      await settle(form);
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('benq.identifiedAfterOutroMs', ms);
      writeLog('benq-drive-after', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      noWrites();
    },
    DRIVE_BACK_MS + 30_000,
  );

  step(
    'the CK3i power-cycles the drive and it comes back (run whatever happened before)',
    async () => {
      await form.runOperation(() => form.PowerCycleViaComDevice());
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('benq.identifiedAfterPowerCycleMs', ms);
      writeLog('benq-drive-end', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      noWrites();
    },
    DRIVE_BACK_MS + 30_000,
    true,
  );
});
