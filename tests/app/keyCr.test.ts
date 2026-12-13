// @vitest-environment happy-dom
// Load RGH Exports (the KeyCR dialog) and the Target menu's Key C/R (targetKeyCrMenuItem_Click,
// ReadKeyFromModePage25), on synthetic LTU and LTU2 images and synthetic exports. The key is the simulated phat's
// own synthetic key (SIM_PHAT_KEY), so the drive verifies it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { KeyCR } from '../../src/dialogs/keyCr';
import { DecodeLtuKey } from '../../src/firmware/ltu';
import { Cursors, DialogResult } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import {
  ltu2Sig1175_d,
  ltu2Xor1,
  ltu2Xor2_b,
  ltu2Xor3_j,
  ltuSig1175_kb,
} from '../../src/generated/data/form1_data';
import { SIM_PHAT_KEY, type SimX360Device } from '../../src/usb/sim';
import {
  SIM_OTHER_SLIM_KEY,
  SIM_SLIM2_KEY,
  SIM_SLIM_KEY,
  type SimSlimSecure,
} from '../../src/usb/sim/slimsecure';
import { SIM_SLIM_BARCODE } from '../../src/usb/sim/slimimage';
import { FakeFile } from './fakeFolder';
import { filler, fileOf, KEY_SCATTER, patternKey, signatureImage } from './firmwareImages';
import { startForm } from './helpers';

const picker = vi.hoisted(() => ({
  opened: null as unknown,
  openCalls: [] as unknown[][],
  save: null as unknown,
  saveCalls: [] as unknown[],
}));
vi.mock('../../src/app/files', async (original) => ({
  ...(await original<typeof import('../../src/app/files')>()),
  openFileDialog: (...args: unknown[]) => {
    picker.openCalls.push(args);
    return Promise.resolve(picker.opened);
  },
  saveFileDialog: (options: unknown) => {
    picker.saveCalls.push(options);
    return Promise.resolve(picker.save);
  },
}));

beforeEach(() => {
  picker.opened = null;
  picker.openCalls = [];
  picker.save = null;
  picker.saveCalls = [];
});

afterEach(async () => {
  // A dialog a failed test left open (Close finishes asynchronously).
  const open = Form.ActiveForm;
  if (open instanceof KeyCR) {
    open.Close();
    await vi.waitFor(() => expect(Form.ActiveForm).not.toBe(open));
  }
  vi.restoreAllMocks();
});

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Synthetic exports: a 16-byte key and a 9538-byte C-R. */
const KEY_FILE = fileOf(SIM_PHAT_KEY, 'Key.bin');
const CR_BYTES = filler(9).slice(0, 9538);
const crFile = (): File => fileOf(CR_BYTES, 'C-R.bin');
const dropOf = (...files: File[]) =>
  ({ Data: { GetData: () => files, GetDataPresent: () => true } }) as never;

/** Opens the dialog from the menu item; resolves with it once its Load has run, and the click's promise. */
async function openDialog(form: Form1): Promise<{ dialog: KeyCR; closed: Promise<void> }> {
  const closed = form.targetKeyCrMenuItem_Click();
  const dialog = await vi.waitFor(() => {
    const active = Form.ActiveForm;
    if (!(active instanceof KeyCR) || !active.rghImage) throw new Error('not open');
    return active;
  });
  return { dialog, closed };
}

async function pick(dialog: KeyCR, which: 'key' | 'cr', file: File): Promise<void> {
  picker.opened = { file };
  if (which === 'key') await dialog.browseKeyButton_Click();
  else await dialog.browseCrButton_Click();
}

