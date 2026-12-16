// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DialogResult } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { MessageBox } from '../../src/forms/messagebox';
import { foregroundWindow, windows } from '../../src/forms/windows';
import { decodeText, encodeText, openNotepad } from '../../src/shell/notepad';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => vi.restoreAllMocks());

describe('Notepad', () => {
  it('opens with the caption and text it is given, unmodified, as WM_SETTEXT left it', async () => {
    const notepad = openNotepad('JungleFlasherEx log - job1', 'line 1\r\nline 2\r\n');
    await settle();
    expect(notepad.Text).toBe('JungleFlasherEx log - job1');
    expect(notepad.textBox.Text).toBe('line 1\r\nline 2\r\n');
    expect(notepad.textBox.Modified).toBe(false);
    expect(foregroundWindow()).toBe(notepad);
    const show = vi.spyOn(MessageBox, 'Show');
    notepad.Close();
    await settle();
    expect(show).not.toHaveBeenCalled();
    expect(windows()).not.toContain(notepad);
  });

  it('is Untitled with no text, and asks before closing on a change', async () => {
    const notepad = openNotepad();
    await settle();
    expect(notepad.Text).toBe('Untitled - Notepad');
    notepad.textBox.SelectedText = 'hello';
    expect(notepad.textBox.Modified).toBe(true);

    const asked: unknown[][] = [];
    let answer: DialogResult = DialogResult.Cancel;
    vi.spyOn(MessageBox, 'Show').mockImplementation((...args: unknown[]) => {
      asked.push(args);
      return Promise.resolve(answer);
    });
    notepad.Close();
    await settle();
    expect(asked[0]?.[0]).toBe(notepad);
    expect(asked[0]?.[1]).toBe(
      'The text in the Untitled file has changed.\r\n\r\nDo you want to save the changes?',
    );
    expect(asked[0]?.[2]).toBe('Notepad');
    expect(windows()).toContain(notepad);

    answer = DialogResult.No;
    notepad.Close();
    await settle();
    expect(windows()).not.toContain(notepad);
  });

  it('is a program of its own: a JungleFlasher modal form doesn’t disable it', async () => {
    const main = new Form();
    await main.showMain();
    const notepad = openNotepad();
    await settle();
    const dialog = new Form();
    const shown = dialog.ShowDialog(main);
    await settle();
    expect(main._disabled).toBe(true);
    expect(notepad._disabled).toBe(false);
    dialog.Close();
    await shown;
    notepad.Close();
    await settle();
  });

  it('turns Word Wrap on and off from the Format menu', () => {
    const notepad = openNotepad();
    expect(notepad.textBox.WordWrap).toBe(false);
    notepad.wordWrapItem.PerformClick();
    expect(notepad.wordWrapItem.Checked).toBe(true);
    expect(notepad.textBox.WordWrap).toBe(true);
    notepad.wordWrapItem.PerformClick();
    expect(notepad.textBox.WordWrap).toBe(false);
    notepad.Close();
  });

  it('enables Cut, Copy and Delete only with a selection', async () => {
    const notepad = openNotepad('t', 'some text');
    await settle();
    notepad.editMenu.Popup.invoke(notepad.editMenu, {});
    expect(notepad.cutItem.Enabled).toBe(false);
    notepad.textBox.Select(0, 4);
    notepad.editMenu.Popup.invoke(notepad.editMenu, {});
    expect(notepad.cutItem.Enabled).toBe(true);
    expect(notepad.copyItem.Enabled).toBe(true);
    expect(notepad.deleteItem.Enabled).toBe(true);
    notepad.Close();
    await settle();
  });
});

describe('Notepad’s files', () => {
  it('saves ANSI when it can, and UTF-8 with a byte order mark when it can’t', () => {
    expect([...encodeText('a\r\né€')]).toEqual([0x61, 0x0d, 0x0a, 0xe9, 0x80]);
    expect([...encodeText('一')]).toEqual([0xef, 0xbb, 0xbf, 0xe4, 0xb8, 0x80]);
  });

  it('reads Unicode by its byte order mark, UTF-8 when it is valid, else ANSI', () => {
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x00, 0x4e]))).toBe('a一');
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0xe4, 0xb8, 0x80]))).toBe('一');
    expect(decodeText(new Uint8Array([0xc3, 0xa9]))).toBe('é');
    expect(decodeText(new Uint8Array([0xe9, 0x80]))).toBe('é€');
  });
});
