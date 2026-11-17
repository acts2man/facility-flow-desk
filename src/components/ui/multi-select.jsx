import React from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";

/**
 * Minimal multi-select dropdown built on Popover + Checkbox (no external combobox
 * dep). `value` is an array of selected option values; `onChange` receives the
 * next array. An empty selection means "all" — the trigger reads `allLabel` and
 * the caller treats [] as no filter.
 *
 * @param {Array<{value: string, label: string}>} options
 * @param {string[]} value            currently-selected values
 * @param {(next: string[]) => void} onChange
 * @param {string} [allLabel]         trigger text when nothing is selected
 * @param {string} [placeholder]      falls back to allLabel
 * @param {string} [className]        width/utility classes for the trigger
 * @param {boolean} [showSelectAll]   adds a "Select all" action (onChange receives every option value)
 * @param {string} [allSelectedLabel] trigger text when EVERY option is selected
 *
 * An option may carry `count` (number); it is shown beside the label. All three
 * extras are optional: callers that pass none render exactly as before.
 */
export function MultiSelect({
  options = [],
  value = [],
  onChange,
  allLabel = "All",
  placeholder,
  className = "",
  showSelectAll = false,
  allSelectedLabel,
}) {
  const selected = new Set(value);
  const toggle = (v) => {
    const next = new Set(selected);
    if (next.has(v)) next.delete(v); else next.add(v);
    onChange(Array.from(next));
  };

  const allSelected = options.length > 0 && options.every((o) => selected.has(o.value));
  const triggerLabel =
    allSelectedLabel && allSelected
      ? allSelectedLabel
      : value.length === 0
      ? (placeholder || allLabel)
      : value.length === 1
        ? (options.find((o) => o.value === value[0])?.label ?? value[0])
        : `${value.length} selected`;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          className={`justify-between font-normal ${className}`}
        >
          <span className="truncate">{triggerLabel}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[260px] p-1" align="start">
        <div className="flex items-center justify-between px-2 py-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            {value.length ? `${value.length} selected` : allLabel}
          </span>
          <span className="flex items-center gap-3">
            {showSelectAll && !allSelected && options.length > 0 && (
              <button
                type="button"
                className="text-xs font-medium text-primary hover:underline"
                onClick={() => onChange(options.map((o) => o.value))}
              >
                Select all
              </button>
            )}
            {value.length > 0 && (
              <button
                type="button"
                className="text-xs font-medium text-primary hover:underline"
                onClick={() => onChange([])}
              >
                Clear
              </button>
            )}
          </span>
        </div>
        <div className="max-h-72 overflow-y-auto">
          {options.length === 0 && (
            <div className="px-2 py-4 text-center text-xs text-muted-foreground">No options</div>
          )}
          {options.map((o) => {
            const on = selected.has(o.value);
            return (
              <button
                key={o.value}
                type="button"
                onClick={() => toggle(o.value)}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent"
              >
                <Checkbox checked={on} tabIndex={-1} aria-hidden="true" className="pointer-events-none" />
                <span className="flex-1 truncate">{o.label}</span>
                {typeof o.count === "number" && (
                  <span className="text-xs tabular-nums text-muted-foreground">{o.count}</span>
                )}
                {on && <Check className="h-4 w-4 opacity-70" />}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default MultiSelect;
