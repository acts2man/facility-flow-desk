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

// ── MasterCare Long-Term leads ──────────────────────────────────────────────
// A lead whose primary payer is MasterCare Long-Term carries a parallel track
// (see src/lib/mcLongTermStages.js), and what it needs next comes from THAT
// stage, not from lead.status. Keyed by the track's stage; build the argument
// with mcLtActionContext() in src/lib/mcLongTermTrackView.js.
export const MC_LT_STAGE_ACTION = Object.freeze({
  verify_eligibility: "Verify Anthem is active",
  referral_packet: "Send referral packet to MasterCare",
  wrap_packet: "Send Wrap packet and get the Navigator's contact",
});

// Said once the Wrap packet is with MasterCare and the answer has not come
// back: there is nothing to send, only to chase.
export const MC_LT_WAITING_ACTION = "Follow up with MasterCare";

// Said at Verify Anthem Eligibility while the lead's pre-assessment is not saved:
// the track cannot move on until it is (mc_lt_track_advance reads
// lead.pre_assessment_completed_at), so that is the real next step.
export const MC_LT_PRE_ASSESSMENT_ACTION = "Complete pre-assessment";

// Said on a MasterCare Long-Term lead whose track has not been started yet.
export const MC_LT_START_ACTION = "Start MasterCare Long-Term track";

// The MC-LT label, or null to fall through to the ordinary stage action
// (no track started yet, the track is already Approved, or not an MC-LT lead).
function mcLtOverride(mcLt, lead) {
  if (!mcLt?.isMcLt) return null;
  // MasterCare Long-Term lead with no track yet: starting it is the next step
  // (it is what makes the RSC's eligibility task possible).
  // The track starts by itself once the pre-assessment is saved, so before that the pre-assessment is the next step
  // (owner, Dec 28 training: "complete pre-assessment" first, then "start MC-LT track").
  if (!mcLt.stage) {
    if (mcLt.loading) return null;
    return lead?.pre_assessment_completed_at ? MC_LT_START_ACTION : MC_LT_PRE_ASSESSMENT_ACTION;
  }
  if (mcLt.waiting) return MC_LT_WAITING_ACTION;
  if (mcLt.stage === "verify_eligibility" && !lead?.pre_assessment_completed_at) return MC_LT_PRE_ASSESSMENT_ACTION;
  return MC_LT_STAGE_ACTION[mcLt.stage] || null;
}

// A short, urgency-aware action label for a lead. Returns null when there is
// nothing to do (placed / closed). The urgency prefix is derived from the SAME
// calcSlaStatus() that colors the SLA chip, so the two never disagree.
//
// `mcLt` is OPTIONAL and only ever used by MasterCare Long-Term leads. Called
// with one argument — which is every existing call site — the output is exactly
// what it has always been.
export function nextBestAction(lead, mcLt = null) {
  if (!lead) return null;
  const stage = normalizeStatus(lead.status);
  const ordinary = STAGE_ACTION[stage];
  if (!ordinary) return null; // placed / closed_lost -> no action, MC-LT or not
  const base = mcLtOverride(mcLt, lead) || ordinary;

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
