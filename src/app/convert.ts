// Convert::ToInt16 and Convert::ToInt32 on the settings' text, as the original reads them: a value that isn't a
// whole number throws a FormatException there.

/** Convert::ToInt32(text) (and ToInt16: the settings are small numbers). */
export function convertToInt(text: string): number {
  const trimmed = text.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) throw new Error('Input string was not in a correct format.');
  return Number(trimmed);
}
