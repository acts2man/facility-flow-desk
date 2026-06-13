// Placement pipeline stage + side-lane definitions and SLA logic.
//
// The board is a simplified 5-stage flow plus an optional Facility Tour and a
// terminal Placed column, with two visually-separated SIDE LANES (On Hold and
// Closed – Lost). SLA timers are "touch to extend": elapsed time is measured
// from lead.last_activity_at (every working update / move resets it), NOT from
// stage_entered_at, so a lead a coordinator is actively working never goes red.

import { format } from "date-fns";

// ---------------------------------------------------------------------------
// Main flow columns (status code -> label, SLA hours).
// ---------------------------------------------------------------------------
export const MAIN_STAGES = [
  {
    key: "lead",
    label: "Lead",
    color: "bg-slate-100 text-slate-700",
    borderColor: "border-slate-300",
    slaHours: 24,
  },
  {
    key: "pre_assessment",
    label: "Pre-Assessment",
    color: "bg-blue-100 text-blue-700",
    borderColor: "border-blue-300",
    slaHours: 48,
  },
  {
    key: "full_assessment",
    label: "Full Assessment",
    color: "bg-orange-100 text-orange-700",
    borderColor: "border-orange-300",
    slaHours: 72,
  },
  {
    key: "facility_tour",
    label: "Facility Tour",
    color: "bg-violet-100 text-violet-700",
    borderColor: "border-violet-300",
    slaHours: 48,
    optional: true,
  },
  {
    key: "decision",
    label: "Decision",
    color: "bg-yellow-100 text-yellow-700",
    borderColor: "border-yellow-300",
    slaHours: 48,
  },
  {
    key: "placed",
    label: "Placed",
    color: "bg-emerald-100 text-emerald-700",
    borderColor: "border-emerald-300",
    slaHours: null,
    terminal: true,
  },
];

// ---------------------------------------------------------------------------
// Side lanes — visually separated from the main flow. No SLA chips here.
// ---------------------------------------------------------------------------
export const SIDE_LANES = [
  {
    key: "on_hold_recheck",
    label: "On Hold – Recheck",
    color: "bg-amber-100 text-amber-800",
    borderColor: "border-amber-300",
    sideLane: true,
    slaHours: null,
  },
  {
    key: "closed_lost",
    label: "Closed – Lost",
    color: "bg-red-100 text-red-600",
    borderColor: "border-red-300",
    sideLane: true,
    slaHours: null,
  },
];

export const SIDE_LANE_KEYS = new Set(SIDE_LANES.map((s) => s.key));

// Back-compat: many call sites still import PIPELINE_STAGES / ACTIVE_STAGES.
export const PIPELINE_STAGES = [...MAIN_STAGES, ...SIDE_LANES];

// Main columns that can hold an in-flight lead (everything but terminal Placed).
export const ACTIVE_STAGES = MAIN_STAGES.filter((s) => !s.terminal);

// Stages reachable from a "Move to…" menu / drag-drop between MAIN columns.
export const MOVE_TARGET_STAGES = MAIN_STAGES;

// ---------------------------------------------------------------------------
// Legacy status -> new status. The previous board used a 7-step assessment
// flow; existing leads still carry those codes. Map them onto the new model so
// they bucket into the right column and render a sensible label.
// ---------------------------------------------------------------------------
const LEGACY_STATUS_MAP = {
  new: "lead",
  pre_assess_scheduled: "pre_assessment",
  pre_assess_complete: "pre_assessment",
  in_person_scheduled: "full_assessment",
  in_person_complete: "full_assessment",
  decision_pending: "decision",
  // facility_tour, placed, closed_lost keep the same code in both models.
};

const ALL_KEYS = new Set(PIPELINE_STAGES.map((s) => s.key));

// Resolve any stored status (new or legacy) to a current status code.
export function normalizeStatus(status) {
  if (!status) return "lead";
  if (ALL_KEYS.has(status)) return status;
  if (LEGACY_STATUS_MAP[status]) return LEGACY_STATUS_MAP[status];
  return "lead";
}

// STAGE_MAP resolves BOTH new and legacy keys to a stage definition so that
// older pages (LeadDetail, mobile views) keep rendering a label + color.
export const STAGE_MAP = (() => {
  const map = {};
  for (const s of PIPELINE_STAGES) map[s.key] = s;
  for (const [legacy, current] of Object.entries(LEGACY_STATUS_MAP)) {
    if (!map[legacy]) map[legacy] = map[current];
  }
  return map;
})();

