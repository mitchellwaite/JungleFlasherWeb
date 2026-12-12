// The hardware tests' log folder (outside the repository) and timings file. No app imports: global-setup.ts
// uses it in the main process.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** JF_HW_LOGS, else <tmp>/jungleflasherweb-hw/<timestamp>; global-setup.ts fixes it for every test file. */
export function logFolderPath(): string {
  const set = process.env['JF_HW_LOGS'];
  if (set) return set;
  const path = join(tmpdir(), 'jungleflasherweb-hw', new Date().toISOString().replace(/[:.]/g, '-'));
  process.env['JF_HW_LOGS'] = path;
  return path;
}

function logFolder(): string {
  const path = logFolderPath();
  mkdirSync(path, { recursive: true });
  return path;
}

/** Writes <name>.log in the log folder. */
export function writeLog(name: string, text: string): void {
  const safe = name.replace(/[^A-Za-z0-9._ -]+/g, '_').trim();
  writeFileSync(join(logFolder(), `${safe}.log`), text, 'utf8');
}

/** Sets timings.json's `key` to `value` (the file is merged, so each test file adds its part). */
export function recordTiming(key: string, value: unknown): void {
  const file = join(logFolder(), 'timings.json');
  let all: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      all = {};
    }
  }
  all[key] = value;
  writeFileSync(file, JSON.stringify(all, null, 2) + '\n', 'utf8');
}

/** min, median, max and mean of the samples, in ms, to a tenth. */
export function summarize(samples: number[]): {
  n: number;
  min: number;
  median: number;
  max: number;
  mean: number;
} {
  const sorted = [...samples].sort((a, b) => a - b);
  const round = (v: number) => Math.round(v * 10) / 10;
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  const mean = sorted.reduce((a, b) => a + b, 0) / (sorted.length || 1);
  return {
    n: sorted.length,
    min: round(sorted[0] ?? 0),
    median: round(median),
    max: round(sorted[sorted.length - 1] ?? 0),
    mean: round(mean),
  };
}
