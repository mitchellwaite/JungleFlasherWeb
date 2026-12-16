// @vitest-environment happy-dom
//
// Hardware test, read-only: the Hitachi GDR3120L's 79 Unlock and RAM-upload dump, repeated (docs/PLAN.md, phase 7).
// It runs only when asked (JF_HW_HITACHI=1), with the X360USB PRO (11D4:8333) and a 0078/0079 drive with
// JungleFlasher's 79 Unlock CD in its tray; JF_HW_KIT=1, with the CK3i attached, adds the kit, which switches the drive
// on at the start, moves the tray, cuts the drive's power after a failed dump, and is put back in manual mode at the
// end (stop()).
//
// The steps:
// 1. Startup and detection, as the page's.
// 2. Send Mode-B, the tray opened and closed (Mode B reads the disc only after that), the disc's spin-up (TEST UNIT
//    READY), the 79 Unlock (automatic).
// 3. JF_HW_HITACHI_DUMPS dumps (default 5) with Dump Drive, compared by MD5; after a failed one, with the kit, the
//    drive's power cut for 5 s and step 2 again.
//
// Nothing is written to the drive's flash: only Dump Drive runs, and FlashHitachiSector is replaced by a stub that
// fails the test if called. The drive key is never printed: the app's log is written redacted, the dumps are
// compared by MD5, and the first good dump is left in the log folder (outside the repository) as Hit-OFW.bin.

import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Form1 } from '../../src/app/index';
import { AtaContext, AtapiDataIn, AtapiNonData, InitAtaContext, type Ref } from '../../src/ata/ata';
import { getHashFromBuffer } from '../../src/crypto/md5';
import { CheckState } from '../../src/forms/core';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  BRING_UP_MS,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  bringDriveUp,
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
  type HardwareForm,
} from './support';

const adapter = await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const requested = process.env['JF_HW_HITACHI'] === '1';
const skipReason = !requested
  ? 'set JF_HW_HITACHI=1 to run it (a Hitachi 0078/0079 on the X360USB PRO, the 79 Unlock CD in its tray)'
  : !adapter
    ? 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set'
    : null;
/** The CK3i, when asked for (JF_HW_KIT=1) and attached. */
const kit =
  process.env['JF_HW_KIT'] === '1' ? await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID) : undefined;
const DUMPS = Number(process.env['JF_HW_HITACHI_DUMPS'] ?? '5');

function hex2(n: number): string {
  return n.toString(16).toUpperCase().padStart(2, '0');
}

/** Hex dumps (8 or more bytes in a row) and key-like strings, replaced: the log keeps its words only. */
function redact(text: string): string {
  return text
    .replace(/\b[0-9A-Fa-f]{32}\b/g, '<32 hex digits redacted>')
    .replace(/(?:\b[0-9A-Fa-f]{2}\b[ \t-]*){8,}/g, '<hex redacted> ');
}

