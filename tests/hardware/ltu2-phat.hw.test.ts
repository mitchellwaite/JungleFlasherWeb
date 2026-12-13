// @vitest-environment happy-dom
//
// Hardware test, read-only: an LTU2 drive whose controller is a phat's (the user's, 2026-12-13): its LTU2 firmware
// reports DG-16D5S, so detection takes it for a slim, but MTK Flash 32 reaches it in Phat mode. It runs only when
// asked (JF_HW_LTU2_PHAT=1), with the X360USB PRO (11D4:8333), a CK3i (11D4:8339) and the drive attached.
//
// The CK3i controls the drive's power: Kit Functions on at the start (bringDriveUp: up to 60 s for a cold drive,
// then at most two power cycles), a power cycle at the end whatever happened before, then (stop()) the CK3i back
// in manual mode.
//
// The steps: detection (the drive reports DG-16D5S); the Phat radio button, as the user clicks it; MTK Flash 32's
// Intro / Device ID button the way the user does it for an LTU2 drive (2026-12-13: it takes the vendor intro only
// as it powers up, and not every time: the user's own run in the web UI needed a few power cycles): the drive off
// (the kit, then OFF_MS), Phat selected, Intro clicked: it finds no drive (so detection leaves Phat selected) and
// its intro fails; "MTK Vendor Intro failed" asks whether to resend: Yes, and only then the drive is switched on,
// while the original's loop resends the intro every 250 ms. The user does this with Kit Functions off (the box is
// asked only when PowerOffViaComDevice can't power-cycle the drive) and the kit's own power button; here Kit
// Functions stay on so the test can switch the drive on, and PowerOffViaComDevice answers 0 during the click, so the
// app takes the user's path. The automatic retry (Kit Functions on: the drive off, then on 250 ms later) was refused
// on this drive in two runs (0x80 while it starts, 0x51 about 0.3 s after the power comes on), as on the LT-Plus
// phat in phase 4. No 0x72 within LOOP_MS of the power-on: Escape (the original's way out, "Aborted by User!") and
// another attempt, the power-on at another moment of the loop's rhythm (POWER_ON_AFTER_YES_MS). The status must be
// 0x72, the flash identified, Phat still selected. Then the Read button
// twice (the dump saved and loaded as the Source each time), the two dumps compared; the Source must be an LTU2 image
// whose key is the one in the key file; the Outro button, after which the drive is identified again; VerifyDriveKey
// with that key (recorded, not required); the CK3i power cycle.
//
// The radio buttons: DetectDriveMake checks Slim2 for a drive that reports DG-16D5S whenever that button is Visible,
// that is whenever MTK Flash 32's tab is showing, and the Intro button runs it first (the original's behaviour). The
// tab isn't showing here, so the Phat button the test checks stays checked; the test records it either way.
//
// Nothing is written to the flash or its status register, and the chip is never locked: every erase, write, lock,
// unlock and status write is a stub that fails the test if called, and UnprotectPhatSstFlash (which the flash ID
// probe runs on an SST25VF020, clearing its status register) is a stub that only records the call. The slims' own
// flash ID probes (which ProbeSpiFlashIdAndModel tries after a failed Phat one) are stubs returning 0, so only the
// phat's commands reach the drive. Questions are answered No, but for "MTK Vendor Intro failed" (Yes).
//
// The key file: JF_HW_LTU2_PHAT_KEY (default tests/firmware/slim-ltu2/dvdkey.txt: 32 hex digits, or 16 bytes). The
// dump is left in the log folder as LTU2-DRIVE.bin (outside the repository); timings.json has MD5s and whether the
// keys match, never a key. The logs are redacted.
//
// JF_HW_SIM=1 runs the same steps on the simulator (`liteon-ltu2-phat`: a synthetic LTU2 image on a simulated phat,
// and its key).

import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { cString } from '../../src/firmware/slot';
import { DialogResult, MessageBoxButtons } from '../../src/forms/core';
import { resetKeyboard, simulateKey, VK_ESCAPE } from '../../src/forms/keyboard';
import { MessageBox } from '../../src/forms/messagebox';
import { setUsbBackend } from '../../src/usb/device';
import { createMockBackend } from '../../src/usb/sim';
import { SIM_SLIM2_KEY } from '../../src/usb/sim/slimsecure';
import { resetUsbState, stubMessageBoxes } from '../app/helpers';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  BRING_UP_MS,
  delay,
  bringDriveUp,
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
const requested = process.env['JF_HW_LTU2_PHAT'] === '1';
const keyPath =
  process.env['JF_HW_LTU2_PHAT_KEY'] ?? join(process.cwd(), 'tests', 'firmware', 'slim-ltu2', 'dvdkey.txt');

