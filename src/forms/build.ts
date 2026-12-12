// Builds a form from its generated design (src/generated/ui): creates its components, sets their
// properties in the designer's order, fills collections, adds child controls, makes the designer's
// calls, then hooks the events to the form's methods by name. Nothing is raised while building: the
// events are hooked last, as WinForms has no handles (and so no events) during InitializeComponent.
//
// `class Form1 extends FormOf(design)` gives the form a field per component, typed by the design:
// `this.mtkWriteFlashButton` is a Button.

import { Button, CheckBox, RadioButton } from './buttons';
import { Container, ToolTip } from './components';
import { GroupBox, PictureBox, TabControl, TabPage } from './containers';
import { Control } from './control';
import { Color, Cursors, Event, Font, Point, Size, SystemColors, type FontStyle } from './core';
import { DataColumn, DataGrid, DataSet, DataTable } from './data';
import type { ComponentDesign, DesignValue, FormDesign } from './design';
import { Form } from './form';
import { ComboBox, ListBox } from './lists';
import { ContextMenu, MenuItem } from './menus';
import { Label, LinkLabel, TextBox } from './text';

const FACTORIES = {
  Button: () => new Button(),
  CheckBox: () => new CheckBox(),
  ComboBox: () => new ComboBox(),
  Container: () => new Container(),
  ContextMenu: () => new ContextMenu(),
  DataColumn: () => new DataColumn(),
  DataGrid: () => new DataGrid(),
  DataSet: () => new DataSet(),
  DataTable: () => new DataTable(),
  GroupBox: () => new GroupBox(),
  Label: () => new Label(),
  LinkLabel: () => new LinkLabel(),
  ListBox: () => new ListBox(),
  MenuItem: () => new MenuItem(),
  PictureBox: () => new PictureBox(),
  RadioButton: () => new RadioButton(),
  TabControl: () => new TabControl(),
  TabPage: () => new TabPage(),
  TextBox: () => new TextBox(),
  ToolTip: () => new ToolTip(),
} satisfies Record<string, () => object>;

type ComponentTypes = { [K in keyof typeof FACTORIES]: ReturnType<(typeof FACTORIES)[K]> };

/** A form's components by field name, each of the runtime type its design names. */
export type Components<D extends FormDesign> = {
  readonly [K in keyof D['components']]: D['components'][K] extends { readonly type: infer T }
    ? T extends keyof ComponentTypes
      ? ComponentTypes[T]
      : never
    : never;
};

export class BuildError extends Error {}

/** A designer value as the runtime takes it. */
function convert(value: DesignValue, components: ReadonlyMap<string, object>, where: string): unknown {
  if (value === null || typeof value !== 'object') return value;
  switch (value.kind) {
    case 'point':
      return new Point(value.x, value.y);
    case 'size':
      return new Size(value.width, value.height);
    case 'font':
      return new Font(value.family, value.size, value.style as FontStyle);
    case 'member': {
      if (value.type === 'SystemColors') return lookup(SystemColors, value.name, where);
      if (value.type === 'Color') return lookup(Color, value.name, where);
      if (value.type === 'Cursors') return lookup(Cursors, value.name, where);
      return value.name;
    }
    case 'ref': {
      const c = components.get(value.name);
      if (!c) throw new BuildError(`${where}: no component ${value.name}`);
      return c;
    }
    case 'resource':
      return value.url;
    case 'typeof':
      return value.type;
    case 'new':
      return value;
  }
}

function lookup(table: Readonly<Record<string, string>>, name: string, where: string): string {
  const v = table[name];
  if (v === undefined) throw new BuildError(`${where}: unknown value ${name}`);
  return v;
}

type Bag = Record<string, unknown>;

function setProps(
  target: object,
  props: ComponentDesign['props'],
  components: ReadonlyMap<string, object>,
  where: string,
): void {
  for (const [name, value] of Object.entries(props)) {
    if (!(name in target)) throw new BuildError(`${where} has no property ${name}`);
    (target as Bag)[name] = convert(value, components, `${where}.${name}`);
  }
}

