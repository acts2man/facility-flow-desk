import React, { useState, useMemo } from "react";
import { format, parseISO, differenceInDays } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Info, Search } from "lucide-react";
import {
  AGING_FILTER_OPTIONS,
  agingBucketBadgeClass,
  agingBucketLabel,
  agingBucketWeight,
  isCurrentBucket,
} from "@/lib/collectionsAging";

const STATUS_OPTIONS = [
  { value: "all",                  label: "All statuses" },
  { value: "active",               label: "Active" },
  { value: "payment_plan",         label: "Payment Plan" },
  { value: "final_demand",         label: "Final Demand" },
  { value: "sent_to_collections",  label: "Sent to Collections" },
];

const PRIORITY_OPTIONS = [
  { value: "all",      label: "All priorities" },
  { value: "critical", label: "Critical" },
  { value: "high",     label: "High" },
  { value: "medium",   label: "Medium" },
  { value: "low",      label: "Low" },
];

// Aging filter options (including 'current') live in @/lib/collectionsAging so
// the label set and the badge treatment can't drift apart.
const AGING_OPTIONS = AGING_FILTER_OPTIONS;

const PTP_OPTIONS = [
  { value: "all",    label: "All" },
  { value: "with",   label: "Has PTP" },
  { value: "broken", label: "Broken PTP" },
];

const PRIORITY_BADGE = {
  low:      "bg-gray-100 text-gray-700",
  medium:   "bg-blue-100 text-blue-700",
  high:     "bg-orange-100 text-orange-700",
  critical: "bg-red-100 text-red-700 font-bold",
};

const STATUS_BADGE = {
  active:              "bg-blue-100 text-blue-700",
  payment_plan:        "bg-amber-100 text-amber-800",
  final_demand:        "bg-orange-100 text-orange-700",
  sent_to_collections: "bg-red-100 text-red-700",
};

/**
 * CollectionCaseList — left rail of the Collections Workspace.
 *
 * Cases whose aging_bucket is 'current' (open balance, but nothing past due
 * yet) are always sorted to the bottom, below every past-due case, regardless
 * of priority. Within each of those two tiers, the sort prioritises rows that
 * need attention soonest:
 *   1. Follow-up due today or earlier (overdue follow-ups first)
 *   2. Broken PTPs
 *   3. Never contacted (attempt_count = 0, regardless of follow-up date)
 *   4. Then by aging bucket descending (120+ → 0-30)
 *   5. Then by balance descending
 *
 * "Follow-ups due today only" is an opt-in filter; default OFF so
 * never-contacted cases with no follow-up date set still appear.
 */
