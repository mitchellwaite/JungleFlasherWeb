// @vitest-environment happy-dom
//
// Hardware test, ERASES AND WRITES THE DRIVE'S FIRMWARE: it runs only when asked (JF_HW_WRITE=1), with the
// X360USB PRO (11D4:8333), a CK3i (11D4:8339) for the power cycles and a Lite-On phat (DG-16D2S) attached.
// It is the round trip a user makes, through Form1 as the user would:
//
//   FirmwareTool 32: load a stock dump as Source and an LT-Plus image as Target, Spoof Source to Target.
//   MTK Flash 32: Lite-On Erase (the CK3i power-cycles the drive into vendor mode), Write (erase, write, read
//   back, compare), Outro. FirmwareTool 32: the Target's Verify Key.
//
// The Source need not be the drive's own dump (the user's decision, 2026-12-12: the test drive's history is
// unknown). Nothing is checked against the drive before the first flash: the Lite-On Erase's warnings that the
// Target's key can't be verified on the drive, or that its serial doesn't match, are answered Yes (every
// 0251 Target has the same serial block anyway). A phat keeps its key in the flash, so after the write the
// drive answers to the Target's key, and Verify Key at the end checks exactly that. The other boxes are
// answered as a careful user would: Yes to "Are you 100% sure" and to the power-cycle prompt, No to "No
// Firmware is loaded", "is not Lite-On" and "has not been spoofed", which would mean the test's own setup
// went wrong.
//
// The images are the user's: JF_HW_FIRMWARE (default tests/firmware, which git ignores), JF_HW_SOURCE (default
// Lite-OFW.bin) and JF_HW_TARGET (default LTPlus-0251-v3.0.bin). They are never printed. The app logs the
// drive key ("Key is: ..."); the log written to the log folder has every key-like hex string redacted, and
// no assertion prints the log. The spoofed Target (what is written) is saved in the log folder, outside the
// repository, so a failed write can be retried from it.
//
// Two choices change the round trip:
// - JF_HW_SPOOF=manual: no Source. FirmwareTool 32 loads the Target only and spoofs it with Manual Spoofing
//   (the FreeKey dialog), typing a random key into the dialog as a user would. It is a valid key in the app's
//   terms (16 bytes typed as 32 hex digits, ApplyTypedDriveKey's test), not one of a console; after the write the
//   drive answers to it, which Verify Key checks. The key is never printed: Key.bin with it (JungleFlasher's
//   format, 16 bytes) and the image with it (Lite_CFW.bin) are left in the log folder.
// - JF_HW_ENTRY=intro: the Intro button instead of the Lite-On Erase, for a drive whose firmware accepts the
//   vendor intro. Not LT-Plus: measured 2026-12-12, the D2S with LT-Plus 3.0 answered it 0x51 through 200 s of
//   the kit's power cycles; an LT-Plus phat goes into vendor mode by the Lite-On Erase, like a stock one.
//
// JF_HW_SIM=1 runs the same steps on the simulator instead (src/usb/sim: a stock phat behind a simulated
// X360USB PRO, an iXtreme one with JF_HW_ENTRY=intro, with a simulated CK3i), with synthetic images: a stock
// 7485 Source and a 0251 Target with another key, as the user's are. It touches no device, and checks this
// file's own steps and answers before they meet a real drive.

import { webcrypto } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { FreeKey } from '../../src/dialogs/freeKey';
import { DialogResult, KeyPressEventArgs, MessageBoxButtons } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { MessageBox } from '../../src/forms/messagebox';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { fwSig0251_bd } from '../../src/generated/data/form1_data';
import { setUsbBackend } from '../../src/usb/device';
import {
  PHAT_SIGNATURE_OFFSET,
  SIM_OTHER_PHAT_KEY,
  buildPhatImage,
  createMockBackend,
  readPhatImageKey,
} from '../../src/usb/sim';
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

const firmwareDir = process.env['JF_HW_FIRMWARE'] ?? join(process.cwd(), 'tests', 'firmware');
const sourcePath = join(firmwareDir, process.env['JF_HW_SOURCE'] ?? 'Lite-OFW.bin');
const targetPath = join(firmwareDir, process.env['JF_HW_TARGET'] ?? 'LTPlus-0251-v3.0.bin');