/** Calls the form's method named in the design, or says it isn't ported yet. */
function hook(host: object, event: unknown, method: string, where: string): void {
  if (!(event instanceof Event)) throw new BuildError(`${where} is not an event`);
  event.add((sender, e) => {
    const handler = (host as Record<string, unknown>)[method];
    if (typeof handler === 'function')
      return (handler as (s: unknown, e: unknown) => void | Promise<void>).call(host, sender, e);
    notPorted(method);
  });
}

const reported = new Set<string>();
function notPorted(method: string): void {
  if (reported.has(method)) return;
  reported.add(method);
  console.info(`JungleFlasherWeb: ${method} is not ported yet.`);
}

/** Builds `design` onto `form`, whose methods handle its events. Returns the components by name. */
export function buildForm(form: Form, design: FormDesign): Map<string, object> {
  const components = new Map<string, object>();
  for (const [name, c] of Object.entries(design.components)) {
    const factory = (FACTORIES as Record<string, (() => object) | undefined>)[c.type];
    if (!factory) throw new BuildError(`${design.name}.${name}: no runtime type ${c.type}`);
    const component = factory();
    if (component instanceof Control || component instanceof MenuItem || component instanceof ContextMenu) {
      component.Name = name;
    }
    components.set(name, component);
  }

  for (const [name, c] of Object.entries(design.components)) {
    const component = components.get(name) as object;
    const where = `${design.name}.${name}`;
    setProps(component, c.props, components, where);
    for (const [collection, items] of Object.entries(c.collections)) {
      const values = items.map((v) => convert(v, components, `${where}.${collection}`));
      const target = (component as Bag)[collection];
      if (target instanceof Array) target.push(...values);
      else if (target && typeof target === 'object' && 'AddRange' in target)
        (target as { AddRange(v: unknown[]): void }).AddRange(values);
      else throw new BuildError(`${where} has no collection ${collection}`);
    }
    for (const call of c.calls) {
      const fn = (component as Bag)[call.method];
      if (typeof fn !== 'function') throw new BuildError(`${where} has no method ${call.method}`);
      (fn as (...a: unknown[]) => void).apply(
        component,
        call.args.map((v) => convert(v, components, `${where}.${call.method}`)),
      );
    }
  }

  const childrenOf = (parent: Control, names: readonly string[], where: string): void => {
    for (const child of names) {
      const control = components.get(child);
      if (!(control instanceof Control)) throw new BuildError(`${where}: ${child} is not a control`);
      parent.Controls.Add(control);
    }
  };
  for (const [name, c] of Object.entries(design.components)) {
    if (c.controls.length) childrenOf(components.get(name) as Control, c.controls, `${design.name}.${name}`);
  }
  childrenOf(form, design.controls, design.name);

  setProps(form, design.props, components, design.name);

  for (const [name, component] of components) {
    if (name in form) throw new BuildError(`${design.name}.${name} has the name of a Form member`);
    Object.defineProperty(form, name, { value: component, enumerable: true });
  }

  // Events last: nothing above raised one.
  for (const [name, c] of Object.entries(design.components)) {
    const component = components.get(name) as Bag;
    for (const [event, method] of Object.entries(c.events)) {
      hook(form, component[event], method, `${design.name}.${name}.${event}`);
    }
  }
  for (const [event, method] of Object.entries(design.events)) {
    hook(form, (form as unknown as Bag)[event], method, `${design.name}.${event}`);
  }
  return components;
}

/** The base class for a form built from `design`: `class Form1 extends FormOf(design) { ... }`. */
export function FormOf<D extends FormDesign>(design: D): new () => Form & Components<D> {
  class DesignedForm extends Form {
    constructor() {
      super();
      buildForm(this, design);
    }
  }
  return DesignedForm as unknown as new () => Form & Components<D>;
}
