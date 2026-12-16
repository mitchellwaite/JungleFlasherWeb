// @vitest-environment happy-dom

import { beforeAll, describe, expect, it } from 'vitest';
import { FormWindowState, MessageBoxButtons } from '../../src/forms/core';
import { Form } from '../../src/forms/form';
import { MessageBox } from '../../src/forms/messagebox';
import { desktopHost } from '../../src/forms/windows';
import { startShell } from '../../src/shell';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const opened: string[] = [];
const item = (name: string) => ({ name, icon: 'data:,', open: () => opened.push(name) });

beforeAll(() => {
  // happy-dom has no popovers (the Start menu is one).
  HTMLElement.prototype.showPopover ??= function () {};
  HTMLElement.prototype.hidePopover ??= function () {};
  startShell(
    {
      user: { name: 'JungleFlasherWeb', picture: null },
      programs: [item('JungleFlasherWeb'), item('Notepad')],
      places: [item('Session Log'), 'separator', item('Drive Flashing Guide')],
      desktop: [item('JungleFlasherWeb'), item('Notepad')],
    },
    (error) => {
      throw error;
    },
  );
});

const taskButtons = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('.jf-task')];

describe('the shell', () => {
  it('puts the windows on its desktop, above the taskbar', async () => {
    const form = new Form();
    await form.showMain();
    expect(form.element.parentElement).toBe(desktopHost());
    expect(desktopHost().classList.contains('jf-desktop')).toBe(true);
    expect(document.querySelector('.jf-taskbar')).not.toBeNull();
  });

  it('has a taskbar button for each window that shows in the taskbar, none for a message box', async () => {
    const form = new Form();
    form.Text = 'A window';
    form.Show();
    await settle();
    const box = MessageBox.Show(form, 'text', 'A box', MessageBoxButtons.OK);
    await settle();
    const texts = taskButtons().map((b) => b.textContent);
    expect(texts).toContain('A window');
    expect(texts).not.toContain('A box');
    // The owner's button is pressed for its box.
    expect(
      taskButtons()
        .find((b) => b.textContent === 'A window')
        ?.classList.contains('jf-pressed'),
    ).toBe(true);
    Form.ActiveForm?.Close();
    await box;
    form.Close();
    await settle();
  });

  it('minimizes the active window from its button and brings it back', async () => {
    const form = new Form();
    form.Text = 'Minimize me';
    form.Show();
    await settle();
    const button = (): HTMLButtonElement => taskButtons().find((b) => b.textContent === 'Minimize me')!;
    button().click();
    expect(form.WindowState).toBe(FormWindowState.Minimized);
    await settle();
    button().click();
    expect(form.WindowState).toBe(FormWindowState.Normal);
    form.Close();
    await settle();
  });

  it('opens a desktop icon on a double-click', () => {
    opened.length = 0;
    const icon = [...document.querySelectorAll('.jf-desktop-icon')].find((i) => i.textContent === 'Notepad')!;
    icon.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(opened).toEqual(['Notepad']);
  });

  it('opens the Start menu, and runs what is clicked in it', async () => {
    opened.length = 0;
    (document.querySelector('.jf-start') as HTMLElement).click();
    const menu = document.querySelector('.jf-startmenu');
    expect(menu).not.toBeNull();
    const rows = [...menu!.querySelectorAll('.jf-startmenu-item')];
    expect(rows.map((r) => r.textContent)).toEqual([
      'JungleFlasherWeb',
      'Notepad',
      'Session Log',
      'Drive Flashing Guide',
    ]);
    (rows[2] as HTMLElement).click();
    expect(opened).toEqual(['Session Log']);
    expect(document.querySelector('.jf-startmenu')).toBeNull();
  });

  it('shows the time', () => {
    expect(document.querySelector('.jf-clock')?.textContent).toMatch(/\d/);
  });
});
