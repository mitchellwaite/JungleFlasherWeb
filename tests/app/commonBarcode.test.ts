// @vitest-environment happy-dom
// Barcode Search (Common_Barcode): the dialog as the original has it (no events: OK closes it with whatever is in
// the box). Its public methods have no callers and are not ported.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Common_Barcode } from '../../src/dialogs/commonBarcode';
import { DialogResult } from '../../src/forms/core';
import { Form } from '../../src/forms/form';

afterEach(async () => {
  const open = Form.ActiveForm;
  if (open instanceof Common_Barcode) {
    open.Close();
    await vi.waitFor(() => expect(Form.ActiveForm).not.toBe(open));
  }
  vi.restoreAllMocks();
});

async function opened(): Promise<{ dialog: Common_Barcode; result: Promise<DialogResult> }> {
  const dialog = new Common_Barcode();
  const result = dialog.ShowDialog(null);
  await vi.waitFor(() => expect(Form.ActiveForm).toBe(dialog));
  return { dialog, result };
}

describe('the dialog', () => {
  it('opens with the common barcode in the box (20 characters, three spaces after it), OK enabled', async () => {
    const { dialog } = await opened();
    expect(dialog.Text).toBe('Barcode Search');
    expect(dialog.coverGroupBox.Text).toBe('Cover');
    expect(dialog.coverBarcodeTextBox.Text).toBe('D608CG73880800348   ');
    expect(dialog.coverBarcodeTextBox.MaxLength).toBe(17);
    expect(dialog.okButton.Enabled).toBe(true);
    expect(dialog.AcceptButton).toBe(dialog.okButton);
    expect(dialog.CancelButton).toBe(dialog.cancelDialogButton);
  });

  it('OK closes it with OK, whatever the box holds; the caller takes the first 17 characters', async () => {
    const { dialog, result } = await opened();
    dialog.coverBarcodeTextBox.Text = 'D608CG833907010F0';
    dialog.okButton.PerformClick();
    expect(await result).toBe(DialogResult.OK);
    expect(dialog.coverBarcodeTextBox.Text.substring(0, 17)).toBe('D608CG833907010F0');
  });

  it('Cancel closes it with Cancel', async () => {
    const { dialog, result } = await opened();
    dialog.cancelDialogButton.PerformClick();
    expect(await result).toBe(DialogResult.Cancel);
  });
});
