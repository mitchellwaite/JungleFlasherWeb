# CLAUDE.md: JungleFlasherWeb

JungleFlasher rebuilt as a single-page web app: the same window, tabs and functions, talking to drives
only through USB adapters with register-level ("PortIO mode") access, the Xecuter X360USB PRO
(`11D4:8333`) and X360USB Bad Ass (`11D4:8337`), over WebUSB. `README.md` is the front page;
`docs/PLAN.md` is the implementation plan and where the work stands.

## The reference

- `D:\Documents\GitHub\JungleFlasherDecomp` is JungleFlasher's reconstructed source, a private repository:
  JungleFlasherEx 0.1.97 in Managed C++ (VS .NET 2003: `__gc`, `new`, `S"..."`, `__try_cast`), on its
  `master` branch. Read it, never change it, and follow its own `CLAUDE.md` when working in it.
- The code is `src/JungleFlasher/`: `Form1.h` (the main window: designer code in `InitializeComponent`,
  then every method, inline), `Form1.cpp` (the X360USB PRO's open/close/commands), `ata.cpp` (the ATA and
  ATAPI PIO layer and the USB register transport), `crypto.cpp`, `md5.cpp`, the other forms' `.h`, the
  `.resx` (images) and the `.inc` data tables.
- Its files are Windows-1252, not UTF-8: search them with `grep -a`, read them with `sed -n` or Read with
  an offset. `Form1.h` is 31,000 lines: find a method by name, don't read it whole.
- Refer to its code by method name (`DetectLiteOnDrive`, `UsbReadPhatSpiPage`); a line number goes with
  the commit it came from.
- Don't open, read or cite `D:\Documents\GitHub\OpenJungleFlasher` (a C# port): work from the
  decompilation.
