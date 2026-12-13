// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { Button } from '../../src/forms/buttons';
import { DialogResult, setErrorReporter } from '../../src/forms/core';
import { Form } from '../../src/forms/form';

describe('a modal form', () => {
  it('closes after an async Click handler of the button that set its DialogResult has finished', async () => {
    const form = new Form();
    const ok = new Button();
    ok.DialogResult = DialogResult.OK;
    form.Controls.Add(ok);
    const steps: string[] = [];
    let release!: () => void;
    ok.Click.add(async () => {
      steps.push('handler started');
      await new Promise<void>((resolve) => (release = resolve));
      steps.push('handler finished');
    });
    form.Closed.add(() => {
      steps.push('closed');
    });
    const shown = form.ShowDialog(null);
    ok.PerformClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(steps).toEqual(['handler started']);
    expect(form.Modal).toBe(true);
    release();
    expect(await shown).toBe(DialogResult.OK);
    expect(steps).toEqual(['handler started', 'handler finished', 'closed']);
  });

  it('takes the DialogResult the handler set last, as .NET does', async () => {
    const form = new Form();
    const ok = new Button();
    ok.DialogResult = DialogResult.OK;
    form.Controls.Add(ok);
    ok.Click.add(async () => {
      await Promise.resolve();
      form.DialogResult = DialogResult.Cancel;
    });
    const shown = form.ShowDialog(null);
    ok.PerformClick();
    expect(await shown).toBe(DialogResult.Cancel);
  });

  it('still closes at once for a synchronous handler, and after a handler that failed', async () => {
    const form = new Form();
    const ok = new Button();
    ok.DialogResult = DialogResult.OK;
    form.Controls.Add(ok);
    ok.Click.add(() => {});
    const shown = form.ShowDialog(null);
    ok.PerformClick();
    expect(await shown).toBe(DialogResult.OK);

    const errors: unknown[] = [];
    setErrorReporter((error) => errors.push(error));
    const failing = new Form();
    const apply = new Button();
    apply.DialogResult = DialogResult.OK;
    failing.Controls.Add(apply);
    apply.Click.add(async () => {
      await Promise.resolve();
      throw new Error('handler failed');
    });
    try {
      const result = failing.ShowDialog(null);
      apply.PerformClick();
      expect(await result).toBe(DialogResult.OK);
      expect(errors).toHaveLength(1);
    } finally {
      setErrorReporter((error) => console.error(error));
    }
  });
});
