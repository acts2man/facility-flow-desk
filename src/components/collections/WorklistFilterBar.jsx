import React from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MultiSelect } from "@/components/ui/multi-select";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Users, List, X, SlidersHorizontal } from "lucide-react";
import { GROUP_SORTS } from "@/lib/collectionsGroups";
import {
  VIEW_GROUPED, VIEW_FLAT, HAS_EMAIL_ANY, HAS_EMAIL_YES, HAS_EMAIL_NO,
  filterChips, hasActiveFilters,
} from "@/lib/collectionsFilters";

/**
 * WorklistFilterBar — the view toggle, the filters, and the honest count.
 *
 * THE COUNT IS NOT THE PROGRESS BAR. "Showing 12 of 54" describes the FILTER;
 * the progress bar above it always counts every open item the sweep wrote for
 * today, filtered or not. Letting a filter move the progress denominator would
 * let an accountant hide work and read 100% with the day half done.
 *
 * Every filter option is drawn from what is actually on today's list, so the
 * bar can never offer a choice that matches nothing.
 */
export default function WorklistFilterBar({
  view,
  onViewChange,
  sort,
  onSortChange,
  filters,
  onFiltersChange,
  onRemoveFilter,
  onClearFilters,
  options,
  shownCount,
  totalCount,
  /** True when an explicit has-email filter is hiding ungrouped work. */
  emailFilterHidesUngrouped = 0,
}) {
  const chips = filterChips(filters);
  const active = hasActiveFilters(filters);
  const set = (patch) => onFiltersChange({ ...filters, ...patch });

  return (
    <div className="rounded-md border p-3 space-y-3">
      {/* ── View toggle + count + sort ─────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border overflow-hidden">
          <Button
            size="sm"
            variant={view === VIEW_GROUPED ? "default" : "ghost"}
            className="h-7 rounded-none text-xs"
            onClick={() => onViewChange(VIEW_GROUPED)}
            aria-pressed={view === VIEW_GROUPED}
          >
            <Users className="w-3.5 h-3.5 mr-1.5" />Group by recipient
          </Button>
          <Button
            size="sm"
            variant={view === VIEW_FLAT ? "default" : "ghost"}
            className="h-7 rounded-none text-xs border-l"
            onClick={() => onViewChange(VIEW_FLAT)}
            aria-pressed={view === VIEW_FLAT}
          >
            <List className="w-3.5 h-3.5 mr-1.5" />Flat list
          </Button>
        </div>

        <span className="text-xs text-muted-foreground">
          Showing <span className="font-medium text-foreground">{shownCount}</span> of {totalCount}
        </span>

        {view === VIEW_GROUPED && (
          <div className="ml-auto flex items-center gap-2">
            <Label className="text-xs text-muted-foreground">Sort</Label>
            <Select value={sort} onValueChange={onSortChange}>
              <SelectTrigger className="h-7 w-40 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {GROUP_SORTS.map((s) => (
                  <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {/* ── Filters ───────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-end gap-2 max-md:grid max-md:grid-cols-2 max-md:gap-3 max-md:[&>div]:min-w-0 max-md:[&_label]:block max-md:[&_button]:w-full max-md:[&_input]:w-full">
        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Payer</Label>
          <MultiSelect
            options={options.payers}
            value={filters.payers}
            onChange={(payers) => set({ payers })}
            allLabel="All payers"
            className="h-7 w-44 text-xs"
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">LLC</Label>
          <MultiSelect
            options={options.llcs}
            value={filters.llcs}
            onChange={(llcs) => set({ llcs })}
            allLabel="All LLCs"
            className="h-7 w-44 text-xs"
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Track</Label>
          <MultiSelect
            options={options.tracks}
            value={filters.tracks}
            onChange={(tracks) => set({ tracks })}
            allLabel="All tracks"
            className="h-7 w-40 text-xs"
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Min $</Label>
          <Input
            type="number"
            inputMode="decimal"
            className="h-7 w-24 text-xs"
            value={filters.min}
            onChange={(e) => set({ min: e.target.value })}
            placeholder="0"
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Max $</Label>
          <Input
            type="number"
            inputMode="decimal"
            className="h-7 w-24 text-xs"
            value={filters.max}
            onChange={(e) => set({ max: e.target.value })}
            placeholder="—"
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Resident</Label>
          <Input
            className="h-7 w-44 text-xs"
            value={filters.resident}
            onChange={(e) => set({ resident: e.target.value })}
            placeholder="Name contains…"
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Billing email</Label>
          <Select value={filters.hasEmail} onValueChange={(hasEmail) => set({ hasEmail })}>
            <SelectTrigger className="h-7 w-28 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={HAS_EMAIL_ANY}>Any</SelectItem>
              <SelectItem value={HAS_EMAIL_YES}>Has email</SelectItem>
              <SelectItem value={HAS_EMAIL_NO}>No email</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* ── Active filters ────────────────────────────────────────────────── */}
      {active && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t">
          <SlidersHorizontal className="w-3.5 h-3.5 text-muted-foreground mt-1.5" />
          {chips.map((chip) => (
            <Badge
              key={chip.id}
              variant="outline"
              className="text-[10px] gap-1 mt-1.5 bg-primary/5 border-primary/20"
            >
              {chip.label}
              <button
                type="button"
                onClick={() => onRemoveFilter(chip.field, chip.value)}
                aria-label={`Remove ${chip.label}`}
                className="hover:text-destructive"
              >
                <X className="w-3 h-3" />
              </button>
            </Badge>
          ))}
          <Button size="sm" variant="ghost" className="h-6 text-xs mt-1.5" onClick={onClearFilters}>
            Clear all
          </Button>
        </div>
      )}

      {emailFilterHidesUngrouped > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {emailFilterHidesUngrouped} item{emailFilterHidesUngrouped === 1 ? " is" : "s are"} hidden by
          the billing-email filter: batch actions and invoices with no open case belong to no
          recipient group, so they have no email either way.
        </p>
      )}
    </div>
  );
}
