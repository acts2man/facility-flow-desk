// Click-to-sort for report tables. Display only: it re-orders rows already on
// screen and never changes a number. Blank values always sort last, in either
// direction, so "Not set" rows never crowd the top of a descending sort.
import { useState, useMemo, useCallback } from "react";

export function isBlank(v) {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "") || (typeof v === "number" && Number.isNaN(v));
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Compare two non-blank values: numbers (and Dates) by value, text naturally. */
export function compareValues(a, b) {
  if (a instanceof Date) a = a.getTime();
  if (b instanceof Date) b = b.getTime();
  if (typeof a === "number" && typeof b === "number") return a - b;
  return collator.compare(String(a), String(b));
}

/**
 * Sort `rows` by `columns[sort.key].get(row)`. sort = { key, dir: "asc"|"desc" }
 * or null (original order). Stable: ties keep the incoming order.
 */
export function sortRows(rows, columns, sort) {
  const col = sort && columns && columns[sort.key];
  if (!col) return rows;
  const dir = sort.dir === "desc" ? -1 : 1;
  return rows
    .map((row, i) => ({ row, i, v: col.get(row) }))
    .sort((x, y) => {
      const bx = isBlank(x.v), by = isBlank(y.v);
      if (bx || by) return bx && by ? x.i - y.i : bx ? 1 : -1;
      return compareValues(x.v, y.v) * dir || x.i - y.i;
    })
    .map(x => x.row);
}

/** Next state when a header is clicked: asc -> desc -> back to original order. */
export function nextSort(sort, key) {
  if (!sort || sort.key !== key) return { key, dir: "asc" };
  if (sort.dir === "asc") return { key, dir: "desc" };
  return null;
}

export const BLANK_LABEL = "(blank)";

/** Text a row shows for a column in the filter list. Blank values read "(blank)". */
export function filterLabel(col, row) {
  const v = col.get(row);
  if (isBlank(v)) return BLANK_LABEL;
  if (typeof v === "number" && col.filterText) return col.filterText(row);
  return String(v);
}

/** Keep rows whose label is in each column's selected set. filters = { key: Set<label> } */
export function filterRows(rows, columns, filters) {
  const active = Object.entries(filters || {}).filter(([k, set]) => set && set.size > 0 && columns[k]);
  if (!active.length) return rows;
  return rows.filter(row => active.every(([k, set]) => set.has(filterLabel(columns[k], row))));
}

/** Distinct labels (sorted) for a column over the given rows. */
export function distinctLabels(rows, col) {
  const seen = new Set();
  for (const r of rows) seen.add(filterLabel(col, r));
  return [...seen].sort((a, b) => (a === BLANK_LABEL) - (b === BLANK_LABEL) || collator.compare(a, b));
}

/**
 * const { sorted, sort, toggle, filters, setColumnFilter, clearFilters, optionsFor }
 *   = useTableSort(rows, columns)
 * `sorted` is filtered then sorted. Display only.
 */
export function useTableSort(rows, columns, initial = null) {
  const [sort, setSort] = useState(initial);
  const [filters, setFilters] = useState({});
  const toggle = useCallback((key) => setSort(s => nextSort(s, key)), []);
  const setColumnFilter = useCallback((key, set) => setFilters(f => {
    const next = { ...f };
    if (!set || set.size === 0) delete next[key]; else next[key] = set;
    return next;
  }), []);
  const clearFilters = useCallback(() => setFilters({}), []);
  const filtered = useMemo(() => filterRows(rows, columns, filters), [rows, columns, filters]);
  const sorted = useMemo(() => sortRows(filtered, columns, sort), [filtered, columns, sort]);
  // Options come from every other column's filter applied, so the list never offers a dead end.
  const optionsFor = useCallback((key) => {
    const others = { ...filters }; delete others[key];
    return distinctLabels(filterRows(rows, columns, others), columns[key]);
  }, [rows, columns, filters]);
  const canFilter = useCallback((key) => columns[key]?.filter !== false, [columns]);
  return { sorted, sort, toggle, filters, setColumnFilter, clearFilters, optionsFor, canFilter, totalRows: rows.length };
}
