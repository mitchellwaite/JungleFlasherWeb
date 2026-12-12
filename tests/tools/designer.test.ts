import { describe, expect, it } from 'vitest';
import {
  DesignerError,
  extractInitializeComponent,
  parseForm,
  parseValue,
  resourcesOf,
  splitArgs,
  unescapeC,
} from '../../tools/designer.ts';

describe('splitArgs', () => {
  it('splits at top-level commas only', () => {
    expect(splitArgs('1, (2, 3), "a, b", f(x, y)')).toEqual(['1', '(2, 3)', '"a, b"', 'f(x, y)']);
  });
  it("doesn't take -> for a closing bracket", () => {
    expect(splitArgs('this->a, "text"')).toEqual(['this->a', '"text"']);
  });
  it('gives no arguments for an empty list', () => {
    expect(splitArgs('')).toEqual([]);
  });
});

describe('unescapeC', () => {
  it('decodes C escapes', () => {
    expect(unescapeC('"a\\r\\nb\\t\\"c\\\\\\x41"')).toBe('a\r\nb\t"c\\A');
  });
  it('refuses an unknown escape', () => {
    expect(() => unescapeC('"\\q"')).toThrow(DesignerError);
  });
});

describe('parseValue', () => {
  it('reads literals', () => {
    expect(parseValue('"Load f/w"')).toBe('Load f/w');
    expect(parseValue('"a" "b"')).toBe('ab');
    expect(parseValue('true')).toBe(true);
    expect(parseValue('false')).toBe(false);
    expect(parseValue('nullptr')).toBe(null);
    expect(parseValue('-12')).toBe(-12);
    expect(parseValue('8.25F')).toBe(8.25);
    expect(parseValue('(System::Byte)0')).toBe(0);
  });
  it('reads points, sizes and references', () => {
    expect(parseValue('System::Drawing::Point(328, 480)')).toEqual({ kind: 'point', x: 328, y: 480 });
    expect(parseValue('System::Drawing::Size(682, 576)')).toEqual({ kind: 'size', width: 682, height: 576 });
    expect(parseValue('this->toolTip')).toEqual({ kind: 'ref', name: 'toolTip' });
  });
  it('reads enum values and static properties', () => {
    expect(parseValue('System::Windows::Forms::FlatStyle::System')).toEqual({
      kind: 'member',
      type: 'FlatStyle',
      name: 'System',
    });
    expect(parseValue('System::Drawing::SystemColors::Window')).toEqual({
      kind: 'member',
      type: 'SystemColors',
      name: 'Window',
    });
  });
  it('reads fonts', () => {
    expect(
      parseValue(
        'gcnew System::Drawing::Font("Courier New", 8.25F, System::Drawing::FontStyle::Bold, System::Drawing::GraphicsUnit::Point, (System::Byte)0)',
      ),
    ).toEqual({ kind: 'font', family: 'Courier New', size: 8.25, style: 'Bold', unit: 'Point', charset: 0 });
  });
  it('reads resources, typeids and other objects', () => {
    expect(parseValue('(safe_cast<System::Drawing::Image^  >(resources->GetObject("pic.Image")))')).toEqual({
      kind: 'resource',
      name: 'pic.Image',
      url: '',
    });
    expect(parseValue('System::Int32::typeid')).toEqual({ kind: 'typeof', type: 'Int32' });
    expect(parseValue('gcnew System::Globalization::CultureInfo("en-US")')).toEqual({
      kind: 'new',
      type: 'CultureInfo',
      args: ['en-US'],
    });
  });
  it('refuses what it does not know', () => {
    expect(() => parseValue('1 + 2')).toThrow(DesignerError);
  });
});

