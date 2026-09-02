import React, { useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChevronDown, ChevronRight } from "lucide-react";
import { llcDisplayLabel, facilityDisplayLabel } from "@/lib/llcLabel";
import WorklistRow from "./WorklistRow";

/**
 * MastercareRollup — MasterCare as a batch, not as 62 rows.
 *
 * THREE THINGS THIS TRACK DOES DIFFERENTLY, ALL FROM ITS CADENCE ROW
 *
 * 1. `age_by_due_date = false`. Aging buckets are NEVER rendered here. A
 *    MasterCare balance sitting 70 days out is not "61-90 delinquent" — the
 *    payer works on its own remittance cycle and the only number that means
 *    anything operationally is how long since WE last followed up. So that is
 *    the number shown, and "Never touched" is red, because a group nobody has
 *    ever chased is the actual failure mode.
 *
 * 2. `weekly_report_dow = 5`. MasterCare is worked as a Friday batch alongside
 *    the weekly report. On any other day the whole section is visually
 *    de-emphasised — still there, still workable, but not competing for
 *    attention with the cases that are due today.
 *
 * 3. It is rolled up, never listed case by case. The unit of work is "call
 *    MasterCare about this LLC", not "call about this resident". Groups can be
 *    expanded to see the members, but the default is the rollup.
 *
 * The scope selector re-groups the same set — All / by LLC / by home / by
 * resident — and the group checkbox selects every case underneath it, so one
 * click arms the bulk dialog with 62 cases or with one.
 */

export const MC_SCOPES = [
  { value: "all", label: "All MasterCare" },
  { value: "llc", label: "By LLC" },
  { value: "home", label: "By home" },
  { value: "resident", label: "By resident" },
];

function fmtDate(v) {
  if (!v) return null;
  try { return format(parseISO(String(v).slice(0, 10)), "MMM d, yyyy"); } catch { return String(v); }
}

/**
 * Group MasterCare items by the chosen scope.
 * @returns {Array<{ key, label, sublabel, items, balance, lastTouch, daysSinceTouch }>}
 */
export function groupMastercare(items, scope, { llcByCode, facilityMap, residentMap, today }) {
  const keyOf = (item) => {
    const c = item.collectionCase;
    if (scope === "llc") return c.llc_id || "__none__";
    if (scope === "home") return c.facility_id || "__none__";
    if (scope === "resident") return c.resident_id || item.id;
    return "__all__";
  };

  const labelOf = (item) => {
    const c = item.collectionCase;
    if (scope === "llc") {
      // Never a bare code: name, or "Name (LLC-00XX)".
      return c.llc_id ? llcDisplayLabel(c.llc_id, llcByCode) : "No LLC on the case";
    }
    if (scope === "home") {
      return c.facility_id ? facilityDisplayLabel(facilityMap[c.facility_id]) : "No home on the case";
    }
    if (scope === "resident") {
      const r = residentMap[c.resident_id];
      return r ? `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unknown resident" : "Unknown resident";
    }
    return "All MasterCare";
  };

  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) {
      groups.set(key, { key, label: labelOf(item), items: [], balance: 0, lastTouch: null });
    }
    const g = groups.get(key);
    g.items.push(item);
    g.balance += Number(item.balanceDue) || 0;
    if (item.lastAttemptDate && (!g.lastTouch || item.lastAttemptDate > g.lastTouch)) {
      g.lastTouch = item.lastAttemptDate;
    }
  }

  const out = Array.from(groups.values()).map((g) => {
    const daysSinceTouch = g.lastTouch
      ? Math.round(
          (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${g.lastTouch}T00:00:00Z`)) / 86_400_000
        )
      : null;
    return {
      ...g,
      balance: Math.round(g.balance * 100) / 100,
      daysSinceTouch,
      // For "by LLC" the second line names the homes underneath, which is what
      // the operator actually reads off when they get MasterCare on the phone.
      sublabel: `${g.items.length} case${g.items.length === 1 ? "" : "s"}`,
    };
  });

  // Never-touched groups first — they are the ones failing. Then oldest touch.
  out.sort((a, b) => {
    if ((a.lastTouch === null) !== (b.lastTouch === null)) return a.lastTouch === null ? -1 : 1;
    if (a.lastTouch && b.lastTouch && a.lastTouch !== b.lastTouch) return a.lastTouch < b.lastTouch ? -1 : 1;
    return b.balance - a.balance;
  });
  return out;
}

