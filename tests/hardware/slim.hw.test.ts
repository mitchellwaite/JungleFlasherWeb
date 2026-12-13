// @vitest-environment happy-dom
//
// Hardware test, read-only: a Lite-On slim (DG-16D4S or DG-16D5S, stock or LTU/LTU2) through Form1 as the user
// would use it (phase 11). It runs only when asked (JF_HW_SLIM=1), with the X360USB PRO (11D4:8333), a CK3i
// (11D4:8339) and the drive attached.
//
// The CK3i controls the drive's power, as the user's setup does: the test turns Kit Functions on (which switches
// the drive on) and waits for the drive; at the end it power-cycles the drive with the CK3i, whatever happened
// before, so a drive left in vendor mode (or unlocked) is back to normal. It doesn't move the tray.
//
// The steps: detection (the drive must be a slim); the Slim Unlock button (the unlock password, the vendor intro,
// status 0x72 and the flash ID); two reads of the whole SPI flash in vendor mode (ReadSlimSpiFlashChip or
// ReadSlim2SpiFlashChip), compared, and the first parsed as a Source (recorded, not required); the outro, after
// which the drive is identified again; the key; the CK3i power cycle. The key step depends on the drive: on a
// DG-16D4S, SlimKey must get the drive's key and VerifyDriveKey must accept it. On a DG-16D5S, SlimKey fails in the
// original's own path (it sends the D4S unlock packet and reads the D4S key block), so its result is only recorded;
// what must pass there is VerifyDriveKey (the D5S's key challenge, page 0x28) with the key the dump parsed to, when
// the drive runs LTU or LTU2 (whose key is in the flash).
//
// JF_HW_SLIM_LOCKED=1 is for a stock DG-16D4S whose SPI status register is locked (0x8C), as the user's stock boards
// are: of these steps only the unlock, the vendor intro, the status read, the outro and the key work on it. The
// steps then are: detection; SlimKey (the drive's key, checked by the drive, the key sector and the serial); the
// Slim radio button and MTK Flash 32's Intro / Device ID button (the vendor intro without the unlock password, which
// the user's 0225 refuses: status 0x72; the flash ID is recorded, not required) and the SPI status register, which
// must read 0x8C; the outro; the key SlimKey got, checked against the drive again with VerifyDriveKey; the CK3i
// power cycle. The flash is not read.
//
// Nothing is written to the drive. The D4S's own Read button is not used: its online dump erases and rewrites the
// flash sector at 0x3E000 ("Updating flash for on-line dump."). Every method that erases or writes the flash,
// writes the SPI status register (the SPI lock and unlock) or writes a drive key is replaced by a stub that only
// counts, and the test fails if any was called. Questions are answered No: PromptUnlockSlimSpi's "resend clear
// Spi Status Register", so a protected status register stays as it is, and SlimKey's "Do you wish to send Unlock
// to Slim", as a user does for a DG-16D4S (the user, 2026-12-13; their stock 0225 refuses the unlock packet). No
// working folder is set, so SlimKey's saves have no folder; in Node they have no file picker either and are logged
// as not saved.
//
// The drive key is never printed: the logs written to the log folder have every hex dump and key-like string
// redacted, and timings.json has the dump's MD5, not its bytes. The dump is left in the log folder as
// SLIM-SPI.bin (outside the repository).
//
// JF_HW_SIM=1 runs the same steps on the simulator (JF_HW_SLIM_PROFILE, default `liteon-slim`, or
// `liteon-slim-locked` with JF_HW_SLIM_LOCKED=1, and a CK3i).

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
const locked = process.env['JF_HW_SLIM_LOCKED'] === '1';
const simProfile = process.env['JF_HW_SLIM_PROFILE'] ?? (locked ? 'liteon-slim-locked' : 'liteon-slim');
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const requested = process.env['JF_HW_SLIM'] === '1';
const skipReason = sim
  ? null
  : !requested
    ? 'set JF_HW_SLIM=1 to run it (a Lite-On slim on the X360USB PRO, its power on a CK3i)'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : null;
