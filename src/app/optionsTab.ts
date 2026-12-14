// The Options tab's design: not in the original (docs/PLAN.md, decision 10), so it is written here by hand, in the
// shape tools/gen.ts gives the generated designs (src/forms/design.ts), and added to Form1's design as the last tab of
// mainTabControl. Its handlers are in options.ts (and backupFolderButton_Click in form1.ts, next to Ctrl+F5's code).
//
// What it holds: the firmware folder (new), the Backup Dir (Ctrl+F5's), and the registry settings JungleFlasher
// reads but shows no control for, which a page's user can't reach without regedit: WriteKey, NoKeepDB, DoCom and
// Delay79. Settings that have a control elsewhere, or that mean nothing in a browser, are not here.

import type { DesignValue, FormDesign } from '../forms/design';
import type { Form1 as Form1Design } from '../generated/ui';

const point = (x: number, y: number) => ({ kind: 'point', x, y }) as const;
const size = (width: number, height: number) => ({ kind: 'size', width, height }) as const;

/** One component, as the generated designs write it. */
function component<T extends string, P extends Record<string, DesignValue>>(
  type: T,
  props: P,
  more: { controls?: readonly string[]; events?: Readonly<Record<string, string>> } = {},
) {
  return {
    type,
    namespace: 'System.Windows.Forms',
    args: [] as const,
    props,
    controls: more.controls ?? ([] as const),
    collections: {},
    events: more.events ?? {},
    calls: [] as const,
  };
}

const OPTIONS_COMPONENTS = {
  Options: component(
    'TabPage',
    {
      Location: point(4, 22),
      Name: 'Options',
      Size: size(656, 374),
      TabIndex: 7,
      Text: '  Options  ',
    },
    { controls: ['optionsSettingsGroupBox', 'optionsFoldersGroupBox'] },
  ),
  optionsFoldersGroupBox: component(
    'GroupBox',
    {
      FlatStyle: { kind: 'member', type: 'FlatStyle', name: 'System' },
      Location: point(16, 16),
      Name: 'optionsFoldersGroupBox',
      Size: size(624, 88),
      TabIndex: 0,
      TabStop: false,
      Text: 'Folders',
    },
    {
      controls: [
        'backupFolderTextBox',
        'backupFolderButton',
        'backupFolderCaptionLabel',
        'firmwareFolderTextBox',
        'firmwareFolderButton',
        'firmwareFolderCaptionLabel',
      ],
    },
  ),
  firmwareFolderCaptionLabel: component('Label', {
    Location: point(16, 27),
    Name: 'firmwareFolderCaptionLabel',
    Size: size(72, 16),
    TabIndex: 0,
    Text: 'Firmware Dir:',
  }),
  firmwareFolderButton: component(
    'Button',
    {
      FlatStyle: { kind: 'member', type: 'FlatStyle', name: 'System' },
      Location: point(96, 24),
      Name: 'firmwareFolderButton',
      Size: size(36, 20),
      TabIndex: 1,
      Text: '...',
    },
    { events: { Click: 'firmwareFolderButton_Click' } },
  ),
  firmwareFolderTextBox: component('TextBox', {
    Location: point(140, 24),
    Name: 'firmwareFolderTextBox',
    ReadOnly: true,
    Size: size(468, 20),
    TabIndex: 2,
    Text: '',
  }),
  backupFolderCaptionLabel: component('Label', {
    Location: point(16, 57),
    Name: 'backupFolderCaptionLabel',
    Size: size(72, 16),
    TabIndex: 3,
    Text: 'Backup Dir:',
  }),
  backupFolderButton: component(
    'Button',
    {
      FlatStyle: { kind: 'member', type: 'FlatStyle', name: 'System' },
      Location: point(96, 54),
      Name: 'backupFolderButton',
      Size: size(36, 20),
      TabIndex: 4,
      Text: '...',
    },
    { events: { Click: 'backupFolderButton_Click' } },
  ),
  backupFolderTextBox: component('TextBox', {
    Location: point(140, 54),
    Name: 'backupFolderTextBox',
    ReadOnly: true,
    Size: size(468, 20),
    TabIndex: 5,
    Text: '',
  }),
  optionsSettingsGroupBox: component(
    'GroupBox',
    {
      FlatStyle: { kind: 'member', type: 'FlatStyle', name: 'System' },
      Location: point(16, 112),
      Name: 'optionsSettingsGroupBox',
      Size: size(624, 128),
      TabIndex: 1,
      TabStop: false,
      Text: 'Settings',
    },
    {
      controls: [
        'delay79TextBox',
        'delay79CaptionLabel',
        'doComCheckBox',
        'noKeepDbCheckBox',
        'writeKeyCheckBox',
      ],
    },
  ),
  writeKeyCheckBox: component(
    'CheckBox',
    {
      FlatStyle: { kind: 'member', type: 'FlatStyle', name: 'System' },
      Location: point(16, 20),
      Name: 'writeKeyCheckBox',
      Size: size(592, 20),
      TabIndex: 0,
      Text: 'Show Write Key on the Target menu (WriteKey)',
    },
    { events: { CheckedChanged: 'writeKeyCheckBox_CheckedChanged' } },
  ),
  noKeepDbCheckBox: component(
    'CheckBox',
    {
      FlatStyle: { kind: 'member', type: 'FlatStyle', name: 'System' },
      Location: point(16, 44),
      Name: 'noKeepDbCheckBox',
      Size: size(592, 20),
      TabIndex: 1,
      Text: "Don't keep a key database (NoKeepDB)",
    },
    { events: { CheckedChanged: 'noKeepDbCheckBox_CheckedChanged' } },
  ),
  doComCheckBox: component(
    'CheckBox',
    {
      FlatStyle: { kind: 'member', type: 'FlatStyle', name: 'System' },
      Location: point(16, 68),
      Name: 'doComCheckBox',
      Size: size(592, 20),
      TabIndex: 2,
      Text: 'Look for kits at startup (DoCom)',
    },
    { events: { CheckedChanged: 'doComCheckBox_CheckedChanged' } },
  ),
  delay79CaptionLabel: component('Label', {
    Location: point(16, 99),
    Name: 'delay79CaptionLabel',
    Size: size(260, 16),
    TabIndex: 3,
    Text: '79 Unlock: pause the audio CD after, mS (Delay79)',
  }),
  delay79TextBox: component(
    'TextBox',
    {
      Location: point(280, 96),
      Name: 'delay79TextBox',
      Size: size(56, 20),
      TabIndex: 4,
      Text: '',
    },
    { events: { Leave: 'delay79TextBox_Leave' } },
  ),
};

/** Form1's generated design with the Options tab added as mainTabControl's last tab. */
export function withOptionsTab<D extends typeof Form1Design>(design: D) {
  const tabs = design.components.mainTabControl;
  return {
    ...design,
    components: {
      ...design.components,
      mainTabControl: { ...tabs, controls: [...tabs.controls, 'Options'] as const },
      ...OPTIONS_COMPONENTS,
    },
  } satisfies FormDesign;
}