export default function MastercareRollup({
  items,
  scope,
  onScopeChange,
  llcByCode,
  facilityMap,
  residentMap,
  aliasById,
  today,
  selectedIds,
  onToggleSelect,
  onSelectMany,
  expandedIds,
  onToggleExpand,
  onAction,
}) {
  const [openGroups, setOpenGroups] = useState(() => new Set());

  const groups = useMemo(
    () => groupMastercare(items, scope, { llcByCode, facilityMap, residentMap, today }),
    [items, scope, llcByCode, facilityMap, residentMap, today]
  );

  const toggleGroup = (key) =>
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div>
      <div className="flex items-center gap-2 px-3 py-2 border-b bg-background">
        <span className="text-xs text-muted-foreground">Group by</span>
        <Select value={scope} onValueChange={onScopeChange}>
          <SelectTrigger className="h-7 w-44 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            {MC_SCOPES.map((s) => (
              <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {groups.length === 0 ? (
        <p className="px-3 py-4 text-xs text-muted-foreground">No open MasterCare cases.</p>
      ) : (
        groups.map((g) => {
          const groupIds = g.items.map((i) => i.id);
          const selectedCount = groupIds.filter((id) => selectedIds.has(id)).length;
          const allSelected = selectedCount === groupIds.length && groupIds.length > 0;
          const isOpen = openGroups.has(g.key);

          return (
            <div key={g.key} className="border-b last:border-b-0">
              <div className="flex items-center gap-3 px-3 py-2.5">
                <Checkbox
                  checked={allSelected ? true : selectedCount > 0 ? "indeterminate" : false}
                  onCheckedChange={(v) => onSelectMany(groupIds, v === true)}
                  aria-label={`Select ${g.label}`}
                />
                <button
                  type="button"
                  onClick={() => toggleGroup(g.key)}
                  className="flex-1 min-w-0 text-left"
                  aria-expanded={isOpen}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 min-w-0">
                      {isOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      )}
                      <span className="text-sm font-medium truncate">{g.label}</span>
                    </span>
                    <span className="text-sm font-semibold shrink-0">
                      ${g.balance.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap mt-0.5 text-[11px] text-muted-foreground">
                    <span>{g.sublabel}</span>
                    {/* No aging bucket here, by design — see the header comment. */}
                    {g.lastTouch === null ? (
                      <Badge className="text-[10px] border-0 bg-red-100 text-red-700">Never touched</Badge>
                    ) : (
                      <span>
                        Last touch {fmtDate(g.lastTouch)}
                        {g.daysSinceTouch !== null ? ` · ${g.daysSinceTouch}d since last follow-up` : ""}
                      </span>
                    )}
                  </div>
                </button>
              </div>

              {isOpen && (
                <div className="border-t bg-muted/10">
                  {g.items.map((item) => {
                    const r = residentMap[item.collectionCase.resident_id];
                    const residentName = r
                      ? `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unknown resident"
                      : "Unknown resident";
                    const alias = aliasById[item.collectionCase.payer_alias_id];
                    return (
                      <WorklistRow
                        key={item.id}
                        item={item}
                        residentName={residentName}
                        payerName={item.collectionCase.payer_name || alias?.canonical || null}
                        selected={selectedIds.has(item.id)}
                        expanded={expandedIds.has(item.id)}
                        onToggleSelect={onToggleSelect}
                        onToggleExpand={onToggleExpand}
                        onAction={onAction}
                        today={today}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
