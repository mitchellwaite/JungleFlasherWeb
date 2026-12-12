# JungleFlasherWeb

JungleFlasher, the Xbox 360 tool for reading, spoofing and flashing the firmware of the console's DVD
drives, rebuilt as a single-page web app. It has JungleFlasher's window, tabs and functions, and runs in
the browser with nothing to install but a USB driver.

It is a recreation of JungleFlasherEx 0.1.97 (JungleFlasher 0.1.96 without its ad banner, IRC tab and
donation links), working from JungleFlasher's source as reconstructed by the JungleFlasherDecomp
project. The original reached drives three
ways: through a PC's own SATA/IDE ports with a kernel driver ("PortIO"), through Windows' drive letters
("WinAPI"), and through Xecuter's X360USB PRO. A browser can only do the last one, so this version talks
to drives only through a USB adapter that gives register-level ("PortIO mode") access to the drive.

## Status

Phases 0 to 2 of [docs/PLAN.md](docs/PLAN.md) are done, except for the side-by-side screenshot
comparison with the original and the first run on a real adapter. The app shows JungleFlasher's window,
its four tabs and nine dialogs in Windows XP's Luna look, with its settings, log, working folder and
shortcuts. It finds the X360USB PRO (or Bad Ass) over WebUSB, lists it as an I/O port and identifies the
drive behind it (vendor, model, firmware, make) as JungleFlasher does; so far it has done that only with
the simulated adapter. Nothing reads or writes a drive's flash yet.

Next comes Xecuter's CK3i and CK3 Pro, which switch the drive's power and tray, and with them tests
that run the app against a real drive unattended. Then come the functions for flashing Lite-On drives,
then BenQ, Samsung and Hitachi, then the rest of JungleFlasher.

The first time, the browser has to be told the page may use the adapter: at startup a box asks for it,
and its OK opens the browser's list of USB devices; pick the X360USB PRO there. (The list also opens from
the X360USB picture on the DVDKey 32 and MTK Flash 32 tabs, and from the "..." button beside an empty I/O
Port box.) After that the app finds it by itself whenever it is plugged in. On Windows, Chrome can reach
the adapter only with the WinUSB driver (Zadig), which desktop JungleFlasher can't use.

## Drives

All the drives JungleFlasher flashes, through the adapter:

- **Lite-On**: DG-16D2S (phat), DG-16D4S and DG-16D5S (slim), on the MTK Flash 32 and DVDKey 32 tabs.
- **BenQ** VAD6038 (62430C, 64930C, 04421C), on the MTK Flash 32 tab.
- **Samsung** TS-H943 (MS25, MS28), on the MTK Flash 32 tab.
- **Hitachi-LG** GDR-3120L (0032 to 0079), on the Hitachi GDR3120 tab, in Port I/O mode.

## Supported hardware

- **Xecuter X360USB PRO** (USB `11D4:8333`), and its sibling the X360USB "Bad Ass" (`11D4:8337`), which
  JungleFlasher drives with the same protocol.
- **Xecuter CK3i** (`11D4:8339`) and **CK3 Pro** (`11D4:832E`), for the drive's power and tray (planned,
  next). Both are Prolific PL2303 chips that go on the WinUSB driver (Zadig), like the adapter; Xecuter's
  own drivers for them don't install on 64-bit Windows 10.

Not supported, because a browser cannot reach them: drives on a PC's own SATA/IDE controller (the
original's port I/O kernel driver), drives through Windows drive letters (WinAPI mode), and generic USB
mass-storage enclosures (browsers block WebUSB access to mass-storage devices). For the same reason
the Hitachi tab works in Port I/O mode only: JungleFlasher's WinAPI mode hands the drive to Windows as a
mass-storage device. The other COM-port pieces (the DVDKey32 button's probe key read, and the Xtractor
power and tray control) are not supported in the first versions; their controls are shown, disabled.
Without a CK3i or CK3 Pro, the app asks you to power-cycle the drive by hand, as JungleFlasher does.

The app contains no firmware images and never downloads any. You supply the iXtreme LT-Plus and stock
firmware images yourself, as with desktop JungleFlasher: load them by hand, or put them in a `firmware`
folder in the working folder for the steps that load them automatically. The app recognises each image
by its hash, using the hashes desktop JungleFlasher checks. Some steps also need physical media: the
Hitachi 78/79 unlock CD, and for older Samsung iXtreme versions an 0800 DVD or activate.iso.

## Requirements

- A Chromium-based browser on the desktop (Chrome, Edge, Opera, Brave): the app needs
  [WebUSB](https://developer.mozilla.org/docs/Web/API/WebUSB_API) and the
  [File System Access API](https://developer.mozilla.org/docs/Web/API/File_System_API). Firefox and
  Safari have neither.
- The page must be served over HTTPS or from `localhost`.
- **Windows:** the X360USB PRO's driver must be WinUSB. Its own driver is Xecuter's libusb-win32
  (`libusb0.sys`), which Chrome cannot use. Replace it with WinUSB using [Zadig](https://zadig.akeo.ie/):
  Options > List All Devices, pick "X360USB PRO 64" (USB ID `11D4 8333`), choose WinUSB, Replace Driver.
  Leave the adapter's other two functions alone (its hub, `11D4 8335`, and its USB mass-storage device,
  `11D4 8336`). Desktop JungleFlasher then no longer sees the adapter until the libusb-win32 driver is
  put back (Device Manager > the device > Driver > Roll Back, or reinstall Xecuter's driver).
- **Linux:** a udev rule that gives your user access to the device, for example
  `SUBSYSTEM=="usb", ATTR{idVendor}=="11d4", ATTR{idProduct}=="8333", MODE="0660", TAG+="uaccess"`.
- **macOS:** nothing extra.

## Development

The stack is TypeScript, built with [Vite](https://vite.dev/), tested with [Vitest](https://vitest.dev/),
with no UI framework: a small WinForms-like control layer draws JungleFlasher's forms from layouts
generated from its designer code. [CLAUDE.md](CLAUDE.md) explains the choices and the layout of the
source.

Prerequisites: Node.js 22.18 or later.

```
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests
npm run build      # static site in dist/
```

With `?mock=liteon-phat` in the URL the app runs against a simulated X360USB PRO, without hardware. The
other simulated drives are `liteon-slim`, `liteon-slim2`, `benq`, `samsung`, `hitachi`, `hitachi-79`,
`hdd` and `no-drive`; add `&adapter=badass` (or `both`) for the Bad Ass, and `&granted=0` to start as if
the adapter had never been picked.

The UI layouts and images under `src/generated/` are generated from the decompilation by `npm run gen`
(it needs a checkout of JungleFlasherDecomp next to this repository, on its `vs2010` branch, or its
folder in `JF_DECOMP`). They are committed, so building doesn't need it; `npm run gen:check` says whether
they are up to date.

## Data files

The files it saves (firmware dumps and the `.bin` key, inquiry, identify, serial and dummy files, the key
database's CSV export, `jf.log`) have the same format as desktop JungleFlasher's, so the two can use each
other's files. Settings and the key database live in the browser (local storage and IndexedDB) instead of
the registry; the key database moves between the two through its CSV export and import.
