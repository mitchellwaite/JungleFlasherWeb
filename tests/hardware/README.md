# Hardware tests

`npm run test:hw` runs the app's own code (Form1, the ATA layer, the PL2303 module) against the real devices on
this PC, from Node, unattended. It is not part of `npm test`. The USB side is `backend.ts`: a `UsbBackend` over
the `usb` npm package (node-usb, WebUSB-shaped), with no browser chooser.

## Before a run

- The X360USB PRO (`11D4:8333`) and the CK3i (`11D4:8339`) must be on the WinUSB driver (Zadig), as Chrome needs.
- Nothing else may hold them: close the JungleFlasherWeb page in Chrome and desktop JungleFlasher. A device that
  is attached but can't be opened makes its tests FAIL (not skip), with a message saying so.
- A test file whose device isn't attached is skipped, with the reason in its name and on the console.
- The drive must be powered. A CK3i at rest (register 0x0D = 3, what desktop JungleFlasher and this app leave
  when they close with Kit Functions on) keeps it **off**, and the adapter test then fails saying so. Run with
  `JF_HW_KIT=1` (its first step switches the drive on and waits for it), or tick Kit Functions in the app,
  first. After a long time off the drive can take 20 to 30 s or more to answer; after a short power cycle,
  about 1.1 s.
- Example, everything: `JF_HW_KIT=1 JF_HW_SOAK=5 JF_HW_DRIVE=liteon-phat npm run test:hw` (in PowerShell, set
  each with `$env:JF_HW_KIT = '1'` first).

## The files

| File                     | What it does to the hardware                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `adapter.hw.test.ts`     | Read-only. Adapter descriptors; Form1's startup (version request, command 02, drive detection with INQUIRY / IDENTIFY); labels; 200 timed reads of the status register. No vendor command, no write to the drive's flash.        |
| `ck3i.hw.test.ts`        | Read-only. The CK3i's standard descriptors, then a vendor read of register 1 and `PortioQuery98`. Writes nothing.                                                                                                                |
| `kit-power.hw.test.ts`   | **Changes the drive's power and tray** (`JF_HW_KIT=1`): Kit Functions on (which switches the drive on), power off and on, tray open and close, through Form1's kit hooks, seen through the adapter. The tray check is the drive's disc check after the close ("becoming ready", 02/04/01): the DG-16D2S can't report the tray's position. Leaves the drive on with the tray closed. |
| `soak.hw.test.ts`        | **Power-cycles the drive** `JF_HW_SOAK` times (`JF_HW_SOAK=<N>`), waiting for the drive to be identified after each.                                                                                                              |

Erase and write tests (later phases) will sit behind `JF_HW_WRITE=1` and run only when the user asks and is
present. No test reads or prints a DVD key.

## Environment variables

| Variable             | Meaning                                                                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JF_HW_DRIVE`        | The drive connected, as a simulator profile name (`liteon-phat`, `liteon-slim`, `liteon-slim2`, `benq`, `samsung`, `hitachi`, `hitachi-79`, `hdd`, `no-drive`). The adapter test checks the detected labels and the "Drive is ..." log line against it. Unset: it only checks that a drive is shown. |
| `JF_HW_KIT`          | `1` runs `kit-power.hw.test.ts`.                                                                                                                                                |
| `JF_HW_SOAK`         | Number of power cycles for `soak.hw.test.ts`; unset or `0` skips it.                                                                                                              |
| `JF_HW_LOGS`         | Folder for the logs. Default `<temp>/jungleflasherweb-hw/<timestamp>/`. It is outside the repository and printed at the end of a run.                                              |
| `JF_HW_NO_DEVICES`   | `1`: the backend reports no devices and never loads the `usb` package. A self-check that touches no hardware: `JF_HW_NO_DEVICES=1 npx vitest run --config vitest.hardware.config.ts` must skip every file. |

## Output

In the log folder: `<test name>.log` (the app's log, for each Form1-based test), `kit-power - observations.log`
(what the drive reported at each step; docs/PLAN.md 3b has what was measured on 2026-12-12), `ck3i.log`, and
`timings.json` (register round trips, time to identify after power on, each soak cycle).
