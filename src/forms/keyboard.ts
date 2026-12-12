// GetAsyncKeyState for the keys JungleFlasher polls: Escape (it aborts a long operation) and Control (Ctrl+click
// on Write). The original asks Windows for the key's state in the middle of a loop; a page sees keys only as
// events, so this module watches them and answers from what it saw.

export const VK_CONTROL = 0x11;
export const VK_ESCAPE = 0x1b;

/** The keys held down now. */
const down = new Set<number>();
/** The keys pressed since the last GetAsyncKeyState for them (the result's low bit). */
const pressedSince = new Set<number>();
let watching: EventTarget | null = null;

function virtualKey(e: KeyboardEvent): number | null {
  if (e.key === 'Escape') return VK_ESCAPE;
  if (e.key === 'Control') return VK_CONTROL;
  return null;
}

function onKeyDown(event: Event): void {
  const vk = virtualKey(event as KeyboardEvent);
  if (vk === null) return;
  down.add(vk);
  pressedSince.add(vk);
}

function onKeyUp(event: Event): void {
  const vk = virtualKey(event as KeyboardEvent);
  if (vk !== null) down.delete(vk);
}

/** Without focus the page gets no keyup: forget the keys held. */
function onBlur(): void {
  down.clear();
}

/** Starts watching the keys (Form1's constructor; again with another target in tests). */
export function watchKeyboard(target: EventTarget = window): void {
  if (watching === target) return;
  if (watching) {
    watching.removeEventListener('keydown', onKeyDown, true);
    watching.removeEventListener('keyup', onKeyUp, true);
    watching.removeEventListener('blur', onBlur);
  }
  watching = target;
  target.addEventListener('keydown', onKeyDown, true);
  target.addEventListener('keyup', onKeyUp, true);
  target.addEventListener('blur', onBlur);
}

/**
 * GetAsyncKeyState: 0x8000 if the key is down now, | 1 if it was pressed since the last call for it; 0 for any
 * other key. The original tests the result for non-zero (Escape) or for 0x8000 (Control).
 */
export function GetAsyncKeyState(vk: number): number {
  const result = (down.has(vk) ? 0x8000 : 0) | (pressedSince.has(vk) ? 1 : 0);
  pressedSince.delete(vk);
  return result;
}

/** For tests and the hardware harness: press (and release) a key as the user would. */
export function simulateKey(vk: number, isDown: boolean): void {
  if (isDown) {
    down.add(vk);
    pressedSince.add(vk);
  } else down.delete(vk);
}

/** For tests: forget every key. */
export function resetKeyboard(): void {
  down.clear();
  pressedSince.clear();
}