describe('the Load RGH Exports dialog', () => {
  let boxes: { text: string; caption: string }[];
  beforeEach(async () => {
    boxes = [];
    const { MessageBox } = await import('../../src/forms/messagebox');
    vi.spyOn(MessageBox, 'Show').mockImplementation((text: string, caption?: string) => {
      boxes.push({ text, caption: caption ?? '' });
      return Promise.resolve(DialogResult.OK);
    });
  });

  it('puts Key.bin at 0x1EFF0 and C-R.bin at 0x2D900, and enables OK when both are loaded', async () => {
    const dialog = new KeyCR();
    const shown = dialog.ShowDialog();
    await vi.waitFor(() => expect(dialog.rghImage).not.toBeNull());
    expect(dialog.okButton.Enabled).toBe(false);
    await pick(dialog, 'key', KEY_FILE);
    expect(dialog.isKeyLoaded).toBe(true);
    expect(dialog.keyFileTextBox.Text).toBe('Key.bin');
    expect(dialog.okButton.Enabled).toBe(false);
    await pick(dialog, 'cr', crFile());
    expect(dialog.isCrLoaded).toBe(true);
    expect(dialog.crFileTextBox.Text).toBe('C-R.bin');
    expect(dialog.okButton.Enabled).toBe(true);
    expect(same(dialog.rghImage!.subarray(0x1eff0, 0x1f000), SIM_PHAT_KEY)).toBe(true);
    expect(same(dialog.rghImage!.subarray(0x2d900, 0x2d900 + 9538), CR_BYTES)).toBe(true);
    expect(picker.openCalls.map((c) => c[1])).toEqual([null, null]);
    dialog.okButton.PerformClick();
    expect(await shown).toBe(DialogResult.OK);
    expect(boxes).toEqual([]);
  });

  it('refuses a file of the wrong size with the original boxes, and clears the name', async () => {
    const dialog = new KeyCR();
    const shown = dialog.ShowDialog();
    await vi.waitFor(() => expect(dialog.rghImage).not.toBeNull());
    await pick(dialog, 'key', KEY_FILE);
    await pick(dialog, 'key', fileOf(new Uint8Array(15), 'Short.bin'));
    expect(dialog.isKeyLoaded).toBe(false);
    expect(dialog.keyFileTextBox.Text).toBe('');
    await pick(dialog, 'cr', fileOf(new Uint8Array(9537), 'C-R.bin'));
    expect(dialog.isCrLoaded).toBe(false);
    expect(boxes).toEqual([
      { text: 'Key file should be 16 bytes', caption: 'Loading File' },
      { text: 'CR file should be 9538 bytes', caption: 'Loading File' },
    ]);
    expect(dialog.okButton.Enabled).toBe(false);
    dialog.cancelDialogButton.PerformClick();
    expect(await shown).toBe(DialogResult.Cancel);
  });

  it('says "Can\'t open file" for a file that can\'t be read', async () => {
    const dialog = new KeyCR();
    const shown = dialog.ShowDialog();
    await vi.waitFor(() => expect(dialog.rghImage).not.toBeNull());
    const broken = {
      name: 'Gone.bin',
      arrayBuffer: () => Promise.reject(new Error('gone')),
    } as unknown as File;
    await pick(dialog, 'key', broken);
    expect(boxes).toEqual([{ text: 'Gone.bin', caption: "Can't open file" }]);
    dialog.cancelDialogButton.PerformClick();
    await shown;
  });

  it('a cancelled picker leaves the name and OK as they were, and the flag false', async () => {
    const dialog = new KeyCR();
    const shown = dialog.ShowDialog();
    await vi.waitFor(() => expect(dialog.rghImage).not.toBeNull());
    await pick(dialog, 'key', KEY_FILE);
    await pick(dialog, 'cr', crFile());
    expect(dialog.okButton.Enabled).toBe(true);
    picker.opened = null;
    await dialog.browseKeyButton_Click();
    expect(dialog.isKeyLoaded).toBe(false);
    expect(dialog.keyFileTextBox.Text).toBe('Key.bin');
    expect(dialog.okButton.Enabled).toBe(true);
    dialog.cancelDialogButton.PerformClick();
    await shown;
  });

  it('takes a dropped file, clearing the box first; DragEnter refuses more than one', async () => {
    const dialog = new KeyCR();
    const shown = dialog.ShowDialog();
    await vi.waitFor(() => expect(dialog.rghImage).not.toBeNull());
    await dialog.keyFileTextBox_DragDrop(null, dropOf(KEY_FILE));
    await dialog.crFileTextBox_DragDrop(null, dropOf(crFile()));
    expect(dialog.okButton.Enabled).toBe(true);
    await dialog.crFileTextBox_DragDrop(null, dropOf(fileOf(new Uint8Array(3), 'x.bin')));
    expect(dialog.isCrLoaded).toBe(false);
    expect(dialog.crFileTextBox.Text).toBe('');
    expect(dialog.okButton.Enabled).toBe(false);
    expect(boxes).toEqual([{ text: 'CR file should be 9538 bytes', caption: 'Loading File' }]);
    const one = dropOf(KEY_FILE);
    dialog.keyFileTextBox_DragEnter(null, one as never);
    expect((one as { Effect: number }).Effect).toBe('All');
    const two = dropOf(KEY_FILE, KEY_FILE);
    dialog.keyFileTextBox_DragEnter(null, two as never);
    expect((two as { Effect: number }).Effect).toBe('None');
    dialog.cancelDialogButton.PerformClick();
    await shown;
  });

  it('starts the picker in the working folder when it has one', async () => {
    const dialog = new KeyCR();
    const folder = {} as FileSystemDirectoryHandle;
    dialog.useWorkingFolder = true;
    dialog.workingFolderHandle = folder;
    const shown = dialog.ShowDialog();
    await vi.waitFor(() => expect(dialog.rghImage).not.toBeNull());
    picker.opened = null;
    await dialog.browseCrButton_Click();
    expect(picker.openCalls[0]![1]).toBe(folder);
    dialog.cancelDialogButton.PerformClick();
    await shown;
  });
});

