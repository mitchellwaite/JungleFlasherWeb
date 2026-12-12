// Job History (Job_history.h). Phase 1 draws it; its behaviour comes with the key database and the dialogs in
// phase 8 (docs/PLAN.md).

import { FormOf } from '../forms/build';
import { Job_history as design } from '../generated/ui';

export class Job_history extends FormOf(design) {}
