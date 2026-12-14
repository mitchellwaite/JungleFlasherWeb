// AutoLoadLtPlusTarget's table: which iXtreme LT-Plus image goes with the Source's drive, by its file name in the
// `firmware` folder and the MD5 it must have (Form1.h). The images are the user's, not the app's
// (docs/PLAN.md, decision 7); only the names and hashes are here.

import { getHashFromBuffer } from '../crypto/md5';
import { FIRMWARE_IMAGE_SIZE } from './slot';

/** The image AutoLoadLtPlusTarget wants: its name in the firmware folder and its MD5 (lowercase hex). */
export interface LtPlusImage {
  readonly fileName: string;
  readonly expected: string;
}

/**
 * The LT-Plus image for a Source of this type and subtype, or null where the original has none (it returns 0).
 * `image` is the Source's image: for 0225 the byte at 0x1F000 tells the three apart.
 */
export function ltPlusImageFor(type: number, subtype: number, image: Uint8Array): LtPlusImage | null {
  if (type === 1) return { fileName: 'LT-sammy-v2.01.bin', expected: 'd66252800c1c072bc612f2f72d1e3c76' };
  if (type === 3 && subtype === 1)
    return { fileName: 'LTPlus-benq-v1.1.bin', expected: 'c45d60fbd68cc642b2235ba12e5aad7d' };
  if (type === 3 && subtype === 2)
    return { fileName: 'LTPlus-benq-v1.1.bin', expected: 'c45d60fbd68cc642b2235ba12e5aad7d' };
  if (type === 3 && subtype === 3)
    return { fileName: 'LTPlus-0442-v3.0.bin', expected: '8784e0f4ce27941a2a3293c8a5ac85e4' };
  if (type === 4 && subtype === 1)
    return { fileName: 'LTPlus-748v1.1.bin', expected: '53786fac70e9c6b895b2e99144c7fb6d' };
  if (type === 4 && subtype === 2)
    return { fileName: 'LTPlus-838v1.1.bin', expected: '020325ef05290fa80baec9863041a11c' };
  if (type === 4 && subtype === 3)
    return { fileName: 'LTPlus-838v2v1.1.bin', expected: 'acc8ce739377578df2ca33ba3680ff54' };
  if (type === 4 && subtype === 4)
    return { fileName: 'LTPlus-934v1.1.bin', expected: 'd1671296ac52b8a67838f637f435fa6a' };
  if (type === 4 && subtype === 5)
    return { fileName: 'LTPlus-0251-v3.0.bin', expected: 'd14fe82b96741b7a18e5c1e7adbf0a98' };
  if (type === 5 && subtype === 1)
    return { fileName: 'LTPlus-9504.bin', expected: 'fb7b3d4487cc17c6518b14e57ae82cc2' };
  if (type === 5 && subtype === 2) {
    if (image[0x1f000] === 0x60)
      return { fileName: 'LTPlus-0225-v3.0u.bin', expected: 'db5c70eaaabb53501c2c4f53dce9abfd' };
    if (image[0x1f000] === 0x7d)
      return { fileName: 'LTPlus-0225-v3.0d.bin', expected: 'faf085ff40fcbedf6a352318d55879c0' };
    return { fileName: 'LTPlus-0225-v3.0.bin', expected: '1a38d3a2a6519339599fa1866642c513' };
  }
  if (type === 5 && subtype === 3)
    return { fileName: 'LTPlus-0401-v3.0.bin', expected: '87fba52607d01d3c73722f9f818588c9' };
  if (type === 5 && subtype === 4)
    return { fileName: 'LTPlus-0272-v3.0.bin', expected: '76b991307ddd5b2af581d0608e671b36' };
  if (type === 5 && subtype === 5)
    return { fileName: 'LTPlus-1071-v3.0.bin', expected: '3d1243454d9c6c1cd2760b8ea5f5c648' };
  return null;
}

/** What findLtPlusFile found. */
export interface LtPlusFound {
  /** The file to load, or null. */
  readonly file: File | null;
  /** The file called `fileName` exists but isn't the one expected (and no other file is): the original's MD5 box. */
  readonly wrongHash: boolean;
}

/** The file's MD5 as the original compares it: lowercase hex of the whole file. */
async function md5Of(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return getHashFromBuffer(bytes, bytes.length);
}

/**
 * Looks in `folder` (the firmware folder, docs/PLAN.md decision 10) for the image: the file called `fileName`, in
 * any case as a Windows path is, if its MD5 is `expected`; else any other file there of 256 KB whose MD5 is
 * `expected`, so a renamed copy is found. `wrongHash`: the file called `fileName` is there, with another MD5.
 * The original opens `firmware\<fileName>` next to JungleFlasher.exe and checks its MD5; the search by MD5 is not
 * in it.
 */
export async function findLtPlusFile(
  folder: FileSystemDirectoryHandle | null,
  fileName: string,
  expected: string,
): Promise<LtPlusFound> {
  if (!folder) return { file: null, wrongHash: false };
  let wrongHash = false;
  try {
    const file = await (await folder.getFileHandle(fileName)).getFile();
    if ((await md5Of(file)) === expected) return { file, wrongHash: false };
    wrongHash = true;
  } catch {
    // Not there by that name: look at the others.
  }
  try {
    for await (const [name, handle] of folder.entries()) {
      if (handle.kind !== 'file' || name === fileName) continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      const named = name.toLowerCase() === fileName.toLowerCase();
      if (!named && file.size !== FIRMWARE_IMAGE_SIZE) continue;
      if ((await md5Of(file)) === expected) return { file, wrongHash: false };
      if (named) wrongHash = true;
    }
  } catch {
    // A folder that can't be listed has nothing more to offer.
  }
  return { file: null, wrongHash };
}
