// Load DVDKey Extracts (DumpFile.h). Phase 1 draws it; its behaviour comes with the key database and the dialogs in
// phase 8 (docs/PLAN.md).

import { FormOf } from '../forms/build';
import { DumpFile as design } from '../generated/ui';

export class DumpFile extends FormOf(design) {}