/** The key file's 16 bytes: 32 hex digits (spaces allowed), or the 16 bytes themselves; null if neither. */
function readKeyFile(path: string): Uint8Array | null {
  if (!existsSync(path)) return null;
  const bytes = new Uint8Array(readFileSync(path));
  if (bytes.length === 16) return bytes;
  const hex = new TextDecoder().decode(bytes).replace(/\s+/g, '');
  if (!/^[0-9A-Fa-f]{32}$/.test(hex)) return null;
  return Uint8Array.from({ length: 16 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

const expectedKey = sim ? SIM_SLIM2_KEY.slice() : readKeyFile(keyPath);
const skipReason = sim
  ? null
  : !requested
    ? 'set JF_HW_LTU2_PHAT=1 to run it (an LTU2 drive with a phat controller on the X360USB PRO, its power on a CK3i)'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : !expectedKey
          ? `no key file (32 hex digits or 16 bytes) at ${keyPath}`
          : null;
const title = titleWithSkip(
  sim
    ? 'LTU2 phat drive on the SIMULATOR (liteon-ltu2-phat)'
    : 'LTU2 phat drive: Phat mode, intro, two dumps, the key, outro (read-only; the CK3i powers the drive)',
  skipReason,
);

const DRIVE_BACK_MS = 90_000;
const SIZE = 0x40000;
/** How long the drive is left off before the Intro button (the user's "start with the drive powered off"). */
const OFF_MS = 5_000;
/**
 * When the drive is switched on after the Yes, one attempt each: 50 ms apart, so the attempts spread the power-on
 * over the original's ~290 ms rhythm (a 30 ms intro, then 250 ms).
 */
const POWER_ON_AFTER_YES_MS = [600, 650, 700, 750, 800, 850];
/** How long the loop has after the power-on to get 0x72 before the test presses Escape. */
const LOOP_MS = 4_000;

/** What fails the test if called (each stub returns its failure value, so a caller stops). */
const FORBIDDEN: Readonly<Record<string, unknown>> = {
  ErasePhatSpiFlashChip: 0,
  WritePhatSpiFlashChip: 1,
  LockPhatSpiStatus: 0,
  UnlockPhatSpiStatus: 0,
  SendPhatSpiWriteEnable: 0,
  ToggleSpiLock: undefined,
  ToggleSpiLockSlim: undefined,
  EraseDriveFlash: undefined,
  WriteDriveFlash: undefined,
  SendLiteOnErase: 0,
  SendLiteonEraseAndGetStatus: 0,
  EraseSlimSpiFlashChip: 0,
  EraseSlim2SpiFlashChip: 0,
  WriteSlimSpiFlashChip: 1,
  WriteSlim2SpiFlashChip: 1,
  EraseSlimSpiSector3E000: 0,
  WriteSlimSpiSector3E000: 0,
  UnlockSlimSpiStatus: 0,
  LockSlimSpiStatus: 0,
  ClearSlimSpiStatus: 0,
  PromptUnlockSlimSpi: undefined,
  WriteDriveKeySlim2: undefined,
  ReadFlashSlimOnline: undefined,
  WriteSlimFirmware: undefined,
  WriteSlim2Firmware: undefined,
  SendSlimUnlockPassword: 0,
  SendSlimUnlockPasswordD5S: 0,
  SendBlankSlimPassword: 0,
  SendSlimVendorIntro: 0,
  SendSlim2VendorIntro: 0,
};

/** Stubs that only record the call: what the test keeps from the drive without failing. */
const SKIPPED: Readonly<Record<string, unknown>> = {
  UnprotectPhatSstFlash: undefined,
  ReadSlimSpiFlashId: 0,
  ReadSlim2SpiFlashId: 0,
};

function redact(text: string): string {
  return text
    .replace(/\b[0-9A-Fa-f]{32}\b/g, '<32 hex digits redacted>')
    .replace(/(?:\b[0-9A-Fa-f]{2}\b[ \t-]*){8,}/g, '<hex redacted> ');
}

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

async function settle(form: Form1): Promise<void> {
  await form.runOperation(async () => {});
}

interface PhatForm {
  form: Form1;
  stop(): Promise<void>;
}

async function startSimulatedForm(): Promise<PhatForm> {
  localStorage.clear();
  resetUsbState();
  stubMessageBoxes();
  setUsbBackend(createMockBackend(new URLSearchParams('mock=liteon-ltu2-phat&kit=ck3i')).backend);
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
  let hw: PhatForm;
  let form: Form1;
  const boxes: { caption: string; text: string }[] = [];
  const forbidden: Record<string, number> = Object.fromEntries(Object.keys(FORBIDDEN).map((k) => [k, 0]));
  const skipped: Record<string, number> = Object.fromEntries(Object.keys(SKIPPED).map((k) => [k, 0]));
  let safeToGoOn = true;
  let logStart = 0;
  let firstDump: Uint8Array | null = null;
  /** The Source's key after the dump (an LTU2 keeps the drive's key in the flash); never printed. */
  let dumpKey: Uint8Array | null = null;
  /** A box's answer other than the default (the Intro step's "MTK Vendor Intro failed"), or undefined. */
  let answerBox: ((caption: string) => DialogResult | undefined) | null = null;
  /** The Intro step: PowerOffViaComDevice answers 0, as with the kit left to the user. */
  let manualPower = false;

  const log = (): string => form.logTextBox.Text;
  const stepLog = (): string => log().slice(logStart);
  const has = (text: string): boolean => stepLog().includes(text);
  const noWrites = (): void => {
    const called = Object.entries(forbidden).filter(([, n]) => n > 0);
    expect(called, 'no erase, write, lock, unlock, status write, slim intro or key write was called').toEqual(
      [],
    );
  };
  const trace: string[] = [];
  const t0 = performance.now();
  const at = (): string => (performance.now() - t0).toFixed(0).padStart(7) + ' ms';
  function saveLogs(): void {
    writeLog('ltu2-phat', redact(log()));
    writeLog('ltu2-phat-boxes', redact(boxes.map((b) => `[${b.caption}]\n${b.text}\n`).join('\n')));
    writeLog('ltu2-phat-trace', redact(trace.join('\n')));
  }
  function traced(name: string): void {
    const methods = form as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const original = methods[name]!.bind(form);
    vi.spyOn(methods, name).mockImplementation(async (...args: unknown[]) => {
      const start = performance.now();
      trace.push(`${at()}  ${name} start`);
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
  async function status(): Promise<number> {
    let st = 0;
    await form.runOperation(async () => {
      st = await form.GetPortStatus();
    });
    return st;
  }
  const radios = (): Record<string, boolean> => ({
    phat: form.phatCommandsRadioButton.Checked,
    slim: form.slimCommandsRadioButton.Checked,
    slim2: form.slim2CommandsRadioButton.Checked,
  });

  beforeAll(async () => {
    hw = sim ? await startSimulatedForm() : await startHardwareForm();
    form = hw.form;
    vi.spyOn(MessageBox, 'Show').mockImplementation(
      (text: string, caption?: string, buttons?: MessageBoxButtons) => {
        boxes.push({ caption: caption ?? '', text });
        const answer = answerBox?.(caption ?? '');
        if (answer !== undefined) return Promise.resolve(answer);
        const question = buttons === MessageBoxButtons.YesNo || buttons === MessageBoxButtons.YesNoCancel;
        return Promise.resolve(question ? DialogResult.No : DialogResult.OK);
      },
    );
    const methods = form as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const [name, failure] of Object.entries(FORBIDDEN)) {
      vi.spyOn(methods, name).mockImplementation(() => {
        forbidden[name]!++;
        trace.push(`${at()}  ${name} CALLED (stubbed, forbidden)`);
        return Promise.resolve(failure);
      });
    }
    for (const [name, value] of Object.entries(SKIPPED)) {
      vi.spyOn(methods, name).mockImplementation(() => {
        skipped[name]!++;
        trace.push(`${at()}  ${name} called (stubbed, skipped)`);
        return Promise.resolve(value);
      });
    }
    for (const name of [
      'IdentifySelectedDrive',
      'DetectDriveMake',
      'DetectSlimDG16D5S',
      'SendPhatVendorIntro',
      'SendPhatVendorOutro',
      'ReadPhatSpiFlashId',
      'UpdatePhatSpiLockButton',
      'ReadPhatSpiFlashChip',
      'LoadFirmwareBuffer',
      'VerifyDriveKey',
      'PowerOnViaComDevice',
    ])
      traced(name);
    const powerOff = methods['PowerOffViaComDevice']!.bind(form);
    vi.spyOn(methods, 'PowerOffViaComDevice').mockImplementation(async () => {
      if (manualPower) {
        trace.push(
          `${at()}  PowerOffViaComDevice -> 0 (the kit left to the user, as with Kit Functions off)`,
        );
        return 0;
      }
      trace.push(`${at()}  PowerOffViaComDevice start`);
      const result = await powerOff();
      trace.push(`${at()}  PowerOffViaComDevice -> ${String(result)}`);
      return result;
    });
    for (const level of ['error', 'warn'] as const) {
      const original = console[level].bind(console);
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        trace.push(
          `${at()}  console.${level}: ${args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ')}`,
        );
        original(...args);
      });
    }
    trace.push(`${at()}  Kit Functions on, the CK3i selected`);
    await selectCk3i(form);
    trace.push(`${at()}  waiting for the drive`);
    const ms = await bringDriveUp(form, 'ltu2phat.driveUp');
    trace.push(`${at()}  the drive ${ms === null ? 'never answered' : 'answered'}`);
    recordTiming('ltu2phat.driveIdentifiedMs', ms);
  }, BRING_UP_MS + 60_000);

  afterAll(async () => {
    if (form) {
      recordTiming('ltu2phat.skippedStubs', skipped);
      saveLogs();
    }
    await hw?.stop();
  });

  step(
    'the drive reports DG-16D5S; Phat selected, as the user clicks it; no working folder',
    async () => {
      writeLog('ltu2-phat-drive-before', driveLabels(form));
      recordTiming('ltu2phat.labels', driveLabels(form));
      recordTiming('ltu2phat.radiosAfterDetection', radios());
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(form.keyDriveModelLabel.Text.startsWith('DG-16D5S'), 'it reports DG-16D5S').toBe(true);
      expect(form.hasBackupFolder, 'no working folder').toBe(false);
      form.phatCommandsRadioButton.Checked = true;
      expect(radios(), 'Phat selected').toEqual({ phat: true, slim: false, slim2: false });
    },
    30_000,
  );

  step(
    'Intro / Device ID in Phat mode: status 0x72, the flash identified, Phat still selected',
    async () => {
      const boxesBefore = boxes.length;
      const start = performance.now();
      const attempts: { powerOnAfterYesMs: number; took: boolean; aborted: boolean }[] = [];

      for (const afterYes of POWER_ON_AFTER_YES_MS) {
        trace.push(
          `${at()}  -- attempt ${attempts.length + 1}: the drive switched off (the kit), ${OFF_MS} ms`,
        );
        await form.runOperation(() => form.PowerOffViaComDevice());
        await delay(OFF_MS);
        form.phatCommandsRadioButton.Checked = true;
        const logFrom = log().length;
        const tookNow = (): boolean => log().slice(logFrom).includes('Serial flash found with Status 0x72');
        let powerOnTimer: ReturnType<typeof setTimeout> | undefined;
        let escapeTimer: ReturnType<typeof setTimeout> | undefined;
        answerBox = (caption) => {
          if (caption !== 'MTK Vendor Intro failed') return undefined;
          // Yes, then the drive switched on, as the user does.
          powerOnTimer = setTimeout(() => {
            trace.push(`${at()}  the drive switched on (the kit), ${afterYes} ms after Yes`);
            void form.PowerOnViaComDevice().then(() => {
              escapeTimer = setTimeout(() => {
                if (tookNow()) return;
                trace.push(`${at()}  no 0x72 within ${LOOP_MS} ms of the power-on: Escape`);
                simulateKey(VK_ESCAPE, true);
                simulateKey(VK_ESCAPE, false);
              }, LOOP_MS);
            });
          }, afterYes);
          return DialogResult.Yes;
        };
        manualPower = true;
        trace.push(`${at()}  -- Intro / Device ID`);
        try {
          await form.mtkIntroButton_Click();
          await settle(form);
        } finally {
          manualPower = false;
          answerBox = null;
          clearTimeout(powerOnTimer);
          clearTimeout(escapeTimer);
          resetKeyboard();
        }
        const took = tookNow();
        attempts.push({
          powerOnAfterYesMs: afterYes,
          took,
          aborted: log().slice(logFrom).includes('Aborted by User!'),
        });
        if (took) break;
      }
      recordTiming('ltu2phat.introAttempts', attempts);
      recordTiming('ltu2phat.introMs', Math.round(performance.now() - start));
      recordTiming(
        'ltu2phat.introBoxes',
        boxes.slice(boxesBefore).map((b) => b.caption + ': ' + b.text.replace(/\s+/g, ' ')),
      );
      recordTiming('ltu2phat.radiosAfterIntro', radios());
      recordTiming('ltu2phat.flash', {
        vendor: form.flashVendorIdLabel.Text,
        device: form.flashDeviceIdLabel.Text,
        name: form.flashNameLabel.Text,
        size: form.flashSizeLabel.Text,
        type: form.flashTypeLabel.Text,
        spiLock: form.spiLockButton.Text,
      });
      recordTiming('ltu2phat.introRetried', has('Re-sending Vendor Intro'));
      noWrites();
      const st = await status();
      recordTiming('ltu2phat.statusAfterIntro', '0x' + st.toString(16));
      expect(radios(), 'Phat still selected').toEqual({ phat: true, slim: false, slim2: false });
      expect(st, 'status 0x72 (vendor mode)').toBe(0x72);
      expect(form.flashNameLabel.Text, 'a flash chip JungleFlasher knows').not.toBe('Unknown type');
      expect(form.flashNameLabel.Text, 'a flash chip').not.toBe('');
    },
    POWER_ON_AFTER_YES_MS.length * 25_000 + 30_000,
  );

  step(
    "Read twice: the same bytes; the dump is an LTU2 image whose key is the key file's",
    async () => {
      const read = async (): Promise<Uint8Array> => {
        trace.push(`${at()}  -- Read`);
        await form.mtkReadFlashButton_Click();
        await settle(form);
        return form.slotData[0]!.image.slice(0, SIZE);
      };
      let start = performance.now();
      const dump = await read();
      recordTiming('ltu2phat.readMs', Math.round(performance.now() - start));
      firstDump = dump;
      writeFileSync(join(logFolderPath(), 'LTU2-DRIVE.bin'), dump);
      const source = form.slotPointers[0]!;
      recordTiming('ltu2phat.dump', {
        md5: getHashFromBuffer(dump, dump.length),
        blank: dump.every((b) => b === 0xff),
        zero: dump.every((b) => b === 0),
        type: source.type,
        subtype: source.subtype,
        version: cString(source.firmwareVersion).trimEnd(),
        osig: cString(source.osig),
        keyOffset: '0x' + source.keyOffset.toString(16),
      });
      noWrites();
      expect(has('Aborted by User!'), 'not aborted').toBe(false);
      expect(dump.every((b) => b === 0xff) || dump.every((b) => b === 0), 'the dump is blank').toBe(false);
      dumpKey = source.key.slice(0, 16);
      const keyMatches = same(dumpKey, expectedKey!);
      recordTiming('ltu2phat.keyMatchesKeyFile', keyMatches);
      start = performance.now();
      const second = await read();
      recordTiming('ltu2phat.secondReadMs', Math.round(performance.now() - start));
      let differ = 0;
      for (let i = 0; i < SIZE; i++) if (second[i] !== firstDump[i]) differ++;
      recordTiming('ltu2phat.secondReadDifferingBytes', differ);
      noWrites();
      expect(differ, 'bytes that differ between the two reads').toBe(0);
      expect(source.type, 'the dump is an LTU2 image (type 7)').toBe(7);
      expect(keyMatches, "the dump's key is the key file's").toBe(true);
    },
    600_000,
  );

  step(
    'Outro: the drive leaves vendor mode and is identified again',
    async () => {
      await form.mtkOutroButton_Click();
      await settle(form);
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('ltu2phat.identifiedAfterOutroMs', ms);
      writeLog('ltu2-phat-drive-after-outro', driveLabels(form));
      noWrites();
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
    },
    DRIVE_BACK_MS + 30_000,
  );

  step(
    "the dump's key against the drive (VerifyDriveKey; recorded, not required)",
    async () => {
      let verified = 0;
      await form.runOperation(async () => {
        verified = await form.VerifyDriveKey(dumpKey!);
      });
      recordTiming('ltu2phat.dumpKeyVerified', verified);
      noWrites();
    },
    60_000,
  );

  step(
    'the CK3i power-cycles the drive and it comes back (run whatever happened before)',
    async () => {
      await form.runOperation(() => form.PowerCycleViaComDevice());
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('ltu2phat.identifiedAfterPowerCycleMs', ms);
      writeLog('ltu2-phat-drive-end', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      noWrites();
    },
    DRIVE_BACK_MS + 30_000,
    true,
  );
});
