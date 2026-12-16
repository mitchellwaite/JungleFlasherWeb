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

Phases 0 to 3 of [docs/PLAN.md](docs/PLAN.md) are done, except for the side-by-side screenshot
comparison with the original, and so is phase 4's Lite-On phat (DG-16D2S), and the rest of the DVDKey 32
tab but SlimKey (phase 9, brought forward). The app shows JungleFlasher's window, its four tabs and nine dialogs in
Windows XP's Luna look, with its settings, log, working folder and shortcuts. It finds the X360USB PRO
(or Bad Ass) over WebUSB, lists it as an I/O port and identifies the drive behind it (vendor, model,
firmware, make) as JungleFlasher does, tested with a real X360USB PRO and a Lite-On DG-16D2S. Xecuter's
CK3i switches the drive's power and opens and closes its tray from the CK3i buttons and the kit menu,
tested with a real CK3i; the CK3 Pro's LCD and buttons work on the simulator, and wait for a real one.

For a Lite-On DG-16D2S the app has JungleFlasher's whole phat path: FirmwareTool 32 opens, parses, spoofs
and saves firmware images; DVDKey 32 reads the drive key and saves `Key.bin`, `Inquiry.bin`,
`Identify.bin`, `Serial.bin` and `Dummy.bin`; MTK Flash 32 does the vendor intro and outro, the flash ID,
read, erase, write and verify, the SPI lock, the Lite-On Erase and the auto-flashes. A full round trip (a
stock dump spoofed into LT-Plus 3.0, Lite-On Erase, write, outro, Verify Key) has been run on a real
DG-16D2S with the X360USB PRO and the CK3i. The firmware images themselves are the user's: the app
recognises them by JungleFlasher's MD5s and ships none.

For a BenQ VAD6038 the app has JungleFlasher's BenQ path: the Benq UnLock button, the dump, FirmwareTool 32
for its images, erase, write, verify and the auto-flash. It has been run end to end on a real VAD6038 0442
(unlock, dump, LT-Plus 3.0 auto-loaded and spoofed, erase, write, verify) with the X360USB PRO and the
CK3i.

For a Samsung TS-H943 the app has JungleFlasher's Samsung path: the Sammy UnLock button, the parallel flash
in vendor mode (flash ID, read, erase, write, verify), the dump, the auto-flash, FirmwareTool 32 for its
images, the key's save and write, and the key-sector repair. It runs end to end on the simulator, and on a
working drive: read, erase, write and verify, with several firmware versions.

The key database and the rest of FirmwareTool 32 are in (phase 8): the Key DataBase Viewer (search, delete,
Job History, Open Job File, and the CSV export and import in desktop JungleFlasher's format), the Source key's
and the Key DB menu's items (Load Last File, Open Job Folder, Job History, Ctrl+F10, and Ctrl+F12's text
view), Update Serial Info for a Lite-On dummy's barcodes, Kreon images, and Load RGH Exports (Key C/R) for an
LTU or LTU2 Target, whose drive steps on the slims wait for phase 11.

The Lite-On slims are in (phase 11): the DG-16D4S and DG-16D5S on MTK Flash 32 (the Slim Unlock button, intro,
flash ID, read, erase, write, the SPI lock, the D4S's online dump), SlimKey on DVDKey 32, FirmwareTool 32's
slim, LTU and LTU2 images, and Key C/R's slim steps. They run on the simulator (`?mock=liteon-slim`,
`?mock=liteon-slim2-ltu2` and others). On real slims (read-only; nothing has been written to a slim yet): on a locked
stock DG-16D4S 0225, SlimKey, the vendor intro, the SPI status and the outro work, and on a DG-16D5S 1532 PCB,
Key C/R builds an LTU2 image from the console's Key.bin and C-R.bin with the drive's RAM data; an LTU2 drive whose
controller is a phat's is read in Phat mode (the drive off for the Intro, switched on during its retry), and its
dump holds the console's key.

The Hitachi-LG GDR-3120L is ported (phase 7), on the Hitachi GDR3120 tab in Port I/O mode: detection and the key
check, Mode B, the revision, the tray, the 47/59 unlock and the 79 Unlock CD (automatic and manual), the
dump (Classic and RAM Upload), Manual and Auto Spoof, Flash LT-Plus, Restore to Stock, Fix Checksum and Free
Flash, and FirmwareTool 32 for Hitachi images (encrypted ones included, and the encrypted `Hit_CFW.e.bin`). It
runs end to end on the simulator, whose drive follows the GDR3120L's own firmware. On a real 0046 the dump and
Flash LT-Plus work, with the firmware folder (below) set; the other operations and the 47/59 and 79 unlocks are
still to be tried on real drives.

