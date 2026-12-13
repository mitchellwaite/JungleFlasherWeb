// The simulated X360USB PRO / Bad Ass and its drives, and createMockBackend for `?mock=` (main.ts) and tests.

import { X360USB_BAD_ASS_PRODUCT_ID, X360USB_PRO_PRODUCT_ID } from '../device';
import { SimX360Device } from './adapter';
import { SimUsbBackend } from './backend';
import { SimCk3i, SimCk3Pro, SimCk3ProLcd } from './kits';
import { SimDrive } from './drive';
import { getProfile, profileNames } from './profiles';

export * from './adapter';
export * from './backend';
export * from './drive';
export * from './kits';
export * from './benqimage';
export * from './phat';
export * from './parallelflash';
export * from './phatimage';
export * from './profiles';
export * from './samsungimage';
export * from './spiflash';

export interface MockBackend {
  backend: SimUsbBackend;
  adapters: SimX360Device[];
  /**
   * The kits `kit=` attached, all wired to the first adapter's drive: `ck3i` the CK3i (11D4:8339); `ck3proLcd`
   * the CK3 Pro's LCD controller (11D4:832E, the one JungleFlasher opens) and `ck3pro` its second PL2303
   * (11D4:832F). Absent when not attached.
   */
  kits: { ck3i?: SimCk3i; ck3proLcd?: SimCk3ProLcd; ck3pro?: SimCk3Pro };
}

function parseVersion(text: string): { major: number; minor: number } {
  const m = /^(\d{1,3})\.(\d{1,3})$/.exec(text);
  const major = Number(m?.[1]);
  const minor = Number(m?.[2]);
  if (!m || major > 255 || minor > 255)
    throw new Error(`Invalid mock version "${text}": use a.b, each 0 to 255.`);
  return { major, minor };
}

/**
 * The backend for `?mock=<profile>`: one X360USB PRO with that drive, attached and granted.
 * `adapter=pro|badass|both` (default pro; with both, the Bad Ass holds a second drive of the same profile),
 * `granted=0` (the user must pick it in the chooser first), `version=a.b` (the adapters' version),
 * `kit=ck3i|ck3pro|both` (default none: the Xecuter kit(s) attached, switching the first adapter's drive's power
 * and tray; ck3pro is the LCD controller and its second PL2303), `kitgranted=0` (the kits must be picked in the
 * chooser too).
 */
export function createMockBackend(params: URLSearchParams): MockBackend {
  const profileName = params.get('mock') || 'liteon-phat'; // a bare ?mock means the default drive
  if (!profileNames().includes(profileName))
    throw new Error(`Unknown mock drive "${profileName}". Valid: ${profileNames().join(', ')}`);
  const profile = getProfile(profileName);
  const which = params.get('adapter') ?? 'pro';
  if (which !== 'pro' && which !== 'badass' && which !== 'both')
    throw new Error(`Unknown mock adapter "${which}". Valid: pro, badass, both`);
  const versionText = params.get('version');
  const version = versionText === null ? undefined : parseVersion(versionText);
  const granted = params.get('granted') !== '0';
  const kit = params.get('kit') ?? 'none';
  if (kit !== 'none' && kit !== 'ck3i' && kit !== 'ck3pro' && kit !== 'both')
    throw new Error(`Unknown mock kit "${kit}". Valid: ck3i, ck3pro, both`);
  const kitGranted = params.get('kitgranted') !== '0';

  const adapters: SimX360Device[] = [];
  if (which !== 'badass')
    adapters.push(
      new SimX360Device({ productId: X360USB_PRO_PRODUCT_ID, drive: new SimDrive(profile), version }),
    );
  if (which !== 'pro')
    adapters.push(
      new SimX360Device({ productId: X360USB_BAD_ASS_PRODUCT_ID, drive: new SimDrive(profile), version }),
    );

  const backend = new SimUsbBackend();
  for (const adapter of adapters) backend.attach(adapter, { granted });

  const kits: MockBackend['kits'] = {};
  const drive = adapters[0]?.drive;
  if (drive && kit !== 'none') {
    if (kit !== 'ck3pro') kits.ck3i = new SimCk3i({ drive });
    if (kit !== 'ck3i') {
      kits.ck3proLcd = new SimCk3ProLcd({ drive });
      kits.ck3pro = new SimCk3Pro();
    }
    for (const device of [kits.ck3i, kits.ck3proLcd, kits.ck3pro])
      if (device) backend.attach(device, { granted: kitGranted });
  }
  return { backend, adapters, kits };
}
