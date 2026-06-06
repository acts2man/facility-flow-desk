import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, User, X, Kanban } from "lucide-react";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import { PIPELINE_STAGES } from "@/lib/assessmentPipeline";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import MobileListSkeleton from "@/components/mobile/MobileListSkeleton";
import { MobileChip, MobileChipRow } from "@/components/mobile/MobileChip";
import PullToRefresh from "@/components/mobile/PullToRefresh";

// Mobile placement pipeline — leads list with status filter chips.
// Mirrors the data the desktop kanban Pipeline page uses (same query key for
// `Lead.list("-created_date")`) but flattens to a single scrollable list
// with chip-based status filtering rather than the desktop's column layout.
//
// Status mapping note (per Phase 5 audit + Phase 5 brief reconciliation):
// The brief asked for 5 chips ("New, Under Review, Approved, Scheduled,
// Lost") but the real Lead.status enum has 9 stages. To avoid hiding
// real lead state from users, we expose all 9 stages as filter chips,
// using the PIPELINE_STAGES config (src/lib/assessmentPipeline.js) as the
// single source of truth. Documented in MOBILE_CHANGELOG.md.

const TERMINAL_STAGES = [
  { key: "placed",      label: "Placed",      color: "bg-emerald-100 text-emerald-700" },
  { key: "closed_lost", label: "Closed lost", color: "bg-red-100 text-red-700" },
];

const ALL_STAGE_OPTIONS = [
  ...PIPELINE_STAGES.map(s => ({ key: s.key, label: s.label, color: s.color })),
  ...TERMINAL_STAGES,
];

export default function MobilePipeline() {
  useMobileTitle("Pipeline");
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");

  const { data: leads = [], isLoading } = useQuery({
    queryKey: ["leads"],
    queryFn: () => base44.entities.Lead.list("-created_date"),
  });

  const handleRefresh = useCallback(
    () => qc.invalidateQueries({ queryKey: ["leads"] }),
    [qc],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter(l => {
      if (statusFilter !== "all" && l.status !== statusFilter) return false;
      if (q) {
        const name = `${l.full_name || ""} ${l.first_name || ""} ${l.last_name || ""}`.toLowerCase();
        if (!name.includes(q)) return false;
      }
      return true;
    });
  }, [leads, search, statusFilter]);

  const stageCount = useMemo(() => {
    const map = new Map();
    for (const l of leads) {
      map.set(l.status, (map.get(l.status) || 0) + 1);
    }
    return map;
  }, [leads]);

  return (
    <PullToRefresh onRefresh={handleRefresh}>
    <div className="space-y-3 pb-2">
      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <input
          type="search"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search leads…"
          className="w-full h-11 pl-9 pr-9 rounded-lg bg-muted/60 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
        />
        {search ? (
          <button
            type="button"
            onClick={() => setSearch("")}
            aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>

      {/* Status chips */}
      <MobileChipRow>
        <MobileChip active={statusFilter === "all"} onClick={() => setStatusFilter("all")}>
          All <span className="text-muted-foreground/70">({leads.length})</span>
        </MobileChip>
        {ALL_STAGE_OPTIONS.map(s => {
          const count = stageCount.get(s.key) || 0;
          const active = statusFilter === s.key;
          return (
            <MobileChip key={s.key} active={active} onClick={() => setStatusFilter(s.key)}>
              {s.label} <span className="text-muted-foreground/70">({count})</span>
            </MobileChip>
          );
        })}
      </MobileChipRow>

      {/* Results */}
      {isLoading ? (
        <MobileListSkeleton rows={4} />
      ) : filtered.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-6">
          <MobileEmptyState
            icon={Kanban}
            title="No leads match"
            subtitle="Try a different stage chip or clear the search."
          />
        </div>
      ) : (
        <ul className="space-y-2">
          {filtered.map(lead => {
            const stage = ALL_STAGE_OPTIONS.find(s => s.key === lead.status);
            const name = lead.full_name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "Unnamed lead";
            return (
              <li key={lead.id}>
                <Link
                  to={`/leads/${lead.id}`}
                  className="flex items-center gap-3 bg-card border border-border rounded-xl p-3 hover:bg-accent/40 transition-colors"
                >
                  <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary shrink-0">
                    <User className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-foreground truncate flex-1">{name}</p>
                      {stage ? (
                        <span className={`text-[10px] uppercase tracking-wider rounded px-1.5 py-0.5 ${stage.color}`}>
                          {stage.label}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5 truncate">
                      {lead.source ? `Source: ${lead.source}` : "No source"}
                      {lead.created_date ? ` · added ${format(parseISO(lead.created_date), "MMM d")}` : ""}
                    </p>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
    </PullToRefresh>
  );
}

