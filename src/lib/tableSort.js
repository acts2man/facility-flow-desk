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

/** const { sorted, sort, toggle } = useTableSort(rows, columns) */
export function useTableSort(rows, columns, initial = null) {
  const [sort, setSort] = useState(initial);
  const toggle = useCallback((key) => setSort(s => nextSort(s, key)), []);
  const sorted = useMemo(() => sortRows(rows, columns, sort), [rows, columns, sort]);
  return { sorted, sort, toggle };
}
