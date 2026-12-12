// DataSet, DataTable and DataColumn (as far as the Key DataBase Viewer uses them) and DataGrid, .NET
// 1.1's grid. Phase 1 draws the grid and its rows; the viewer's own behaviour (table styles, hit
// tests, row selection from code) comes with the key database in phase 8.

import { Control } from './control';
import { Event, EventArgs } from './core';

export class DataColumn {
  ColumnName = '';
  /** The column's .NET type name (`String`, `Int32`), from `__typeof(System::String)`. */
  DataType = 'String';
}

export class DataRow {
  readonly #table: DataTable;
  readonly #values = new Map<string, unknown>();

  constructor(table: DataTable) {
    this.#table = table;
  }

  get(column: string | number): unknown {
    return this.#values.get(this.#name(column)) ?? null;
  }

  set(column: string | number, value: unknown): void {
    this.#values.set(this.#name(column), value);
  }

  #name(column: string | number): string {
    if (typeof column === 'string') return column;
    const c = this.#table.Columns[column];
    if (!c) throw new RangeError(`no column ${column}`);
    return c.ColumnName;
  }
}

export class DataTable {
  TableName = '';
  readonly Columns: DataColumn[] = [];
  readonly Rows: DataRow[] = [];
  /** Raised when rows change, so a grid showing the table redraws. */
  readonly changed = new Event();

  NewRow(): DataRow {
    return new DataRow(this);
  }

  addRow(row: DataRow): void {
    this.Rows.push(row);
    this.changed.invoke(this, EventArgs.Empty);
  }

  clearRows(): void {
    this.Rows.length = 0;
    this.changed.invoke(this, EventArgs.Empty);
  }
}

export class DataSet {
  DataSetName = 'NewDataSet';
  /** `new CultureInfo(S"en-US")` in the designer; kept as given. */
  Locale: unknown = null;
  readonly Tables: DataTable[] = [];
}

export class DataGrid extends Control {
  readonly CurrentCellChanged = new Event();
  readonly #grid = document.createElement('div');
  #dataSource: DataTable | null = null;
  #currentRow = -1;
  #onTableChanged = (): void => this.#render();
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
    this.#grid.addEventListener('mousedown', (e) => {
      const row = (e.target as Element).closest<HTMLElement>('[data-row]');
      if (row) this.CurrentRowIndex = Number(row.dataset['row']);
    });
    this.renderTabStop();
  }

  protected override get focusElement(): HTMLElement {
    return this.#grid;
  }

  get DataSource(): DataTable | null {
    return this.#dataSource;
  }
  set DataSource(table: DataTable | null) {
    this.#dataSource?.changed.remove(this.#onTableChanged);
    this.#dataSource = table;
    table?.changed.add(this.#onTableChanged);
    this.#currentRow = table && table.Rows.length ? 0 : -1;
    this.#render();
  }

  get CurrentRowIndex(): number {
    return this.#currentRow;
  }
  set CurrentRowIndex(index: number) {
    if (index === this.#currentRow) return;
    this.#currentRow = index;
    this.#render();
    this.CurrentCellChanged.invoke(this, EventArgs.Empty);
  }

  #render(): void {
    const table = this.#dataSource;
    if (!table) {
      this.#grid.replaceChildren();
      return;
    }
    const grid = document.createElement('table');
    const head = grid.createTHead().insertRow();
    head.append(document.createElement('th'));
    for (const c of table.Columns) {
      const th = document.createElement('th');
      th.textContent = c.ColumnName;
      head.append(th);
    }
    const body = grid.createTBody();
    table.Rows.forEach((r, i) => {
      const tr = body.insertRow();
      tr.dataset['row'] = String(i);
      if (i === this.#currentRow) tr.classList.add('jf-current');
      const header = document.createElement('th');
      tr.append(header);
      table.Columns.forEach((c) => {
        const v = r.get(c.ColumnName);
        tr.insertCell().textContent = v === null ? '(null)' : String(v);
      });
    });
    this.#grid.replaceChildren(grid);
  }
}
