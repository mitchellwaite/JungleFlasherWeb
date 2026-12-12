// @vitest-environment happy-dom
// The forms runtime's WinForms semantics: what ported code relies on.

import { describe, expect, it, vi } from 'vitest';
import { Button, CheckBox, RadioButton } from '../../src/forms/buttons';
import { GroupBox, TabControl, TabPage } from '../../src/forms/containers';
import { CheckState, Event, EventArgs, Point, setErrorReporter } from '../../src/forms/core';
import { ComboBox, ListBox } from '../../src/forms/lists';
import { ContextMenu, MenuItem } from '../../src/forms/menus';
import { Label, TextBox } from '../../src/forms/text';

describe('Event', () => {
  it('calls handlers in order and reports what they throw', async () => {
    const reported: unknown[] = [];
    setErrorReporter((e) => reported.push(e));
    const calls: string[] = [];
    const event = new Event();
    event.add(() => void calls.push('a'));
    event.add(() => {
      throw new Error('b');
    });
    event.add(async () => {
      calls.push('c');
      throw new Error('d');
    });
    event.invoke(null, EventArgs.Empty);
    await Promise.resolve();
    expect(calls).toEqual(['a', 'c']);
    expect(reported.map((e) => (e as Error).message)).toEqual(['b', 'd']);
    setErrorReporter((e) => console.error(e));
  });
});

describe('Control', () => {
  it('reads Enabled and Visible through its parents, and tells enabled children', () => {
    const group = new GroupBox();
    const a = new Button();
    const b = new Button();
    b.Enabled = false;
    group.Controls.Add(a);
    group.Controls.Add(b);
    const changed: string[] = [];
    a.EnabledChanged.add(() => void changed.push('a'));
    b.EnabledChanged.add(() => void changed.push('b'));
    group.Enabled = false;
    expect(a.Enabled).toBe(false);
    expect(changed).toEqual(['a']);
    group.Enabled = true;
    expect(a.Enabled).toBe(true);
    expect(b.Enabled).toBe(false);
    expect(a.element.classList.contains('jf-disabled')).toBe(false);
    expect(b.element.classList.contains('jf-disabled')).toBe(true);
  });

  it('puts the first control added on top and orders the DOM by TabIndex', () => {
    const group = new GroupBox();
    const first = new Label();
    const second = new Label();
    first.TabIndex = 5;
    second.TabIndex = 1;
    group.Controls.Add(first);
    group.Controls.Add(second);
    expect(Number(first.element.style.zIndex)).toBeGreaterThan(Number(second.element.style.zIndex));
    const order = [...group.element.children].filter((e) => e.classList.contains('jf-label'));
    expect(order).toEqual([second.element, first.element]);
  });

  it('raises TextChanged only when the text changes', () => {
    const label = new Label();
    const changed = vi.fn();
    label.TextChanged.add(changed);
    label.Text = 'a';
    label.Text = 'a';
    label.Text = null;
    expect(changed).toHaveBeenCalledTimes(2);
    expect(label.Text).toBe('');
  });

  it('keeps Location and Size', () => {
    const label = new Label();
    label.Location = new Point(8, 16);
    label.Width = 40;
    expect([label.Left, label.Top, label.Width, label.Right]).toEqual([8, 16, 40, 48]);
    expect(label.element.style.left).toBe('8px');
  });
});

describe('CheckBox and RadioButton', () => {
  it('raises CheckedChanged when CheckState changes Checked', () => {
    const box = new CheckBox();
    const changed = vi.fn();
    box.CheckedChanged.add(changed);
    box.CheckState = CheckState.Unchecked;
    expect(changed).not.toHaveBeenCalled();
    box.CheckState = CheckState.Checked;
    box.Checked = true;
    expect(changed).toHaveBeenCalledTimes(1);
    expect(box.Checked).toBe(true);
  });

  it('unchecks the other radio buttons in its container before its own event', () => {
    const group = new GroupBox();
    const a = new RadioButton();
    const b = new RadioButton();
    const other = new GroupBox();
    const c = new RadioButton();
    group.Controls.Add(a);
    group.Controls.Add(b);
    other.Controls.Add(c);
    const events: string[] = [];
    for (const [name, r] of [
      ['a', a],
      ['b', b],
      ['c', c],
    ] as const) {
      r.CheckedChanged.add(() => void events.push(`${name}=${r.Checked}`));
    }
    a.Checked = true;
    c.Checked = true;
    b.Checked = true;
    expect(events).toEqual(['a=true', 'c=true', 'a=false', 'b=true']);
    expect(c.Checked).toBe(true);
  });
});

