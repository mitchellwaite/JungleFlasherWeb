// @vitest-environment happy-dom
//
// Hardware test, ERASES AND WRITES THE DRIVE'S FIRMWARE: it runs only when asked (JF_HW_SAMSUNG_WRITE=1), with
// the X360USB PRO (11D4:8333), a CK3i (11D4:8339) for the drive's power and a Samsung TS-H943 whose flash is
// blank (a bare PCB) attached. It is the way a user brings such a drive back, through Form1:
//
//   MTK Flash 32: the Intro button (the boot ROM takes it: status 0x70, the flash ID), Read (the dump, which must
//   be blank). FirmwareTool 32: the LT image loaded as Target (LT-sammy-v2.01.bin; not spoofed: a blank drive has
//   no key to give it). MTK Flash 32: Write ("Target has not been spoofed" answered Yes; erase, write, read back,
//   compare), the outro. Then a CK3i power cycle: the drive boots what was written and is detected as a Samsung.
//
// The "Target has not been spoofed" question is the last point before the erase, and the test answers it Yes only
// when all of these hold, else No (and nothing is erased): the status is 0x70 and the flash an SST39SF020; every
// byte of the dump just read is 0xFF or the image's own (blank flash, or an earlier run's write of this image that
// stopped), or the dump is byte for byte the backup named by JF_HW_SAMSUNG_BACKUP (a read-only run's SAM-OFW.bin,
// for a drive whose flash holds something else); the Target is a Samsung, LT v2.01, and its MD5 is the one
// JungleFlasher expects of LT-sammy-v2.01.bin. Every other question is answered No; OK boxes are recorded.
//
// Every adapter packet of the flash (0x55 read, 0x56 write) is timed, and a failed one recorded (its command,
// bank, page, offset, result, the reply's 6-byte header and how long it took) in timings.json: never data bytes.
//
// The image is the user's, in JF_HW_FIRMWARE (default tests/firmware, which git ignores), and is never printed.
// The log written to the log folder has every key-like hex string redacted; the dump is left there as SAM-OFW.bin.
// If the flash was erased and the write didn't verify, the last step still power-cycles the drive (and fails):
// WriteParallelFlashChip writes page 0 of bank 0, the reset vector, last, so a write that stops leaves the drive to
// its boot ROM, which takes the intro again (measured 2026-12-12 on the user's PCB, after two failed writes); a
// retry starts from the Intro. The outro is skipped then: measured on the same PCB, when the drive stops answering
// mid-write the adapter blocks inside the write packet and takes no packet for minutes, while the CK3i, a device of
// its own, still switches the power.
//
// After the flash the drive's key is the image's (a blank key record): a blank PCB's own key went with its flash.
//
// JF_HW_SIM=1 runs the same steps on the simulator (the `samsung-blank` drive and a CK3i), with a synthetic LT
// v2.01 image (its MD5 isn't the real image's, so that check is skipped there).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { cString } from '../../src/firmware/slot';
import { DialogResult, MessageBoxButtons } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';
import { setUsbBackend } from '../../src/usb/device';
import { buildSamsungImage, createMockBackend } from '../../src/usb/sim';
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

const TARGET_NAME = 'LT-sammy-v2.01.bin';
/** The MD5 JungleFlasher expects of LT-sammy-v2.01.bin (AutoLoadLtPlusTarget's table, src/firmware/ltplus.ts). */
const TARGET_MD5 = 'd66252800c1c072bc612f2f72d1e3c76';
const firmwareDir = process.env['JF_HW_FIRMWARE'] ?? join(process.cwd(), 'tests', 'firmware');
const targetPath = join(firmwareDir, TARGET_NAME);
const backupName = process.env['JF_HW_SAMSUNG_BACKUP'];

const sim = process.env['JF_HW_SIM'] === '1';
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const requested = process.env['JF_HW_SAMSUNG_WRITE'] === '1';
const skipReason = sim
  ? null
  : !requested
    ? 'set JF_HW_SAMSUNG_WRITE=1 to run it (it erases and rewrites the Samsung firmware)'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : !existsSync(targetPath)
          ? `${TARGET_NAME} must be in ${firmwareDir} (JF_HW_FIRMWARE)`
          : backupName !== undefined && !existsSync(join(firmwareDir, backupName))
            ? `${backupName} (JF_HW_SAMSUNG_BACKUP) must be in ${firmwareDir}`
            : null;
