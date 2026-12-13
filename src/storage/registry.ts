// The registry as JungleFlasher uses it (HKCU\JungleFlasher, string values), kept in localStorage so
// ported code reads as its source: `Registry.CurrentUser.CreateSubKey("JungleFlasher")`, `GetValue`,
// `SetValue`. Each key is one localStorage entry, `jf:HKCU\<path>`, holding its values as JSON.
// The key database, HKCU\JF_KeyDB and below, is held in memory and kept in IndexedDB (keydb.ts: docs/PLAN.md,
// decision 6); where that is unavailable it stays in localStorage like the rest.

import { getKeyDb, isKeyDbPath } from './keydb';

const PREFIX = 'jf:HKCU\\';

function load(path: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(PREFIX + path);
    const values: unknown = raw ? JSON.parse(raw) : {};
    return values && typeof values === 'object' ? (values as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export class RegistryKey {
  readonly Name: string;
  readonly #path: string;
  readonly #values: Record<string, string>;

  constructor(path: string) {
    this.#path = path;
    this.Name = `HKEY_CURRENT_USER\\${path}`;
    this.#values = (isKeyDbPath(path) ? getKeyDb()?.open(path) : undefined) ?? load(path);
  }

  /** A value's stored name: value names are case-insensitive (JungleFlasher reads IOPort, writes ioport). */
  #find(name: string): string | undefined {
    const lower = name.toLowerCase();
    return Object.keys(this.#values).find((n) => n.toLowerCase() === lower);
  }

  /** The value, or null when there is none (the original tests `if (key->GetValue(name))`). */
  GetValue(name: string): string | null {
    const stored = this.#find(name);
    return stored === undefined ? null : (this.#values[stored] ?? null);
  }

  /** Sets a value; an existing one keeps the case of its name, as in the registry. */
  SetValue(name: string, value: string): void {
    this.#values[this.#find(name) ?? name] = value;
    this.#save();
  }

  DeleteValue(name: string): void {
    const stored = this.#find(name);
    if (stored === undefined) return;
    delete this.#values[stored];
    this.#save();
  }

  GetValueNames(): string[] {
    return Object.keys(this.#values);
  }

  /** How many values the key holds. */
  get ValueCount(): number {
    return Object.keys(this.#values).length;
  }

  Close(): void {}

  #save(): void {
    const keyDb = isKeyDbPath(this.#path) ? getKeyDb() : null;
    if (keyDb) {
      keyDb.save(this.#path);
      return;
    }
    try {
      localStorage.setItem(PREFIX + this.#path, JSON.stringify(this.#values));
    } catch (error) {
      console.error(`Can't save ${this.Name}:`, error);
    }
  }
}

export const Registry = {
  CurrentUser: {
    /** Opens the key, creating it if needed (it exists once a value is set). */
    CreateSubKey(path: string): RegistryKey {
      return new RegistryKey(path);
    },
  },
};
