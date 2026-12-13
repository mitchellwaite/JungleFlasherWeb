// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initKeyDb, KeyDbStore, setKeyDb, type KeyDbPersistence, type Values } from '../../src/storage/keydb';
import { Registry } from '../../src/storage/registry';

/** An in-memory stand-in for IndexedDB that records the writes: one array per transaction. */
class FakePersistence implements KeyDbPersistence {
  readonly data = new Map<string, Values>();
  readonly batches: string[][] = [];
  failPuts = false;
  failLoad = false;
  async loadAll(): Promise<Map<string, Values>> {
    if (this.failLoad) throw new Error('refused');
    return new Map([...this.data].map(([k, v]) => [k, { ...v }]));
  }
  async write(changes: Map<string, Values | null>): Promise<void> {
    await Promise.resolve();
    if (this.failPuts) throw new Error('quota');
    const batch: string[] = [];
    for (const [path, values] of changes) {
      batch.push(`${path}=${values ? JSON.stringify(values) : 'deleted'}`);
      if (values) this.data.set(path, { ...values });
      else this.data.delete(path);
    }
    this.batches.push(batch);
  }
  get log(): string[] {
    return this.batches.flat();
  }
}

const open = (path: string) => Registry.CurrentUser.CreateSubKey(path);

let fake: FakePersistence;

beforeEach(() => {
  localStorage.clear();
  fake = new FakePersistence();
});
afterEach(() => {
  setKeyDb(null);
  vi.restoreAllMocks();
});

describe('key database in IndexedDB', () => {
  it('loads what is stored, readable at once', async () => {
    fake.data.set('JF_KeyDB\\KeyList', { '1': 'a', '2': 'b' });
    expect(await initKeyDb(fake)).toBe(true);
    const key = open('JF_KeyDB\\KeyList');
    expect(key.GetValue('1')).toBe('a');
    expect(key.ValueCount).toBe(2);
    expect(key.GetValueNames()).toEqual(['1', '2']);
    expect(key.Name).toBe('HKEY_CURRENT_USER\\JF_KeyDB\\KeyList');
  });

  it('reads a value right after SetValue, from any key object on the path', async () => {
    await initKeyDb(fake);
    open('JF_KeyDB\\SerList').SetValue('X', 'v');
    expect(open('JF_KeyDB\\SerList').GetValue('X')).toBe('v');
  });

  it('writes the keys changed in one run of code in one transaction, with their latest values', async () => {
    await initKeyDb(fake);
    const key = open('JF_KeyDB');
    key.SetValue('A', '1');
    open('JF_KeyDB\\7').SetValue('B', '2');
    key.SetValue('A', '3');
    key.DeleteValue('A');
    expect(fake.log).toEqual([]);
    const { getKeyDb } = await import('../../src/storage/keydb');
    await getKeyDb()!.flush();
    expect(fake.batches).toEqual([['JF_KeyDB=deleted', 'JF_KeyDB\\7={"B":"2"}']]);
    expect(fake.data.get('JF_KeyDB\\7')).toEqual({ B: '2' });
  });

  it('a thousand records are one transaction; changes after it go in the next, in order', async () => {
    await initKeyDb(fake);
    for (let i = 1; i <= 1000; i++) {
      const record = open(`JF_KeyDB\\${i}`);
      record.SetValue('JobName', `Job${i}`);
      record.SetValue('Key', 'k');
      open('JF_KeyDB\\KeyList').SetValue(`key${i}`, String(i));
    }
    const { getKeyDb } = await import('../../src/storage/keydb');
    await getKeyDb()!.flush();
    expect(fake.batches).toHaveLength(1);
    expect(fake.batches[0]).toHaveLength(1001);
    open('JF_KeyDB\\5').SetValue('JobName', 'renamed');
    await Promise.resolve();
    open('JF_KeyDB\\6').SetValue('JobName', 'renamed too');
    await getKeyDb()!.flush();
    expect(fake.batches.length).toBeGreaterThanOrEqual(2);
    expect(fake.data.get('JF_KeyDB\\5')?.['JobName']).toBe('renamed');
    expect(fake.data.get('JF_KeyDB\\6')?.['JobName']).toBe('renamed too');
  });

  it('does not store a key that never got a value, and does not touch localStorage', async () => {
    await initKeyDb(fake);
    open('JF_KeyDB\\Empty').Close();
    const key = open('JF_KeyDB\\KeyList');
    key.SetValue('1', 'a');
    const { getKeyDb } = await import('../../src/storage/keydb');
    await getKeyDb()!.flush();
    expect([...fake.data.keys()]).toEqual(['JF_KeyDB\\KeyList']);
    expect(localStorage.length).toBe(0);
  });

  it('DeleteValue, ValueCount, GetValueNames and case-insensitive names', async () => {
    await initKeyDb(fake);
    const key = open('JF_KeyDB\\KeyList');
    key.SetValue('Alpha', '1');
    key.SetValue('alpha', '2');
    key.SetValue('Beta', '3');
    expect(key.ValueCount).toBe(2);
    expect(key.GetValueNames()).toEqual(['Alpha', 'Beta']);
    expect(key.GetValue('ALPHA')).toBe('2');
    key.DeleteValue('BETA');
    expect(key.GetValue('Beta')).toBeNull();
    expect(key.ValueCount).toBe(1);
    key.DeleteValue('missing');
    expect(key.ValueCount).toBe(1);
  });

  it('keeps settings in localStorage', async () => {
    await initKeyDb(fake);
    open('JungleFlasher').SetValue('IOPort', '1');
    expect(localStorage.getItem('jf:HKCU\\JungleFlasher')).toBe('{"IOPort":"1"}');
    const { getKeyDb } = await import('../../src/storage/keydb');
    await getKeyDb()!.flush();
    expect(fake.log).toEqual([]);
  });

  it('logs a failed write to console.error and carries on with the next', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await initKeyDb(fake);
    const key = open('JF_KeyDB');
    fake.failPuts = true;
    key.SetValue('A', '1');
    const { getKeyDb } = await import('../../src/storage/keydb');
    await getKeyDb()!.flush();
    expect(error).toHaveBeenCalledTimes(1);
    fake.failPuts = false;
    key.SetValue('B', '2');
    await getKeyDb()!.flush();
    expect(fake.data.get('JF_KeyDB')).toEqual({ A: '1', B: '2' });
  });
});

