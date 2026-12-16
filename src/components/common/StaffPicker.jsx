import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import { filterStaffOptions, prepareStaffOptions } from "@/lib/staffPickerSearch";

// Type-to-search Staff / Contractor picker for the expense-coding forms.
//
// Replaces the plain <Select> that listed active staff only. Rules (inactive
// people listed and tagged, active first, search by any name or aka name) are
// in src/lib/staffPickerSearch.js.
//
// Same positioning idiom as CategoryPicker and VendorCombobox: a relatively
// positioned panel, not a portalled popover, because it lives inside the
// coding Dialog's focus trap.
//
// SAVE BEHAVIOUR IS UNCHANGED: onChange hands back a staff id, or null for
// "None", exactly as the old <Select> did.

const NONE = "__none__";

export default function StaffPicker({
  value,
  onChange,
  staff,
  disabled = false,
  placeholder = "None",
  className = "",
  buttonClassName = "",
  ariaLabel = "Staff / Contractor",
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightId, setHighlightId] = useState(null);
  const wrapRef = useRef(null);
  const itemRefs = useRef({});

  const options = useMemo(() => prepareStaffOptions(staff), [staff]);
  const shown = useMemo(() => filterStaffOptions(options, query), [options, query]);
  // "None" is offered only while nothing is typed.
  const rows = useMemo(
    () => (query.trim() ? shown : [{ id: NONE, label: "None", sub: "", inactive: false }, ...shown]),
    [shown, query],
  );
  const selected = value ? options.find((o) => o.id === value) || null : null;

  const scrollTo = useCallback((id) => {
    const el = id ? itemRefs.current[id] : null;
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setHighlightId(value || NONE);
    const raf = requestAnimationFrame(() => scrollTo(value || NONE));
    return () => cancelAnimationFrame(raf);
  }, [open, value, scrollTo]);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // While typing, keep the highlight on the first match.
  const onQueryChange = (e) => {
    const next = e.target.value;
    setQuery(next);
    const first = filterStaffOptions(options, next)[0];
    setHighlightId(next.trim() ? first?.id || null : NONE);
  };

  const pick = (id) => {
    if (!id) return;
    onChange(id === NONE ? null : id);
    setOpen(false);
  };

  const step = (delta) => {
    if (rows.length === 0) return;
    const i = rows.findIndex((r) => r.id === highlightId);
    const next = rows[Math.min(rows.length - 1, Math.max(0, (i < 0 ? -1 : i) + delta))];
    setHighlightId(next.id);
    scrollTo(next.id);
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
      // Keep Esc from reaching the Dialog and closing the whole coding modal.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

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
          {selected ? selected.label : placeholder}
          {selected?.inactive && <span className="ml-1 text-[10px] text-muted-foreground">(Inactive)</span>}
        </span>
        <ChevronDown className="w-4 h-4 shrink-0 text-muted-foreground" />
      </button>

      {open && (
        <div className="absolute z-50 mt-1 min-w-full w-max max-w-[min(28rem,80vw)] bg-popover border rounded-md shadow-lg">
          <div className="p-2 border-b">
            <Input
              autoFocus
              value={query}
              onChange={onQueryChange}
              onKeyDown={onKeyDown}
              placeholder="Type part of a name…"
              className="h-8"
              aria-label="Search staff or contractor by name"
            />
          </div>
          <div role="listbox" aria-label={ariaLabel} className="max-h-60 overflow-y-auto py-1">
            {rows.length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">No match</p>}
            {rows.map((o) => {
              const isSelected = o.id === NONE ? !value : o.id === value;
              const isHighlighted = o.id === highlightId;
              return (
                <button
                  type="button"
                  key={o.id}
                  role="option"
                  aria-selected={isSelected}
                  ref={(el) => {
                    if (el) itemRefs.current[o.id] = el;
                    else delete itemRefs.current[o.id];
                  }}
                  onClick={() => pick(o.id)}
                  onMouseEnter={() => setHighlightId(o.id)}
                  className={`w-full text-left px-3 py-1.5 text-sm flex items-start gap-2 ${
                    isHighlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
                  }`}
                >
                  <Check className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${isSelected ? "opacity-100" : "opacity-0"}`} />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate">{o.label}</span>
                      {o.inactive && (
                        <span className="text-[10px] px-1 rounded bg-muted text-muted-foreground border">Inactive</span>
                      )}
                    </span>
                    {o.sub && <span className="block text-[11px] text-muted-foreground truncate">{o.sub}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
