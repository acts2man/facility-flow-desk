// Light "Next Best Action" + SLA-urgency helpers for the pipeline Work list and
// Focus views. Pure and deterministic — no new data, no API calls. Every input
// is a Lead record already loaded by Pipeline.jsx; all stage/SLA reasoning is
// delegated to the existing helpers in assessmentPipeline.js.

import { normalizeStatus, calcSlaStatus } from "@/lib/assessmentPipeline";

// Normalized stage -> the single most useful thing to do next. Terminal stages
// (placed / closed_lost) intentionally have no action.
const STAGE_ACTION = {
  lead: "Call to verify eligibility",
  pre_assessment: "Complete pre-assessment",
  full_assessment: "Complete in-person assessment",
  facility_tour: "Follow up on tour",
  decision: "Confirm bed + move to Placed",
  on_hold_recheck: "Recheck / re-engage",
};

// A short, urgency-aware action label for a lead. Returns null when there is
// nothing to do (placed / closed). The urgency prefix is derived from the SAME
// calcSlaStatus() that colors the SLA chip, so the two never disagree.
export function nextBestAction(lead) {
  if (!lead) return null;
  const stage = normalizeStatus(lead.status);
  const base = STAGE_ACTION[stage];
  if (!base) return null; // placed / closed_lost -> no action

  const sla = calcSlaStatus(lead);
  if (sla?.status === "red") return `Overdue — ${base}`;
  if (sla?.status === "yellow") return `Due soon — ${base}`;
  return base;
}

// Urgency bucket: lower = more urgent. Drives the Focus ranking and the Work
// list default sort. Order: breached (red) -> imminent (yellow) -> healthy
// (green) -> snoozed -> no live SLA (side lanes / terminal).
const BUCKET = { red: 0, yellow: 1, green: 2, snoozed: 3 };

// Returns a comparable key for a lead: { bucket, within } where a smaller
// (bucket, within) tuple sorts earlier. Within a live bucket, more-overdue and
// sooner-due leads float to the top.
export function urgencyKey(lead) {
  const sla = calcSlaStatus(lead);
  const bucket = sla ? (BUCKET[sla.status] ?? 4) : 4;

  let within = 0;
  if (sla?.status === "red") {
    within = -(sla.hoursElapsed ?? 0); // most overdue first
  } else if (sla?.status === "yellow" || sla?.status === "green") {
    within = sla.hoursRemaining ?? 0; // soonest due first
  }
  return { bucket, within };
}

// Comparator for Array.prototype.sort — breached first, then imminent, snoozed
// last. Stable-ish ordering for equal urgency (falls through to 0).
export function compareUrgency(a, b) {
  const ka = urgencyKey(a);
  const kb = urgencyKey(b);
  if (ka.bucket !== kb.bucket) return ka.bucket - kb.bucket;
  return ka.within - kb.within;
}

// Should this lead appear in the Focus "what to do now" queue? Excludes
// terminal leads (placed / closed_lost) and snoozed leads.
export function isFocusable(lead) {
  const stage = normalizeStatus(lead?.status);
  if (stage === "placed" || stage === "closed_lost") return false;
  const sla = calcSlaStatus(lead);
  if (sla?.status === "snoozed") return false;
  return true;
}
