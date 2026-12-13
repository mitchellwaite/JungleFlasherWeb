// @vitest-environment happy-dom
//
// Hardware test, read-only: the LTU2 path for a DG-16D5S whose vendor mode can't be reached (the user's PCB,
// 2026-12-13), through Form1 as the user would take it. It runs only when asked (JF_HW_LTU2=1), with the X360USB
// PRO (11D4:8333), a CK3i (11D4:8339) and the drive's PCB attached.
//
// The CK3i controls the drive's power: Kit Functions on at the start (which switches the drive on; bringDriveUp:
// up to 60 s for a cold drive, then at most two power cycles), a power cycle at the end, whatever happened before,
// then (stop()) the CK3i back in manual mode.
//
// The steps: detection (a DG-16D5S); FirmwareTool 32's Open Target Firmware with the LTU2 image (type 7); the
// Target menu's Key C/R with the console's exports, Key.bin and C-R.bin (the Load RGH Exports dialog): the image is
// patched with them and re-parsed, the drive verifies the Target's key (VerifyDriveKey, the D5S's page 0x28
// challenge), MODE SENSE page 0x25 gives the drive's key, the six RAM blocks are read over the secure channel into
// 0x1FF00, the image is re-parsed again and saved. The checks on what was saved: the C-R block, the key's sixteen
// scattered bytes and the RAM blocks are where the original puts them and nothing else changed; the RAM blocks,
// read a second time, are the same; the serial the re-parse takes from them (INQUIRY bytes 96 to 115, and the
// IDENTIFY serial, byte-swapped) is the drive's own; the Target's key verifies on the drive again. Then the CK3i
// power cycle.
//
// Nothing is written to the drive and no vendor mode is entered: every vendor intro, unlock password, erase, write,
// SPI status write and key write is replaced by a stub that only counts, and the test fails if any was called.
// Questions are answered No.
//
// The files come from the firmware folder (tests/firmware, git-ignored; JF_HW_FIRMWARE): JF_HW_LTU2_TARGET
// (default LTU2-1532-v1.0.bin), and Key.bin and C-R.bin from JF_HW_LTU2_EXPORTS (default the folder slim-d5s; the
// key file's name is matched without case). The saved blob is left in the log folder as LTU2-KeyCR.bin (outside the
// repository); timings.json has its MD5, not its bytes. The drive key is never printed: the logs are redacted.
//
// JF_HW_SIM=1 runs the same steps on the simulator (`liteon-slim2` and a CK3i) with a synthetic LTU2 image and
// synthetic exports.

import { join } from 'node:path';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { cString } from '../../src/firmware/slot';
import { DialogResult, MessageBoxButtons } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { MessageBox } from '../../src/forms/messagebox';
import { KeyCR } from '../../src/dialogs/keyCr';
import { ltu2Sig1175_d } from '../../src/generated/data/form1_data';
import { setUsbBackend } from '../../src/usb/device';
import { createMockBackend } from '../../src/usb/sim';
import { SIM_SLIM2_KEY } from '../../src/usb/sim/slimsecure';
import { resetUsbState, stubMessageBoxes } from '../app/helpers';
import { FakeFile } from '../app/fakeFolder';
import { filler, KEY_SCATTER, signatureImage } from '../app/firmwareImages';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  BRING_UP_MS,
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

/** The file pickers: each open takes the next queued file; the save gets a FakeFile that keeps what was written. */
const picker = vi.hoisted(() => ({
  queue: [] as File[],
  opened: [] as string[],
  save: null as unknown,
  saves: 0,
}));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  openFileDialog: () => {
    const file = picker.queue.shift();
    if (file) picker.opened.push(file.name);
    return Promise.resolve(file ? { file } : null);
  },
  saveFileDialog: () => {
    picker.saves++;
    return Promise.resolve(picker.save);
  },
}));

const sim = process.env['JF_HW_SIM'] === '1';
const adapter = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const ck3i = sim ? undefined : await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
const requested = process.env['JF_HW_LTU2'] === '1';
const firmwareDir = process.env['JF_HW_FIRMWARE'] ?? join(process.cwd(), 'tests', 'firmware');
const targetName = process.env['JF_HW_LTU2_TARGET'] ?? 'LTU2-1532-v1.0.bin';
const exportsDir = join(firmwareDir, process.env['JF_HW_LTU2_EXPORTS'] ?? 'slim-d5s');

