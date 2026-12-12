// @vitest-environment happy-dom
//
// Hardware test, ERASES AND WRITES THE DRIVE'S FIRMWARE: it runs only when asked (JF_HW_BENQ_WRITE=1), with the
// X360USB PRO (11D4:8333), a CK3i (11D4:8339) for the drive's power and a BenQ VAD6038 0442 attached. It is
// JungleFlasher's BenQ round trip as a user makes it, end to end, through Form1:
//
//   A working folder whose `firmware` folder holds LTPlus-0442-v3.0.bin. The Benq button: the unlock, then (with
//   a working folder) AutoFlashBenq: the dump, saved as BENQ-OFW.bin and loaded as Source, LT-Plus auto-loaded
//   as Target and spoofed from the Source, the "Auto Flash" question, erase, write, read back and compare. Then
//   the outro, a CK3i power cycle (the drive boots what was written), the unlock and a read again (the flash
//   holds what was written), the outro and a last power cycle.
//
// The "Auto Flash" question is the last point before the erase, and the test answers it Yes only when all of
// these hold, else No ("Auto-Flashing was aborted!"): the dump just read is byte for byte the backup of this
// drive's flash (JF_HW_BENQ_BACKUP, default BENQ-OFW-backup.bin in the firmware folder: a read-only run's dump,
// so the drive can be put back as it was); the Source parsed as a BenQ 0442; the Target is LT-Plus 3.0 for the
// 0442, with the Source's key. Every other question is answered No; OK boxes are recorded.
//
// The images are the user's, in JF_HW_FIRMWARE (default tests/firmware, which git ignores), and are never
// printed. The log written to the log folder has every key-like hex string redacted. The spoofed Target (what is
// written) is left in the log folder as Benq_CFW.bin, so a failed write can be retried from it (Ctrl+Write), and
// the working folder (with the dump AutoFlashBenq saves) is the log folder's `work`. If the flash was erased
// and the write didn't verify, the last power cycle is not made: the drive is left powered, in vendor mode, for
// a retry.
//
// JF_HW_SIM=1 runs the same steps on the simulator (src/usb/sim: the `benq` drive and a CK3i), with synthetic
// images: the backup is the simulated flash, and the Target a synthetic LT-Plus 3.0 image, which the auto-load
// is given directly (its MD5 isn't the real image's).

import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { cString } from '../../src/firmware/slot';
import { DialogResult, MessageBoxButtons } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import { setUsbBackend } from '../../src/usb/device';
import { buildBenqImage, createMockBackend } from '../../src/usb/sim';
import { resetUsbState, stubMessageBoxes } from '../app/helpers';
import { findAttached } from './backend';
import { nodeFolder } from './nodeFolder';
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

const TARGET_NAME = 'LTPlus-0442-v3.0.bin';
const firmwareDir = process.env['JF_HW_FIRMWARE'] ?? join(process.cwd(), 'tests', 'firmware');
const targetPath = join(firmwareDir, TARGET_NAME);
const backupName = process.env['JF_HW_BENQ_BACKUP'] ?? 'BENQ-OFW-backup.bin';

const sim = process.env['JF_HW_SIM'] === '1';
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const requested = process.env['JF_HW_BENQ_WRITE'] === '1';
const skipReason = sim
  ? null
  : !requested
    ? 'set JF_HW_BENQ_WRITE=1 to run it (it erases and rewrites the BenQ firmware)'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : !existsSync(targetPath) || !existsSync(join(firmwareDir, backupName))
          ? `${TARGET_NAME} and ${backupName} must be in ${firmwareDir} (JF_HW_FIRMWARE, JF_HW_BENQ_BACKUP)`
          : null;
const title = titleWithSkip(
  sim
    ? 'BenQ on the SIMULATOR: unlock, auto-flash LT-Plus 3.0, power cycle, read back'
    : 'BenQ VAD6038 0442: unlock, auto-flash LT-Plus 3.0, power cycle, read back (WRITES THE DRIVE)',
  skipReason,
);

