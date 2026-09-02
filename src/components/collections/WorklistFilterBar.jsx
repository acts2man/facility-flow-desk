import React from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { MultiSelect } from "@/components/ui/multi-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { X, Users, List, Search } from "lucide-react";
import {
  SORT_OPTIONS,
  VIEW_FLAT,
  VIEW_GROUPED,
  HAS_EMAIL_ANY,
  HAS_EMAIL_YES,
  HAS_EMAIL_NO,
  filterChips,
  isFilterActive,
  clearFilters,
  removeChip,
} from "@/lib/collectionsFilters";

/**
 * WorklistFilterBar — the view toggle, the filters, the sort and the chips.
 *
 * IT REPORTS WHAT IT HID, AND IT NEVER TOUCHES THE PROGRESS BAR.
 * "Showing 12 of 44" is printed whenever a filter is on, and the day's progress
 * denominator is left alone — filtering is a way of reading the list, not a way
 * of shortening it. A filter that could shrink the denominator would let someone
 * hide work and read 100% with the day half done, so the bar above this
 * component always counts every open row the sweep wrote.
 *
 * Sort applies to GROUPS. Inside a group, rows keep the flat list's own order.
 */

const money = (n) => `$${Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

function amountValue(n) {
  return Number.isFinite(n) ? String(n) : "";
}

/** An in-progress entry ("", "-", "1e") is NO BOUND, not NaN — a NaN in state
 *  round-trips through the URL as nothing and blanks the field mid-typing. */
function toAmount(raw) {
  if (raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export default function WorklistFilterBar({
  state,
  onChange,
  options,
  /** Items visible after filtering, and the day's full open count. */
  shownCount,
  totalCount,
  shownAmount,
  /** Loose items an explicit has-email filter removed — reported, never silent. */
  hiddenUngroupedCount = 0,
  /** Groups the fan-out fix collapsed away, so the screen does not quietly
   *  disagree with the database. */
  mergedAwayCount = 0,
  groupsUnavailable = false,
}) {
  const active = isFilterActive(state);
  const chips = filterChips(state, options.tracks);
  const set = (patch) => onChange({ ...state, ...patch });

  return (
    <div className="rounded-md border p-3 space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        {/* View toggle — grouped is the default. */}
        <div className="inline-flex rounded-md border overflow-hidden">
          <Button
            type="button"
            size="sm"
            variant={state.view === VIEW_GROUPED ? "default" : "ghost"}
            className="h-7 rounded-none text-xs"
            onClick={() => set({ view: VIEW_GROUPED })}
            disabled={groupsUnavailable}
            aria-pressed={state.view === VIEW_GROUPED}
          >
            <Users className="w-3.5 h-3.5 mr-1.5" />Group by recipient
          </Button>
          <Button
            type="button"
            size="sm"
            variant={state.view === VIEW_FLAT ? "default" : "ghost"}
            className="h-7 rounded-none text-xs"
            onClick={() => set({ view: VIEW_FLAT })}
            aria-pressed={state.view === VIEW_FLAT}
          >
            <List className="w-3.5 h-3.5 mr-1.5" />Flat list
          </Button>
        </div>

        <span className="text-xs text-muted-foreground">
          {active ? (
            <>
              showing <span className="font-semibold text-foreground">{shownCount}</span> of{" "}
              {totalCount}
              {Number.isFinite(shownAmount) ? ` · ${money(shownAmount)}` : ""}
            </>
          ) : (
            <>
              {totalCount} item{totalCount === 1 ? "" : "s"} open
            </>
          )}
        </span>

        <div className="ml-auto flex items-center gap-2">
          <span className="text-xs text-muted-foreground hidden sm:inline">Sort</span>
          <Select value={state.sort} onValueChange={(v) => set({ sort: v })}>
            <SelectTrigger className="h-7 w-[150px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value} className="text-xs">
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <MultiSelect
          className="h-7 text-xs w-[150px]"
          options={options.payers}
          value={state.payers}
          onChange={(v) => set({ payers: v })}
          allLabel="All payers"
        />
        <MultiSelect
          className="h-7 text-xs w-[150px]"
          options={options.llcs}
          value={state.llcs}
          onChange={(v) => set({ llcs: v })}
          allLabel="All LLCs"
        />
        <MultiSelect
          className="h-7 text-xs w-[140px]"
          options={options.tracks}
          value={state.tracks}
          onChange={(v) => set({ tracks: v })}
          allLabel="All tracks"
        />
        <Select
          value={state.hasEmail}
          onValueChange={(v) => set({ hasEmail: v })}
        >
          <SelectTrigger className="h-7 w-[150px] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={HAS_EMAIL_ANY} className="text-xs">Any contact method</SelectItem>
            <SelectItem value={HAS_EMAIL_YES} className="text-xs">Has billing email</SelectItem>
            <SelectItem value={HAS_EMAIL_NO} className="text-xs">No billing email</SelectItem>
          </SelectContent>
        </Select>

        <div className="flex items-center gap-1">
          <Input
            type="number"
            inputMode="decimal"
            placeholder="Min $"
            className="h-7 w-[92px] text-xs"
            value={amountValue(state.minAmount)}
            onChange={(e) => set({ minAmount: toAmount(e.target.value) })}
            aria-label="Minimum amount"
          />
          <span className="text-xs text-muted-foreground">–</span>
          <Input
            type="number"
            inputMode="decimal"
            placeholder="Max $"
            className="h-7 w-[92px] text-xs"
            value={amountValue(state.maxAmount)}
            onChange={(e) => set({ maxAmount: toAmount(e.target.value) })}
            aria-label="Maximum amount"
          />
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Resident"
            className="h-7 w-[160px] text-xs pl-7"
            value={state.resident}
            onChange={(e) => set({ resident: e.target.value })}
            aria-label="Filter by resident name"
          />
        </div>
      </div>

      {/* Chips */}
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {chips.map((chip) => (
            <Badge
              key={chip.id}
              variant="outline"
              className="text-[10px] gap-1 pl-2 pr-1 py-0.5 bg-slate-50"
            >
              <span className="truncate max-w-[220px]">{chip.label}</span>
              <button
                type="button"
                className="rounded-sm hover:bg-slate-200 p-0.5"
                onClick={() => onChange(removeChip(state, chip))}
                aria-label={`Remove filter ${chip.label}`}
              >
                <X className="w-3 h-3" />
              </button>
            </Badge>
          ))}
          <Button
            size="sm"
            variant="ghost"
            className="h-6 text-[11px] px-2"
            onClick={() => onChange(clearFilters(state))}
          >
            Clear all
          </Button>
        </div>
      )}

      {/* Anything the screen took away, said out loud. */}
      {(active || hiddenUngroupedCount > 0 || mergedAwayCount > 0) && (
        <div className="text-[11px] text-muted-foreground space-y-0.5 pt-0.5 border-t">
          {active && (
            <p className="pt-1">
              Filters change what is listed, not the day&apos;s progress — the bar above still
              counts all {totalCount} open items.
            </p>
          )}
          {hiddenUngroupedCount > 0 && (
            <p>
              {hiddenUngroupedCount} item{hiddenUngroupedCount === 1 ? "" : "s"} not tied to a
              recipient {hiddenUngroupedCount === 1 ? "is" : "are"} hidden by the contact-method
              filter.
            </p>
          )}
          {mergedAwayCount > 0 && (
            <p className="text-amber-800">
              {mergedAwayCount} recipient group{mergedAwayCount === 1 ? " was" : "s were"} merged
              away: the database returned the same item under more than one recipient, so each item
              is counted once here.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
