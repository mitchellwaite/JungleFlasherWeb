// @vitest-environment happy-dom
// DataSet, DataTable, DataView, the data bindings and DataGrid (forms/data.ts): what the Key DataBase Viewer uses.

import { describe, expect, it } from 'vitest';
import { EventArgs } from '../../src/forms/core';
import {
  DataColumn,
  DataGrid,
  DataGridCell,
  DataGridTableStyle,
  DataGridTextBoxColumn,
  DataSet,
  DataTable,
  HitTestType,
  dataBindings,
} from '../../src/forms/data';
import { Label } from '../../src/forms/text';

/** A table of (ID: Int32, Name: String) with the rows `names` (IDs from 1). */
function namesTable(names: string[]): DataTable {
  const table = new DataTable();
  table.TableName = 'Table1';
  const id = new DataColumn();
  id.ColumnName = 'ID';
  id.DataType = 'Int32';
  const name = new DataColumn();
  name.ColumnName = 'Name';
  table.Columns.push(id, name);
  names.forEach((n, i) => {
    const row = table.NewRow();
    row.set('ID', String(i + 1));
    row.set('Name', n);
    table.addRow(row);
  });
  return table;
}

const tick = (): Promise<void> => Promise.resolve();

describe('DataRow', () => {
  it('converts a string into an Int32 column and refuses text that is not a number', () => {
    const table = namesTable([]);
    const row = table.NewRow();
    row.set('ID', '42');
    expect(row.get('ID')).toBe(42);
    expect(() => row.set('ID', 'abc')).toThrow(/Int32/);
    expect(row.get('Name')).toBeNull();
    expect(() => row.get('Nope')).toThrow(/does not belong/);
  });
});

describe('DataSet', () => {
  it('finds a table by name', () => {
    const set = new DataSet();
    const table = namesTable([]);
    set.Tables.push(table);
    expect(set.Tables.Item('Table1')).toBe(table);
    expect(set.Tables.Item('table1')).toBe(table);
    expect(set.Tables.Item('Table2')).toBeNull();
  });
});

describe('DataView', () => {
  it('filters with like (either end, case-insensitive) and with =', () => {
    const table = namesTable(['Alpha', 'alphabet', 'Beta', 'Gamma Alpha']);
    const view = table.DefaultView;
    expect(view.Count).toBe(4);
    view.RowFilter = "Name like 'alp%'";
    expect(view.rows.map((r) => r.get('ID'))).toEqual([1, 2]);
    view.RowFilter = "Name like '%alpha'";
    expect(view.rows.map((r) => r.get('ID'))).toEqual([1, 4]);
    view.RowFilter = "Name like '*alpha*'";
    expect(view.Count).toBe(3);
    view.RowFilter = "Name like 'beta'";
    expect(view.Count).toBe(1);
    view.RowFilter = 'ID = 3';
    expect(view.Item(0).get('Name')).toBe('Beta');
    view.RowFilter = "Name = 'BETA'";
    expect(view.Count).toBe(1);
    view.RowFilter = '';
    expect(view.Count).toBe(4);
  });

  it('rejects a filter it cannot parse: a quote in the text, a wildcard in the middle, an unknown column', () => {
    const view = namesTable(['a']).DefaultView;
    expect(() => (view.RowFilter = "Name like 'a'b%'")).toThrow(/Syntax error/);
    expect(() => (view.RowFilter = "Name like 'a%b'")).toThrow(/Like/);
    expect(() => (view.RowFilter = "Nope like 'a%'")).toThrow(/Cannot find column/);
    expect(view.RowFilter).toBe('');
  });

  it('sorts by a column, numbers as numbers', () => {
    const table = namesTable(['b', 'a', 'c']);
    const view = table.DefaultView;
    view.Sort = 'Name DESC';
    expect(view.rows.map((r) => r.get('Name'))).toEqual(['c', 'b', 'a']);
    view.Sort = 'ID DESC';
    expect(view.rows.map((r) => r.get('ID'))).toEqual([3, 2, 1]);
    view.Sort = '';
    expect(view.rows.map((r) => r.get('ID'))).toEqual([1, 2, 3]);
  });

  it('follows the table as rows are added and cleared', () => {
    const table = namesTable(['a']);
    const row = table.NewRow();
    row.set('ID', '2');
    table.addRow(row);
    expect(table.DefaultView.Count).toBe(2);
    table.Clear();
    expect(table.DefaultView.Count).toBe(0);
  });
});