const sim = process.env['JF_HW_SIM'] === '1';
/** How the Target is spoofed: from the Source (the default), or by hand with Manual Spoofing. */
const manualSpoof = process.env['JF_HW_SPOOF'] === 'manual';
/** How the drive goes into vendor mode: the Lite-On Erase (the default, a stock drive) or the Intro button. */
const byIntro = process.env['JF_HW_ENTRY'] === 'intro';
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const requested = process.env['JF_HW_WRITE'] === '1';
const skipReason = sim
  ? null
  : !requested
    ? 'set JF_HW_WRITE=1 to run it (it erases and rewrites the drive firmware)'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : (!manualSpoof && !existsSync(sourcePath)) || !existsSync(targetPath)
          ? `the firmware images are not in ${firmwareDir} (JF_HW_FIRMWARE, JF_HW_SOURCE, JF_HW_TARGET)`
          : null;
const flow = `${manualSpoof ? 'manual spoof' : 'spoof'}, ${byIntro ? 'intro' : 'Lite-On Erase'}, write, outro, verify key`;
const title = titleWithSkip(
  sim ? `Lite-On phat on the SIMULATOR: ${flow}` : `Lite-On phat: ${flow} (WRITES THE DRIVE)`,
  skipReason,
);

/** The form and how to end it: on the hardware (support.ts) or on the simulator. */
interface FlashForm {
  form: Form1;
  stop(): Promise<void>;
}

/**
 * The page's startup on the simulator, as startForm does in tests/app: a stock phat (liteon-phat), or with
 * JF_HW_ENTRY=intro one whose firmware accepts the vendor intro (liteon-phat-ixtreme); and a CK3i.
 */
