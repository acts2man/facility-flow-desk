import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import { byStaffName } from "@/lib/codingSort";
import { filterStaff, staffDisplayName, staffSubtitle } from "@/lib/staffPickerMatch";

// Type-to-search Staff / Contractor picker (replaces the plain <Select>).
// Same panel idiom as VendorCombobox / CategoryPicker: a relatively positioned
// panel (no portal, so it is safe inside a Dialog). Typing filters by any part
// of the name. DISPLAY ONLY: onChange hands back the same `staff.id` (or null
// for "None") the <Select> did, and the same people are offered (status
// "active" only, same sort).
//
// props: value (staff id or ""), onChange(id|null), staff (all staff rows),
// invalid (red border), className, buttonClassName, ariaLabel.
const NONE = "__none__";

export default function StaffPicker({
  value,
  onChange,
  staff,
  disabled = false,
  invalid = false,
  className = "",
  buttonClassName = "",
  ariaLabel = "Staff / Contractor",
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hi, setHi] = useState(0);
  const wrapRef = useRef(null);
  const itemRefs = useRef([]);

  // Same people as the old dropdown: active only, same order.
  const people = useMemo(
    () => [...(staff || [])].filter((s) => s.status === "active").sort(byStaffName),
    [staff],
  );
  // Trigger label resolves against ALL rows so an already-saved, now-inactive
  // person still shows by name (they just are not offered for new picks).
  const selected = useMemo(
    () => (value ? (staff || []).find((s) => s && s.id === value) || null : null),
    [staff, value],
  );

  const matches = useMemo(() => filterStaff(people, query), [people, query]);
  const rows = useMemo(
    () => (query.trim() ? matches : [{ id: NONE }, ...matches]),
    [matches, query],
  );
  const noMatch = query.trim().length > 0 && matches.length === 0;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const idx = value ? people.findIndex((s) => s.id === value) + 1 : 0;
    setHi(Math.max(idx, 0));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  useEffect(() => {
    const el = itemRefs.current[hi];
    if (open && el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [hi, open]);

  const pick = (row) => {
    if (!row) return;
    onChange(row.id === NONE ? null : row.id);
    setOpen(false);
  };

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHi((h) => Math.min(h + 1, rows.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHi((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(rows[hi]);
    } else if (e.key === "Escape") {
      // Close only the picker, not the surrounding Dialog; change nothing.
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
        className={`w-full flex items-center justify-between gap-2 border rounded-md px-3 text-sm bg-background hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 ${
          invalid ? "border-red-400 ring-1 ring-red-300" : "border-input"
        } ${buttonClassName}`}
      >
        <span className={`truncate text-left ${selected ? "" : "text-muted-foreground"}`}>
          {selected ? staffDisplayName(selected) : "None"}
        </span>
        <ChevronDown className="w-4 h-4 shrink-0 text-muted-foreground" />
      </button>

      {open && (
        <div className="absolute z-50 mt-1 min-w-full w-max max-w-[min(28rem,80vw)] bg-popover border rounded-md shadow-lg">
          <div className="p-2 border-b">
            <Input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHi(0);
              }}
              onKeyDown={onKeyDown}
              placeholder="Type part of a name…"
              className="h-8"
              aria-label="Search staff or contractor by name"
            />
          </div>
          <div role="listbox" aria-label={ariaLabel} className="max-h-60 overflow-y-auto py-1">
            {noMatch && <p className="px-3 py-3 text-sm text-muted-foreground text-center">No match</p>}
            {rows.map((row, i) => {
              const isNone = row.id === NONE;
              const isSelected = isNone ? !value : row.id === value;
              const sub = isNone ? "" : staffSubtitle(row);
              return (
                <button
                  type="button"
                  key={row.id}
                  role="option"
                  aria-selected={isSelected}
                  ref={(el) => { itemRefs.current[i] = el; }}
                  onClick={() => pick(row)}
                  onMouseEnter={() => setHi(i)}
                  className={`w-full text-left px-3 py-2 text-sm flex items-start gap-2 ${
                    i === hi ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
                  }`}
                >
                  <Check className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${isSelected ? "opacity-100" : "opacity-0"}`} />
                  <span className="min-w-0">
                    <span className="block truncate">{isNone ? "None" : staffDisplayName(row)}</span>
                    {sub && <span className="block text-xs text-muted-foreground truncate">{sub}</span>}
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
