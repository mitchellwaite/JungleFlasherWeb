// Sleep, timeGetTime and Beep as the port writes them: `await sleep(ms)` for Sleep(ms), timeGetTime() for the
// WinMM clock (milliseconds; only differences between two readings matter), `await Beep(hz, ms)` for kernel32's
// Beep.

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function timeGetTime(): number {
  return performance.now();
}

let audio: AudioContext | null = null;

/**
 * Beep(frequency, duration): a tone of `frequency` Hz for `duration` ms, through Web Audio; it resolves when the tone
 * ends, as Beep returns. Where the page has no Web Audio (the tests' DOM), it returns at once, silent. A browser
 * that hasn't been clicked yet may keep the tone silent; the wait is the same.
 */
export async function Beep(frequency: number, duration: number): Promise<void> {
  const Context = typeof AudioContext === 'undefined' ? null : AudioContext;
  if (!Context) return;
  audio ??= new Context();
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = 'square';
  oscillator.frequency.value = frequency;
  gain.gain.value = 0.1;
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start();
  oscillator.stop(audio.currentTime + duration / 1000);
  await sleep(duration);
}
