// Load RGH Exports (KeyCR.h). Phase 1 draws it; its behaviour comes with the key database and the dialogs in
// phase 8 (docs/PLAN.md).

import { FormOf } from '../forms/build';
import { KeyCR as design } from '../generated/ui';

export class KeyCR extends FormOf(design) {}