/** Measured 2026-12-12: the drive is back in under 1 s after a short power cycle; more after hours off. */
const DRIVE_BACK_MS = 90_000;

/** Every hex string that could be a key (32 digits, or 8 or more bytes in a row), replaced. */
function redact(text: string): string {
  return text
    .replace(/\b[0-9A-Fa-f]{32}\b/g, '<32 hex digits redacted>')
    .replace(/(?:\b[0-9A-Fa-f]{2}\b[ \t-]*){8,}/g, '<hex redacted> ');
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

function differing(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) n++;
  return n + Math.abs(a.length - b.length);
}

/** Waits for the operations queued so far (a handler that queues returns before its work is done). */
async function settle(form: Form1): Promise<void> {
  await form.runOperation(async () => {});
}

interface FlashForm {
  form: Form1;
  /** On the simulator, the drive's flash (for the backup). */
  simFlash?: Uint8Array;
  stop(): Promise<void>;
}

async function startSimulatedForm(): Promise<FlashForm> {
  localStorage.clear();
  resetUsbState();
  stubMessageBoxes();
  const mock = createMockBackend(new URLSearchParams('mock=benq&kit=ck3i'));
  setUsbBackend(mock.backend);
  const form = new Form1();
  await form.Form1_Load();
  return {
    form,
    simFlash: mock.adapters[0]!.drive.phat!.flash.data,
    async stop() {
      await form.runOperation(async () => {
        await form.CloseX360UsbPro();
      });
      setUsbBackend(null);
    },
  };
}