describe('CurrencyManager and DataBindings', () => {
  it('keeps the position in range as rows are added, cleared and filtered', () => {
    const table = namesTable([]);
    const cm = table.currencyManager;
    expect(cm.Position).toBe(-1);
    expect(cm.Current).toBeNull();
    const moves: number[] = [];
    cm.PositionChanged.add(() => void moves.push(cm.Position));
    for (const n of ['a', 'b', 'c']) {
      const row = table.NewRow();
      row.set('ID', String(moves.length + 1));
      row.set('Name', n);
      table.addRow(row);
    }
    expect(cm.Position).toBe(0);
    cm.Position = 2;
    cm.Position = 99;
    expect(cm.Position).toBe(2);
    table.DefaultView.RowFilter = "Name like 'a%'";
    expect(cm.Position).toBe(0);
    table.DefaultView.RowFilter = '';
    table.Clear();
    expect(cm.Position).toBe(-1);
    expect(moves).toEqual([0, 2, 0, -1]);
  });

  it('shows a column of the current row in a control, and nothing without one', () => {
    const table = namesTable(['one', 'two']);
    const label = new Label();
    dataBindings(label).Add('Text', table, 'Name');
    const id = new Label();
    dataBindings(id).Add('Text', table, 'ID');
    expect([label.Text, id.Text]).toEqual(['one', '1']);
    table.currencyManager.Position = 1;
    expect([label.Text, id.Text]).toEqual(['two', '2']);
    table.Clear();
    expect([label.Text, id.Text]).toEqual(['', '']);
    expect(dataBindings(label)).toHaveLength(1);
  });
});

/** A grid of namesTable(names) with a table style of two columns, 30 and 100 wide, no row headers. */
function gridOf(names: string[], rowHeaders = false): { grid: DataGrid; table: DataTable } {
  const table = namesTable(names);
  const grid = new DataGrid();
  grid.DataSource = table;
  const style = new DataGridTableStyle();
  style.MappingName = 'Table1';
  style.RowHeadersVisible = rowHeaders;
  const id = new DataGridTextBoxColumn();
  id.MappingName = 'ID';
  id.HeaderText = 'Id';
  id.Width = 30;
  const name = new DataGridTextBoxColumn();
  name.MappingName = 'Name';
  name.HeaderText = 'The Name';
  name.Width = 100;
  style.GridColumnStyles.Add(id);
  style.GridColumnStyles.Add(name);
  grid.TableStyles.Add(style);
  return { grid, table };
}

const body = (grid: DataGrid): HTMLElement => grid.element.querySelector<HTMLElement>('.jf-datagrid-body')!;

