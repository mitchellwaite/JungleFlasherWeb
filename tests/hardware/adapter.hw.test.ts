// @vitest-environment happy-dom
//
// Hardware test, READ-ONLY: the Xecuter X360USB PRO (11D4:8333, on WinUSB) and the drive behind it.
// It opens the adapter (descriptors, then Form1's own startup: the version request, command 02, the register
// reads and writes of drive detection, INQUIRY / IDENTIFY) and times 200 reads of the drive's alternate
// status register. Nothing else is sent: no vendor command, no write to the drive's flash, no kit.
//
// Skipped when the adapter isn't attached. Fails (not skips) when it is attached but can't be opened.
// JF_HW_DRIVE names the drive connected (a simulator profile: src/usb/sim/profiles.ts) and the detection
// is checked against that profile.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { InitAtaContext, AtaContext, UsbReadReg8, type Ref } from '../../src/ata/ata';
import type { Form1 } from '../../src/app/index';
import { Pl2303, PortioQuery98 } from '../../src/usb/pl2303';
import { getProfile, type DriveProfile } from '../../src/usb/sim';
import { findAttached } from './backend';
import {
  ADAPTER_PRODUCT_ID,
  CK3I_PRODUCT_ID,
  XECUTER_VENDOR_ID,
  assertOpenable,
  driveIdentified,
  driveLabels,
  hex,
  recordTiming,
  startHardwareForm,
  summarize,
  titleWithSkip,
  writeLog,
  type HardwareForm,
} from './support';

const adapter = await findAttached(XECUTER_VENDOR_ID, ADAPTER_PRODUCT_ID);
const title = titleWithSkip(
  'X360USB PRO and drive (read-only)',
  adapter ? null : 'the X360USB PRO (11D4:8333) is not attached, or JF_HW_NO_DEVICES is set',
);

/**
 * Why no drive may be shown: an attached CK3i whose register 0x0D has bit 1 set holds the drive's power off
 * (measured 2026-12-12: 2 and 3 are off, 0 and 1 on). JungleFlasher's DisableCk3i leaves it at 3, so a kit at
 * rest has the drive off. A read-only look at the register (PortioQuery98); '' when there's nothing to say.
 */
async function ck3iPowerHint(): Promise<string> {
  const device = await findAttached(XECUTER_VENDOR_ID, CK3I_PRODUCT_ID);
  if (!device) return '';
  const h = await Pl2303.open(device);
  if (!h) return ' (a CK3i is attached but could not be opened to check its power register)';
  try {
    const v: Ref = { value: 0 };
    if (!(await PortioQuery98(h, v))) return ' (a CK3i is attached; reading its power register failed)';
    if ((v.value & 2) === 0) return '';
    return (
      ` (the attached CK3i holds the drive's power off: its register 0x0D is ${hex(v.value, 2)}, as ` +
      `JungleFlasher's DisableCk3i leaves it. Turn Kit Functions on in the app, or run JF_HW_KIT=1 first)`
    );
  } finally {
    await h.close();
  }
}

/** What DetectDriveMake logs for each profile (tests/app/drives.test.ts); none for a hard disk or no drive. */
const DETECT_LINE: Record<string, string> = {
  'liteon-phat': 'Drive is Lite-On.. \r\n',
  'liteon-slim': 'Drive is Slim Lite-On.. \r\n',
  'liteon-slim2': 'Drive is Slim Lite-On.. \r\n',
  benq: 'Drive is Benq.. \r\n',
  samsung: 'Drive is Samsung.. \r\n',
  hitachi: 'Drive is Hitachi.. \r\n',
  'hitachi-79': 'Drive is Hitachi.. 78/79 \r\n',
};

/** The labels an ATAPI profile's INQUIRY gives: 8 vendor, 16 model, 4 revision characters. */
function expectedLabels(profile: DriveProfile): { vendor: string; model: string; rev: string } | null {
  if (profile.kind !== 'atapi' || !profile.identity) return null;
  return {
    vendor: profile.identity.slice(0, 8),
    model: profile.identity.slice(8, 24),
    rev: profile.identity.slice(24, 28),
  };
}

