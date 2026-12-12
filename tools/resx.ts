// Reads a .resx file's <data> entries: the images and icons the designer code loads with
// resources->GetObject. The schema comment at the top of every .resx holds sample entries (Name1, Color1,
// Bitmap1, Icon1); comments are removed first so those are never taken for real ones.

export interface ResxEntry {
  readonly name: string;
  readonly type: string | undefined;
  readonly mimetype: string | undefined;
  readonly value: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, e: string) => {
    if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? whole;
  });
}

export function readResx(xml: string): Map<string, ResxEntry> {
  const text = xml.replace(/<!--[\s\S]*?-->/g, '');
  const entries = new Map<string, ResxEntry>();
  for (const m of text.matchAll(/<data\s([^>]*?)(\/>|>([\s\S]*?)<\/data>)/g)) {
    const attrs = new Map([...m[1]!.matchAll(/([\w:]+)="([^"]*)"/g)].map((a) => [a[1]!, decodeXml(a[2]!)]));
    const name = attrs.get('name');
    if (name === undefined) continue;
    const value = m[3]?.match(/<value>([\s\S]*?)<\/value>/)?.[1] ?? '';
    entries.set(name, {
      name,
      type: attrs.get('type')?.split(',')[0]?.trim(),
      mimetype: attrs.get('mimetype'),
      value: decodeXml(value),
    });
  }
  return entries;
}

/** The bytes of an entry stored as `application/x-microsoft.net.object.bytearray.base64`: for images and
 *  icons, the file itself (PNG, BMP, ICO, ...). */
export function entryBytes(entry: ResxEntry): Uint8Array {
  if (entry.mimetype !== 'application/x-microsoft.net.object.bytearray.base64') {
    throw new Error(`${entry.name}: stored as ${entry.mimetype ?? 'text'}, not as a byte array`);
  }
  return Uint8Array.from(Buffer.from(entry.value.replace(/\s+/g, ''), 'base64'));
}

/** The file type of an image's bytes, by its signature. */
export function imageExtension(bytes: Uint8Array): string {
  const hex = Buffer.from(bytes.subarray(0, 4)).toString('hex');
  if (hex === '89504e47') return 'png';
  if (hex.startsWith('424d')) return 'bmp';
  if (hex === '00000100') return 'ico';
  if (hex === '47494638') return 'gif';
  if (hex.startsWith('ffd8')) return 'jpg';
  throw new Error(`unknown image signature ${hex}`);
}