const FORM = `
namespace JungleFlasher
{
	public ref class Sample : public System::Windows::Forms::Form
	{
		void InitializeComponent(void)
		{
			this->components = gcnew System::ComponentModel::Container();
			System::Resources::ResourceManager^  resources = gcnew System::Resources::ResourceManager(JungleFlasher::Sample::typeid);
			this->box = gcnew System::Windows::Forms::GroupBox();
			this->go = gcnew System::Windows::Forms::Button();
			this->menu = gcnew System::Windows::Forms::ContextMenu();
			this->one = gcnew System::Windows::Forms::MenuItem();
			this->tip = gcnew System::Windows::Forms::ToolTip(this->components);
			this->box->SuspendLayout();
			this->SuspendLayout();
			//
			// box
			//
			this->box->Controls->Add(this->go);
			this->box->Location = System::Drawing::Point(8, 8);
			this->box->Text = "Box { with; braces }";
			array<System::Windows::Forms::MenuItem^>^ __mcTemp__1 = gcnew array<System::Windows::Forms::MenuItem^>(1);
			__mcTemp__1[0] = this->one;
			this->menu->MenuItems->AddRange(__mcTemp__1);
			this->go->Click += gcnew System::EventHandler(this, &Sample::go_Click);
			this->tip->SetToolTip(this->go, "Go, now");
			this->ClientSize = System::Drawing::Size(200, 100);
			this->Controls->Add(this->box);
			this->Icon = (safe_cast<System::Drawing::Icon^  >(resources->GetObject("$this.Icon")));
			this->Name = "Sample";
			this->Load += gcnew System::EventHandler(this, &Sample::Sample_Load);
			this->box->ResumeLayout(false);
			this->ResumeLayout(false);

		}
	};
}
`;

describe('extractInitializeComponent', () => {
  it('finds the body and its statements, braces in strings included', () => {
    const body = extractInitializeComponent(FORM);
    expect(body.start).toBe(6);
    expect(body.end).toBe(36);
    expect(body.statements[0]).toEqual({
      line: 8,
      text: 'this->components = gcnew System::ComponentModel::Container();',
    });
    expect(body.statements.some((s) => s.text.includes('Box { with; braces }'))).toBe(true);
  });
});

describe('parseForm', () => {
  const form = parseForm('Sample', FORM, 'Sample.h');

  it('reads the form and its components', () => {
    expect(form.props['ClientSize']).toEqual({ kind: 'size', width: 200, height: 100 });
    expect(form.controls).toEqual(['box']);
    expect(form.events).toEqual({ Load: 'Sample_Load' });
    expect(form.source).toEqual({ file: 'Sample.h', lines: [6, 36] });
    expect(Object.keys(form.components)).toEqual(['components', 'box', 'go', 'menu', 'one', 'tip']);
    expect(form.components['box']?.controls).toEqual(['go']);
    expect(form.components['box']?.props['Text']).toBe('Box { with; braces }');
    expect(form.components['menu']?.collections['MenuItems']).toEqual([{ kind: 'ref', name: 'one' }]);
    expect(form.components['go']?.events).toEqual({ Click: 'go_Click' });
    expect(form.components['tip']?.args).toEqual([{ kind: 'ref', name: 'components' }]);
    expect(form.components['tip']?.calls).toEqual([
      { method: 'SetToolTip', args: [{ kind: 'ref', name: 'go' }, 'Go, now'] },
    ]);
    expect(form.components['box']?.calls).toEqual([]);
    expect(resourcesOf(form)).toEqual(['$this.Icon']);
  });

  it('refuses an unknown statement', () => {
    const bad = FORM.replace('this->Name = "Sample";', 'this->Name = "Sample";\n\t\t\tfoo(bar);');
    expect(() => parseForm('Sample', bad, 'Sample.h')).toThrow(/unrecognised statement: foo\(bar\);/);
  });

  it('refuses a reference to a component that does not exist', () => {
    const bad = FORM.replace(
      'this->box->Controls->Add(this->go);',
      'this->box->Controls->Add(this->nothing);',
    );
    expect(() => parseForm('Sample', bad, 'Sample.h')).toThrow(/nothing is used before it is created/);
  });

  it('refuses a control with two parents', () => {
    const bad = FORM.replace(
      'this->Controls->Add(this->box);',
      'this->Controls->Add(this->box);\n\t\t\tthis->Controls->Add(this->go);',
    );
    expect(() => parseForm('Sample', bad, 'Sample.h')).toThrow(/go is added to both the form and box/);
  });

  it('refuses Managed C++ (the decompilation master branch)', () => {
    const mcpp = FORM.replace(
      'this->box = gcnew System::Windows::Forms::GroupBox();',
      'this->box = new System::Windows::Forms::GroupBox();',
    );
    expect(() => parseForm('Sample', mcpp, 'Sample.h')).toThrow(/vs2010/);
  });
});