- Desktop JungleFlasher (JungleFlasherEx, with the user's fixes) may run on this PC (the user, 2026-12-16).
  Its manifest requires administrator rights, so it always runs elevated, and its `Form1_Load` tries to
  install the port I/O kernel driver (portio64.sys). That driver is unsigned and Windows enforces driver
  signatures here (no test signing), so it fails to load, and no PORTIO service is left behind (checked
  2026-12-16); the USB adapters don't need it. Being elevated, it can't be driven by computer use: the user
  runs it. It reaches the X360USB PRO through libusb-win32 (libusb0), where this app needs WinUSB.

## Stack

- **TypeScript** (strict), **Vite** for the dev server and build, **Vitest** for tests, ESLint and
  Prettier. Node 22.18+: `tools/` is TypeScript that Node runs directly (type stripping), so a tool
  imports another with its `.ts` extension and uses only erasable syntax (no enums, namespaces or
  parameter properties); `tsconfig.node.json` checks that. No UI framework: JungleFlasher's code sets control properties imperatively
  (`mtkWriteFlashButton->Enabled = false`, `logTextBox->AppendText(...)`), and the port keeps that shape
  so it can be read side by side with the source.
- **Browser APIs:** WebUSB (the adapter), File System Access (the working folder, saving dumps without a
  download prompt), IndexedDB (the key database, the working folder's handle), localStorage (the
  settings, under JungleFlasher's own value names). Chromium only; check for the APIs at startup and say
  what is missing.
- **Types:** `@types/w3c-web-usb` and `@types/wicg-file-system-access`.
- **Crypto:** AES-128 (`crypto.cpp`, used one block at a time, ECB and JungleFlasher's CBC wrappers),
  MD5 (`md5.cpp`) and the Hitachi firmware cipher, ported to synchronous TypeScript, not WebCrypto
  (which is async and has neither MD5 nor raw single-block AES).

## Layout

```
src/
  main.ts            startup: API checks, ?mock= (the simulator), Form1
  time.ts            sleep (Sleep), timeGetTime and Beep (through Web Audio)
  forms/             the WinForms-like runtime: Control, Button, Label, TextBox, CheckBox, RadioButton,
                     GroupBox, TabControl, ComboBox, ListBox, PictureBox, LinkLabel, DataGrid,
                     ContextMenu, MainMenu, ToolTip, Form (windows: moved, minimized, modal), MessageBox,
                     Application.DoEvents; windows.ts (the desktop's z-order, the active window, the
                     programs a modal window disables)
  app/               Form1: form1.ts (the class, its state, load and menus), ports.ts (the adapter,
                     WndProc, the port list), drives.ts (drive detection), kits.ts (the CK3i and CK3 Pro:
                     the kit list, power and tray hooks, the LCD menu), phat.ts (the Lite-On phat's
                     vendor primitives and X360USB packets), mtk.ts (MTK Flash 32), dvdkey.ts (DVDKey 32's
                     phat key and the files it saves), dvdkey32.ts (the DVDKey32 button), lo83info.ts
                     (LO83info, Import Key File), dummy.ts (the Dummy buttons), benq.ts (the BenQ VAD6038: the unlock, its
                     flash in vendor mode 0x73, the dump's save, AutoFlashBenq),
                     samsung.ts (the Samsung TS-H943: the Sammy unlock, its parallel flash in vendor mode
                     0x70, the dump's save, AutoFlashSamsung, the drive key's save and write, the key sector
                     repair), firmware.ts (FirmwareTool 32), keys.ts (Verify Key, the key database), keydb.ts
                     (the Key DataBase Viewer's menu items and button), jobs.ts (Job History, Load Last File,
                     Open Job Folder, Ctrl+F12's text view), serial.ts (RepairSourceSerial), kreon.ts (Kreon
                     images), keycr.ts (Key C/R, ReadKeyFromModePage25), slim.ts (the Lite-On slims'
                     vendor layer, D4S and D5S), slimsecure.ts (their unlock passwords, secure channel and
                     key challenge), slimflash.ts (Slim Unlock, the D4S online dump and write), slimkey.ts
                     (SlimKey), slimfw.ts (FirmwareTool 32's slim key sectors), hitachi.ts (the Hitachi
                     GDR3120L: Mode B, the tray, the options, the 47/59 and 79 unlocks), hitachiflash.ts (its
                     dumps, sector flash, auto-loads and sector diffs), hitachiop.ts (RunHitachiOperation),
                     hitachifw.ts (its revision and firmware checksums, FirmwareTool 32's Hitachi parts),
                     options.ts and optionsTab.ts (the Options tab and the firmware folder, PLAN decision 10:
                     the one hand-written design); index.ts loads them all
  dialogs/           the other nine forms' logic (FreeKey, FixSerial, DataBaseView, ...), and firmwareFolder.ts
                     (Set Firmware Folder: Ctrl+F5's dialog for the firmware folder, decision 10)
  usb/               device.ts (the UsbBackend: WebUSB or the simulator), libusb.ts (libusb 0.1's calls
                     over it: timeouts, the request lock), pl2303.ts (the kits' PL2303: Prolific's driver
                     requests, the CK3i's Portio* IOCTLs), sim/ (the simulated adapter, drives and kits;
                     sim/hitachi.ts is the GDR3120L's firmware, from ixtreme-hitachi, and hitachiimage.ts
                     its synthetic images)
  ata/               ata.ts: ata.cpp (register access, ATA and ATAPI PIO commands, its USB layer)
  firmware/          slot.ts (FirmwareSlot, the 0x958-byte record), the signatures, the genuine-firmware
                     hashes, the LT-Plus lookup, LTU keys, the slim key sector's cipher and drive hashes,
                     hitachi.ts (the Hitachi checksums and revision tables), memcmp/memcpy and paths for
                     ported code
  crypto/            aes.ts (crypto.cpp and the CBC wrappers), md5.ts (md5.cpp), hitachi.ts (Form1.cpp's
                     Hitachi firmware cipher, which also encrypts the BenQ unlock's blocks), slim.ts (the
                     slims' passwords and secure channel, shared by the app and the simulator)
  storage/           registry.ts (the registry: settings in localStorage), keydb.ts (the key database,
                     HKCU\JF_KeyDB, in memory and IndexedDB), folders.ts (the working folder and job
                     folders, and the key database's paths under it)
  shell/             the Windows XP desktop (PLAN decision 12, not from the decompilation): index.ts
                     (startShell), desktop.ts (its icons), taskbar.ts (the taskbar, Start menu and clock),
                     notepad.ts (Notepad: the log and the key database's report open in it), icons.ts,
                     shell.css
  dev/               reload.ts: the dev server's reload button (PLAN decision 11; main.ts loads it only
                     under npm run dev)
  generated/         written by tools/, never edited by hand: ui/<Form>.ts (each form's design, typed by
                     forms/design.ts), res/<Form>/ (the .resx images they import), data/ (the .inc
                     tables: form1_data.ts, freekey_arrays.ts)
tools/               gen.ts (npm run gen): designer.ts, resx.ts and emit.ts turn the decompilation's
                     forms into src/generated, inc.ts its .inc tables; reloadNotice.ts, vite.config.ts's
                     plugin that turns the dev server's hot updates off and tells the page of new code
tests/               Vitest; tests/hardware/ is `npm run test:hw` (real devices from Node, not in npm test)
docs/PLAN.md         the plan and its status
```

## The forms runtime

- WinForms' API keeps WinForms' names, PascalCase included (`button.Enabled`, `textBox.AppendText`,
  `DialogResult.OK`, `e.KeyCode === Keys.F5`), so a ported method reads like its source.
- A form is `class Form1 extends FormOf(design)` (forms/build.ts). That gives it a typed field per
  component, and hooks events to methods by the handler names in the design. A method keeps the
  original's name and starts with a comment naming its source method. Parameters it doesn't use start
  with `_`.
- Handlers may be async: use `await MessageBox.Show(...)` and `await dialog.ShowDialog(this)` where the
  original waited. As in WinForms, setting a property raises its Changed event, so port the code that
  sets the property and let the event follow; don't route around it.
- Strings where the original names itself with its version (the caption, the log's session
  header) use `APP_TITLE` (app/title.ts). Every other text is the original's.
- Form1 is split over modules: `app/form1.ts` declares the class, and each other module adds its
  methods with `declare module './form1' { interface Form1 { ... } }` and
  `Form1.prototype.X = async function (this: Form1) { ... }`. Import Form1 from `app/index.ts`.
- A drive operation (anything that talks to the adapter) runs through `this.runOperation(...)`, a queue,
  as the desktop's blocking UI thread ran them; inside one, call methods directly and never await
  `runOperation`. `Application::DoEvents()` is `await Application.DoEvents()`.
- `?dialog=<Form>` in the URL opens that dialog over the main window (`main.ts`), for checking how it
  looks.
- DOM tests start with `// @vitest-environment happy-dom`.

## Porting rules

- **Same UI.** Layouts come from the designer code through `tools/`, not by hand: positions, sizes, texts,
  fonts, tab order, visibility and enabled state as `InitializeComponent` sets them. Fix a layout by
  fixing the generator. The one exception is the Options tab (`app/optionsTab.ts`, docs/PLAN.md decision 10),
  the user's addition: JungleFlasherWeb's own settings go there, not onto JungleFlasher's tabs. The desktop
  around the windows (`src/shell`, decision 12) is the user's addition too, written by hand: it adds nothing to
  JungleFlasher's windows, and its artwork is drawn for it, none of it Windows'. A control for something the web
  version can't do stays where it is, disabled,
  with the original's tooltip (or none, if it had none): tooltips on JungleFlasher's controls are always the
  original's, word for word, so a control reads as it did if it is ever enabled again (the user's rule,
  2026-12-14).
- **Same names.** A TypeScript function keeps the decompilation's method name, and a control its field
  name, so either can be found from the other. Each ported function starts with a comment naming its
  source method.
- **Same behaviour and texts.** Log lines, message box texts, captions and status labels are
  JungleFlasher's, word for word, including its spacing and `\r\n`s (the log is a textarea). Drop only
  what can't exist in a browser: the PC port and WinAPI paths, COM ports, the kernel driver, the
  registry, Explorer verbs, a second instance. Say in the comment what was dropped and why.
- **The original's bugs stay** unless `docs/PLAN.md` ("Bugs in the original") records that the user
  decided to fix one; a fix is logged in the plan as a JungleFlasherWeb change. Code that the original
  can't reach (no callers, or a UI path that is always disabled) is not ported; the plan lists it.
- **Keep JungleFlasherEx's fixes**, the SPI wait above all: `Wait{Phat,Slim,Slim2}SpiStatus` keep polling
  for at least 30 s as well as their count, a failed erase logs "Erase did not complete!" and stops the
  write, and a failed page logs "Write failed at bank N, page N" (decompilation, docs/STATUS.md).
- **Async.** Every USB transfer is a promise, so everything above the transport is `async`; `Sleep` is
  `await sleep(ms)`, `timeGetTime` is `performance.now()`. One operation at a time: the transport holds a
  lock around each request/reply pair, and a long operation holds the app's operation lock and disables
  the buttons JungleFlasher disables.
- **Timeouts.** WebUSB transfers have none: race them against JungleFlasher's timeouts (2 s to 15 s) and,
  on expiry, reset or reopen the device so no stale reply is left queued.
- **Data files keep their format.** What the app saves (dumps, `Key.bin`, `Inquiry.bin`,
  `Identify.bin`, `Serial.bin`, `Dummy.bin`, the key database CSV with its header) must be byte for byte
  what desktop JungleFlasher saves, so either can open the other's files. Ask before changing one. Logs
  may change.

## Safety

- **Never print DVD key bytes**, in chat, logs of tool runs, commit messages or test output. Test
  fixtures built from real dumps stay outside the repository; tests compare hashes, not bytes.
- **No firmware images in the app** (the user's rule, 2026-12-12). iXtreme, LT-Plus and stock images,
  and drive dumps, never go into the repository, the build, `src/generated/`, the tests or anything the app
  downloads: the user supplies them. The app recognises them by the hashes JungleFlasher has (MD5);
  hashes are fine to include. Tests and the simulator build synthetic images from JungleFlasher's own
  tables (signatures, templates) plus filler, never from a real image. JungleFlasher's own data tables
  (`form1_data.inc` and the like) are not firmware images and do go in (docs/PLAN.md, decision 7).
- **What goes in the repository:** JungleFlasher's secrets (the AES keys, IVs and session constants, the
  per-revision key-sector secrets, the bad-key string) are part of the port and go wherever the code needs
  them. Never commit DVD keys or data from the real drives and consoles we test with: dumps, `Key.bin`,
  `Inquiry.bin`, `Identify.bin`, `Serial.bin`, serials, barcodes. For anything else whose place in the
  repository is in doubt, ask the user before committing it, rather than leaving it out by rule.
- Real drives: erase and write can brick a drive. Never run an erase or write against real hardware
  unless the user asks for that run and is present; read-only steps (identify, flash ID, read) first.
- When a hardware test or run is finished, put the CK3i back in manual mode: Kit Functions off
  (unticking `kitFunctionsCheckBox` runs `DisableCk3i`, "CK3i: Disabled"), which switches the drive off and
  hands its power back to the kit's own controls. `stop()` in `tests/hardware/support.ts` does it for every
  hardware test, whatever happened before; after anything else that turned Kit Functions on, do it yourself.
- The adapter's release commands (`01`, `05`, `07`) hand the drive to Windows as a USB mass-storage
  device, which a browser can't reach. Send `01` only when the user disconnects the adapter or closes
  the page, never `05` or `07`; there is no WinAPI mode, so the Hitachi tab's Use Port I/O is always
  selected.
- Develop and test against the simulated adapter and drives (`src/usb/sim`, `?mock=...`).

## Commits and branches

- **Never commit or push without the user's approval.** When a piece of work is done, say so, show what
  would be committed, and ask; one approval covers one commit. Approval of a plan or task is not approval
  to commit it.
- Work on `master`. No new branches unless the user asks for one.
- Commit messages end with a `Co-Authored-By: <model name> <noreply@anthropic.com>` trailer naming the
  model in use.

## Commands

```
npm install
npm run dev           # Vite dev server, http://localhost:5173 (from phase 2: ?mock=liteon-phat, a simulated drive);
                      # it never reloads the page: a reload button shows when the code changes (PLAN decision 11)
npm test              # Vitest
npm run test:hw       # the hardware tests (tests/hardware/README.md): close the page first; JF_HW_KIT=1 adds
                      # the CK3i's power and tray, JF_HW_SOAK=N power cycles, JF_HW_NO_DEVICES=1 a dry run,
                      # JF_HW_WRITE=1 the Lite-On flash round trip (ERASES AND WRITES the drive; only when
                      # the user asks for that run), JF_HW_SIM=1 that round trip on the simulator
npm run typecheck     # tsc on tsconfig.json (src) and tsconfig.node.json (tools, tests)
npm run lint          # ESLint
npm run format        # Prettier (format:check to check only; src/generated and *.md are left alone)
npm run build         # typecheck, then the static site in dist/
npm run gen           # regenerate src/generated from ..\JungleFlasherDecomp (or JF_DECOMP); master branch
npm run gen:check     # fail if src/generated is out of date
```

Before calling a change done: `npm test`, `npm run typecheck`, `npm run lint`, `npm run format:check`.
`.claude/launch.json` has the dev server for the browser pane (`dev`, port 5173).

Git here is 2.14 (Git Bash): no `git switch` or `git restore`; use `git checkout`.