const title = titleWithSkip(
  sim
    ? 'Samsung on the SIMULATOR: intro, read, write LT v2.01 unspoofed, power cycle, detection'
    : 'Samsung TS-H943 (blank flash): intro, read, write LT v2.01, power cycle, detection (WRITES THE DRIVE)',
  skipReason,
);

/** How long to wait for the drive's firmware to answer detection. */
const DRIVE_BACK_MS = 60_000;

/** Every hex string that could be a key (32 digits, or 8 or more bytes in a row), replaced. */
function redact(text: string): string {
  return text
    .replace(/\b[0-9A-Fa-f]{32}\b/g, '<32 hex digits redacted>')
    .replace(/(?:\b[0-9A-Fa-f]{2}\b[ \t-]*){8,}/g, '<hex redacted> ');
}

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
  stop(): Promise<void>;
}

async function startSimulatedForm(): Promise<FlashForm> {
  localStorage.clear();
  resetUsbState();
  stubMessageBoxes();
  setUsbBackend(createMockBackend(new URLSearchParams('mock=samsung-blank&kit=ck3i')).backend);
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
  let hw: FlashForm;
  let form: Form1;
  const boxes: { caption: string; text: string; answer: string }[] = [];
  let safeToGoOn = true;
  let logStart = 0;
  let image: Uint8Array = new Uint8Array();
  let backup: Uint8Array | null = null;
  /** Set when the erase starts; cleared again once the write is verified. */
  let flashAtRisk = false;
  /** The checks before the erase passed (the erase stub refuses to run otherwise). */
  let checksPassed = false;
  /** The last power cycle was made, and the drive was found running LT. */
  let bootedLt = false;
  /** The flash's adapter packets: counts and times, and the failed ones. */
  const packetStats: Record<string, { count: number; totalMs: number; maxMs: number }> = {};
  const packetFailures: Record<string, unknown>[] = [];
  const t0 = performance.now();
  /** Why the "Target has not been spoofed" question was answered No, if it was. */
  const refusals: string[] = [];

  const log = (): string => form.logTextBox.Text;
  const stepLog = (): string => log().slice(logStart);
  const has = (text: string): boolean => stepLog().includes(text);
  function saveLogs(): void {
    writeLog('samsung-flash', redact(log()));
    writeLog(
      'samsung-flash-boxes',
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

  /** The checks before the erase: the "Target has not been spoofed" question's answer. */
  function writeAnswer(): DialogResult {
    const target = form.slotPointers[1]!;
    const dump = form.slotData[2]!.image.slice(0, 0x40000);
    if (backup) {
      if (differing(dump, backup) !== 0)
        refusals.push(`the dump differs from ${backupName} in ${differing(dump, backup)} bytes`);
    } else {
      // Blank, or part of this very image (an earlier run's write that stopped): nothing else is lost by the erase.
      let foreign = 0;
      for (let i = 0; i < dump.length; i++) if (dump[i] !== 0xff && dump[i] !== image[i]) foreign++;
      if (foreign)
        refusals.push(`the dump has ${foreign} bytes that are neither 0xFF nor the image's (and no backup)`);
    }
    if (form.flashNameLabel.Text !== 'SST(SST39SF020)')
      refusals.push(`the flash is "${form.flashNameLabel.Text}"`);
    if (target.type !== 1) refusals.push(`the Target is type ${target.type}`);
    if (cString(target.firmwareVersion).trimEnd() !== 'LT v2.01')
      refusals.push(`the Target is "${cString(target.firmwareVersion).trimEnd()}"`);
    const written = form.slotData[1]!.image.slice(0, 0x40000);
    const md5 = getHashFromBuffer(written, written.length);
    if (!sim && md5 !== TARGET_MD5) refusals.push(`the Target's MD5 is ${md5}`);
    if (differing(written, image) !== 0) refusals.push('the Target buffer is not the image as loaded');
    recordTiming('samsungFlash.target', {
      md5,
      version: cString(target.firmwareVersion).trimEnd(),
      subtype: target.subtype,
      keyOffset: '0x' + target.keyOffset.toString(16),
    });
    recordTiming('samsungFlash.writeRefusals', refusals);
    checksPassed = refusals.length === 0;
    return checksPassed ? DialogResult.Yes : DialogResult.No;
  }

  beforeAll(async () => {
    hw = sim ? await startSimulatedForm() : await startHardwareForm();
    form = hw.form;
    image = sim
      ? buildSamsungImage({ lt201: true, seed: 9, keys: [new Uint8Array(16), new Uint8Array(16).fill(0xff)] })
      : new Uint8Array(readFileSync(targetPath));
    if (backupName !== undefined) backup = new Uint8Array(readFileSync(join(firmwareDir, backupName)));
    recordTiming('samsungFlash.imageMd5', getHashFromBuffer(image, image.length));
    vi.spyOn(MessageBox, 'Show').mockImplementation(
      (text: string, caption?: string, buttons?: MessageBoxButtons) => {
        const question = buttons === MessageBoxButtons.YesNo || buttons === MessageBoxButtons.YesNoCancel;
        const answer = text.startsWith('Target has not been spoofed')
          ? writeAnswer()
          : question
            ? DialogResult.No
            : DialogResult.OK;
        boxes.push({ caption: caption ?? '', text, answer: DialogResult[answer] ?? String(answer) });
        return Promise.resolve(answer);
      },
    );
    // The flash's adapter packets, timed; a failed one recorded with its reply's header.
    const transfer = form.TransferX360UsbPacket.bind(form);
    vi.spyOn(form, 'TransferX360UsbPacket').mockImplementation(
      async (out: Uint8Array, outLen: number, in_: Uint8Array, inLen: number) => {
        const cmd = out[0] ?? 0;
        if (cmd !== 0x55 && cmd !== 0x56) return transfer(out, outLen, in_, inLen);
        in_.fill(0, 0, 6);
        const start = performance.now();
        const result = await transfer(out, outLen, in_, inLen);
        const ms = performance.now() - start;
        const stats = (packetStats[cmd === 0x55 ? 'read' : 'write'] ??= { count: 0, totalMs: 0, maxMs: 0 });
        stats.count++;
        stats.totalMs += ms;
        stats.maxMs = Math.max(stats.maxMs, ms);
        if (result !== 1 || in_[0] !== cmd || in_[1] !== 0x70)
          packetFailures.push({
            cmd: '0x' + cmd.toString(16),
            bank: out[5] ?? 0,
            page: out[4] ?? 0,
            offset: out[3] ?? 0,
            length: out[2] ?? 0,
            result,
            reply: Array.from(in_.subarray(0, 6), (b) => b.toString(16).padStart(2, '0')).join(' '),
            ms: Math.round(ms),
            at: Math.round(performance.now() - t0),
          });
        return result;
      },
    );
    // The erase and the write, timed; the erase marks the flash at risk. An erase not preceded by the checks (a path
    // that skips the question) is refused.
    const erase = form.EraseParallelFlashChip.bind(form);
    vi.spyOn(form, 'EraseParallelFlashChip').mockImplementation(async () => {
      if (!checksPassed) throw new Error('an erase without the checks before it: refused');
      flashAtRisk = true;
      const start = performance.now();
      await erase();
      recordTiming('samsungFlash.eraseMs', Math.round(performance.now() - start));
    });
    const write = form.WriteParallelFlashChip.bind(form);
    vi.spyOn(form, 'WriteParallelFlashChip').mockImplementation(async () => {
      const start = performance.now();
      const result = await write();
      recordTiming('samsungFlash.write', { result, ms: Math.round(performance.now() - start) });
      return result;
    });
    await selectCk3i(form);
    // A blank drive is never identified: this only records whether it was.
    const ms = await waitForDrive(form, 20_000);
    recordTiming('samsungFlash.driveIdentifiedMs', ms);
  }, 90_000);

  afterAll(async () => {
    recordTiming('samsungFlash.packets', packetStats);
    recordTiming('samsungFlash.packetFailures', packetFailures.slice(0, 40));
    recordTiming('samsungFlash.packetFailureCount', packetFailures.length);
    if (form) saveLogs();
    await hw?.stop();
  });

  step(
    'the drive is not running a firmware (blank flash); no working folder',
    async () => {
      writeLog('samsung-flash-drive-before', driveLabels(form));
      expect(form.hasBackupFolder, 'no working folder (it would start AutoFlashSamsung)').toBe(false);
      // A drive whose firmware runs takes the intro only after the Sammy unlock: not this test's drive.
      expect(
        driveIdentified(form) && log().includes('Drive is Samsung.. '),
        `a drive whose firmware runs (labels: ${driveLabels(form)}); this test is for blank flash`,
      ).toBe(false);
    },
    10_000,
  );

  step(
    'the Intro button: status 0x70 and the SST39SF020',
    async () => {
      await form.mtkIntroButton_Click();
      await settle(form);
      let status = 0;
      await form.runOperation(async () => {
        status = await form.GetPortStatus();
      });
      recordTiming('samsungFlash.status', '0x' + status.toString(16));
      recordTiming('samsungFlash.flashName', form.flashNameLabel.Text);
      expect(status, `status 0x70 (log: ${redact(stepLog()).slice(-300)})`).toBe(0x70);
      expect(form.flashNameLabel.Text).toBe('SST(SST39SF020)');
    },
    60_000,
  );

  step(
    'Read: the dump (blank, or the named backup)',
    async () => {
      const start = performance.now();
      await form.mtkReadFlashButton_Click();
      await settle(form);
      recordTiming('samsungFlash.readMs', Math.round(performance.now() - start));
      expect(has('Reading Bank 3: ................'), 'all four banks read').toBe(true);
      expect(has('Read Failed!'), 'no failed page').toBe(false);
      const dump = form.slotData[2]!.image.slice(0, 0x40000);
      writeFileSync(join(logFolderPath(), 'SAM-OFW.bin'), dump);
      recordTiming('samsungFlash.dump', {
        md5: getHashFromBuffer(dump, dump.length),
        blank: dump.every((b) => b === 0xff),
      });
    },
    300_000,
  );

  step(
    'FirmwareTool 32: the LT image loaded as Target',
    async () => {
      expect(await form.LoadFirmwareFile(new File([new Uint8Array(image)], TARGET_NAME), 1)).toBe(1);
      const target = form.slotPointers[1]!;
      expect(target.type, 'a Samsung image').toBe(1);
      expect(cString(target.firmwareVersion).trimEnd()).toBe('LT v2.01');
      // So WriteFlashByStatus asks "Target has not been spoofed": the question the checks answer.
      expect(form.isTargetSpoofed).toBe(false);
      expect(form.is0800FirmwareLoaded).toBe(false);
    },
    30_000,
  );

  step(
    'Write: erase, write, verify (the "not spoofed" question answered by the checks)',
    async () => {
      const start = performance.now();
      await form.mtkWriteFlashButton_Click();
      await settle(form);
      recordTiming('samsungFlash.writeFlowMs', Math.round(performance.now() - start));
      recordTiming(
        'samsungFlash.boxes',
        boxes.map((b) => `${b.caption} -> ${b.answer}: ${b.text.replace(/\s+/g, ' ')}`),
      );
      expect(refusals, 'the checks before the erase').toEqual([]);
      expect(has('Writing target buffer to flash'), 'the write started').toBe(true);
      expect(has('Write Failed!'), 'every page written').toBe(false);
      expect(has('Write Verify Failed !'), 'no failed verify').toBe(false);
      expect(has('Write verified OK !'), 'the write verified').toBe(true);
      flashAtRisk = false;
    },
    600_000,
  );

  step(
    'the outro, a CK3i power cycle: the drive boots LT and is detected as a Samsung',
    async () => {
      await form.mtkOutroButton_Click();
      await settle(form);
      await form.runOperation(() => form.PowerCycleViaComDevice());
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('samsungFlash.identifiedAfterPowerCycleMs', ms);
      writeLog('samsung-flash-drive-after', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(log().includes('Drive is Samsung.. '), '"Drive is Samsung.. " in the log').toBe(true);
      bootedLt = true;
    },
    DRIVE_BACK_MS + 60_000,
  );

  step(
    'a last CK3i power cycle if a step failed before (run whatever happened)',
    async () => {
      if (flashAtRisk) {
        // No outro (the adapter may be blocked): the CK3i alone, then the failure.
        await form.runOperation(() => form.PowerCycleViaComDevice());
        recordTiming('samsungFlash.powerCycledAfterFailedWrite', true);
        throw new Error(
          'The flash was erased and the write did not verify. The drive was power-cycled: its boot ROM takes the ' +
            'intro, so the run can be repeated (the adapter may need minutes, or a replug, to take packets again).',
        );
      }
      if (bootedLt) return; // the previous step power-cycled it and found the drive
      await form.mtkOutroButton_Click();
      await settle(form);
      await form.runOperation(() => form.PowerCycleViaComDevice());
      recordTiming('samsungFlash.identifiedAtTheEndMs', await waitForDrive(form, 20_000));
      writeLog('samsung-flash-drive-end', driveLabels(form));
    },
    90_000,
    true,
  );
});
