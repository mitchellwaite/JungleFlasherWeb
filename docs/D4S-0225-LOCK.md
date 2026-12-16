# The DG-16D4S 0225's flash lock

What was tested on a locked Lite-On DG-16D4S (firmware 0225, bare PCB) in December 2026, looking for a way to
unlock and rewrite it by software alone, through the X360USB PRO. None was found. This file records what was
measured, what was read in the firmware, and what is still open, so the search need not be repeated.

"Measured" means seen on the drive. "Read" means read in a disassembly of the stock 0225 image. "Inferred" is
marked as such. No drive data is reproduced here: no key bytes, serials or dumps.

## The short version

- The flash is a Winbond W25X20 with status register `8C` (SRP, BP1, BP0). No status write changes it. That is
  the W25X's hardware-protected mode: SRP set and /WP low. The pin was not measured (inferred from behaviour).
- The vendor mode is a buffer and an SPI transfer, nothing more: seven commands and a 512-byte buffer. The buffer
  is one page of the firmware's variables, but leaving the vendor mode restarts the firmware, which sets them
  again. A soft reset does not leave it. No other memory or register is reachable, and nothing executes the
  buffer.
- The firmware can lock the flash and cannot unlock it. On a locked drive its key and sector writers return
  without doing anything, which is why set-key fails.
- Two passes over the firmware's command handlers found no memory corruption or code execution bug. A third,
  over what a complete drive with a disc can reach, found none that matters: the CD code can overrun its tables,
  but only into scratch buffers.
- The key the console sees is 16 bytes of that variable page, loaded from the flash at every start.
- The remaining routes are physical (the Kamikaze drill, another PCB) or on the console's side (this PCB's key
  into the other console's keyvault, which needs that console's CPU key).

## The setup

- Drive: MediaTek MT1335WE (an 8051 with the SPI flash in the same package), bare PCB, no mechanics.
- Adapter: X360USB PRO in PortIO mode, driven from Node by `tests/hardware/d4s-unlock-probe.hw.test.ts`. A CK3i
  switches the drive's power; every run ends with a power cycle and Kit Functions off.
- Firmware files: the stock 0225 image as JungleFlasher's firmware pack has it, "scrambled" (what is in the
  flash) and "unscrambled" (what the CPU executes). They are not in the repository.

## The flash (measured)

| Test | Result |
| --- | --- |
| JEDEC ID (`9F`) | `EF 30 12`: W25X20 |
| RDSR (`05`) | `8C` |
| WREN (`06`) | `8E`; WEL survives RDID and the blocked reads; WRDI gives `8C` |
| WREN + WRSR `00`, `0C`, `80`, `8C`, `AC` | `8C` every time |
| EWSR (`50`) + WRSR | `8C` |
| WRSR `AC` with every value of the SPI command's flag and of LBA low | `8C`, or `8E` where the transfer is not framed as a WRSR |
| RDSR 3 to 7 ms after a WRSR | no busy bit: the flash did not start a write |
| WREN + page program of one `FF` byte in a blank page | `8C`: refused |

WEL is cleared after each refused write, so the flash received the command and rejected it. The adapter's
bridge did not swallow it (a read it does block leaves WEL set).

## The vendor mode (measured)

Entry: ATA command `89` with LBA low `D9`, status `72` afterwards. Nothing else enters it: every other LBA low
for `89` and `8D`, and every other command code with LBA low `D9`, is aborted (`51`, error `04`), except `E5`
(`50`). The intro is refused after a slow start and after an exit, until a power cycle.

All 256 command codes were tried inside it. These seven do something:

| Code | What it does |
| --- | --- |
| `68` | write one buffer byte (LBA mid and high: the address, LBA low: the data) |
| `91` | read one buffer byte (into LBA low) |
| `54` | write the buffer in bulk, PIO data-out; length is features + 256 x count |
| `D6` | read the buffer in bulk, PIO data-in; length is 256 x count |
| `1B` | run an SPI transfer from the buffer (features: bytes out, LBA mid and high: bytes in, count: a flag whose low two bits matter) |
| `06` | LBA low 0: status `31`, nothing else. LBA low not 0: an endless PIO data-in that replays the ATA FIFO; needs a power cycle |
| `F0` | leave: the ATAPI signature within 2 ms |

`90` gives the ATAPI signature and stays in the vendor mode. `54` and `D6` with count 0 hang the drive at `B2`
until a power cycle; a DEVICE RESET does not help.

