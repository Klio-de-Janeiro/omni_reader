import { read, set_cptable } from './vendor/sheetjs.mjs';
import * as cptable from './vendor/sheetjs-codepage.mjs';
import { columnName, parseAddress } from './table-core.js';

set_cptable(cptable);
const MAX_CELLS = 500000;
const EMPTY_CELL = Object.freeze({text:'', raw:'', formula:''});
const cellAddress = /^(?:[A-Z]{1,3})[1-9]\d{0,4}$/;

function biffAddress({r,c}) {
  return Number.isInteger(r) && r >= 0 && r < 65536 &&
         Number.isInteger(c) && c >= 0 && c < 256;
}

/** Read legacy Excel as inert values. Do not evaluate formulas, load links or run macros. */
export function readXlsWorkbook(data) {
  const book = read(data, {type:'array', cellFormula:false, cellHTML:false, bookVBA:false});
  if (!book.SheetNames?.length || book.SheetNames.length > 100) {
    throw new Error('XLS: требуется от 1 до 100 листов Excel.');
  }
  let total = 0;
  return book.SheetNames.map((name, index) => {
    const sheet = book.Sheets[name];
    const cells = new Map(), entries = [];
    let rows = 1, cols = 1;
    function include(row, col) {
      rows = Math.max(rows, row + 1);
      cols = Math.max(cols, col + 1);
    }
    for (const address of Object.keys(sheet)) {
      if (!cellAddress.test(address)) continue;
      const {row,col} = parseAddress(address);
      if (!biffAddress({r:row,c:col})) continue;
      const value = sheet[address];
      if (value.v == null && value.w == null) continue;
      if (++total > MAX_CELLS) throw new Error('Лимит XLS: 500 000 непустых ячеек.');
      const raw = String(value.v ?? ''), text = String(value.w ?? raw);
      entries.push({row,col,text});
      cells.set(row * 256 + col, {text,raw,formula:''});
      include(row,col);
    }
    const merges = [];
    for (const {s,e} of sheet['!merges'] || []) {
      if (!biffAddress(s) || !biffAddress(e) || e.r < s.r || e.c < s.c) continue;
      if (++total > MAX_CELLS) throw new Error('Лимит XLS: слишком много ячеек и объединений.');
      merges.push(columnName(s.c) + (s.r + 1) + ':' + columnName(e.c) + (e.r + 1));
      include(e.r,e.c);
    }
    return {
      name, hidden:!!book.Workbook?.Sheets?.[index]?.Hidden, rows, cols, merges, entries,
      cell:(row,col) => biffAddress({r:row,c:col}) ? cells.get(row * 256 + col) || EMPTY_CELL : EMPTY_CELL
    };
  });
}