/** A file in `dir` whose name is `name` without regard to case, or null. */
function findFile(dir: string, name: string): string | null {
  if (!existsSync(dir)) return null;
  const found = readdirSync(dir).find((f) => f.toLowerCase() === name.toLowerCase());
  return found ? join(dir, found) : null;
}

const targetPath = sim ? null : findFile(firmwareDir, targetName);
const keyPath = sim ? null : findFile(exportsDir, 'Key.bin');
const crPath = sim ? null : findFile(exportsDir, 'C-R.bin');
const skipReason = sim
  ? null
  : !requested
    ? 'set JF_HW_LTU2=1 to run it (a DG-16D5S PCB on the X360USB PRO, its power on a CK3i, and the console exports)'
    : !adapter
      ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
      : !ck3i
        ? 'the CK3i (11D4:8339) is not attached'
        : !targetPath
          ? `${targetName} is not in ${firmwareDir}`
          : !keyPath || !crPath
            ? `Key.bin and C-R.bin are not both in ${exportsDir}`
            : null;
const title = titleWithSkip(
  sim
    ? 'LTU2 Key C/R on the SIMULATOR (liteon-slim2)'
    : 'LTU2 Key C/R on a DG-16D5S: Target, exports, key verified, RAM data, saved (read-only; the CK3i powers the drive)',
  skipReason,
);

const DRIVE_BACK_MS = 90_000;
const SIZE = 0x40000;
const CR_AT = 0x2d900;
const CR_SIZE = 0x2542;
const KEY_SECTOR = 0x1c000;
const RAM_AT = 0x1ff00;
const RAM_END = 0x1ff50;

/** Key C/R's DG-16D5S blocks for an LTU2 Target (keycr.ts, SLIM2_RAM_TYPE7): area, sector, offset, to, length, from. */
const RAM_BLOCKS = [
  [2, 0xb4, 0x60, 0x1ff00, 16, 0],
  [2, 0xb4, 0x70, 0x1ff10, 4, 0],
  [3, 8, 0xd0, 0x1ff18, 8, 8],
  [3, 8, 0xe0, 0x1ff20, 16, 0],
  [3, 8, 0xf0, 0x1ff30, 16, 0],
  [3, 9, 0x00, 0x1ff40, 16, 0],
] as const;

