import React, { useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { nextSort, ariaSort, activeFilterCount } from "@/lib/adminCertListControls";

/**
 * Shared pieces for the People and Sessions lists: the sort / filter state, the clickable headers, the filter boxes,
 * the "12 of 28" line and the phone layout switch. The rules themselves are in src/lib/adminCertListControls.js.
 */

// Below this width the list is drawn as stacked cards instead of a table, so nothing has to be scrolled sideways.
export const CARD_LAYOUT_BELOW_PX = 700;
// From this width up the table has room for a filter box under every header. Narrower than this (a tablet, a small
// laptop, a phone) the filters open from a "Filters" button instead, so the table still fits without sideways scrolling.
export const INLINE_FILTERS_FROM_PX = 980;

/**
 * { ref, cards, inlineFilters }. Put `ref` on the list's outer element. It measures the LIST's own width, not the
 * window, because the desktop sidebar takes 15rem of the window. Until a width is known (and in a test environment
 * with no layout) it answers the full desktop layout: a table with the filter row.
 */
export function useListLayout() {
  const ref = useRef(null);
  const [width, setWidth] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWidth(w);
    };
    measure();
    if (typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return {
    ref,
    cards: width !== null && width < CARD_LAYOUT_BELOW_PX,
    inlineFilters: width === null || width >= INLINE_FILTERS_FROM_PX,
  };
}

/** Filters + sort for one list. `empty` is the list's empty filter object. */
export function useListControls(empty) {
  const [filters, setFilters] = useState(empty);
  const [sort, setSort] = useState(null);
  return {
    filters,
    sort,
    setFilter: (key, value) => setFilters((f) => ({ ...f, [key]: value })),
    clearFilters: () => setFilters(empty),
    toggleSort: (column) => setSort((s) => nextSort(s, column)),
    activeCount: activeFilterCount(filters, empty),
  };
}

function SortArrow({ sort, column }) {
  if (!sort || sort.column !== column) return <ArrowUpDown className="w-3.5 h-3.5 shrink-0 opacity-30" aria-hidden="true" />;
  return sort.dir === "asc"
    ? <ArrowUp className="w-3.5 h-3.5 shrink-0 text-foreground" aria-hidden="true" data-sort-arrow="asc" />
    : <ArrowDown className="w-3.5 h-3.5 shrink-0 text-foreground" aria-hidden="true" data-sort-arrow="desc" />;
}

const sortHint = (sort, column, label) => {
  if (!sort || sort.column !== column) return `Sort by ${label}`;
  return sort.dir === "asc" ? `${label}: sorted ascending. Click for descending.` : `${label}: sorted descending. Click for the default order.`;
};

// Header cells stay at the top of the scrolling list. border-separate on the table keeps their bottom line while stuck.
const HEAD_CELL = "sticky top-0 z-20 bg-card h-10 px-2 text-left align-middle font-medium text-muted-foreground border-b";

/** A column header that sorts: ascending, descending, then back to the default order. */
export function SortHeader({ column, label, sort, onSort, className = "" }) {
  const active = !!sort && sort.column === column;
  return (
    <th scope="col" aria-sort={ariaSort(sort, column)} className={`${HEAD_CELL} ${className}`}>
      <button
        type="button"
        onClick={() => onSort(column)}
        title={sortHint(sort, column, label)}
        data-testid={`sort-${column}`}
        className={`inline-flex items-center gap-1 min-h-0 text-left rounded px-1 -mx-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${active ? "text-foreground" : ""}`}
      >
        {label}
        <SortArrow sort={sort} column={column} />
      </button>
    </th>
  );
}

/** A header cell with no sort (the Actions column). */
export function PlainHeader({ children, className = "" }) {
  return <th scope="col" className={`${HEAD_CELL} ${className}`}>{children}</th>;
}

/** The second header row's cell: holds one column's filter. It scrolls away with the rows. */
export function FilterCell({ children, className = "" }) {
  return <th className={`px-2 py-1.5 align-top font-normal border-b bg-muted/30 ${className}`}>{children}</th>;
}

/**
 * How far above its natural sticking point a stuck element must sit to be flush with the top of the scrolling page.
 * A stuck element stops at the scroller's padding, not its edge, so with top: 0 the cards would show through a gap the
 * size of that padding. This reads the padding of the nearest scrolling ancestor (the page's <main>). 0 if none.
 */
function useScrollerPaddingTop(ref) {
  const [pad, setPad] = useState(0);
  useLayoutEffect(() => {
    let el = ref.current ? ref.current.parentElement : null;
    while (el && !/(auto|scroll)/.test(window.getComputedStyle(el).overflowY)) el = el.parentElement;
    const value = el ? parseFloat(window.getComputedStyle(el).paddingTop) : 0;
    setPad(Number.isFinite(value) ? value : 0);
  }, [ref]);
  return pad;
}

/**
 * Card layout: the column headers as a strip of buttons that stays at the top while the cards scroll. Same three-step
 * sort as the table headers. The strip scrolls sideways on its own; the cards never do.
 */
export function SortStrip({ columns, sort, onSort }) {
  const ref = useRef(null);
  const pad = useScrollerPaddingTop(ref);
  return (
    // Two layers: the outer one sticks, the inner one scrolls sideways.
    <div ref={ref} className="sticky z-20 -mx-4 bg-background border-b" style={{ top: -pad }} data-testid="sort-strip">
      <div className="px-4 py-2 flex items-center gap-2 overflow-x-auto max-md:flex-wrap max-md:overflow-visible" role="group" aria-label="Sort by column">
        <span className="text-xs text-muted-foreground shrink-0">Sort</span>
        {columns.map((c) => {
          const active = !!sort && sort.column === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => onSort(c.id)}
              aria-pressed={active}
              title={sortHint(sort, c.id, c.label)}
              data-testid={`sort-${c.id}`}
              className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-3 text-xs whitespace-nowrap ${active ? "bg-primary/10 border-primary text-foreground font-medium" : "bg-card text-muted-foreground"}`}
            >
              {c.label}
              <SortArrow sort={sort} column={c.id} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── Filter boxes (the same ones in the table's filter row and in the phone's Filters sheet) ──

const BOX = "h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
// 16px text in the sheet, so a phone does not zoom the page when a box is tapped.
const BOX_SHEET = "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export function TextFilter({ label, value, onChange, big = false, testId }) {
  return (
    <input
      type="search" size={1} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder="Search"
      data-testid={testId} className={big ? BOX_SHEET : BOX}
    />
  );
}

export function SelectFilter({ label, value, onChange, options, big = false, testId }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} data-testid={testId} className={big ? BOX_SHEET : BOX}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

/** Two boxes: from / to dates, or min / max numbers. `stack` puts them one above the other (table header). */
export function RangeFilter({ label, type, low, high, onLow, onHigh, lowLabel, highLabel, big = false, stack = false, testId }) {
  const cls = big ? BOX_SHEET : BOX;
  const numeric = type === "number";
  const box = (value, onChange, word, suffix) => (
    <input
      type={numeric ? "text" : "date"} inputMode={numeric ? "numeric" : undefined}
      value={value} onChange={(e) => onChange(e.target.value)}
      aria-label={`${label} ${word.toLowerCase()}`} placeholder={numeric ? word : undefined} title={`${label}: ${word.toLowerCase()}`}
      data-testid={testId ? `${testId}-${suffix}` : undefined} className={cls}
    />
  );
  return (
    <div className={stack ? "flex flex-col gap-1" : "flex items-center gap-1"}>
      {box(low, onLow, lowLabel, "low")}
      {box(high, onHigh, highLabel, "high")}
    </div>
  );
}

/** "12 of 28", an optional note, and Clear filters (shown only while a filter is in use). */
export function MatchCount({ matched, total, noun, note = null, activeCount, onClear, testId }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-live="polite">
      <span data-testid={testId}><span className="font-medium">{matched} of {total}</span> {noun}</span>
      {note && <span className="text-muted-foreground" data-testid={`${testId}-note`}>{note}</span>}
      {activeCount > 0 && (
        <Button type="button" variant="outline" size="sm" className="h-8 min-h-0" onClick={onClear} data-testid={`${testId}-clear`}>
          Clear filters
        </Button>
      )}
    </div>
  );
}

/** Narrow layouts: the "Filters" button and the sheet it opens. `children` are the labelled filter fields. */
export function FiltersSheetButton({ activeCount, matched, noun, onClear, children }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" className="gap-1.5" onClick={() => setOpen(true)} data-testid="filters-button">
        <SlidersHorizontal className="w-4 h-4" /> Filters{activeCount > 0 ? ` (${activeCount})` : ""}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="p-0 max-h-[90vh] rounded-t-2xl flex flex-col gap-0" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
          <div className="px-5 pt-4 pb-2 border-b border-border">
            <SheetTitle className="text-sm">Filters</SheetTitle>
            <SheetDescription className="text-xs" data-testid="filters-sheet-count">{matched} {noun} {matched === 1 ? "matches" : "match"}</SheetDescription>
          </div>
          <div className="flex-1 overflow-y-auto mobile-scroll px-5 py-4">
            <div className="grid gap-4" data-testid="filters-sheet">{children}</div>
          </div>
          <div className="px-5 py-3 border-t border-border flex items-center gap-3">
            <Button type="button" variant="outline" className="flex-1" onClick={onClear} disabled={activeCount === 0}>Clear filters</Button>
            <Button type="button" className="flex-1" onClick={() => setOpen(false)} data-testid="filters-sheet-done">Show {matched}</Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** One labelled field inside the Filters sheet. */
export function SheetField({ label, children }) {
  return (
    <div>
      <div className="text-xs font-medium text-muted-foreground mb-1">{label}</div>
      {children}
    </div>
  );
}
