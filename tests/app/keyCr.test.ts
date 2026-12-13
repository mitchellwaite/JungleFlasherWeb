// @vitest-environment happy-dom
// Load RGH Exports (the KeyCR dialog) and the Target menu's Key C/R (targetKeyCrMenuItem_Click,
// ReadKeyFromModePage25), on synthetic LTU and LTU2 images and synthetic exports. The key is the simulated phat's
// own synthetic key (SIM_PHAT_KEY), so the drive verifies it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form1 } from '../../src/app/index';
import { KeyCR } from '../../src/dialogs/keyCr';
import { DecodeLtuKey } from '../../src/firmware/ltu';
import { DialogResult } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import {
  ltu2Sig1175_d,
  ltu2Xor1,
  ltu2Xor2_b,
  ltu2Xor3_j,
  ltuSig1175_kb,
} from '../../src/generated/data/form1_data';
import { SIM_PHAT_KEY } from '../../src/usb/sim';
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

  it("a slim drive's RAM blocks are phase 11: the branch stops, logging and saving nothing more", async () => {
    const form = await withTarget(ltu2Target(), 7);
    form.keyDriveModelLabel.Text = 'DG-16D4S        ';
    await run(form);
    expect(form.logTextBox.Text).not.toContain('Grabbing RAM data');
    expect(form.logTextBox.Text.split('re-parseing file').length).toBe(2);
    expect(picker.saveCalls).toEqual([]);
  });

  it('a DG-16D5S fails the key check until phase 11 (VerifySlimDriveKey)', async () => {
    const form = await withTarget(ltu2Target(), 7, 'liteon-slim2');
    await run(form);
    expect(form.logTextBox.Text).toContain('Key Verification Failed !! \r\n');
    expect(picker.saveCalls.length).toBe(1);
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
    const { form } = await startForm('mock=liteon-slim2');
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