describe('TextBox', () => {
  it('gives multiline text with "\\r\\n" line ends, as WinForms does', () => {
    const box = new TextBox();
    box.Multiline = true;
    box.Text = 'one\r\ntwo';
    box.AppendText('\r\nthree');
    expect(box.Text).toBe('one\r\ntwo\r\nthree');
    expect(box.Lines).toEqual(['one', 'two', 'three']);
  });

  it('raises TextChanged for AppendText', () => {
    const box = new TextBox();
    const changed = vi.fn();
    box.TextChanged.add(changed);
    box.AppendText('x');
    box.AppendText('');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('is grey when read-only, unless its BackColor is set', () => {
    const box = new TextBox();
    box.ReadOnly = true;
    expect(box.element.classList.contains('jf-grey')).toBe(true);
    box.BackColor = '#ffffff';
    expect(box.element.classList.contains('jf-grey')).toBe(false);
  });
});

describe('lists', () => {
  it('ComboBox: Clear and RemoveAt move the selection without SelectedIndexChanged', () => {
    const combo = new ComboBox();
    combo.Items.AddRange(['0x0000', '0x0000', 'x']);
    combo.SelectedIndex = 2;
    const changed = vi.fn();
    combo.SelectedIndexChanged.add(changed);
    combo.Items.RemoveAt(0);
    expect(combo.SelectedIndex).toBe(1);
    combo.Items.Clear();
    expect(combo.SelectedIndex).toBe(-1);
    expect(combo.Text).toBe('x');
    combo.Items.Add('0x0000');
    combo.SelectedIndex = 0;
    expect(changed).toHaveBeenCalledOnce();
  });

  it('ComboBox: SelectedIndex sets the text and raises its event', () => {
    const combo = new ComboBox();
    combo.Items.AddRange(['a', 'b']);
    const changed = vi.fn();
    combo.SelectedIndexChanged.add(changed);
    combo.SelectedIndex = 1;
    expect(combo.Text).toBe('b');
    combo.Text = 'a';
    expect(combo.SelectedIndex).toBe(0);
    expect(changed).toHaveBeenCalledTimes(2);
    combo.Items.RemoveAt(0);
    expect(combo.SelectedIndex).toBe(-1);
  });

  it('ComboBox: selects an item whose text another item has too', () => {
    const combo = new ComboBox();
    combo.Items.AddRange(['0x0000', '0x0000']);
    combo.SelectedIndex = 1;
    expect(combo.SelectedIndex).toBe(1);
    expect(combo.Text).toBe('0x0000');
  });

  it('ListBox: items and selection', () => {
    const list = new ListBox();
    list.Items.Add('Created\t\t2026');
    list.Items.Add('1\t\t2026');
    list.SelectedIndex = 1;
    expect(list.SelectedItem).toBe('1\t\t2026');
    expect(() => (list.SelectedIndex = 2)).toThrow(RangeError);
  });
});

describe('TabControl', () => {
  it('selects the page set before the pages were added, and shows only it', () => {
    const tabs = new TabControl();
    tabs.SelectedIndex = 1;
    const pages = [new TabPage(), new TabPage(), new TabPage()];
    for (const p of pages) tabs.Controls.Add(p);
    expect(tabs.SelectedIndex).toBe(1);
    expect(pages.map((p) => p.element.hidden)).toEqual([true, false, true]);
    const changed = vi.fn();
    tabs.SelectedIndexChanged.add(changed);
    tabs.SelectedTab = pages[2] ?? null;
    expect(changed).toHaveBeenCalledOnce();
    expect(pages.map((p) => p.element.hidden)).toEqual([true, true, false]);
  });
});

describe('menus', () => {
  it('keeps items in order, with their parent', () => {
    const menu = new ContextMenu();
    const a = new MenuItem('A');
    const b = new MenuItem('-');
    menu.MenuItems.AddRange([a, b]);
    expect(b.Index).toBe(1);
    expect(b.IsSeparator).toBe(true);
    b.Index = 0;
    expect([...menu.MenuItems]).toEqual([b, a]);
    expect(a.Parent).toBe(menu);
  });
});