describe("the Target menu's Key C/R on the simulated phat", () => {
  /** A form with the phat drive attached and `image` as the Target. */
  async function withTarget(image: Uint8Array, type: number, profile = 'liteon-phat'): Promise<Form1> {
    const { form } = await startForm('mock=' + profile);
    expect(await form.LoadFirmwareBuffer('Target.bin', 1, image)).toBe(1);
    expect(form.slotPointers[1]!.type).toBe(type);
    return form;
  }

  const ltuTarget = (): Uint8Array =>
    signatureImage({ signature: ltuSig1175_kb, signatureOffset: 0x14000, marker: false, seed: 3 });
  const ltu2Target = (): Uint8Array => signatureImage({ signature: ltu2Sig1175_d, seed: 3 });

  /** Runs the menu item, loads the two exports into its dialog and answers OK; resolves when it has finished. */
  async function run(form: Form1, key = KEY_FILE): Promise<void> {
    const saved = new FakeFile('Out.bin', new Uint8Array(0));
    picker.save = saved;
    const { dialog, closed } = await openDialog(form);
    await pick(dialog, 'key', key);
    await pick(dialog, 'cr', crFile());
    dialog.okButton.PerformClick();
    await closed;
  }

  it('patches an LTU2 (type 7) with the key and the C-R block, verifies the key and saves the Target', async () => {
    const original = ltu2Target();
    const form = await withTarget(original, 7);
    const logBefore = form.logTextBox.Text.length;
    await run(form);
    const target = form.slotPointers[1]!;
    const image = form.slotData[1]!.image;
    expect(same(target.key, SIM_PHAT_KEY)).toBe(true);
    expect(
      same(
        Uint8Array.from(KEY_SCATTER, (o) => image[0x1c000 + o]!),
        SIM_PHAT_KEY,
      ),
    ).toBe(true);
    expect(same(image.subarray(0x2d900, 0x2d900 + 0x2542), CR_BYTES.subarray(0, 0x2542))).toBe(true);
    // Elsewhere the Target is as it was.
    expect(same(image.subarray(0x30000, 0x3f000), original.subarray(0x30000, 0x3f000))).toBe(true);
    expect(form.isTargetSpoofed).toBe(true);
    expect(form.logTextBox.Text.slice(logBefore)).toContain('\r\nre-parseing file \r\n');
    expect(form.logTextBox.Text.slice(logBefore).split('re-parseing file').length).toBe(3);
    expect(form.logTextBox.Text).not.toContain('Key Verification Failed');
    expect(form.logTextBox.Text).toContain('Target f/w saved as: Out.bin');
    expect((picker.save as FakeFile).written?.length).toBe(0x40000);
  });

  it('patches an LTU (type 6): the LTU cipher for the key and the three XOR-ed blocks of the C-R', async () => {
    const original = ltuTarget();
    const form = await withTarget(original, 6);
    await run(form);
    const image = form.slotData[1]!.image;
    const decoded = new Uint8Array(16);
    DecodeLtuKey(image.subarray(0x1eff0), decoded);
    expect(same(decoded, SIM_PHAT_KEY)).toBe(true);
    expect(same(form.slotPointers[1]!.key, SIM_PHAT_KEY)).toBe(true);
    for (const [from, to, length, table] of [
      [0xf400, 0x2d900, 0xbf3, ltu2Xor1],
      [0x1f200, 0x2e4f3, 0xdf4, ltu2Xor2_b],
      [0x2f200, 0x2f2e7, 0xb5b, ltu2Xor3_j],
    ] as const) {
      const expected = Uint8Array.from({ length }, (_, i) => CR_BYTES[to - 0x2d900 + i]! ^ table[i]!);
      expect(same(image.subarray(from, from + length), expected)).toBe(true);
    }
    expect(form.logTextBox.Text).toContain('Key Verified \r\n');
    expect(form.logTextBox.Text).toContain('Target f/w saved as: Out.bin');
  });

  it('a key the drive doesn\'t hold: "Key Verification Failed !!", and the Target is saved all the same', async () => {
    const form = await withTarget(ltu2Target(), 7);
    await run(form, fileOf(patternKey(0x40), 'Key.bin'));
    expect(form.logTextBox.Text).toContain(
      'Key Verification Failed !! \r\nAdditional extracts not completed. \r\n',
    );
    expect(picker.saveCalls.length).toBe(1);
  });

  it('Cancel changes nothing and saves nothing', async () => {
    const form = await withTarget(ltu2Target(), 7);
    const before = form.slotData[1]!.image.slice();
    const { dialog, closed } = await openDialog(form);
    dialog.cancelDialogButton.PerformClick();
    await closed;
    expect(same(form.slotData[1]!.image, before)).toBe(true);
    expect(picker.saveCalls).toEqual([]);
    expect(form.logTextBox.Text).not.toContain('re-parseing');
  });

  it('a Target of another type is parsed again unchanged and saved', async () => {
    const image = signatureImage({ signature: ltu2Sig1175_d, seed: 3 });
    const form = await withTarget(image, 7);
    form.slotPointers[1]!.type = 4;
    const before = form.slotData[1]!.image.slice();
    await run(form);
    expect(form.logTextBox.Text).toContain('re-parseing file');
    expect(same(form.slotData[1]!.image, before)).toBe(true);
    expect(picker.saveCalls.length).toBe(1);
  });
});

