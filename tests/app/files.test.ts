// @vitest-environment happy-dom
// The file pickers and the page's user activation (files.ts): a browser opens a picker only within a few seconds of
// a click, so once that has run out the app asks for a click first.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFileDialog, saveFileDialog } from '../../src/app/files';
import { DialogResult, MessageBoxButtons, MessageBoxIcon } from '../../src/forms/core';
import { MessageBox } from '../../src/forms/messagebox';

let active = true;
const handle = { name: 'Dummy.bin' } as unknown as FileSystemFileHandle;
const file = new File([new Uint8Array(4)], 'Key.key');
const opened = { getFile: () => Promise.resolve(file) } as unknown as FileSystemFileHandle;

beforeEach(() => {
  active = true;
  Object.defineProperty(navigator, 'userActivation', {
    value: {
      get isActive() {
        return active;
      },
    },
    configurable: true,
  });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'userActivation');
  Reflect.deleteProperty(window, 'showSaveFilePicker');
  Reflect.deleteProperty(window, 'showOpenFilePicker');
  vi.restoreAllMocks();
});

function savePicker(impl: () => Promise<FileSystemFileHandle>) {
  const picker = vi.fn(impl);
  Object.defineProperty(window, 'showSaveFilePicker', { value: picker, configurable: true });
  return picker;
}

/** MessageBox.Show answering `answer`; OK is a click, which gives the page its user activation back. */
function boxes(answer: DialogResult) {
  return vi.spyOn(MessageBox, 'Show').mockImplementation(() => {
    if (answer === DialogResult.OK) active = true;
    return Promise.resolve(answer);
  });
}

const SAVE = { filter: 'Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*', fileName: 'Dummy.bin' };

describe('saveFileDialog', () => {
  it('opens the picker at once while the click that led here is recent', async () => {
    const picker = savePicker(() => Promise.resolve(handle));
    const show = boxes(DialogResult.OK);
    expect(await saveFileDialog(SAVE)).toBe(handle);
    expect(picker).toHaveBeenCalledTimes(1);
    expect(picker.mock.calls[0]).toEqual([
      expect.objectContaining({ id: 'jf-save', suggestedName: 'Dummy.bin' }),
    ]);
    expect(show).not.toHaveBeenCalled();
  });

  it('asks for a click first when it has run out, and opens the picker from it', async () => {
    active = false;
    const picker = savePicker(() => Promise.resolve(handle));
    const show = boxes(DialogResult.OK);
    expect(await saveFileDialog(SAVE)).toBe(handle);
    expect(show).toHaveBeenCalledWith(
      'Click OK to choose where to save Dummy.bin.',
      'Save As',
      MessageBoxButtons.OKCancel,
      MessageBoxIcon.Information,
    );
    expect(picker).toHaveBeenCalledTimes(1);
  });

  it("Cancel on that box is the dialog's Cancel: no picker, null", async () => {
    active = false;
    const picker = savePicker(() => Promise.resolve(handle));
    boxes(DialogResult.Cancel);
    expect(await saveFileDialog(SAVE)).toBeNull();
    expect(picker).not.toHaveBeenCalled();
  });

  it('a picker refused for want of a gesture gets the box once more, then opens', async () => {
    let calls = 0;
    const picker = savePicker(() => {
      calls++;
      if (calls === 1)
        return Promise.reject(
          new DOMException('Must be handling a user gesture to show a file picker.', 'SecurityError'),
        );
      return Promise.resolve(handle);
    });
    const show = boxes(DialogResult.OK);
    expect(await saveFileDialog(SAVE)).toBe(handle);
    expect(show).toHaveBeenCalledTimes(1);
    expect(picker).toHaveBeenCalledTimes(2);
  });

  it('Edge\'s refusal (NotAllowedError, "User activation required.") gets the box too, then opens', async () => {
    let calls = 0;
    const picker = savePicker(() =>
      ++calls === 1
        ? Promise.reject(
            new DOMException(
              "Failed to execute 'showSaveFilePicker' on 'Window': User activation required.",
              'NotAllowedError',
            ),
          )
        : Promise.resolve(handle),
    );
    const show = boxes(DialogResult.OK);
    expect(await saveFileDialog(SAVE)).toBe(handle);
    expect(show).toHaveBeenCalledTimes(1);
    expect(picker).toHaveBeenCalledTimes(2);
  });

  it('refused twice (a JungleFlasherWeb change): null, and the log says why', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const name of ['SecurityError', 'NotAllowedError']) {
      savePicker(() => Promise.reject(new DOMException('no', name)));
      boxes(DialogResult.OK);
      const log = { AppendText: vi.fn() };
      expect(await saveFileDialog({ ...SAVE, log })).toBeNull();
      expect(log.AppendText).toHaveBeenCalledWith(
        '\r\nSave failed: Dummy.bin not saved, the browser refused the file picker (' + name + ').\r\n',
      );
    }
  });

  it('any other error still goes to the caller', async () => {
    savePicker(() => Promise.reject(new TypeError('bad types')));
    await expect(saveFileDialog(SAVE)).rejects.toThrow('bad types');
  });

  it('a cancelled picker is null, and the log says so', async () => {
    savePicker(() => Promise.reject(new DOMException('cancelled', 'AbortError')));
    const log = { AppendText: vi.fn() };
    expect(await saveFileDialog({ ...SAVE, log })).toBeNull();
    expect(log.AppendText).toHaveBeenCalledExactlyOnceWith('\r\nSave cancelled: Dummy.bin not saved.\r\n');
  });

  it('Cancel on the box is logged the same', async () => {
    active = false;
    savePicker(() => Promise.resolve(handle));
    boxes(DialogResult.Cancel);
    const log = { AppendText: vi.fn() };
    expect(await saveFileDialog({ ...SAVE, log })).toBeNull();
    expect(log.AppendText).toHaveBeenCalledExactlyOnceWith('\r\nSave cancelled: Dummy.bin not saved.\r\n');
  });

  it('a browser without the picker: null, and the log says so', async () => {
    const log = { AppendText: vi.fn() };
    expect(await saveFileDialog({ ...SAVE, log })).toBeNull();
    expect(log.AppendText).toHaveBeenCalledExactlyOnceWith(
      '\r\nSave failed: Dummy.bin not saved, this browser has no file picker.\r\n',
    );
  });

  it('a save that happens logs nothing here', async () => {
    savePicker(() => Promise.resolve(handle));
    const log = { AppendText: vi.fn() };
    expect(await saveFileDialog({ ...SAVE, log })).toBe(handle);
    expect(log.AppendText).not.toHaveBeenCalled();
  });
});

