# The DG-16D5S: vendor mode and firmware dump research

Working notes, started 2026-12-13. The goal: get the user's stock Lite-On DG-16D5S PCB (firmware 1532) into
vendor mode and/or dump its firmware, through the X360USB PRO, as a first step towards reprogramming original
D5S PCBs. No dump of a stock D5S firmware is known to exist.

**Status: parked by the user on 2026-12-14.** Nothing opened the drive. Every test so far was on the bare PCB,
which never finishes starting, so further testing may need the rest of the drive mechanism: see "What is
left", item 1.

"Measured" means seen on the drive. "Read" means read in code (JungleFlasher's decompilation, J-Runner's source,
the 360 Lizard toolbox, a firmware disassembly). "Inferred" is marked as such. No drive data is reproduced here:
no key bytes, serials, barcodes or dumps. What the probe reads from the drive is kept in
`tests/firmware/slim-d5s/probe/` (git-ignored).

## The setup

- Drive: the user's DG-16D5S PCB, firmware 1532, bare (no mechanics), on the X360USB PRO in PortIO mode. A CK3i
  switches its power.
- Known for this drive: the console's `Key.bin` and `C-R.bin` (`tests/firmware/slim-d5s/`).
- The probe: `tests/hardware/d5s-probe.hw.test.ts` (see "Doing it again").

## What was known before the first probe run

### The chip (read: c4eva's LTU release notes, in JungleFlasher's firmware pack)

- The D5S's controller is a MediaTek MT1332. c4eva's "LT Ultimate" notes call it "the most secure chip used in
  the 360 to date" and say Lite-On moved "the dvdkey, AES routines and realtime firmware checks into the drive
  CPU". LTU was written for a replacement PCB (Team Xecuter's LTU board), needs "no firmware dump of source
  drive", and takes the DVD key and the console's challenge/response data instead.
- The firmware pack has stock dumps of every DG-16D4S revision (9504, 0272, 0225, 0401, 1071) and none of a D5S
  (1175, 1532).
- Image headers (the first 16 bytes of a 256 KB flash image, which are the scrambled reset vector): LTU images
  for the TX LTU board start `4D AF E6 6F`; DG-16D4S images start `09 xx xx 2B`; phat (DG-16D2S) and LTU2 images
  start `18 B2 1F 3A`. So the LTU board's controller scrambles differently from the D4S's MT1335WE. The 360
  Lizard's firmware parser calls `4DAFE66F..` "DG16D5S 1175" and anything starting `4DAFA16F` "DG16D5S 1532".
  Inferred: the LTU board carries the D5S's controller family, and a real D5S flash image would start `4D AF`.

### JungleFlasher's "Slim2" layer (read: the decompilation; ported in `src/app/slim.ts`)

JungleFlasher has a second slim vendor layer, used when the drive reports DG-16D5S:

| Step | D4S ("Slim") | D5S ("Slim2") |
| --- | --- | --- |
| Unlock packet | FD 0F 'PLDS' 'w', 16-byte password | FD 0F 'PLDS' 00, 16-byte password |
| Password | AES of INQUIRY bytes 96-111 with the D4S key | the same with a second key |
| Vendor intro | command `89`, LBA low `D9` | command `8D`, LBA low `79` |
| Write / read a buffer byte | `68` / `91` | `52` / `1F` |
| SPI transfer | `1B` | `C2` |
| Outro | `F0` | `BE` |
| Adapter packets | `70`-`77` | `80`-`87` |

Whether this is the MT1332's own vendor mode or something c4eva's LTU firmware emulates is not known from the
code. The earlier hardware session recorded that this PCB's vendor mode "can't be reached".

### The secure channel (read: JungleFlasher, the Lizard toolbox; measured on this PCB for the six RAM blocks)

