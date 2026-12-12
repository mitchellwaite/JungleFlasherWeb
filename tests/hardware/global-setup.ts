// Fixes the log folder before the test files' workers start (so they all share it) and prints it at the end.

import { existsSync } from 'node:fs';
import { logFolderPath } from './logs.ts';

let folder = '';

export function setup(): void {
  folder = logFolderPath();
}

export function teardown(): void {
  if (folder && existsSync(folder)) console.log(`\n[hardware] logs and timings: ${folder}`);
}