describe('openFileDialog', () => {
  it("asks with the filter's first description when the click has run out", async () => {
    active = false;
    const picker = vi.fn(() => Promise.resolve([opened]));
    Object.defineProperty(window, 'showOpenFilePicker', { value: picker, configurable: true });
    const show = boxes(DialogResult.OK);
    const result = await openFileDialog('LO83info file (*.key)|*.key|All Files (*.*)|*.*');
    expect(result?.file).toBe(file);
    expect(show).toHaveBeenCalledWith(
      'Click OK to choose the file to open: LO83info file (*.key).',
      'Open',
      MessageBoxButtons.OKCancel,
      MessageBoxIcon.Information,
    );
  });

  it('opens at once while the click is recent, and Cancel on the box is null', async () => {
    const picker = vi.fn(() => Promise.resolve([opened]));
    Object.defineProperty(window, 'showOpenFilePicker', { value: picker, configurable: true });
    const show = boxes(DialogResult.Cancel);
    expect((await openFileDialog('Key file (*.bin)|*.bin'))?.file).toBe(file);
    expect(show).not.toHaveBeenCalled();
    active = false;
    expect(await openFileDialog('Key file (*.bin)|*.bin')).toBeNull();
    expect(picker).toHaveBeenCalledTimes(1);
  });

  it("lists only the filter's own extensions, under a MIME type with none of its own", async () => {
    // Under application/octet-stream, Chromium added the system's extensions for it (.exe, .com) to .bin.
    const picker = vi.fn((_options: OpenFilePickerOptions) => Promise.resolve([opened]));
    Object.defineProperty(window, 'showOpenFilePicker', { value: picker, configurable: true });
    await openFileDialog('Firmware Images (*.bin)|*.bin|All Files (*.*)|*.*');
    await openFileDialog('LTPlus files |LTPlus-*.bin;LT-*.bin|All Files (*.*)|*.*');
    expect(picker.mock.calls.map(([options]) => options.types)).toEqual([
      [{ description: 'Firmware Images (*.bin)', accept: { 'application/x-jungleflasherweb': ['.bin'] } }],
      [{ description: 'LTPlus files ', accept: { 'application/x-jungleflasherweb': ['.bin', '.bin'] } }],
    ]);
  });
});