describe.skipIf(!adapter)(title, () => {
  let hw: HardwareForm | undefined;
  let form: Form1;

  beforeAll(async () => {
    if (!adapter) return;
    await assertOpenable(adapter, 'The X360USB PRO (11D4:8333)');
    hw = await startHardwareForm();
    form = hw.form;
  });

  afterEach((ctx) => {
    if (hw) writeLog(`adapter - ${ctx.task.name}`, form.logTextBox.Text);
  });

  afterAll(async () => {
    await hw?.stop();
  });

  it('has configuration 1, interface 0, and bulk endpoints 1 OUT and 1 IN of 64 bytes', async () => {
    if (!adapter) return;
    await adapter.open();
    try {
      const device = adapter as USBDevice;
      if (device.configuration?.configurationValue !== 1) await device.selectConfiguration(1);
      const configuration = device.configuration;
      expect(configuration?.configurationValue).toBe(1);
      const alternate = configuration?.interfaces.find((i) => i.interfaceNumber === 0)?.alternates[0];
      expect(alternate, 'interface 0').toBeDefined();
      const endpoints = (alternate?.endpoints ?? []).map((e) => ({
        number: e.endpointNumber,
        direction: e.direction,
        type: e.type,
        packetSize: e.packetSize,
      }));
      recordTiming('adapterEndpoints', endpoints);
      expect(endpoints).toContainEqual({ number: 1, direction: 'out', type: 'bulk', packetSize: 64 });
      expect(endpoints).toContainEqual({ number: 1, direction: 'in', type: 'bulk', packetSize: 64 });
    } finally {
      await adapter.close();
    }
  });

  it('is detected and shown on the DVDKey 32 and MTK Flash 32 tabs', () => {
    const log = form.logTextBox.Text;
    expect(log).toMatch(/X360USB PRO detected, Version \d+\.\d+\r\n/);
    expect(log).toContain('Found 1 I/O Ports.\r\n');
    const version = /X360USB PRO detected, Version (\d+\.\d+)/.exec(log)?.[1] ?? '';
    for (const prefix of ['key', 'mtk'] as const) {
      expect(form[`${prefix}PortDeviceLabel`].Text).toBe(`XECUTER X360USB PRO\r\n( Ver ${version} )`);
      expect(form[`${prefix}PortTypeLabel`].Text).toBe('USB ');
      expect(form[`${prefix}PortChannelLabel`].Text).toBe('Primary  ');
      expect(form[`${prefix}PortPositionLabel`].Text).toBe('Master');
      expect(form[`${prefix}PortAddressLabel`].Text).toBe('0x0000');
    }
    recordTiming('adapterVersion', version);
  });

  it('identifies the drive (JF_HW_DRIVE names which)', async () => {
    // Refresh, now that the form is ready: DetectDriveMake logs its line.
    await form.keyRefreshDriveButton_Click();
    const seen = driveLabels(form);
    const detected =
      /Drive is [^\r]*|Drive type Un-determined/.exec(form.logTextBox.Text)?.[0] ?? '(no line)';
    console.log(`[hardware] drive labels: ${JSON.stringify(seen)}; detection: ${detected}`);
    recordTiming('drive', {
      labels: seen,
      detection: detected,
      expected: process.env['JF_HW_DRIVE'] ?? null,
    });

    const name = process.env['JF_HW_DRIVE'];
    const hint = driveIdentified(form) ? '' : await ck3iPowerHint();
    if (!name) {
      expect(
        form.keyDriveVendorLabel.Text,
        `JF_HW_DRIVE is not set: only checking that a drive is shown${hint}`,
      ).not.toBe('No Drive Detected!');
      return;
    }
    const profile = getProfile(name);
    const labels = expectedLabels(profile);
    if (labels) {
      expect(form.keyDriveVendorLabel.Text).toBe(labels.vendor);
      expect(form.keyDriveModelLabel.Text).toBe(labels.model);
      // The revision is the firmware's, not the model's (the profile's simulated firmware is one of many; a
      // real DG-16D2S here was 0251, the liteon-phat profile's 7485): printed, not checked.
      if (form.keyDriveRevLabel.Text !== labels.rev)
        console.log(
          `[hardware] firmware revision ${form.keyDriveRevLabel.Text} (the profile's is ${labels.rev})`,
        );
      const line = DETECT_LINE[name];
      if (line) expect(form.logTextBox.Text).toContain(line);
    } else if (profile.kind === 'none') {
      expect(form.keyDriveVendorLabel.Text).toBe('No Drive Detected!');
    } else {
      // A hard disk's labels depend on the drive's IDENTIFY strings and the original's counter quirk.
      expect(driveIdentified(form), `JF_HW_DRIVE=${name}: the drive was not identified`).toBe(true);
    }
  });

  it('answers a register read in under a second (200 round trips)', async () => {
    const ctx = new AtaContext();
    InitAtaContext(ctx, 0, 0, 1, 1000);
    const samples: number[] = [];
    await hw?.form.runOperation(async () => {
      for (let i = 0; i < 200; i++) {
        const start = performance.now();
        await UsbReadReg8(ctx.regs.altStatus);
        samples.push(performance.now() - start);
      }
    });
    const stats = summarize(samples);
    console.log(
      `[hardware] UsbReadReg8 round trip over ${stats.n}: min ${stats.min} ms, median ${stats.median} ms, max ${stats.max} ms`,
    );
    recordTiming('usbReadReg8RoundTripMs', stats);
    const last = await UsbReadReg8(ctx.regs.altStatus);
    recordTiming('lastAltStatus', hex(last, 2));
    expect(stats.n).toBe(200);
    expect(stats.min).toBeLessThan(1000);
    expect(stats.median).toBeLessThan(1000);
    expect(stats.max).toBeLessThan(1000);
  });
});
