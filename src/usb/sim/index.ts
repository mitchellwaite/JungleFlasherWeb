// The simulated X360USB PRO / Bad Ass and its drives, and createMockBackend for `?mock=` (main.ts) and tests.

import { X360USB_BAD_ASS_PRODUCT_ID, X360USB_PRO_PRODUCT_ID } from '../device';
import { SimX360Device } from './adapter';
import { SimUsbBackend } from './backend';
import { SimDrive } from './drive';
import { getProfile, profileNames } from './profiles';

export * from './adapter';
export * from './backend';
export * from './drive';
export * from './profiles';

export interface MockBackend {
  backend: SimUsbBackend;
  adapters: SimX360Device[];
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
 * `granted=0` (the user must pick it in the chooser first), `version=a.b` (the adapters' version).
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
  return { backend, adapters };
}
