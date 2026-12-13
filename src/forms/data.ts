// DataSet, DataTable, DataView and DataColumn (as far as the Key DataBase Viewer uses them), the data binding of
// a control's Text to the current row, and DataGrid, .NET 1.1's grid: table styles, the current cell, selected
// rows, hit tests, sorting by a column header and the keyboard. Names are .NET's.
//
// What stands in for .NET's own machinery:
// - A table's CurrencyManager (`BindingContext[table]`) is `DataTable.currencyManager`: the position in the
//   table's DefaultView, shared by the grid and by the controls bound to the table.
// - The grid draws an HTML table with fixed metrics (below), so HitTest is arithmetic on the point, not a query
//   of the DOM, and a test can check it.
// - The grid redraws once after the table's changes of the moment (a microtask), not after each row a loop adds.

import { Control } from './control';
import { Event, EventArgs, Keys, SystemColors } from './core';

// ---------------------------------------------------------------------------------------------------
// DataColumn, DataRow, DataTable

/** ListChangedEventArgs: a row was added (the rows before it stay), or the list was reset (cleared, filtered, sorted). */
export class ListChangedEventArgs extends EventArgs {
  readonly ListChangedType: 'ItemAdded' | 'Reset';
  constructor(type: 'ItemAdded' | 'Reset') {
    super();
    this.ListChangedType = type;
  }
}

export class DataColumn {
  ColumnName = '';
  /** The column's .NET type name (`String`, `Int32`), from `__typeof(System::String)`. */
  DataType = 'String';
}

/** What .NET throws for a value a column can't hold. */
export class FormatException extends Error {
  constructor(message = 'Input string was not in a correct format.') {
    super(message);
    this.name = 'FormatException';
  }
}

export class DataRow {
  readonly #table: DataTable;
  readonly #values = new Map<string, unknown>();

  constructor(table: DataTable) {
    this.#table = table;
  }

  get(column: string | number): unknown {
    return this.#values.get(this.#column(column).ColumnName) ?? null;
  }

  /** `row->Item[name] = value`: a value is converted to the column's type (a string into an Int32 column). */
  set(column: string | number, value: unknown): void {
    const c = this.#column(column);
    let stored = value;
    if (c.DataType === 'Int32' && value !== null) {
      const text = String(value).trim();
      if (!/^[+-]?\d+$/.test(text))
        throw new FormatException(
          `Couldn't store <${String(value)}> in ${c.ColumnName} Column.  Expected type is Int32.`,
        );
      stored = Number(text);
    } else if (c.DataType === 'String' && value !== null) {
      stored = String(value);
    }
    this.#values.set(c.ColumnName, stored);
  }

  #column(column: string | number): DataColumn {
    if (typeof column === 'number') {
      const c = this.#table.Columns[column];
      if (!c) throw new RangeError(`no column ${column}`);
      return c;
    }
    const lower = column.toLowerCase();
    const c =
      this.#table.Columns.find((x) => x.ColumnName === column) ??
      this.#table.Columns.find((x) => x.ColumnName.toLowerCase() === lower);
    if (!c) throw new Error(`Column '${column}' does not belong to table ${this.#table.TableName}.`);
    return c;
  }
}

export class DataTable {
  TableName = '';
  readonly Columns: DataColumn[] = [];
  readonly Rows: DataRow[] = [];
  /** Raised when rows change; the table's DefaultView follows it. */
  readonly changed = new Event<ListChangedEventArgs>();
  readonly DefaultView: DataView;
  /** The position in DefaultView that the grid and the bound controls share. */
  readonly currencyManager: CurrencyManager;

  constructor() {
    this.DefaultView = new DataView(this);
    this.currencyManager = new CurrencyManager(this.DefaultView);
  }

  NewRow(): DataRow {
    return new DataRow(this);
  }

  addRow(row: DataRow): void {
    this.Rows.push(row);
    this.changed.invoke(this, new ListChangedEventArgs('ItemAdded'));
  }

  clearRows(): void {
    this.Rows.length = 0;
    this.changed.invoke(this, new ListChangedEventArgs('Reset'));
  }

  /** DataTable::Clear. */
  Clear(): void {
    this.clearRows();
  }
}

/** A collection of tables found by name, as DataSet.Tables. */
export class DataTableCollection extends Array<DataTable> {
  static override get [Symbol.species](): ArrayConstructor {
    return Array;
  }

