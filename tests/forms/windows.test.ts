// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { Button } from '../../src/forms/buttons';
import { DialogResult, FormBorderStyle, FormWindowState, Point, Size } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { foregroundWindow, windows, WindowTask, workArea } from '../../src/forms/windows';

/** Lets the form's Load (and what follows it) run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function key(form: Form, keyCode: number, init: KeyboardEventInit = {}): void {
  form.element.dispatchEvent(
    new KeyboardEvent('keydown', { keyCode, bubbles: true, cancelable: true, ...init }),
  );
}

describe('windows on the desktop', () => {
  it('stacks the windows, the active one on top with an active caption', async () => {
    const first = new Form();
    const second = new Form();
    first.Show();
    second.Show();
    await settle();
    expect(foregroundWindow()).toBe(second);
    expect(first.element.classList.contains('jf-inactive')).toBe(true);
    expect(second.element.classList.contains('jf-inactive')).toBe(false);

    let activated = 0;
    first.Activated.add(() => {
      activated++;
    });
    first.element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(foregroundWindow()).toBe(first);
    expect(activated).toBe(1);
    expect(windows().indexOf(first)).toBeGreaterThan(windows().indexOf(second));
    expect(Number(first.element.style.zIndex)).toBeGreaterThan(Number(second.element.style.zIndex));
    first.Close();
    second.Close();
    await settle();
  });

  it('disables only the windows of the modal form’s program', async () => {
    const main = new Form();
    await main.showMain();
    const other = new Form();
    other._task = new WindowTask('other');
    other.Show();
    await settle();

    const dialog = new Form();
    const shown = dialog.ShowDialog(main);
    await settle();
    expect(main._disabled).toBe(true);
    expect(other._disabled).toBe(false);
    expect(foregroundWindow()).toBe(dialog);

    // The other program's window can still be activated; the disabled one brings up the dialog.
    other.Activate();
    expect(foregroundWindow()).toBe(other);
    main.Activate();
    expect(foregroundWindow()).toBe(dialog);
    expect(windows().indexOf(dialog)).toBe(windows().length - 1);

    dialog.Close();
    expect(await shown).toBe(DialogResult.Cancel);
    expect(main._disabled).toBe(false);
    expect(foregroundWindow()).toBe(main);
    other.Close();
    await settle();
  });

  it('clicks the CancelButton on Escape', async () => {
    const dialog = new Form();
    const cancel = new Button();
    cancel.DialogResult = DialogResult.Cancel;
    dialog.Controls.Add(cancel);
    dialog.CancelButton = cancel;
    const shown = dialog.ShowDialog(null);
    await settle();
    key(dialog, 27);
    expect(await shown).toBe(DialogResult.Cancel);
  });

  it('minimizes a window and activates the next one; activating brings it back', async () => {
    const below = new Form();
    const above = new Form();
    below.Show();
    above.Show();
    await settle();
    above.WindowState = FormWindowState.Minimized;
    expect(above.element.classList.contains('jf-minimized')).toBe(true);
    expect(above._onScreen).toBe(false);
    expect(foregroundWindow()).toBe(below);

    above.Activate();
    expect(above.WindowState).toBe(FormWindowState.Normal);
    expect(above._onScreen).toBe(true);
    expect(foregroundWindow()).toBe(above);
    below.Close();
    above.Close();
    await settle();
  });

  it('hides the windows a minimized window owns', async () => {
    const owner = new Form();
    await owner.showMain();
    const dialog = new Form();
    void dialog.ShowDialog(owner);
    await settle();
    owner.WindowState = FormWindowState.Minimized;
    expect(dialog._onScreen).toBe(false);
    expect(dialog.element.classList.contains('jf-minimized')).toBe(true);
    // Activating the owner brings it back, and the dialog with it.
    owner.Activate();
    expect(dialog._onScreen).toBe(true);
    expect(foregroundWindow()).toBe(dialog);
    dialog.Close();
    await settle();
  });

  it('maximizes a window to the work area and restores its bounds', async () => {
    const form = new Form();
    form.FormBorderStyle = FormBorderStyle.Sizable;
    form.ClientSize = new Size(300, 200);
    form.Show();
    await settle();
    form.Location = new Point(40, 50);
    let resized = 0;
    form.Resize.add(() => {
      resized++;
    });

    // happy-dom lays nothing out: the page gets a size here.
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1024 });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 738 });
    form.WindowState = FormWindowState.Maximized;
    const area = workArea();
    expect(area).toEqual({ width: 1024, height: 738 });
    expect(form.Location).toEqual(new Point(0, 0));
    expect(form.Width).toBe(area.width);
    expect(form.Height).toBe(area.height);
    expect(resized).toBe(1);

    form.WindowState = FormWindowState.Normal;
    expect(form.Location).toEqual(new Point(40, 50));
    expect(form.ClientSize).toEqual(new Size(300, 200));
    expect(resized).toBe(2);
    form.Close();
    await settle();
  });

  it('closes a window that isn’t modal, unless its Closing cancels; the main window stays', async () => {
    const form = new Form();
    form.Show();
    await settle();
    let cancel = true;
    let closed = 0;
    form.Closing.add((_sender, e) => {
      e.Cancel = cancel;
    });
    form.Closed.add(() => {
      closed++;
    });
    form.Close();
    await settle();
    expect(windows()).toContain(form);
    cancel = false;
    form.Close();
    await settle();
    expect(windows()).not.toContain(form);
    expect(closed).toBe(1);

    const main = new Form();
    await main.showMain();
    main.Close();
    await settle();
    expect(windows()).toContain(main);
  });
});
