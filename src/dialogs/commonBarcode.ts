// Barcode Search (Common_Barcode.h): the 17-character barcode on a Lite-On DG-16D2S's lid, asked for where the
// drive's own is the one every DG-16D2S has after the 13146 system update (D608CG73880800348). Form1's
// IdentifyDriveForKeyDbDummy (app/dummy.ts) and GetOrAddKeyDatabaseIndex (app/keys.ts) show it and, on OK, read
// coverBarcodeTextBox.Text and take its first 17 characters.
//
// The design wires no events: OK and Cancel only close the dialog with their DialogResult, so whatever is in the
// text box (20 characters at first, "D608CG73880800348   ") is what the caller gets.
//
// Not ported: ApplyCoverBarcode, UpdateOkButtonState, ConvertBytesToText and HasInvalidChars (with the fields
// coverBarcode and isBarcodeValid they use), public methods of the original that nothing calls, not the dialog and
// not Form1 (docs/PLAN.md, "Not ported").

import { FormOf } from '../forms/build';
import { Common_Barcode as design } from '../generated/ui';

export class Common_Barcode extends FormOf(design) {}
