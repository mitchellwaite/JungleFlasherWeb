// A working folder for the hardware tests: a real folder on disk behind the File System Access handles the app
// takes (FileSystemDirectoryHandle and FileSystemFileHandle), with what the app calls on them: getFileHandle and
// getDirectoryHandle (with create), entries, getFile and createWritable.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function notFound(name: string): DOMException {
  return new DOMException(`${name} was not found`, 'NotFoundError');
}

class NodeFileHandle {
  readonly kind = 'file';
  readonly name: string;
  private readonly path: string;
  constructor(name: string, path: string) {
    this.name = name;
    this.path = path;
  }

  getFile(): Promise<File> {
    return Promise.resolve(new File([readFileSync(this.path)], this.name));
  }

  createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }> {
    const chunks: Uint8Array[] = [];
    return Promise.resolve({
      write: (data: Uint8Array) => {
        chunks.push(new Uint8Array(data));
        return Promise.resolve();
      },
      close: () => {
        writeFileSync(this.path, Buffer.concat(chunks));
        return Promise.resolve();
      },
    });
  }
}

class NodeDirectoryHandle {
  readonly kind = 'directory';
  readonly name: string;
  private readonly path: string;
  constructor(name: string, path: string) {
    this.name = name;
    this.path = path;
  }

  getFileHandle(name: string, options?: { create?: boolean }): Promise<NodeFileHandle> {
    const path = join(this.path, name);
    if (!existsSync(path)) {
      if (!options?.create) return Promise.reject(notFound(name));
      writeFileSync(path, new Uint8Array());
    } else if (!statSync(path).isFile()) return Promise.reject(new DOMException(name, 'TypeMismatchError'));
    return Promise.resolve(new NodeFileHandle(name, path));
  }

  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<NodeDirectoryHandle> {
    const path = join(this.path, name);
    if (!existsSync(path)) {
      if (!options?.create) return Promise.reject(notFound(name));
      mkdirSync(path);
    } else if (!statSync(path).isDirectory())
      return Promise.reject(new DOMException(name, 'TypeMismatchError'));
    return Promise.resolve(new NodeDirectoryHandle(name, path));
  }

  async *entries(): AsyncGenerator<[string, NodeFileHandle | NodeDirectoryHandle]> {
    for (const name of readdirSync(this.path)) {
      const path = join(this.path, name);
      yield [
        name,
        statSync(path).isDirectory() ? new NodeDirectoryHandle(name, path) : new NodeFileHandle(name, path),
      ];
    }
    await Promise.resolve();
  }
}

/** The folder at `path` (created if missing), as the handle the app takes for its working folder. */
export function nodeFolder(path: string): FileSystemDirectoryHandle {
  mkdirSync(path, { recursive: true });
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  return new NodeDirectoryHandle(name, path) as unknown as FileSystemDirectoryHandle;
}
