// Sleep and timeGetTime as the port writes them: `await sleep(ms)` for Sleep(ms), timeGetTime() for the
// WinMM clock (milliseconds; only differences between two readings matter).

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function timeGetTime(): number {
  return performance.now();
}