A soft reset (SRST in the device control register) does not leave it either. The status stays `72`, the task
file gets most of a signature (count `01`, LBA `00 14 EB`), and the buffer keeps what was written: a byte
changed before the reset reads the same after it. `F0` is the only way out short of a power cycle.

The buffer is 512 bytes and nothing reaches past it:

- The byte commands' address is masked to 9 bits.
- A bulk read of 65,280 bytes returns the same 512 bytes 127 times.
- A bulk write of 1,024 bytes leaves only its second half.
- Filling the buffer with `RET`, or a NOP sled and `LJMP 0`, changes nothing: no command executes it.

Reads through the SPI transfer: opcodes `03` and `0B` return zeros. `3B` (dual output) is not blocked and
returns bits 7, 5, 3 and 1 of each byte, two flash bytes per byte read. Sampled that way, the flash matches the
scrambled stock image at `0x00000`, `0x00800`, `0x10000`, `0x1F000`, `0x20000`, `0x30000` and `0x3F000`; the key
area at `0x1FF00` holds data; `0x3D000`, `0x3E000` and `0x3E800` are blank.

The vendor mode's code is not in the flash image: none of its command codes, nor the intro, appear in it.
Whether it is mask ROM or plain hardware is not known, and it cannot read itself.

### The buffer is the firmware's variable page

The 512 bytes are the firmware's XDATA `0x8000` to `0x81FF`: on entry, offset `0x68` holds the last command
block the firmware received. The firmware's SPI routines use the same page as the SPI engine's buffer, and save
and restore their variables around each flash operation.

Writing there does not carry over to the firmware, because `F0` restarts it:

- About 300 ms after `F0` the firmware answers ATA and packet commands again, with no DEVICE RESET needed. Its
  first REQUEST SENSE is `06/29` (reset occurred). A command sent in the first milliseconds after `F0` leaves BSY
  set until a power cycle.
- Its reset entry clears IDATA `01` to `7F` and exactly this page (read).
- With the page left alone, filled with a pattern, or filled with `FF` before the exit, the firmware answers the
  same: IDENTIFY PACKET DEVICE matches the saved `Identify.bin` in all 512 bytes, and the other commands' results
  are identical.
- The firmware's "locked" flag is bit 0 of offset `0x2D`. It reads `81` in the vendor mode. Written back as `80`,
  it reads `80`; after the exit MODE SENSE page `26` reports the drive locked again. The firmware sets the flag
  from the flash's status register each time it starts.
- It refuses the intro until a power cycle, so the page cannot be read back after the exit.

## The firmware (read)

### The image

- Four 64 KB banks (Keil banking, P1.0 and P1.1). The first `0x3700` bytes of each bank are the common area.
  Calls between banks go through thunks there (`MOV DPTR,#addr` / `AJMP stub`).
- The unscrambled file is wrong for `0x2F183` to `0x2FCFF`, the end of bank 2. That sector is stored plain in the
  flash, so the unscrambled file has noise there and the scrambled file has the code. About 70 call targets are
  in it, including the lock's caller. For a disassembly, take those bytes from the scrambled file.
- Areas that are random in both files (`x3800`-`x3FFF` of each bank, `0x0F800`, `0x1D800`-`0x1FDFF`, `0x2FD00`,
  `0x3CC00`) are filler: nothing calls into them.

### Commands

Packet commands arrive as 12 bytes at XDATA `0x8068`. The dispatcher (bank 0, `1977`) knows: `00`, `03`, `12`,
`25`, `28`, `2B`, `43`, `55`, `5A`, `A3`, `A4`, `AD`, `BE`, `FD`. Anything else gets sense `05/81`. Outside
packets it knows the ATA commands `A1`, `E0`, `E1` and `EF`.

Every data-out is at most `0x80` bytes, received into one DRAM buffer at `0x1CFC` and parsed at fixed offsets.
DRAM is reached through ports (`0x4048`.., `0x405E`), so it is a separate space from XDATA and IDATA.

### Everything that touches the flash

The SPI routines are in bank 1 and run from a RAM overlay: read status (`6000`), write status `8C` (`7000`),
fast read (`8000`), read ID (`9000`), write enable and erase (`B000`), page program (`C000`).

- **The lock.** MODE SELECT page `26`, in an authenticated secure-channel session, erases the hook sectors
  `0x3D000` and `0x3E000` and, once they are blank, writes status `8C`. It is the only status write in the
  firmware: the value is a constant and nothing writes `00`. So a console or a factory tool locks the drive with
  one command, and the firmware has no way back.
