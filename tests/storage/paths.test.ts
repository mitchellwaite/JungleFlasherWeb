// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { fileAtPath, folderAtPath } from '../../src/storage/folders';
import { RegistryKey } from '../../src/storage/registry';
import { FakeDir } from '../app/fakeFolder';

function tree(): FakeDir {
  const root = new FakeDir('Jobs');
  const job = root.addDir('Job1');
  job.addFile('ix16.bin', Uint8Array.of(1, 2, 3));
  root.addFile('top.bin', Uint8Array.of(9));
  return root;
}

describe('JungleFlasher paths under the working folder', () => {
  it('finds a job folder and a file in it, in any case and with either slash', async () => {
    const root = tree();
    expect(await folderAtPath(root.handle, 'C:\\Jobs\\', 'C:\\Jobs\\Job1')).toBe(root.dirs.get('Job1'));
    expect(await folderAtPath(root.handle, 'C:\\Jobs', 'c:/jobs/JOB1/')).toBeNull(); // folder names keep their case
    expect(await folderAtPath(root.handle, 'C:\\Jobs', 'c:/jobs/Job1/')).toBe(root.dirs.get('Job1'));
    expect(await folderAtPath(root.handle, 'C:\\Jobs', 'C:\\Jobs')).toBe(root);
    const file = await fileAtPath(root.handle, 'C:\\Jobs\\', 'C:\\Jobs\\Job1\\ix16.bin');
    expect(file?.name).toBe('ix16.bin');
    expect(new Uint8Array(await file!.arrayBuffer())).toEqual(Uint8Array.of(1, 2, 3));
    expect((await fileAtPath(root.handle, 'C:\\Jobs', 'C:\\Jobs\\top.bin'))?.name).toBe('top.bin');
  });

  it('is null outside the working folder, for a missing folder or file, a "..", or no working folder', async () => {
    const root = tree();
    expect(await folderAtPath(root.handle, 'C:\\Jobs', 'D:\\Jobs\\Job1')).toBeNull();
    expect(await folderAtPath(root.handle, 'C:\\Jobs', 'C:\\Job')).toBeNull();
    expect(await folderAtPath(root.handle, 'C:\\Jobs', 'C:\\Jobs\\Job2')).toBeNull();
    expect(await fileAtPath(root.handle, 'C:\\Jobs', 'C:\\Jobs\\Job1\\other.bin')).toBeNull();
    expect(await fileAtPath(root.handle, 'C:\\Jobs', 'C:\\Jobs\\Job1\\..\\top.bin')).toBeNull();
    expect(await fileAtPath(root.handle, 'C:\\Jobs', 'C:\\Jobs')).toBeNull();
    expect(await fileAtPath(null, 'C:\\Jobs', 'C:\\Jobs\\top.bin')).toBeNull();
    expect(await folderAtPath(root.handle, '', 'C:\\Jobs')).toBeNull();
  });

  it("a registry key's ValueCount", () => {
    localStorage.clear();
    const key = new RegistryKey('JF_KeyDB\\SerList');
    expect(key.ValueCount).toBe(0);
    key.SetValue('A', '1');
    key.SetValue('B', '2');
    expect(new RegistryKey('JF_KeyDB\\SerList').ValueCount).toBe(2);
  });
});
