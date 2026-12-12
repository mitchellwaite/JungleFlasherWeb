import { describe, expect, it } from 'vitest';
import { entryBytes, imageExtension, readResx } from '../../tools/resx.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex').toString('base64');

const RESX = `<?xml version="1.0" encoding="utf-8"?>
<root>
  <!--
    Microsoft ResX Schema
    <data name="Bitmap1" mimetype="application/x-microsoft.net.object.binary.base64">
        <value>[base64 mime encoded serialized .NET Framework object]</value>
    </data>
  -->
  <data name="pic.Image" type="System.Drawing.Bitmap, System.Drawing, Version=1.0.5000.0" mimetype="application/x-microsoft.net.object.bytearray.base64">
    <value>
        ${PNG}
</value>
  </data>
  <data name="$this.Locked" type="System.Boolean, mscorlib">
    <value>False</value>
  </data>
  <data name="a&amp;b">
    <value>x &lt; y</value>
  </data>
</root>`;

describe('readResx', () => {
  const entries = readResx(RESX);

  it('skips the sample entries in comments', () => {
    expect(entries.has('Bitmap1')).toBe(false);
    expect([...entries.keys()]).toEqual(['pic.Image', '$this.Locked', 'a&b']);
  });

  it('reads types, mime types and values', () => {
    expect(entries.get('pic.Image')?.type).toBe('System.Drawing.Bitmap');
    expect(entries.get('$this.Locked')?.value).toBe('False');
    expect(entries.get('a&b')?.value).toBe('x < y');
  });

  it('decodes byte arrays and recognises images', () => {
    const bytes = entryBytes(entries.get('pic.Image')!);
    expect(bytes.length).toBe(10);
    expect(imageExtension(bytes)).toBe('png');
    expect(imageExtension(Uint8Array.from([0x42, 0x4d, 0, 0]))).toBe('bmp');
    expect(imageExtension(Uint8Array.from([0, 0, 1, 0]))).toBe('ico');
    expect(() => imageExtension(Uint8Array.from([1, 2, 3, 4]))).toThrow();
  });

  it('refuses a value that is not a byte array', () => {
    expect(() => entryBytes(entries.get('$this.Locked')!)).toThrow(/not as a byte array/);
  });
});
