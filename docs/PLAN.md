# Implementation plan

JungleFlasher as a single-page web app: JungleFlasherEx 0.1.97's window, tabs and functions, reaching
drives only through the Xecuter X360USB PRO (and Bad Ass) over WebUSB. The UI comes first, then the
functions for flashing Lite-On drives, then BenQ, Samsung and Hitachi, each end to end, then the rest of
JungleFlasher.

The reference is the decompilation, `D:\Documents\GitHub\JungleFlasherDecomp`, branch `master` (Managed
C++). Methods are named as there; line numbers are `master` at commit `5a4998f`. Until 2026-12-12 the
reference was its `vs2010` branch, the same program in C++/CLI, which the decompilation has dropped.

## Status

| Phase | What | State |
|---|---|---|
| 0 | Scaffold, generators | done (2026-12-12) |
| 1 | The UI: every form, static, plus the behaviour that needs no drive | done (2026-12-12); the fidelity check (step 5) is an optional extra, the user's decision (2026-12-14) |
| 2 | The X360USB PRO over WebUSB, the ATA layer, drive detection | done; its hardware check passes in `npm run test:hw` (2026-12-12) |
| 3 | The CK3i and CK3 Pro over WebUSB, and automated hardware tests (`npm run test:hw`) | done on the simulator and with the CK3i (2026-12-12), the tray seen by the user (open, close and half tray, phase 9); the CK3 Pro on hardware is left |
| 4 | Lite-On phat DG-16D2S: dump, spoof, write, keys, Lite-On Erase | done: on the simulator, and a full flash round trip on the user's DG-16D2S with the CK3i (2026-12-12); the comparison with desktop JungleFlasher is left. The slims are phase 11 now |
| 5 | BenQ VAD6038: unlock, dump, spoof, write | done (2026-12-12): on the simulator, and end to end on the user's VAD6038 0442 (unlock, dump, auto-load and spoof LT-Plus 3.0, erase, write, verify, power cycle, read back). Started the same day, the user's choice: a BenQ is what they have to hand |
| 6 | Samsung TS-H943 (MS25, MS28): unlock, key, dump, spoof, write | done (2026-12-13): on the simulator, and on a working drive the user tested: read, erase, write and verify of several firmware versions, with no problems (the earlier bare PCB's stalled writes were that board) |
| 7 | Hitachi-LG GDR-3120L: Mode B, unlocks, dump, LT-Plus, restore, checksum | in progress (2026-12-14): done on the simulator, whose drive follows the GDR3120L's own firmware (`ixtreme-hitachi`); on the user's 0046 in Chrome the dump works, and Flash LT-Plus flashed it with no problems once the firmware folder (decision 10) was set. The other operations and the 79 unlock are still to be tried on a real drive, a 0079 the user has; there is no 47/59 to try its unlock on (the user, 2026-12-14). Bugs 14 to 16 are kept until the user decides |
| 8 | FirmwareTool 32 complete, the dialogs, the key database | done (2026-12-12): on the simulator and in the browser; Key C/R's steps on the slim drives wait for phase 11. It needs no drive of its own |
| 9 | DVDKey 32, the rest | done but SlimKey (phase 11), brought forward (2026-12-12): on the simulator, and LO83info on the user's DG-16D2S (83850C) with the CK3i, at a Half Tray Delay of 500 ms |
| 10 | Optional: Web Serial (a DVDKey32 probe on a COM port that isn't a kit's, Xtractors), offline app | not decided |
| 11 | Lite-On slims: DG-16D4S, DG-16D5S, LTU, LTU2, SlimKey | done but one hardware test (2026-12-13): done on the simulator and in the browser; on the hardware, SlimKey, the vendor intro, the SPI status and the outro pass (read-only) on the user's locked stock DG-16D4S 0225. The LTU2 / DG-16D5S path (Slim2) is tested: the user ran its Key C/R and write outside this project, and its erase and write are the phat DG-16D2S's, which passed a full flash round trip in phase 4. **Only an unlocked DG-16D4S test is waiting** (the D4S unlock, online dump, erase and write); the user has no such drive yet. Parked 2026-12-12, started 2026-12-13 |

## Decisions

These are my choices; each can be changed before the phase that depends on it starts.

1. **TypeScript, Vite, Vitest, no UI framework.** JungleFlasher's logic drives its controls imperatively
   (`Enabled = false`, `Text = ...`, `AppendText`). A thin WinForms-like layer keeps that shape, so a
   ported method reads like its source and can be checked against it line by line. React or similar
   would mean re-expressing ~550 methods as state and renders, with no gain for a fixed-layout window.
2. **The UI is generated from the designer code**, not drawn by hand. The forms use only absolute
   `Location` and `Size` (no docking or anchoring) and a small set of properties (`Text`, `Font`,
   `Visible`, `Enabled`, `FlatStyle`, `BackColor`, `ReadOnly`, `Multiline`, `ScrollBars`, `Checked`,
   `Image`, `ContextMenu`, `TabIndex`), so a generator can reproduce all 11 forms exactly, and any
   mismatch is fixed once, in the generator.
3. **Look: Windows XP Luna, blue** (the user's choice, 2026-12-12). The original uses `FlatStyle::System`
   and a Common Controls 6 manifest, so it took the OS theme; Luna is the one it was made under. One
   stylesheet holds the theme (`src/forms/theme.css`): the blue frame and caption, Luna's caption
   buttons, `SystemColors.Control` as Luna's `#ECE9D8`, a fixed dialog's 3 px frame and 26 px caption
   (Form1's 688 x 608 MinimumSize around its 682 x 576 client area is exactly that). The phase 1
   fidelity screenshots should come from the XP VM with Luna on.
   Font: Microsoft Sans Serif 8.25 pt (11 px), as WinForms' default, with Tahoma and Arial as fallbacks.
4. **The window is drawn as a window**: a 682 x 576 client area with a title bar, so the nine dialogs can
   open over it as modal windows the way they do on the desktop. At first it was centred in the page; it is
   now a window on the desktop of decision 12, centred there at startup (`CenterScreen`) and movable.
5. **Features a browser can't have stay visible and disabled**, their tooltips the original's (at first they
   said why; the user's decision, 2026-12-14, is that tooltips on JungleFlasher's controls stay the original's
   word for word, so a control reads as it did if it is ever enabled again): the PC
   port options (Via Ports Only, Non-IDE Ports; USB Only is always on), WinAPI mode (the Hitachi tab's
   Use WinAPI radio button: Use Port I/O is always selected) and the Hitachi tab's drive-letter tools
   (the drive letter list and its menu, Query, Scan hardware, the USB Mode B button, BurnMax), the
   COM-port kits (the CK3i, CK3 Pro LCD and kit functions until phase 3; the Xtractor switch and
   Xtractor 2 until phase 10) and a DVDKey32 probe on a COM port that isn't a kit's (until phase 10:
   through a kit's PL2303, the CK3i's, it works now). Same window,
   nothing that pretends to work. Via Ports Only is unchecked: the original checks it when the registry has
   no `ViaPortsOnly` yet and unchecks it when its port scan finds no VIA port ("No VIA ports were found!"),
   which is where a browser, with no PC ports, always is.
6. **Storage**: registry settings (`HKCU\JungleFlasher`) go to localStorage under the same value
   names; the key database (`HKCU\JF_KeyDB`) to IndexedDB with the same records, moving to and from
   desktop JungleFlasher through its CSV export/import (same header and format). (Phase 8: the database
   `JungleFlasherWeb-KeyDB`, one store keyed by the registry path; it is loaded into memory at startup, so
   the registry calls stay synchronous, and the keys changed while code runs are written in one transaction
   when it yields. The first start moves what an earlier version left in localStorage. Where IndexedDB is
   missing or refuses, it stays in localStorage. Two tabs each keep their own copy.) The working folder is a
   directory picked with the File System Access API, its handle kept in IndexedDB (the browser asks for
   permission again after a restart); job folders, dumps, `.bin` files and `jf.log` are written there,
   byte for byte as desktop JungleFlasher writes them.
   Without a working folder the original's Open and Save dialogs are the browser's file pickers, which
   it opens only within a few seconds of a click or key press. A dialog the code reaches later (the
   files LO83info or DVDKey32 saves, at the end of a long operation) first shows a box, "Click OK to
   choose where to save Dummy.bin." (Save As) or "Click OK to choose the file to open: ..." (Open), and
   the picker opens from its click; Cancel is the dialog's Cancel (`app/files.ts`, 2026-12-12, after the
   user met Chrome's "Must be handling a user gesture" error). Chromium refuses a picker with
   `SecurityError` in older versions and `NotAllowedError` ("User activation required.") in later ones and
   Edge; both get the box. The original logs nothing when a Save dialog is cancelled (its 29 dialogs only
   test for OK); here, at the user's request (2026-12-12), a save that doesn't happen is logged: "Save
   cancelled: Key.bin not saved." for a Cancel at the box or in the picker, and "Save failed: Key.bin not
   saved, the browser refused the file picker (NotAllowedError)." or "..., this browser has no file
   picker." otherwise. The operation goes on as after the original's Cancel. An Open dialog's Cancel is
   still silent, as in the original. Found in Edge: a `NotAllowedError` escaped the operation and left
   the DVDKey 32 buttons disabled, because their handlers re-enabled them only after a normal return. Now
   they do it in a `finally`, as the MTK Flash 32 handlers already did, and so do the LO-Erase steps
   after a verified key; an operation that ends in an exception also resets the wait cursor
   (`runOperation`).
7. **No firmware images in the app** (the user's decision, 2026-12-12). iXtreme, LT-Plus and stock
   firmware images are never part of the repository, the build, the tests or anything the app downloads:
   the user supplies them. The app recognises them by hash, as the original does:
   `ReportGenuineFirmware`'s table (about 90 genuine, iXtreme, LT and 0800 images), the expected hash of
   each file the auto-load steps look for (`AutoLoadLtPlusTarget`, `AutoLoadLtPlusFirmware`,
   `AutoLoadStockFirmware`), and the Slim sector hashes. These are MD5s, the only hashes the original
   has; a SHA-256 table could be added later only by hashing the images themselves. The auto-load steps
   look in the firmware folder (decision 10), first for the original's file name
   (`LTPlus-benq-v1.1.bin`, `orig79-4e10.bin`, ...), then for any file there whose hash matches, so a
   renamed copy still works. What the app does carry is JungleFlasher's own data tables, some of them
   short pieces taken from firmware (the 256-byte signatures it identifies images by, the INQUIRY and
   IDENTIFY templates, the 276-byte spoof blocks, the Hitachi RAM code it uploads to read and flash).
   The original can't work without them, and neither can the port.
8. **Dropped, with nothing in their place**: the port I/O kernel driver and PCI scan, the single-instance
   mutex and its `EasyToFind*` hand-off boxes, Explorer verbs (`RegisterBinFileVerbs`), window position in the
   registry. Notepad, which the log and the key database opened in, was dropped at first (a browser window of
   the app's own showed the text); it is the desktop's Notepad now (decision 12).
9. **No Welcome splash** (the user's decision, 2026-12-12). The original shows its Welcome form (a title,
   a support link and the logo, closing itself after 4 s) at startup when there are no command-line
   arguments, which a browser never has. JungleFlasherWeb neither generates nor ports the form, its
   images or its timer (the only Timer in the original), and `Form1_Load` goes straight to the job
   folder.
10. **The Options tab and the firmware folder** (the user's decision, 2026-12-14). JungleFlasher reads its
   firmware images from the `firmware` folder next to JungleFlasher.exe: the LT-Plus and stock images
   `AutoLoadLtPlusTarget`, `AutoLoadLtPlusFirmware` and `AutoLoadStockFirmware` load, and the folder Load LT-Plus
   (`OpenLtPlusFirmwareFile`) and MTK Flash 32's write dialog (`LoadFirmwareFileForWrite`) open in. A page has no
   such folder, and the working folder's `firmware` folder, used until then, moves with each job. So:
   - **The firmware folder**, a setting of its own: picked once, kept as the Backup Dir is (the path text in the
     registry under `FirmwareFolder`, a name JungleFlasher doesn't use, and the browser's handle in IndexedDB).
     All five places use it; unset, they use the working folder's `firmware` folder as before. The file is found
     by its name in any case (as a Windows path is), then by MD5 (`findLtPlusFile`), and its MD5 is checked as
     the original checks it.
   - **Set Firmware Folder** (`dialogs/firmwareFolder.ts`): Ctrl+F5's dialog (WorkingFolder.h) with its own
     caption. `Form1_Load` shows it first, right after the log's session header and before the adapter's box
     and the job name, when no firmware folder is set, and again when the browser wants access to the kept one
     after a restart (the OK click lets it ask). A browser without the folder picker isn't asked. Its log lines
     ("Firmware folder set as '...'", "... can't be read.", "Firmware folder cleared.") are the web version's.
   - **The Options tab**, mainTabControl's last tab: the only screen not from JungleFlasher, so its design is
     written by hand (`app/optionsTab.ts`) in the generated designs' shape and added to Form1's, its buttons and
     check boxes `FlatStyle::System` as on JungleFlasher's tabs. It shows the firmware folder (Firmware Dir)
     and the Backup Dir (its button is Ctrl+F5), and the registry settings JungleFlasher reads
     but has no control for, which a desktop user set with regedit: `WriteKey` (the Target menu's Write Key),
     `NoKeepDB` (no key database), `DoCom` (look for kits at startup; read at startup only) and `Delay79` (the
     79 Unlock's pause, in mS). Not on it: values with a control elsewhere (AdvView, HitRev, HitTran, Delay32,
     HalfTrayDelay, OnlyDummy, Xswitch, DoDevID, the CK3 Pro's CK3CP_*), the key database's records and the
     session's state (LastFile, JobName, WorkingDir), what a browser can't do (PermPortIO, ViaPortsOnly,
     ScsiPorts, DoIO, DoDrives, DoUSBOnly, HitAPi, NoOpen; Nforce590, whose LO83info branch isn't ported), and
     what the original reads but never uses (HackerMode, NetBook).
11. **No automatic reloads; a reload button** (the user's decision, 2026-12-14). Vite's dev server reloads the page
   when the code changes, and a reload in the middle of a drive operation stops it. Under `npm run dev`:
   - `tools/reloadNotice.ts` turns Vite's hot updates off (`server.hmr: false`), so a change neither reloads
     the page nor swaps its code (stylesheets included), and sends the page `jf:code-changed` when a file it has
     loaded (a module in the client's module graph, or index.html) changes or is deleted. The build and
     Vitest's own server are as before.
   - `src/dev/reload.ts` (main.ts loads it only under the dev server) shows the **reload button** then:
     a small Luna push button with a green refresh arrow over the main window's top right corner, right of
     its tabs and centred between the caption and the tab pane's top edge (`Form.showReloadButton`,
     `.jf-reload-button` in theme.css; not a control, so the designs, tab order and event handling don't see
     it). Its tooltip is "New update available, click to reload the page". Clicking it reloads the
     page, unless an operation (`runOperation`) is running or queued: then a box says so and nothing happens.
   - Vite's client still reloads by itself in two cases: a `full-reload` message (it sends one when
     tsconfig.json changes) and its connection coming back after the dev server restarts. It awaits its
     listeners before either, so reload.ts's listeners for `vite:beforeFullReload` and `vite:ws:disconnect`
     show the button and never return; the second's tooltip says the dev server stopped. This leans on how
     Vite 8's client handles its messages (one at a time, listeners awaited), checked against a dev server
     stopped and started again; a Vite upgrade should be checked the same way.
12. **A Windows XP desktop** (the user's request, 2026-12-16): the windows sit on a desktop with icons and a
   taskbar, and the log opens in a Notepad of the web version's own. JungleFlasherWeb's own, like the Options
   tab: nothing of it is generated, and none of it changes JungleFlasher's windows, texts or behaviour. Drawn in
   CSS and SVG of its own (`src/shell/shell.css`, `src/shell/icons.ts`): no artwork of Windows' (the Bliss
   wallpaper, the flag on the Start button, its icons, its sounds); the desktop is the theme's plain XP blue.
   - **Windows** (`forms/windows.ts`, `forms/form.ts`): every shown form is a window on the desktop. A framed one
     moves by its caption (kept on the desktop), and its minimize box sends it to the taskbar (JungleFlasher's
     has one; its maximize box is disabled, as its design says). A sizable one (Notepad; also Load RGH Exports,
     whose design leaves its border sizable) resizes from its edges, and maximizes from its maximize box or a
     double-click on its caption. Clicking a window brings it to the front with an active caption; the others
     draw Luna's inactive caption. Owned windows stay above their owner and are hidden with it.
   - **Modal windows** disable only the windows of their own program (`WindowTask`), as WinForms' modal loop
     disables its thread's: a JungleFlasher message box disables JungleFlasher's windows, not Notepad or the
     taskbar. Clicking a disabled window brings up its modal window, flashing its caption. Until this decision a
     dialog was a `<dialog>` opened with `showModal()`, which disables the whole page. Escape clicks a form's
     CancelButton and Tab goes round a window's controls, which the `<dialog>` had done.
   - **The taskbar** (`shell/taskbar.ts`): the Start button, a button for each window that shows in the taskbar
     (`ShowInTaskbar`, from the designs: JungleFlasher's dialogs have one, as WinForms gave them, except Load
     DVDKey Extracts and Load RGH Exports; message boxes have none), in the order they opened, and the clock.
     A button activates its window, or minimizes it when it is the active one.
   - **The Start menu**: the programs on the left (JungleFlasherWeb, Notepad), places on the right (Session
     Log: the log, as a double-click on it; Drive Flashing Guide: the page the original's wiki links open).
     **The desktop's icons**: JungleFlasherWeb, Notepad and Drive Flashing Guide; a double-click opens one. The
     key database has nothing on the desktop or in the Start menu: it stays in JungleFlasher's window (the
     user, 2026-12-16).
   - **Notepad** (`shell/notepad.ts`): where JungleFlasher started notepad.exe and set its caption and text
     (`logTextBox_DoubleClick`, "JungleFlasherEx log - " and the job name; `ShowKeyDatabaseInNotepad`,
     "JungleFlasherEx Key Database"), the desktop's Notepad opens with that caption and text, unmodified. It is a
     program of its own: File (New, Open..., Save, Save As..., Exit, through the browser's file pickers), Edit
     (Undo, Cut, Copy, Paste, Delete, Select All, Time/Date) and Format's Word Wrap; it asks to save changed text
     before it closes. It reads a file as Notepad does (a byte order mark, else UTF-8 if valid, else ANSI) and
     saves ANSI, or UTF-8 with a byte order mark when ANSI can't hold the text. It needed a menu bar
     (`MainMenu`, `Form.Menu`) and TextBox's `Modified`, `AcceptsTab`, `SelectedText` and editing commands.
   - **JungleFlasher can't be closed**: its window closes with the page, as before, and its close box does
     nothing. Closing it and starting it again from the Start menu would need Form1 to let go of the adapter, the
     kits and the backend's attach and detach events, which it never had to; its icon and Start menu line bring
     its window to the front instead.
   - The page is at least 688 x 638 (JungleFlasher's window over the 30 px taskbar); a smaller one scrolls.
     Keys the browser keeps can't be had: Alt+Tab, the Windows key, Ctrl+Esc, and Notepad's Ctrl+N.

## Architecture

```
 UI (src/forms runtime + src/generated layouts)
   |   control events -> async handlers, one operation at a time
 app/ (Form1's state and methods, by tab)   dialogs/   storage/   firmware/   crypto/
   |
 app/phat.ts, later one module per vendor  (vendor intro/outro, SPI and parallel flash, keys: Form1's
   |                                         own methods, as in the original, not a separate layer)
   |
 ata/ata.ts  (ata.cpp: ReadReg8/16, WriteReg8/16, WaitReg, AtaCommand, PIO in/out, ATAPI packet,
   |          and its USB device layer: UsbReadReg8/16, UsbWriteReg8/16, UsbTransfer)
 usb/libusb.ts  (libusb 0.1's usb_open, usb_bulk_write, usb_bulk_read, ... over WebUSB: timeouts, the
   |             request/reply lock withUsbLock, handles sharing one device)
 usb/device.ts  UsbBackend, one of:
   |-- WebUSB      (navigator.usb, VID 11D4, PID 8333 / 8337, interface 0, bulk EP 1 OUT / 0x81 IN)
   |-- usb/sim     (a simulated adapter with simulated drives, for tests and ?mock=)
   `-- node-usb    (phase 3: the `usb` package's WebUSB in Node, for npm run test:hw on real hardware)

 app/kits.ts (phase 3: the CK3i and CK3 Pro, JungleFlasher's kit functions)
   |
 usb/pl2303.ts  (a PL2303 over the same UsbBackend: its registers, GPIO and serial line; the kits are
                 PL2303s under Xecuter's IDs 11D4:8339 and 11D4:832E)
```

Form1 is one class split over several modules: `app/form1.ts` declares it, and `app/ports.ts`,
`app/drives.ts` (and each later tab's module) add their methods to it by module augmentation
(`declare module './form1' { interface Form1 { ... } }`, then `Form1.prototype.X = async function`), so a
ported method keeps `this.` and reads like its source. `app/index.ts` imports them all; use Form1 from
there.

Drive operations run one at a time through `Form1.runOperation`, a queue, as the desktop's blocking UI
thread ran them: a handler that starts one (a Refresh button, the port combo box, an attach) queues it.
Code inside an operation calls the methods directly and never awaits `runOperation`. The original's
`Application::DoEvents()` is `await Application.DoEvents()` (forms/core.ts), which lets the page repaint;
`Sleep` and `timeGetTime` are in `src/time.ts`.

### The X360USB PRO's protocol (from `ata.cpp` and `Form1.cpp`)

Every exchange is one bulk OUT packet of at most 64 bytes on endpoint 1, then (usually) one bulk IN reply
on endpoint 0x81. The first byte is the command; replies echo it.

| Request | Bytes out | Reply | Notes |
|---|---|---|---|
| Version | `00` | 4 bytes, version in `[2].[3]` | `ReadX360UsbProVersion` |
| Command | `01`,`02`,`05`-`09`,`A8`,`FD`,`FE` | 1 byte echo | `SendX360UsbCommand`; `02` after open |
| Write register | `10+reg`, lo, hi | 1 byte echo | `UsbWriteReg8/16`; reg 0-7 = data, features, count, LBA low/mid/high, device, command |
| Read register | `20+reg` | 3 bytes: echo, lo, hi | `UsbReadReg8/16`; reg 7 = status |
| Read block | `40`, len | len bytes, no header | `UsbReadBlock`; `PioDataIn` reads 64 at a time |
| Write block | `41`, len, data | 2 bytes | `UsbWriteBlock`; `PioDataOut` writes 56 at a time |
| Phat vendor bytes write | `51`, ready, 0, len, addr lo, hi, data | 6 bytes, `[0]=51`, `[2]=ready` | `UsbWritePhatVendorBytes` |
| Phat SPI exec | `52`, ready, 0, tx lo, hi, rx lo, hi | 7 bytes | `UsbExecPhatSpiCommand` |
| Phat page read | `53` (`'S'`), ready, 0, 0, 0, 0 | 286 bytes: 5 packets (4 x 64 + 30), each a 6-byte header with `ready` at +2, then 58/58/58/58/24 data bytes | `UsbReadPhatSpiPage` |
| Phat page write | `54` (`'T'`), ready, `02`, bank, page, `00`, 256 data | 2 bytes, `'T'`, ready | `UsbWritePhatSpiPage` |
| Phat key block | `93`, as `'S'` | 286 bytes | `UsbReadPhatKeyBlock` |
| Slim (DG-16D4S) | `71` write, `72` exec, `73` read, `74` write, `94` key block | as Phat | `Usb*Slim*` |
| Slim2 (DG-16D5S) | `81` write, `82` exec, `85` read, `87` write | as Phat | `Usb*Slim2*` |

The vendor-packet functions re-send up to 8 times; their timeouts are 1-10 s. `ready` is the drive's
vendor-mode status: 0x72 for a Lite-On, 0x73 for a BenQ, which uses the same Phat packets (phase 5).
Samsung's parallel flash has two packets of its own, `55` and `56` (phase 6). Register 8 is written
once, by the Phat outro (probably the adapter's device control register). Hitachi needs no adapter
packets beyond registers and blocks (phase 7).

Command `02` takes the drive for register access (`OpenX360UsbPro` sends it, as does choosing Port I/O
on the Hitachi tab); `01`, then `05` and `07`, release it to the PC (`isUsbProReleased`), which
JungleFlasher does for WinAPI mode on the Hitachi tab and `01` on exit. This version has no WinAPI
mode, so it sends `02` on open and `01` only as the page closes (`Form1_Closing`, on `pagehide`, best
effort: a closing page can't wait for the reply).

Register numbers below 10 go to the adapter; JungleFlasher's other numbers are PC I/O ports, which this
version doesn't have. In the I/O port lists an adapter is `0x0000` (`channelList` descriptions
`TX-360USB-Pro`, `TX-360USB-Bad-Ass`).

WebUSB differences to handle in `usb/`: transfers have no timeout (race them against JungleFlasher's
2-15 s and reset the device on expiry, so no late reply is read as the next one's); reads ask for a
multiple of the 64-byte packet size and then check the length JungleFlasher checks; attach and detach
come from `navigator.usb` `connect`/`disconnect` events (the original's `WM_DEVICECHANGE`), and a device
is offered only after the user has picked it once in the browser's chooser (`requestDevice`), which needs a
click: the port group's X360USB picture becomes that button.

## Phase 0: scaffold

Done (2026-12-12). What was built:

- `package.json` (TypeScript 6.0, Vite 8.4, Vitest 5.1, ESLint 10 with typescript-eslint, Prettier 3),
  `tsconfig.json` (the app) and `tsconfig.node.json` (tools, tests, config), `index.html`, `src/main.ts`.
  Node 22.18 or later: the tools are TypeScript run by Node directly (its type stripping), so they import
  each other with `.ts` and use only erasable syntax.
- `tools/gen.ts` (`npm run gen`) reads the decompilation's `src/JungleFlasher` (`../JungleFlasherDecomp`,
  or `JF_DECOMP`; Windows-1252; the Managed C++ of its `master` branch, since 2026-12-12: before, the
  C++/CLI of its `vs2010` branch, from which it generated the same designs) and writes:
  - `src/generated/ui/<Form>.ts` for each of the 11 forms (`tools/designer.ts`): every component of
    `InitializeComponent` with its type, constructor arguments, properties in order, child controls in
    `Controls->Add` order (the first added is on top, so the DOM order will be reversed), `AddRange`
    collections, event hookups and calls (`SetToolTip`), as `as const satisfies FormDesign`
    (`src/forms/design.ts`), so `Form1.components.mtkWriteFlashButton.type` is `'Button'` to the
    compiler. Every statement must be one it knows, every reference must resolve and every control
    must have one parent, or it fails. 476 components; Form1 has 348.
  - `src/generated/res/<Form>/`: the 22 images and icons the designs load from the `.resx`
    (`tools/resx.ts`). All are stored as raw files (PNG, BMP, ICO), so nothing .NET-serialized needs
    unwrapping. The design modules import them, so Vite bundles them (not `public/assets/` as first
    planned).
  - `npm run gen:check` writes nothing and fails if `src/generated` is out of date.
  - `gen-data` (the `.inc` tables) waits for the phase that first needs them (2 or 3).
- `src/forms/window.ts` and `theme.css`: a window frame, caption and client area; `src/main.ts` shows
  Form1's empty 682 x 576 window with its icon. The caption is `JungleFlasherWeb 0.1.0`
  (`src/app/title.ts`), pending open question 1.
- Tests (35): the parser and the `.resx` reader on samples, and the committed designs (references
  resolve, the ten forms, Form1's window and tabs, component types). `npm test`, `npm run
  typecheck`, `npm run lint`, `npm run format:check` and `npm run gen:check` pass; `npm run build`
  builds.

## Phase 1: the UI

1. **The forms runtime** (`src/forms`): the 16 component types the ten forms use (Label 163,
   Button 74, MenuItem 54, TextBox 43, GroupBox 26, RadioButton 21, TabPage 14, PictureBox 12,
   CheckBox 13, ContextMenu 8, ComboBox 6, ToolTip 5, TabControl 5, LinkLabel 3, ListBox 2, DataGrid 1
   with its DataSet/DataTable columns),
   each a DOM element positioned in its parent's client area, with the WinForms properties and events
   JungleFlasher uses (`Click`, `CheckedChanged`, `SelectedIndexChanged`, `TextChanged`, `DoubleClick`,
   `KeyDown`, `KeyPress`, `DragEnter`/`DragDrop`, `LinkClicked`, `MouseDown`), radio groups by container,
   tab order, `Cursor` (wait cursor during operations).
   `MessageBox.show(text, caption, buttons, icon)` returns a promise of the `DialogResult`, drawn as the
   Windows dialog, centred on the window (the original's CBT hook did that).
2. **Form1**, generated: the four main tabs (FirmwareTool 32, DVDKey 32, MTK Flash 32, Hitachi
   GDR3120), the Source/Target tab controls and their advanced versions (Source, Inquiry, Identify, Drive
   Serial; switched by Advanced View), the log, the seven context menus, the tooltips, the pictures
   (X360USB found/missing, verified/not found).
3. **The nine dialogs**, generated: Set Working Folder (386 x 94), Enter Job Name
   (242 x 88), Job History (298 x 216), Manual Spoof / `FreeKey` (498 x 352), Update Serial Info /
   `FixSerial` (418 x 240), Key DataBase Viewer (554 x 520), Load DVDKey Extracts / `DumpFile`
   (506 x 240), Load RGH Exports / `KeyCR` (504 x 166), Barcode Search (322 x 184).
4. **Behaviour that needs no drive**: `Form1_Load` and `SaveSettingsAndSessionLog` (settings), the working folder and job name, `advancedViewCheckBox_CheckedChanged`, opening and
   dropping files into Source and Target (the file reading only; parsing is phase 4), the log's double
   click, `Form1_KeyDown`'s shortcuts, the link labels (to the ConsoleMods guide), disabling what a
   browser can't do (decision 5), the browser API check at startup.
5. **Fidelity check** (optional extra: the user's decision, 2026-12-14, is that the UI is close enough as it
   is): screenshots of each tab and dialog of the original, taken in the decompilation's XP VM or a spare PC
   (with the user's go-ahead), compared side by side with the app at 100% zoom; differences fixed in the
   generator or the theme.

Done when: every tab, sub-tab, menu and dialog of the original is there, in place, with its texts;
settings survive a reload. (The screenshots matching apart from the theme's rendering is step 5's, optional.)

**Status: done (2026-12-12); step 5 is an optional extra (2026-12-14).** What was built:

- `src/forms`, the runtime. `Control` (control.ts) has WinForms' semantics:
  - Enabled and Visible read through the parents.
  - Font, BackColor and ForeColor are ambient.
  - Changed events fire whenever a value changes, whoever changes it.
  - Z-order follows `Controls.Add` order, and DOM order follows TabIndex, so the browser's Tab key
    keeps WinForms' tab order.
  - Every control is an opaque rectangle in its BackColor, so it hides the siblings under it: the
    Target tab control hides the advanced one, as in Windows.
- The controls:
  - buttons.ts: Button, CheckBox and RadioButton. Radio buttons are grouped by container, and
    CheckedChanged events come in .NET's order.
  - text.ts: Label, LinkLabel and TextBox. A multiline box's Text ends its lines in "\r\n".
  - containers.ts: GroupBox, PictureBox, TabControl and TabPage.
  - lists.ts: ListBox and ComboBox.
  - menus.ts: ContextMenu and MenuItem, drawn as XP's flat menus. A right-click goes up to the nearest
    control with a menu, as WM_CONTEXTMENU does.
  - components.ts: ToolTip.
  - data.ts: DataGrid, drawn only; its behaviour is phase 8's.
- The rest of the runtime:
  - form.ts: the window and modal dialogs (`<dialog>`), with AcceptButton, CancelButton, KeyPreview,
    Enter and Leave, and drops going to the nearest control with AllowDrop.
  - messagebox.ts: `await MessageBox.Show(...)` in XP's layout, with icons drawn for this app.
  - build.ts: builds a form from its design. `class Form1 extends FormOf(design)` gives a typed field
    per component and hooks events to methods by name; a handler not yet ported logs "not ported yet".
  - theme.css: Luna. FlatStyle Standard controls are drawn classic, as .NET 1.1 drew them.
- `src/app/form1.ts`:
  - Form1_Load: the settings, the session header and the job folder.
  - SaveSettingsAndSessionLog, and Form1_Closing and Form1_Closed on `pagehide`.
  - advancedViewCheckBox_CheckedChanged and UpdateTransferMethodOptions.
  - Form1_KeyDown: Ctrl+F5 (working folder), Ctrl+F6, Ctrl+F7 (new session), Ctrl+F8 and
    Ctrl+Shift+F12.
  - The three link labels, and logTextBox_DoubleClick (the log in a window of its own, in place of
    Notepad; the desktop's Notepad since decision 12).
  - Opening and dropping files into Source and Target. Files are read; LoadFirmwareFile's parsing is
    phase 4.
  - `disableWhatABrowserCantDo` (decision 5), keeping the original's tooltips.
- `src/dialogs`: all nine. WorkingFolder (the folder picker) and ProjectName work; the other seven
  are drawn, and their behaviour is phase 8's. `?dialog=FreeKey` (any form name) opens one over the
  main window, for checking how it looks.
- `src/storage`:
  - registry.ts: HKCU\JungleFlasher in localStorage. Value names are case-insensitive as in the
    registry (the original reads IOPort and writes ioport).
  - folders.ts: the working folder's handle in IndexedDB, job folders, jf.log and Windows-1252 text.
- A startup check names what the browser lacks (WebUSB, File System Access, IndexedDB).
- Tests (68), using happy-dom for the DOM:
  - the runtime's semantics;
  - all ten forms, built from their designs;
  - Form1's views, settings and browser limits;
  - the registry, and the log's date format and encoding.

Differences from the original, all forced by the browser (the one chosen difference, no Welcome
splash, is decision 9):

- The session log is written to jf.log as the session goes, with the same bytes the original appends
  at the end, because a page can't write files as it closes. Without a working folder the original
  asked on exit where to save the log (SaveFileDialog); a closing page can't, so the log isn't kept.
- The working folder is a folder handle the browser keeps, and paths show as folder names
  (`JF\job1`). After a restart, the browser asks for permission again when the job name dialog's OK or
  Cancel is clicked. Set Working Folder's path box is read-only, because a typed path can't be opened;
  Delete clears it.
- Ctrl+F4 closes the browser tab before the page sees it, but Load LT-Plus is also on the Target menu.
- The log header names the running program (`APP_TITLE`), as the caption does.
- Not ported, because a browser has no such things: the "This is a 32 bit process running on ..." and
  port I/O driver log lines, the CPU and screen checks, and the window's position.

**Step 5, the fidelity check, is an optional extra** (the user, 2026-12-14: the UI looks good enough as it
is). Taking it further needs JungleFlasher running in the XP VM, with the user's go-ahead, to take
screenshots of each tab and dialog.

Step 5 started (2026-12-14) with the user's screenshot of the original's Hitachi GDR3120 tab on XP (16-bit
colour), compared pixel for pixel with the app in headless Chrome at 100%:

- Fixed in theme.css:
  - Themed radio buttons are Luna's 13 x 13 bitmaps, read from the screenshot (all 18 radio buttons on it agree,
    state by state). The dot was drawn off-centre, 1 px high, and a disabled radio was white inside; XP's is
    transparent.
  - The check mark is Luna's, 7 x 7 pixels, not a thin anti-aliased stroke.
  - Disabled text on themed buttons, check boxes and radio buttons is Luna's #A1A192, not GrayText
    (#ACA899, which classic controls keep).
  - Classic (FlatStyle Standard) check boxes and radio buttons no longer take the themed hover ring.
- Still different on that tab:
  - The tabs are 3 to 7 px wider each (so the strip ends 13 px further right), and they share a border where
    XP leaves a 1 px gap between them.
  - The combo box's drop button is 17 px wide with a triangle; XP's is 15 px with a chevron.
  - Labels and group box captions sit 1 px higher; check box and radio button texts match.
  - Text is anti-aliased (ClearType), as Chrome draws it; XP's isn't. That's the browser's.
- Not seen yet: Luna's hover and pressed states, and a disabled check box.

## Phase 2: the X360USB PRO, the ATA layer, drive detection

1. `usb/WebUsbX360`: request, open (`selectConfiguration(1)`, `claimInterface(0)`, version, command
   `02`), close, the request lock, timeouts; `connect`/`disconnect` to "XECUTER X360USB PRO attached." /
   "removed." and `EnumerateIoPorts`; the Bad Ass the same way. `DetectX360UsbPro`,
   `OpenX360UsbPro`, `CloseX360UsbPro`, `TransferX360UsbPacket`, `SendX360UsbCommand`,
   `LogX360UsbProVersion` and their Bad Ass twins.
2. `usb/SimX360`: the same interface over a simulated adapter: registers, a simulated ATAPI drive
   (IDENTIFY PACKET DEVICE, INQUIRY, the vendor commands of phase 4), timing knobs and fault injection
   (no reply, short reply, timeouts).
3. `ata/`: `ata.cpp` (`ReadReg8/16`, `WriteReg8/16`, `UsbReadBlock`, `UsbWriteBlock`, `WaitReg`,
   `AtaCommand`, `PioDataIn/Out`, `AtaNonData`, `AtaDataIn/Out`, `AtapiPacket`, `AtapiNonData`,
   `AtapiDataIn/Out`, `InitAtaContext`, the error texts), async, with the X360USB branch only.
4. Ports and detection: `EnumerateIoPorts` (adapters only), `ApplySelectedPort` and the three port
   combo boxes, the USB Only check boxes, `IdentifySelectedDrive`, `DetectAtaHardDisk`, `DetectDriveMake`
   with every probe it sends, in its order (Hitachi key read, Mode B probe, Samsung key read, BenQ,
   Lite-On D4S, D5S, phat), the drive group boxes' labels, Refresh buttons, `SendAtapiDeviceReset`.
   What a probe does once it has found its drive (key verification, the key database, the Verified
   pictures) comes with that vendor's phase.

Done when: with the simulator, and then with a real X360USB PRO and drive, the DVDKey 32 and MTK Flash
32 tabs show the adapter, its version and the drive's vendor, model and firmware as desktop
JungleFlasher does, with the same log lines.

Done on the simulator (2026-12-12). What was built:

- `src/usb/device.ts`: the adapter's IDs, the `UsbDeviceLike` and `UsbBackend` interfaces (WebUSB's
  `USBDevice` and `navigator.usb`, or the simulator), `usbBackend()` and `setUsbBackend()`.
- `src/usb/libusb.ts`: the libusb 0.1 calls the original makes, over WebUSB. Reads ask for a multiple of
  64 bytes and return what arrived; a transfer that outlasts its timeout returns `-116` (ETIMEDOUT) and
  the device is closed, which aborts the transfer, and reopened with its configuration and interface,
  so the next request starts clean (a device that can't be reopened is dead until it is opened again).
  Handles on one device share it (the original opens the adapter from Form1.cpp and from ata.cpp).
  `withUsbLock` holds a request and its reply together.
- `src/ata/ata.ts`: `ata.cpp`'s structures, register access, `WaitReg`, `AtaCommand`, the PIO and ATAPI
  commands and their error texts, and its USB device layer (`UsbReadReg8/16`, `UsbWriteReg8/16`,
  `UsbReadBlock2`, `UsbWriteBlock`, `UsbCommand`, `UsbOpenDevice`, `UsbTransfer`), with the X360USB
  branch only. Its USB transfers use 15 s timeouts, Form1.cpp's 10 s out and 5 s in, as the original.
- `src/usb/sim`: a simulated X360USB PRO and Bad Ass (the packets above, the version, fault injection
  and latency), an ATA register file with a simulated drive (IDENTIFY, INQUIRY with the identity strings
  JungleFlasher checks, the vendor probes `DetectDriveMake` sends) and profiles: `liteon-phat`,
  `liteon-slim`, `liteon-slim2`, `benq`, `samsung`, `hitachi`, `hitachi-79`, `hdd`, `no-drive`. Keys and
  barcodes in it are synthetic. `?mock=<profile>` runs the app on it (`&adapter=badass` or `both`,
  `&granted=0` to start with no adapter allowed, `&version=1.2`); `window.jfSim` reaches it from the
  console.
- `src/app/ports.ts`: Form1.cpp's X360USB functions (detect, open, close, version, transfer, command),
  the device-change part of `WndProc`, `EnumerateIoPorts` (adapters only), `ApplySelectedPort`, the
  three port combo boxes, the Refresh buttons and the button helpers.
- `src/app/drives.ts`: `IdentifySelectedDrive`, `DetectAtaHardDisk`, `SendAtapiDeviceReset` and
  `DetectDriveMake` with its seven probes in the original's order and with its timeouts.
- `Form1_Load` detects the adapters, logs their versions and fills the port list as the original does;
  `Form1_Closing` sends `01`; Ctrl+F7's new session re-reads the drive.
- `forms`: `Application.DoEvents()`; ComboBox's `Items.Clear` and `RemoveAt` no longer raise
  SelectedIndexChanged, and selecting one of two items with the same text selects that one, as in
  WinForms.
- Tests (215): golden packet sequences for the ATA layer, the shim's timeouts and handles, the
  simulator, and Form1's startup, attach and detach, port selection and every drive profile's labels
  and log lines.

Differences from the original, all forced by the browser:

- WebUSB offers an adapter only after the user has picked it once in the browser's chooser, which only a
  click or a key can open (a page load can't). So when no adapter the page may use is attached (none
  picked yet, or the one picked is unplugged), startup first shows a box of its own ("No X360USB PRO or
  Bad Ass that this page may use is connected. Click OK to choose yours in the browser's list of USB
  devices.", OK and Cancel), and its OK opens the chooser (the user's decision, 2026-12-12). What the user
  picks is then detected and logged as the original does at startup; the original's "No I/O ports were
  found during Enumeration!" box comes only if no adapter was picked. The chooser also opens from the
  X360USB pictures on the DVDKey 32 and MTK Flash 32 tabs (hand cursor; no tooltip, as in the original) and
  from the three Refresh buttons while no port is listed (where the original's do nothing). Once allowed and attached,
  the adapter is found at every start with no box.
- Attach and detach come from `navigator.usb`'s events, not `WM_DEVICECHANGE`; they run `WndProc`'s
  X360USB part. Its drive-letter part (`RefreshCdDvdDriveList`, `ScanForHitachiDrive`) has no browser
  equivalent.
- With every adapter gone the drive labels keep their last text, as the original's do when it has no PC
  port to fall back on.
- Not ported, because nothing in the original calls them: `WriteX360UsbReg16`, `ReadX360UsbReg16`,
  `PrintAtaResult`, `PrintAtaErrorCode`, `UsbReadBlock`, `UsbWriteBlockEmpty`, `GetTime`. Not ported,
  because a browser can't reach them: the PC-port paths of `EnumerateIoPorts` and `ApplySelectedPort`
  (the PCI scan, `UpdatePortIoOption`, the "No VIA ports" boxes), the USB Only, Via Ports Only and
  Non-IDE Ports handlers (decision 5) and the Hitachi Refresh button's WinAPI branch (commands `05`,
  `07`).

Left: **the hardware check**, with the user's X360USB PRO and a drive, read-only: the adapter's
descriptors (configuration 1, interface 0, bulk 0x01/0x81), its version, the drive's labels and log
lines, and the round-trip time of a register read (Risks, "Speed"). Chrome needs the adapter on WinUSB
(Risks, "WinUSB on Windows"). It becomes phase 3's first hardware test.

## Phase 3: the CK3i and CK3 Pro, and automated hardware tests

The goal: JungleFlasher's kit functions for the Xecuter CK3i and CK3 Pro (JungleFlasher's "CK3-CP"),
meaning drive power on, off and cycle and the tray, from the CK3i group box, the kit menu, the CK3 Pro's
LCD and buttons and the flows that power-cycle the drive. With them come hardware tests that run
unattended: the kit power-cycles the drive wherever JungleFlasher would ask the user to. Detection,
vendor mode and read-only flash reads can then run, and repeat, against a real drive from the command
line. It comes before the vendor phases so that each of them can be checked on hardware as it is
written.

### Why WebUSB

Both kits are Prolific PL2303 USB-serial chips under Xecuter's USB IDs, and neither works through Web
Serial on this PC. Found on 2026-12-12 with a CK3i, Xecuter's driver package for it (`ck3iusb.inf`, with
Prolific's SER2PL 2.0.13.132 renamed `ck3iusb.sys` and `ck3iusb64.sys`) and a decompile of
`ck3iusb64.sys` (IDA's names below are from that file):

- **The CK3i** (`11D4:8339`, bcdDevice 0400, class FF). JungleFlasher finds it as a COM port of kind 9
  (`FindCommPorts`) and opens it (`OpenCk3iPort`), but sends it no serial data: power and tray are the
  chip's GPIO pins, set through private IOCTLs of Prolific's driver on the port's handle
  (`PortioWrite54`, `PortioWrite5C`, `PortioWrite0C`, `PortioQuery98`). The decompilation files these
  with the portio driver's IOCTLs, but JungleFlasher calls them only on `ck3iPortHandle`, and the other
  `Portio*` IOCTL functions not at all. Web Serial can't send an IOCTL, so no driver makes the CK3i
  reachable that way.
- **The CK3 Pro** is a hub with two PL2303s. The LCD controller (`11D4:832E`, kind 7) is the port
  JungleFlasher opens (`ConnectCk3cp`: 9600 baud, 8N1, 20 ms timeouts) and sends everything through: the
  LCD lines, the buttons, and the drive commands of `SendCk3cpDriveCommand` (`FE 07 03` power on,
  `FE 06 03` off, `FE 07 04` open, `FE 06 04` close). The other PL2303 (`11D4:832F`, or a kind-4
  `067B:2303` or `11D4:832D` on the hub's port 2: kind 6) is the one picked in `comPortComboBox`;
  JungleFlasher only checks that it is there. The LCD's driver is the same SER2PL binary as the CK3i's:
  the CK3 Pro LCD's catalog (below), which names `ck3cplcd.sys`, holds `ck3iusb.sys`'s hash. No CK3 Pro
  has been attached to this PC.
- **The drivers can't be installed on 64-bit Windows 10.** The CK3i package's catalog (`ck3iusb.cat`,
  Prolific's signature, 2010) is the CK3 Pro LCD's (`ck3cplcd.sys`, `usb\vid_11d4&pid_832e`, XP only).
  It holds the two `.sys` files but no INF at all, so `ck3iusb.inf`, which Xecuter wrote in 2011, isn't
  covered, and `pnputil /add-driver` refuses it: "The hash for the file is not present in the specified
  catalog file". The CK3 Pro's own package presumably fails the same way. Both install on 32-bit XP (the
  decompilation's VM). Zadig's "USB Serial (CDC)" (`usbser`) binds the CK3i (COM11 here) but has no
  GPIO IOCTLs, and a PL2303 isn't a CDC device.

**The route is WinUSB and WebUSB**, as for the adapter. Zadig puts each kit's PL2303 on WinUSB, after
which it is no longer a COM port; desktop JungleFlasher needs Xecuter's driver back, which only XP
allows. The app then sends the requests Prolific's driver would. For the CK3i's IOCTLs these are
(`bRequest` 01, vendor, to the device):

| JungleFlasher | IOCTL | Requests (bmRequestType, bRequest, wValue, wIndex, length) |
|---|---|---|
| `PortioWrite54(h, v)` in `EnableCk3i` (1) and `DisableCk3i` (0): GP1 output enable | `0x222054` | `C0 01 0081 0000`, 1 byte (register 1); then `40 01 0001 r`, r = that byte with bit 0x20 = v |
| `PortioWrite5C(h, v)` in `OpenTrayViaCk3i` (1) and `CloseTrayViaCk3i` (0): GP1 value | `0x22205C` | the same with bit 0x80 |
| `PortioQuery98(h, &v)` in the power and GPIO 0 functions | `0x222098` | `C0 01 8D8D 0000`, 2 bytes; JungleFlasher keeps byte 0 |
| `PortioWrite0C(h, v)` in the same functions | `0x22200C` | `40 01 000D v` (register 0x0D) |

Bits 0x10 and 0x40 of register 1 are GP0's output enable and value (IOCTLs `0x222050`, `0x222058`;
`0x222060` and `0x222064` read 0x40 and 0x80). In register 0x0D, JungleFlasher treats bit 1 as power
(set = off: `PowerOffViaCk3i`) and bit 0 as the one `SetCk3iGpio0` and `ClearCk3iGpio0` change. For the
CK3 Pro's serial port, they are the driver's requests for `CreateFile`, `SetCommState` (9600 8N1) and
`SetCommTimeouts`, plus the bulk data endpoints (PL2303: OUT 0x02, IN 0x83). Both come from the same
decompile, and the endpoints are confirmed from the descriptors.

### 3a. The PL2303 layer and the simulator

- `UsbDeviceLike` gains `controlTransferIn` and `controlTransferOut` (WebUSB's, node-usb's and the
  simulator's).
- `usb/pl2303.ts`: open (`selectConfiguration(1)`, `claimInterface(0)`, then what the driver's open
  sends), register read and write, GP0 and GP1 (register 1) and register 0x0D, and a serial line (line
  coding, control lines, bulk write, bulk read with a timeout). Each request goes through the same
  timeout and lock rules as the adapter's.
- `usb/sim`: a simulated CK3i (the PL2303's registers, EEPROM and string descriptors) and CK3 Pro (its
  9600-baud protocol: LCD text, buttons, drive commands), both wired to the simulated drive. Power off
  makes the drive stop answering, power on resets it (out of vendor mode), and the tray state is the
  drive's. `?mock=<profile>&kit=ck3i` (or `ck3pro`) runs the app with one; `window.jfSim` can press
  the CK3 Pro's buttons.

### 3b. Settle the CK3i on the hardware

Reads first, then the power and tray, with the user present the first time:

1. The driver answers `0x222098` only if it took the chip for type 3 or above. `sub_1C9B8` decides
   that from the descriptors: a 64-byte endpoint 0, then byte 46 of the product string being 'C' or
   byte 50 of the manufacturer string being ' '. Otherwise the IOCTL fails and JungleFlasher builds the
   value it writes from an uninitialised byte. Reading the CK3i's string descriptors shows which case
   desktop JungleFlasher was in.
2. Each open (`IRP_MJ_CREATE`, `sub_1697C` → `sub_12108`) reruns the PL2303 init (`sub_1CFA0`:
   register 0 = 1, register 1 = 0, register 2 = 0x44), unless an EEPROM read finds Prolific's vendor ID
   067B. That read is `sub_1CE64`, through `sub_14978`'s `0404`/`8383` pairs, and a chip with Xecuter's
   ID probably doesn't have 067B. If so, every `OpenCk3iPort` clears register 1 (GP0 and GP1's enables
   and values), and the port must send the same requests at each open, in JungleFlasher's order.
3. Power off and on, and the tray, do what JungleFlasher's buttons say, seen through the X360USB PRO:
   the drive stops answering and comes back, and it reports the tray's state.

**Settled on 2026-12-12** (the user's CK3i on WinUSB, an X360USB PRO, a PLDS DG-16D2S rev 0251 with no
disc; `npm run test:hw` and diagnostics run through node-usb):

1. **The descriptors:** bMaxPacketSize0 64, bcdDevice 0400, manufacturer "Prolific Technology Inc. " (byte
   50 is 0x20), product "XECUTER CK3i" padded with NULs to 30 characters (byte 46 is 0), no serial
   number; interrupt IN 1, bulk OUT 2 and bulk IN 3. So the driver took the chip for type 3 or above and
   answered `0x222098`: desktop JungleFlasher read the real register. `C0 01 8D8D` answers one byte, not
   two (`PortioQuery98` keeps byte 0, so that is enough).
2. **The init at open** can't be seen without Prolific's driver, and the WebUSB route doesn't need it:
   the app sends no init at open (`CK3I_INIT_ON_OPEN = false` in `app/kits.ts`), register 1 keeps GP1's
   output enable from one open to the next, and the tray works with `EnableCk3i`'s one write of it.
3. **Power** is bit 1 of register 0x0D, **whatever bit 0 says**: 2 and 3 have the drive off (every ATA
   register reads 0x80 through the adapter), 0 and 1 on (the ATAPI signature 14 EB, status 00). Bit 0
   showed no effect. So the kit's resting value, 3 (what `DisableCk3i` leaves, and what this CK3i held
   when first read), has the drive off: `EnableCk3i` (0x00) is what switches it on, and closing
   JungleFlasher (or this page) with Kit Functions on switches it off. The drive is identified again
   1.1 to 1.2 s after a short power cycle (25 cycles), but 19.5 s after 5 minutes off and more than 30 s
   after hours off. The first command after power on gets a unit attention (06/29/00).
4. **The tray:** with GP1's output enabled, bit 0x80 set opens it and clear closes it. This drive can't
   report the tray's position (no MECHANISM STATUS or GET EVENT STATUS NOTIFICATION; "medium not
   present" is 3A/00 open or closed), but after each close it reports "becoming ready" (02/04/01) for 3
   to 5 s while it checks for a disc, which only a tray that opened and closed makes. After each tray
   command the first TEST UNIT READY gets 05/81/00. The user is to confirm by eye that the tray moves.

### 3c. The kit functions

Ported from Form1.h, with each kit's log lines and `kitStatusLabel` texts:

- **The kit list.** `FindCommPorts` and `EnumerateComPorts` cover the kits' kinds only (4, 6, 7, 9 from
  their USB IDs; the Xtractors and the Lizard wait for phase 10), along with
  `comPortComboBox_SelectedIndexChanged`, `CheckComPortStatus`, `IsComPortAvailable`,
  `RescanComPortsSilently` (on `navigator.usb` attach and detach), `UpdateComDeviceInfo`,
  `ShowTrayPowerControls`, `kitFunctionsCheckBox_CheckedChanged` and `_EnabledChanged`, and the
  `COMPort` and `Xswitch` settings.
- **The CK3i.** `OpenCk3iPort`, `CloseCk3iPort`, `EnableCk3i`, `DisableCk3i`, `PowerOnViaCk3i`,
  `PowerOffViaCk3i`, `SetCk3iGpio0`, `ClearCk3iGpio0`, `OpenTrayViaCk3i` and `CloseTrayViaCk3i`; the
  six CK3i buttons and the kit menu (`kit*MenuItem_Click`) with the half-tray delay menu.
- **The CK3 Pro.** `ConnectCk3cp` and `DisconnectCk3cp` (its `CK3CP_Cont` and `CK3CP_Back` settings),
  `WriteCk3cpLcdText`, `ReadCk3cpButtons`, `AckCk3cpButtons`, `ShowCk3cpFirmwareVersion`, the backlight
  and contrast functions, `SetCk3cpMode`, `HandleCk3cpMenuButton`, `SendCk3cpDriveCommand`,
  `RestoreCk3cpLcdTitleLater` and `ClearComDeviceStatusLater`. The two threads (`WatchCk3cpButtons`,
  `RefreshCk3cpLcdLoop`) become async loops: a bulk read in place of `WaitCommEvent`.
- **The hooks the flows call.** `PowerOnViaComDevice`, `PowerOffViaComDevice`,
  `PowerCycleViaComDevice`, `DelayedPowerOnViaComDevice`, `DelayedPowerCycleViaComDevice`,
  `OpenTrayViaComDevice`, `CloseTrayViaComDevice`, `HalfTrayViaComDevice` and
  `IsComDevicePowerControlEnabled`, with their Xtractor 2 branch (kind 8) behaving as "no kit" until
  phase 10. The flows that call them (`SendVendorIntroAndDeviceId`, `ScanVendorIntroCodes`,
  `SendIntroDeviceIdSlim`, `SendIntroDeviceIdSlim2`, `SendLiteOnErase`, `ReadPhatKeyFromDrive`) are
  phase 4's and use them from the start.
- **On exit.** `SaveSettingsAndSessionLog`'s `DisconnectCk3cp` and `DisableCk3i` run on `pagehide`,
  best effort, as `01` does for the adapter.

Differences from the original (`app/kits.ts`; the first two decided with the user on 2026-12-12):

- **The browser's chooser.** A kit, like the adapter, is offered only once the user has picked it in
  the browser's list. While `comPortComboBox` lists no kit, clicking it or its Refresh button opens the
  list, filtered on the kits' IDs. At startup, when a kit was selected at the last close (`COMPort` 0
  or more) and none the page may use is attached, a box says so and its OK opens the list.
- **Names.** There are no COM port names: a kit is listed under a short fixed name from its USB ID
  ("CK3i", "CK3 Pro", "CK3 Pro LCD", "PL2303"; a second of a name gets " 2") where the original lists
  `COM11`. `comPortDeviceNameLabel` shows the USB product string. Without the hub's topology, a kind-4
  PL2303 is the CK3 Pro's second port (kind 6) when a CK3 Pro LCD is listed.
- **Queued handlers.** `comPortComboBox_SelectedIndexChanged` and `kitFunctionsCheckBox_CheckedChanged`
  open the CK3i, on the original's UI thread. Here what opens it is queued with `runOperation`, as
  `ioPortComboBox_SelectedIndexChanged` is: run at once, the hardware tests showed it opening the CK3i
  while an operation had it open, each closing the other's handle ("Failed to open com port CK3i").
  `comPortComboBox`'s handler still sets the labels and `kitFunctionsCheckBox.Enabled` at once, since
  `Form1_Load` reads `Enabled` right after setting the selection, and queues the rest of
  `UpdateComDeviceInfo` (on the DVDKey 32 tab); a selection change while that waits joins it.
- **Opens.** `OpenCk3iPort` closes a handle still open before opening (the original leaks it). A timed-out
  request closes the port (`usb/pl2303.ts`), and the next `OpenCk3iPort` opens it again.
- **The CK3 Pro.** Its threads are async loops: the button loop waits with a 200 ms read. A reply read
  from the LCD (firmware version, backlight, contrast) takes a read lock so the loop can't consume it,
  and drops unread bytes first. `ConnectCk3cp` runs at startup only, as in the original, so a CK3 Pro
  picked later is listed but its LCD connects at the next load. The LCD's title is "JungleFlasherWeb" and
  the version. Menu entries that start later phases' operations are comments naming them.
- **Not ported:** the Xtractors' and the Lizard's kinds (2, 3, 8, 20; phase 10), the `XT2` registry
  value, kind 10's modem texts and `EnumerateUsbDevices`. `RescanComPortsSilently`, never called in the
  original, runs when a kit is attached, detached or picked.
- **On exit.** `DisconnectCk3cp` and `DisableCk3i` run from `SaveSettingsAndSessionLog` when the page
  closes, without waiting: a closing page can't. `DisableCk3i` switches the drive off (3b).

### 3d. Automated hardware tests

- **A Node backend** for `UsbBackend` (`tests/hardware/backend.ts`): the `usb` package (node-usb 3.3, a
  rewrite on nusb; a dev dependency, approved by the user on 2026-12-12), whose `usb` export is
  WebUSB-shaped and lists every device with no chooser. On Windows it uses WinUSB, the driver Chrome
  needs, so the devices stay on one driver. Node and a browser can't hold a device at the same time:
  close the page first. A control transfer fails ("invalid state") until the interface is claimed.
- **`npm run test:hw`** (`vitest.hardware.config.ts`, `tests/hardware/**/*.hw.test.ts`) is not part of
  `npm test` and skips cleanly when no adapter is attached. The flow tests run Form1 under happy-dom as
  `tests/app` does, with the node-usb backend in place of the simulator and real time. Logs are kept
  in a folder outside the repository for comparison with desktop JungleFlasher. `JF_HW_DRIVE` names the
  drive connected (a simulator profile name), and the tests check that detection agrees.
- **What runs.** By default, only read-only steps, plus the kit's power and tray. Erase and write
  tests come with the vendor phases, behind `JF_HW_WRITE=1`, and run only when the user asks for that
  run and is present (CLAUDE.md, Safety). Keys are compared by hash and never printed.
- **The first tests:** phase 2's hardware check (descriptors, version, detection labels and log lines,
  register round-trip time); 3b's CK3i checks; a soak run of N kit power cycles, each followed by the
  drive's detection, unattended.

**Built** (`tests/hardware/README.md`): `adapter.hw.test.ts` and `ck3i.hw.test.ts` (read-only),
`kit-power.hw.test.ts` (`JF_HW_KIT=1`: power off and on, then the tray, through Form1's hooks) and
`soak.hw.test.ts` (`JF_HW_SOAK=N` power cycles). `JF_HW_DRIVE` names the drive, `JF_HW_LOGS` the log
folder (default: the temp folder), and `JF_HW_NO_DEVICES=1` is a dry run that must skip everything. A file
skips when its device is absent and fails, saying why, when it is attached but can't be opened. When no
drive is shown and a CK3i holds the drive's power off, the adapter test says so. On 2026-12-12 all 9
tests passed, twice in a row; a register round trip takes 0.2 ms; the soak's 20 cycles took 1.10 to
1.17 s each.

### Done when

- **On the simulator:** every kit function, button, menu item and hook, with the original's log lines
  and status texts; the CK3 Pro's LCD lines and buttons; tests for each.
- **On hardware**, with the user's X360USB PRO, CK3i and a drive: 3b settled, phase 2's hardware check
  passing in `npm run test:hw`, and the soak run passing unattended. Done on 2026-12-12, but for the
  user's look at the tray.
- **The CK3 Pro** on the simulator, and on hardware once one is available.

## Phase 4: Lite-On phat flashing

The goal: detect a Lite-On on the X360USB PRO, read and save its firmware, spoof an iXtreme LT-Plus image
with it, and write that back, with JungleFlasher's prompts, log lines and files. Phat (DG-16D2S) first,
the smallest set; then Slim DG-16D4S, then DG-16D5S (Slim2). **The slims are now phase 11** (the user's
decision, 2026-12-12): parked, with BenQ (phase 5) first. Their plan, 4f and 4g as they were, moved there;
what this section says of the Lite-On code as a whole still holds for them.

**How JungleFlasher's Lite-On code is organised** (what the port keeps):

- The family is chosen by the MTK tab's radio buttons `phatCommandsRadioButton`,
  `slimCommandsRadioButton`, `slim2CommandsRadioButton`, set by detection and by
  `ProbeSpiFlashIdAndModel`; the image's kind by `slotPointers[1]->type` (4 = phat DG-16D2S, 5 =
  DG-16D4S, 6 = LTU, 7 = LTU2).
- Three image slots, `slotData[i].image` (256 KB each) with their metadata in `slotPointers[i]`
  (`AllocateSlotBuffers`): 0 = Source, 1 = Target (what is written), 2 = what is read from the drive.
  The MTK tab writes slot 1 directly; there is no hand-off step.
- The drive's state is its ATA status register: 0x72 means "in vendor mode" (`GetPortStatus`).
- Everything ran on the UI thread with `Sleep`, `Application::DoEvents` and Escape polled with
  `GetAsyncKeyState`. The port is async, with an `AbortController` that Escape triggers.
- The prompts are physical instructions (power-cycle within a second, hold Probe 3 or MPX01, return the
  MRA hack to Normal) and Yes/No safety confirms. They stay, word for word.
- The COM-port kit calls woven into these flows (`PowerOffViaComDevice`, `DelayedPowerCycleViaComDevice`,
  `IsComDevicePowerControlEnabled`, the CK3 Pro LCD lines) are phase 3's and work as in the original:
  with a CK3i or CK3 Pro selected and `kitFunctionsCheckBox` checked, the kit power-cycles the drive;
  otherwise, or with an Xtractor 2 (phase 10), the manual-prompt branch runs. The hardware tests use the
  kit, so each step of this phase can be run on a real drive unattended, writes excepted.
  `CheckDriveLetterConflict` and `RefreshCdDvdDriveList` are dropped.
- `hasBackupFolder` (a working folder is set) gates saving without a dialog and every auto-flash.
  With a working folder picked (File System Access), it behaves the same; without one, saves go through
  `showSaveFilePicker`.

### 4a. Vendor mode and the flash chip (Phat)

`mtkIntroButton_Click` and `SendVendorIntroAndDeviceId` (rebuilt as an async state machine: intro, the
0x72 check, the power-cycle prompt and its retry loop of up to 200 s), `SendPhatVendorIntro`,
`SendVendorIntroForModel`, `GetPortStatus`, the register-level vendor primitives `WritePhatVendorByte`,
`ReadPhatVendorByte`, `ReadPhatVendorDword`, `ExecPhatSpiCommand`, `PeekPhatVendorByte`,
`ReadPhatSpiFlashId`, `ProbeSpiFlashIdAndModel`, `UnprotectPhatSstFlash`, `IdentifyFlashChip` (its table:
14 chips, SST, Winbond, PMC, AMIC, Macronix, Spansion, EON) and the flash chip group box,
`ReadPhatSpiStatus`, `UpdatePhatSpiLockButton`, `mtkOutroButton_Click`, `SendVendorOutro`,
`SendPhatVendorOutro`, `SendVendorOutroForModel`, `DisableMtkFlashButtons`/`EnableMtkFlashButtons`.

### 4b. Read and save

`mtkReadFlashButton_Click`, `ReadDriveFlash`, `ReadFlashByStatus`, `ReadSpiFlashChipForModel`,
`ReadPhatSpiFlashChip` (4 banks x 256 pages, each: vendor bytes `03 bank page 00`, exec, `'S'` read),
`SaveLiteonDump` (`Lite-OFW.bin`, then loaded as Source), "Dumped in N mS".

### 4c. FirmwareTool 32 for Lite-On images

`ReadFirmwareImageFile` (exactly 0x40000 bytes), `LoadFirmwareFile`, `LoadFirmwareBuffer`,
`ParseFirmwareImage`'s Lite-On branches (the 256-byte signatures at 0x14000/0x14100, the key sector and
its scattered key bytes, `keyOffset`, the version markers, the serial block at 0x1FF00, the dummy file
branch), `DecodeLtuKey`/`EncodeLtuKey`, `ShowSourceFirmwareInfo`, `ShowTargetFirmwareInfo`,
`ClearSourceFirmwareInfo`, `ClearTargetFields`, `CheckSourceSerialInfo`, `AutoLoadLtPlusTarget`,
`SpoofTargetFromSource`, `ApplyTargetInfoToImage`, `spoofSourceToTargetButton_Click`,
`SaveTargetFirmware` (`Lite_CFW.bin`), `ReportGenuineFirmware` (its MD5 table; it sets
`is0800FirmwareLoaded`, which the write step reads), `targetKeyTextBox_TextChanged`,
`AddSourceKeyToDatabase` with the key database's minimum (in the registry's shape, `HKCU\JF_KeyDB` through
`storage/registry.ts`; IndexedDB and the rest are phase 8).
Needs MD5, AES-128 (single-block ECB and the CBC wrappers `AesEncryptCbcBlock`/`AesDecryptCbcBlock`)
and the tables from `form1_data.inc`: the phat, slim, LTU and LTU2 signatures, the INQUIRY, IDENTIFY and
Lite-On INQUIRY templates, the LT spoof block, the LTU/LTU2 conversion blocks. `freekey_arrays.inc` is the
Manual Spoof dialog's: it came forward from phase 8 with the dialog (below, "Where it stands").

The LT-Plus images are not part of the app (decision 7): `AutoLoadLtPlusTarget` looks for
`firmware\LTPlus-*.bin` next to JungleFlasher; here it looks in the firmware folder (decision 10), by name and
then by hash, and checks each file's MD5 as the original does.

### 4d. Erase and write (Phat)

`mtkEraseFlashButton_Click`, `EraseDriveFlash`, `EraseFlashByStatus`, `ErasePhatSpiFlashChip` (WREN,
wait for WEL, chip erase, wait for ready), `WaitPhatSpiStatus` (at least 30 s as well as its count:
JungleFlasherEx's fix), `ReportEraseFailure`, the blank check; `mtkWriteFlashButton_Click` (Ctrl+click:
`ForceWriteFirmwareFromFile`, `LoadFirmwareFileForWrite`), `WriteDriveFlash`, `WriteFlashByStatus` (its
checks: an image loaded, spoofed or an 0800 image, SPI not locked, a Lite-On type), `WritePhatSpiFlashChip`
(1024 `'T'` pages), `ReportWriteFailure`, the read-back compare and "Write verified OK !";
`spiLockButton_Click`, `ToggleSpiLock`, `LockPhatSpiStatus`, `UnlockPhatSpiStatus`,
`SendSpiWriteEnableForModel`, `SendPhatSpiWriteEnable`; `AutoFlashLiteOnPhat`.

### 4e. Phat key, dummy and Lite-On Erase (DVDKey 32 and MTK Flash 32)

A stock phat answers the intro with 0x72 only after the MRA hack or a Lite-On Erase, and the erase needs
the drive's key first, so these complete the phat path:
`phatKeyButton_Click`, `RunPhatKeyExtraction`, `ReadPhatKeyFromDrive`, `SendPhatKeyVendorIntro` (status
0x52), `UsbReadPhatKeyBlock`, `VerifyDriveKey`, `VerifyPhatDriveKey` (MODE SELECT/MODE SENSE page 0x3B,
AES), `SaveKeyBin` (`Key.bin`), `ReadAndSaveInquiry` (`Inquiry.bin`), `ReadLiteonSecretInquiry`,
`ReadAndSaveIdentify` (`Identify.bin`), `ReadAndSaveSerialBlock` (`Serial.bin`), `BuildDummyBin`,
`SaveDummyBin` (`Dummy.bin`, loaded as Source), `SaveDummyFromLiteonTarget`, `targetSaveDummyMenuItem`;
`liteOnEraseButton_Click`, `SendLiteOnErase` (its five confirms and the power-cycle window),
`AutoFlashAfterLiteOnErase`; `DisableDvdKeyButtons`/`EnableDvdKeyButtons`, the drive key group box.

### Done when

- With the simulator: each of 4a-4e end to end, including an erase that outlasts the old poll count, a
  failed page, a timeout and Escape, with the original's log lines.
- With desktop JungleFlasher: the same dump through both gives the same parsed fields and the same
  spoofed `Lite_CFW.bin`, byte for byte; the same drive data gives the same `Dummy.bin`, `Key.bin`,
  `Inquiry.bin`, `Identify.bin`, `Serial.bin` (compared by hash).
- On hardware, the user present, per family: identify, intro, flash ID, read twice and compare with a
  desktop JungleFlasher dump; then, on a drive with a verified backup, erase, write, verify.

The original's bugs on this path are listed with the others in "Bugs in the original", below.

### Where it stands (2026-12-12)

**4a to 4e, the phat, are done**, on the simulator and on the user's DG-16D2S with the CK3i
(`tests/hardware/liteon-flash.hw.test.ts`). The slims, which were 4f and 4g, are phase 11 now. Comparing
against desktop JungleFlasher (the second "Done when" item) waits for the XP VM or a spare PC.

- **The modules.** `app/phat.ts` (the vendor primitives and their X360USB packets), `app/mtk.ts` (MTK Flash
  32: intro, outro, flash ID, read, erase, write, the SPI lock, the Lite-On Erase, the auto-flashes),
  `app/dvdkey.ts` (DVD Key 32's phat key and the files it saves), `app/firmware.ts` (FirmwareTool 32: open,
  parse, show, spoof, save), `app/keys.ts` (Verify Key, the drive's serial, the key database's minimum),
  `firmware/` (the slot record, the signatures, the genuine-image hashes, the LT-Plus lookup), `crypto/` (AES,
  MD5), `forms/keyboard.ts` (`GetAsyncKeyState` for Escape and Ctrl) and `generated/data/form1_data.ts` (the
  132 tables of `form1_data.inc`, written by `tools/inc.ts`). The simulator's phat is `usb/sim/phat.ts`,
  `spiflash.ts` and `phatimage.ts`, with the profiles `liteon-phat` (stock), `liteon-phat-ixtreme` and
  `liteon-phat-blank`.
- **Wired with it:** the CK3 Pro's LCD menu entries for the Lite-On Erase, the intro, the intro with device ID
  and the outro (`HandleCk3cpMenuButton`); Ctrl+F3; and, with Do Device ID checked, the flash ID of a drive
  that detection finds in vendor mode.
- **Manual Spoofing, brought forward from phase 8** (the user's request, 2026-12-12):
  `manualSpoofingButton_Click` and the whole Manual Spoof dialog (`dialogs/freeKey.ts`: the typed or loaded key,
  `Key.bin` and `Inquiry.bin`, the drive to spoof as with `freekey_arrays.inc`'s strings, the Lite-On barcode
  and H/W revision). Not ported: `HandleDriveKeyMouseEvent`, which no event calls. The original's quirks stay:
  an LT-Plus phat Target still gets the INQUIRY compare after "Target is LT - ID strings not copied to
  Target" (only the type 5 test has the `else`); a Key.bin of the wrong size clears `ok0` without updating the
  OK button.
- **Not ported, no callers:** `ScanVendorIntroCodes`, `TryPhatKeyExtraction`. **Later phases:**
  `DumpDrive_Click` (8), and the Samsung, BenQ, Hitachi and Kreon branches of the parser and of the MTK
  flows, each marked in the code with its phase. The rest of DVDKey 32 came next (phase 9, below).
- **The user's decisions** (2026-12-12): the original's bugs 1 and 2 stay (open question 4). The hardware
  test checks nothing against the drive before the first flash: the drive was one picked up for testing,
  its contents unknown. A 0251 Target gets no serial ("Target rev is LT 02510C, serial info not copied"):
  every DG-16D2S 0251 has the same serial, which is how they were made.

**On the hardware** (PLDS DG-16D2S with stock 7485, its flash a Winbond W25P20, `EF 11`; the X360USB PRO and
the CK3i): the user's stock dump spoofed into LT-Plus 3.0 (0251), the Lite-On Erase, the write (21 s, "Write
verified OK !"), the outro (the drive identifies as `DG-16D2S 0251`) and Verify Key ("Key has been tested and
verified"). Then the same with Manual Spoofing (the user's request): the LT-Plus Target alone, a random key
typed into the dialog (a valid key in the app's terms, not a console's), the Lite-On Erase, write, outro, and
Verify Key with that key. Measured on the way:

- **The Lite-On Erase's own wait failed** ("Device Intro failed!"): status 0x90 after the command, no 0x72
  in its 10 s, and the drive stayed busy (0x80) until its power was cycled again. The likely reason: the
  kit's power cut, 250 ms after the command (`DelayedPowerCycleViaComDevice`, timed as in the original), came
  before the stock firmware had erased itself; the drive booted again, the loop's 2E/80 (the erase's own
  bytes) set it erasing, and it hung with no power cycle left. A 2 s power cycle then brought it up in vendor
  mode: 2E/80 answered 0x80 for about 2.7 s, then 0x72. The kit's 500 ms cycle does reset the drive (from
  vendor mode: status 0 and error 1 about 0.4 s after the power returns). The port keeps the original's
  timing; the original's way on is a second Lite-On Erase or the Intro button, and the hardware test does
  the same.
- **The flash ID reads FFFF in the vendor mode that 2E/80 enters**, until an outro and the normal intro
  (2A). The erase loop sends exactly that after 0x72 (outro, 250 ms, intro, flash ID); the Intro button
  alone doesn't, so after an interrupted erase the user's way is Outro, then Intro.
- **From LT-Plus 3.0 the Lite-On Erase worked at the first attempt**: status 0x90 after the command, 0x72
  about 4 s later in its loop, then the outro, intro and flash ID (6.2 s in all). So the erase's own wait works
  with the kit; what failed from stock was that firmware's timing.
- **LT-Plus 3.0 refuses the vendor intro**: the Intro button got 0x51 through the original's whole re-send
  loop (the kit's power cycle, then 200 s of intros), as the original's loop would. An LT-Plus phat goes into
  vendor mode by the Lite-On Erase, like a stock one. The Write after it (a test harness fault, since fixed:
  a step that timed out didn't stop the later ones) read "Invalid Status 0x51" and stopped before its erase,
  as the original does.
- **A Lite-On Erase on a drive already in vendor mode** reads 0x72 right after the command, skips its loop
  and identifies an uninitialised flash ID ("Unknown type"): the original's behaviour, kept.
- The simulated phat models none of these (it answers 0x72 as soon as the erase's power cycle ends). Worth
  adding to it before the slims' erase paths, which use the same loop.

## Phase 5: BenQ VAD6038

BenQ and Samsung are MediaTek drives, flashed on the MTK Flash 32 tab like the phat Lite-On, and they
reuse phase 4a's phat vendor primitives and packets. BenQ answers the vendor intro with status **0x73**
and has an **SPI** flash; it is the closest to the phat Lite-On, so it comes first. Each vendor phase is
end to end: detection, vendor mode, dump, FirmwareTool 32 for its images, erase, write, verify.

### 5a. Detection and unlock

`DetectBenqDrive` (`FD 0F 'BENQ'` with 16 bytes out, 5 s; skipped on the Bad Ass, as in the original;
"Drive is Benq.. "), the BenQ branch of `DetectDriveMake`; `benqUnlockButton_Click` (the "360 Tools" group
box), `UnlockBenqDrive`: 49 blocks of `benqMagicKeys_tr` (784 bytes, `form1_data.inc`), each encrypted
with `EncryptHitachiFirmware` (`Form1.cpp`: a word XOR and bit permutation through `PermuteWordBits`,
not AES) and sent with the same CDB, command `09` after each block on the Bad Ass; then up to four
`SendPhatVendorIntro`s expecting 0x73, "Serial flash with status 0x73".

### 5b. Vendor mode, flash ID, read and save

The 0x73 branches of `SendVendorIntroAndDeviceId` (with phase 4a's power-cycle loop),
`QueryFlashDeviceId`, `ReadFlashByStatus`, `IdentifyFlashChip` (the 256 KB SPI parts);
`ReadSpi73FlashId` (vendor bytes `90 00 00 00`, exec, 200 ms, ID at vendor bytes 4-5),
`UnprotectSpi73SstFlash` (for SST 0xBF43); `ReadSpi73FlashChip` (4 banks x 256 pages, each: `51` vendor
bytes `03 bank page 00`, `52` exec, `'S'` read, all with `ready` = 0x73); `SaveBenqDump` (`BENQ-OFW.bin`,
`BENQ-OFW_1.bin` ..., then loaded as Source); `SendVendorOutro`/`SendPhatVendorOutro`.

### 5c. FirmwareTool 32 for BenQ images

`ParseFirmwareImage`'s type 3: subtypes by where the INQUIRY sits (SATA 6243, VAD6038 64930C, VAD6038
0442), version text (iXtreme strings at 0x5FE0, the LT/LT-Plus marker tables), the key (the last 16 bytes
before the first blank row in the blocks 0xA000-0xEFFF, skipping 0xD000), IDENTIFY byte-swapped, the
80-byte serial at 0xFF00; the BenQ parts of `ShowSource/TargetFirmwareInfo`; `SpoofTargetFromSource`
and `ApplyTargetInfoToImage` type 3 (INQUIRY and IDENTIFY in four copies, 0x10000 apart, the key, the
serial); `AutoLoadLtPlusTarget` (`LTPlus-benq-v1.1.bin`, `LTPlus-0442-v3.0.bin`, MD5-checked);
`SaveTargetFirmware` (`Benq_CFW.bin`); the BenQ entries of `ReportGenuineFirmware`; `DumpDrive_Click`
(`Key.bin`, `Inquiry.bin`, `Identify.bin` from the Source dump).

### 5d. Erase, write, verify

The 0x73 branches of `EraseFlashByStatus` and `WriteFlashByStatus` (target must be type 3);
`EraseSpi73FlashChip` (WREN, `WaitPhatSpiStatus` for WEL, chip erase, wait for ready: the 30 s floor
applies), `WriteSpi73FlashChip` (1024 `'T'` pages with `ready` = 0x73; the adapter does the write enable
and the busy wait), `ReportWriteFailure`, read-back and compare; `AutoFlashBenq` (dump, auto-load,
spoof, confirm, erase, write, verify); Ctrl+click Write (`ForceWriteFirmwareFromFile`).

### Where it stands (2026-12-12)

**5a to 5d are done on the simulator, and the read-only half on the user's drive**: a VAD6038 0442 on the X360USB
PRO, its power on the CK3i (`tests/hardware/benq.hw.test.ts`, `JF_HW_BENQ=1`: Kit Functions on, detection, the
unlock, the flash ID, Read twice and compared, the outro, a CK3i power cycle; it erases and writes nothing). Erase
and write on hardware are left, for a run the user asks for.

- **The modules.** `app/benq.ts` (the Benq button and `UnlockBenqDrive`, `AutoFlashBenq`, `SaveBenqDump` and the
  `*Spi73*` flash methods); `crypto/hitachi.ts` (`PermuteWordBits`, `EncryptHitachiFirmware` and, for the
  simulator and phase 7, `DecryptHitachiFirmware`); the 0x73 branches of `app/mtk.ts` (the intros' flash ID,
  `QueryFlashDeviceId`, Read, Erase, Write, Ctrl+Write, the auto-flash after an intro with a working folder); the
  BenQ branches of `ParseFirmwareImage` and `DumpDrive_Click` in `app/firmware.ts` (the Dump Drive button works for
  any make's Source); the CK3 Pro LCD menu's Benq-UnLock entry (`app/kits.ts`). `SpoofTargetFromSource`,
  `ApplyTargetInfoToImage`, the info panels, `AutoLoadLtPlusTarget`'s table and `SaveTargetFirmware` already had
  type 3 from phase 4c.
- **Kept from the original:** bug 1 (Read and Erase ignore the read's and the erase's results), bug 3 (the chip
  erase is always C7: `EraseSpi73FlashChip` compares the flash's manufacturer label by reference), bug 6 (the flash
  type label is set only when the first of the four intros works), bug 11 (`AutoFlashBenq` checks neither the
  Target's type nor that it was spoofed). Not ported: `SendSpi73WriteEnable` (no callers).
- **The simulator.** The profiles `benq` (a VAD6038 0442 with a synthetic stock image, `usb/sim/benqimage.ts`) and
  `benq-blank`. `SimPhat` with `model: 'benq'` is the drive's vendor mode: the 49 encrypted blocks in order unlock
  it (it decrypts them with `DecryptHitachiFirmware` and compares them with `benqMagicKeys_tr`), after which the
  intro gives 0x73 until a power cycle; its SPI engine takes the four registers in the BenQ order the
  `*Spi73*` methods use. All of it is sim's choice, from what the host code sends: nothing is measured yet.
- **Measured on the user's drive (2026-12-12, third run; the log folder's `timings.json`):** identified in under
  1 s with the CK3i's power on; the 49 blocks in 7.4 s (about 150 ms each), all taken; the first intro right after
  them refused (status 0xD0, busy), the second, 250 ms later, 0x73, so the flash type label stays blank (bug 6, as
  the original would show it; the simulator now does the same); the flash an MXIC MX25L2005 (C2 11; the simulator's
  is an SST 25LF020, for `UnprotectSpi73SstFlash`); Read 8.5 s, and a second read gave the same 256 KB; the dump
  parsed as type 3, subtype 3 (0442), LT-Plus 3.0, its key at 0xA020; the outro worked (identified again in under
  1 s), and so did the CK3i power cycle. The dump is in that run's log folder, outside the repository, as a backup.
- **Not explained:** in the second run (the first with the CK3i), a repeat `IdentifySelectedDrive` 1 s after the
  drive came up logged no make at all, though the labels were right and nothing threw. The third run traced every
  detection call (`benq-trace.log`) and every one named the BenQ. The test now records that repeat rather than
  requiring it.
- **The first run** stopped at the 20th block when the drive was switched off by hand: that box is the original's
  ("Benq-Un-Lock command returned an Error").
- **End to end on the user's drive (2026-12-12, at the user's request; `tests/hardware/benq-flash.hw.test.ts`,
  `JF_HW_BENQ_WRITE=1`):** the Benq button with a working folder whose `firmware` folder held the user's
  `LTPlus-0442-v3.0.bin` (JungleFlasher's MD5 for it matched): the unlock, then `AutoFlashBenq`: the dump saved
  and loaded as Source, LT-Plus 3.0 auto-loaded and spoofed ("DVD Key copied to target", "Target is LT - ID
  strings not copied to Target", "Serial data already matches"), the "Auto Flash" question, the erase (C7, 1.4 s:
  the MX25L2005 takes C7 as chip erase, so bug 3 does no harm here), the write (8.6 s) and the verify, 37 s in
  all; then the outro, a CK3i power cycle (the drive came back the same BenQ), the unlock and a read again (the
  flash held what was written), the outro and a last power cycle. The test answers "Auto Flash" Yes only when the
  dump matches the backup byte for byte (`tests/firmware/BENQ-OFW-backup.bin`, the read-only run's dump) and the
  Target is a spoofed LT-Plus 3.0 0442 with the Source's key; on the simulator a backup one byte off made it
  answer No, and nothing was erased.
- **What it shows:** the image the app wrote, LT-Plus 3.0 spoofed from the drive's dump, is byte for byte what
  the drive already held (the same MD5 as the backup): this drive had been flashed with LT-Plus 3.0 before, and
  the port's BenQ parse, spoof and write give exactly that image again.

## Phase 6: Samsung TS-H943 (MS25, MS28)

Samsung answers the vendor intro with status **0x70** and has a **parallel** flash (SST39SF020). Its
flash is reached by register-level byte operations and two adapter packets of its own.

| Request | Bytes out | Reply | Notes |
|---|---|---|---|
| Parallel read | `55`, 0, len, offset, page, bank | len + 6, `[0]=55`, `[1]=70`, data at +6 | `UsbReadParallelFlashBytes`, 2 tries |
| Parallel write | `56`, 0, len, offset, page, bank, data | 6 bytes, `[0]=56`, `[1]=70` | `UsbWriteParallelFlashBytes`; the adapter programs the bytes |

A 256-byte page is five of them: 56, 56, 56, 56 and 32 bytes.

### 6a. Detection, unlock, drive key

`DetectSamsungAndCheckKeyDb` (`FF 08 05 ...` reads the 16-byte drive key, 250 ms; `VerifyDriveKey` /
`VerifyPhatDriveKey`; the key database lookup, the Verified pictures and tooltips, the key database
menu items; "Drive is Samsung.. "); `samsungUnlockButton_Click`, `UnlockSamsungDrive` (its prompt when
no working folder is set, which tells the user about the 0800 DVD and the half-open tray for older
iXtreme; stage 1 reads the key, stages 2 and 3 are MODE SELECTs 2 s apart, `SendX360UsbCommand(88)` on
the Bad Ass; then up to four intros expecting 0x70, "Parallel flash with Status 0x70"); `WriteDriveKeyDefault`
(the Target menu's Write Key); `SaveSamsungDriveKey` (Shift+Ctrl+F1, `<key>.bin`).

### 6b. Vendor mode, flash ID, read and save

The 0x70 branches of `SendVendorIntroAndDeviceId`, `QueryFlashDeviceId`, `ReadFlashByStatus`;
`WriteParallelFlashByte`, `ReadParallelFlashByte` (register level: the bank goes in the device
register); `ReadParallelFlashId` (the JEDEC `AA 55 90` sequence and exit), `IdentifyFlashChip`
(SST39SF020); `ReadParallelFlashChip` (4 banks x 256 pages of `55` packets, 200 ms per bank);
`SaveSamsungDump` (`SAM-OFW.bin`, `SAM-OFW_n.bin`).

### 6c. FirmwareTool 32 for Samsung images

`ParseFirmwareImage`'s type 1: MS25 or MS28 (bytes at 0x868-0x86E), version text (iXtreme at 0xFFE0,
the LT tables, LT v1.9/v2.0/v2.01 by single bytes), the key (records of 42 bytes from 0x4016, found by a
20-byte marker); no serial; the Samsung parts of `ShowSource/TargetFirmwareInfo`, `SpoofTargetFromSource`,
`ApplyTargetInfoToImage` type 1 (INQUIRY, IDENTIFY, key at their offsets); `AutoLoadLtPlusTarget`
(`LT-sammy-v2.01.bin`); `SaveTargetFirmware` (`Sam_CFW.bin`); the Samsung entries of
`ReportGenuineFirmware`; the key sector repair `ListSamsungKeySectorKeys` and `RepairSamsungKeySector`
(run when a Source key is all zero, and by Shift+Ctrl+F10; saves `SAM-OFW-Fixed.bin`).

### 6d. Erase, write, verify

The 0x70 branches of `EraseFlashByStatus` and `WriteFlashByStatus` (target must be type 1);
`EraseParallelFlashChip` (the JEDEC chip erase, then a fixed 3 s), `CheckParallelFlashBlank`,
`EraseParallelFlashBank` (16 sector erases, 100 ms each), `WriteParallelFlashChip` (for each bank, last
to first: erase the bank, write pages 1-255 with `56` packets, 20 ms per page; then page 0 of each bank,
last), read-back and compare; `AutoFlashSamsung`.

### Not ported (phases 5 and 6)

Dead code in the original (no callers): `UsbReadParallelFlashPage` and `UsbWriteParallelFlashPage` (the
adapter's `'W'`/`'X'` page packets), `PeekParallelFlashByte`, `WaitForDriveStatus`,
`WriteParallelFlashBank`, `SendSpi73WriteEnable`, `ScanVendorIntroCodes`, `SendCustomVendorIntro`,
`CreateDummyFromDriveInfo`, `VerifyDriveKeyWithNforceOption`.

### Done when (phases 5 and 6)

As phase 4: simulated BenQ and Samsung drives end to end (including a failed packet and Escape), the
same dump giving the same `Benq_CFW.bin` / `Sam_CFW.bin` as desktop JungleFlasher, then on hardware with
the user present, read-only first.

### Where it stands (phase 6, 2026-12-13)

**Done.** The user tested a working TS-H943 (2026-12-13): read, erase, write and verify worked for several
firmware versions, with no problems. That run was the user's own, in the app; the notes below are from before it.

**6a to 6d are done on the simulator. On hardware the read-only half worked on the user's bare TS-H943 PCB,
whose flash was blank, and the write did not finish.**

**Was open until the user's test (2026-12-13): no full end-to-end test on hardware.** The PCB is probably faulty (the user's call), and the user is to
get a working Samsung drive to test with later. That test still has to cover what no hardware has run yet:
detection's key read and Verify Key on a running drive, the Sammy unlock (stages 1 to 3 and the intro after
it; on the Bad Ass, `SendX360UsbCommand(88)` after each stage), a full write that verifies and boots, the
Erase button's blank test, `AutoFlashSamsung`, the drive key's save (Ctrl+Shift+F1) and Write Key. It is
`tests/hardware/samsung.hw.test.ts` (read-only; `JF_HW_SAMSUNG_UNLOCK=1` for the unlock on a drive whose
firmware runs) and `samsung-flash.hw.test.ts`, which is written for blank flash and refuses a drive whose
firmware runs: for a working drive it needs the Sammy unlock in place of the Intro, the read-only run's dump
as the backup (`JF_HW_SAMSUNG_BACKUP`), and a Target spoofed from that dump. Phase 6 stays "in progress"
until then.

- **The modules.** `app/samsung.ts`: the Sammy button and `UnlockSamsungDrive`, `SaveSamsungDriveKey`
  (Ctrl+Shift+F1), `targetWriteKeyMenuItem_Click`, `WriteDriveKey` and `WriteDriveKeyDefault` (the
  DG-16D5S branch is phase 11's; Write Key, listed for phase 8, came forward here as the Samsung's key write),
  `AutoFlashSamsung`, `SaveSamsungDump`, the `*ParallelFlash*` methods and
  the two adapter packets, `ListSamsungKeySectorKeys` and `RepairSamsungKeySector`. `DetectSamsungAndCheckKeyDb`
  in `app/drives.ts` (the key database lookup and the "Key is: ..." log). The 0x70 branches of `app/mtk.ts` (the
  intros' flash ID, the auto-flash after an intro, Read, Erase, Write, Ctrl+Write), the Samsung branch of
  `ParseFirmwareImage`, Ctrl+Shift+F10 in `Form1_KeyDown` and the CK3 Pro menu's Sammy-UnLock entry.
  `SpoofTargetFromSource`, `ApplyTargetInfoToImage`, the info panels, `AutoLoadLtPlusTarget` and
  `SaveTargetFirmware` already had type 1 from phase 4c.
- **Kept from the original:** bugs 4, 6, 11, 12 and 13. Where bug 13 leaves `RepairSamsungKeySector`'s
  values uninitialised (no good key), the web's are: no offset text, a count of 0, and an offset that blanks
  nothing if the box is answered Yes. Its box shows the key that `ListSamsungKeySectorKeys` formatted last,
  as the original's shared `formattedText` field does.
- **The simulator.** The profiles `samsung` (an MS28 with a synthetic stock image, `usb/sim/samsungimage.ts`)
  and `samsung-blank` (a bare PCB: only the boot ROM, which takes the intro at once). `SimPhat` with
  `model: 'samsung'`: the key read from the key records in its flash; a MODE SELECT `FB 30` with a blank key
  arms a key write, and the next one appends the key record and unlocks the drive (until a power cycle); the
  key challenge answered with that key; vendor commands 0 and 1 reach the flash, with the bank in the device
  register. `usb/sim/parallelflash.ts` is the SST39SF020's JEDEC command set (ID, exit, byte program, chip and
  4 KB sector erase). The adapter's 0x55 and 0x56 packets read and program through it. All sim's choice.
- **Measured on the user's PCB (2026-12-12; `tests/hardware/samsung.hw.test.ts`, `JF_HW_SAMSUNG=1`):**
  with the CK3i's power on, nothing answered detection for 30 s (blank flash); the Intro button's first intro
  read 0x80 (busy), and the re-sent one gave 0x70; the flash is an SST39SF020 (BF B6); Read took 10 s (5,120
  `55` packets, none failed), every byte 0xFF, and a second read gave the same; after the outro the status
  was 0x80. The adapter reported version 0.20.
- **The write on the PCB (`tests/hardware/samsung-flash.hw.test.ts`, `JF_HW_SAMSUNG_WRITE=1`, at the user's
  request):** the user's `LT-sammy-v2.01.bin` (JungleFlasher's MD5 for it matched) loaded as an unspoofed
  Target, "Target has not been spoofed" answered Yes, the chip erase, then bank 3's sector erases and pages.
  Twice it stopped partway through bank 3 ("Write Failed!"): about page 100 the first time and page 122 the
  second. The second run logged every packet: 612 `56` packets had gone through at about 7 ms each. Then one
  got no reply within 5 s (twice), and the adapter took no packet at all after that (its writes timed out at
  10 s). It stayed blocked for minutes; CK3i power cycles let it work again after a while. The second run's dump
  (read before its erase) held the first run's partial write, and every programmed byte was the image's.
  So the `56` packets write the right bytes in the right place, and the board stops answering partway through
  programming (a different page each time): a hardware fault, or its power. The board is left with blank flash
  but part of bank 3; its boot ROM still takes the intro.

## Phase 7: Hitachi-LG GDR-3120L

Hitachi has its own tab, and none of the MTK code. JungleFlasher does all of it through the X360USB PRO
in Port I/O mode: every `*PortIo` function builds its `AtaContext` from the selected port (`InitAtaContext(
&ctx, port, 0, 1, 10000)`), so with the adapter's port 0 every register and data block goes over USB, and
none touches a PC port directly. The flashing itself is done by code JungleFlasher uploads into the
drive's RAM and runs there (`E7 'HIT' 3B 06` upload, `3B 07` execute); the drive needs Mode B for that,
except for the pre-78 Classic read.

**The access method.** In the original, with the adapter and USB Only, Use Port I/O is enabled but
WinAPI is re-checked at every port scan, and choosing WinAPI releases the drive to Windows (commands
`01 05 07`). Here, Use Port I/O is always checked and WinAPI is disabled (decision 5); the saved `HitAPi`,
`PermPortIO` and the Ctrl+Shift+F12 shortcut have nothing left to do. The transfer methods follow
`UpdateTransferMethodOptions`'s Port I/O branch: Classic (dump only, not 78/79) and RAM Upload. Mode
Select and RAM Poke are disabled in Port I/O in the original too, so their `*PortIo` bodies, which the
UI can't reach, are not ported.

### 7a. Detection, revision, Mode B

The Hitachi parts of `IdentifySelectedDrive` (the drive labels, the revision radio from the INQUIRY
revision); `DetectHitachiAndCheckKeyDb` (`E7 'HIT' 01` reads the 16-byte key from the pre-78 key offset,
`VerifyPhatDriveKey`, the key database lookup and Verified pictures), `DetectHitachi78Or79` (one Mode B
probe), "Drive is Hitachi.. "; `sendModeBButton_Click`, `SendModeBAndRescan`,
`SendHitachiModeBAndInquiry` (its prompt: tray open, power off, OK, power on while the dots run,
confirm with the tray button; the Mode B CDB repeated every 250 ms until the drive takes it, Escape
cancels; INQUIRY, revision, close the tray, up to 11 tries); `hitachiRefreshDriveButton_Click`;
`CalculateRevisionChecksum`, `IdentifyHitachiFirmware` (15 revisions: 0032 to 0059, and 0078/0079 in four
variants each), `ReportHitachiRevision`, `SelectHitachiRevisionRadio`, `ReadHitachiOptions`, the
settings `HitRev`, `HitTran`, `Delay79`.

### 7b. Unlocks and the tray

- 47/59: `UnlockHitachiDrive`, `UnlockHitachiDrivePortIo` (12 RAM pokes of `hitachiUnlock47_q` or
  `hitachiUnlock59_a`, exec mode on, run, exec mode off; run before every dump and flash).
- 78/79, with the unlock audio CD: `unlock79Button_Click`, `RunUnlock79`, `AutoUnlock79PortIo` (play
  audio, pause after `Delay79` ms, eject, exec mode on, `3B 07`), and the manual mode
  (`unlock79AutomaticCheckBox_CheckedChanged`, `unlock79PlayButton_Click`, `PlayPauseUnlock79CdPortIo`,
  `ExecuteUnlock79PortIo`), the CD link.
- Tray: `hitachiOpenTrayButton_Click`/`OpenTrayPortIo`, `hitachiCloseTrayButton_Click`/`CloseTrayPortIo`,
  `EjectDiscIfPresentPortIo` (the first step of every operation).

### 7c. Dump and save (operation 0)

`hitachiFlashButton_Click`, `RunHitachiOperation`'s dump branch, `DumpHitachiFlash`,
`DumpHitachiFlashClassicPortIo` (`E7 'HIT' 01` block reads, no unlock), `DumpHitachiFlashRamUploadPortIo`
(the read code `hitachiRead{32,36,47,59,79}`, 384 bytes, patched per block with size, address and a
16-bit checksum, uploaded and run), the Intel check box's two block geometries (Ctrl+F6),
`SaveAndLoadHitachiDump` (`Hit-OFW.bin`, `Hit-OFW_n.bin`), `LoadHitachiDumpToSource`, "Dumped in N mS".

### 7d. FirmwareTool 32 for Hitachi images

`ParseFirmwareImage`'s type 2 (the INQUIRY at 0x20B2, the strings rescanned at 0x3C000, the model from
the revision checksum, the key offset by revision: 0x4F00, or 0x4B00/0x4C30/0x4D20/0x4E10 for 78/79,
the 20-byte serial at 0x4F80, the firmware checksum at 0x3E7FC, the version text), encrypted images
(`DecryptHitachiFirmware`, parse result 2, parsed again by `LoadFirmwareFile`), `EncryptHitachiFirmware`;
the Hitachi parts of `ShowSource/TargetFirmwareInfo`, `SpoofTargetFromSource`,
`ApplyTargetInfoToImage` type 2; `SaveTargetFirmware` (`Hit_CFW.bin`, then the offer of an encrypted
`Hit_CFW.e.bin`); `CalculateFirmwareChecksum`; `CopySourceKeyToTarget`.

### 7e. Flash LT-Plus (operation 3)

`RunHitachiOperation`'s LT-Plus branch: unlock, dump to Source, refuse if the master checksum is set,
`AutoLoadLtPlusFirmware` (picks `LTPlus-<rev>-2.0.bin` or `LTPlus-<78|79>-<variant>-3.0.bin` from the
working folder's `firmware` folder by revision and stored checksum, MD5-checked), `CopySourceKeyToTarget`,
`FindLtPlusSectorDiffs`, `SectorDiffers` and the sector list box; the stability test (a test pattern
written to sector 0x3F000, read back, compared, the original put back); `FlashHitachiSector`,
`FlashHitachiSectorRamUploadPortIo` (header `hitachiFlashHeader_v`, patched on a copy, the two flash code
blocks and the encrypted sector, uploaded and run; erase and program happen inside the one execute
command, under its 10 s timeout); a full dump and compare to verify.

### 7f. The other operations

Auto spoof (operation 2: dump to Target, Source from a file, `SpoofTargetFromSource`,
`ApplyTargetInfoToImage`, `FindAllSectorDiffs`); restore to stock (4: `AutoLoadStockFirmware`,
`orig<rev>.bin` files, `FindRestoreSectorDiffs`, then the checksum rewritten and sector 0x3E000 flashed);
set checksum (5: its four Yes/No cases, sector 0x3E000); manual spoof (1: needs the Manual Spoof dialog,
phase 8); free flash (6: hidden, Ctrl+F8; `FindFreeFlashSectorDiffs`). The radio buttons' handlers
(`dumpDriveRadioButton_CheckedChanged` and the others), `UpdateTransferMethodOptions`.

### Not ported

The `*WinApi` twins of every Hitachi function, `DumpHitachiFlashRamPokePortIo`,
`DumpHitachiFlashModeSelectPortIo`, `FlashHitachiSectorRamPokePortIo`,
`FlashHitachiSectorModeSelectPortIo` (unreachable in Port I/O), `DumpHitachiMemoryToFile` (no callers,
writes `c:\ram.bin`), `CheckDriveReadyPortIo` (no callers), the drive-letter tools (`ScanForHitachiDrive`,
`QuerySelectedDriveInquiry`, `usModeBButton_Click`, the drive letter context menu, Scan hardware),
BurnMax (hidden and SCSI pass-through only), `LoadHitachiDumpToTarget` (no callers).

### Done when

A simulated GDR-3120L (Mode B window, RAM upload and execute, flash sectors, the unlocks) passes every
operation end to end; the same dump gives the same parsed fields, `Hit_CFW.bin` and `Hit_CFW.e.bin` as
desktop JungleFlasher; on hardware with the user present: Mode B, Classic and RAM Upload dumps compared
with a desktop JungleFlasher dump, then LT-Plus on a drive with a verified backup. The 47/59 unlock's
Port I/O "run" step differs from its WinAPI twin (a data-out MODE SELECT whose result is ignored); check
on hardware that it unlocks.

### Where it stands (2026-12-13)

**Done on the simulator.** Everything in 7a to 7f is ported, Port I/O only, and every operation runs end to end
on the simulator, through the buttons and the CK3 Pro's menu.

**On hardware (the user, 2026-12-14):** on a 0046 in Chrome, the dump works, and so does Flash LT-Plus, with no
problems, once the firmware folder is set. Before it, Flash LT-Plus stopped at its auto-load: it looked for
`firmware\LTPlus-46-2.0.bin` in the working folder, where the original looks next to JungleFlasher.exe, and with
no working folder (or a job folder) there was none; the firmware folder (decision 10) fixed that. Still to try on
a real drive: Restore Firmware, Fix Checksum, the spoofs and a 78/79 (the 79 Unlock CD), on the user's 0079 next.
The 47/59 unlock can't be tried: the user has no 0047 or 0059 (2026-12-14), so its Port I/O "HL" run stays
checked on the simulator only.

**The 0079's dumps match desktop JungleFlasher's** (the user, 2026-12-14): four dumps of the user's 0079, flashed with
LT-Plus 3.0, two from desktop JungleFlasher (Port I/O and WinAPI) and two from this app (RAM Upload), are byte for byte
the same. Each reads as rev 0079-4B00 with the Master Checksum set, and outside the key sector (0x4000 to 0x4FFF) each
is `LTPlus-79-4b00-3.0.bin`. (Classic dumps don't apply to 78/79.)

**The 0079's Flash LT-Plus failed (2026-12-14), and the drive survived.** The user had restored it to stock and
unlocked it with the CD. Flash LT-Plus found 12 differing sectors and passed the stability test. It wrote 0x3E000 (the
Master Checksum) and 0x3000 (LT+ code, in a sector that is blank in stock and that stock code never reads). Then the
upload of every later sector failed ("Ram Upload Dump Failed"). An upload failure comes before the execute, so none of
those sectors was erased. Bug 15 let the loop carry on regardless. After a power cycle, an adapter replug and a reload,
a dump showed exactly the restored stock firmware, plus LT+ code at 0x3000 and the Master Checksum. FirmwareTool 32
calls that dump "LT-Plus 3.0", because `ParseFirmwareImage` reads the version from the 0x3000 sector only. Desktop
JungleFlasher then flashed the drive back to LT-Plus.

**The cause was the drive** (found 2026-12-16; the user's first 0079, maybe a 79FL board). It loses a PIO reply that
it holds for the host: during AtapiDataIn's 50 ms before the read, the command ends with status 51 and error 84 (ICRC
and ABRT), and from then on the drive answers every command with the same 51/84 until its power is cut for a few
seconds. Plain IDENTIFY PACKET DEVICE fails the same way (24 of 1,614 held 50 ms in 10 minutes, none of 1,613 read at
once), more often as the drive warms and more than on earlier days, and once it returned a reply with 48 bytes zeroed
and no error. Desktop JungleFlasher fails the same way with it, on this PC and in the XP VM. On the same adapter,
cable and power a 0046 and a second 0079 (a 79FK board from another console) had no failures in the same soak, about
10,000 commands each. The GDR3120L's firmware never sets error 84 (the drive's SATA link hardware does), and after a
transfer that never completes it waits for it with no timeout, so only a power cut clears it; a console takes the data
at once and retries, which is why the drive still works in one. The debugging aids added to this port while the cause
was thought to be the page (a transport trace, Reload X360USB PRO on the Options tab, a wait before 02 after a release,
a console recovery helper) were taken out again (the user, 2026-12-16).

`tests/hardware/hitachi-dump.hw.test.ts` (read-only; `JF_HW_HITACHI=1`, with `JF_HW_KIT=1` for the CK3i) runs Send
Mode-B, opens and closes the tray, the 79 Unlock (automatic) and `JF_HW_HITACHI_DUMPS` RAM-upload dumps (default 5),
compared by MD5. Mode B reads the disc only after the tray is opened and closed (02/04/01 until then, as Send Mode-B's
message says). With the CK3i in automatic mode the drive's eject button does nothing, so the test moves the tray with
the kit's tray line (it moves on the line's 0-to-1 edge; in Mode B a close can take two toggles) and checks it with
MECHANISM STATUS. After a failed dump it cuts the drive's power through the kit for 5 s (the kit's own 250 ms power
cycle doesn't clear the 51/84). On the second 0079 (2026-12-16, the app's code as committed) it passed: Mode B, the 79
Unlock, and five dumps, every one complete (43 s each) and all with the same MD5.

The risk it showed: Flash LT-Plus writes the Master Checksum first. An execute that fails after its erase would leave a
main-firmware sector blank, and the boot code skips its checksum test (whose failure would start the reflashable
recovery mode, `recovery_main`) when the word is 0. The cause was the drive (above), which isn't flashed again.

The 0079 test (planned 2026-12-14; the user's drive is flashed with LT-Plus 3.0, in Chrome by hand, the CK3i for
power). Flash LT-Plus refuses a drive whose Master Checksum is set and Restore Firmware refuses one whose isn't, so
it goes round and ends where it started:
1. Half Tray power-on (the CK3i: an LT-Plus 0079 starts in Mode B and takes uploads), Refresh, two dumps that must
   match: the backup, and the variant.
2. Auto Spoof with the drive's own dump as Source, and Manual Spoof with no changes: no sector differs, so only the
   stability test and the verify run (bug 16's empty list).
3. Restore Firmware: stock, with the drive's key and the correct checksum.
4. A normal power cycle, Mode B, the 79 Unlock CD (Delay79), and a dump, which works only if the unlock did.
5. Fix Checksum twice: the Master Checksum set, then the correct one back.
6. Flash LT-Plus in the same power-on, then a Half Tray power-on and a dump that must match step 1's.
Between 3 and 6 the drive is stock: if the CD unlock fails, Delay79 or the manual Play, Pause and Execute are tried.

- `app/hitachi.ts`: Mode B (`SendHitachiModeBAndInquiry`, `SendModeBAndRescan`), the tray, `EjectDiscIfPresentPortIo`,
  `ReadHitachiOptions`, `ReportHitachiRevision`, `SelectHitachiRevisionRadio`, the radio buttons' handlers, the
  47/59 unlock and the 79 unlock (automatic and manual). `app/drives.ts`: `DetectHitachiAndCheckKeyDb`'s key check
  and key database lookup.
- `app/hitachiflash.ts`: `DumpHitachiFlash`, the Classic and RAM Upload dumps, `FlashHitachiSector` and its RAM
  Upload body, `SaveAndLoadHitachiDump`, the LT-Plus and stock auto-loads, the four `Find*SectorDiffs`.
  `app/hitachiop.ts`: `hitachiFlashButton_Click` and `RunHitachiOperation` (operations 0 to 6).
- `app/hitachifw.ts`, `firmware/hitachi.ts` and the Hitachi branches of `app/firmware.ts`: the revision and firmware
  checksums, `IdentifyHitachiFirmware`, `CopySourceKeyToTarget`, the type 2 parse, encrypted images and the
  encrypted `Hit_CFW.e.bin`. The rest of FirmwareTool 32's Hitachi code (the info panels, the spoof, FreeKey's
  Hitachi family) was already ported and checked correct.
- `usb/sim/hitachi.ts` and `hitachiimage.ts`: the simulated GDR3120L, all 15 revisions, stock and LT-Plus, built from
  the drive's annotated firmware in `D:\Documents\GitHub\ixtreme-hitachi` (each behaviour cites its label there;
  what the firmware doesn't settle is marked "sim's choice"), and synthetic images that parse as each revision.
  JungleFlasher's uploaded routines are recognised by their bytes and do what they do.
- Tests: `tests/usb/simHitachi.test.ts`, `tests/app/hitachi.test.ts`, `hitachiFlash.test.ts`, `hitachiFw.test.ts`,
  `hitachiOps.test.ts` and `hitachiFlows.test.ts`. Tests that need the real images read them from
  `JF_HITACHI_FW` (default `../ixtreme-hitachi/build`) and are skipped without them: all 30 parse as their revision
  and key slot, and their MD5s are the ones the auto-loads expect. The simulator never loads a real image.

**Kept from the original** (each marked in the code): bugs 14 to 18; the Port I/O "HL" run's ignored result; every
retry count and wait. One difference: `usePortIoRadioButton_CheckedChanged`
doesn't take the adapter back from Windows (`02`, then a 200 ms wait) when Use Port I/O is checked, nor release
it when unchecked: this page never hands the drive to Windows, and Use WinAPI can't be selected.

**What the drive's firmware says** (from `ixtreme-hitachi`; what the simulator models):
- Outside Mode B the drive takes only 17 ATAPI opcodes, E7 among them; START STOP UNIT needs Mode B, which is why
  JungleFlasher asks to confirm Mode B with the tray. E7 itself has no Mode B test.
- `E7 'HIT' 30 90 90 D0 01` sets Mode B at any time the drive answers: the firmware shows no window after power-on.
  JungleFlasher's repeated CDB only rides over the drive's boot. Stock 0078/0079 also start in Mode B only with a
  blank key slot; LT-Plus starts in Mode B with the tray half open at power-on.
- The upload (`3B 06`) needs a flag only on 0047, 0059 and 0079 (0x5A5, 0x5A9, 0x5BD bit 0x10): JungleFlasher's
  12-byte 47/59 unlock sets it (`bset 0x10`), the 79 Unlock CD's code does on stock 0079, and LT-Plus 0079 at a
  half-tray power-on. 0032 to 0046, 0058 and 0078 take uploads without one.
- Each read routine and the flash header end the command through their revision's `cmd_phase` address, so a wrong
  revision radio leaves the drive hung until a power cycle ("Ram Upload - Execute Failed" after the timeout).
- "Execute mode on" (the 8-byte MODE SELECT) tests byte 8 of the drive's response buffer, which the 8-byte list
  doesn't reach: it is whatever the last command left. Right after a key check it makes the unlock a silent no-op;
  every operation's `EjectDiscIfPresentPortIo` (TEST UNIT READY, REQUEST SENSE) comes first and clears it.
- A stock drive holds its stock checksum at 0x3E7FC (CalculateFirmwareChecksum of JungleFlasher's `orig*.bin` equals
  the constants AutoLoadLtPlusFirmware expects); JungleFlasher's own `orig*.bin` and `LTPlus-*.bin` hold 0 there.
- On LT-Plus 2.0 the firmware's own copies of the flash are the stealth view, so a Classic dump reads as stock, as
  JungleFlasher's box warns; the RAM Upload routine reads the chip.

**Only a real drive can settle:** that the 47/59 unlock's Port I/O "HL" run unlocks; the stale-buffer effect above;
whether the drive keeps or clears its sense after a good command (the firmware's `atapi_send_status` clears it, as
the simulated Hitachi does); the 79 Unlock CD's pause window (the simulator's 100 to 1500 ms is its own choice); the
LT-Plus half-tray timing; and the original's blind spot that `PioDataOut` (ata.cpp) returns once the data is sent
without reading the final status, so a MODE SELECT the drive refuses after its data phase reads as success ("UnLocked!"
whether or not it unlocked).

## Phase 8: FirmwareTool 32 complete, the dialogs, the key database

- What phases 4-7 didn't need of FirmwareTool 32: Kreon images (`ShowSourceKreonInfo`,
  `ShowKreonTargetInfo`), Lite-On targets spoofed as another make (the `spoof*` 276-byte blocks), the
  source and target context menus in full (`sourceVerifyKeyMenuItem`, `targetWriteKeyMenuItem` (done: it
  came forward to phase 6 as the Samsung's key write), `targetKeyCrMenuItem`, `ReadKeyFromModePage25`,
  History, Update d/b), the advanced tabs (Inquiry,
  Identify, Drive Serial) with their hex views and drops, `RepairSourceSerial`.
- Dialogs: Manual Spoof (`FreeKey`) is done (phase 4, the user's request, 2026-12-12); Hitachi's operation 1
  still has to open it. Update Serial Info
  (`FixSerial`), Key DataBase Viewer (`DataBaseView`), Job History, Load DVDKey Extracts (`DumpFile`),
  Load RGH Exports (`KeyCR`), Barcode Search (`Common_Barcode`).
- The key database in full: `NextKeyDatabaseIndex`, `GetOrAddKeyDatabaseIndex`, `SaveKeyDatabaseEntry`,
  `ExportKeyDatabaseCsv` and `ImportKeyDatabaseCsv` (the same CSV as desktop JungleFlasher),
  `ShowKeyDatabaseInNotepad` as a text view, `ScanKeyDbForDriveKey`, the job folder menu items.

### Where it stands (2026-12-12)

**Done on the simulator and in the browser.** The Lite-On targets spoofed as another make turned out to be in
already (`SpoofTargetFromSource` and `ApplyTargetInfoToImage` copy every `spoof*` block, checked line by line).
Form1's `ExportKeyDatabaseCsv` and `ImportKeyDatabaseCsv` have no callers (the viewer has its own export and
import, which are ported), so they are not.

- **The key database** (`storage/keydb.ts`): IndexedDB under the registry's API, as decision 6 says. Tried in
  the browser pane: the viewer read records from IndexedDB, and a delete made there was still there after a
  reload.
- **The Key DataBase Viewer** (`dialogs/dataBaseView.ts`, its Form1 side in `app/keydb.ts`): the grid, the
  record's properties, the job search, Delete, Job History, Open Job File and the CSV export and import. The
  CSV is byte for byte the original's (its header with `asctime`, CRLF, Windows-1252); the test derives the
  expected bytes from `ExportKeyDatabaseToCsv`. Open Job File told Form1 to load the file through the hidden
  "EasyToFindSource" box (decision 8): it calls Form1's `LoadFirmwareFile` instead, and a record's path is
  reached only under the working folder the user picked (`folderAtPath` and `fileAtPath`,
  `storage/folders.ts`). After OK, Form1's working folder follows the record's, its handle too where the
  browser can reach it (otherwise none, so a save goes to the save dialog, as the original's `fopen` into a
  missing folder does).
- **Job History** (`dialogs/jobHistory.ts`, `app/jobs.ts`), Load Last File, Open Job Folder, Ctrl+F10
  (`AddSourceKeyToDatabase`) and Ctrl+F12 (`ShowKeyDatabaseInNotepad`, in the app's own text window, decision
  8; the desktop's Notepad since decision 12). Detection's barcode lookup in the key database (`IdentifySelectedDrive`) and the common DG-16D2S
  barcode's box and Barcode Search in `GetOrAddKeyDatabaseIndex` are in.
- **Update Serial Info** (`dialogs/fixSerial.ts`, `RepairSourceSerial` in `app/serial.ts`): from a double-click
  on the Source's serial or the Yes in Loading Dummy.bin's box.
- **Kreon images** (`app/kreon.ts` and `ParseFirmwareImage`'s Kreon branch).
- **Load RGH Exports and Key C/R** (`dialogs/keyCr.ts`, `app/keycr.ts`): the LTU and LTU2 patches, the
  re-parse, `VerifyDriveKey`, `ReadKeyFromModePage25` (MODE SENSE page 0x25; the simulator answers it with
  its key) and the save. On a DG-16D4S, DG-16D5S or DL10N the next step is a phase 11 method
  (`ReadDriveBlockSecure`, `ReadSlimInquirySerial`): there the run stops, with nothing logged, parsed or
  saved, so no half-patched image is saved as if complete.

JungleFlasherWeb changes to the forms runtime, found on the way:

- A modal form waits for its buttons' async Click handlers before it closes (`Control.OnClick`,
  `Event.invokeTracked`). WinForms' handlers don't yield, so the modal loop closed the form after them;
  here Update Serial Info's OK (the fields, then the save dialog) was cut short at its first wait.
- The DataGrid (`forms/data.ts`) has table styles, the current cell, selection, hit tests, a DataView
  (`RowFilter`, `Sort`) and data bindings through a CurrencyManager. It builds its table again only when
  the rows or columns change; a new current row or selection restyles the rows it has, so the cell under
  the pointer stays and a double-click reaches it (the viewer's Job History).

Left open, none of them in the original's behaviour that matters: what .NET 1.1's DataGrid does with a row
outside its rows (`CurrentRowIndex`, `Select`; the port ignores it), the sort arrow on a clicked column
header (not drawn), and a horizontal scroll bar the viewer's grid shows (its columns and the vertical scroll
bar fill the grid's width exactly).

## Phase 9: DVDKey 32, the rest

**Done but SlimKey, brought forward after phase 4** (the user's request, 2026-12-12; SlimKey comes with the
slims, phase 11). Where it stands is at the end of this section. The plan as it was:

The DVDKey 32 tab is almost all Lite-On (phase 4e did the phat key). What is left:

- **Dummy from iXtreme** (`dummyFromIXtremeButton_Click`, `CreateDummyFromIxtreme`,
  `RequestIxtremeDriveKey`): asks a drive running iXtreme for its key with one INQUIRY-shaped CDB. Works
  with any make through the adapter.
- **LO83 info** (`lo83InfoButton_Click`, `RunLo83InfoExtraction`, `ReadLo83InfoKeys`,
  `DecryptLo83InfoDriveKey`): Lite-On 83850C v1 only, with half-tray and full-open prompts. The nForce590
  variant is for a PC SATA controller: not ported.
- **Import a .key file** (`importKeyFileButton_Click`, `LoadLo83KeyFile`, `BuildDummyBinFromLo83Key`),
  **dummy from the key database** (`dummyFromKeyDbButton_Click`, `CreateDummyFromKeyDb`, Lite-On only),
  **dummy from files** (`dummyGenButton_Click`, `CreateDummyBin` and the Load DVDKey Extracts dialog),
  the Dummy Only check box.
- **The DVDKey32 button itself** (`dvdKey32Button_Click`, `RunDvdKey32`, `ExtractDvdKey32Files`,
  `ReadDriveKeyViaComPort`, its delay menu): a Lite-On phat key read in which the drive's key comes out of
  a probe on a **COM port** (115200 baud) while the adapter floods the drive with commands `A8` and `FD`.
  It needs Web Serial: phase 10. Until then it stays disabled.

BenQ and Samsung keys don't come from this tab: they are in the flash dumps (phases 5 and 6), and Samsung's
can also be read live (6a). Hitachi's is in its dump, or read live before 0078 (7a).

### Where it stands (2026-12-12)

- **The modules.** `app/dvdkey32.ts` (DVDKey32: `dvdKey32Button_Click`, `RunDvdKey32`,
  `ExtractDvdKey32Files`, `ReadDriveKeyViaComPort`), `app/lo83info.ts` (LO83info and Import Key File:
  `RunLo83InfoExtraction`, `ReadLo83InfoKeys`, `DecryptLo83InfoDriveKey`, `LoadLo83KeyFile`,
  `BuildDummyBinFromLo83Key`), `app/dummy.ts` (the three Dummy buttons: `CreateDummyBin`,
  `CreateDummyFromIxtreme`, `RequestIxtremeDriveKey`, `CreateDummyFromKeyDb`, `IdentifyDriveForKeyDbDummy`,
  `ScanKeyDbForDriveKey`), the Load DVDKey Extracts dialog (`dialogs/dumpFile.ts`) and Barcode Search
  (`dialogs/commonBarcode.ts`), the port option check boxes' handlers (`app/ports.ts`: they stay disabled,
  decision 5) and the CK3 Pro LCD menu's four DVDKey 32 entries.
- **DVDKey32 works through a kit, not Web Serial.** Its COM port is the selected kit's PL2303 (the CK3i),
  opened over WebUSB as the kit functions open it: 115200 8N1 by the chip's line coding, the control lines
  left alone (what the CK3i wires to DTR and RTS is not known), and the original's COMMTIMEOUTS applied as
  Windows applies them to the overlapped 24-byte read (it ends at 24 bytes, 20 ms after the last byte, or
  500 ms after it started). A probe on a COM port that isn't a kit's is still phase 10.
- **Not ported:** `ReadLo83InfoKeysNforce590` (the plan's decision above: only a hand-made registry value
  `Nforce590` selects it; that branch ends as a failed read does), `CreateDummyFromDriveInfo` (no callers),
  Common_Barcode's `ApplyCoverBarcode`, `UpdateOkButtonState`, `ConvertBytesToText` and `HasInvalidChars`
  (public, but nothing calls them: the dialog's OK only closes it) and DumpFile's `unusedString`.
- **The simulator.** The profiles `liteon-phat-74850c` and `liteon-phat-83850c`: stock phats with
  JungleFlasher's own INQUIRY tables (`inq7485_l`, `inq8385_cd`) and the synthetic barcode, on which the key
  exploit works (`usb/sim/phat.ts`, sim's choices throughout: nothing of it is measured). Powered on with
  the tray open, 0x100 A8 packets arm the drive; then FD 0E 'BENQ' sends the 24-byte key frame on its serial
  line, which the simulated CK3i's PL2303 receives at 115200 8N1 (DVDKey32), and after a tray close and open
  an FD 0E 'BENQ' read gives the 112 bytes (five keys, an IV and the encrypted key: LO83info). The
  simulated adapter puts its A8 and FD commands to such a drive as ATAPI packets. Every simulated drive's
  INQUIRY byte 3 is now 0x32, as JungleFlasher's tables and the user's drive have it (it was 0x02).
- **On the hardware** (the user's DG-16D2S, made a 74850C (its label) and flashed with stock 83850C by the user
  after phase 4; it identifies as `DG-16D2S 8385`, its Lite-On INQUIRY "85050C-2", JungleFlasher's
  `liteonInq8505_r`; the X360USB PRO reports version 0.20; the CK3i), LO83info through the button, read only
  (`tests/hardware/lo83info.hw.test.ts`, `JF_HW_LO83=1`):
  - **At the original's Half Tray Delay, 250 ms, it failed**: the checks passed (not a v2, not a 7491,
    "83850C") and the 0x300 A8 commands went out, but all 256 FD 0E 'BENQ' reads failed ("LO83info
    extraction Failed!"). The tray had not moved: `tests/hardware/half-tray.hw.test.ts` (`JF_HW_HALFTRAY`)
    then timed the half tray alone, with the user watching. The power is cut 265 ms after the open command
    (WebUSB adds about 3 ms), and in that time this drive's tray doesn't start to move; it doesn't move when
    the power returns either, though the CK3i still holds the tray line at open (the drive acts on a change
    of the line while powered). The fully open tray the user saw was LO83info's own close and open at its
    end. At 500 ms the tray stopped part open, about a third of the way out (the user's photo).
  - **At 500 ms it worked**: the A8 commands (0x300, all echoed, 0.7 s, from 0.5 s after the power came
    back), the tray close and open, then the FD 0E 'BENQ' read answered after about 40 tries; the decrypted
    key passed VerifyDriveKey on the drive ("Extracted drive key Passed Verification !"), the Dummy.bin
    parsed as an 8385 (`LO83info Extract`) and went to the Source, and the key went to the key database. The
    drive came back after the kit's power cycle. The key is in `Key.bin` in the run's log folder, outside the
    repository.
  - The app keeps the original's 250 ms default: Half Tray Delay on the CK3i box's menu (±50 ms) is how a
    user fits it to a drive, in the original as here. This drive needs more than 265 ms.
- **To decide:** bug 23 below (CreateDummyBin).

## Phase 10 (optional): Web Serial

The rest of the COM-port pieces, through the Web Serial API (Chromium, like WebUSB): the DVDKey32 probe
key read (115200 baud) on a COM port that isn't a kit's (through the CK3i it is phase 9's), the Xtractor 2 (`SendXt2Command`, and the kit hooks' kind-8 branch) and the
Xtractor switch with its tray and power functions. The switch waits on ring and break events
(`SetCommMask`); Web Serial has `getSignals()` and a `BreakError` on the read stream, to check when
porting. Each needs a COM driver that installs on today's Windows, to check per device; where there is
none, the same route as phase 3's (WinUSB and the chip's own requests over WebUSB). The CK3i and CK3 Pro
are phase 3's. Also an installable offline app (PWA). Decide after phase 9.

## Phase 11: Lite-On slims (DG-16D4S, DG-16D5S, LTU, LTU2)

**Parked** (the user's decision, 2026-12-12). The slims were phase 4's 4f and 4g, next after the phat; the user
took them out into a phase of their own and put BenQ (phase 5) first. What phase 4 says of JungleFlasher's
Lite-On code (the radio buttons, the slots, the prompts, the kit hooks) holds for them, and so does its "Done
when". With them come SlimKey (the one part of DVDKey 32 not ported, phase 9), the Slim parts of
FirmwareTool 32 left as comments in `app/firmware.ts` (the key sector checks and decryptions), the
shortcuts Ctrl+Shift+F9 and Ctrl+Shift+F11, and the decisions on bugs 8 and 9 (open question 4). In the
code, the places they fill are marked `Phase 11 (Slim)` and `Phase 11 (Slim2)`.

### 11a. Slim DG-16D4S (was 4f)

The Slim primitives (`Write/ReadSlimVendorByte`, `ExecSlimSpiCommand`, `WaitSlimSpiStatus`, the
`Usb*Slim*` packets), `SendSlimVendorIntro`, `SendIntroDeviceIdSlim`, `SendSlimVendorOutro`,
`ReadSlimSpiFlashId`, `ReadSlimSpiStatus`, `ClearSlimSpiStatus`, `Lock/UnlockSlimSpiStatus`,
`ToggleSpiLockSlim`, `PromptUnlockSlimSpi`, `UpdateSlimSpiLockButton`; the unlock
(`slimUnlockButton_Click`, `UnlockSlimDrive`, `ComputeSlimUnlockPassword`, `SendSlimUnlockPassword`,
`ReadSlimInquiry`, `ReadSlimInquirySerial`); the secure channel (`SendSecurePage24Command`,
`ReadDriveBlockSecure`, `ReadSecureModePage`); the online dump (`ReadFlashSlimOnline`,
`DumpSlimFlashBanks`, `ReadSlimDriveKey`, `EraseSlimSpiSector3E000`, `WriteSlimSpiSector3E000`, its
sector patches); `EraseFlashSlim`, `EraseSlimSpiFlashChip`, `WriteSlimFirmware`,
`WriteSlimSpiFlashChip`; the key (`slimKeyButton_Click`, `RunSlimKeyExtraction`, `ExtractSlimKey`,
`DecryptKeySector0225/0401/1071`, `VerifyExtractedKeySector*`, `VerifySourceKeySector*`,
`ReadAndSaveSlimInquiry`, `SaveSlimSerialBlock`, `MatchSlimDriveHashes`, `BuildSlimDummyBin`);
`DetectSlimDG16D4S`.

### 11b. DG-16D5S (Slim2) (was 4g)

The Slim2 primitives and packets, `SendSlim2VendorIntro`, `SendIntroDeviceIdSlim2`,
`SendSlim2VendorOutro`, `ReadSlim2SpiFlashId`, `ReadSlim2SpiStatus`, `UpdateSlim2SpiLockButton`,
`UnlockSlim2Drive`, `ComputeSlimUnlockPasswordD5S`, `SendSlimUnlockPasswordD5S`, `EraseFlashSlim2`,
`EraseSlim2SpiFlashChip`, `WriteSlim2Firmware`, `WriteSlim2SpiFlashChip`, `ReadSlim2SpiFlashChip`,
`VerifySlimDriveKey`, `DeriveSlimSessionKey`, `ComputeSlimAuthMac`, `ShiftBlockLeftOneBit`, the LTU/LTU2
conversion in `SpoofTargetFromSource`; `DetectSlimDG16D5S`.

### Where it stands (2026-12-13)

**Waiting on one test: an unlocked DG-16D4S** (the user's decision, 2026-12-13). The LTU2 / DG-16D5S (Slim2)
code path was tested outside this project and its write is fine; Slim2's erase and write are the same as the
phat DG-16D2S's, which passed a full flash round trip in phase 4. What no hardware has run yet is the D4S's
own unlock, online dump, erase and write.

**Done on the simulator and in the browser**, and the read-only path on a real DG-16D4S (below). Everything in
11a and 11b is ported, and the Lite-On slim paths of FirmwareTool 32, DVDKey 32 and Key C/R are complete.

- **The modules.** `app/slim.ts` (the vendor layer of both slims: vendor bytes, SPI, the X360USB packets, intro
  and outro, `SendIntroDeviceIdSlim(2)`, flash ID, read, erase, write, the SPI status and lock, the 0x3E000 sector,
  `DumpSlimFlashBanks`, `EraseFlashSlim(2)`, `WriteSlim2Firmware`), `app/slimsecure.ts` (the unlock passwords,
  `SendBlankSlimPassword`, the secure channel's pages 0x21, 0x24 and 0x23, `VerifySlimDriveKey` and its session
  key and MAC, `WriteDriveKeySlim2`, `ReadSlimInquiry(Serial)`), `app/slimflash.ts` (the Slim Unlock button,
  `UnlockSlimDrive`, `UnlockSlim2Drive`, the D4S online dump `ReadFlashSlimOnline`, the D4S write
  `WriteSlimFirmware`), `app/slimkey.ts` (SlimKey: `RunSlimKeyExtraction`, `ExtractSlimKey`,
  `MatchSlimDriveHashes`, the Inquiry, serial and Dummy files, `ReadDriveIdentify`), `app/slimfw.ts`
  (FirmwareTool 32's `VerifySourceKeySector*`, `VerifyExtractedKeySector*`, `DecryptKeySector*`),
  `firmware/slimkeysector.ts` (the key sector's cipher, shared with the simulator), `firmware/slimhashes.ts`
  (JungleFlasher's 35 drive-hash tables), `crypto/slim.ts` (the slims' secrets and the routines the host and the
  simulated drive share). Key C/R (`app/keycr.ts`) runs its DG-16D4S, DG-16D5S and DL10N steps;
  `VerifyDriveKey` and `WriteDriveKey` call the D5S's own; Ctrl+Shift+F9 sends `SendBlankSlimPassword` and
  Ctrl+Shift+F11 `LockSlimSpiStatus`.
- **The simulator.** SimPhat (`usb/sim/phat.ts`) has `model: 'slim'` and `'slim2'` (the vendor side and the SPI
  flash, the slim packets in `adapter.ts`), and SimSlimSecure (`usb/sim/slimsecure.ts`) the ATAPI side (the
  unlock, the secure channel, the hashes, the D5S's key challenge and key write, the online dump's `PLDS`
  reads); `drive.ts` joins them into one drive (a correct password unlocks the vendor side; one key).
  `slimimage.ts` builds synthetic images of every slim kind the parser knows, `slimareas.ts` the secure areas
  SlimKey reads, `slimhashes.ts` each revision's hashes. Profiles: `liteon-slim` (D4S 9504) and its `-0225`,
  `-0401`, `-0272`, `-1071`, `-unlocked` and `-blank` variants, `liteon-dl10n`, `liteon-slim2` (D5S 1175) and
  its `-unlocked`, `-blank`, `-ltu2` and `-nobarcode` variants, `liteon-slim-locked`, the user's board (a
  0225 whose SPI status reads 0x8C, which takes the vendor intro without the password and refuses the unlock
  packet), and `liteon-ltu2-phat`, the user's LTU2 drive (a phat controller with LTU2 firmware that reports
  DG-16D5S; the phat's intro is taken only in the first 1.5 s after the power comes on: `introWindowMs`, the sim's
  choice, wider than the drive's). The other D4S profiles take the vendor intro only after the unlock password: the sim's choice from
  before the hardware run, which the 0225 contradicts (for the 9504 nothing is known). Which hash group is which
  revision is the
  sim's choice (A 9504, B 0225, C 0401, D 0272, E 1071): the original never says.
- **What the simulator can't reach.** The online dump's and the D4S write's "Known f/w" and "Modded sector"
  branches compare the MD5 of the real 0x3E000 sector with JungleFlasher's constants, which synthetic data
  can't match: the tests reach them by stubbing the MD5. The simulated drive answers the dump without the
  online patch a real one needs.
- **Not ported, no callers:** `WriteOnlineDumpSector`, `DeriveAndLogNewDriveKey`.
- **The user's decisions** (2026-12-13): bugs 8 and 9 stay (open question 4), and so does 44, the online dump's
  restore of an unfilled buffer (below).
- **JungleFlasherWeb change:** `UnlockSlimSpiStatus`'s three tones (`Beep`, now in `time.ts`) play through Web
  Audio; its `MessageBeep(0)` calls, the system's default sound, are dropped.
- **JungleFlasherWeb changes, the SPI lock's warnings** (the user's, 2026-12-13): both "SPi Lock" boxes, the one
  `ToggleSpiLock` asks with Phat or Slim2 selected and the one `ToggleSpiLockSlim` asks with Slim selected, have
  Cancel as their default button (the original's is OK), so Enter or Space no longer locks the chip.
  `ToggleSpiLock`'s box no longer starts with the original's "This Lock is intended for:" and the two Xecuter
  DG-16D4S products: it says the lock is only for aftermarket drive PCBs (Unlockable DG-16D4S, LTU, LTU2), that
  unlocked drives are fully functional on both retail and modified systems, and that the lock is only required
  to minimize chances of a ban on retail. The phat Lite-On warning after that, and `ToggleSpiLockSlim`'s text,
  are the original's.
- **The hardware test:** `tests/hardware/slim.hw.test.ts` (`JF_HW_SLIM=1`, read-only): detection, the Slim
  Unlock button (status 0x72 and the flash ID), two raw reads of the SPI flash compared and the first parsed,
  the outro, the key (SlimKey on a D4S; on a D5S, the key an LTU or LTU2 dump parsed to, checked with Verify
  Key), and a CK3i power cycle. `JF_HW_SLIM_LOCKED=1` is for a stock D4S whose SPI status is locked: SlimKey,
  the vendor intro (Slim selected, Intro / Device ID), the SPI status (must be 0x8C), the outro, SlimKey's key
  verified again, the power cycle; the flash is not read. Every method that erases or writes the flash, writes
  the SPI status register or writes a key is stubbed and fails the test if called; the D4S's own Read is not
  used, since the online dump erases and rewrites the 0x3E000 sector. SlimKey's "Do you wish to send Unlock to
  Slim" is answered No: that is the answer for a DG-16D4S (the user, 2026-12-13). It passes on the simulator
  (`JF_HW_SIM=1`: `liteon-slim`, `liteon-slim-0225`, `liteon-slim-0401`, `liteon-slim2`, `liteon-slim2-ltu2`,
  and `liteon-slim-locked` with `JF_HW_SLIM_LOCKED=1`).
- **On the hardware** (2026-12-13, the X360USB PRO firmware 0.20, a CK3i, the user's locked stock DG-16D4S 0225
  PCB, `JF_HW_SLIM_LOCKED=1`): all six steps pass, nothing erased or written. SlimKey takes 61 s: the drive
  verifies the key, the key sector verifies, the serial is read, the drive's hashes are known ones and the
  dummy parses as a 0225 SlimKey Extract. The flash is a Winbond W25P20 (0xEF, 0x11); the SPI status reads
  0x8C; the drive is identified 1.2 s after the outro and after the power cycle; the key verifies again.
  Learned there: the 0225 refuses the D4S unlock packet (FD 0F 'PLDS' 'w': "Slim-Un-Lock command returned an
  Error", 45 ms after the packet, before its data), so on it a Yes to SlimKey's unlock question, and the Slim
  Unlock button, fail; it takes the vendor intro without the password. After SlimKey (and Verify Key) its next
  intro is refused (status 0x51) and taken only after the original's retry power-cycles it with the CK3i
  (0x80 while it starts, then 0x72). A JungleFlasherWeb page left open in a browser holds the adapter, and
  the test then can't claim it ("claiming interface failed"): close the page first.
- **The LTU2 path on the hardware** (2026-12-13, `tests/hardware/ltu2.hw.test.ts`, `JF_HW_LTU2=1`, the user's
  DG-16D5S 1532 PCB, whose vendor mode can't be reached, and the console's Key.bin and C-R.bin): all six steps
  pass, with every vendor intro and unlock password stubbed. Open Target Firmware with LTU2-1532-v1.0.bin (LTU2
  v1.0, type 7); Key C/R with the two files: the drive verifies the key, MODE SENSE page 0x25 answers, the six
  RAM blocks are read and the Target is re-parsed twice and saved. In the saved blob the C-R block, the key's
  sixteen bytes and the RAM data are where the original puts them and nothing else differs from the LTU2 image;
  the RAM blocks read the same a second time; the serial the re-parse takes from them (INQUIRY bytes 96 to 115,
  the IDENTIFY serial) is the drive's own; the key verifies again. Page 0x25's key is not Key.bin's (for a slim the
  original only checks that the page answers). The user ran the same flow in desktop JungleFlasher first. The PCB, just
  after that session, answered nothing until a CK3i power cycle. The hardware tests now bring the drive up with
  `bringDriveUp` (`tests/hardware/support.ts`): up to 60 s for a cold drive, then at most two CK3i power cycles.
- **An LTU2 drive with a phat controller** (2026-12-13, `tests/hardware/ltu2-phat.hw.test.ts`,
  `JF_HW_LTU2_PHAT=1`, the user's drive: its LTU2 v1.0 firmware reports PLDS DG-16D5S 1175, but the controller is a
  phat's, so MTK Flash 32 reaches it in Phat mode): all six steps pass, read-only. The phat intro (2A/80) is refused
  (0x51) on a running drive, and the original's automatic retry with Kit Functions on (the drive off, then on 250 ms
  later) missed it in two runs, as it did on the LT-Plus phat in phase 4. The user's way works: the drive off,
  Phat selected, Intro (with the drive off detection finds nothing, so DetectDriveMake doesn't select Slim2),
  Yes to "MTK Vendor Intro failed", then the drive switched on while the loop resends the intro. The drive takes
  the intro only briefly as it starts: 0x72 for an intro about 200 ms after the power came on, 0x80 for one sent
  as it came on, 0x51 for one about 290 ms after it. With the loop's 290 ms rhythm not every power-on lands in
  that window: the test needed three (the user, in the web UI, a few). Then the flash is a Winbond W25P20 (0xEF,
  0x11), SPI status 0x00 (never changed); two reads of the 256 KB match (8.4 s each); the dump is an LTU2 v1.0
  image (type 7) whose key is the console's key the user exported; the outro works, and the drive verifies that
  key. The Slim2 selection for a drive that reports DG-16D5S (DetectDriveMake, the original's) doesn't get in
  the way of this, since the drive is off when the Intro button runs detection (open question 6).
- **The simulator, from the hardware:** a slim's IDENTIFY serial is its barcode (INQUIRY bytes 96 to 115), as the
  user's DG-16D4S answers, and its RAM blocks (area 2, sector 0xB4 or 0xB5, offsets 0x60 and 0x70) hold that
  serial, as the LTU2 parser expects (sim's choice from the parser, which the D5S run bears out).

## Bugs in the original

The traces of the flashing code found these. Same behaviour is the rule, so the port keeps each one
unless the user decides otherwise (open question 4). "Fix?" marks the ones I suggest fixing: they can
save or flash the wrong data, or hang.

**Every MTK drive (Lite-On, BenQ, Samsung)**

1. Kept (the user's decision, 2026-12-12). `ReadFlashByStatus` ignores the read's result, for status 0x70, 0x72 and 0x73: after a failed or
   aborted read, the previous contents of the read buffer are saved as the dump, added to the key
   database and spoofed. `EraseFlashByStatus`'s 0x73 branch ignores its erase and read too.
2. Kept (the user's decision, 2026-12-12). `ExecPhatSpiCommand`'s first wait is 0x50001 polls even over USB, each a round trip; bound it by
   time, as JungleFlasherEx did for the SPI waits.
3. `EraseSlimSpiFlashChip`, `EraseSlim2SpiFlashChip` and `EraseSpi73FlashChip` compare the manufacturer
   label by reference, so they always send chip erase `C7`, never SST's `60` or Atmel's `62`.
4. `Read*VendorByte` and `ReadParallelFlashByte`'s timeout check is off by one, so a timeout returns a
   stale byte instead of failing.
5. Some echo checks test the wrong byte (`UsbExecPhatSpiCommand`, `UsbReadPhatVendorBytes`, the `'T'`/`'t'`
   replies); the net effect is a retry.
6. `SendVendorIntroAndDeviceId` creates a thread on status 0xD1 and never starts it; the BenQ and
   Samsung unlocks set the flash type label only when the first intro succeeds.
7. `DetectDriveMake` sends Hitachi (including a Mode B probe), Samsung and BenQ vendor commands to every
   drive before the Lite-On checks. Desktop JungleFlasher does this to every drive: kept.

**Lite-On**

8. Kept (the user's decision, 2026-12-12). A dangling `else` in `EraseDriveFlash`, `ReadSpiFlashChipForModel` and `SendVendorOutroForModel`:
   with Slim selected, the Slim operation runs and then the Phat one too.
9. Kept (the user's decision, 2026-12-12). `WriteSlim2Firmware`'s verify is gated on the Phat radio button, so a D5S write is never verified.
10. `ParseFirmwareImage`'s LT fix-up tests the Target slot even when parsing the Source, so loading a dump
    after an LT-Plus target can patch the dump in memory.

**BenQ and Samsung**

11. `AutoFlashBenq` and `AutoFlashSamsung` don't check the target's type or that it was spoofed.
12. `ReadParallelFlashChip` and `WriteParallelFlashChip` count failed packets across the whole chip
    without resetting, so two failures anywhere abort a read.
13. `DetectSamsungAndCheckKeyDb` reports Samsung whether or not the key verifies, and stores an
    uninitialised string as the key database's key text; `RepairSamsungKeySector` uses uninitialised
    values when no good key exists.

**Hitachi**

14. Fix? An unknown revision aborts the dump operation before the dump is saved; save it anyway.
15. Fix? `FlashHitachiSector`'s results are never checked; only the final full compare catches a failed
    sector.
16. Fix? The 0x3E000-first check reads `sectors[diffs-1]`, out of bounds when there are no differences.
17. The partial read-backs copy 256 KB from a local buffer of which only 4 KB was read;
    `hitachiFlashHeader_v` is patched in place (the port patches a copy, which is the same behaviour).
18. The Port I/O functions return 0 ("success") when there are no ports; `SaveAndLoadHitachiDump`
    ignores its slot argument when a working folder is set; wrong texts (operation 6's "are a Match!",
    the revision labels in two "Non-Stock" boxes, "Unlock" for the button that reads "Execute", "Restore
    Aborted" after the stability test of Manual Spoof, Auto Spoof, Fix Checksum and Free Flash, and Free
    Flash's "Restore Firmware" caption).

**Detection (phase 2, all kept)**

19. `DetectAtaHardDisk` uses one pair of counters for the model and then the serial number, so the
    Vendor and Name labels of a hard disk are cut at the serial number's lengths (often empty).
20. `IdentifySelectedDrive`'s test before `DetectDriveMake` joins four "not equal" tests with `&&`
    where it means "not DL10": it skips detection for any drive with one of INQUIRY bytes 24 to 27 as
    in "DL10" (a `D` at 24, say), not only for "DL10" itself. The Xbox drives' models have none.
21. `IdentifySelectedDrive` returns without restoring the cursor when a slim drive's barcode reads
    `FF FF`; it stays the wait cursor until the next operation sets it.
22. `DisableMtkFlashButtons` and `DisableDvdKeyButtons` index the port list with no port selected
    (`-1`, unsigned): the port treats that as no port.

**The key database and FirmwareTool 32's dialogs (phase 8, all kept for now)**

25. To decide. The viewer's CSV import cuts each line apart with C's `strtok`, which treats a run of commas
    as one separator: an empty field shifts every field after it by one. A record with no Spoof, the usual
    case, is exported with an empty field, so desktop JungleFlasher's own export of it imports wrongly (the
    Key lands in KeyLoc, and so on). A fix would change only the import: the export's bytes stay the same.
26. The import reads a line with `fgets(line, 1024)` (a longer line is read as two). It takes its record
    count from the header, which is the `Index` value (the last record's number), where the export writes
    only the records that have a Key; when the file has fewer lines, it parses the last buffer again: a
    record with only its ID. It stores the
    literal "n/a" in Updated and Lastfile, writes `Lastfile` where the records have `LastFile` (the
    registry's names ignore case), and leaves the AppStarting cursor when the file can't be opened.
27. The export writes deleted records too; it, `ShowKeyDatabaseInNotepad` and `LoadKeyDatabase` throw on a
    record missing a value they need (a NullReferenceException in the original). The job search puts the
    text into the filter as it is, so a `'` in it throws.
28. Delete in the viewer's grid menu acts on the record shown, which a right-click on blank space leaves as
    it was.
29. `Job_history_Load` removes the item `i - 1` when the last date equals Updated: the last date only when
    "Created" is listed above it; without it, the wrong item, or an exception.
30. `openJobFolderMenuItem_Click` tests the folder above the record's WorkingDir, not the WorkingDir.
31. `IdentifySelectedDrive`'s barcode lookup throws on a record without a 32-digit Key (`Substring`), and a
    key that doesn't verify returns with the wait cursor on.
32. Update Serial Info: `FixSerial_Load` tests 18 bytes of the 16-byte laser barcode, and tests the laser
    barcode's bytes again for PCB line 1; the Apply methods write the text as typed into the image but its
    upper-case form into the serial data; OK after a failed save still closes with OK, and the unsaved
    image is loaded.
33. The Kreon IDENTIFY scan runs to 0x155000, past the 256 KB image: a miss copies zeros.
34. Load RGH Exports: a cancelled browse clears its flag but leaves the old name and OK enabled; Key C/R
    re-parses and saves a Target that is neither LTU nor LTU2 unchanged, goes on after a blank key read,
    and saves after a failed key verification.

**Lite-On slims (phase 11, all kept)**

35. `VerifySourceKeySector*` read `slotData[0]` whatever slot is parsed, so a slim dummy loaded as the Target
    is checked against the Source's image. `ParseFirmwareImage` sets the type and subtype before the check and
    leaves them when it fails.
36. `SaveTargetFirmware` proposes no file name for types 5, 6 and 7 (slim, LTU, LTU2): the save dialog
    starts empty.
37. LTU2 subtypes 5 to 8 (the D4S's) get a key offset only through the 0x1D000 marker; without it, "Drive Key
    not found".
38. A refused unlock password can't be seen: `PioDataOut` returns once the last byte is sent, without reading
    the status, so `SendSlimUnlockPassword(D5S)` and `SendBlankSlimPassword` report success; the vendor intro
    after it is what fails. `SendSecurePage24Command` copies the answer out before it checks its constant.
39. `UnlockSlim2Drive` checks the Slim radio button, not Slim2, so the outro after the Slim Unlock button is
    the Slim's (and, bug 8, the Phat's); `SendIntroDeviceIdSlim2` sends the Slim intro first;
    `ReadSlim2SpiFlashChip` reads its bytes with `ReadSlimVendorByte` at register level; with Slim2 selected the
    SPI lock button runs the phat's `ToggleSpiLock`.
40. `DetectDriveMake` checks the Slim2 radio button only when it is `Visible`, which a control on a tab page
    that isn't showing is not: a D5S detected from another tab (at startup, say) leaves the Phat radio button
    checked until the Slim Unlock button sets one.
41. `UnlockSlimDrive` and `UnlockSlim2Drive` leave the wait cursor on at their "No Drive Detected!" and "Drive
    in Vendor Mode!" returns, and `ReadSlimInquiry` on an error.
42. SlimKey: `RunSlimKeyExtraction` ignores `MatchSlimDriveHashes`'s result (an unknown hash only logs
    "Unknown Hash n", and the dummy is still built); a No to "Do you wish to send Unlock to Slim" goes on
    without the unlock; `Serial.bin` is the 0xE0-byte record (the serial INQUIRY at 0x80 to 0xDF, not part of
    the 80 bytes logged); a test of `slotData[2].serial[3]` reads a record nothing on this path fills, so the
    0x7D marker at 0x1F000 is never written. On a DG-16D5S it fails: it sends the D4S unlock packet and reads
    the D4S key block, and when the flash ID fails it returns without the outro, leaving the drive in vendor
    mode.
43. Key C/R: a failed block read returns without the reparse and the save (and, in the original, with the wait
    cursor on; the port's `runOperation` restores it).
44. Kept (the user's decision, 2026-12-13). `ReadFlashSlimOnline` (the D4S Read): its chain of known 0x3E000
    sector hashes has no last `else`, so a sector it doesn't know goes on to the dump with `stock` never
    filled; if the dump succeeds, the restore erases 0x3E000 and writes that buffer (stack garbage in the
    original, 4 KB of zeros in the port). It also ignores `UnlockSlimDrive`'s result before patching the
    sector, leaves the patched sector on the drive when `DumpSlimFlashBanks` fails, and the dump's last command
    (a zero password) locks the drive again. `DumpSlimFlashBanks` puts `stock` into the dump only when its first
    byte isn't 0.
45. `WriteSlimFirmware` (the D4S write) leaves the patched 0x3E000 sector on the drive when the write doesn't
    verify, ignores the block reads' results in the restore's read-back, and returns without a word for a
    sector or subtype it doesn't know.

**DVDKey 32 (phase 9)**

23. To decide. `CreateDummyBin` writes `dummy.bin` through a null pointer, a crash in the original, in two
    cases: when the save dialog's file can't be opened (it shows "Can't open file" and then `fwrite`s to the
    null `FILE*`), and when Load DVDKey Extracts closes with OK but built no image (a file picked again and
    cancelled clears its flag but leaves OK enabled, so OK closes the dialog without building one). A crash
    can't be kept as it is: for now the port stops there (after the box in the first case), with nothing
    saved or loaded.
24. Fixed (the user's decision, 2026-12-12). `ReadLo83InfoKeys` and `ReadDriveKeyViaComPort` send the exploit's
    0x300 A8 commands whatever the drive's state and ignore each result, and `ReadLo83InfoKeys` waits for BSY
    to clear after its DEVICE RESET with no limit. With no kit, a user who clicks OK on "Power on drive with
    tray half open." before powering the drive on gets dots that creep across the log for minutes; powering the
    drive on part way left it unable to answer, and the app hung until the adapter was replugged (the user's
    runs, 2026-12-12). Measured on the X360USB PRO and the user's DG-16D2S
    (`tests/hardware/drive-off.hw.test.ts`, 2026-12-12): with the drive on, its status reads 50 and an A8 takes
    0.9 ms; with the drive off the status reads 80 (BSY) and the adapter waits 617.5 ms over each A8, then
    echoes it anyway, so the 768 take 8 minutes and never time out; starting up (tray closed) the status reads
    D0 for over 3.5 s, and A8s sent then left the drive unable to be identified for 90 s, until a power cycle.
    A status that stays busy makes the original's unlimited BSY waits endless. The FD reads that follow are the
    same (the user's run, 2026-12-12: the drive turned off at "Move drive tray to the full open position."):
    each of LO83info's 256 FD 0E 'BENQ' reads starts with the ATA layer's wait for the drive, 10 s with
    `InitAtaContext`'s timeout, so 43 minutes in all, and DVDKey32's FDs go through the adapter like its A8s.
    The JungleFlasherWeb change: after the half tray or the user's OK, the A8s wait up to 5 s for the drive to
    clear BSY, polling its status every 25 ms (a drive powered on in time just carries on); if it doesn't, the
    log says "Drive not ready after 5 seconds! Is the drive powered on?" and no A8 is sent. An A8 or DVDKey32 FD
    that fails or takes over 500 ms (a ready drive's A8 takes about 1 ms) ends the sequence with "A8 command N of
    768 failed! Is the drive powered on?" or "FD command N of 256 ..." (DVDKey32 closes the kit's port). After
    the second box (or the kit's tray moves) LO83info's FD reads wait the same 5 s for a ready drive, and a read
    that fails after more than 1 s (it waited for the drive, where a refusal takes milliseconds; about 40 are
    refused before one works) has the drive checked again before the next. The reset wait gives up after 10 s
    ("Drive not ready after 10 seconds! ..."). Each returns 0 as for any failed read, so LO83info logs
    "LO83info extraction Failed!" and DVDKey32 "DVDkey files extraction aborted!"; no box comes back (the user's
    choice: an error in the log, not a second prompt), and the user starts again with the button. The Port I/O
    branches' BSY waits, which the web app can't reach, are unchanged. The simulated adapter takes the same
    617 ms over an A8 or FD to a drive that is off or busy (`src/usb/sim/adapter.ts`). Also recorded in the
    decompilation's `docs/STATUS.md`.
    A first fix (2026-12-12) assumed the adapter left the A8 unanswered until the drive came up, and changed
    the USB transport's timeouts to match; the measurements showed otherwise, and the transport is as it was.

## Future improvements

Changes from the original that the user has marked for later; until then the port keeps JungleFlasher's behaviour.

1. **Theme the classic-drawn controls** (the user, 2026-12-14). A few of JungleFlasher's controls are
   `FlatStyle::Standard`, which .NET 1.1 draws itself in the classic look while `FlatStyle::System` controls take
   the XP theme (decision 3), so they look unlike their neighbours, in the original as in the port: MTK Flash 32's
   Phat, Slim and Slim2 radio buttons (the Hitachi tab's are themed), the Intel and Use Port I/O check boxes under
   the log, and the CK3i's six power and tray buttons. Drawing them themed would be a JungleFlasherWeb change, in
   the runtime (`forms/buttons.ts`, `theme.css`) or by setting their FlatStyle after the design is built.

## Verification

- **Unit tests** (Vitest): every packet builder and parser, the crypto against known vectors, firmware
  parsing and spoofing against dumps the user provides. Real dumps stay outside the repository (a path
  in an environment variable); tests compare hashes and offsets, never print key bytes.
- **Flows against the simulator**, one simulated drive per family (Lite-On phat, D4S, D5S, BenQ,
  Samsung, Hitachi at a pre-78 revision and at 0079): identify, vendor mode or Mode B, read, erase,
  write, the unlocks, key extraction, end to end, including timeouts, failed pages and Escape, checking
  the log lines.
- **Against desktop JungleFlasher**: the same input file through both (parse, spoof, save) must give the
  same output bytes; the same drive read by both must give the same dump. Desktop JungleFlasher runs in
  the XP VM or on a spare PC, never on this PC.
- **On hardware**, with the user present: read-only steps first (adapter, identify, flash ID, read twice,
  compare), then erase and write only on a drive with a verified backup.
- **On hardware, unattended** (`npm run test:hw`, from phase 3): the app's own flows on the node-usb
  backend, with a CK3i doing the power cycles. They are read-only, plus the kit's power and tray; each
  vendor phase adds its detection, vendor-mode and read tests, and its write tests behind
  `JF_HW_WRITE=1`.

## Risks

- **WinUSB on Windows.** Chrome can't use the adapter's libusb-win32 driver (Xecuter's `oem*.inf`,
  libusb0 0.1.12.1 on this PC); the user must switch it to WinUSB with Zadig, after which desktop
  JungleFlasher can't see it until switched back. The class is not a problem: on this PC Windows lists
  the adapter as three devices, a hub (`11D4:8335`), the vendor function JungleFlasher uses
  (`11D4:8333`, "X360USB PRO 64", compatible ID `USB\Class_00`, which WebUSB doesn't block) and a USB
  mass-storage function (`11D4:8336`, class 08, which WebUSB blocks but this version doesn't need: it is
  how the adapter hands the drive to Windows). Still to confirm on the device in phase 2: its
  configuration and endpoint descriptors (bulk 0x01/0x81, 64 bytes), and that the 8336 function isn't
  what appears after command `01`, in place of 8333. The kits go on WinUSB the same way (phase 3), which
  costs nothing: their Xecuter drivers don't install on 64-bit Windows 10 anyway.
- **Speed.** Each register access is a USB round trip, through the browser's USB service. Likely a few
  hundred microseconds to a millisecond more per exchange than libusb; the SPI paths move pages per
  exchange, so a full read or write should stay within seconds to a minute. Measure in phase 2.
- **Stale replies after a timeout** (above): the transport closes and reopens the device, which aborts
  the browser's transfer, but a reply already in the adapter's own buffer stays there and can be read as
  the next request's. libusb's timeout on the desktop has the same limit, so the port matches the
  original; check on the hardware whether the adapter's version request after a reopen reads clean.
- **A tab left in the background** gets its timers throttled; transfers continue, but `sleep`s
  stretch. Use a Web Worker for timing-sensitive waits if measurements show a problem.
- **Bricking a drive** by a porting mistake in the erase/write paths: simulator first, byte-for-byte
  comparisons with desktop JungleFlasher, read-back verification, the user present for the first writes.
- **Hitachi's flash runs inside one command.** The uploaded code erases and programs a sector while the
  drive stays busy, under a 10 s timeout polled through the adapter; a WebUSB stall there leaves a
  half-written sector. The stability test (sector 0x3F000 first) is the original's guard; keep it, and
  test the timeout handling on the simulator before any real flash.
- **Timing windows.** Mode B and the vendor intros are caught by retrying while the user power-cycles
  the drive (every 250 ms, 50 ms on the Bad Ass); the 78/79 unlock pauses the CD after `Delay79` ms
  (500 by default). Background-tab throttling or a slow USB round trip could miss them; measure in
  phase 2 and keep the page in front during operations.
- **Physical media and files the app can't supply**: the 78/79 unlock CD, the 0800 DVD and activate.iso
  for older Samsung iXtreme, and the iXtreme LT-Plus and stock Hitachi images the auto-load steps look for.
  The user provides them; the app checks their MD5s as the original does.

## Open questions

1. **Window caption.** The original's is "JungleFlasherEx 0.1.97 Beta". Mine would be "JungleFlasherWeb"
   with its own version, also in the log's session header (the places where the
   original names itself with its version); every other text stays as it is.
2. **Repository visibility.** JungleFlasherDecomp is private. This repository will hold the texts, images
   and data tables generated from it; if it stays private, nothing changes, but decide before adding a
   remote or publishing the site.
3. **Hosting.** A static site anywhere with HTTPS (GitHub Pages, Cloudflare Pages, a local `npm run
   preview`); nothing is needed until phase 4 works on hardware.
4. **The original's bugs** ("Bugs in the original"). My suggestion: fix the ones marked "Fix?" (1, 2, 8,
   9, 14, 15, 16: they save or flash the wrong data, skip a verify, or hang), each logged as a
   JungleFlasherWeb change; keep the rest as the original has them, since drives have been flashed that
   way for years. Needed before phase 4's erase and write (4d).
   **Decided for 1 and 2** (the user, 2026-12-12): both stay as the original has them. The other "Fix?"
   bugs are decided with their phases: 14 to 16 with the Hitachi (7). **Decided for 8 and 9** (the user,
   2026-12-12, with phase 11): both stay as the original has them, and so does 44 (2026-12-13).
   23 (phase 9's `CreateDummyBin` crash) is open; the port stops where the original crashes.
   **24 fixed** (the user, 2026-12-12): the A8 and FD sequences wait up to 5 s for a ready drive and stop
   at a command the drive didn't take, and LO83info's reset wait gives up after 10 s.
5. **A cancelled save goes on to the next file** (raised by the user, 2026-12-12; kept as the original
   has it, a possible change for later). LO83info, PhatKey and DVDKey32 each read the drive's Inquiry,
   Identify and serial block and offer to save each, then Key.bin, then Dummy.bin, which is loaded as
   Source either way. In the original a cancelled Save dialog skips that file and counts as success
   (`ReadAndSaveInquiry`, `ReadAndSaveIdentify` and `ReadAndSaveSerialBlock` return 1, `SaveKeyBin`
   returns nothing), so the run offers the next file; only a file that can't be written ("Can't open
   file") stops it. The port does the same and logs "Save cancelled: X not saved." (decision 6). The
   change would be to stop the run at the first cancel, with a line in the log; it would also skip loading
   the key into Source as the Dummy image, so it needs a way to keep that. Until then, Dummy.bin Only
   (DVDKey 32 tab) skips the other four saves, and a working folder saves them all without dialogs.
6. **The Intro button selects Slim2 for any drive that reports DG-16D5S** (raised by the user, 2026-12-13;
   kept as the original has it, a possible change for later). `mtkIntroButton_Click` runs
   `IdentifySelectedDrive` twice before the intro (the original's `CheckDriveLetterConflict`, whose
   drive-letter check is dropped), and its `DetectDriveMake` checks Slim2 for a DG-16D5S whenever MTK Flash 32
   is showing, so the intro sent is Slim2's whatever button the user picked. An LTU2 drive with a phat
   controller reports DG-16D5S but takes only the Phat intro (phase 11, "Where it stands"); the way that works
   without a change is the user's: the drive off, Phat, Intro (the refresh finds no drive and leaves Phat
   selected), Yes, then the drive on. The narrower change would be to drop the refresh from the Intro button
   only; nothing else calls `mtkIntroButton_Click`, and the CK3 Pro's LCD menu already runs
   `SendVendorIntroAndDeviceId` without one. Its effects: the intro is the one the user selected; Slim2 is
   still selected by every other refresh while the tab shows (the Outro's identify 1.5 s after it, the
   Refresh buttons, choosing a port, startup, Ctrl+F7, the unlocks, SlimKey and the key extractions), so
   Phat has to be picked again after an Outro; the drive labels, the key database lookup, the "Verified"
   status and the job menu items aren't refreshed before the intro (the intro, read and save don't use them;
   after a drive swap without Refresh they describe the old drive until the next refresh); on the Bad Ass the
   two ATAPI device resets that `IdentifySelectedDrive` sends first are no longer sent before the intro
   (untested); and the intro starts about 2 s sooner (5.5 s with the drive off). The wider change, the Slim2
   line in `DetectDriveMake`, would touch every refresh and stop real D5S drives getting Slim2 by themselves.
   Either is logged as a JungleFlasherWeb change if made.
