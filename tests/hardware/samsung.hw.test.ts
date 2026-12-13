// @vitest-environment happy-dom
//
// Hardware test, read-only: a Samsung TS-H943 (phase 6) through Form1 as the user would use it. It runs only when
// asked (JF_HW_SAMSUNG=1), with the X360USB PRO (11D4:8333), a CK3i (11D4:8339) and the drive (or a bare PCB)
// attached.
//
// The CK3i controls the drive's power: the test turns Kit Functions on (which switches the drive on), and at the end
// power-cycles it with the CK3i whatever happened before, so a drive left in vendor mode is back to normal. It
// doesn't move the tray.
//
// A PCB with blank flash has no firmware to answer detection: only its boot ROM runs, and that takes the vendor
// intro at once. So the test waits a while for the drive to be identified and records what it found, without
// requiring it:
// - Not identified (blank flash, the user's expectation for their PCB): MTK Flash 32's Intro button puts it in
//   vendor mode, status 0x70, and identifies the flash chip.
// - Identified as a Samsung (its firmware runs): the way into vendor mode is the Sammy unlock, whose stages 2 and
//   3 write the drive's key back to its key sector (one more key record). That is a write, so it runs only with
//   JF_HW_SAMSUNG_UNLOCK=1; without it the remaining steps are skipped but the last power cycle.
// Then MTK Flash 32's Read (the dump, loaded as the Source), a second read compared with the first, and the
// outro.
//
// Nothing is erased or written: no working folder is set (so the unlock doesn't go on to AutoFlashSamsung), no
// Target is loaded, and AutoFlashSamsung, EraseParallelFlashChip, EraseParallelFlashBank, WriteParallelFlashChip,
// WriteDriveKeyDefault and the adapter's write packet (UsbWriteParallelFlashBytes) are replaced by stubs that only
// count. WriteParallelFlashByte, the command cycles the flash ID needs, passes on only the ID's bytes (AA, 55, 90
// and F0): an erase or program byte (80, A0, 10, 30, or any other) is counted and not sent. The test fails if
// anything was counted.
//
// The drive key is never printed: the logs written to the log folder have every hex dump and key-like string
// redacted, and timings.json has the dump's MD5, not its bytes. The dump itself is left in the log folder as
// SAM-OFW.bin (outside the repository).
//
// JF_HW_SIM=1 runs the same steps on the simulator (src/usb/sim and a CK3i): the `samsung-blank` profile, or
// JF_HW_SAMSUNG_PROFILE=samsung for a drive whose firmware runs.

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
const simProfile = process.env['JF_HW_SAMSUNG_PROFILE'] ?? 'samsung-blank';
const unlockAllowed = process.env['JF_HW_SAMSUNG_UNLOCK'] === '1';
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const requested = process.env['JF_HW_SAMSUNG'] === '1';
const skipReason = sim
  ? null
  : !requested
    ? 'set JF_HW_SAMSUNG=1 to run it (a Samsung TS-H943 or its PCB on the X360USB PRO, its power on a CK3i)'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : null;
const title = titleWithSkip(
  sim
    ? `Samsung on the SIMULATOR (${simProfile})`
    : 'Samsung TS-H943: vendor mode, flash ID, read twice, outro, power cycle (read-only; the CK3i powers the drive)',
  skipReason,
);

/** How long to wait for the firmware to answer detection: a drive whose firmware runs, or a blank PCB. */
const FIRMWARE_WAIT_MS = 30_000;

/** The bytes the flash ID's command cycles write (ReadParallelFlashId): the only ones let through. */
const ID_BYTES = new Set([0xaa, 0x55, 0x90, 0xf0]);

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

interface SamsungForm {
  form: Form1;
  stop(): Promise<void>;
}