describe('DataGrid', () => {
  it('draws the table style: its headers, its columns in its order and the table view rows', async () => {
    const { grid } = gridOf(['a', 'b']);
    await tick();
    expect([...body(grid).querySelectorAll('thead th')].map((th) => th.textContent)).toEqual([
      'Id',
      'The Name',
    ]);
    expect([...body(grid).querySelectorAll('tbody tr')].map((tr) => tr.textContent)).toEqual(['1a', '2b']);
    // Without a style for the table: every column, under its own name.
    const plain = new DataGrid();
    plain.DataSource = namesTable(['x']);
    await tick();
    expect([...body(plain).querySelectorAll('thead th')].map((th) => th.textContent)).toEqual([
      '',
      'ID',
      'Name',
    ]);
  });

  it('redraws once for the rows a loop adds', async () => {
    const { grid, table } = gridOf([]);
    await tick();
    const first = body(grid).firstElementChild;
    for (let i = 0; i < 50; i++) {
      const row = table.NewRow();
      row.set('ID', String(i));
      row.set('Name', 'r');
      table.addRow(row);
    }
    expect(body(grid).firstElementChild).toBe(first);
    await tick();
    expect(body(grid).querySelectorAll('tbody tr')).toHaveLength(50);
  });

  it('moves the current row, raising CurrentCellChanged and clearing the selection; ignores a row that is not there', () => {
    const { grid } = gridOf(['a', 'b', 'c']);
    let changed = 0;
    grid.CurrentCellChanged.add(() => void changed++);
    expect(grid.CurrentRowIndex).toBe(0);
    grid.Select(0);
    expect(grid.IsSelected(0)).toBe(true);
    grid.CurrentRowIndex = 2;
    expect([grid.CurrentRowIndex, changed, grid.IsSelected(0)]).toEqual([2, 1, false]);
    grid.CurrentRowIndex = 2;
    grid.CurrentRowIndex = -1;
    grid.CurrentRowIndex = 3;
    expect([grid.CurrentRowIndex, changed]).toEqual([2, 1]);
    grid.CurrentCell = new DataGridCell(2, 1);
    expect([grid.CurrentCell.RowNumber, grid.CurrentCell.ColumnNumber, changed]).toEqual([2, 1, 2]);
    grid.Select(2);
    grid.Select(7);
    expect([grid.IsSelected(2), grid.IsSelected(7)]).toEqual([true, false]);
    grid.UnSelect(2);
    expect(grid.IsSelected(2)).toBe(false);
  });

  it('follows the table: a cleared table leaves no current row, a filter keeps it in range', () => {
    const { grid, table } = gridOf(['a', 'b', 'c']);
    grid.CurrentRowIndex = 2;
    table.DefaultView.RowFilter = "Name like 'a%'";
    expect(grid.CurrentRowIndex).toBe(0);
    table.DefaultView.RowFilter = '';
    table.Clear();
    expect(grid.CurrentRowIndex).toBe(-1);
  });

  it('hit-tests the cells, headers and blank space', () => {
    const { grid } = gridOf(['a', 'b']);
    // The grid has a 2 px border; the header is 17 px; a row 17 px; the columns 30 and 100 wide.
    const at = (x: number, y: number): [number, number, number] => {
      const hit = grid.HitTest(x, y);
      return [hit.Type, hit.Row, hit.Column];
    };
    expect(at(2 + 5, 2 + 5)).toEqual([HitTestType.ColumnHeader, -1, 0]);
    expect(at(2 + 31, 2 + 16)).toEqual([HitTestType.ColumnHeader, -1, 1]);
    expect(at(2 + 5, 2 + 17)).toEqual([HitTestType.Cell, 0, 0]);
    expect(at(2 + 30, 2 + 17 + 16)).toEqual([HitTestType.Cell, 0, 1]);
    expect(at(2 + 129, 2 + 17 + 17)).toEqual([HitTestType.Cell, 1, 1]);
    expect(at(2 + 130, 2 + 17)).toEqual([HitTestType.None, -1, -1]);
    expect(at(2 + 5, 2 + 17 + 34)).toEqual([HitTestType.None, -1, -1]);
    expect(at(0, 0)).toEqual([HitTestType.None, -1, -1]);
    const withHeaders = gridOf(['a'], true).grid;
    const hit = withHeaders.HitTest(2 + 3, 2 + 17);
    expect([hit.Type, hit.Row, hit.Column]).toEqual([HitTestType.RowHeader, 0, -1]);
    expect(withHeaders.HitTest(2 + 12 + 3, 2 + 17).Column).toBe(0);
  });

  it('selects the cell clicked with the left button, and sorts by a clicked header', () => {
    const { grid, table } = gridOf(['b', 'a', 'c']);
    const press = (x: number, y: number, button = 0): void => {
      body(grid).dispatchEvent(
        new MouseEvent('mousedown', { clientX: x, clientY: y, button, bubbles: true }),
      );
    };
    press(2 + 40, 2 + 17 + 17 * 2);
    expect(grid.CurrentRowIndex).toBe(2);
    expect(grid.CurrentCell.ColumnNumber).toBe(1);
    // A right click on a grid does nothing itself: the application's handler moves the current row.
    press(2 + 40, 2 + 17, 2);
    expect(grid.CurrentRowIndex).toBe(2);
    press(2 + 40, 2 + 5);
    expect(table.DefaultView.Sort).toBe('Name ASC');
    expect(table.DefaultView.rows.map((r) => r.get('Name'))).toEqual(['a', 'b', 'c']);
    press(2 + 40, 2 + 5);
    expect(table.DefaultView.Sort).toBe('Name DESC');
  });

  it('moves with the arrow keys', () => {
    const { grid } = gridOf(['a', 'b', 'c']);
    const key = (keyCode: number): void => {
      const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'keyCode', { value: keyCode });
      body(grid).dispatchEvent(e);
    };
    key(40);
    key(40);
    key(40);
    expect(grid.CurrentRowIndex).toBe(2);
    key(38);
    expect(grid.CurrentRowIndex).toBe(1);
    key(65);
    expect(grid.CurrentRowIndex).toBe(1);
  });

  it('draws the selected rows highlighted', async () => {
    const { grid } = gridOf(['a', 'b']);
    grid.Select(1);
    await tick();
    const rows = [...body(grid).querySelectorAll('tbody tr')];
    expect(rows.map((r) => r.classList.contains('jf-selected'))).toEqual([false, true]);
    void EventArgs;
  });

  it('keeps its row elements when the current row or the selection changes, so a click on a cell completes', async () => {
    const { grid, table } = gridOf(['a', 'b', 'c']);
    await tick();
    const before = [...body(grid).querySelectorAll('tbody tr')];
    grid.CurrentRowIndex = 2;
    grid.Select(2);
    await tick();
    const after = [...body(grid).querySelectorAll('tbody tr')];
    expect(after).toEqual(before);
    expect(after.every((row, i) => row === before[i])).toBe(true);
    expect(
      after.map((r) => [r.classList.contains('jf-current'), r.classList.contains('jf-selected')]),
    ).toEqual([
      [false, false],
      [false, false],
      [true, true],
    ]);
    // A row added builds the table again.
    const row = table.NewRow();
    row.set('ID', '4');
    row.set('Name', 'd');
    table.addRow(row);
    await tick();
    const rebuilt = [...body(grid).querySelectorAll('tbody tr')];
    expect(rebuilt).toHaveLength(4);
    expect(rebuilt[0]).not.toBe(before[0]);
  });
});