const title = titleWithSkip(
  sim
    ? `Lite-On slim on the SIMULATOR (${simProfile})`
    : 'Lite-On slim: unlock, flash ID, read twice, outro, SlimKey, power cycle (read-only; the CK3i powers the drive)',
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

interface SlimForm {
  form: Form1;
  stop(): Promise<void>;
}

async function startSimulatedForm(): Promise<SlimForm> {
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

/**
 * The ways from these steps to the drive's flash, its SPI status register or its key, with what each returns
 * when it fails (so a caller stops): stubbed, counted, never run.
 */
const FORBIDDEN: Readonly<Record<string, unknown>> = {
  EraseSlimSpiFlashChip: 0,
  EraseSlim2SpiFlashChip: 0,
  WriteSlimSpiFlashChip: 1,
  WriteSlim2SpiFlashChip: 1,
  EraseSlimSpiSector3E000: 0,
  WriteSlimSpiSector3E000: 0,
  UnlockSlimSpiStatus: 0,
  LockSlimSpiStatus: 0,
  WriteDriveKeySlim2: undefined,
  ReadFlashSlimOnline: undefined,
  WriteSlimFirmware: undefined,
  WriteSlim2Firmware: undefined,
  SendLiteOnErase: 0,
};

describe.skipIf(skipReason !== null)(title, () => {
  let hw: SlimForm;
  let form: Form1;
  const boxes: { caption: string; text: string }[] = [];
  const forbidden: Record<string, number> = Object.fromEntries(Object.keys(FORBIDDEN).map((k) => [k, 0]));
  let safeToGoOn = true;
  let logStart = 0;
  let isSlim2 = false;
  let firstDump: Uint8Array | null = null;
  /** The key the first dump parsed to (LTU and LTU2 keep it in the flash), or null. */
  let dumpKey: Uint8Array | null = null;
  /** The key SlimKey got (JF_HW_SLIM_LOCKED), checked against the drive at the end; never printed. */
  let slimKey: Uint8Array | null = null;

  const log = (): string => form.logTextBox.Text;
  const stepLog = (): string => log().slice(logStart);
  const has = (text: string): boolean => stepLog().includes(text);
  const noWrites = (): void => {
    const called = Object.entries(forbidden).filter(([, n]) => n > 0);
    expect(called, 'no erase, write, SPI status write or key write was called').toEqual([]);
  };
  const trace: string[] = [];
  const t0 = performance.now();
  const at = (): string => (performance.now() - t0).toFixed(0).padStart(7) + ' ms';
  function saveLogs(): void {
    writeLog('slim', redact(log()));
    writeLog('slim-boxes', redact(boxes.map((b) => `[${b.caption}]\n${b.text}\n`).join('\n')));
    writeLog('slim-trace', redact(trace.join('\n')));
  }
  /** Records each call of Form1's method `name` (its result and how long it took) in the trace. */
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

  beforeAll(async () => {
    hw = sim ? await startSimulatedForm() : await startHardwareForm();
    form = hw.form;
    vi.spyOn(MessageBox, 'Show').mockImplementation(
      (text: string, caption?: string, buttons?: MessageBoxButtons) => {
        boxes.push({ caption: caption ?? '', text });
        const question = buttons === MessageBoxButtons.YesNo || buttons === MessageBoxButtons.YesNoCancel;
        return Promise.resolve(question ? DialogResult.No : DialogResult.OK);
      },
    );
    const methods = form as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const [name, failure] of Object.entries(FORBIDDEN)) {
      vi.spyOn(methods, name).mockImplementation(() => {
        forbidden[name]!++;
        trace.push(`${at()}  ${name} CALLED (stubbed)`);
        return Promise.resolve(failure);
      });
    }
    for (const name of [
      'IdentifySelectedDrive',
      'DetectDriveMake',
      'DetectSlimDG16D4S',
      'DetectSlimDG16D5S',
      'ReadSlimInquiry',
      'SendSlimUnlockPassword',
      'SendSlimUnlockPasswordD5S',
      'SendSlimVendorIntro',
      'SendSlim2VendorIntro',
      'ReadSlimSpiFlashId',
      'ReadSlim2SpiFlashId',
      'UpdateSlimSpiLockButton',
      'UpdateSlim2SpiLockButton',
      'ReadSlimDriveKey',
      'ReadDriveBlockSecure',
      'ReadSecureModePage',
      'VerifyDriveKey',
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
    trace.push(`${at()}  Kit Functions on, the CK3i selected`);
    await selectCk3i(form);
    trace.push(`${at()}  waiting for the drive`);
    const ms = await waitForDrive(form, DRIVE_BACK_MS);
    recordTiming('slim.driveIdentifiedMs', ms);
  }, DRIVE_BACK_MS + 30_000);

  afterAll(async () => {
    if (form) saveLogs();
    await hw?.stop();
  });

  step(
    'the drive is a Lite-On slim; no working folder and no Target',
    async () => {
      writeLog('slim-drive-before', driveLabels(form));
      recordTiming('slim.labels', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(log().includes('Drive is Slim Lite-On.. '), '"Drive is Slim Lite-On.. " in the log so far').toBe(
        true,
      );
      isSlim2 = form.keyDriveModelLabel.Text.startsWith('DG-16D5S');
      recordTiming('slim.model', form.keyDriveModelLabel.Text);
      recordTiming('slim.radio', {
        slim: form.slimCommandsRadioButton.Checked,
        slim2: form.slim2CommandsRadioButton.Checked,
      });
      expect(form.hasBackupFolder, 'no working folder').toBe(false);
      expect(form.slotPointers[1]?.type ?? 0, 'no Target').toBe(0);
      if (locked) expect(isSlim2, 'JF_HW_SLIM_LOCKED is for a DG-16D4S').toBe(false);
    },
    30_000,
  );

  if (locked)
    step(
      "SlimKey gets the drive's key (verified by the drive), its key sector and its serial",
      async () => {
        const boxesBefore = boxes.length;
        const start = performance.now();
        trace.push(`${at()}  -- SlimKey`);
        await form.slimKeyButton_Click();
        await settle(form);
        recordTiming('slim.slimKeyMs', Math.round(performance.now() - start));
        recordTiming(
          'slim.slimKeyBoxes',
          boxes.slice(boxesBefore).map((b) => b.caption + ': ' + b.text.replace(/\s+/g, ' ')),
        );
        noWrites();
        const source = form.slotPointers[0]!;
        recordTiming('slim.slimKey', {
          failed: has('SlimKey extraction failed!') || has('extraction aborted'),
          keyVerified: has('is verified, Thanks C4eva'),
          keySectorVerified: has('Key Sector verified.'),
          hashKnown: !has('Unknown Hash'),
          sourceType: source.type,
          sourceSubtype: source.subtype,
          sourceOsig: cString(source.osig),
        });
        expect(has('SlimKey extraction failed!'), 'no "SlimKey extraction failed!"').toBe(false);
        expect(has('extraction aborted'), 'not aborted').toBe(false);
        expect(has('is verified, Thanks C4eva'), 'the drive verified the key').toBe(true);
        expect(has('Key Sector verified.'), 'the key sector verified').toBe(true);
        slimKey = form.slotPointers[2]!.key.slice(0, 16);
        // SlimKey leaves vendor mode itself; the drive must answer again before the Slim Unlock button.
        const ms = await waitForDrive(form, DRIVE_BACK_MS);
        recordTiming('slim.identifiedAfterSlimKeyMs', ms);
        expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      },
      DRIVE_BACK_MS + 300_000,
    );

  step(
    locked
      ? 'the vendor intro (Slim selected, Intro / Device ID): status 0x72, and the SPI status register reads 0x8C'
      : 'the Slim Unlock button unlocks the drive: status 0x72 and the flash identified',
    async () => {
      const boxesBefore = boxes.length;
      const start = performance.now();
      if (locked) {
        // The vendor intro as the user sends it to a DG-16D4S: Slim selected, then Intro / Device ID.
        trace.push(`${at()}  -- Slim selected, the Intro / Device ID button`);
        form.slimCommandsRadioButton.Checked = true;
        await form.mtkIntroButton_Click();
      } else {
        trace.push(`${at()}  -- the Slim Unlock button`);
        await form.slimUnlockButton_Click();
      }
      await settle(form);
      recordTiming('slim.unlockMs', Math.round(performance.now() - start));
      // The intros the step sent and the status each got: a refused first intro (0x51 on the user's 0225 after
      // SlimKey) is retried by the original's own loop, with a CK3i power cycle.
      recordTiming('slim.introRetried', has('Re-sending Vendor Intro'));
      recordTiming(
        'slim.unlockBoxes',
        boxes.slice(boxesBefore).map((b) => b.caption + ': ' + b.text.replace(/\s+/g, ' ')),
      );
      recordTiming('slim.flash', {
        vendor: form.flashVendorIdLabel.Text,
        device: form.flashDeviceIdLabel.Text,
        name: form.flashNameLabel.Text,
        size: form.flashSizeLabel.Text,
        type: form.flashTypeLabel.Text,
        spiLock: form.spiLockButton.Text,
      });
      noWrites();
      const st = await status();
      recordTiming('slim.statusAfterUnlock', '0x' + st.toString(16));
      expect(st, 'status 0x72 (vendor mode)').toBe(0x72);
      if (locked) {
        // ReadSlimSpiStatus: RDSR through the vendor mode's SPI buffer (a read).
        let spiStatus = -1;
        await form.runOperation(async () => {
          spiStatus = await form.ReadSlimSpiStatus();
        });
        recordTiming('slim.spiStatus', '0x' + spiStatus.toString(16));
        noWrites();
        expect(spiStatus, 'the SPI status register (locked: 0x8C)').toBe(0x8c);
        return;
      }
      expect(form.flashNameLabel.Text, 'a flash chip JungleFlasher knows').not.toBe('Unknown type');
    },
    120_000,
  );

  if (!locked)
    step(
      'two reads of the SPI flash in vendor mode give the same bytes',
      async () => {
        const read = async (): Promise<number> => {
          let result = -1;
          await form.runOperation(async () => {
            result = isSlim2 ? await form.ReadSlim2SpiFlashChip() : await form.ReadSlimSpiFlashChip();
          });
          return result;
        };
        let start = performance.now();
        expect(await read(), 'the first read completed').toBe(0);
        recordTiming('slim.readMs', Math.round(performance.now() - start));
        const dump = form.slotData[2]!.image.slice(0, 0x40000);
        firstDump = dump;
        writeFileSync(join(logFolderPath(), 'SLIM-SPI.bin'), dump);
        recordTiming('slim.dump', {
          md5: getHashFromBuffer(dump, dump.length),
          blank: dump.every((b) => b === 0xff),
          zero: dump.every((b) => b === 0),
        });
        // Parsed as the Source, as a file opened in FirmwareTool 32 would be: recorded, not required (a stock D4S's
        // flash may not read back as an image JungleFlasher knows).
        const parsed = await form.LoadFirmwareBuffer('SLIM-SPI.bin', 0, dump.slice());
        const source = form.slotPointers[0]!;
        recordTiming('slim.dumpParsed', {
          result: parsed,
          type: source.type,
          subtype: source.subtype,
          version: cString(source.firmwareVersion).trimEnd(),
          osig: cString(source.osig),
          keyOffset: '0x' + source.keyOffset.toString(16),
        });
        if (parsed === 1 && (source.type === 6 || source.type === 7)) dumpKey = source.key.slice(0, 16);
        start = performance.now();
        expect(await read(), 'the second read completed').toBe(0);
        recordTiming('slim.secondReadMs', Math.round(performance.now() - start));
        const second = form.slotData[2]!.image.slice(0, 0x40000);
        let differ = 0;
        for (let i = 0; i < second.length; i++) if (second[i] !== firstDump[i]) differ++;
        recordTiming('slim.secondReadDifferingBytes', differ);
        expect(differ, 'bytes that differ between the two reads').toBe(0);
        expect(has('Aborted by User!'), 'not aborted').toBe(false);
        noWrites();
      },
      600_000,
    );

  step(
    'the outro takes the drive out of vendor mode and it is identified again',
    async () => {
      await form.mtkOutroButton_Click();
      await settle(form);
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('slim.identifiedAfterOutroMs', ms);
      writeLog('slim-drive-after-outro', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      noWrites();
    },
    DRIVE_BACK_MS + 30_000,
  );

  if (locked)
    step(
      'the key SlimKey got verifies on the drive (VerifyDriveKey)',
      async () => {
        expect(slimKey, 'SlimKey got a key').not.toBe(null);
        let verified = 0;
        await form.runOperation(async () => {
          verified = await form.VerifyDriveKey(slimKey!);
        });
        recordTiming('slim.slimKeyVerifiedAgain', verified);
        noWrites();
        expect(verified, 'the key verifies on the drive').toBe(1);
      },
      60_000,
    );
  else
    step(
      "the drive's key: SlimKey on a D4S, the dump's key on an LTU/LTU2 D5S; VerifyDriveKey accepts it",
      async () => {
        // A D5S: first the key the dump parsed to, if it runs LTU or LTU2 (SlimKey fails on a D5S in the original's
        // own path and leaves it in vendor mode, which the power cycle after this step clears).
        let dumpKeyVerified: number | null = null;
        if (isSlim2) {
          recordTiming('slim.dumpKeyFound', dumpKey !== null);
          if (dumpKey !== null) {
            await form.runOperation(() => form.IdentifySelectedDrive());
            let verified = 0;
            await form.runOperation(async () => {
              verified = await form.VerifyDriveKey(dumpKey!);
            });
            dumpKeyVerified = verified;
            recordTiming('slim.dumpKeyVerified', verified);
          }
        }
        const boxesBefore = boxes.length;
        const start = performance.now();
        trace.push(`${at()}  -- SlimKey`);
        await form.slimKeyButton_Click();
        await settle(form);
        recordTiming('slim.slimKeyMs', Math.round(performance.now() - start));
        recordTiming(
          'slim.slimKeyBoxes',
          boxes.slice(boxesBefore).map((b) => b.caption + ': ' + b.text.replace(/\s+/g, ' ')),
        );
        noWrites();
        const slimKeyFailed = has('SlimKey extraction failed!') || has('extraction aborted');
        recordTiming('slim.slimKeyFailed', slimKeyFailed);
        if (isSlim2) {
          if (dumpKeyVerified !== null)
            expect(dumpKeyVerified, "the dump's key verifies on the drive").toBe(1);
          return;
        }
        expect(slimKeyFailed, 'SlimKey neither failed nor was aborted').toBe(false);
        // The key the drive gave, checked against the drive once more (as Verify Key does).
        let verified = 0;
        await form.runOperation(async () => {
          verified = await form.VerifyDriveKey(form.slotPointers[2]!.key);
        });
        recordTiming('slim.slimKeyVerified', verified);
        expect(verified, 'the key verifies on the drive').toBe(1);
      },
      300_000,
    );

  step(
    'the CK3i power-cycles the drive and it comes back (run whatever happened before)',
    async () => {
      await form.runOperation(() => form.PowerCycleViaComDevice());
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('slim.identifiedAfterPowerCycleMs', ms);
      writeLog('slim-drive-end', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      noWrites();
    },
    DRIVE_BACK_MS + 30_000,
    true,
  );
});
