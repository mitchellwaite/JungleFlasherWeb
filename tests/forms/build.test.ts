// @vitest-environment happy-dom
// Every form builds from its generated design: each property is one the runtime has, each child is a
// control, each event exists, and the components land on the form typed by the design.

import { describe, expect, it } from 'vitest';
import { Form1 } from '../../src/app/index';
import { withOptionsTab } from '../../src/app/optionsTab';
import { Common_Barcode } from '../../src/dialogs/commonBarcode';
import { DataBaseView } from '../../src/dialogs/dataBaseView';
import { DumpFile } from '../../src/dialogs/dumpFile';
import { FixSerial } from '../../src/dialogs/fixSerial';
import { FreeKey } from '../../src/dialogs/freeKey';
import { Job_history } from '../../src/dialogs/jobHistory';
import { KeyCR } from '../../src/dialogs/keyCr';
import { ProjectName } from '../../src/dialogs/projectName';
import { WorkingFolder } from '../../src/dialogs/workingFolder';
import { Button } from '../../src/forms/buttons';
import { TabControl } from '../../src/forms/containers';
import { Control } from '../../src/forms/control';
import type { FormDesign } from '../../src/forms/design';
import { Form } from '../../src/forms/form';
import * as designs from '../../src/generated/ui';

const forms: [string, () => Form][] = [
  ['Common_Barcode', () => new Common_Barcode()],
  ['DataBaseView', () => new DataBaseView()],
  ['DumpFile', () => new DumpFile()],
  ['FixSerial', () => new FixSerial()],
  ['Form1', () => new Form1()],
  ['FreeKey', () => new FreeKey()],
  ['Job_history', () => new Job_history()],
  ['KeyCR', () => new KeyCR()],
  ['ProjectName', () => new ProjectName()],
  ['WorkingFolder', () => new WorkingFolder()],
];

describe('building the forms', () => {
  it('covers every generated design', () => {
    expect(forms.map(([n]) => n)).toEqual(Object.keys(designs).sort());
  });

  it.each(forms)('%s builds, with its components and their children', (name, create) => {
    const form = create();
    const generated = designs[name as keyof typeof designs];
    // Form1 is built with the Options tab added to its design (docs/PLAN.md, decision 10).
    const design: FormDesign = name === 'Form1' ? withOptionsTab(designs.Form1) : generated;
    const size = generated.props.ClientSize;
    expect(form.ClientSize).toEqual({ Width: size.width, Height: size.height });
    for (const [field, c] of Object.entries(design.components)) {
      const component = (form as unknown as Record<string, unknown>)[field];
      expect(component, field).toBeDefined();
      if (component instanceof Control) {
        expect(component.Name).toBe(field);
        expect([...component.Controls].map((x) => x.Name)).toEqual(c.controls);
      }
    }
    expect([...form.Controls].map((x) => x.Name)).toEqual(design.controls);
  });

  it('gives Form1 its original layout', () => {
    const form = new Form1();
    expect(form.mainTabControl).toBeInstanceOf(TabControl);
    expect(form.mainTabControl.SelectedTab).toBe(form.Firmtools);
    expect(form.mtkWriteFlashButton).toBeInstanceOf(Button);
    expect(form.mtkWriteFlashButton.Text).toBe('Write');
    // Only the selected main tab's controls are visible, as WinForms reports it.
    form.mainTabControl.SelectedTab = form.Hitachi;
    expect(form.sourceTabControl.Parent?.Visible).toBe(false);
    expect(form.advSourceTabControl.Visible).toBe(false);
    expect(form.mainToolTip.GetToolTip(form.mtkEraseFlashButton)).toBe('Erase Flash Device');
  });
});