/** The FORBIDDEN stubs' failure values: whatever calls one stops. */
const FORBIDDEN: Readonly<Record<string, unknown>> = {
  SendSlimVendorIntro: 0,
  SendSlim2VendorIntro: 0,
  SendPhatVendorIntro: 0,
  SendSlimUnlockPassword: 0,
  SendSlimUnlockPasswordD5S: 0,
  SendBlankSlimPassword: 0,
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

/** Hex dumps (8 or more bytes in a row) and key-like strings, replaced: the log keeps its words only. */
function redact(text: string): string {
  return text
    .replace(/\b[0-9A-Fa-f]{32}\b/g, '<32 hex digits redacted>')
    .replace(/(?:\b[0-9A-Fa-f]{2}\b[ \t-]*){8,}/g, '<hex redacted> ');
}

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Waits for the operations queued so far. */
async function settle(form: Form1): Promise<void> {
  await form.runOperation(async () => {});
}

interface Ltu2Form {
  form: Form1;
  stop(): Promise<void>;
}

async function startSimulatedForm(): Promise<Ltu2Form> {
  localStorage.clear();
  resetUsbState();
  stubMessageBoxes();
  setUsbBackend(createMockBackend(new URLSearchParams('mock=liteon-slim2&kit=ck3i')).backend);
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

/** The inputs: the real files, or synthetic ones on the simulator (its own key, so the drive verifies it). */
function inputs(): { target: Uint8Array; key: Uint8Array; cr: Uint8Array; keyName: string } {
  if (sim) {
    return {
      target: signatureImage({ signature: ltu2Sig1175_d, seed: 3 }),
      key: SIM_SLIM2_KEY.slice(),
      cr: filler(9).slice(0, CR_SIZE),
      keyName: 'Key.bin',
    };
  }
  return {
    target: new Uint8Array(readFileSync(targetPath!)),
    key: new Uint8Array(readFileSync(keyPath!)),
    cr: new Uint8Array(readFileSync(crPath!)),
    keyName: keyPath!.slice(Math.max(keyPath!.lastIndexOf('/'), keyPath!.lastIndexOf('\\')) + 1),
  };
}

describe.skipIf(skipReason !== null)(title, () => {
  let hw: Ltu2Form;
  let form: Form1;
  const input = skipReason === null ? inputs() : null;
  const boxes: { caption: string; text: string }[] = [];
  const forbidden: Record<string, number> = Object.fromEntries(Object.keys(FORBIDDEN).map((k) => [k, 0]));
  let safeToGoOn = true;
  let logStart = 0;
  /** What Key C/R saved, or null. */
  let saved: Uint8Array | null = null;
  /** Whether MODE SENSE page 0x25's key was Key.bin's (recorded; never the bytes). */
  const page25: { result: number; matchesKeyFile: boolean }[] = [];
  const verifies: number[] = [];

  const log = (): string => form.logTextBox.Text;
  const stepLog = (): string => log().slice(logStart);
  const has = (text: string): boolean => stepLog().includes(text);
  const noWrites = (): void => {
    const called = Object.entries(forbidden).filter(([, n]) => n > 0);
    expect(called, 'no vendor intro, unlock, erase, write, SPI status write or key write was called').toEqual(
      [],
    );
  };
  const trace: string[] = [];
  const t0 = performance.now();
  const at = (): string => (performance.now() - t0).toFixed(0).padStart(7) + ' ms';
  function saveLogs(): void {
    writeLog('ltu2', redact(log()));
    writeLog('ltu2-boxes', redact(boxes.map((b) => `[${b.caption}]\n${b.text}\n`).join('\n')));
    writeLog('ltu2-trace', redact(trace.join('\n')));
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
      'DetectSlimDG16D5S',
      'ReadSlimInquiry',
      'ReadDriveIdentify',
      'ReadDriveBlockSecure',
      'LoadFirmwareBuffer',
      'SaveTargetFirmware',
    ])
      traced(name);
    // VerifyDriveKey and ReadKeyFromModePage25: their results, and whether page 0x25's key is Key.bin's.
    const verify = methods['VerifyDriveKey']!.bind(form);
    vi.spyOn(methods, 'VerifyDriveKey').mockImplementation(async (...args: unknown[]) => {
      trace.push(`${at()}  VerifyDriveKey start`);
      const result = (await verify(...args)) as number;
      verifies.push(result);
      trace.push(`${at()}  VerifyDriveKey -> ${result}`);
      return result;
    });
    const page = methods['ReadKeyFromModePage25']!.bind(form);
    vi.spyOn(methods, 'ReadKeyFromModePage25').mockImplementation(async (...args: unknown[]) => {
      const key = args[0] as Uint8Array;
      const result = (await page(key)) as number;
      page25.push({ result, matchesKeyFile: same(key.subarray(0, 16), input!.key) });
      trace.push(`${at()}  ReadKeyFromModePage25 -> ${result}`);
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
    const ms = await bringDriveUp(form, 'ltu2.driveUp');
    trace.push(`${at()}  the drive ${ms === null ? 'never answered' : 'answered'}`);
    recordTiming('ltu2.driveIdentifiedMs', ms);
  }, BRING_UP_MS + 60_000);

  afterAll(async () => {
    if (form) saveLogs();
    await hw?.stop();
  });

  step(
    'the drive is a DG-16D5S; no working folder',
    async () => {
      writeLog('ltu2-drive-before', driveLabels(form));
      recordTiming('ltu2.labels', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      expect(form.keyDriveModelLabel.Text.startsWith('DG-16D5S'), 'a DG-16D5S').toBe(true);
      expect(form.hasBackupFolder, 'no working folder').toBe(false);
    },
    30_000,
  );

  step(
    'Open Target Firmware: the LTU2 image is an LTU2 Target (type 7), and Key C/R is on its menu',
    async () => {
      const name = sim ? 'LTU2-SIM.bin' : targetName;
      recordTiming('ltu2.targetFile', { name, md5: getHashFromBuffer(input!.target, input!.target.length) });
      expect(input!.target.length, 'the image is 256 KB').toBe(SIZE);
      expect(await form.LoadFirmwareFile(new File([new Uint8Array(input!.target)], name), 1)).toBe(1);
      const target = form.slotPointers[1]!;
      recordTiming('ltu2.target', {
        type: target.type,
        subtype: target.subtype,
        version: cString(target.firmwareVersion).trimEnd(),
        osig: cString(target.osig),
        keyOffset: '0x' + target.keyOffset.toString(16),
      });
      expect(target.type, 'an LTU2 Target').toBe(7);
      expect(
        form.targetKeyCrMenuItem.Visible && form.targetKeyCrMenuItem.Enabled,
        'Key C/R on the menu',
      ).toBe(true);
      noWrites();
    },
    30_000,
  );

  step(
    "Key C/R with the console's Key.bin and C-R.bin: key verified, RAM data grabbed, the Target saved",
    async () => {
      expect(input!.key.length, 'Key.bin is 16 bytes').toBe(16);
      expect(input!.cr.length, 'C-R.bin is 9538 bytes').toBe(CR_SIZE);
      const before = form.slotData[1]!.image.slice(0, SIZE);
      const file = new FakeFile('LTU2-KeyCR.bin', new Uint8Array(0));
      picker.save = file;
      picker.queue = [
        new File([new Uint8Array(input!.key)], input!.keyName),
        new File([new Uint8Array(input!.cr)], 'C-R.bin'),
      ];
      const boxesBefore = boxes.length;
      const verifiesBefore = verifies.length;
      const start = performance.now();
      trace.push(`${at()}  -- Key C/R`);
      const closed = form.targetKeyCrMenuItem_Click();
      const dialog = await vi.waitFor(() => {
        const active = Form.ActiveForm;
        if (!(active instanceof KeyCR) || !active.rghImage) throw new Error('the dialog is not open');
        return active;
      });
      await dialog.browseKeyButton_Click();
      await dialog.browseCrButton_Click();
      recordTiming('ltu2.dialog', {
        opened: picker.opened.slice(),
        keyText: dialog.keyFileTextBox.Text,
        crText: dialog.crFileTextBox.Text,
        ok: dialog.okButton.Enabled,
      });
      expect(dialog.okButton.Enabled, 'OK is enabled with both files loaded').toBe(true);
      dialog.okButton.PerformClick();
      await closed;
      await settle(form);
      recordTiming('ltu2.keyCrMs', Math.round(performance.now() - start));
      recordTiming(
        'ltu2.keyCrBoxes',
        boxes.slice(boxesBefore).map((b) => b.caption + ': ' + b.text.replace(/\s+/g, ' ')),
      );
      recordTiming('ltu2.verifyDriveKey', verifies.slice(verifiesBefore));
      recordTiming('ltu2.modePage25', page25.slice());
      noWrites();
      expect(has('Key Verification Failed'), 'no "Key Verification Failed !!"').toBe(false);
      expect(verifies[verifiesBefore], 'the drive verified the Target key').toBe(1);
      expect(page25[0]?.result, 'MODE SENSE page 0x25 gave a key (else the RAM data is skipped)').toBe(1);
      expect(
        has('Grabbing RAM data \r\n' + '.'.repeat(RAM_BLOCKS.length) + '\r\n'),
        'all six RAM blocks read',
      ).toBe(true);
      expect(stepLog().split('re-parseing file').length - 1, 'two re-parses').toBe(2);
      expect(has('Target f/w saved as: LTU2-KeyCR.bin'), 'the Target saved').toBe(true);
      expect(picker.saves, 'one save dialog').toBe(1);
      saved = file.written;
      expect(saved?.length, 'the saved blob is 256 KB').toBe(SIZE);
      writeFileSync(join(logFolderPath(), 'LTU2-KeyCR.bin'), saved!);
      recordTiming('ltu2.savedMd5', getHashFromBuffer(saved!, SIZE));

      // Where the original puts the exports and the RAM data, and nothing changed anywhere else.
      const out = saved!;
      expect(same(out.subarray(CR_AT, CR_AT + CR_SIZE), input!.cr), 'C-R.bin at 0x2D900').toBe(true);
      expect(
        same(
          Uint8Array.from(KEY_SCATTER, (o) => out[KEY_SECTOR + o]!),
          input!.key,
        ),
        "Key.bin's bytes scattered over the key sector",
      ).toBe(true);
      expect(
        same(form.slotPointers[1]!.key.subarray(0, 16), input!.key),
        "the re-parsed Target's key is Key.bin's",
      ).toBe(true);
      const scatter = new Set(KEY_SCATTER.map((o) => KEY_SECTOR + o));
      const ram = (i: number): boolean => i >= RAM_AT && i < RAM_END;
      let elsewhere = 0;
      let firstElsewhere = -1;
      for (let i = 0; i < SIZE; i++) {
        if ((i >= CR_AT && i < CR_AT + CR_SIZE) || scatter.has(i) || ram(i)) continue;
        if (out[i] !== before[i]) {
          elsewhere++;
          if (firstElsewhere < 0) firstElsewhere = i;
        }
      }
      recordTiming('ltu2.bytesChangedElsewhere', {
        count: elsewhere,
        first: '0x' + firstElsewhere.toString(16),
      });
      expect(elsewhere, 'bytes changed outside the C-R block, the key bytes and the RAM data').toBe(0);
    },
    300_000,
  );

  step(
    "the RAM data is the drive's: read again it is the same, and the serial parsed from it is the drive's own",
    async () => {
      const out = saved!;
      const region = out.slice(RAM_AT, RAM_END);
      recordTiming('ltu2.ramData', {
        md5: getHashFromBuffer(region, region.length),
        allZero: region.every((b) => b === 0),
        allFF: region.every((b) => b === 0xff),
      });
      expect(region.every((b) => b === 0) || region.every((b) => b === 0xff), 'RAM data blank').toBe(false);
      // The six blocks read a second time.
      const again = new Uint8Array(SIZE);
      const buf = new Uint8Array(16);
      let failed = '';
      await form.runOperation(async () => {
        for (const [a, b, c, to, length, from] of RAM_BLOCKS) {
          if ((await form.ReadDriveBlockSecure(a, b, c, buf)) === 0) {
            failed = `${a},0x${b.toString(16)},0x${c.toString(16)}`;
            return;
          }
          again.set(buf.subarray(from, from + length), to);
        }
      });
      expect(failed, 'a block that could not be read again').toBe('');
      const differs = RAM_BLOCKS.filter(
        ([, , , to, length]) => !same(again.subarray(to, to + length), out.subarray(to, to + length)),
      ).map(([a, b, c]) => `${a},0x${b.toString(16)},0x${c.toString(16)}`);
      recordTiming('ltu2.ramBlocksDifferingOnSecondRead', differs);
      expect(differs, 'blocks that read differently the second time').toEqual([]);
      // The re-parse took the Target's INQUIRY bytes 96 to 115 and its IDENTIFY serial from 0x1FF00: the drive's own.
      await form.runOperation(async () => {
        await form.ReadSlimInquiry();
        await form.ReadDriveIdentify();
      });
      const target = form.slotPointers[1]!;
      const drive = form.slotPointers[2]!;
      const serial = {
        inquiry: same(target.inquiry.subarray(96, 116), drive.inquiry.subarray(96, 116)),
        identify: same(target.identify.subarray(20, 40), drive.identify.subarray(20, 40)),
      };
      recordTiming('ltu2.serialMatchesDrive', serial);
      expect(serial.inquiry, "the Target's INQUIRY serial (bytes 96 to 115) is the drive's").toBe(true);
      expect(serial.identify, "the Target's IDENTIFY serial (bytes 20 to 39) is the drive's").toBe(true);
      noWrites();
    },
    120_000,
  );

  step(
    "the saved Target's key verifies on the drive again (VerifyDriveKey)",
    async () => {
      let verified = 0;
      await form.runOperation(async () => {
        verified = await form.VerifyDriveKey(form.slotPointers[1]!.key);
      });
      recordTiming('ltu2.keyVerifiedAgain', verified);
      noWrites();
      expect(verified, 'the key verifies on the drive').toBe(1);
    },
    60_000,
  );

  step(
    'the CK3i power-cycles the drive and it comes back (run whatever happened before)',
    async () => {
      await form.runOperation(() => form.PowerCycleViaComDevice());
      const ms = await waitForDrive(form, DRIVE_BACK_MS);
      recordTiming('ltu2.identifiedAfterPowerCycleMs', ms);
      writeLog('ltu2-drive-end', driveLabels(form));
      expect(driveIdentified(form), `drive labels: ${driveLabels(form)}`).toBe(true);
      noWrites();
    },
    DRIVE_BACK_MS + 30_000,
    true,
  );
});
