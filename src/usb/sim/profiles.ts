// The simulated drives. EVERYTHING here is the simulator's own, not real: the keys and barcodes are obvious
// synthetic patterns (never a real drive's), and the adapter's default version (1.0, in adapter.ts) is not a
// real X360USB firmware version. The identity strings are JungleFlasher's own (Form1.h's detection probes
// compare against them); the bytes the probes check (the barcode's 'D6' and 'CG', the model at INQUIRY [16..23])
// are met so that DetectDriveMake finds each drive. The synthetic keys will not pass JungleFlasher's
// VerifyDriveKey, so the Hitachi and Samsung probes see "key read succeeded, key not verified".

/** What a simulated drive is: an ATAPI drive, an ATA hard disk, or nothing on the channel. */
export interface DriveProfile {
  readonly name: string;
  readonly kind: 'atapi' | 'ata' | 'none';
  /** ATAPI: 8 vendor + 16 model + 4 revision characters (INQUIRY [8..35]). */
  readonly identity?: string;
  /** ATAPI: the 116-byte INQUIRY data. */
  readonly inquiry?: Uint8Array;
  /** ATA hard disk: the IDENTIFY DEVICE strings. */
  readonly hdd?: { readonly model: string; readonly serial: string; readonly firmware: string };
  /** The 16 bytes the Hitachi key read (E7 'HIT' 01 00 91 00 4F ...) returns, if the drive has it. */
  readonly hitachiKey?: Uint8Array;
  /** The Hitachi Mode B probe (E7 'HIT' 30 90 90 D0 01) succeeds. */
  readonly modeB?: boolean;
  /** The 16 bytes the Samsung key read (FF 08 05 00 05 01 03 ...) returns, if the drive has it. */
  readonly samsungKey?: Uint8Array;
  /** The BenQ probe (FD 0F 'BENQ' ...) is accepted. */
  readonly benq?: boolean;
}

export const INQUIRY_LENGTH = 116;

function patternKey(a: number, b: number): Uint8Array {
  const key = new Uint8Array(16);
  for (let i = 0; i < 16; i++) key[i] = i % 2 === 0 ? a : b;
  return key;
}

/** INQUIRY data: 116 bytes, the fixed header, the identity at [8..35], spaces, and a barcode if given. */
function buildInquiry(identity: string, barcode?: { at: number; text: string }): Uint8Array {
  if (identity.length !== 28) throw new Error(`Identity string must be 28 characters: "${identity}"`);
  const data = new Uint8Array(INQUIRY_LENGTH).fill(0x20);
  data[0] = 0x05;
  data[1] = 0x80;
  data[2] = 0x00;
  data[3] = 0x02;
  data[4] = 111;
  data[5] = 0x00;
  data[6] = 0x00;
  data[7] = 0x00;
  for (let i = 0; i < 28; i++) data[8 + i] = identity.charCodeAt(i);
  if (barcode) {
    for (let i = 0; i < barcode.text.length; i++) data[barcode.at + i] = barcode.text.charCodeAt(i);
  }
  return data;
}

function atapi(name: string, identity: string, rest: Partial<DriveProfile> = {}): DriveProfile {
  return { name, kind: 'atapi', identity, inquiry: buildInquiry(identity), ...rest };
}

// Synthetic barcodes: 17 characters, a fixed pattern. The Phat's has the 'D6' ... 'CG' that JungleFlasher
// looks for at [42], [43], [46], [47].
const PHAT_BARCODE = 'D600CGSYNTHETIC00'; // 6 + 11 = 17
const SLIM_BARCODE = 'SYNTHETICSLIM0000'; // 9 + 4 + 4 = 17

function withBarcode(base: DriveProfile, at: number, text: string): DriveProfile {
  return { ...base, inquiry: buildInquiry(base.identity ?? '', { at, text }) };
}

const HITACHI_KEY = patternKey(0x5a, 0xa5);
const SAMSUNG_KEY = patternKey(0xa5, 0x5a);

export const PROFILES: Readonly<Record<string, DriveProfile>> = {
  'liteon-phat': withBarcode(atapi('liteon-phat', 'PLDS    DG-16D2S        7485'), 42, PHAT_BARCODE),
  'liteon-slim': withBarcode(atapi('liteon-slim', 'PLDS    DG-16D4S        9504'), 96, SLIM_BARCODE),
  'liteon-slim2': withBarcode(atapi('liteon-slim2', 'PLDS    DG-16D5S        1175'), 96, SLIM_BARCODE),
  benq: atapi('benq', 'PBDS    VAD6038         0442', { benq: true }),
  samsung: atapi('samsung', 'TSSTcorpDVD-ROM TS-H943Ams28', { samsungKey: SAMSUNG_KEY }),
  hitachi: atapi('hitachi', 'HL-DT-STDVD-ROM GDR3120L0047', { hitachiKey: HITACHI_KEY, modeB: true }),
  // The sim's assumption: a 0079 answers the Mode B probe and not the key read.
  'hitachi-79': atapi('hitachi-79', 'HL-DT-STDVD-ROM GDR3120L0079', { modeB: true }),
  hdd: {
    name: 'hdd',
    kind: 'ata',
    hdd: { model: 'SIM HD-1000', serial: 'SIM-SERIAL-0000001', firmware: 'SIM1.00' },
  },
  'no-drive': { name: 'no-drive', kind: 'none' },
};

export function profileNames(): string[] {
  return Object.keys(PROFILES);
}

export function getProfile(name: string): DriveProfile {
  const profile = Object.hasOwn(PROFILES, name) ? PROFILES[name] : undefined;
  if (!profile) throw new Error(`Unknown simulated drive "${name}". Valid: ${profileNames().join(', ')}`);
  return profile;
}