JungleFlasher reads its firmware images (the LT-Plus and stock images the auto-loads load) from the `firmware`
folder next to JungleFlasher.exe. A page has no such folder, so it asks for one, with a dialog like Ctrl+F5's,
the first time it starts: pick a folder holding JungleFlasher's `LTPlus-*.bin` and `orig*.bin` files (the app
contains none; the files are found by name, then by MD5). The Options tab, after the Hitachi tab, changes it,
shows the Backup Dir, and has JungleFlasher's settings that a desktop user set with regedit (WriteKey, NoKeepDB,
DoCom, Delay79). That tab and the dialog are the only screens that aren't JungleFlasher's, apart from the
desktop around them.

The windows sit on a Windows XP desktop: they move by their captions, minimize to a taskbar with a Start
button, a button for each window and a clock, and a message box holds up only the program it belongs to. The
desktop's icons and the Start menu bring up JungleFlasher's window and open Notepad and the drive flashing
guide. A double-click on the log opens it in Notepad, as
JungleFlasher did; Notepad also opens, edits and saves text files. JungleFlasher's window closes with the page.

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
- **Xecuter CK3i** (`11D4:8339`) and **CK3 Pro** (`11D4:832E` and `11D4:832F`), for the drive's power
  and tray. Both are Prolific PL2303 chips that go on the WinUSB driver (Zadig), like the adapter;
  Xecuter's own drivers for them don't install on 64-bit Windows 10. As with the adapter, the browser
  must be told the page may use the kit: click the empty COM port box (or its Refresh button) on the
  DVDKey 32 tab and pick the kit in the browser's list. It is then listed by name ("CK3i", "CK3 Pro").
  Tick Kit Functions to use it. Note that a CK3i at rest keeps the drive switched off: the drive comes on
  when Kit Functions is ticked, and goes off again when the page closes with it ticked, as with desktop
  JungleFlasher.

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
npm run test:hw    # tests against the real adapter, CK3i and drive (tests/hardware/README.md)
```

The dev server never reloads the page by itself, since a reload in the middle of a flash would stop it. When the
code has changed, a reload button (a green arrow) shows at the right end of the main window's tab row; it
reloads the page unless a drive operation is running.

To just run it, `start.bat` (Windows, double-click it) or `sh start.sh` (macOS, Linux) checks for Node.js,
installs the packages the first time, starts the dev server and opens the app in the browser.

With `?mock=liteon-phat` in the URL the app runs against a simulated X360USB PRO, without hardware: a
stock phat, whose flash a Lite-On Erase opens (`liteon-phat-ixtreme` answers the vendor intro at once,
`liteon-phat-blank` has an erased flash; `liteon-phat-74850c` and `liteon-phat-83850c` give their key to
DVDKey32 and LO83info, with `&kit=ck3i` for the half tray and DVDKey32's serial line). The other simulated drives are `benq` (a VAD6038 0442: the Benq button unlocks it), `benq-blank`, `samsung` (a TS-H943 MS28: the Sammy button unlocks it), `samsung-blank` (a bare PCB: the Intro button reaches its boot ROM), `liteon-slim`, `liteon-slim2`, `hitachi` (a stock 0047; also `hitachi-32`, `-36`, `-40`, `-46`, `-58`,
`-59`, `-78` and `-79`), `hitachi-47-ltplus`, `hitachi-32-ltplus` and `hitachi-79-ltplus` (LT-Plus: Mode B at a
power-on with the tray half open), `hitachi-47-modeb` and `hitachi-79-nokey` (Mode B at power-on),
`hitachi-79-unlockcd` (the 79 Unlock CD in the tray), `generic-atapi` (a drive that takes no vendor command),
`hdd` and `no-drive`; add `&adapter=badass` (or `both`) for the Bad Ass, and `&granted=0` to start as if
the adapter had never been picked. `&kit=ck3i`, `ck3pro` or `both` adds simulated kits wired to the drive
(`&kitgranted=0`: not yet picked); `jfSim.kits.ck3proLcd.pressButton(n)` in the console presses the CK3
Pro's buttons.

The UI layouts and images under `src/generated/` are generated from the decompilation by `npm run gen`
(it needs a checkout of JungleFlasherDecomp next to this repository, on its `master` branch, or its
folder in `JF_DECOMP`). They are committed, so building doesn't need it; `npm run gen:check` says whether
they are up to date.

## Data files

The files it saves (firmware dumps and the `.bin` key, inquiry, identify, serial and dummy files, the key
database's CSV export, `jf.log`) have the same format as desktop JungleFlasher's, so the two can use each
other's files. Settings and the key database live in the browser (local storage and IndexedDB) instead of
the registry; the key database moves between the two through its CSV export and import.