  /** `Tables->Item[S"Table1"]`: null where there is none. */
  Item(name: string): DataTable | null {
    const lower = name.toLowerCase();
    return (
      this.find((t) => t.TableName === name) ?? this.find((t) => t.TableName.toLowerCase() === lower) ?? null
    );
  }
}

export class DataSet {
  DataSetName = 'NewDataSet';
  /** `new CultureInfo(S"en-US")` in the designer; kept as given. */
  Locale: unknown = null;
  readonly Tables = new DataTableCollection();
}

// ---------------------------------------------------------------------------------------------------
// DataView: a table's rows, filtered and sorted

/** What .NET throws for a RowFilter it can't parse or evaluate. */
export class EvaluateException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvaluateException';
  }
}

type Predicate = (row: DataRow) => boolean;

/** A LIKE pattern as .NET 1.1 takes it: `%` or `*` at either end only (anywhere else is an error). */
function likePredicate(pattern: string): (value: string) => boolean {
  // `[x]` takes a special character literally.
  const parts: { literal: boolean; text: string }[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] ?? '';
    if (c === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end < 0)
        throw new EvaluateException(`Error in Like operator: the string pattern '${pattern}' is invalid.`);
      parts.push({ literal: true, text: pattern.slice(i + 1, end) });
      i = end;
    } else parts.push({ literal: false, text: c });
  }
  const wild = (p: { literal: boolean; text: string }): boolean =>
    !p.literal && (p.text === '%' || p.text === '*');
  let start = 0;
  let end = parts.length;
  while (start < end && wild(parts[start]!)) start++;
  const anyBefore = start > 0;
  while (end > start && wild(parts[end - 1]!)) end--;
  const anyAfter = end < parts.length;
  const middle = parts.slice(start, end);
  if (middle.some(wild))
    throw new EvaluateException(`Error in Like operator: the string pattern '${pattern}' is invalid.`);
  const text = middle
    .map((p) => p.text)
    .join('')
    .toLowerCase();
  return (value) => {
    const v = value.toLowerCase();
    if (anyBefore && anyAfter) return v.includes(text);
    if (anyBefore) return v.endsWith(text);
    if (anyAfter) return v.startsWith(text);
    return v === text;
  };
}

/**
 * The part of .NET's filter expressions the viewer writes: `Column like 'text%'`, `Column = 5`, `Column = 'text'`
 * and `<>`; an empty text is no filter. Anything else is a syntax error, as is an unescaped quote in a string.
 */
function parseFilter(table: DataTable, filter: string): Predicate | null {
  const text = filter.trim();
  if (text === '') return null;
  const m = /^(\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)\s*(like|=|<>)\s*(.*)$/is.exec(text);
  if (!m) throw new EvaluateException(`Syntax error in the expression '${filter}'.`);
  const name = m[1]!.startsWith('[') ? m[1]!.slice(1, -1) : m[1]!;
  const op = m[2]!.toLowerCase();
  const rest = m[3]!;
  const column = table.Columns.find((c) => c.ColumnName.toLowerCase() === name.toLowerCase());
  if (!column) throw new EvaluateException(`Cannot find column [${name}].`);
  let literal: string | number;
  const q = /^'((?:[^']|'')*)'$/s.exec(rest);
  if (q) literal = q[1]!.replace(/''/g, "'");
  else if (/^[+-]?\d+(\.\d+)?$/.test(rest.trim())) literal = Number(rest.trim());
  else throw new EvaluateException(`Syntax error in the expression '${filter}'.`);
  const name1 = column.ColumnName;
  if (op === 'like') {
    if (typeof literal !== 'string')
      throw new EvaluateException(`Cannot perform 'Like' operation on ${column.DataType} and Int32.`);
    const matches = likePredicate(literal);
    return (row) => {
      const v = row.get(name1);
      return v !== null && matches(String(v));
    };
  }
  const equal: Predicate = (row) => {
    const v = row.get(name1);
    if (v === null) return false;
    return typeof literal === 'number'
      ? Number(v) === literal
      : String(v).toLowerCase() === literal.toLowerCase();
  };
  return op === '=' ? equal : (row) => row.get(name1) !== null && !equal(row);
}

