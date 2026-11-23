import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  categoryLabel,
  findJumpTarget,
  moveHighlight,
  prepareCategories,
  sortByCode,
} from "@/lib/categoryPickerMatch";

// Shared type-to-jump expense-category picker.
//
// Replaces the plain <Select> the coding forms used. The accountant opens it,
// types a category number ("200") or the start of a name ("office"), and the
// list JUMPS to the match and highlights it. Enter takes the highlighted row,
// arrows move from there, Esc closes and changes nothing.
//
// WHAT MAKES THIS DIFFERENT FROM A NORMAL COMBOBOX: the full list stays
// rendered at all times. Non-matching rows are never hidden or reordered —
// typing only moves the highlight and the scroll position. That is deliberate;
// the owner asked for a list she can still see and scroll while searching, so
// cmdk / <Command> (which filters) is the wrong primitive here.
//
// POSITIONING: a relatively-positioned panel, not a Radix Popover. This is the
// idiom VendorCombobox already uses in these same two containers (the
// CodingModal Dialog and the sticky BulkCodeBar), and it avoids putting a
// portalled layer inside a Dialog focus trap.
//
// SAVE BEHAVIOUR IS UNCHANGED: onChange hands back the same
// `expense_category.id` the <Select>'s onValueChange did. This component reads
// no money fields and writes nothing.

/**
 * @param {object}   props
 * @param {string}   props.value        selected expense_category id, or "".
 * @param {Function} props.onChange     (categoryId: string) => void — on pick.
 * @param {Array}    props.categories   expense_category rows (active only).
 * @param {boolean}  [props.disabled]
 * @param {string}   [props.placeholder]
 * @param {boolean}  [props.dedupe]     collapse repeated code+name (default true).
 * @param {string}   [props.className]  wrapper classes.
 * @param {string}   [props.buttonClassName] trigger classes (height/text size).
 * @param {string}   [props.ariaLabel]
 */
export default function CategoryPicker({
  value,
  onChange,
  categories,
  disabled = false,
  placeholder = "Select category",
  dedupe = true,
  className = "",
  buttonClassName = "",
  ariaLabel = "Category",
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // The row the keyboard is "on". Enter takes this one.
  const [highlightId, setHighlightId] = useState(null);
  const wrapRef = useRef(null);
  const listRef = useRef(null);
  const itemRefs = useRef({});

  // The rendered list: deduped and in numeric code order. `dedupe={false}`
  // keeps every row (still code-ordered).
  const rows = useMemo(
    () => (dedupe ? prepareCategories(categories) : sortByCode(categories)),
    [categories, dedupe],
  );

  // Resolve the trigger label against the RAW rows, not the deduped list, so a
  // transaction already coded to a collapsed duplicate still shows its name
  // instead of blanking out.
  const selected = useMemo(
    () => (value ? (categories || []).find((c) => c && c.id === value) || null : null),
    [categories, value],
  );

  const scrollTo = useCallback((id) => {
    const el = id ? itemRefs.current[id] : null;
    // jsdom has no scrollIntoView; guard so tests and SSR stay safe.
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, []);

  // Opening starts a fresh search, highlights whatever is already selected (so
  // arrows move from there) and brings it into view.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setHighlightId(value || null);
    // After the panel paints, so the row has a node to scroll.
    const raf = requestAnimationFrame(() => scrollTo(value || null));
    return () => cancelAnimationFrame(raf);
  }, [open, value, scrollTo]);

  // Close on an outside click, same as VendorCombobox.
  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const target = useMemo(() => findJumpTarget(rows, query), [rows, query]);
  const noMatch = query.trim().length > 0 && target === null;

  // Typing jumps the list. On no match NOTHING moves — not the scroll, not the
  // highlight, and not her current selection.
  const onQueryChange = (e) => {
    const next = e.target.value;
    setQuery(next);
    const jump = findJumpTarget(rows, next);
    if (jump) {
      setHighlightId(jump.id);
      scrollTo(jump.id);
    }
  };

  const pick = (id) => {
    if (!id) return;
    onChange(id);
    setOpen(false);
  };

  const step = (delta) => {
    const next = moveHighlight(rows, highlightId, delta);
    if (!next) return;
    setHighlightId(next);
    scrollTo(next);
  };

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      step(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      step(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(highlightId);
    } else if (e.key === "Escape") {
      // Esc closes the dropdown and nothing else. stopPropagation matters:
      // this picker lives inside a Radix Dialog, which would otherwise take
      // the Escape and close the whole coding modal.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  const triggerText = selected ? categoryLabel(selected) : placeholder;

  return (
    <div className={`relative ${className}`} ref={wrapRef}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`w-full flex items-center justify-between gap-2 border border-input rounded-md px-3 text-sm bg-background hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 ${buttonClassName}`}
      >
        <span className={`truncate text-left ${selected ? "" : "text-muted-foreground"}`}>
          {triggerText}
        </span>
        <ChevronDown className="w-4 h-4 shrink-0 text-muted-foreground" />
      </button>

      {open && (
        // Panel geometry: never narrower than the trigger, grows to fit the
        // longest label (the Contractor Welfare names are long and the bulk
        // bar's trigger is only min-w-52), capped so it cannot push outside a
        // narrow coding dialog.
        <div className="absolute z-50 mt-1 min-w-full w-max max-w-[min(28rem,80vw)] bg-popover border rounded-md shadow-lg">
          <div className="p-2 border-b">
            {/* autoFocus: open and type, no second click. */}
            <Input
              autoFocus
              value={query}
              onChange={onQueryChange}
              onKeyDown={onKeyDown}
              placeholder="Type a code or name…"
              className="h-8"
              aria-label="Jump to category by code or name"
              aria-controls="category-picker-list"
              aria-activedescendant={highlightId ? `category-option-${highlightId}` : undefined}
            />
            {noMatch && (
              <p className="mt-1 text-[11px] text-muted-foreground">No match</p>
            )}
          </div>
          {/* The FULL list, always. Typing never removes a row. */}
          <div
            id="category-picker-list"
            ref={listRef}
            role="listbox"
            aria-label={ariaLabel}
            className="max-h-60 overflow-y-auto py-1"
          >
            {rows.length === 0 && (
              <p className="px-3 py-2 text-sm text-muted-foreground">No categories</p>
            )}
            {rows.map((c) => {
              const isSelected = c.id === value;
              const isHighlighted = c.id === highlightId;
              return (
                <button
                  type="button"
                  key={c.id}
                  id={`category-option-${c.id}`}
                  role="option"
                  aria-selected={isSelected}
                  ref={(el) => {
                    if (el) itemRefs.current[c.id] = el;
                    else delete itemRefs.current[c.id];
                  }}
                  onClick={() => pick(c.id)}
                  onMouseEnter={() => setHighlightId(c.id)}
                  className={`w-full text-left px-3 py-2 text-sm flex items-center gap-2 ${
                    isHighlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
                  }`}
                >
                  <Check
                    className={`w-3.5 h-3.5 shrink-0 ${isSelected ? "opacity-100" : "opacity-0"}`}
                  />
                  <span className="truncate">{categoryLabel(c)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
