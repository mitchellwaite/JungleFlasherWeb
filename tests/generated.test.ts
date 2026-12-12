// Checks over the committed src/generated/ui: they must hold together whether or not the decompilation
// is checked out.

import { describe, expect, expectTypeOf, it } from 'vitest';
import type { DesignValue, FormDesign } from '../src/forms/design';
import * as forms from '../src/generated/ui';

const all: [string, FormDesign][] = Object.entries(forms);

/** Every value in a design, with where it is. */
function* values(form: FormDesign): Generator<[string, DesignValue]> {
  for (const [k, v] of Object.entries(form.props)) yield [`${form.name}.${k}`, v];
  for (const [name, c] of Object.entries(form.components)) {
    for (const v of c.args) yield [`${name}(args)`, v];
    for (const [k, v] of Object.entries(c.props)) yield [`${name}.${k}`, v];
    for (const [k, list] of Object.entries(c.collections)) for (const v of list) yield [`${name}.${k}`, v];
    for (const call of c.calls) for (const v of call.args) yield [`${name}.${call.method}()`, v];
  }
}

describe('generated designs', () => {
  it('has the eleven forms', () => {
    expect(all.map(([n]) => n).sort()).toEqual([
      'Common_Barcode',
      'DataBaseView',
      'DumpFile',
      'FixSerial',
      'Form1',
      'FreeKey',
      'Job_history',
      'KeyCR',
      'ProjectName',
      'Welcome',
      'WorkingFolder',
    ]);
  });

  it.each(all)('%s: references, children and images resolve', (_, form) => {
    const names = new Set(Object.keys(form.components));
    for (const c of [...form.controls, ...Object.values(form.components).flatMap((x) => x.controls)]) {
      expect(names.has(c), c).toBe(true);
    }
    for (const [where, v] of values(form)) {
      if (typeof v !== 'object' || v === null) continue;
      if (v.kind === 'ref') expect(names.has(v.name), where).toBe(true);
      if (v.kind === 'resource') expect(v.url, where).toMatch(/\.(png|bmp|ico)$/);
    }
    expect(form.props['Name']).toBe(form.name);
  });

  it('gives Form1 the original window', () => {
    const { Form1 } = forms;
    expect(Form1.props.ClientSize).toEqual({ kind: 'size', width: 682, height: 576 });
    expect(Form1.props.Text).toBe('JungleFlasherEx 0.1.97 Beta');
    expect(Form1.components.mainTabControl.controls).toEqual(['Firmtools', 'DVDKey32', 'Benq', 'Hitachi']);
    expect(
      ['Firmtools', 'DVDKey32', 'Benq', 'Hitachi'].map((t) => forms.Form1.components[t as 'Benq'].props.Text),
    ).toEqual(['  FirmwareTool 32  ', '  DVDKey 32  ', '  MTK Flash 32  ', '  Hitachi GDR3120  ']);
  });

  it('types each component by its field name', () => {
    expectTypeOf(forms.Form1.components.mtkWriteFlashButton.type).toEqualTypeOf<'Button'>();
    expectTypeOf(forms.Form1.components.logTextBox.type).toEqualTypeOf<'TextBox'>();
  });
});