- Authentication on a D5S is MODE SELECT page `28` (74 bytes) with the DVD key (`VerifySlimDriveKey`; the
  Lizard's `auth28`); on a D4S it is page `3B`. The host picks the session key.
- After it, MODE SELECT pages `21`, `23` and `24` carry three AES-CBC blocks (session key, zeros, a 16-byte
  command), answered through MODE SENSE.
  - Page `21`, command 4: read 16 bytes of the drive's DRAM at a 32-bit address. This is the "RAM data"
    JungleFlasher grabs when it builds an LTU or LTU2 image (`GrabRamData`): on a D5S, `0x2B460`, `0x2B470`
    (the serial) and `0x308D0` to `0x30990`. On the D4S 0225 the firmware bounds it to address + length <=
    `0x31B00` (docs/D4S-0225-LOCK.md).
  - Page `23`: "the drive's hashes". JungleFlasher asks for 16 of them (command bytes 13 = 16, 14 = 0..15) and
    matches them against per-revision tables to tell which firmware a D4S runs.
  - Page `24` (command bytes 13 = 16, 14 = 1): after it, JungleFlasher reads DRAM `0x1000`-`0x1FFF` and gets a
    4 KB flash sector (SlimKey's key sector on a D4S). So on a D4S the secure channel can copy flash into DRAM
    and read it out.
- Never to be sent while probing: MODE SELECT pages `25` (key write), `26` (on the D4S: erases the hook sectors
  and locks the flash), `2B` (`WriteDriveKeySlim2`), `3B` records, and FD sub-commands 05, 06, 07, 09 (writers).

### The console's firmware challenges (read: J-Runner's source)

- `fcrt.bin` (0x4000 bytes in the console's NAND): a 0x140-byte header (IV at 0x100, SHA-1 at 0x12C), then
  AES-CBC data under the CPU key: 502 entries of 32 bytes, a 16-byte challenge block and a 16-byte response.
- `C-R.bin` (what JungleFlasher's Key C/R takes): the same 502 entries cut to 19 bytes each (challenge bytes 0,
  1 and 15, then the 16 response bytes), shuffled, and scrambled the way a phat Lite-On flash image is (XOR
  with a key stream, bits swapped), ready to sit at `0x2D900` of an LTU2 image. So only three bytes of each
  challenge vary.
- Which command carries a challenge to the drive is not known yet. Inferred: one of the secure-channel pages.

## Ideas, in the order they will be tried

1. Map what the firmware answers: INQUIRY, IDENTIFY, every MODE SENSE page, every packet opcode with a zeroed
   command block.
2. The DRAM read (page 21, command 4) over its whole range: what is there, and where it stops.
3. Page 24 and page 23 on the D5S: do they exist, what do their parameters select. If page 24 can load any flash
   sector into DRAM, that is a firmware dump. If page 23 can hash a short enough range, that is a dump by
   brute force.
4. The ATA side: the Slim and Slim2 intros, then every (command, LBA low) pair, as was done for the D4S.

## Results of the first session (2026-12-13)

Everything sent to the drive so far was read-only. The drive came back after every CK3i power cycle
(identified in about 1.1 s). Probe: `tests/hardware/d5s-probe.hw.test.ts`, output in
`tests/firmware/slim-d5s/probe/` (git-ignored; read `probe-progress.log`, vitest hides console output).

### The live drive

- Identifies as `PLDS DG-16D5S 1532`. INQUIRY C0 gives 116 bytes with the barcode.
- MODE SENSE pages that answer: 01, 21, 23, 24, 25, 27, 28, 29, 2B, 38, 3D. Need a disc (2/04/01): 20, 39, 3C,
  3E. 3B: 5/80/00. Everything else 5/24/00, including 26 and 3A: the D4S lock page 26 does not exist here.
  Page 27 has a 22-byte payload (`03 ... 30 00 ...`), page 29 has 32 zero bytes. Neither was written to.
- Page 28 key challenge with the console's key verifies (`VerifySlimDriveKey`).
- Page 21 command 4 (DRAM read): lengths 0, 1, 2, 4 refused; 8 to 16 return the bytes; longer lengths return one
  16-byte block that looks like a CBC-MAC over the range. Commands 0-3, 5-8, 10, 80, FF refused. Bound is
  address + length <= 0x31B00, the same as the D4S.
- Page 23 (hashes): command bytes 0-11 and 15 are ignored; byte 13 accepts only 00, 02, 04, 08, 10; with
  byte 13 = 10, byte 14 accepts 00-0F (16 different answers), stable across repeats and re-authentication.
- Full DRAM sweep 0-0x31B00 (12,720 blocks, 536 s, no failures): `dram-000000-031B00.bin`. With a bare PCB it
  is nearly empty: 0-0x2B1FF all zero (the disc buffer); data only in 0x2B200-0x2CE60 and 0x30870-0x31B00
  (about 2,750 non-zero bytes). Not analysed yet. When analysing, search for the DVD key, never print it.

### C-R.bin and the FCRT

- `fcrt.bin`: 0x4000 bytes, header 0x140, AES-CBC under the CPU key, 502 entries of 16-byte challenge +
  16-byte response. `C-R.bin` (9538 = 502 x 19 bytes) keeps challenge bytes 0, 1, 15 and the response,
  shuffled and scrambled for 0x2D900 of an LTU2 image. The challenges are uniformly random, so the response
  most likely depends on a secret in the chip, not on a hash of a host-chosen range (an inference). Which
  command carries the challenge is not known (pages 27 and 29 are candidates, untested).

### The console's own drive updater (the main lead)

Source: `su20076000_00000000` from xeBuild 17559 (13604 and 15574 have the same tables and keys).

- `$flash_oddupd1/2/3.xex` each hold a 256 KB `FIRMWARE` resource. They are byte-for-byte the scene's stock
  images: oddupd1 = `Orig-0272.bin` (D4S), oddupd2 = BenQ `orig-04421C-A020.bin`, oddupd3 = Lite-On phat
  `orig-02510C-1c000.bin` (MD5 matches). There is no D5S payload in any of the three packages.
- **Correction:** an earlier note in the session said the console updated D5S drives from 1175 to 1532. That
  was an assumption with no source, and the packages above argue against it. As far as anything here shows,
  1175 and 1532 are two factory revisions.
- The updater code is in `$flash_systemupdate2pre.xex` (PE name `systemupdate2prefc.dll`, base 0x98200000).
  Which payload goes to which drive (table at 0x3510): DG-16D4S 9504/J504 -> 1, DG-16D2S 7485/8385/9345 -> 3,
  VAD6038-64930C and "SATA DVD-ROM 6243" -> 2, TS-H943A ms25/ms28 -> 4.
- A second table (0x46E8, 17 entries, matched on INQUIRY's product field) picks the updater class:
  `DG-16D5S` -> **Z2**, DG-16D4S (J474, J504, 9504, A175, 0175) -> Z1, DG-16D2S -> J9, VAD6038 -> J8.
  So the console has a complete flashing class for the D5S even though it ships no image for it.
- Z1 and Z2 share one transport class (ATA vendor commands through IOCTL_IDE_PASS_THROUGH), driven by a
  7-byte parameter block: intro, outro, read byte, write byte, bulk write, SPI exec, the intro's LBA low.
  - Z1 (D4S): `89 F0 91 68 54 1B D9`
  - Z2 (D5S): `8D BE 1F 52 91 C2 79`

  These are JungleFlasher's Slim and Slim2 command bytes, so JungleFlasher's Slim2 layer is the console's D5S
  path. After the intro the status register must read 0x72 (kept as the "ready" status for later waits);
  0x51 means refused (the code then sends the outro and returns access denied). The outro is followed by a
  500 ms sleep.
- Both use one serial-flash class with opcodes `9F 05 01 03 02 04 06 20 D8 C7` (RDID, RDSR, WRSR, READ, PP,
  WRDI, WREN, 4K erase, 64K erase, chip erase), 4 KB sectors over 0x40000 bytes, with a per-sector "skip"
  test and a read-back verify. So a D5S in vendor mode should take READ (03) for a full dump.
- Unlock before the intro: `FD 0F 'PLDS'` + 16 bytes = AES-128-CBC of INQUIRY (C0, 116 bytes) bytes 96-111.
  The key goes through `XeKeysSetKey(0x47)`, which unwraps it with the 1BL key: AES-ECB-decrypt(1BL key, the
  updater's Z1 blob `1C32BC06...`) equals JungleFlasher's `SLIM_UNLOCK_KEY` exactly (checked). Z1's IV is
  10..1F.
- **The Z2 key slot is 16 zero bytes** in 13604, 15574 and 17559, and its IV is 20..2F. JungleFlasher uses
  `SLIM2_UNLOCK_KEY` (`F7B3CCD6...`) with IV 10..1F for the D5S. Where JungleFlasher's key comes from is not
  known (it may be c4eva's own key for LTU2 boards, not the stock drive's), so whether it opens a stock D5S
  was the open question (answered below: this firmware has no `FD` command at all).
- `FD 09` with 20 bytes writes the drive's serial number (the updater's `sn  ` property). It stays on the
  never-send list.
- The other classes, for reference: J8 (BenQ) sends `FD 0F 'BENQ'` and tries up to 3,430 candidate passwords;
  J9 (Lite-On phat) patches the image inside the hypervisor (`MM2C` payload) so the key never leaves it.

### What the first session left open

It ended with three things not run (the `opcodes`, `intro` and `p24` experiments) and one question: does
JungleFlasher's D5S password, or the console's, open a stock D5S. The second session answers them below.

To rebuild the decompilation: extract the package (STFS), `xex1tool -b` on `$flash_systemupdate2pre.xex`,
load the basefile in headless IDA as a binary, PowerPC big-endian, at 0x98200000 (`.pdata` at 0xB800 gives the
functions; the import address table is 147 kernel ordinals at 0x400). The scripts and output were in the
session's scratchpad (`ida\an.py`, `ida\su2pre.c`), which is not durable.

## Results of the second session (2026-12-13 and 14)

### The short version

- The stock 1532 firmware refuses the vendor intro and has no unlock command. `FD` is not among the packet
  opcodes it knows, so neither JungleFlasher's "Slim Unlock" nor the console updater's own unlock can reach it.
- No other packet opcode and no other ATA command opens the vendor mode (every command code with every LBA
  low value was sent), and there is no window for the intro right after power on.
- The secure channel gives no way to read the flash: page 24 exists but puts no flash data in the readable
  RAM, and pages 23 and 24 return a MAC over the whole firmware, not a readable range.
- Everything sent was read-only, except the page `2B` key write the user asked for, which the drive refused.
  The drive answered normally after every power cycle.
- One thing is not settled: the bare PCB never finishes starting ("becoming ready" for as long as it was
  watched). Whether a drive with its mechanics attached answers `FD` differently is not known.

### The intro (measured)

- The console's sequence, DEVICE RESET then `8D` with LBA low `79`: status `51`, error `04` (aborted). That is
  the answer the console's updater treats as "locked" (it sends the outro and returns access denied).
- After the refused intro the drive keeps working; a power cycle was done anyway.
- The intro sent every millisecond or so from the moment the CK3i switches the drive on (4,635 tries in 4 s,
  and 2,135 with a DEVICE RESET before each): the registers read `80` until 150 ms, and the first answer, at
  152 ms, is already `51`. So the drive is on the bus 150 ms after power on, and there is no early window.
- `8D` and `89` with each of the 256 LBA low values, and every other ATA command code with LBA low `79` and
  with `D9` (left out: `08`, `90`, `A0`, `A1`, `E0`, `E1`, `EC`, `EF`): all aborted, except `E5` (CHECK POWER
  MODE, `50`). The other registers were zero in every try. The whole grid was done later (below).

### The unlock (measured)

`FD 0F 'PLDS'` + a 16-byte password was sent with nine passwords, each on a freshly power-cycled drive, with
the power-on unit attention cleared first: JungleFlasher's D5S key with IV 10.. and with IV 20..; the key the
console would get from its all-zero Z2 slot (the slot unwrapped the way `XeKeysSetKey` unwraps the Z1 slot)
with each IV; an all-zero key with each IV; JungleFlasher's D4S key with command byte 6 = `77` and = `00`;
JungleFlasher's D5S key with byte 6 = `77`. Then with JungleFlasher's password in five more states: after the
page 28 key authentication (and the console's key the same way), after 45 s of waiting, after START STOP UNIT
(itself refused), after STANDBY IMMEDIATE, and with a wrong signature in place of `PLDS`.

- Every one: status `51`, sense `5/81/00`, and **no data phase**. The drive refuses the command block before
  it asks for the 16 password bytes, so no password was ever looked at.
- `5/81/00` is this firmware's answer to an opcode it does not know (below). So the password is not wrong:
  the command is not there.
- A lesson for later runs: without the TEST UNIT READY first, REQUEST SENSE after the refusal reports the
  pending unit attention (`6/29/00`) and hides the real sense.

### What the firmware knows (measured)

Every packet opcode was sent once with a zeroed command block (`55` and `15` left out: they need data).

| Answer | Opcodes |
| --- | --- |
| Works | `00`, `03`, `5A`, `55` (the secure channel uses it), `12` in the console's form (below) |
| `2/04/01`, becoming ready | `25`, `28`, `2B`, `43`, `A3`, `A4`, `AD`, `BE` |
| `5/81/00` | everything else from `01` to `FF`, the whole vendor range `C0`-`FF` included |

- That is the DG-16D4S 0225's list exactly (docs/D4S-0225-LOCK.md: `00 03 12 25 28 2B 43 55 5A A3 A4 AD BE
  FD`, "anything else gets sense 05/81") **minus `FD`**. On the D4S 0225 `FD 0F` reaches its handler and is
  refused there with `05/55`; here it gets the unknown-opcode answer.
- INQUIRY with control byte `C0` and 116 bytes (the console's form, and JungleFlasher's) works. A plain
  INQUIRY of 36 bytes is refused: `6/29/00` as the first command after power on, `5/55/00` later.
- ATA commands the firmware takes: `A0`, `A1`, `08`, `E0`, `E5` (and, not sent here, `E1` and `EF` by analogy
  with the D4S).
- TEST UNIT READY says `2/04/01` (becoming ready) from power on for at least 45 s: with no mechanics the
  firmware never gets past its start-up. The secure channel works in that state.
- Caveat (inferred): the D4S 0225 firmware has a second command handler in which only MODE SELECT works and
  every other command gets "becoming ready" (docs/D4S-0225-LOCK.md; when it runs was not recorded). If the
  D5S has a reduced handler for a drive that has not finished starting, and it is what answered here, `FD`
  could exist in the full handler and be unreachable on a bare PCB. The opcode list above matches the D4S's
  full handler, which argues against that, but it was not tested: it needs the PCB on its mechanics.

### The secure channel (measured, and read in the D4S 0225 firmware)

- Page 24 with JungleFlasher's parameters (command bytes 13 = 16, 14 = 1) is accepted. Its answer is not on
  page 21, where JungleFlasher reads it on a D4S (16 zero bytes there): it is in page 24's own buffer, three
  AES blocks (the session constant, a 16-byte result, the command echoed).
- A full RAM dump after it differs from the one before in those 48 bytes only (the page 24 buffer, at
  `0x2B79A`). DRAM `0x1000`-`0x1FFF`, where a D4S leaves flash sector `0x3E000` after page 24, stays zero. So
  on the D5S page 24 copies no flash into the RAM the channel can read.
- What pages 23 and 24 compute, read in the D4S 0225 firmware by the first session's background agent (its
  scripts survived; its simulation reproduces JungleFlasher's `hashB0`-`B3`, `hashC0` and `hashC1` from the
  0225 image, which confirms it): an AES-CBC-MAC, under the session key the host chose, over bytes sampled
  from all four 64 KB banks as the CPU sees them. Command byte 12 = 0: every (byte 13)-th byte starting at
  offset (byte 14). Byte 12 = 1: every (byte 13)-th 16-byte block starting at block (byte 14). Page 24 is the
  same with the sectors page 23 skips taken from a raw copy of the flash.
- Measured on the D5S, the parameters behave the same way: byte 13 accepts 00, 02, 04, 08 and 10 only; with
  byte 13 = 10, byte 14 accepts 00 to 0F; byte 12 = 1 gives a different answer and `FF` is refused.
- So these pages cannot read the flash: every answer is a MAC over at least 15 KB of it, and nothing selects
  a short range or a prefix. They could check a candidate image against the drive, if one ever exists.
- Page 21's DRAM read is the only reader, bounded to `0x31B00`, and the firmware's code is not in DRAM.

### What is in the DRAM (measured; bare PCB)

- `0x00000`-`0x2B1FF`: zeros (the disc buffer). `0x2B200`: the IDENTIFY PACKET DEVICE data. `0x2B400`: the
  INQUIRY data, with the serial block at `0x2B460` (what JungleFlasher's Key C/R takes first).
- `0x2B780` on: the mode pages' buffers, each after its page code and length (24, 27, 28, ..). `0x2CDE4`: the
  last secure-channel command as decrypted.
- `0x30870`: two 48-byte parameter tables. `0x308D8`-`0x3099F`: the block Key C/R copies into an LTU or LTU2
  image (filler, three short text fields, then 112 bytes that look random at `0x30930`).
  `0x30A00`-`0x31AFF`: one 4-byte pattern repeated.
- The console's DVD key is not there in the clear, reversed, inverted, or XORed with its index (the form the
  D4S keeps it in). Consistent with c4eva's note that the D5S keeps the key inside the CPU.

### More from the console's updater (read)

- Its operations, by their four-letter codes: `ente` (enter the vendor mode), `leav`, `stby` (an IOCTL to the
  CD-ROM driver, `0x240AC` with a zero argument), `idnt` (flash ID; `C2 20 12` or `EF 30 12` accepted),
  `read` (the whole `0x40000` bytes in 4 KB pieces), `unlk`, `updt` (erase and write sector by sector from the
  top, skipping protected sectors, with a read-back), `writ` (chip erase and full write), `wsn ` (`FD 09`, the
  serial number).
- The sequence for an update: look the drive up by INQUIRY, `stby`, `unlk`, `ente`, `idnt`, `updt` (up to five
  tries), `leav`.
- `unlk` builds `FD 0F 50 4C 44 53 00 00 10 00 00 00` with 16 bytes out, from INQUIRY (C0) bytes 96-111. It
  repeats up to 100 times while the drive answers "no media" or "not ready". The Lite-On classes have one
  password candidate (the BenQ class has 3,430).
- Protected sectors, which `updt` leaves alone: D4S `0x1F000` and `0x2A000`; D5S only `0x3FE00`-`0x3FFFF`,
  which no 4 KB sector starts in, so for a D5S it would rewrite everything.
- So the console's D5S class expects a firmware with `FD 0F`. This 1532 has none, the class's key slot is
  zeros and no package carries a D5S image: the class looks like groundwork that was never used (inferred).

### JungleFlasher's D5S support is for LTU boards (read)

- Its Slim2 layer is flash ID, read, erase and write through the vendor mode, the unlock, and the key write
  (page `2B`). The only thing it does to a stock D5S is Key C/R: the page 28 authentication and page 21 reads.
  It has no path that takes a key or a dump from a stock D5S.
- The firmware pack's LTU images are one code base: `LTU-1175.bin` and `LTU-1532.bin` differ in 26 bytes, and
  all seven start `4D AF E6 6F`. So "LTU-1532" is not a patched stock 1532.
- Inferred from both: `SLIM2_UNLOCK_KEY` is the key of c4eva's LTU firmware, not of Lite-On's.

### The Lizard (read: its PIC firmware 1.34, its flash image, the toolbox; one check measured)

The `360-Lizard-RE` repository has three things of use: the toolbox's source (`tbx/auth3b_console`), the
Lizard's own firmware (`sw/MCU`, a PIC18F87J11 image of 128 KB) and its 256 KB flash image (`sw/SPI`: the
menus in several languages, and data tables). The PIC image loads in headless IDA with `-ppic18cxx`; the
compiler shared small code fragments between routines, so it reads slowly.

- **Menus** (flash image, `0x12000`). "Slim Liteon" (the D4S) has Enter MTK Mode, Direct Key Read, Lock/Unlock
  SPIFlash, Full Read Firmware and Write Drive Fw. "DG16D5S" has two entries: **Enter MTK Mode and Write Drive
  Fw**. No key read, no full read and no unlock for a D5S.
- **Enter MTK Mode** (PIC `0x473A`). It writes features 0 and sector count 1, then by drive type:
  - type 4 (the D5S menu): LBA low `79`, command `8D`. One try.
  - type 3 (the D4S menu): first LBA low `2A`, command `80`, which is the phat Lite-On's intro; if that gives
    status `72` and a flash ID it logs "MT1339 Processor Detected". Otherwise LBA low `D9`, command `89`, and
    "MT1335 Processor Detected".
  - Anything but status `72` ends in "ERR Not 0x72" and "Unable to enter MTK".
- **Vendor bytes** (PIC `0x718E`): type 4 gets `04`, `52`, `1F`, `C2`, the values of JungleFlasher's Slim2 set.
  So the Lizard talks to a D5S exactly as JungleFlasher does.
- **Keys.** The flash image holds JungleFlasher's D4S unlock key (at `0x1CCA0`, in versions 1.20, 1.33 and
  1.34). JungleFlasher's D5S unlock key is in neither the PIC nor the flash image (looked for whole, reversed,
  as immediate loads, and in 6-byte pieces), and none of the port's other 16-byte constants is there.
- **`FD 0F`** appears once, in the text "FD 0F FAIL Status Return", inside the D4S's sector read and write (the
  routine walks `0x3E000` and `0x3F000`). Nothing sends it for type 4.
- **The 0225 "unlock" the README mentions** is the hardware one: the texts are "To HARD-UNLOCK", "Get Ready
  Drill or Spark", "Make sure WP# its on position 1" and "Send Pulse Now". The firmware names Winbond and
  Macronix flashes, the two makers the console's updater accepts.
- **The toolbox** does the page 28 authentication (D5S), the page 3B one (D4S) and page 21 reads; its "DRAM
  dump" is 320 bytes from `0x3088E`, a slightly wider window than JungleFlasher's Key C/R takes.
- **Not identified:** two blocks of 672 random-looking bytes in the flash image (`0x1C000`, and `0x1CA00`
  ending right before the D4S unlock key), the same in all three versions. They are not JungleFlasher's
  firmware hashes in the form it stores them.
- **Measured afterwards** (the `pairs` experiment): `80`/`2A`, `8D`/`79` and `89`/`D9`, each with features 0
  and count 1 as the Lizard sends them. All three aborted, `51`/`04`.

What it means: the Lizard treats a D5S as a board that is already open (enter the vendor mode, write the
firmware), which is what an LTU board is. It has nothing for a locked one, and no D5S password. That agrees
with the reading above that the tools never opened a stock D5S; it gives no new route.

### What the key authentication opens (measured 2026-12-14)

Asked: the board's key is known, so can the page 28 authentication (the toolbox's `auth28`, JungleFlasher's
`VerifySlimDriveKey`) be used to unlock it? It is what every secure-channel result above already rests on: the
challenge hands the drive a session key, wrapped with a key derived from the DVD key, and pages 21, 23 and 24
then work under that session key. What it does beyond that:

- **The command map does not change.** Every packet opcode again, with the key challenge passed immediately
  before each one (254 challenges, none failed): the same answers as without it. `FD` and the rest of
  `C0`-`FF` are still unknown opcodes (`5/81/00`).
- **The session is robust.** After each of those opcodes a DRAM read without a new challenge still worked
  (254 of 254), so a refused command does not end the session; the sweep really ran authenticated.
- **The intros are still aborted** after the challenge: `80`/`2A`, `8D`/`79`, `89`/`D9`, all `51`/`04`.
- **The mode pages read the same** before and after it (every page, byte for byte).
- So in this firmware, as in the D4S 0225's, authentication gates the secure pages and nothing else.

What the key could still be used for is the pages that write, none of which was sent:

| Page | Payload | What is known |
| --- | --- | --- |
| `25` | 16 bytes | On the D4S: "write 16 bytes and verify". Here MODE SENSE returns 16 random-looking bytes, the ones at DRAM `0x30990` (the end of the block Key C/R copies into an LTU image). They are not the console's key as is, reversed, inverted or XORed with the index. JungleFlasher's `ReadKeyFromModePage25` reads this page and only checks it is not blank. |
| `27` | 22 bytes | Unknown. Reads `03 ... 30 ...`, otherwise zero. |
| `29` | 32 bytes | Unknown. Reads as zeros. |
| `2B` | 16 bytes | On LTU firmware this is the key write: JungleFlasher's `WriteDriveKeySlim2` sends the new key in the clear at offset 10, with no authentication. The stock firmware has the page (it reads as zeros); whether it honours a write is not known. |

- None of these is known to read the flash or to open the vendor mode. Page `2B` mattered for a different
  reason: if the stock firmware took it, an original PCB could be given another console's key with no vendor
  mode and no dump. Tested below, at the user's request.

### The page 2B key write (measured 2026-12-14; the user asked for this run)

The only write sent to this drive. The key sent was the board's own, so a write that worked would have changed
nothing. Checked before, after each write and after a power cycle: the key challenge with that key, MODE SENSE
pages `25` and `2B`, and the key store in DRAM (`0x30930`-`0x3099F`).

| Sent | Drive state | Answer |
| --- | --- | --- |
| Page code `AB`, as JungleFlasher's `WriteDriveKeySlim2` sends it | not authenticated | refused, `5/26/00` |
| the same | right after the key challenge | refused, `5/26/00` |
| Page code `2B` | not authenticated | refused, `5/26/00` |
| the same | right after the key challenge | refused, `5/26/00` |

- In all four the drive took the 26 bytes and then refused the parameter list (status `51`, error `54`).
- After every one, and after a power cycle: the key verifies, pages `25` and `2B` and the key store are the
  same bytes as before. Nothing was written.
- What `5/26/00` means here (the `selbase` experiment, which changes nothing): a page this firmware does not
  have (`0E`) gets `5/26/00`. Page `01` with its own values is accepted. Page `81`, and the DRAM read sent as
  page `A1`, get `5/26/00`: the firmware does not mask the page code's top bit, so JungleFlasher's `AB` is an
  unknown page to it.
- So the stock firmware's MODE SELECT answers page `2B`, in the LTU's form, exactly as it answers a page it
  does not know. Either it has no MODE SELECT handler for it, or the handler wants another form.
- Not tried, and not to be tried blind: other forms (the key encrypted under the session key, a page `25`
  write). With the board's own key in the clear, a write that works changes nothing; with a guessed wrapping,
  a write that works stores a key nobody knows.
- For the goal: JungleFlasher's "Set Drive Key" for a D5S works on LTU firmware only. An original board cannot
  be re-keyed that way.

### Every ATA command with every LBA low value (measured 2026-12-14; the user asked for this run)

The three intros known (`80`/`2A` phat, `89`/`D9` D4S, `8D`/`79` LTU D5S) are a command code and an LBA low
value, so a fourth of that shape would be in this grid. The `matrix` experiment sent every command code with
every LBA low value, the other registers zero, device `A0`: 64,000 commands in 157 s.

- **Nothing answered.** 246 command codes x 256 values were aborted as unknown: status `51`, error `04`, and
  the signature rewritten into the task file (LBA mid `14`, written as `00` before each command, which proves
  each answer is fresh).
- **Two rows answer differently, the same for all 256 values:** `00` (ATA's NOP) is aborted with the task file
  left as written, and `E5` (CHECK POWER MODE) answers `50`. Each NOP was confirmed as a fresh abort (a CHECK
  POWER MODE before it, then the NOP again).
- **Left out:** `08`, `90`, `A0`, `A1`, `EC`, `E0`, `E1`, `EF`, which the firmware takes or which reset it.
- No status `72`, no busy drive, no power cycle needed. After the sweep the key verified and page `25` was
  unchanged; the drive identified normally after the power cycle.
- So this firmware has no vendor intro of the known shape. With the missing `FD`, that is every software door
  of this drive family tried and found absent on a stock 1532 (on a bare PCB: the caveat above stands).
- A first run stopped itself after 24 commands: the check then counted the NOP's plain abort as an unusual
  answer. Nothing but NOPs had been sent.

### Running the probe: one thing that cost an hour

With the JungleFlasherWeb page open in Chrome, the page holds the adapter. The hardware test then cannot claim
it (WinUSB error 5), the app shows "error: claiming interface failed" in a box the test stubs, every register
read returns `00`, and the run waits minutes for a drive that looks absent. The probe now checks this first and
fails at once with the reason. (With the drive really off, the registers read `80`.)

## What is left

In the order of how cheap each is to try:

1. **The PCB on its mechanics.** Further testing may need the rest of the drive mechanism (noted by the user
   when parking this, 2026-12-14). Every result here is from a bare PCB, which answers "becoming ready"
   (`2/04/01`) for as long as it is watched: the firmware never finishes starting, and what it accepts once it
   has is not known. With the PCB back on its mechanics (ideally with a disc, so the drive gets all the way to
   ready):
   - `info` and TEST UNIT READY first: does it get past "becoming ready"?
   - `opcodes` (00-FF), plain and with `JF_HW_D5S_OPS_AUTH=1`: is `FD` still an unknown opcode?
   - `unlock` with the candidate list, `intro`, `pairs`, and `matrix` if the user asks for it again.
   - The commands that need a disc (`25`, `28`, `2B`, `43`, `A3`, `A4`, `AD`, `BE`, mode pages `20`, `39`,
     `3C`, `3E`) are untested ground on a bare PCB.
   - With a tray on the drive, ask the user for the tray's state before a run that moves power or tray.
2. **A D5S with firmware 1175**, if one is at hand: the same probe. Nothing here says 1175 has `FD`; it is
   simply untested.
3. **The flash itself.** The console's updater accepts flash IDs `C2 20 12` and `EF 30 12` for this class,
   2 Mbit serial flashes. On the D4S that flash is inside the controller's package. Whether the D5S's PCB has it
   as a separate 8-pin part, or exposes its pins, is a question for the board, not for software.
4. **The LTU images as a guide to the chip.** They run on a controller that speaks the D5S's vendor commands
   (JungleFlasher's Slim2 layer) and they implement `FD 0F`. Unscrambling one (their scrambling is not the
   D4S's or the phat's) and reading that handler would show how firmware opens the vendor mode on this chip
   family, and what the mode needs from the firmware. That would not open a stock drive, but it would say
   whether the refusal is the firmware's doing or the chip's.
5. **A bug in what the firmware does accept.** The D4S 0225's handlers were audited and nothing was found
   (docs/D4S-0225-LOCK.md); the D5S's cannot be read without the dump this is all for.
6. **Intros that use more than a command and an LBA low value.** Every command with every LBA low value is
   done (below). What that leaves is a magic value in another register as well (features, sector count, LBA
   mid or high): 2^40 combinations blind, so only worth it with a hint from a firmware of this family.

## Doing it again

```
JF_HW_D5S_PROBE=<experiments> npx vitest run --config vitest.hardware.config.ts tests/hardware/d5s-probe.hw.test.ts
```

- Close the JungleFlasherWeb page first. The CK3i powers the drive; every run ends with a power cycle and the
  kit back in manual mode.
- Vitest hides the console: read `tests/firmware/slim-d5s/probe/probe-progress.log`.
- The experiments are listed at the top of the probe. `unlock` takes its candidates from the JSON file named by
  `JF_HW_D5S_UNLOCK_FILE` (key, IV, command byte 6, plaintext, signature, and steps to run first); keys that
  are not JungleFlasher's own stay out of the repository.
- A full RAM dump (`dram` with `JF_HW_D5S_DRAM=0-31B00`) takes nine minutes: raise `JF_HW_D5S_TIMEOUT`.
- The PCB starts in about 1.1 s right after a power cycle, and in about 11 s when it has been off for a few
  minutes. `JF_HW_D5S_QUICK=1` waits 8 s only, so it reports "No Drive Detected!" on such a cold start: use it
  for runs that follow one another, not for the first.
- Two experiments are not read-only and run only when the user asks: `setkey` (needs `JF_HW_D5S_WRITE=1`) and
  `matrix`.