/** The rows of a table that pass `RowFilter`, in `Sort` order ("Column", "Column ASC" or "Column DESC"). */
export class DataView {
  readonly #table: DataTable;
  #filter = '';
  #sort = '';
  #predicate: Predicate | null = null;
  #rows: readonly DataRow[] | null = null;
  /** Raised when the rows the view shows may have changed. */
  readonly ListChanged = new Event<ListChangedEventArgs>();

  constructor(table: DataTable) {
    this.#table = table;
    table.changed.add((_sender, e) => this.#changed(e.ListChangedType));
  }

  get Table(): DataTable {
    return this.#table;
  }

  get RowFilter(): string {
    return this.#filter;
  }
  set RowFilter(filter: string) {
    const predicate = parseFilter(this.#table, filter);
    this.#filter = filter;
    this.#predicate = predicate;
    this.#changed('Reset');
  }

  get Sort(): string {
    return this.#sort;
  }
  set Sort(sort: string) {
    this.#sort = sort;
    this.#changed('Reset');
  }

  get Count(): number {
    return this.#list().length;
  }

  /** `view->Item[i]->Row`. */
  Item(index: number): DataRow {
    const row = this.#list()[index];
    if (!row) throw new RangeError('Index was out of range.');
    return row;
  }

  /** The rows shown, in order. */
  get rows(): readonly DataRow[] {
    return this.#list();
  }

  #changed(type: 'ItemAdded' | 'Reset'): void {
    this.#rows = null;
    this.ListChanged.invoke(this, new ListChangedEventArgs(type));
  }

  #list(): readonly DataRow[] {
    if (this.#rows) return this.#rows;
    let rows: DataRow[];
    // The table's own array is shared while nothing filters or sorts, so adding many rows copies none.
    const sorts = this.#sortKeys();
    if (!this.#predicate && sorts.length === 0) return (this.#rows = this.#table.Rows);
    rows = this.#predicate ? this.#table.Rows.filter(this.#predicate) : [...this.#table.Rows];
    if (sorts.length) {
      const columns = this.#table.Columns;
      rows = rows
        .map((row, i) => ({ row, i }))
        .sort((a, b) => {
          for (const s of sorts) {
            const type = columns.find((c) => c.ColumnName === s.column)?.DataType;
            const x = a.row.get(s.column);
            const y = b.row.get(s.column);
            let d: number;
            if (x === null || y === null) d = x === y ? 0 : x === null ? -1 : 1;
            else if (type === 'Int32') d = Number(x) - Number(y);
            else d = String(x).localeCompare(String(y), 'en', { sensitivity: 'accent' });
            if (d !== 0) return s.descending ? -d : d;
          }
          return a.i - b.i;
        })
        .map((x) => x.row);
    }
    return (this.#rows = rows);
  }

  #sortKeys(): { column: string; descending: boolean }[] {
    const keys: { column: string; descending: boolean }[] = [];
    for (const part of this.#sort.split(',')) {
      const m = /^\s*(\[[^\]]+\]|\S+?)\s*(asc|desc)?\s*$/i.exec(part);
      if (!m) continue;
      const name = m[1]!.startsWith('[') ? m[1]!.slice(1, -1) : m[1]!;
      const column = this.#table.Columns.find((c) => c.ColumnName.toLowerCase() === name.toLowerCase());
      if (!column) throw new EvaluateException(`Cannot find column ${name}.`);
      keys.push({ column: column.ColumnName, descending: m[2]?.toLowerCase() === 'desc' });
    }
    return keys;
  }
}

// ---------------------------------------------------------------------------------------------------
// CurrencyManager and DataBindings

/** The position in a DataView, kept in range as the rows change. */
export class CurrencyManager {
  readonly #view: DataView;
  #position = -1;
  readonly PositionChanged = new Event();
  readonly ListChanged = new Event<ListChangedEventArgs>();