export default function CollectionCaseList({
  cases,
  residentMap,
  ptpsByCase,
  selectedCaseId,
  onSelectCase,
}) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [agingFilter, setAgingFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [ptpFilter, setPtpFilter] = useState("all");
  const [payerFilter, setPayerFilter] = useState("all");
  const [followUpsDueOnly, setFollowUpsDueOnly] = useState(false);

  const today = useMemo(() => format(new Date(), "yyyy-MM-dd"), []);

  // Build the payer dropdown options from the cases currently loaded. We use
  // distinct payer_name values (denormalized on every CollectionCase) rather
  // than fetching PayerAlias.list separately — that way the dropdown shows
  // only payers actually represented in the worklist, and new payers
  // automatically appear when their first case opens.
  //
  // IMPORTANT: collection_case.payer_name is the payer of whichever invoice was
  // the OLDEST OVERDUE one when the case was created / last refreshed — a case
  // is a per-resident rollup and can span several payers. So this filter is
  // labelled "Oldest overdue payer" and carries a tooltip saying so: filtering
  // on Kaiser will NOT surface a case whose oldest overdue invoice is Private
  // Pay even when that case also contains an overdue Kaiser invoice. The
  // filtering logic is intentionally left on the stored field; the case-detail
  // header shows the case's full payer set derived from its invoices.
  const payerOptions = useMemo(() => {
    const names = new Set();
    for (const c of cases || []) {
      const n = (c.payer_name || "").trim();
      if (n) names.add(n);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [cases]);

  const filteredSorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = cases.filter(c => {
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      if (priorityFilter !== "all" && c.priority !== priorityFilter) return false;
      if (agingFilter !== "all" && c.aging_bucket !== agingFilter) return false;
      if (payerFilter !== "all" && (c.payer_name || "") !== payerFilter) return false;

      const casePTPs = ptpsByCase[c.id] || [];
      if (ptpFilter === "with" && casePTPs.length === 0) return false;
      if (ptpFilter === "broken" && !casePTPs.some(p => p.status === "broken")) return false;

      if (followUpsDueOnly) {
        if (!c.next_follow_up_date || c.next_follow_up_date > today) return false;
      }

      if (q) {
        const r = residentMap[c.resident_id];
        const residentName = r ? `${r.first_name || ""} ${r.last_name || ""}`.toLowerCase() : "";
        if (!residentName.includes(q) && !(c.payer_name || "").toLowerCase().includes(q)) return false;
      }
      return true;
    });

    // Sort: 'current' cases (open balance, nothing actually past due yet) are
    // tiered to the BOTTOM before scoring — a not-yet-due case must never
    // outrank a delinquent one on priority, follow-up date, or balance. Within
    // each tier: follow-up due first, then broken PTP, then never-contacted,
    // then aging, then balance.
    const scoreOf = (c) => {
      let score = 0;
      const casePTPs = ptpsByCase[c.id] || [];
      const hasBrokenPTP = casePTPs.some(p => p.status === "broken");
      const followUpDueOrOverdue = c.next_follow_up_date && c.next_follow_up_date <= today;
      const neverContacted = (c.attempt_count || 0) === 0;

      if (followUpDueOrOverdue) {
        // More negative follow-up date difference (more overdue) sorts higher
        try {
          const days = differenceInDays(parseISO(today), parseISO(c.next_follow_up_date));
          score += 100_000 + Math.max(0, days);
        } catch { score += 100_000; }
      }
      if (hasBrokenPTP)    score += 50_000;
      if (neverContacted)  score += 10_000;
      score += agingBucketWeight(c.aging_bucket) * 1_000;
      score += Math.min(900, Math.round((c.balance_due || 0) / 100));
      return score;
    };

    return rows.sort((a, b) => {
      const aCurrent = isCurrentBucket(a.aging_bucket);
      const bCurrent = isCurrentBucket(b.aging_bucket);
      if (aCurrent !== bCurrent) return aCurrent ? 1 : -1; // current always last
      return scoreOf(b) - scoreOf(a);
    });
  }, [cases, search, statusFilter, agingFilter, priorityFilter, ptpFilter, payerFilter, followUpsDueOnly, today, residentMap, ptpsByCase]);

  return (
    <div className="flex flex-col h-full">
      {/* Filters */}
      <div className="p-3 border-b space-y-2 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-8 pl-7 text-sm" placeholder="Search resident or payer" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={priorityFilter} onValueChange={setPriorityFilter}>
            <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PRIORITY_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={agingFilter} onValueChange={setAgingFilter}>
            <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {AGING_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={ptpFilter} onValueChange={setPtpFilter}>
            <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PTP_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">Oldest overdue payer</span>
          <TooltipProvider delayDuration={150}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="About the oldest overdue payer filter"
                  className="inline-flex items-center text-muted-foreground hover:text-foreground"
                >
                  <Info className="w-3 h-3" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-[240px]">
                A case can include invoices from more than one payer. This filters on the oldest overdue invoice's payer only.
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
        <Select value={payerFilter} onValueChange={setPayerFilter}>
          <SelectTrigger className="h-7 text-xs">
            <SelectValue placeholder="All payers" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All payers</SelectItem>
            {payerOptions.map(name => (
              <SelectItem key={name} value={name}>{name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <button
          type="button"
          onClick={() => setFollowUpsDueOnly(v => !v)}
          className={`w-full text-xs rounded border py-1 transition-colors ${followUpsDueOnly ? "bg-blue-50 border-blue-300 text-blue-800 font-medium" : "bg-background border-input text-muted-foreground hover:bg-muted"}`}
        >
          {followUpsDueOnly ? "Showing: follow-ups due today only" : "Filter: follow-ups due today only"}
        </button>
        <p className="text-[11px] text-muted-foreground">{filteredSorted.length} of {cases.length} cases</p>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto">
        {filteredSorted.length === 0 ? (
          <div className="text-xs text-muted-foreground text-center py-8">No cases match the current filter.</div>
        ) : (
          filteredSorted.map(c => {
            const r = residentMap[c.resident_id];
            const residentName = r ? `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unknown resident" : "Unknown resident";
            const selected = c.id === selectedCaseId;
            const casePTPs = ptpsByCase[c.id] || [];
            const hasBrokenPTP = casePTPs.some(p => p.status === "broken");

            let lastContact = "Never contacted";
            if (c.last_attempt_date) {
              try {
                const days = differenceInDays(parseISO(today), parseISO(c.last_attempt_date));
                lastContact = days <= 0 ? "Today" : `${days}d ago`;
              } catch { lastContact = c.last_attempt_date; }
            }

            const fuDueOrOverdue = c.next_follow_up_date && c.next_follow_up_date <= today;

            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCase(c.id)}
                className={`w-full text-left px-3 py-2.5 border-b transition-colors ${selected ? "bg-primary/5 border-l-2 border-l-primary" : "hover:bg-muted/30"}`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-sm font-medium truncate">{residentName}</span>
                  <span className="text-sm font-semibold shrink-0">${(c.balance_due || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex items-center gap-1 flex-wrap mb-1">
                  {c.priority && <Badge className={`text-[10px] border-0 ${PRIORITY_BADGE[c.priority] || "bg-gray-100"}`}>{c.priority}</Badge>}
                  {c.aging_bucket && (
                    <Badge variant="outline" className={`text-[10px] ${agingBucketBadgeClass(c.aging_bucket)}`}>
                      {agingBucketLabel(c.aging_bucket)}
                    </Badge>
                  )}
                  {c.status && c.status !== "active" && (
                    <Badge className={`text-[10px] border-0 ${STATUS_BADGE[c.status] || "bg-gray-100"}`}>
                      {c.status.replace(/_/g, " ")}
                    </Badge>
                  )}
                  {hasBrokenPTP && <Badge className="text-[10px] border-0 bg-red-100 text-red-700">Broken PTP</Badge>}
                </div>
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span className={(c.attempt_count || 0) === 0 ? "text-red-600 font-medium" : ""}>{lastContact}</span>
                  <span className={fuDueOrOverdue ? "text-red-600 font-medium" : ""}>{c.next_follow_up_date ? `F/U ${c.next_follow_up_date}` : "No F/U"}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
