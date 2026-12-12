// Manual Spoof (FreeKey.h). Phase 1 draws it; its behaviour comes with the key database and the dialogs in
// phase 7 (docs/PLAN.md).

import { FormOf } from '../forms/build';
import { FreeKey as design } from '../generated/ui';

export class FreeKey extends FormOf(design) {}