  constructor(view: DataView) {
    this.#view = view;
    view.ListChanged.add((_sender, e) => this.#listChanged(e));
  }

  get Count(): number {
    return this.#view.Count;
  }

  get Position(): number {
    return this.#position;
  }
  /** Moves the position, kept within the rows (-1 when there are none). */
  set Position(position: number) {
    const count = this.Count;
    const next = count === 0 ? -1 : Math.max(0, Math.min(Math.trunc(position), count - 1));
    if (next === this.#position) return;
    this.#position = next;
    this.PositionChanged.invoke(this, EventArgs.Empty);
  }

  /** The row at the position, or null. */
  get Current(): DataRow | null {
    return this.#position >= 0 && this.#position < this.Count ? this.#view.Item(this.#position) : null;
  }

  #listChanged(e: ListChangedEventArgs): void {
    const count = this.Count;
    const before = this.#position;
    if (count === 0) this.#position = -1;
    else if (this.#position < 0) this.#position = 0;
    else if (this.#position >= count) this.#position = count - 1;
    this.ListChanged.invoke(this, e);
    if (this.#position !== before) this.PositionChanged.invoke(this, EventArgs.Empty);
  }
}

/** One binding of a control's property to a column of the current row. */
export class Binding {
  readonly PropertyName: string;
  readonly DataSource: DataTable;
  readonly DataMember: string;

  constructor(control: Control, propertyName: string, dataSource: DataTable, dataMember: string) {
    this.PropertyName = propertyName;
    this.DataSource = dataSource;
    this.DataMember = dataMember;
    const pull = (): void => {
      const value = dataSource.currencyManager.Current?.get(dataMember) ?? null;
      (control as unknown as Record<string, unknown>)[propertyName] = value === null ? '' : String(value);
    };
    dataSource.currencyManager.PositionChanged.add(pull);
    dataSource.currencyManager.ListChanged.add(pull);
    pull();
  }
}

/**
 * `control->DataBindings`. One-way only: a change in the control isn't written back to the row (the Key
 * DataBase Viewer binds read-only text boxes and labels).
 */
export class ControlBindingsCollection extends Array<Binding> {
  static override get [Symbol.species](): ArrayConstructor {
    return Array;
  }
  readonly #control: Control;

  constructor(control: Control) {
    super();
    this.#control = control;
  }

  /** `DataBindings->Add(S"Text", table, S"Vendor")`: shows the column of the table's current row now and as it changes. */
  Add(propertyName: string, dataSource: DataTable, dataMember: string): Binding {
    const binding = new Binding(this.#control, propertyName, dataSource, dataMember);
    this.push(binding);
    return binding;
  }
}

const bindings = new WeakMap<Control, ControlBindingsCollection>();

/** `control->DataBindings`. */
export function dataBindings(control: Control): ControlBindingsCollection {
  let collection = bindings.get(control);
  if (!collection) {
    collection = new ControlBindingsCollection(control);
    bindings.set(control, collection);
  }
  return collection;
}

// ---------------------------------------------------------------------------------------------------
// DataGrid

export class DataGridCell {
  RowNumber: number;
  ColumnNumber: number;
  constructor(rowNumber = 0, columnNumber = 0) {
    this.RowNumber = rowNumber;
    this.ColumnNumber = columnNumber;
  }
}

/** DataGridColumnStyle (and DataGridTextBoxColumn, which is all the viewer uses). */
export class DataGridColumnStyle {
  MappingName = '';
  HeaderText = '';
  /** In pixels. */
  Width = 100;
  NullText = '(null)';
}
export class DataGridTextBoxColumn extends DataGridColumnStyle {}

export class GridColumnStylesCollection extends Array<DataGridColumnStyle> {
  static override get [Symbol.species](): ArrayConstructor {
    return Array;
  }
  Add(style: DataGridColumnStyle): void {
    this.push(style);
  }
}

export class DataGridTableStyle {
  MappingName = '';
  RowHeadersVisible = true;
  readonly GridColumnStyles = new GridColumnStylesCollection();
}

export class GridTableStylesCollection extends Array<DataGridTableStyle> {
  static override get [Symbol.species](): ArrayConstructor {
    return Array;
  }
  #changed: (() => void) | null = null;

  /** @internal The grid's redraw. */
  _onChange(callback: () => void): void {
    this.#changed = callback;
  }

  Add(style: DataGridTableStyle): void {
    this.push(style);
    this.#changed?.();
  }
}

export const HitTestType = {
  None: 0,
  Cell: 1,
  ColumnHeader: 2,
  RowHeader: 4,
  ColumnResize: 8,
  RowResize: 16,
  Caption: 32,
  ParentRows: 64,
} as const;
export type HitTestType = (typeof HitTestType)[keyof typeof HitTestType];

/** DataGrid.HitTestInfo: what is at a point. */
export class HitTestInfo {
  static readonly Nowhere = new HitTestInfo(HitTestType.None, -1, -1);
  readonly Type: HitTestType;
  readonly Row: number;
  readonly Column: number;
  constructor(type: HitTestType = HitTestType.None, row = -1, column = -1) {
    this.Type = type;
    this.Row = row;
    this.Column = column;
  }
}

/** The grid's fixed metrics, in pixels. */
const BORDER = 2;
const HEADER_HEIGHT = 17;
const ROW_HEIGHT = 17;
const ROW_HEADER_WIDTH = 12;
const DEFAULT_COLUMN_WIDTH = 75;

interface ShownColumn {
  readonly name: string;
  readonly header: string;
  readonly width: number;
  readonly nullText: string;
}

export class DataGrid extends Control {
  readonly CurrentCellChanged = new Event();
  readonly TableStyles = new GridTableStylesCollection();
  readonly #grid = document.createElement('div');
  #dataSource: DataTable | null = null;
  #currentCol = 0;
  readonly #selected = new Set<number>();
  #drawQueued = false;
  /** The rows or columns changed: the table is built again. Otherwise only the rows' state is redrawn. */
  #rebuild = true;
  /** The body's rows as last built, one per row of the view. */
  #rowElements: HTMLTableRowElement[] = [];
  #onListChanged = (_sender: unknown, e: ListChangedEventArgs): void => {
    // A row added leaves the selection as it is; a reset (cleared, filtered, sorted) drops it.
    if (e.ListChangedType === 'Reset') this.#selected.clear();
    this.#invalidate(false, true);
  };
  #onPositionChanged = (): void => {
    this.#selected.clear();
    this.#invalidate(true);
    this.CurrentCellChanged.invoke(this, EventArgs.Empty);
  };
  CaptionVisible = true;
  ParentRowsVisible = true;
  ReadOnly = false;
  DataMember = '';
  HeaderForeColor = '';

  constructor() {
    super('jf-datagrid', 130, 80);
    this.#grid.className = 'jf-datagrid-body';
    this.#grid.tabIndex = 0;
    this.element.append(this.#grid);
    this.TableStyles._onChange(() => this.#invalidate(false, true));
    this.#grid.addEventListener('mousedown', (e) => this.#domMouseDown(e));
    this.#grid.addEventListener('keydown', (e) => this.#domKeyDown(e));
    this.renderTabStop();
  }

  protected override get focusElement(): HTMLElement {
    return this.#grid;
  }

  get DataSource(): DataTable | null {
    return this.#dataSource;
  }
  set DataSource(table: DataTable | null) {
    const old = this.#dataSource;
    if (old) {
      old.currencyManager.ListChanged.remove(this.#onListChanged);
      old.currencyManager.PositionChanged.remove(this.#onPositionChanged);
    }
    this.#dataSource = table;
    this.#selected.clear();
    if (table) {
      table.currencyManager.ListChanged.add(this.#onListChanged);
      table.currencyManager.PositionChanged.add(this.#onPositionChanged);
      if (table.currencyManager.Position < 0) table.currencyManager.Position = 0;
    }
    this.#invalidate(false, true);
  }

  // The current cell. A row outside the rows leaves it where it is (what .NET does there is not known).

  get CurrentRowIndex(): number {
    return this.#dataSource?.currencyManager.Position ?? -1;
  }
  set CurrentRowIndex(index: number) {
    this.CurrentCell = new DataGridCell(index, this.#currentCol);
  }

  get CurrentCell(): DataGridCell {
    return new DataGridCell(Math.max(0, this.CurrentRowIndex), this.#currentCol);
  }
  set CurrentCell(cell: DataGridCell) {
    const table = this.#dataSource;
    if (!table) return;
    const cm = table.currencyManager;
    if (cell.RowNumber < 0 || cell.RowNumber >= cm.Count) return;
    const column = Math.max(0, Math.min(cell.ColumnNumber, this.#columns().length - 1));
    if (cell.RowNumber === cm.Position) {
      if (column === this.#currentCol) return;
      this.#currentCol = column;
      this.CurrentCellChanged.invoke(this, EventArgs.Empty);
      return;
    }
    this.#currentCol = column;
    cm.Position = cell.RowNumber;
  }

  // Selected rows.

  /** `Select(row)`: selects the whole row; a row that isn't there is ignored. */
  override Select(row?: number): void {
    if (row === undefined) {
      super.Select();
      return;
    }
    if (this.#dataSource && row >= 0 && row < this.#dataSource.currencyManager.Count) {
      this.#selected.add(row);
      this.#invalidate();
    }
  }

  UnSelect(row: number): void {
    if (this.#selected.delete(row)) this.#invalidate();
  }

  IsSelected(row: number): boolean {
    return this.#selected.has(row);
  }

  // Layout and hit tests.

  #style(): DataGridTableStyle | null {
    const name = this.#dataSource?.TableName;
    return this.TableStyles.find((s) => s.MappingName === name) ?? null;
  }

  /** The columns drawn: a table style's, in its order, or else the table's own. */
  #columns(): ShownColumn[] {
    const table = this.#dataSource;
    if (!table) return [];
    const style = this.#style();
    if (style) {
      return style.GridColumnStyles.filter((c) =>
        table.Columns.some((x) => x.ColumnName === c.MappingName),
      ).map((c) => ({
        name: c.MappingName,
        header: c.HeaderText || c.MappingName,
        width: c.Width,
        nullText: c.NullText,
      }));
    }
    return table.Columns.map((c) => ({
      name: c.ColumnName,
      header: c.ColumnName,
      width: DEFAULT_COLUMN_WIDTH,
      nullText: '(null)',
    }));
  }

  #rowHeaderWidth(): number {
    return (this.#style()?.RowHeadersVisible ?? true) ? ROW_HEADER_WIDTH : 0;
  }

  /** `HitTest(x, y)`: the part of the grid at a point in its client coordinates. */
  HitTest(x: number, y: number): HitTestInfo {
    const table = this.#dataSource;
    if (!table) return HitTestInfo.Nowhere;
    const px = x - BORDER;
    const py = y - BORDER;
    if (px < 0 || py < 0) return HitTestInfo.Nowhere;
    const rowHeader = this.#rowHeaderWidth();
    const columns = this.#columns();
    const cx = px + this.#grid.scrollLeft - rowHeader;
    let column = -1;
    if (cx >= 0) {
      let left = 0;
      for (let i = 0; i < columns.length; i++) {
        left += columns[i]!.width;
        if (cx < left) {
          column = i;
          break;
        }
      }
    }
    if (py < HEADER_HEIGHT) {
      if (column < 0) return HitTestInfo.Nowhere;
      return new HitTestInfo(HitTestType.ColumnHeader, -1, column);
    }
    const row = Math.floor((py + this.#grid.scrollTop - HEADER_HEIGHT) / ROW_HEIGHT);
    if (row < 0 || row >= table.currencyManager.Count) return HitTestInfo.Nowhere;
    if (cx < 0) return new HitTestInfo(HitTestType.RowHeader, row, -1);
    if (column < 0) return HitTestInfo.Nowhere;
    return new HitTestInfo(HitTestType.Cell, row, column);
  }

  // Mouse and keyboard on the grid itself (the app's MouseDown and MouseUp handlers come from the form).

  #domMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    const r = this.element.getBoundingClientRect();
    const hit = this.HitTest(e.clientX - r.left, e.clientY - r.top);
    if (hit.Type === HitTestType.Cell) this.CurrentCell = new DataGridCell(hit.Row, hit.Column);
    else if (hit.Type === HitTestType.RowHeader) {
      this.CurrentRowIndex = hit.Row;
      this.Select(hit.Row);
    } else if (hit.Type === HitTestType.ColumnHeader) this.#sortBy(hit.Column);
  }

  /** A click on a column header sorts by it, ascending, then descending. */
  #sortBy(column: number): void {
    const table = this.#dataSource;
    const name = this.#columns()[column]?.name;
    if (!table || !name) return;
    const view = table.DefaultView;
    view.Sort = view.Sort === `${name} ASC` ? `${name} DESC` : `${name} ASC`;
  }

  #domKeyDown(e: KeyboardEvent): void {
    const table = this.#dataSource;
    if (!table) return;
    const current = this.CurrentRowIndex;
    const page = Math.max(1, Math.floor((this.#grid.clientHeight - HEADER_HEIGHT) / ROW_HEIGHT) - 1);
    let next: number;
    switch (e.keyCode) {
      case Keys.Up:
        next = current - 1;
        break;
      case Keys.Down:
        next = current + 1;
        break;
      case Keys.PageUp:
        next = current - page;
        break;
      case Keys.PageDown:
        next = current + page;
        break;
      case Keys.Home:
        if (!e.ctrlKey) return;
        next = 0;
        break;
      case Keys.End:
        if (!e.ctrlKey) return;
        next = table.currencyManager.Count - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    this.CurrentRowIndex = Math.max(0, Math.min(next, table.currencyManager.Count - 1));
  }

  // Drawing.

  /**
   * Draws the grid once the current code has run. A change of rows or columns (`rebuild`) builds the table again;
   * a change of the current row or the selection only restyles the rows there are, so the element under the
   * pointer stays and a click or double-click on a cell reaches the form (a node replaced between mousedown and
   * mouseup gets neither).
   */
  #invalidate(scroll = false, rebuild = false): void {
    this.#scrollToCurrent ||= scroll;
    this.#rebuild ||= rebuild;
    if (this.#drawQueued) return;
    this.#drawQueued = true;
    queueMicrotask(() => {
      this.#drawQueued = false;
      this.#render();
    });
  }
  #scrollToCurrent = false;

  #render(): void {
    const table = this.#dataSource;
    if (!table) {
      this.#grid.replaceChildren();
      this.#rowElements = [];
      this.#rebuild = true;
      return;
    }
    if (this.#rebuild) {
      this.#rebuild = false;
      this.#build(table);
    }
    const current = this.CurrentRowIndex;
    this.#rowElements.forEach((tr, i) => {
      tr.classList.toggle('jf-current', i === current);
      const selected = this.#selected.has(i);
      tr.classList.toggle('jf-selected', selected);
      tr.style.backgroundColor = selected ? SystemColors.Highlight : '';
      tr.style.color = selected ? SystemColors.HighlightText : '';
    });
    if (this.#scrollToCurrent) {
      this.#scrollToCurrent = false;
      this.#ensureVisible(current);
    }
  }

  /** Builds the table: its columns, header and a row per row of the view (their state is #render's). */
  #build(table: DataTable): void {
    const columns = this.#columns();
    const rowHeader = this.#rowHeaderWidth();
    const rows = table.DefaultView.rows;
    const grid = document.createElement('table');
    grid.style.tableLayout = 'fixed';
    grid.style.width = `${rowHeader + columns.reduce((w, c) => w + c.width, 0)}px`;
    const group = grid.appendChild(document.createElement('colgroup'));
    if (rowHeader) group.append(this.#col(rowHeader));
    for (const c of columns) group.append(this.#col(c.width));
    const head = grid.createTHead().insertRow();
    head.style.height = `${HEADER_HEIGHT}px`;
    if (rowHeader) head.append(this.#cell('th', true));
    for (const c of columns) {
      const th = this.#cell('th', true);
      th.textContent = c.header;
      if (this.HeaderForeColor) th.style.color = this.HeaderForeColor;
      head.append(th);
    }
    const body = grid.createTBody();
    this.#rowElements = rows.map((r, i) => {
      const tr = body.insertRow();
      tr.style.height = `${ROW_HEIGHT}px`;
      tr.dataset['row'] = String(i);
      if (rowHeader) tr.append(this.#cell('th', false));
      for (const c of columns) {
        const td = this.#cell('td', false);
        const v = r.get(c.name);
        td.textContent = v === null ? c.nullText : String(v);
        tr.append(td);
      }
      return tr;
    });
    this.#grid.replaceChildren(grid);
  }

  #col(width: number): HTMLElement {
    const col = document.createElement('col');
    col.style.width = `${width}px`;
    return col;
  }

  /** A cell of fixed height, whatever the style sheet says about padding and borders. */
  #cell(tag: 'th' | 'td', header: boolean): HTMLElement {
    const cell = document.createElement(tag);
    cell.style.boxSizing = 'border-box';
    cell.style.height = `${header ? HEADER_HEIGHT : ROW_HEIGHT}px`;
    cell.style.lineHeight = '15px';
    cell.style.overflow = 'hidden';
    cell.style.textOverflow = 'clip';
    if (header) {
      cell.style.position = 'sticky';
      cell.style.top = '0';
    }
    return cell;
  }

  /** Scrolls the grid so the row at `row` shows. */
  #ensureVisible(row: number): void {
    const view = this.#grid.clientHeight;
    if (!view || row < 0) return;
    const top = HEADER_HEIGHT + row * ROW_HEIGHT;
    if (top < this.#grid.scrollTop + HEADER_HEIGHT) this.#grid.scrollTop = row * ROW_HEIGHT;
    else if (top + ROW_HEIGHT > this.#grid.scrollTop + view) this.#grid.scrollTop = top + ROW_HEIGHT - view;
  }
}