async function startSimulatedForm(): Promise<FlashForm> {
  localStorage.clear();
  resetUsbState();
  stubMessageBoxes();
  const profile = byIntro ? 'liteon-phat-ixtreme' : 'liteon-phat';
  setUsbBackend(createMockBackend(new URLSearchParams(`mock=${profile}&kit=ck3i`)).backend);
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

/** The Source and Target: the user's files, or on the simulator synthetic ones (a 7485 dump, a 0251 image). */
function images(): { source: Uint8Array; sourceName: string; target: Uint8Array; targetName: string } {
  if (!sim) {
    return {
      source: manualSpoof ? new Uint8Array() : new Uint8Array(readFileSync(sourcePath)),
      sourceName: basename(sourcePath),
      target: new Uint8Array(readFileSync(targetPath)),
      targetName: basename(targetPath),
    };
  }
  const target = buildPhatImage({ seed: 7 });
  target.set(fwSig0251_bd.subarray(0, 0x100), PHAT_SIGNATURE_OFFSET);
  return {
    source: buildPhatImage({ key: SIM_OTHER_PHAT_KEY, keyOffset: 0x1a000, seed: 3 }),
    sourceName: 'Lite-OFW.bin',
    target,
    targetName: 'LTPlus-0251-v3.0.bin',
  };
}

/** Measured 2026-12-12: the drive is back 1.1 s after a short power cycle, but over 30 s after hours off. */
const DRIVE_BACK_MS = 90_000;
/** What the drive labels say of a drive in vendor mode (IdentifySelectedDrive). */
const VENDOR_MODE = 'Drive in Vendor Mode!';

/** The drive identified, or in vendor mode: ApplySelectedPort every 500 ms, at most `limitMs`. */
async function waitForDriveOrVendorMode(form: Form1, limitMs: number): Promise<number | null> {
  const start = performance.now();
  for (;;) {
    await form.runOperation(() => form.ApplySelectedPort());
    if (driveIdentified(form) || form.keyDriveVendorLabel.Text === VENDOR_MODE)
      return Math.round(performance.now() - start);
    if (performance.now() - start >= limitMs) return null;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Every hex string that could be a key (32 digits, or 16 bytes written with spaces), replaced. */
function redactKeys(text: string): string {
  return text
    .replace(/\b[0-9A-Fa-f]{32}\b/g, '<32 hex digits redacted>')
    .replace(/\b(?:[0-9A-Fa-f]{2}[ -]){15}[0-9A-Fa-f]{2}\b/g, '<16 bytes redacted>');
}

/** The answer each box gets: proceed past the procedure's prompts and the drive-match warnings, nothing else. */
function answerFor(text: string, buttons: MessageBoxButtons | undefined): DialogResult {
  if (buttons !== MessageBoxButtons.YesNo && buttons !== MessageBoxButtons.YesNoCancel)
    return DialogResult.OK;
  if (/Are you 100% sure you have the Correct Drive Key/.test(text)) return DialogResult.Yes;
  if (/Power drive Off then On/.test(text)) return DialogResult.Yes;
  if (/Target DVDKey Can't be verified to drive/.test(text)) return DialogResult.Yes;
  if (/does not appear to match the attached drive/.test(text)) return DialogResult.Yes;
  return DialogResult.No;
}

/** 16 random bytes, not all one value, and not `other` (so the dialog's key is a change). */
function randomKey(other: Uint8Array): Uint8Array {
  for (;;) {
    const key = webcrypto.getRandomValues(new Uint8Array(16));
    if (new Set(key).size > 1 && key.some((b, i) => b !== other[i])) return key;
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Manual Spoofing as a user does it: click the button, type `key` into the dialog's DVD Key box (a key press,
 * then the text), Check Key, OK. Resolves when the click's handler has finished.
 */
async function manualSpoofWith(form: Form1, key: Uint8Array): Promise<void> {
  const clicked = call(form, 'manualSpoofingButton_Click');
  const dialog = await vi.waitFor(
    () => {
      const active = Form.ActiveForm;
      if (!(active instanceof FreeKey) || active.spoofDriveComboBox.Items.Count === 0)
        throw new Error('the Manual Spoof dialog is not open');
      return active;
    },
    { timeout: 5000 },
  );
  const text = [...key].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
  dialog.driveKeyTextBox.KeyPress.invoke(dialog.driveKeyTextBox, new KeyPressEventArgs(text[0]!));
  dialog.driveKeyTextBox.Text = text;
  dialog.checkKeyButton.PerformClick();
  await vi.waitFor(() => expect(dialog.ok0, 'the dialog took the typed key').toBe(true), { timeout: 5000 });
  expect(dialog.okButton.Enabled, "the dialog's OK button").toBe(true);
  dialog.okButton.PerformClick();
  await clicked;
}

/** A Form1 method by the original's name (some are only on the prototype once their module is ported). */
function call(form: Form1, name: string, ...args: unknown[]): Promise<unknown> {
  const fn = (form as unknown as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`Form1.${name} doesn't exist yet (phase 4).`);
  return Promise.resolve((fn as (...a: unknown[]) => unknown).apply(form, args));
}

/** Runs `fn` as an operation (after what is queued) and gives its result: undefined if it threw. */
async function inOperation<T>(form: Form1, fn: () => Promise<T>): Promise<T | undefined> {
  let result: T | undefined;
  await form.runOperation(async () => {
    result = await fn();
  });
  return result;
}

/** Waits for the operations queued so far (a handler that queues returns before its work is done). */
async function settle(form: Form1): Promise<void> {
  await form.runOperation(async () => {});
}

describe.skipIf(skipReason !== null)(title, () => {
  let hw: FlashForm;
  let form: Form1;
  const boxes: { caption: string; text: string; answer: string }[] = [];
  /** False once a step fails: every later step is skipped, so nothing is written after a failed check. */
  let safeToGoOn = true;
  /**
   * The drive was already in vendor mode (0x72) at the start: a run that stopped after its Lite-On Erase. The
   * drive check is skipped (a drive in vendor mode answers no INQUIRY), and the Intro button takes the place
   * of the Lite-On Erase.
   */
  let startedInVendorMode = false;
  let logStart = 0;

  function log(): string {
    return form.logTextBox.Text;
  }
  /** The log since the step began. */
  function stepLog(): string {
    return log().slice(logStart);
  }
  function has(text: string): boolean {
    return stepLog().includes(text);
  }
  function step(name: string, fn: () => Promise<void>, timeout: number) {
    it(
      name,
      async (ctx) => {
        if (!safeToGoOn) ctx.skip();
        logStart = log().length;
        // Cleared until the step finishes: a step that times out (its work still running in the background)
        // stops every later one, as a step that fails does. Measured 2026-12-12: without this, a Write ran
        // after the Intro step had timed out; the original's status check (0x51, "Invalid Status") refused it.
        safeToGoOn = false;
        try {
          await fn();
          safeToGoOn = true;
        } finally {
          writeLog('liteon-flash', redactKeys(log()));
          writeLog(
            'liteon-flash-boxes',
            redactKeys(boxes.map((b) => `[${b.caption}] -> ${b.answer}\n${b.text}\n`).join('\n')),
          );
        }
      },
      timeout,
    );
  }

  beforeAll(async () => {
    hw = sim ? await startSimulatedForm() : await startHardwareForm();
    form = hw.form;
    vi.spyOn(MessageBox, 'Show').mockImplementation(
      (text: string, caption?: string, buttons?: MessageBoxButtons) => {
        const answer = answerFor(text, buttons);
        boxes.push({ caption: caption ?? '', text, answer: DialogResult[answer] ?? String(answer) });
        return Promise.resolve(answer);
      },
    );
    await selectCk3i(form);
    const ms = await waitForDriveOrVendorMode(form, DRIVE_BACK_MS);
    recordTiming('liteonFlash.driveIdentifiedAfterEnableMs', ms);
    startedInVendorMode = form.keyDriveVendorLabel.Text === VENDOR_MODE;
    recordTiming('liteonFlash.startedInVendorMode', startedInVendorMode);
  }, DRIVE_BACK_MS + 30_000);

  afterAll(async () => {
    if (form) writeLog('liteon-flash', redactKeys(log()));
    await hw?.stop();
  });

  step(
    'the drive is a Lite-On phat (DG-16D2S), or in vendor mode after an earlier Lite-On Erase',
    async () => {
      if (startedInVendorMode) return;
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(form.keyDriveModelLabel.Text, `drive labels: ${driveLabels(form)}`).toMatch(/DG-16D2S/);
    },
    10_000,
  );

  step(
    manualSpoof
      ? 'FirmwareTool 32: loads the Target and spoofs it with Manual Spoofing and a random key'
      : 'FirmwareTool 32: loads the Source and the Target and spoofs the Target',
    async () => {
      form.mainTabControl.SelectedTab = form.Firmtools;
      const { source, sourceName, target, targetName } = images();
      if (manualSpoof) {
        recordTiming('liteonFlash.targetMd5', getHashFromBuffer(target, target.length));
        await call(form, 'LoadFirmwareFile', new File([new Uint8Array(target)], targetName), 1);
        await settle(form);
        expect(form.slotPointers[0]?.type, 'no Source').toBe(0);
        expect(form.slotPointers[1]?.type, 'Target type (4 = Lite-On phat)').toBe(4);
        recordTiming('liteonFlash.targetSubtype', form.slotPointers[1]?.subtype);
        const key = randomKey(form.slotPointers[1]!.key);
        await manualSpoofWith(form, key);
        expect(form.isTargetSpoofed, 'the Target was spoofed').toBe(true);
        expect(has('DVD Key copied to target'), 'the log says the key was copied').toBe(true);
        expect(sameBytes(form.slotPointers[1]!.key, key), "the Target's key is the typed one").toBe(true);
        const inImage = readPhatImageKey(form.slotData[1]!.image);
        expect(inImage !== null && sameBytes(inImage, key), "the Target image's key sector has it").toBe(
          true,
        );
        writeFileSync(join(logFolderPath(), 'Key.bin'), key);
        writeFileSync(join(logFolderPath(), 'Lite_CFW.bin'), form.slotData[1]!.image);
        return;
      }
      recordTiming('liteonFlash.sourceMd5', getHashFromBuffer(source, source.length));
      recordTiming('liteonFlash.targetMd5', getHashFromBuffer(target, target.length));
      await call(form, 'LoadFirmwareFile', new File([new Uint8Array(source)], sourceName), 0);
      await settle(form);
      expect(form.slotPointers[0]?.type, 'Source type (4 = Lite-On phat)').toBe(4);
      await call(form, 'LoadFirmwareFile', new File([new Uint8Array(target)], targetName), 1);
      await settle(form);
      expect(form.slotPointers[1]?.type, 'Target type (4 = Lite-On phat)').toBe(4);
      recordTiming('liteonFlash.sourceSubtype', form.slotPointers[0]?.subtype);
      recordTiming('liteonFlash.targetSubtype', form.slotPointers[1]?.subtype);
      await call(form, 'spoofSourceToTargetButton_Click');
      await settle(form);
      expect(form.isTargetSpoofed, 'the Target was spoofed').toBe(true);
      const keysMatch = form.slotPointers[1]!.key.every((b, i) => b === form.slotPointers[0]!.key[i]);
      expect(keysMatch, "the spoofed Target carries the Source's key").toBe(true);
      // What will be written, kept outside the repository so a failed write can be redone from it.
      writeFileSync(join(logFolderPath(), 'Lite_CFW.bin'), form.slotData[1]!.image);
    },
    30_000,
  );

  step(
    byIntro
      ? 'MTK Flash 32: Intro / Device ID, the drive in vendor mode (0x72)'
      : 'MTK Flash 32: Lite-On Erase, the CK3i power cycle, the drive in vendor mode (0x72)',
    async () => {
      form.mainTabControl.SelectedTab = form.Benq;
      await settle(form);
      let attemptLog: string;
      if (startedInVendorMode || byIntro) {
        // JF_HW_ENTRY=intro, or a drive left in vendor mode by a run that stopped after its Lite-On Erase: the
        // erase would read 0x72 at once and, as in the original, skip its loop and with it the Outro, Intro and
        // flash ID (its flash name: "Unknown type"). A user goes on with the Intro button; if the flash ID reads
        // Unknown (measured: FFFF while the drive is still in the mode the erase loop's 2E/80 intro put it in),
        // Outro and Intro.
        const before = log().length;
        await call(form, 'mtkIntroButton_Click');
        await settle(form);
        if (/^$|Unknown/.test(form.flashNameLabel.Text)) {
          recordTiming('liteonFlash.outroIntroAfterUnknownId', true);
          await call(form, 'mtkOutroButton_Click');
          await settle(form);
          await call(form, 'mtkIntroButton_Click');
          await settle(form);
        }
        attemptLog = log().slice(before);
      } else {
        // Measured 2026-12-12 (PLDS DG-16D2S with stock 7485, CK3i): the first Lite-On Erase ended "Device
        // Intro failed!" and left the drive busy (0x80) until the next power cycle. The likely reason: the kit
        // cut the power 250 ms after the command, before the stock firmware had erased itself; it booted again,
        // and the loop's 2E/80 (the same bytes as the erase) made it erase itself and hang, with no power cycle
        // left. In the original the user then clicks Lite-On Erase again: the kit power-cycles the drive once
        // more, it boots into vendor mode, and the loop gets 0x72. The test does that, once.
        let attempts = 0;
        do {
          attempts++;
          const before = log().length;
          const start = performance.now();
          await call(form, 'liteOnEraseButton_Click');
          await settle(form);
          recordTiming(`liteonFlash.liteOnEraseMs.${attempts}`, Math.round(performance.now() - start));
          attemptLog = log().slice(before);
          expect(
            attemptLog.includes('Lite-On-Erase NOT sent'),
            'the Lite-On Erase was sent (no confirm answered No)',
          ).toBe(false);
        } while (attemptLog.includes('Device Intro failed!') && attempts < 2);
        recordTiming('liteonFlash.liteOnEraseAttempts', attempts);
      }
      expect(attemptLog.includes('Serial flash found with Status 0x72'), 'the drive answered 0x72').toBe(
        true,
      );
      expect(form.flashNameLabel.Text, 'the flash chip was identified').not.toMatch(/^$|Unknown/);
      recordTiming('liteonFlash.flashChip', form.flashNameLabel.Text);
    },
    120_000,
  );

  step(
    'MTK Flash 32: Write (erase, write, read back, compare)',
    async () => {
      const start = performance.now();
      await call(form, 'mtkWriteFlashButton_Click');
      await settle(form);
      recordTiming('liteonFlash.writeMs', Math.round(performance.now() - start));
      expect(has('Erase did not complete!'), 'the chip erase completed').toBe(false);
      expect(/Write failed at bank/.test(stepLog()), 'every page was written').toBe(false);
      expect(has('Write verified OK !'), 'the read-back matched the Target').toBe(true);
    },
    600_000,
  );

  step(
    'MTK Flash 32: Outro, and the drive comes back',
    async () => {
      await call(form, 'mtkOutroButton_Click');
      await settle(form);
      let ms: number | null = driveIdentified(form) ? 0 : null;
      if (ms === null) ms = await waitForDrive(form, 30_000);
      recordTiming('liteonFlash.identifiedAfterOutroMs', ms);
      if (ms === null) {
        // Not back by itself: power it off and on, as the user would (the kit's own power cycle).
        await form.runOperation(() => form.PowerCycleViaComDevice());
        ms = await waitForDrive(form, DRIVE_BACK_MS);
        recordTiming('liteonFlash.identifiedAfterPowerCycleMs', ms);
      }
      writeLog('liteon-flash-drive-after', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
    },
    DRIVE_BACK_MS + 30_000,
  );

  step(
    "FirmwareTool 32: the Target's Verify Key",
    async () => {
      form.mainTabControl.SelectedTab = form.Firmtools;
      await call(form, 'targetVerifyKeyMenuItem_Click');
      await settle(form);
      expect(form.mtkDvdKeyStatusLabel.Text, 'the key status after Verify Key').toBe('Verified');
      expect(has('Key has been tested and verified'), 'the log says so').toBe(true);
      // And VerifyDriveKey itself, once more, with the Target's key.
      const again = await inOperation(form, () => form.VerifyDriveKey(form.slotPointers[1]!.key));
      expect(again, "VerifyDriveKey with the Target's key").toBe(1);
    },
    60_000,
  );
});
