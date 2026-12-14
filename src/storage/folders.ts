// The working folder (JungleFlasher's "Backup Dir", Ctrl+F5) and its job folders, with the File System
// Access API. The browser gives folder handles, not paths: the folder the user picks is kept in
// IndexedDB, and the browser asks for permission to it again after a restart (granted from a click,
// such as the job name dialog's OK).

const DB_NAME = 'JungleFlasherWeb';
const STORE = 'handles';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB failed'));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB failed'));
    });
  } finally {
    db.close();
  }
}

/** The stored folder handle named `key`, if any. */
export async function loadFolder(key: string): Promise<FileSystemDirectoryHandle | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const value = await withStore<unknown>('readonly', (s) => s.get(key));
    return value instanceof FileSystemDirectoryHandle ? value : null;
  } catch {
    return null;
  }
}

export async function saveFolder(key: string, handle: FileSystemDirectoryHandle | null): Promise<void> {
  if (handle) await withStore<IDBValidKey>('readwrite', (s) => s.put(handle, key));
  else await withStore<undefined>('readwrite', (s) => s.delete(key));
}

/**
 * FolderBrowserDialog: the folder the user picks, or null if they cancel. The working folder's picker by default;
 * `picker` names another (the browser remembers where each one was last) and the access it asks for.
 */
export async function pickFolder(
  start?: FileSystemDirectoryHandle | null,
  picker: { id: string; mode: FileSystemPermissionMode } = { id: 'jf-working-folder', mode: 'readwrite' },
): Promise<FileSystemDirectoryHandle | null> {
  if (!('showDirectoryPicker' in window)) return null;
  try {
    return await window.showDirectoryPicker({
      id: picker.id,
      mode: picker.mode,
      startIn: start ?? 'documents',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}

/** Whether the app may write to the folder, asking the user if needed (which needs a recent click). */
export async function canWrite(handle: FileSystemDirectoryHandle): Promise<boolean> {
  const mode = { mode: 'readwrite' } as const;
  if ((await handle.queryPermission(mode)) === 'granted') return true;
  try {
    return (await handle.requestPermission(mode)) === 'granted';
  } catch {
    return false;
  }
}

/**
 * Whether the app may read the folder: granted already, or, with `ask`, granted when the browser asks the user
 * (which needs a recent click).
 */
export async function canRead(handle: FileSystemDirectoryHandle, ask: boolean): Promise<boolean> {
  const mode = { mode: 'read' } as const;
  try {
    if ((await handle.queryPermission(mode)) === 'granted') return true;
    return ask && (await handle.requestPermission(mode)) === 'granted';
  } catch {
    return false;
  }
}

/** Directory::Exists for a folder in `parent`. */
export async function folderExists(parent: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await parent.getDirectoryHandle(name);
    return true;
  } catch {
    return false;
  }
}

/** Directory::CreateDirectory for a folder in `parent` (or opens it if it exists). */
export function createFolder(
  parent: FileSystemDirectoryHandle,
  name: string,
): Promise<FileSystemDirectoryHandle> {
  return parent.getDirectoryHandle(name, { create: true });
}

/**
 * The folders from `rootPath` down to `path`, both JungleFlasher paths (backslashes, any case: Windows'), or null when
 * `path` is not `rootPath` or under it, or has a "..". The key database's paths (WorkingDir, LastFile) are made of
 * the working folder's path and job folder names, so this is how far one is below the working folder.
 */
function pathBelow(rootPath: string, path: string): string[] | null {
  const split = (p: string): string[] => p.split(/[\\/]+/).filter((part) => part !== '' && part !== '.');
  const root = split(rootPath);
  const full = split(path);
  if (root.length === 0 || full.length < root.length || full.includes('..')) return null;
  for (let i = 0; i < root.length; i++) if (full[i]!.toLowerCase() !== root[i]!.toLowerCase()) return null;
  return full.slice(root.length);
}

/**
 * Directory::Exists and its folder for a JungleFlasher path (the key database's WorkingDir, a job folder): `root`
 * is the working folder the user picked and `rootPath` its path as the app shows it (the Backup Dir). Null when the
 * path is not under it, or a folder on the way doesn't exist. A browser reaches no other folder.
 */
export async function folderAtPath(
  root: FileSystemDirectoryHandle | null,
  rootPath: string,
  path: string,
): Promise<FileSystemDirectoryHandle | null> {
  const parts = pathBelow(rootPath, path);
  if (!root || parts === null) return null;
  let dir = root;
  for (const part of parts) {
    try {
      dir = await dir.getDirectoryHandle(part);
    } catch {
      return null;
    }
  }
  return dir;
}

/** File::Exists and the file for a JungleFlasher path (the key database's LastFile), as folderAtPath; else null. */
export async function fileAtPath(
  root: FileSystemDirectoryHandle | null,
  rootPath: string,
  path: string,
): Promise<File | null> {
  const parts = pathBelow(rootPath, path);
  if (!root || parts === null || parts.length === 0) return null;
  let dir = root;
  try {
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    return await (await dir.getFileHandle(parts[parts.length - 1]!)).getFile();
  } catch {
    return null;
  }
}

// Windows-1252 for the bytes 0x80-0x9F; the rest of 0x00-0xFF is Latin-1.
const CP1252_HIGH = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

/** Text as the original wrote it with StringToHGlobalAnsi: Windows-1252, "?" for anything else. */
export function toAnsi(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) bytes[i] = c;
    else {
      const high = CP1252_HIGH.indexOf(text[i] ?? '');
      bytes[i] = high >= 0 ? 0x80 + high : 0x3f;
    }
  }
  return bytes;
}

