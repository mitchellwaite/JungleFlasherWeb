// The key database (HKCU\JF_KeyDB and its subkeys KeyList, SerList and one per record) in IndexedDB:
// docs/PLAN.md, decision 6. The registry API is synchronous, so the whole database is held in memory:
// `initKeyDb` loads it once at startup, and changes are written through to IndexedDB asynchronously. A change
// marks its key; the keys changed while the code runs on (a record's dozen values, or a CSV import's thousands
// of records) go in one transaction when it yields, with their values as they are then, and one batch is
// written after another. Where IndexedDB is unavailable (or refuses), `initKeyDb` leaves the store inactive
// and registry.ts keeps the key database in localStorage, as for the settings.
//
// Two tabs of the app each hold their own copy in memory and write through their own changes; they are
// not synchronised (the last write to a key wins). Use one tab at a time.

export const KEYDB_ROOT = 'JF_KeyDB';
export const LOCAL_PREFIX = 'jf:HKCU\\';

export type Values = Record<string, string>;

/** Whether a registry path (under HKCU) belongs to the key database. */
export function isKeyDbPath(path: string): boolean {
  return path === KEYDB_ROOT || path.startsWith(KEYDB_ROOT + '\\');
}

/** Where the key database is kept: IndexedDB's, or a fake in the tests. */
export interface KeyDbPersistence {
  /** Every stored key: its path and values. */
  loadAll(): Promise<Map<string, Values>>;
  /** Stores keys' values in one transaction; a key with `null` is removed. */
  write(changes: Map<string, Values | null>): Promise<void>;
}

export class KeyDbStore {
  readonly #persistence: KeyDbPersistence;
  readonly #keys = new Map<string, Values>();
  #queue: Promise<void> = Promise.resolve();
  /** Keys changed since the last batch was taken. */
  readonly #dirty = new Set<string>();
  #scheduled = false;

  constructor(persistence: KeyDbPersistence) {
    this.#persistence = persistence;
  }

  /** Loads the database, and moves in what an earlier version left in localStorage. Rejects on failure. */
  async load(storage: Storage | null): Promise<void> {
    for (const [path, values] of await this.#persistence.loadAll()) this.#keys.set(path, values);
    if (!storage) return;
    const found: { storageKey: string; path: string; values: Values }[] = [];
    for (let i = 0; i < storage.length; i++) {
      const storageKey = storage.key(i);
      if (!storageKey?.startsWith(LOCAL_PREFIX)) continue;
      const path = storageKey.slice(LOCAL_PREFIX.length);
      if (!isKeyDbPath(path)) continue;
      try {
        const parsed: unknown = JSON.parse(storage.getItem(storageKey) ?? '{}');
        if (parsed && typeof parsed === 'object') found.push({ storageKey, path, values: parsed as Values });
      } catch {
        // an unreadable entry stays where it is
      }
    }
    const moving = new Map<string, Values | null>();
    for (const { path, values } of found) if (Object.keys(values).length > 0) moving.set(path, { ...values });
    if (moving.size > 0) await this.#persistence.write(moving);
    // Only now, with everything stored, are the old entries removed.
    for (const { storageKey, path, values } of found) {
      if (Object.keys(values).length > 0) this.#keys.set(path, { ...values });
      storage.removeItem(storageKey);
    }
  }

  /** A key's values, shared by every RegistryKey opened on the path; created empty (and not stored) if new. */
  open(path: string): Values {
    let values = this.#keys.get(path);
    if (!values) {
      values = {};
      this.#keys.set(path, values);
    }
    return values;
  }

  /** Marks a key changed: its values go to the persistence in the next batch, after the batches already queued. */
  save(path: string): void {
    this.#dirty.add(path);
    if (this.#scheduled) return;
    this.#scheduled = true;
    this.#queue = this.#queue.then(() => this.#writeBatch());
  }

  /** One transaction with the changed keys' values as they are now (a key with none is removed). */
  async #writeBatch(): Promise<void> {
    this.#scheduled = false;
    const changes = new Map<string, Values | null>();
    for (const path of this.#dirty) {
      const values = this.#keys.get(path);
      changes.set(path, values && Object.keys(values).length > 0 ? { ...values } : null);
    }
    this.#dirty.clear();
    if (changes.size === 0) return;
    try {
      await this.#persistence.write(changes);
    } catch (error) {
      // The memory keeps the values; the key's next change writes all of them again.
      console.error(`Can't save ${changes.size} key(s) of HKEY_CURRENT_USER\\${KEYDB_ROOT}:`, error);
    }
  }

  /** Resolves when every write made so far has finished. */
  flush(): Promise<void> {
    return this.#queue;
  }
}

let active: KeyDbStore | null = null;

/** The store in use, or null while the key database is in localStorage. */
export function getKeyDb(): KeyDbStore | null {
  return active;
}

/** Sets (or, with null, clears) the store in use. */
export function setKeyDb(store: KeyDbStore | null): void {
  active = store;
}

const DB_NAME = 'JungleFlasherWeb-KeyDB';
const STORE = 'keys';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** The IndexedDB database `JungleFlasherWeb-KeyDB`: one object store, a key's path to its values. */
export async function openIndexedDbPersistence(factory: IDBFactory): Promise<KeyDbPersistence> {
  const opening = factory.open(DB_NAME, 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
  const db = await request(opening);
  return {
    async loadAll() {
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll())]);
      const all = new Map<string, Values>();
      keys.forEach((key, i) => all.set(String(key), values[i] as Values));
      return all;
    },
    async write(changes) {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const [path, values] of changes) {
        if (values) store.put(values, path);
        else store.delete(path);
      }
      await transactionDone(tx);
    },
  };
}

/**
 * Startup (main.ts, before Form1): loads the key database into memory. Returns false, leaving the key
 * database in localStorage, where IndexedDB is missing or fails.
 */
export async function initKeyDb(
  persistence?: KeyDbPersistence,
  storage: Storage | null = typeof localStorage === 'undefined' ? null : localStorage,
): Promise<boolean> {
  try {
    const source =
      persistence ?? (typeof indexedDB === 'undefined' ? null : await openIndexedDbPersistence(indexedDB));
    if (!source) return false;
    const store = new KeyDbStore(source);
    await store.load(storage);
    active = store;
    return true;
  } catch (error) {
    console.error("Can't open the key database in IndexedDB; using localStorage:", error);
    active = null;
    return false;
  }
}
