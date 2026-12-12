// Key DataBase Viewer (DataBaseView.h). Phase 1 draws it; its behaviour comes with the key database and the dialogs in
// phase 8 (docs/PLAN.md).

import { FormOf } from '../forms/build';
import { DataBaseView as design } from '../generated/ui';

export class DataBaseView extends FormOf(design) {}