// ---------------------------------------------------------------------------
// Reason catalogs for side-lane moves (code -> human label). A move into a
// side lane requires picking one of these (or "Other" with free text).
// ---------------------------------------------------------------------------
export const HOLD_REASONS = {
  prohibited_condition_pending: "Prohibited condition – may change, recheck later",
  awaiting_ccld_exception: "Awaiting CCLD exception/waiver",
  awaiting_hospice: "Awaiting hospice determination",
  pending_documentation: "Pending documents (H&P, med list, 602A)",
  pending_payer_verification: "Awaiting payer/Medi-Cal verification",
  awaiting_director_review: "Waiting on director/management review",
  no_bed_available: "No suitable bed right now",
  family_deciding: "Family not ready/still deciding",
  other: "Other",
};

export const CLOSED_LOST_REASONS = {
  prohibited_unresolvable: "Prohibited condition – not resolvable",
  loc_too_high: "Level of care too high (needs SNF/higher)",
  behavioral_unsafe: "Behavioral risk – not a safe fit",
  payer_not_viable: "Payer not accepted/rate not viable",
  chose_other_facility: "Family chose another facility",
  family_declined: "Family declined our offer",
  no_bed_lost: "No bed available/lost to time",
  deceased: "Resident deceased",
  lost_contact: "Lost contact/unresponsive",
  other: "Other",
};

// Reason code -> label across both lanes (for rendering on side-lane cards).
export const REASON_LABELS = { ...HOLD_REASONS, ...CLOSED_LOST_REASONS };

// The reason catalog to present for a given side lane.
export function reasonsForLane(laneKey) {
  if (laneKey === "on_hold_recheck") return HOLD_REASONS;
  if (laneKey === "closed_lost") return CLOSED_LOST_REASONS;
  return {};
}

// ---------------------------------------------------------------------------
// SLA + snooze status for a lead.
// Returns one of:
//   null                                  -> no chip (terminal / side lane)
//   { status: "snoozed", label }          -> calm "Follow-up <date>" badge
//   { status: "green"|"yellow"|"red", ... } -> live SLA chip
// Elapsed time is measured from last_activity_at (touch-to-extend), falling
// back to stage_entered_at then created_at for older rows.
// ---------------------------------------------------------------------------
export function calcSlaStatus(lead) {
  if (!lead) return null;
  const statusKey = normalizeStatus(lead.status);

  // A lead with a follow-up date set for TODAY OR LATER shows a calm
  // "Follow-up <Mon D>" badge instead of the live SLA countdown. snooze_until
  // is a `date` column ('YYYY-MM-DD'); parse it at local midnight (a bare date
  // would otherwise parse as UTC and drift a day). A past date falls through to
  // the normal live chip.
  if (lead.snooze_until) {
    const raw = String(lead.snooze_until);
    const until = new Date(raw.length <= 10 ? `${raw}T00:00:00` : raw);
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    if (!isNaN(until) && until.getTime() >= startOfToday.getTime()) {
      return { status: "snoozed", label: `Follow-up ${format(until, "MMM d")}` };
    }
  }

  const stage = STAGE_MAP[statusKey];
  // No chip on side lanes (on hold / closed) or terminal Placed.
  if (!stage || stage.sideLane || stage.terminal || !stage.slaHours) return null;

  const since = lead.last_activity_at || lead.stage_entered_at || lead.created_at || lead.created_date;
  if (!since) return null;
  const startedAt = new Date(since);
  if (isNaN(startedAt)) return null;

  const hoursElapsed = (Date.now() - startedAt.getTime()) / 3600000;
  const warnHours = stage.slaHours * 0.66; // amber as it approaches the SLA

  let status = "green";
  if (hoursElapsed >= stage.slaHours) status = "red";
  else if (hoursElapsed >= warnHours) status = "yellow";

  const hoursRemaining = Math.max(0, stage.slaHours - hoursElapsed);
  const label =
    hoursElapsed >= stage.slaHours
      ? `Overdue ${Math.round(hoursElapsed - stage.slaHours)}h`
      : `${Math.round(hoursRemaining)}h left`;

  return { hoursElapsed, hoursRemaining, status, label };
}

// Compact relative time, e.g. "just now", "2h ago", "3d ago".
export function formatRelative(value) {
  if (!value) return "";
  const d = new Date(value);
  if (isNaN(d)) return "";
  const secs = Math.floor((Date.now() - d.getTime()) / 1000);
  if (secs < 60) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

// Time a lead has spent in its current stage, e.g. "in stage 3d".
export function timeInStage(lead) {
  const since = lead?.stage_entered_at || lead?.created_at || lead?.created_date;
  const rel = formatRelative(since);
  if (!rel) return "";
  if (rel === "just now") return "just entered";
  return `${rel.replace(" ago", "")} in stage`;
}
