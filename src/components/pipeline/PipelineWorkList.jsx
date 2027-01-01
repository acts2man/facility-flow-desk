import React, { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import { MAIN_STAGES, SIDE_LANES, normalizeStatus } from "@/lib/assessmentPipeline";
import { compareUrgency } from "@/lib/nextBestAction";
import PipelineWorkRow from "./PipelineWorkRow";

// Every stage a lead can sit in (main flow + the two side lanes), for the stage
// filter dropdown.
const ALL_STAGES = [...MAIN_STAGES, ...SIDE_LANES];

// Stages hidden from the default "Active" view: terminal Placed and the
// Closed – Lost side lane. Everything else — lead → decision plus On Hold –
// Recheck (which still needs follow-up) — counts as active work. Placed/closed
// leads are only filtered out of the default; they stay reachable by explicitly
// selecting their stage in the dropdown.
const HIDDEN_FROM_ACTIVE = new Set(["placed", "closed_lost"]);
const isActiveStage = (statusKey) => !HIDDEN_FROM_ACTIVE.has(statusKey);

// Module-level, so the defaults are stable identities across renders.
const EMPTY_SET = new Set();
const EMPTY_MAP = new Map();

// Vertical "Work list" — the new default pipeline view. One lead per row, grows
// downward, never scrolls sideways. Filtering + sorting live here; the row and
// all write logic are reused from PipelineWorkRow / the parent's mutations.
//
// Pending Activation records are RESIDENTS, not leads (per the Board). They are
// surfaced in their own collapsible section via `pendingActivationNode` rather
// than mixed into the lead rows — kept visible and reachable exactly as today.
// The MasterCare Long-Term chip inputs (PR 3) are passed straight through to
// the row: `mcLtLeadIdSet` says which leads are on that payer, `mcLtByLead` is
// the ONE page-level track read, indexed by lead id. Both default to empty, so
// filtering and sorting here never trigger a fetch and any other caller of this
// list is unchanged.
export default function PipelineWorkList({
  leads,
  laneReasonByLead,
  onMoveStage,
  onMoveLane,
  pendingActivationNode,
  pendingCount = 0,
  mcLtLeadIdSet = EMPTY_SET,
  mcLtByLead = EMPTY_MAP,
}) {
  const [nameFilter, setNameFilter] = useState("");
  // Default to "active": show in-flight work only (lead → decision + on-hold),
  // hiding terminal Placed and Closed – Lost. Selecting a specific stage in the
  // dropdown (including Placed / Closed – Lost) overrides this default.
  const [stageFilter, setStageFilter] = useState("active");
  // Newest first by default (agents asked at the Dec 28 training); "Most urgent" is still in the dropdown.
  const [sort, setSort] = useState("newest");
  const [showPending, setShowPending] = useState(true);

  const rows = useMemo(() => {
    const q = nameFilter.trim().toLowerCase();
    const filtered = leads.filter((l) => {
      const key = normalizeStatus(l.status);
      if (stageFilter === "active") {
        if (!isActiveStage(key)) return false;
      } else if (key !== stageFilter) {
        return false;
      }
      if (q) {
        const name = `${l.first_name || ""} ${l.last_name || ""}`.toLowerCase();
        if (!name.includes(q)) return false;
      }
      return true;
    });
    return [...filtered].sort(
      sort === "newest"
        // lead rows carry created_at (the entity layer does not add created_date for lead), so read both.
        ? (a, b) => new Date(b.created_at || b.created_date || 0) - new Date(a.created_at || a.created_date || 0)
        : compareUrgency,
    );
  }, [leads, nameFilter, stageFilter, sort]);

  // Counts for the "N active · M hidden" affordance under the controls, so it is
  // obvious the default view is filtered rather than showing every lead.
  const stageCounts = useMemo(() => {
    let active = 0, placed = 0, closed = 0;
    for (const l of leads) {
      const key = normalizeStatus(l.status);
      if (key === "placed") placed += 1;
      else if (key === "closed_lost") closed += 1;
      else active += 1;
    }
    return { active, placed, closed };
  }, [leads]);

  const hiddenNote =
    stageFilter === "active"
      ? [
          stageCounts.placed ? `${stageCounts.placed} placed` : null,
          stageCounts.closed ? `${stageCounts.closed} closed` : null,
        ].filter(Boolean).join(" · ")
      : "";

  return (
    <div className="space-y-3">
      {/* Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
        <Input
          placeholder="Filter by name…"
          value={nameFilter}
          onChange={(e) => setNameFilter(e.target.value)}
          className="h-9 sm:max-w-xs"
        />
        <Select value={stageFilter} onValueChange={setStageFilter}>
          <SelectTrigger className="h-9 sm:w-52"><SelectValue placeholder="Active" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Active</SelectItem>
            {ALL_STAGES.map((s) => (
              <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={setSort}>
          <SelectTrigger className="h-9 sm:w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="urgency">SLA urgency</SelectItem>
            <SelectItem value="newest">Newest</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Active-only affordance: makes clear the default view hides terminal
          leads, and how many are hidden. */}
      {hiddenNote && (
        <p className="text-xs text-muted-foreground px-1">
          Showing {stageCounts.active} active · {hiddenNote} hidden
        </p>
      )}

      {/* Pending Activation (residents, not leads) — its own section */}
      {pendingCount > 0 && pendingActivationNode && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/40">
          <button
            type="button"
            onClick={() => setShowPending((v) => !v)}
            className="w-full flex items-center justify-between px-3 py-2 text-sm font-medium text-amber-800"
          >
            <span>Pending Activation ({pendingCount})</span>
            <span className="text-xs text-amber-700">{showPending ? "Hide" : "Show"}</span>
          </button>
          {showPending && <div className="px-3 pb-3">{pendingActivationNode}</div>}
        </div>
      )}

      {/* Lead rows */}
      {rows.length === 0 ? (
        <div className="rounded-lg border-2 border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          No leads match.
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((lead) => (
            <PipelineWorkRow
              key={lead.id}
              lead={lead}
              laneReason={laneReasonByLead[lead.id]}
              isMcLt={mcLtLeadIdSet.has(lead.id)}
              mcLtEntry={mcLtByLead.get(lead.id)}
              onMoveStage={onMoveStage}
              onMoveLane={onMoveLane}
            />
          ))}
        </div>
      )}
    </div>
  );
}
