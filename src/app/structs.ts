// structs.h's AtaChannelInfo, in its own module so Form1 (form1.ts) can hold the channel list without
// importing ports.ts, which extends Form1. ports.ts re-exports it.

/** An ATA channel found (AtaChannelInfo, 72 bytes): here always an X360USB adapter. */
export class AtaChannelInfo {
  /** The command block's base port (0x1F0, 0x170, a BAR): 0 for an adapter. */
  port = 0;
  /** 1 = SATA, 2 = USB, else IDE. */
  portType = 0;
  /** 1 for the secondary channel: an adapter's is 0 for the PRO and 1 for the Bad Ass. */
  secondary = 0;
  /** 0xA0 (master) or 0xB0 (slave). */
  drive = 0;
  /** The controller's description (char[63]); an adapter's is "TX-360USB-Pro" or "TX-360USB-Bad-Ass". */
  description = '';
  /** The controller's CM problem number. */
  problem = 0;
}
