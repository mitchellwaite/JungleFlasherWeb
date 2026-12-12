// Enter Job Name (ProjectName.h): the job folder's name, asked at startup and by Ctrl+F5 and Ctrl+F7.

import { FormOf } from '../forms/build';
import { ProjectName as design } from '../generated/ui';

export class ProjectName extends FormOf(design) {
  // ProjectName_Load
  ProjectName_Load(): void {}
}
