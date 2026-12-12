// A small in-memory FileSystemDirectoryHandle and FileSystemFileHandle: what the tests need of the browser's file
// system (getDirectoryHandle, getFileHandle, entries, getFile, createWritable).

export class FakeFile {
  readonly kind = 'file';
  /** What was written through createWritable (the last write). */
  written: Uint8Array | null = null;
  readonly name: string;
  bytes: Uint8Array;
  constructor(name: string, bytes: Uint8Array) {
    this.name = name;
    this.bytes = bytes;
  }
  getFile(): Promise<File> {
    return Promise.resolve(new File([new Uint8Array(this.bytes)], this.name));
  }
  createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }> {
    return Promise.resolve({
      write: (data: Uint8Array) => {
        this.written = new Uint8Array(data);
        this.bytes = this.written;
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
    });
  }
}

export class FakeDir {
  readonly kind = 'directory';
  readonly files = new Map<string, FakeFile>();
  readonly dirs = new Map<string, FakeDir>();
  readonly name: string;
  constructor(name = 'work') {
    this.name = name;
  }

  addFile(name: string, bytes: Uint8Array): FakeFile {
    const file = new FakeFile(name, bytes);
    this.files.set(name, file);
    return file;
  }
  addDir(name: string): FakeDir {
    const dir = new FakeDir(name);
    this.dirs.set(name, dir);
    return dir;
  }
  getFileHandle(name: string): Promise<FakeFile> {
    const file = this.files.get(name);
    return file ? Promise.resolve(file) : Promise.reject(new DOMException('not found', 'NotFoundError'));
  }
  getDirectoryHandle(name: string): Promise<FakeDir> {
    const dir = this.dirs.get(name);
    return dir ? Promise.resolve(dir) : Promise.reject(new DOMException('not found', 'NotFoundError'));
  }
  async *entries(): AsyncGenerator<[string, FakeFile | FakeDir]> {
    for (const [name, dir] of this.dirs) yield [name, dir];
    for (const [name, file] of this.files) yield [name, file];
  }

  /** As the handle the app takes. */
  get handle(): FileSystemDirectoryHandle {
    return this as unknown as FileSystemDirectoryHandle;
  }
}