describe("the Target menu's Key C/R on the simulated slims", () => {
  /** A form on a slim drive with `image` as the Target; the drive's secure side is what the RAM blocks come from. */
  async function onSlim(
    profile: string,
    image: Uint8Array,
    type: number,
  ): Promise<{ form: Form1; sim: SimSlimSecure }> {
    const { form, mock } = await startForm('mock=' + profile);
    const sim = (mock.adapters[0] as SimX360Device).drive.slimSecure!;
    expect(sim).toBeTruthy();
    expect(await form.LoadFirmwareBuffer('Target.bin', 1, image)).toBe(1);
    expect(form.slotPointers[1]!.type).toBe(type);
    form.logTextBox.Text = '';
    return { form, sim };
  }

  const ltuTarget = (): Uint8Array =>
    signatureImage({ signature: ltuSig1175_kb, signatureOffset: 0x14000, marker: false, seed: 3 });
  const ltu2Target = (): Uint8Array => signatureImage({ signature: ltu2Sig1175_d, seed: 3 });

  /** Runs the menu item with a Key.bin of `key`; resolves with the Target as saved ("Out.bin"), null if not saved. */
  async function run(form: Form1, key: Uint8Array): Promise<Uint8Array | null> {
    const saved = new FakeFile('Out.bin', new Uint8Array(0));
    picker.save = saved;
    const { dialog, closed } = await openDialog(form);
    await pick(dialog, 'key', fileOf(key, 'Key.bin'));
    await pick(dialog, 'cr', crFile());
    dialog.okButton.PerformClick();
    await closed;
    return saved.written;
  }

  /** The block (area, sector, offset) the drive answers. */
  const block = (sim: SimSlimSecure, a: number, b: number, c: number): Uint8Array => sim.blockSource(a, b, c);

  /** The log's RAM grab: its line, then a "." for each of `n` blocks, the last one with the line's end. */
  const grabLog = (n: number): string => 'Grabbing RAM data \r\n' + '.'.repeat(n - 1) + '.\r\n';

  /** The DG-16D4S's blocks (the same for both Target types) in `out`, at 0x1FF00. */
  function expectD4sBlocks(sim: SimSlimSecure, out: Uint8Array): void {
    const expected = new Uint8Array(0x50);
    expected.set(block(sim, 2, 0xb5, 0x60), 0x00);
    expected.set(block(sim, 2, 0xb5, 0x70).subarray(0, 4), 0x10);
    expected.fill(0, 0x11, 0x14);
    expected.fill(0xff, 0x14, 0x18);
    expected.set(block(sim, 3, 8, 0xee).subarray(0, 8), 0x18);
    expected.set(block(sim, 3, 8, 0xf6), 0x20);
    expected.set(block(sim, 3, 9, 6), 0x30);
    expected.set(block(sim, 3, 9, 0x16), 0x40);
    expect(same(out.subarray(0x1ff00, 0x1ff50), expected)).toBe(true);
  }

  it('a DG-16D4S, LTU2 Target: the six RAM blocks go into 0x1FF00 to 0x1FF50, each with its "." in the log', async () => {
    const { form, sim } = await onSlim('liteon-slim', ltu2Target(), 7);
    const out = (await run(form, SIM_SLIM_KEY))!;
    expect(form.logTextBox.Text).toContain(grabLog(6));
    expect(form.logTextBox.Text).not.toContain('Key Verification Failed');
    expect(out.length).toBe(0x40000);
    expectD4sBlocks(sim, out);
    expect(sim.secureLog.map((l) => [l.a, l.b, l.c])).toEqual([
      [2, 0xb5, 0x60],
      [2, 0xb5, 0x70],
      [3, 8, 0xee],
      [3, 8, 0xf6],
      [3, 9, 6],
      [3, 9, 0x16],
    ]);
    // The reparse after the dialog, the one after the grab, and the save after them.
    expect(form.logTextBox.Text.split('re-parseing file').length).toBe(3);
    expect(form.logTextBox.Text).toContain('Target f/w saved as: Out.bin');
    expect(form.Cursor).toBe(Cursors.Arrow);
  });

  it('a DG-16D4S, LTU Target: the same blocks into 0x1FF00 (the original does not use the LTU offset here)', async () => {
    const { form, sim } = await onSlim('liteon-slim', ltuTarget(), 6);
    const out = (await run(form, SIM_SLIM_KEY))!;
    expect(form.logTextBox.Text).toContain(grabLog(6));
    expectD4sBlocks(sim, out);
  });

  it('a DG-16D5S, LTU2 Target: its six blocks into 0x1FF00 to 0x1FF50 (the 3,8,0xD0 block from its byte 8)', async () => {
    const { form, sim } = await onSlim('liteon-slim2', ltu2Target(), 7);
    const out = (await run(form, SIM_SLIM2_KEY))!;
    expect(form.logTextBox.Text).toContain(grabLog(6));
    const at = (offset: number, a: number, b: number, c: number, length = 16, from = 0): void => {
      expect(
        same(out.subarray(offset, offset + length), block(sim, a, b, c).subarray(from, from + length)),
      ).toBe(true);
    };
    at(0x1ff00, 2, 0xb4, 0x60);
    at(0x1ff10, 2, 0xb4, 0x70, 4);
    at(0x1ff18, 3, 8, 0xd0, 8, 8);
    at(0x1ff20, 3, 8, 0xe0);
    at(0x1ff30, 3, 8, 0xf0);
    at(0x1ff40, 3, 9, 0);
    expect(sim.secureLog.map((l) => [l.a, l.b, l.c])).toEqual([
      [2, 0xb4, 0x60],
      [2, 0xb4, 0x70],
      [3, 8, 0xd0],
      [3, 8, 0xe0],
      [3, 8, 0xf0],
      [3, 9, 0],
    ]);
    expect(form.logTextBox.Text).toContain('Target f/w saved as: Out.bin');
  });

  it('a DG-16D5S, LTU Target: fifteen blocks into 0x3FF00 to 0x3FFF0 (0x3FF70 and 0x3FFE0 are skipped)', async () => {
    const { form, sim } = await onSlim('liteon-slim2', ltuTarget(), 6);
    const out = (await run(form, SIM_SLIM2_KEY))!;
    expect(form.logTextBox.Text).toContain(grabLog(15));
    const at = (offset: number, a: number, b: number, c: number, length = 16, from = 0): void => {
      expect(
        same(out.subarray(offset, offset + length), block(sim, a, b, c).subarray(from, from + length)),
      ).toBe(true);
    };
    at(0x3ff00, 2, 0xb4, 0x60);
    at(0x3ff10, 2, 0xb4, 0x70, 4);
    at(0x3ff18, 3, 8, 0xd0, 8, 8);
    at(0x3ff20, 3, 8, 0xe0);
    at(0x3ff30, 3, 8, 0xf0);
    at(0x3ff40, 3, 9, 0x00);
    at(0x3ff50, 3, 9, 0x10);
    at(0x3ff60, 3, 9, 0x20);
    at(0x3ff80, 3, 9, 0x30);
    at(0x3ff90, 3, 9, 0x40);
    at(0x3ffa0, 3, 9, 0x50);
    at(0x3ffb0, 3, 9, 0x60);
    at(0x3ffc0, 3, 9, 0x70);
    at(0x3ffd0, 3, 9, 0x80);
    at(0x3fff0, 3, 9, 0x90);
    expect(sim.secureLog).toHaveLength(15);
  });

  it('a DL10N, LTU2 Target: the serial (the INQUIRY barcode) goes into 0x1FF00, with no "Grabbing RAM data"', async () => {
    const { form, sim } = await onSlim('liteon-dl10n', ltu2Target(), 7);
    const out = (await run(form, SIM_SLIM_KEY))!;
    expect(form.logTextBox.Text).not.toContain('Grabbing RAM data');
    expect(String.fromCharCode(...out.subarray(0x1ff00, 0x1ff14))).toBe(SIM_SLIM_BARCODE.padEnd(20, ' '));
    expect(sim.secureLog).toEqual([]);
    expect(form.logTextBox.Text).toContain('Target f/w saved as: Out.bin');
  });

  it('a DL10N, LTU Target: the key at 0x3FFF0 and the serial at 0x3FF00', async () => {
    const { form } = await onSlim('liteon-dl10n', ltuTarget(), 6);
    const out = (await run(form, SIM_SLIM_KEY))!;
    expect(String.fromCharCode(...out.subarray(0x3ff00, 0x3ff14))).toBe(SIM_SLIM_BARCODE.padEnd(20, ' '));
    expect(same(out.subarray(0x3fff0, 0x40000), SIM_SLIM_KEY)).toBe(true);
  });

  it('a key the slim does not hold: "Key Verification Failed !!", no RAM blocks, and the Target is saved', async () => {
    const { form, sim } = await onSlim('liteon-slim', ltu2Target(), 7);
    await run(form, SIM_OTHER_SLIM_KEY);
    expect(form.logTextBox.Text).toContain(
      'Key Verification Failed !! \r\nAdditional extracts not completed. \r\n',
    );
    expect(form.logTextBox.Text).not.toContain('Grabbing RAM data');
    expect(sim.secureLog).toEqual([]);
    expect(picker.saveCalls.length).toBe(1);
  });

  it('a failed block read ends the operation as its return does: no reparse, nothing is saved', async () => {
    const { form } = await onSlim('liteon-slim', ltu2Target(), 7);
    let reads = 0;
    form.ReadDriveBlockSecure = () => Promise.resolve(++reads < 3 ? 1 : 0);
    const out = await run(form, SIM_SLIM_KEY);
    expect(out).toBeNull();
    expect(picker.saveCalls).toEqual([]);
    expect(form.logTextBox.Text).toContain('Grabbing RAM data \r\n..');
    expect(form.logTextBox.Text).not.toContain('...');
    expect(form.logTextBox.Text.split('re-parseing file').length).toBe(2);
    // (The original leaves the wait cursor on; runOperation puts the arrow back whenever an operation ends.)
  });
});

describe('ReadKeyFromModePage25', () => {
  it('reads the key at 10 of MODE SENSE(10) page 0x25', async () => {
    const { form } = await startForm('mock=liteon-phat');
    const key = new Uint8Array(16);
    expect(await form.ReadKeyFromModePage25(key)).toBe(1);
    expect(same(key, SIM_PHAT_KEY)).toBe(true);
  });

  it('is 0 for a drive that answers the command with an error', async () => {
    const { form } = await startForm('mock=hitachi');
    const key = new Uint8Array(16).fill(7);
    expect(await form.ReadKeyFromModePage25(key)).toBe(0);
    expect(key.every((b) => b === 7)).toBe(true);
  });

  it('is 0 with no port in the list', async () => {
    const { form } = await startForm('mock=no-drive');
    form.ioPortComboBox.Items.Clear();
    expect(await form.ReadKeyFromModePage25(new Uint8Array(16))).toBe(0);
  });
});