- **The writers.** FD `05` (clear an item), `06` (set the key and other items), `07` (append a two-byte record),
  `09` (set the serial), MODE SELECT page `25` (write 16 bytes and verify) and page `3B` (a record). An item
  that is still blank is written with a page program. Anything else goes through one routine that rewrites a
  whole sector (bank 1, `4156`).
- **Why set-key fails here.** That routine's first instruction tests the locked flag (XDATA `0x802D` bit 0) and
  returns if it is set. The firmware sets the flag at start-up when the status register has SRP set. So on a
  locked drive the firmware does not even try: nothing is erased, and the copy of the key it keeps in DRAM is
  not changed either. MODE SELECT pages `25` and `26` also need the flag clear.
- **The hook.** FD `0F` `PLDS` with a 16-byte password jumps to code at `0x3E810`, if `0x3E800` is not blank.
  On this drive it is blank, so the command is refused (`05/55`). JungleFlasher's "Slim Unlock" is this command.

FD commands need `PLDS` in bytes 2 to 5. FD `04` reads items back (the lengths are clamped per item). FD `08`
reads a two-byte record or 96 bytes of DRAM.

### The secure channel

MODE SELECT pages `21`, `23` and `24` carry three AES blocks. Page `21` has one working command, 4: a DRAM read,
bounded to address + length <= `0x31B00`, 16 bytes at a time into a fixed 16-byte buffer. Commands 1 to 3 are
checked and then do nothing. There is no write.

### What needs a disc

SEND KEY, REPORT KEY, READ DVD STRUCTURE and mode pages `20`, `39`, `3C` and `3E` refuse without a disc
(`02/30` or not ready). A bare PCB cannot reach them.

## The handler audit

Asked: is there a bug in a handler that takes host data which gives a write to XDATA, IDATA or a register, or
code execution?

| Read | Result |
| --- | --- |
| Dispatcher, INQUIRY, REQUEST SENSE | fixed sizes; lengths clamped |
| MODE SELECT entry | list length 10 to 128 or refused |
| Pages `01`, `21`/`23`/`24`, `25`, `26`, `3A`, `3B` | fixed offsets and sizes; `3A` is a stub |
| FD dispatcher, `04` to `09`, `0F` | length <= 128, minimum per sub-command, fixed offsets |
| SEND KEY format 3 | exactly 12 bytes; needs a disc |
| Lock routine, reset entry | as described above |

See "The second pass" below for the rest.

## The second pass

Asked: is there a code execution bug, or a way to change the drive's state in RAM (the key it holds, the locked
flag)? None was found. What was done:

### Scans of the whole image

Run over the corrected listing, all four banks, filler excluded.

