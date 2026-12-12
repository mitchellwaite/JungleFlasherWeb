// The shape of a form's design: what its InitializeComponent sets up, as tools/gen-ui reads it from the
// decompilation and writes it to src/generated/ui/<Form>.ts. The forms runtime builds controls from it.

/** A value assigned or passed in the designer code. */
export type DesignValue =
  | string
  | number
  | boolean
  | null
  /** `System::Drawing::Point(x, y)` */
  | { readonly kind: 'point'; readonly x: number; readonly y: number }
  /** `System::Drawing::Size(width, height)` */
  | { readonly kind: 'size'; readonly width: number; readonly height: number }
  /** `gcnew System::Drawing::Font(family, size, style, unit, charset)` */
  | {
      readonly kind: 'font';
      readonly family: string;
      readonly size: number;
      readonly style: string;
      readonly unit: string;
      readonly charset: number;
    }
  /** An enum value or a static property: `FlatStyle::System`, `SystemColors::Window`, `Cursors::Default`. */
  | { readonly kind: 'member'; readonly type: string; readonly name: string }
  /** Another component of the form: `this->toolTip`. */
  | { readonly kind: 'ref'; readonly name: string }
  /** An image or icon from the form's .resx, bundled by Vite. */
  | { readonly kind: 'resource'; readonly name: string; readonly url: string }
  /** `System::Int32::typeid` */
  | { readonly kind: 'typeof'; readonly type: string }
  /** Any other `gcnew T(args)`, such as `System::Globalization::CultureInfo("en-US")`. */
  | { readonly kind: 'new'; readonly type: string; readonly args: readonly DesignValue[] };

/** A method call in the designer code other than layout bookkeeping: `toolTip->SetToolTip(ctl, text)`. */
export interface DesignCall {
  readonly method: string;
  readonly args: readonly DesignValue[];
}

/** One component: a control, a menu item, a tool tip, a data column. */
export interface ComponentDesign {
  /** The class name without its namespace: `Button`, `MenuItem`, `DataColumn`. */
  readonly type: string;
  /** Its namespace: `System.Windows.Forms`, `System.Data`, `System.ComponentModel`. */
  readonly namespace: string;
  /** Constructor arguments, as in `gcnew ToolTip(this->components)`. */
  readonly args: readonly DesignValue[];
  /** Properties in the order the designer sets them. */
  readonly props: { readonly [name: string]: DesignValue };
  /** Child controls in `Controls->Add` order: the first one added is on top. */
  readonly controls: readonly string[];
  /** Collections filled with `AddRange`: `MenuItems`, `Items`, `Columns`, `Tables`. */
  readonly collections: { readonly [name: string]: readonly DesignValue[] };
  /** Event name to handler method name: `Click` -> `mtkWriteFlashButton_Click`. */
  readonly events: { readonly [name: string]: string };
  readonly calls: readonly DesignCall[];
}

/** A form: its own properties, events and controls, and its components by field name. */
export interface FormDesign {
  readonly name: string;
  /** Where it came from: the decompilation's file and InitializeComponent's lines (the commit is in the
   *  generated file's header). */
  readonly source: { readonly file: string; readonly lines: readonly [number, number] };
  readonly props: { readonly [name: string]: DesignValue };
  readonly controls: readonly string[];
  readonly events: { readonly [name: string]: string };
  readonly calls: readonly DesignCall[];
  readonly components: { readonly [name: string]: ComponentDesign };
}