/** A line in progress.log, flushed to disk at once, for following a run (and for what survives a crash). */
function progress(line: string): void {
  mkdirSync(logFolderPath(), { recursive: true });
  const fd = openSync(join(logFolderPath(), 'progress.log'), 'a');
  try {
    writeSync(fd, `${new Date().toISOString()} ${line}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The log's text added since `from` (its length then). */
function logSince(form: Form1, from: number): string {
  return form.logTextBox.Text.slice(from);
}

/** REQUEST SENSE: "key/ASC/ASCQ" in hex, or null when the drive doesn't answer it. */
async function requestSense(ctx: AtaContext): Promise<string | null> {
  const cdb = new Uint8Array(12);
  cdb[0] = 0x03;
  cdb[4] = 18;
  const sense = new Uint8Array(18);
  const done: Ref = { value: 0 };
  if (await AtapiDataIn(cdb, 12, 0, 0x200, sense, done, 18, 1, ctx)) return null;
  return `${hex2(sense[2]! & 0x0f)}/${hex2(sense[12]!)}/${hex2(sense[13]!)}`;
}

/** MECHANISM STATUS: whether the drive reports its tray open (door open bit), or null when it doesn't answer it. */
async function trayOpen(ctx: AtaContext): Promise<boolean | null> {
  const cdb = new Uint8Array(12);
  cdb[0] = 0xbd;
  cdb[9] = 8;
  const status = new Uint8Array(8);
  const done: Ref = { value: 0 };
  if (await AtapiDataIn(cdb, 12, 0, 0x200, status, done, 8, 1, ctx)) return null;
  return (status[1]! & 0x10) !== 0;
}

interface DiscWait {
  /** The ms until TEST UNIT READY passed, or null. */
  ms: number | null;
  /** Each change of the failed TEST UNIT READY's sense (key/ASC/ASCQ), with the ms it was first seen. */
  senses: string[];
  trayOpenAtStart: boolean | null;
  trayOpenAtEnd: boolean | null;
}

/** TEST UNIT READY until the disc is ready, at most `ms`, with the sense of each failure and the tray's state. */
async function waitForDisc(form: Form1, ms: number): Promise<DiscWait> {
  const result: DiscWait = { ms: null, senses: [], trayOpenAtStart: null, trayOpenAtEnd: null };
  await form.runOperation(async () => {
    const ctx = new AtaContext();
    InitAtaContext(ctx, 0, 0, 1, 10000);
    result.trayOpenAtStart = await trayOpen(ctx);
    const t0 = performance.now();
    let last = '';
    while (performance.now() - t0 < ms) {
      if (!(await AtapiNonData(new Uint8Array(12), 12, 0, 1, ctx))) {
        result.ms = Math.round(performance.now() - t0);
        break;
      }
      const sense = (await requestSense(ctx)) ?? 'no sense';
      if (sense !== last) result.senses.push(`${Math.round(performance.now() - t0)} ms: ${sense}`);
      last = sense;
      await delay(500);
    }
    result.trayOpenAtEnd = await trayOpen(ctx);
  });
  return result;
}

/** START STOP UNIT with LoEj: `start` closes the tray (as Send Mode-B ends), else opens it; allowed 15 s; the result. */
async function moveTray(form: Form1, start: boolean): Promise<number> {
  let r = 1;
  await form.runOperation(async () => {
    const ctx = new AtaContext();
    InitAtaContext(ctx, 0, 0, 1, 15000);
    const cdb = new Uint8Array(12);
    cdb[0] = 0x1b;
    cdb[4] = start ? 3 : 2;
    r = await AtapiNonData(cdb, 12, 0, 1, ctx);
  });
  return r;
}

function discText(d: DiscWait): string {
  return `disc ready ${d.ms} ms, tray open ${d.trayOpenAtStart} -> ${d.trayOpenAtEnd}, senses [${d.senses.join(', ')}]`;
}

interface DumpResult {
  ok: boolean;
  /** The progress dots the dump logged (one every few chunks), as the user sees how far it got. */
  dots: number;
  ms: number;
  md5?: string;
  failure?: string;
}

describe.skipIf(skipReason !== null)(
  titleWithSkip('Hitachi 0079: Mode B, 79 Unlock, repeated RAM-upload dumps (read-only)', skipReason),
  () => {
    let hw: HardwareForm;
    let form: Form1;
    const flashCalls: string[] = [];
    const dumps: DumpResult[] = [];
    let savedDump = false;
    /** The drive was identified: the dumps run only then. */
    let ready = false;

    beforeAll(async () => {
      progress('start');
      hw = await startHardwareForm();
      progress(`startup done: ${hw.form.kitStatusLabel.Text}, drive ${driveLabels(hw.form)}`);
      if (kit) {
        await selectCk3i(hw.form);
        progress(`CK3i selected: ${hw.form.kitStatusLabel.Text}`);
      } else progress('no kit (JF_HW_KIT=1 and the CK3i attached would add it)');
      form = hw.form;
      // No flash write can happen: the one entry to the Hitachi flash is a stub that records and fails.
      (form as unknown as { FlashHitachiSector: () => Promise<number> }).FlashHitachiSector = () => {
        flashCalls.push('FlashHitachiSector');
        return Promise.resolve(1);
      };
      // The Hitachi tab as the user's runs had it.
      form.hitachiRev79RadioButton.Checked = true;
      form.ramUploadTransferRadioButton.Checked = true;
      form.usePortIoRadioButton.Checked = true;
      form.dumpDriveRadioButton.Checked = true;
      form.intelChipsetCheckBox.CheckState = CheckState.Checked;
      form.unlock79AutomaticCheckBox.CheckState = CheckState.Checked;
    }, 60_000);

    afterAll(async () => {
      progress('end');
      recordTiming('hitachi.dumps', dumps);
      recordTiming('hitachi.flashCalls', flashCalls);
      if (form) writeLog('hitachi-dump', redact(form.logTextBox.Text));
      await hw?.stop();
    });

    it(
      'finds the drive',
      async () => {
        let ms: number | null = driveIdentified(form) ? 0 : await waitForDrive(form, 5_000);
        if (ms === null && kit) ms = await bringDriveUp(form, 'hitachi.bringUp');
        const status = form.kitStatusLabel.Text;
        recordTiming('hitachi.detected', { ms, labels: driveLabels(form), status });
        progress(`detected: ${driveLabels(form)} (${ms} ms), status ${status}`);
        console.log(`[hitachi] detected: ${driveLabels(form)} (${ms} ms), status ${status}`);
        if (ms === null) writeLog('hitachi-detect', redact(form.logTextBox.Text));
        expect(ms).not.toBeNull();
        ready = true;
      },
      BRING_UP_MS + 60_000,
    );

    /** The CK3i's tray line (GP1) as this test last set it: OpenTrayViaComDevice sets it, CloseTrayViaComDevice
     * clears it. 0 after a power-on (assumed; the feedback below corrects a wrong guess). */
    let kitTrayLine = 0;

    /** MECHANISM STATUS's door bit, as an operation. */
    async function trayState(): Promise<boolean | null> {
      let open: boolean | null = null;
      await form.runOperation(async () => {
        const ctx = new AtaContext();
        InitAtaContext(ctx, 0, 0, 1, 10000);
        open = await trayOpen(ctx);
      });
      return open;
    }

    /**
     * The CK3i's tray line toggled until the drive reports the tray `open` (or closed): at most 6 toggles, 3 s apart.
     * The tray moves on the line's 0-to-1 edge, and in Mode B a close can take two toggles (2026-12-16).
     */
    async function kitTrayTo(open: boolean, round: number): Promise<boolean> {
      let state = await trayState();
      const steps = [`open ${state}`];
      for (let i = 0; i < 6 && state !== open; i++) {
        const level = kitTrayLine ? 0 : 1;
        await form.runOperation(async () => {
          if (level) await form.OpenTrayViaComDevice();
          else await form.CloseTrayViaComDevice();
        });
        kitTrayLine = level;
        await delay(3000);
        state = await trayState();
        steps.push(`line ${level} -> open ${state}`);
      }
      progress(`round ${round}: CK3i tray to ${open ? 'open' : 'closed'}: ${steps.join(', ')}`);
      return state === open;
    }

    /**
     * The tray opened and closed again: Send Mode-B's message asks the user for that ("confirm Mode-B with double
     * press to open and close drive tray"), and the disc isn't read until it's done (02/04/01 for good). With the kit,
     * through the CK3i, which holds the drive's eject line in automatic mode (the eject button does nothing then, and
     * the drive's own START STOP UNIT straight after Mode B left it busy); else the drive's own commands.
     */
    async function ejectAndClose(round: number): Promise<void> {
      if (kit) {
        await kitTrayTo(true, round);
        await kitTrayTo(false, round);
        return;
      }
      const opened = await moveTray(form, false);
      await delay(1000);
      const closed = await moveTray(form, true);
      progress(`round ${round}: tray opened (${opened}) and closed (${closed})`);
    }

    /** Send Mode-B, the tray opened and closed, the disc's spin-up, the 79 Unlock; true when the unlock says Done!. */
    async function modeBAndUnlock(round: number): Promise<boolean> {
      progress(`round ${round}: Send Mode-B`);
      let from = form.logTextBox.Text.length;
      await form.sendModeBButton_Click();
      const modeB = /Mode-B Done!/.test(logSince(form, from));
      progress(`round ${round}: Mode-B ${modeB}; waiting for the disc`);
      await ejectAndClose(round);
      let disc = await waitForDisc(form, 45_000);
      progress(`round ${round}: ${discText(disc)}`);
      if (disc.ms === null) {
        // Not ready: open and close the tray once more, and wait again.
        await ejectAndClose(round);
        disc = await waitForDisc(form, 45_000);
        progress(`round ${round}: ${discText(disc)}`);
      }
      progress(`round ${round}: 79 Unlock`);
      from = form.logTextBox.Text.length;
      await form.unlock79Button_Click();
      const unlock = logSince(form, from);
      const done = /Done!/.test(unlock);
      progress(`round ${round}: unlock ${done ? 'Done!' : redact(unlock.replace(/\r\n/g, ' | ').trim())}`);
      recordTiming(`hitachi.unlock.${round}`, { modeB, disc, unlock: unlock.replace(/\r\n/g, ' | ').trim() });
      console.log(
        `[hitachi] round ${round}: Mode-B ${modeB}, ${discText(disc)}, unlock: ${done ? 'Done!' : unlock.trim()}`,
      );
      return done;
    }

    /** One Dump Drive: ok when nothing failed; the progress dots counted as the longest run of dots in its log. */
    async function dumpOnce(n: number): Promise<DumpResult> {
      progress(`dump ${n}`);
      const from = form.logTextBox.Text.length;
      expect(form.dumpDriveRadioButton.Checked).toBe(true);
      const t0 = performance.now();
      await form.hitachiFlashButton_Click();
      const ms = Math.round(performance.now() - t0);
      const text = logSince(form, from);
      const dots = Math.max(0, ...(text.match(/\.+/g) ?? []).map((run) => run.length));
      const failed = text.match(/[^\r\n]*Failed[^\r\n]*/);
      const ok = !failed;
      const result: DumpResult = { ok, dots, ms };
      if (ok) {
        const image = form.slotData[2]!.image.subarray(0, 0x40000);
        result.md5 = getHashFromBuffer(image, image.length);
        if (!savedDump) {
          writeFileSync(join(logFolderPath(), 'Hit-OFW.bin'), image);
          savedDump = true;
        }
      } else result.failure = failed[0].trim();
      const said = `dump ${n}: ${ok ? 'ok' : 'FAILED'}, ${dots} dots, ${ms} ms${result.failure ? ', ' + result.failure : ''}`;
      progress(said);
      console.log(`[hitachi] ${said}`);
      return result;
    }

    it.skipIf(DUMPS === 0)(
      `dumps the drive ${DUMPS} times, every dump complete and the same`,
      async (ctx) => {
        if (!ready) ctx.skip();
        let round = 1;
        let unlocked = await modeBAndUnlock(round);
        for (let n = 1; n <= DUMPS; n++) {
          if (!unlocked) break;
          const result = await dumpOnce(n);
          dumps.push(result);
          if (result.ok) continue;
          // A failed dump leaves the drive answering every command with the same error until its power is cut
          // (docs/PLAN.md, phase 7): with the kit, off for 5 s (its own 250 ms power cycle isn't enough), then Mode B
          // and the unlock again; without it, the run stops here.
          if (!kit) break;
          progress(`after dump ${n}: CK3i power off for 5 s`);
          await form.runOperation(() => form.PowerOffViaComDevice());
          await delay(5000);
          await form.runOperation(() => form.PowerOnViaComDevice());
          const back = await waitForDrive(form, 90_000);
          recordTiming(`hitachi.recovery.${n}`, { back, labels: driveLabels(form) });
          progress(`after dump ${n}: drive ${back === null ? 'NOT back' : `back (${back} ms)`}`);
          if (back === null) break;
          round++;
          unlocked = await modeBAndUnlock(round);
        }
        expect(flashCalls).toEqual([]);
        const good = dumps.filter((d) => d.ok);
        const md5s = new Set(good.map((d) => d.md5));
        const summary = `${good.length} of ${DUMPS} dumps ok, ${md5s.size} distinct MD5s`;
        progress(summary);
        console.log(`[hitachi] ${summary}`);
        expect(unlocked).toBe(true);
        expect(good.length).toBe(DUMPS);
        expect(md5s.size).toBe(1);
      },
      30 * 60_000,
    );
  },
);