| Pattern | Found |
| --- | --- |
| Indirect jumps (`JMP @A+DPTR`) | Keil's library routines, and four switch tables in bank 0 whose index is checked or masked first |
| Block copies (`?C?COPY`, 235 calls) | every length is a constant in the code |
| Stores through a moving pointer in a loop | only the start-up code (clearing memory, Keil's initialised data) |
| Indexed stores to IDATA | none outside the compiler's stack frames |
| Indexed stores to XDATA | all bounded: 16-byte AES loops, the SPI buffer, servo tables |
| The 16-byte DRAM-to-XDATA loaders | three fixed destinations |
| Transfers to and from the host (17 set-ups) | DRAM addresses are constants or come from the firmware's page table |
| Data-out from the host (8 places) | always into DRAM `0x1CFC`, at most `0x80` bytes; the next variables start at `0x1D86` |
| DRAM byte writes (334 calls) | 175 at constant addresses; the other 159 are a fixed base plus an index, or a running pointer |

The last row is the weakest. The 159 were grouped by their base address (the serial, the item mirrors, the
scratch area at `0x1D86`, the tables at `0x0AE8` and `0x14E8`), and the index was not traced at every one. The
running pointers are in routines that build tables from the disc's state, with a count that comes from the disc.

### Handlers read

| Read | Result |
| --- | --- |
| MODE SENSE: entry, page table, common tail | the length is the smaller of the allocation length and a fixed page length; the source is a fixed DRAM address per page |
| MODE SENSE pages `25`, `26`, `38`, `3B`, `3D` | built from fixed addresses; page `26` returns the locked flag |
| The second MODE SELECT handler (bank 2, `BC04`; every other command gets "becoming ready" there) | the same length checks; pages `21`, `23`, `24`, `3B` only |
| The sector rewriter's entry and its table of cases | returns at once when locked (above); the cases were not read: a locked drive cannot reach them |
| The transfer set-up and receive (`C626`, `D673`) | the length is rounded up to even and handed to the host interface's counters |
| SET FEATURES (`EF`) | only "set transfer mode" with a listed mode; one fixed DRAM byte |
| IDENTIFY PACKET DEVICE (`A1`), `E0`, `E1`, others | no host data |
| SEND KEY formats 1 and 3, REPORT KEY | exact lengths (16 and 12 bytes) or refused; no data-out in REPORT KEY |
| Mode pages `20`, `39`, `3C`, `3E` | their entries only: fixed offsets, range checks on the values |

### Where data becomes code

- The firmware copies each SPI routine (`0xC00` bytes) from the flash to XDATA `0xC000` before every flash
  operation, then calls the routine's own address. So the controller must map that RAM over the code while the
  flash is busy (inferred), and the overlay is the one place where RAM is executed. The source addresses are
  constants, it is rewritten before each use, and nothing found writes there with host data.
- The vendor mode's buffer ends at `0x81FF` and cannot reach it.
- The FD `0F` hook jumps into the flash, and only when the flash holds one.

### The pins

No port pin or register in the image looks like the flash's /WP. P1.5 is set in every SPI routine and never
cleared. Register `0x4ACD` bit 1 is switched around every SPI operation, but it sits with the host interface's
registers and its meaning was not established.

### Not read

- The sector rewriter's cases and the rest of the key writers behind it.
- The disc commands and the disc code. "The third pass" below reads them. The servo code, which is most of the
  image, is covered by the scans only.
- The interrupt handlers.
- The vendor mode itself: it is not in the image, so it was tested from outside only.

### Not tried

- The start-up window: a command sent a few milliseconds after `F0` hangs the interface. What the firmware does
  in that state was not looked into.
- Anything physical: the /WP line, glitching the supply or the clock.

## The third pass: a full drive

Asked: a complete drive can take a disc, which reaches code a bare PCB cannot. Does that give a way in? None
was found. Everything here was read in the disassembly unless marked as measured.

### Where the key is at run time

- At start-up the firmware (bank 2, `9414`) reads the flash sector at `0x2A000` and picks 16 bytes scattered
  through it: byte i is at offset 16 x p[i] + i, where p is a table the firmware computes (not read).
- It runs them through the AES engine with a key that is a constant in the firmware (bank 1, `EFF0`), XORs each
  byte with its index, and keeps the result at XDATA `0x807F` to `0x808E`. The console's authentication (MODE
  SELECT page `3B`; bank 2, `59F4` on) takes the key from there.
- Measured: offset `0x7F` to `0x8E` of the vendor mode's buffer, each byte XORed with its index, equals the saved
  `Key.bin` in 16 of 16 bytes (eight reads in a row). One position sometimes returned the previous byte on a
  first read; that is a glitch of the probe's byte read, not of the drive.
- So the key the console sees is 16 bytes in the page the vendor mode can write. What is missing is a way back
  to the firmware that does not restart it, or a write to that page while the firmware runs.
- The official set-key path (page `3B`) does put the new key at `0x807F` first. It then calls the sector
  rewriter, which returns at once on a locked drive, and reloads the key from the flash.

### Commands that need a disc