async function startSimulatedForm(): Promise<SamsungForm> {
  localStorage.clear();
  resetUsbState();
  stubMessageBoxes();
  setUsbBackend(createMockBackend(new URLSearchParams(`mock=${simProfile}&kit=ck3i`)).backend);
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
  let hw: SamsungForm;
  let form: Form1;
  const boxes: { caption: string; text: string }[] = [];
  const forbidden: Record<string, number> = {
    AutoFlashSamsung: 0,
    EraseParallelFlashChip: 0,
    EraseParallelFlashBank: 0,
    WriteParallelFlashChip: 0,
    WriteDriveKeyDefault: 0,
    UsbWriteParallelFlashBytes: 0,
    'WriteParallelFlashByte (not an ID byte)': 0,
  };
  const noneForbidden = { ...forbidden };
  let safeToGoOn = true;
  let logStart = 0;
  let firmwareRuns = false;
  let firstDump: Uint8Array | null = null;

  const log = (): string => form.logTextBox.Text;
  const stepLog = (): string => log().slice(logStart);
  const has = (text: string): boolean => stepLog().includes(text);
  const noWrites = (): void => {
    expect(forbidden, 'no erase, write or auto-flash was called').toEqual(noneForbidden);
  };
  // Every detection and vendor call, its result and its time from the start, and anything sent to the console's
  // error and warning streams: what the drive did when a step's log doesn't say.
  const trace: string[] = [];
  const t0 = performance.now();
  const at = (): string => (performance.now() - t0).toFixed(0).padStart(7) + ' ms';
  function saveLogs(): void {
    writeLog('samsung', redact(log()));
    writeLog('samsung-boxes', redact(boxes.map((b) => `[${b.caption}]\n${b.text}\n`).join('\n')));
    writeLog('samsung-trace', redact(trace.join('\n')));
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
  /** Replaces Form1's method `name` with a stub that counts the call and returns `result`. */
  function forbid(name: string, result: unknown): void {
    const methods = form as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    vi.spyOn(methods, name).mockImplementation(() => {
      forbidden[name] = (forbidden[name] ?? 0) + 1;
      trace.push(`${at()}  FORBIDDEN ${name} (stubbed, not run)`);
      return Promise.resolve(result);
    });
  }
  function step(
    name: string,
    fn: (ctx: { skip(note?: string): void }) => Promise<void>,
    timeout: number,
    always = false,
  ) {
    it(
      name,
      async (ctx) => {
        if (!safeToGoOn && !always) ctx.skip();
        logStart = log().length;
        safeToGoOn = false;
        try {
          await fn(ctx);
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
    // A question is answered No, but the Sammy unlock's own prompt (no working folder) when the unlock is allowed:
    // the others expected are the Source's "auto-load Samsung LT-Plus ?" after the dump is loaded, which No leaves
    // alone.
    vi.spyOn(MessageBox, 'Show').mockImplementation(
      (text: string, caption?: string, buttons?: MessageBoxButtons) => {
        boxes.push({ caption: caption ?? '', text });
        const question = buttons === MessageBoxButtons.YesNo || buttons === MessageBoxButtons.YesNoCancel;
        if (question && caption === 'Sammy-Un-Lock' && unlockAllowed)
          return Promise.resolve(DialogResult.Yes);
        return Promise.resolve(question ? DialogResult.No : DialogResult.OK);
      },
    );
    // The ways from these steps to the drive's flash: never reach it here.
    forbid('AutoFlashSamsung', undefined);
    forbid('EraseParallelFlashChip', undefined);
    forbid('EraseParallelFlashBank', undefined);
    forbid('WriteParallelFlashChip', 1);
    forbid('WriteDriveKeyDefault', undefined);
    forbid('UsbWriteParallelFlashBytes', 0);
    const writeByte = form.WriteParallelFlashByte.bind(form);
    vi.spyOn(form, 'WriteParallelFlashByte').mockImplementation(
      (port: number, device: number, ready: number, addr: number, data: number) => {
        if (!ID_BYTES.has(data & 0xff)) {
          forbidden['WriteParallelFlashByte (not an ID byte)']!++;
          trace.push(`${at()}  FORBIDDEN WriteParallelFlashByte 0x${(data & 0xff).toString(16)} (not sent)`);
          return Promise.resolve(1);
        }
        return writeByte(port, device, ready, addr, data);
      },
    );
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
      'ReadParallelFlashId',
      'GetPortStatus',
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
    trace.push(`${at()}  waiting for the drive (up to ${FIRMWARE_WAIT_MS} ms; a blank PCB never answers)`);
    const ms = await waitForDrive(form, FIRMWARE_WAIT_MS);
    recordTiming('samsung.driveIdentifiedMs', ms);
  }, FIRMWARE_WAIT_MS + 60_000);

  afterAll(async () => {
    if (form) saveLogs();
    await hw?.stop();
  });

  step(
    'what the drive is: a Samsung whose firmware runs, or nothing answering (blank flash)',
    async () => {
      writeLog('samsung-drive-before', driveLabels(form));
      firmwareRuns = driveIdentified(form) && log().includes('Drive is Samsung.. ');
      recordTiming('samsung.labels', driveLabels(form));
      recordTiming('samsung.firmwareRuns', firmwareRuns);
      recordTiming('samsung.identifiedAs', driveIdentified(form) ? form.keyDriveVendorLabel.Text : null);
      expect(form.hasBackupFolder, 'no working folder').toBe(false);
      expect(form.slotPointers[1]?.type ?? 0, 'no Target').toBe(0);
      // A drive identified as something else is not this test's drive.
      if (driveIdentified(form))
        expect(firmwareRuns, `a Samsung, not ${driveLabels(form)} (log: ${redact(log()).slice(-300)})`).toBe(
          true,
        );
    },
    30_000,
  );

  step(
    'vendor mode: the Intro button (blank flash) or the Sammy unlock (firmware runs), status 0x70, the flash ID',
    async (ctx) => {
      const start = performance.now();
      if (firmwareRuns) {
        if (!unlockAllowed) {
          recordTiming(
            'samsung.vendorMode',
            'skipped: the firmware runs, and the unlock writes a key record',
          );
          safeToGoOn = false;
          ctx.skip(
            'the firmware runs: the Sammy unlock writes a key record; set JF_HW_SAMSUNG_UNLOCK=1 to allow it',
          );
          return;
        }
        trace.push(`${at()}  -- step 2: the Sammy button`);
        await form.samsungUnlockButton_Click();
      } else {
        trace.push(`${at()}  -- step 2: the Intro button`);
        await form.mtkIntroButton_Click();
      }
      await settle(form);
      recordTiming('samsung.vendorModeMs', Math.round(performance.now() - start));
      recordTiming(
        'samsung.vendorModeBoxes',
        boxes.map((b) => b.caption + ': ' + b.text.replace(/\s+/g, ' ')),
      );
      noWrites();
      recordTiming('samsung.flash', {
        vendor: form.flashVendorIdLabel.Text,
        device: form.flashDeviceIdLabel.Text,
        name: form.flashNameLabel.Text,
        size: form.flashSizeLabel.Text,
        type: form.flashTypeLabel.Text,
      });
      let status = 0;
      await form.runOperation(async () => {
        status = await form.GetPortStatus();
      });
      recordTiming('samsung.status', '0x' + status.toString(16));
      expect(status, `status 0x70 (log: ${redact(stepLog()).slice(-400)})`).toBe(0x70);
      expect(form.flashNameLabel.Text, 'a flash chip JungleFlasher knows').not.toBe('Unknown type');
    },
    120_000,
  );

  step(
    "MTK Flash 32's Read dumps the flash",
    async () => {
      const start = performance.now();
      await form.mtkReadFlashButton_Click();
      await settle(form);
      recordTiming('samsung.readMs', Math.round(performance.now() - start));
      noWrites();
      expect(has('Parallel flash found with Status 0x70'), 'the read started').toBe(true);
      expect(has('Aborted by User!'), 'not aborted').toBe(false);
      expect(has('Read Failed!'), 'no failed page').toBe(false);
      expect(has('Reading Bank 3: ................'), 'all four banks read').toBe(true);
      const dump = form.slotData[2]!.image.slice(0, 0x40000);
      firstDump = dump;
      writeFileSync(join(logFolderPath(), 'SAM-OFW.bin'), dump);
      const source = form.slotPointers[0]!;
      let ff = 0;
      for (const b of dump) if (b === 0xff) ff++;
      recordTiming('samsung.dump', {
        md5: getHashFromBuffer(dump, dump.length),
        blank: ff === dump.length,
        bytesNotFF: dump.length - ff,
        type: source.type,
        subtype: source.subtype,
        osig: cString(source.osig),
        version: cString(source.firmwareVersion).trimEnd(),
        keyOffset: '0x' + source.keyOffset.toString(16),
      });
    },
    300_000,
  );

  step(
    'a second read gives the same bytes',
    async () => {
      const start = performance.now();
      let result = -1;
      await form.runOperation(async () => {
        result = await form.ReadParallelFlashChip();
      });
      recordTiming('samsung.secondReadMs', Math.round(performance.now() - start));
      expect(result, 'the read completed').toBe(0);
      const second = form.slotData[2]!.image.slice(0, 0x40000);
      let differ = 0;
      for (let i = 0; i < second.length; i++) if (second[i] !== firstDump![i]) differ++;
      recordTiming('samsung.secondReadDifferingBytes', differ);
      expect(differ, 'bytes that differ between the two reads').toBe(0);
      noWrites();
    },
    300_000,
  );

  step(
    'the outro takes the drive out of vendor mode',
    async () => {
      await form.mtkOutroButton_Click();
      await settle(form);
      let status = 0;
      await form.runOperation(async () => {
        status = await form.GetPortStatus();
      });
      recordTiming('samsung.statusAfterOutro', '0x' + status.toString(16));
      writeLog('samsung-drive-after', driveLabels(form));
      noWrites();
    },
    60_000,
  );

  step(
    'the CK3i power-cycles the drive (run whatever happened before)',
    async () => {
      await form.runOperation(() => form.PowerCycleViaComDevice());
      const ms = await waitForDrive(form, FIRMWARE_WAIT_MS);
      recordTiming('samsung.identifiedAfterPowerCycleMs', ms);
      writeLog('samsung-drive-end', driveLabels(form));
      noWrites();
    },
    FIRMWARE_WAIT_MS + 60_000,
    true,
  );
});