describe.skipIf(skipReason !== null)(title, () => {
  let hw: FlashForm;
  let form: Form1;
  const boxes: { caption: string; text: string; answer: string }[] = [];
  let safeToGoOn = true;
  let logStart = 0;
  let backup = new Uint8Array();
  /** Set when the erase starts; cleared again once the write is verified (or the drive reads back right). */
  let flashAtRisk = false;
  /** Why the "Auto Flash" question was answered No, if it was. */
  const refusals: string[] = [];
  /** What was written: the spoofed Target when the "Auto Flash" question was answered. */
  let written: Uint8Array | null = null;
  let labelsBefore = '';
  const workPath = join(logFolderPath(), 'work');

  const log = (): string => form.logTextBox.Text;
  const stepLog = (): string => log().slice(logStart);
  const has = (text: string): boolean => stepLog().includes(text);
  function saveLogs(): void {
    writeLog('benq-flash', redact(log()));
    writeLog(
      'benq-flash-boxes',
      redact(boxes.map((b) => `[${b.caption}] -> ${b.answer}\n${b.text}\n`).join('\n')),
    );
  }
  function step(name: string, fn: () => Promise<void>, timeout: number, always = false) {
    it(
      name,
      async (ctx) => {
        if (!safeToGoOn && !always) ctx.skip();
        logStart = log().length;
        const wasSafe = safeToGoOn;
        safeToGoOn = false;
        try {
          await fn();
          safeToGoOn = wasSafe;
        } finally {
          saveLogs();
        }
      },
      timeout,
    );
  }

  /** The checks before the erase: the "Auto Flash" question's answer. */
  function autoFlashAnswer(): DialogResult {
    const source = form.slotPointers[0]!;
    const target = form.slotPointers[1]!;
    const dump = form.slotData[2]!.image.slice(0, 0x40000);
    if (!sameBytes(dump, backup))
      refusals.push(`the dump differs from the backup in ${differing(dump, backup)} bytes`);
    if (source.type !== 3 || source.subtype !== 3)
      refusals.push(`the Source is type ${source.type}/${source.subtype}`);
    if (target.type !== 3 || target.subtype !== 3)
      refusals.push(`the Target is type ${target.type}/${target.subtype}`);
    if (cString(target.firmwareVersion).trimEnd() !== 'LT-Plus 3.0')
      refusals.push(`the Target is "${cString(target.firmwareVersion).trimEnd()}"`);
    if (!sameBytes(target.key, source.key)) refusals.push("the Target doesn't have the Source's key");
    const image = form.slotData[1]!.image;
    if (!sameBytes(image.slice(target.keyOffset, target.keyOffset + 16), source.key))
      refusals.push("the Target image doesn't hold the Source's key at its key offset");
    if (!form.isTargetSpoofed) refusals.push('the Target was not spoofed');
    written = image.slice(0, 0x40000);
    writeFileSync(join(logFolderPath(), 'Benq_CFW.bin'), written);
    recordTiming('benqFlash.target', {
      md5: getHashFromBuffer(written, written.length),
      version: cString(target.firmwareVersion).trimEnd(),
      keyOffset: '0x' + target.keyOffset.toString(16),
      bytesDifferingFromBackup: differing(written, backup),
    });
    recordTiming('benqFlash.autoFlashRefusals', refusals);
    return refusals.length === 0 ? DialogResult.Yes : DialogResult.No;
  }

  beforeAll(async () => {
    hw = sim ? await startSimulatedForm() : await startHardwareForm();
    form = hw.form;
    // The working folder, with the LT-Plus image in its firmware folder.
    const work = nodeFolder(workPath);
    nodeFolder(join(workPath, 'firmware'));
    if (sim) {
      backup = hw.simFlash!.slice();
      const lt = buildBenqImage({ ltPlus30: true, seed: 9, key: new Uint8Array(16).fill(0x11) });
      writeFileSync(join(workPath, 'firmware', TARGET_NAME), lt);
      vi.spyOn(form, 'AutoLoadLtPlusTarget').mockImplementation(async () => {
        form.logTextBox.AppendText('Auto-');
        await form.LoadFirmwareFile(new File([new Uint8Array(lt)], TARGET_NAME), 1);
        return 1;
      });
    } else {
      backup = new Uint8Array(readFileSync(join(firmwareDir, backupName)));
      copyFileSync(targetPath, join(workPath, 'firmware', TARGET_NAME));
    }
    recordTiming('benqFlash.backupMd5', getHashFromBuffer(backup, backup.length));
    form.workingFolder = work;
    form.workingFolderPath = workPath;
    form.hasBackupFolder = true;
    vi.spyOn(MessageBox, 'Show').mockImplementation(
      (text: string, caption?: string, buttons?: MessageBoxButtons) => {
        const question = buttons === MessageBoxButtons.YesNo || buttons === MessageBoxButtons.YesNoCancel;
        const answer =
          caption === 'Auto Flash' ? autoFlashAnswer() : question ? DialogResult.No : DialogResult.OK;
        boxes.push({ caption: caption ?? '', text, answer: DialogResult[answer] ?? String(answer) });
        return Promise.resolve(answer);
      },
    );
    // The erase and the write, timed; the erase marks the flash at risk.
    const erase = form.EraseSpi73FlashChip.bind(form);
    vi.spyOn(form, 'EraseSpi73FlashChip').mockImplementation(async () => {
      flashAtRisk = true;
      const start = performance.now();
      const result = await erase();
      recordTiming('benqFlash.erase', { result, ms: Math.round(performance.now() - start) });
      return result;
    });
    const write = form.WriteSpi73FlashChip.bind(form);
    vi.spyOn(form, 'WriteSpi73FlashChip').mockImplementation(async () => {
      const start = performance.now();
      const result = await write();
      recordTiming('benqFlash.write', { result, ms: Math.round(performance.now() - start) });
      return result;
    });
    await selectCk3i(form);
    const ms = await waitForDrive(form, DRIVE_BACK_MS);
    recordTiming('benqFlash.driveIdentifiedMs', ms);
  }, DRIVE_BACK_MS + 30_000);

  afterAll(async () => {
    if (form) saveLogs();
    await hw?.stop();
  });

  step(
    'the drive is a BenQ VAD6038 0442; the backup and the LT-Plus image are there',
    async () => {
      labelsBefore = driveLabels(form);
      writeLog('benq-flash-drive-before', labelsBefore);
      expect(driveIdentified(form), `drive labels: ${labelsBefore}`).toBe(true);
      expect(log().includes('Drive is Benq.. '), '"Drive is Benq.. " in the log').toBe(true);
      expect(form.keyDriveModelLabel.Text, `drive labels: ${labelsBefore}`).toMatch(/VAD6038/);
      expect(form.keyDriveRevLabel.Text, `drive labels: ${labelsBefore}`).toBe('0442');
      expect(backup.length, 'the backup is 256 KB').toBe(0x40000);
      expect(
        backup.every((b) => b === 0xff),
        'the backup is not blank',
      ).toBe(false);
    },
    10_000,
  );

  step(
    'the Benq button: unlock, dump, auto-load and spoof LT-Plus 3.0, erase, write, verify (AutoFlashBenq)',
    async () => {
      const start = performance.now();
      await form.benqUnlockButton_Click();
      await settle(form);
      recordTiming('benqFlash.autoFlashMs', Math.round(performance.now() - start));
      recordTiming(
        'benqFlash.boxes',
        boxes.map((b) => `${b.caption} -> ${b.answer}: ${b.text.replace(/\s+/g, ' ')}`),
      );
      expect(has('\r\nDone!\r\n'), 'all 49 blocks taken').toBe(true);
      expect(has('Requesting Device ID'), 'the intro got 0x73').toBe(true);
      expect(has('Benq Dump file saved to '), 'the dump was saved').toBe(true);
      expect(has('Load Failed'), 'the LT-Plus image was auto-loaded').toBe(false);
      expect(refusals, 'the checks before the erase').toEqual([]);
      expect(has('Auto-Flashing was aborted!'), 'not aborted').toBe(false);
      expect(has('Erase did not complete!'), 'the erase completed').toBe(false);
      expect(has('Write failed at bank'), 'every page written').toBe(false);
      expect(has('Write Verify Failed !'), 'no failed verify').toBe(false);
      expect(has('Write verified OK !'), 'the write verified').toBe(true);
      flashAtRisk = false;
    },
    600_000,
  );

  step(
    'the outro: the drive leaves vendor mode and is identified',
    async () => {
      await form.mtkOutroButton_Click();
      await settle(form);
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('benqFlash.identifiedAfterOutroMs', ms);
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
    },
    DRIVE_BACK_MS + 30_000,
  );

  step(
    'a CK3i power cycle: the drive boots what was written, as the same BenQ',
    async () => {
      await form.runOperation(() => form.PowerCycleViaComDevice());
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('benqFlash.identifiedAfterPowerCycleMs', ms);
      writeLog('benq-flash-drive-after', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(driveLabels(form), 'the same labels as before the flash').toBe(labelsBefore);
    },
    DRIVE_BACK_MS + 30_000,
  );

  step(
    'the unlock and a read again (no working folder): the flash holds what was written',
    async () => {
      form.hasBackupFolder = false;
      form.workingFolder = null;
      await form.benqUnlockButton_Click();
      await settle(form);
      expect(has('Requesting Device ID'), 'the unlock and intro worked').toBe(true);
      let result = -1;
      await form.runOperation(async () => {
        result = await form.ReadSpi73FlashChip();
      });
      expect(result, 'the read completed').toBe(0);
      const flash = form.slotData[2]!.image.slice(0, 0x40000);
      const differ = differing(flash, written!);
      recordTiming('benqFlash.readBackDifferingBytes', differ);
      expect(differ, 'bytes that differ from what was written').toBe(0);
    },
    300_000,
  );

  step(
    'the outro and a last CK3i power cycle (run whatever happened, unless the flash is erased and unverified)',
    async () => {
      if (flashAtRisk) {
        recordTiming('benqFlash.leftInVendorMode', true);
        throw new Error(
          'The flash was erased and the write did not verify: the drive is left powered, in vendor mode. ' +
            'Benq_CFW.bin in the log folder is the image to write again (Ctrl+Write); the backup is ' +
            backupName +
            '.',
        );
      }
      await form.mtkOutroButton_Click();
      await settle(form);
      await form.runOperation(() => form.PowerCycleViaComDevice());
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('benqFlash.identifiedAtTheEndMs', ms);
      writeLog('benq-flash-drive-end', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
    },
    DRIVE_BACK_MS + 60_000,
    true,
  );
});