describe('migration from localStorage', () => {
  it('moves JF_KeyDB entries into the store and removes them, leaving settings', async () => {
    localStorage.setItem('jf:HKCU\\JF_KeyDB', '{"Count":"2"}');
    localStorage.setItem('jf:HKCU\\JF_KeyDB\\KeyList', '{"1":"a"}');
    localStorage.setItem('jf:HKCU\\JF_KeyDB\\5', '{"Name":"n"}');
    localStorage.setItem('jf:HKCU\\JF_KeyDBother', '{"x":"y"}');
    localStorage.setItem('jf:HKCU\\JungleFlasher', '{"IOPort":"1"}');
    expect(await initKeyDb(fake)).toBe(true);
    expect(fake.data.get('JF_KeyDB')).toEqual({ Count: '2' });
    expect(fake.data.get('JF_KeyDB\\KeyList')).toEqual({ '1': 'a' });
    expect(fake.data.get('JF_KeyDB\\5')).toEqual({ Name: 'n' });
    expect(fake.data.has('JF_KeyDBother')).toBe(false);
    expect(localStorage.getItem('jf:HKCU\\JF_KeyDB')).toBeNull();
    expect(localStorage.getItem('jf:HKCU\\JF_KeyDB\\KeyList')).toBeNull();
    expect(localStorage.getItem('jf:HKCU\\JF_KeyDBother')).not.toBeNull();
    expect(localStorage.getItem('jf:HKCU\\JungleFlasher')).not.toBeNull();
    expect(open('JF_KeyDB\\5').GetValue('name')).toBe('n');
  });

  it('keeps the localStorage entries when the migration fails, and falls back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('jf:HKCU\\JF_KeyDB\\KeyList', '{"1":"a"}');
    fake.failPuts = true;
    expect(await initKeyDb(fake)).toBe(false);
    expect(localStorage.getItem('jf:HKCU\\JF_KeyDB\\KeyList')).toBe('{"1":"a"}');
    expect(open('JF_KeyDB\\KeyList').GetValue('1')).toBe('a');
  });
});

describe('localStorage fallback', () => {
  it('is used where IndexedDB does not exist (happy-dom)', async () => {
    expect(await initKeyDb()).toBe(false);
    open('JF_KeyDB\\KeyList').SetValue('1', 'a');
    expect(localStorage.getItem('jf:HKCU\\JF_KeyDB\\KeyList')).toBe('{"1":"a"}');
    expect(open('JF_KeyDB\\KeyList').GetValue('1')).toBe('a');
  });

  it('is used when loading fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fake.failLoad = true;
    expect(await initKeyDb(fake)).toBe(false);
    open('JF_KeyDB').SetValue('A', '1');
    expect(localStorage.getItem('jf:HKCU\\JF_KeyDB')).toBe('{"A":"1"}');
  });

  it('a store can be built directly on a fake', async () => {
    const store = new KeyDbStore(fake);
    await store.load(null);
    store.open('JF_KeyDB\\KeyList')['1'] = 'a';
    store.save('JF_KeyDB\\KeyList');
    await store.flush();
    expect(fake.data.get('JF_KeyDB\\KeyList')).toEqual({ '1': 'a' });
  });
});
