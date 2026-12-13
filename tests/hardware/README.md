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
| `liteon-flash.hw.test.ts` | **Erases and rewrites a Lite-On phat's firmware** (`JF_HW_WRITE=1`, the X360USB PRO and the CK3i): FirmwareTool 32 loads the stock Source and the LT-Plus Target and spoofs (or, with `JF_HW_SPOOF=manual`, the Target alone through Manual Spoofing); MTK Flash 32 runs the Lite-On Erase (once more if its wait fails, as a user would), writes, verifies, sends the outro; then Verify Key on the Target. A drive left in vendor mode by a run that stopped gets the Intro button in place of the erase. Each step runs only if the one before passed. With `JF_HW_SIM=1` it runs the same steps on the simulator with synthetic images, touching no device. |
| `half-tray.hw.test.ts` | **Changes the drive's power and tray** (`JF_HW_HALFTRAY=<ms>`, the X360USB PRO and the CK3i): the CK3i's Close, then its Half button with Half Tray Delay set to that many ms, every CK3i call timestamped (`half-tray-<ms>ms.log`); waits for the drive to come back and leaves the tray where it stopped, for the user to look at (the drive can't report it). |
| `drive-off.hw.test.ts` | **Changes the drive's power** (`JF_HW_DRIVEOFF=1`, the X360USB PRO and the CK3i): the status register, A8 commands and the version request timed with the drive on, off (the CK3i cuts the power) and starting up, then a power cycle so the drive is left as it was (`drive-off.log`). What docs/PLAN.md bug 24's fix rests on. |
| `lo83info.hw.test.ts`  | **Changes the drive's power and tray, read-only otherwise** (`JF_HW_LO83=1`, the X360USB PRO, the CK3i, a Lite-On phat with stock 83850C v1 firmware): the LO83info button as a user clicks it (the CK3i's half tray, the A8 and FD 0E 'BENQ' packets, the reads), with no working folder and no Target, and `SendLiteOnErase` replaced by a stub that fails the test if called. Passes when the extracted key passes VerifyDriveKey on the drive; then power-cycles the drive. `Key.bin` is left in the log folder. With `JF_HW_SIM=1` it runs on the simulator (`liteon-phat-83850c`). |
| `benq.hw.test.ts`      | **Changes the drive's power, read-only otherwise** (`JF_HW_BENQ=1`, the X360USB PRO, the CK3i and a BenQ VAD6038): Kit Functions on (the CK3i switches the drive on), detection, the Benq button (the unlock, the vendor intro, status 0x73, the flash ID), MTK Flash 32's Read (the dump, loaded as the Source), a second read compared with the first, the outro, and a CK3i power cycle at the end (run even when a step before failed). No working folder and no Target, and `AutoFlashBenq`, `EraseSpi73FlashChip` and `WriteSpi73FlashChip` replaced by stubs that fail the test if called. The dump is left in the log folder as `BENQ-OFW.bin`; timings.json has its MD5, the flash chip and the parsed revision. With `JF_HW_SIM=1` it runs on the simulator (`benq` and a CK3i). |
| `benq-flash.hw.test.ts` | **Erases and rewrites a BenQ VAD6038 0442's firmware, and changes its power** (`JF_HW_BENQ_WRITE=1`, the X360USB PRO, the CK3i and the drive): the Benq button with a working folder (the log folder's `work`, its `firmware` folder holding `LTPlus-0442-v3.0.bin` from the firmware folder), so the unlock goes on to `AutoFlashBenq`: dump, auto-load and spoof LT-Plus 3.0, the "Auto Flash" question, erase, write, verify. Then the outro, a CK3i power cycle, the unlock and a read again (compared with what was written), the outro and a last power cycle. "Auto Flash" is answered Yes only when the dump matches the backup (`JF_HW_BENQ_BACKUP`) byte for byte and the Target is a spoofed LT-Plus 3.0 0442 with the Source's key. The written image is left in the log folder as `Benq_CFW.bin`; a drive erased but not verified is left powered, in vendor mode, for a retry. With `JF_HW_SIM=1` it runs on the simulator with synthetic images. |
| `samsung.hw.test.ts`   | **Changes the drive's power, read-only otherwise** (`JF_HW_SAMSUNG=1`, the X360USB PRO, the CK3i and a Samsung TS-H943 or its bare PCB): Kit Functions on, up to 30 s for the firmware to answer detection (recorded, not required: a blank flash has only the boot ROM). Not identified: MTK Flash 32's Intro button. Identified as a Samsung: the Sammy unlock, only with `JF_HW_SAMSUNG_UNLOCK=1` (its stages write the drive's key back to the key sector), else the next steps are skipped. Then status 0x70 and the flash ID, Read, a second read compared with the first, the outro, and a CK3i power cycle at the end (run even when a step before failed). No working folder and no Target; `AutoFlashSamsung`, the erases, `WriteParallelFlashChip`, `WriteDriveKeyDefault` and the write packet are stubs that fail the test if called, and `WriteParallelFlashByte` sends only the flash ID's bytes. The dump is left in the log folder as `SAM-OFW.bin`. With `JF_HW_SIM=1` it runs on the simulator (`samsung-blank`, or `JF_HW_SAMSUNG_PROFILE=samsung`). |
| `samsung-flash.hw.test.ts` | **Erases and rewrites a Samsung TS-H943's firmware, and changes its power** (`JF_HW_SAMSUNG_WRITE=1`, the X360USB PRO, the CK3i and a Samsung whose flash is blank): the Intro button (status 0x70), Read, `LT-sammy-v2.01.bin` from the firmware folder loaded as Target (not spoofed: a blank drive has no key), Write (erase, write, verify), the outro and a CK3i power cycle, after which the drive must be detected as a Samsung. "Target has not been spoofed" is answered Yes only when the dump is blank (or equals `JF_HW_SAMSUNG_BACKUP`), the flash is the SST39SF020 and the Target is LT v2.01 with JungleFlasher's MD5; an erase without those checks is refused. Every 0x55/0x56 packet is timed and a failed one recorded (its address, result, the reply's header) in timings.json. A write that doesn't verify ends with a CK3i power cycle all the same (the reset vector is written last, so the boot ROM takes the intro again) and the test fails. With `JF_HW_SIM=1` it runs on the simulator (`samsung-blank`) with a synthetic image. |

Erase and write tests sit behind `JF_HW_WRITE=1` and run only when the user asks for that run. The flash test
answers the app's message boxes itself (Yes to the erase's confirms and the drive-match warnings, No to
anything else) and records each in `liteon-flash-boxes.log`. The app logs the drive key as the original does
("Key is: ..."); every log written to the log folder has key-like hex strings redacted, and no test prints a
DVD key.

## Environment variables

| Variable             | Meaning                                                                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JF_HW_DRIVE`        | The drive connected, as a simulator profile name (`liteon-phat`, `liteon-slim`, `liteon-slim2`, `benq`, `benq-blank`, `samsung`, `samsung-blank`, `hitachi`, `hitachi-79`, `hdd`, `no-drive`). The adapter test checks the detected labels and the "Drive is ..." log line against it. Unset: it only checks that a drive is shown. |
| `JF_HW_KIT`          | `1` runs `kit-power.hw.test.ts`.                                                                                                                                                |
| `JF_HW_SOAK`         | Number of power cycles for `soak.hw.test.ts`; unset or `0` skips it.                                                                                                              |
| `JF_HW_LOGS`         | Folder for the logs. Default `<temp>/jungleflasherweb-hw/<timestamp>/`. It is outside the repository and printed at the end of a run.                                              |
| `JF_HW_WRITE`        | `1` runs `liteon-flash.hw.test.ts`, which erases and rewrites the drive's firmware.                                                                                              |
| `JF_HW_FIRMWARE`     | Folder of the user's firmware images for the flash test. Default `tests/firmware/` (git-ignored: images never go into the repository).                                            |
| `JF_HW_SOURCE`       | The stock image (the Source), in that folder. Default `Lite-OFW.bin`.                                                                                                            |
| `JF_HW_TARGET`       | The LT-Plus image (the Target), in that folder. Default `LTPlus-0251-v3.0.bin`.                                                                                                  |
| `JF_HW_SPOOF`        | `manual`: the flash test spoofs the Target with Manual Spoofing and a random key typed into the dialog (no Source); `Key.bin` with that key is left in the log folder. Default: Spoof Source to Target. |
| `JF_HW_ENTRY`        | `intro`: the flash test enters vendor mode with the Intro button, for a drive whose firmware takes the vendor intro. Not an LT-Plus phat: LT-Plus 3.0 refuses it (0x51), and goes into vendor mode by the Lite-On Erase like a stock drive. Default: the Lite-On Erase. |
| `JF_HW_HALFTRAY`     | A Half Tray Delay in ms (the original's default is 250): runs `half-tray.hw.test.ts` with it, and makes `lo83info.hw.test.ts` use it (after closing the tray first). The user's DG-16D2S needs 500 (2026-12-12).                                                                              |
| `JF_HW_DRIVEOFF` | `1` runs `drive-off.hw.test.ts`. |
| `JF_HW_LO83`         | `1` runs `lo83info.hw.test.ts`.                                                                                                                                                 |
| `JF_HW_BENQ`         | `1` runs `benq.hw.test.ts`.                                                                                                                                                     |
| `JF_HW_BENQ_WRITE`   | `1` runs `benq-flash.hw.test.ts`, which erases and rewrites a BenQ's firmware. |
| `JF_HW_BENQ_BACKUP`  | The backup of the BenQ's flash, in the firmware folder: a read-only run's dump (`benq.hw.test.ts` leaves `BENQ-OFW.bin`). Default `BENQ-OFW-backup.bin`. |
| `JF_HW_SAMSUNG`      | `1` runs `samsung.hw.test.ts`. `JF_HW_SAMSUNG_UNLOCK=1` lets it run the Sammy unlock on a drive whose firmware runs; `JF_HW_SAMSUNG_PROFILE` picks its simulated drive. |
| `JF_HW_SAMSUNG_WRITE` | `1` runs `samsung-flash.hw.test.ts`, which erases and rewrites a Samsung's firmware. |
| `JF_HW_SAMSUNG_BACKUP` | For `samsung-flash.hw.test.ts` on a drive whose flash isn't blank: the dump it must match, in the firmware folder (`samsung.hw.test.ts` leaves `SAM-OFW.bin`). Unset: the dump must be blank. |
| `JF_HW_SIM`          | `1`: the flash tests, the LO83info test, the BenQ and the Samsung tests run on the simulator (a stock phat, or the 83850C one, and a CK3i; the `benq` drive; `samsung-blank`), whatever is attached; the flash test with synthetic images. |
| `JF_HW_NO_DEVICES`   | `1`: the backend reports no devices and never loads the `usb` package. A self-check that touches no hardware: `JF_HW_NO_DEVICES=1 npx vitest run --config vitest.hardware.config.ts` must skip every file. |

## Output

In the log folder: `<test name>.log` (the app's log, for each Form1-based test), `kit-power - observations.log`
(what the drive reported at each step; docs/PLAN.md 3b has what was measured on 2026-12-12), `ck3i.log`, and
`timings.json` (register round trips, time to identify after power on, each soak cycle; for the flash test the
images' MD5s and subtypes, the flash chip, the erase and write times). The flash test also leaves
`liteon-flash.log`, `liteon-flash-boxes.log`, `liteon-flash-drive-after.log` (the drive's labels after the
outro) and `Lite_CFW.bin` (the spoofed Target it wrote, to retry from).