/**
 * jf.log in a job folder. The original appends "\r\n\r\n" and the whole session log when the session
 * ends (closing, or Ctrl+F7), to the working folder of that moment. A page can't write files as it
 * closes, so this writes the same bytes as the session goes: it notes where jf.log ended when the
 * session started there, and rewrites the session's part from that point a moment after each change.
 */
export class SessionLogFile {
  #folder: FileSystemDirectoryHandle | null = null;
  #offset = 0;
  #text = '';
  #timer = 0;
  #failed = false;
  #writing: Promise<void> = Promise.resolve();
  /** Called with the error when the file can't be written (once per folder). */
  onError: ((error: unknown) => void) | null = null;

  /** Starts the session's part at the end of `folder`'s jf.log (null: the log isn't kept). */
  async start(folder: FileSystemDirectoryHandle | null, text: string): Promise<void> {
    await this.#writing;
    clearTimeout(this.#timer);
    this.#folder = folder;
    this.#failed = false;
    this.#text = text;
    if (!folder) return;
    try {
      const file = await (await folder.getFileHandle('jf.log', { create: true })).getFile();
      this.#offset = file.size;
    } catch (error) {
      this.#fail(error);
      return;
    }
    this.changed(text);
  }

  /** The working folder changed mid-session: the session's part leaves the old jf.log for the new one. */
  async move(folder: FileSystemDirectoryHandle | null, text: string): Promise<void> {
    if (folder && this.#folder && (await folder.isSameEntry(this.#folder))) return;
    const old = this.#folder;
    const offset = this.#offset;
    clearTimeout(this.#timer);
    this.#folder = null;
    this.#writing = this.#writing.then(() =>
      old && !this.#failed ? this.#write(old, offset, new Uint8Array()) : undefined,
    );
    await this.start(folder, text);
  }

  /** Ends the session: its part stays in jf.log, and nothing more is written until `start`. */
  async end(): Promise<void> {
    await this.flush();
    this.#folder = null;
  }

  /** The log's text changed: write it soon. */
  changed(text: string): void {
    this.#text = text;
    if (!this.#folder || this.#failed) return;
    clearTimeout(this.#timer);
    this.#timer = window.setTimeout(() => void this.flush(), 500);
  }

  /** Writes now; resolves when the file is up to date. */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    const folder = this.#folder;
    if (folder && !this.#failed) {
      const bytes = toAnsi(`\r\n\r\n${this.#text}`);
      const offset = this.#offset;
      this.#writing = this.#writing.then(() => this.#write(folder, offset, bytes));
    }
    return this.#writing;
  }

  /** jf.log becomes its first `offset` bytes, then `bytes`. */
  async #write(
    folder: FileSystemDirectoryHandle,
    offset: number,
    bytes: Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    try {
      const handle = await folder.getFileHandle('jf.log', { create: true });
      const writable = await handle.createWritable({ keepExistingData: true });
      await writable.truncate(offset);
      if (bytes.length) await writable.write({ type: 'write', position: offset, data: bytes });
      await writable.close();
    } catch (error) {
      this.#fail(error);
    }
  }

  #fail(error: unknown): void {
    if (this.#failed) return;
    this.#failed = true;
    this.onError?.(error);
  }
}