| Read | Result |
| --- | --- |
| READ DVD STRUCTURE formats 0 to 4 | fixed DRAM buffers; length clamped to `0x800` (4 for format 1; the BCA's own length, at most `0x101`) |
| READ DVD STRUCTURE, the Xbox form (security sector, BCA) | fixed buffer; length clamped to `0x664` |
| SEND KEY, REPORT KEY | CSS is in hardware registers; every format has one fixed size |
| Mode page `3E` (challenge and response) | looks the host's challenge up in the disc's table, measures the disc, stores the result at fixed addresses |
| Mode pages `20`, `39`, `3C` | fixed offsets into the data-out buffer; results at fixed addresses |
| READ TOC | formats 0, 1, 2 and 5; the answer is built from the CD's table of contents (below) |
| READ(10), READ CD, SEEK, READ CAPACITY | their entries only: they program the decoder and write no table |

### What the firmware takes from the disc

- **The Xbox security sector.** A fixed 2,048-byte buffer (DRAM `0x3B78`). The challenge table copied out of it
  is always 207 bytes (23 entries of 9). The entry count comes from the disc, but it is cut to 23 (or 21) bits
  of a mask before the sorted copy is built. Page `3E`'s lookup uses the count as it is, with an 8-bit offset:
  with a count above 23 it compares against the 56 bytes after the table, which are the start of the sorted
  copy. That is a read, not a write.
- **The DVD lead-in** (physical format, manufacturing data, disc key, BCA): fixed buffers and fixed lengths. The
  BCA's length is a 4-bit field of a hardware register.
- **The CD table of contents.** The one place without bounds:
  - The TOC table (DRAM `0x0AE8`, `0xA00` bytes, 6 bytes an entry) is checked after each session, not inside
    one. First and last track numbers come from the disc as bytes.
  - The track table built from it (`0x14E8`) has no check. It grows 12 bytes for each change of track type and
    about 24 for each session. It walks track numbers below 100 only.
  - READ TOC's full-TOC answer (`0x1D86`) has no check: 11 bytes an entry.
- **What a crafted CD could do with that.** It needs a lead-in written raw: about 100 tracks of alternating
  type over 25 or more sessions. The tables then run a few kilobytes past their space, into the BCA buffer, the
  host's data-out buffer, the scratch area and the DVD lead-in buffers. All of those are idle or rewritten
  before use while a CD is loaded. The firmware's copies of the key sector's items (`0x578E` to `0x58B6`) are
  15 KB further on, out of reach.
- All of it is DRAM. DRAM holds data, not 8051 memory: nothing in it is executed, and no address is taken from
  it.

### The one link from DRAM back to 8051 memory

The firmware saves the variable page to DRAM `0x1D86` before a flash operation and restores it afterwards. That
is the scratch area the CD code can overrun, so a restore without a save would let a disc set the whole page,
the key and the locked flag included. There are eight save and restore pairs. Every restore follows its own
save in the same routine, with interrupts off and nothing in between but the SPI routine.

### Not read, not tried

- Where the decoder puts a disc's sectors in DRAM for READ and READ CD. That is set through hardware registers
  whose meaning is not known, so it could not be judged from the code.
- The servo code.
- A link reset (COMRESET) from the vendor mode. No adapter request is known to send one: the adapter's own
  command `02` (take the drive) leaves the drive's registers and sense data as they were (measured).

### The soft reset (measured)

The idea: leave the vendor mode by a soft reset instead of `F0`. If the firmware came back without restarting,
a key written at offset `0x7F` would hold until the next power cycle.

- The adapter's register 8 reads the same as the status register, so it is the alternate status, and writing
  it is the device control register. JungleFlasher never uses it. Register 9 does not answer.
- With the firmware running, a soft reset through it works: status `90` while SRST is set, the ATAPI signature
  12 ms after it is cleared. The firmware does not restart: the next REQUEST SENSE is `00/00`, where the
  restart after `F0` gives `06/29`.
- From the vendor mode, with the locked flag cleared as a marker: the drive stays in the vendor mode (see "The
  vendor mode"), the marker still reads back, and the firmware does not come back.

So there is no such exit. The vendor mode ends with `F0`, which restarts the firmware, or with the power.

A reset cannot cut a firmware handler short either (read). The stack pointer is set in three places: the
start-up code, and the entries of the two main loops, which only the start-up code reaches. So a handler that
has started runs to its end. The set-key handler cannot be stopped between writing the new key to the variable
page and reloading the old one from the flash.

## Sources that could not be checked

Vendor listings and forum posts describe 0225 and 0401 boards as "hardware locked", say Team Xecuter's answer
was a replacement controller with write protection disabled, and describe the Kamikaze drill as cutting the
write-protect line inside the package. Team Xecuter's site is gone and the forum thread refused the request, so
these are unverified. They agree with what was measured.

## Doing it again

- The probe: `tests/hardware/d4s-unlock-probe.hw.test.ts`, run with
  `npx vitest run --config vitest.hardware.config.ts tests/hardware/d4s-unlock-probe.hw.test.ts`,
  `JF_HW_D4S_PROBE=<experiments>` and `JF_HW_D4S_OUT=<a folder outside the repository>`. Its header lists the
  experiments. It sends no erase; its only page program is one `FF` byte into a blank page.
- If the adapter's PortIO function (`11D4:8333`) is missing after a hang or a reboot, replug the adapter.
- The adapter's register 8 (request `28` to read, `18` to write) is the alternate status and device control
  register. A read of register 9 times out; the adapter carried on once the device was reopened.
- The disassembly: IDA headless, processor 8051, four 64 KB segments, the thunks named from the common area, and
  Keil's switch tables followed (`?C?CCASE` at `108E`: 3-byte entries; `?C?ICASE` at `10B4`: 4-byte entries).
