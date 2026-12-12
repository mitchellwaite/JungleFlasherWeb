// @vitest-environment happy-dom
// The CK3 Pro LCD menu's DVDKey 32 entries (HandleCk3cpMenuButton, menu 2 at level 3, the right button): each runs
// its extraction as an operation, as the original's button thread ran it, then goes back to the title.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Form1 } from '../../src/app/index';
import { startForm } from './helpers';

afterEach(() => {
  vi.restoreAllMocks();
});

const ENTRIES = [
  [1, 'ExtractDvdKey32Files'],
  [2, 'RunLo83InfoExtraction'],
  [3, 'CreateDummyFromIxtreme'],
  [4, 'CreateDummyFromKeyDb'],
] as const;

describe('the CK3 Pro menu, DVDKey 32', () => {
  it.each(ENTRIES)('entry %i runs %s as an operation, then goes back to the title', async (sub, name) => {
    const { form } = await startForm('mock=liteon-phat');
    const ran: string[] = [];
    for (const [, other] of ENTRIES) {
      vi.spyOn(form, other).mockImplementation(() => {
        ran.push(other);
        return Promise.resolve();
      });
    }
    const title = vi.spyOn(form, 'RestoreCk3cpLcdTitleLater').mockResolvedValue(undefined);
    const queued = vi.spyOn(form, 'runOperation');
    form.ck3cpMenuLevel = 3;
    form.ck3cpMenuIndex = 2;
    form.ck3cpSubMenuIndex = sub;
    await form.HandleCk3cpMenuButton(4);
    expect(ran).toEqual([name]);
    expect(queued).toHaveBeenCalledTimes(1);
    expect(title).toHaveBeenCalledTimes(1);
    expect(menu(form)).toEqual([0, 1, 1]);
  });
});

function menu(form: Form1): number[] {
  return [form.ck3cpMenuLevel, form.ck3cpMenuIndex, form.ck3cpSubMenuIndex];
}
