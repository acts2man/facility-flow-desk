/**
 * MasterCare Long-Term lead track — THE stage list.
 *
 * This is one of exactly TWO homes for the stage list. The other is
 * public.mc_lt_stages() / public.mc_lt_stage_label() in
 * supabase/migrations/20261118145747_mc_lt_track_foundation.sql, and
 * src/lib/__tests__/mcLongTermTrack.test.js FAILS if the two disagree — in the
 * values, in their order, or in a label.
 *
 * To change the list: edit it here AND replace that one SQL function in a NEW
 * migration, in the same PR. Never add a value in only one place.
 *
 * These stages are NOT lead.status values. `lead.status` and its CHECK are
 * untouched by this feature: a MasterCare Long-Term lead still moves through the
 * ordinary pipeline columns, and this track runs beside it.
 *
 * PURE — no React, no data layer, so it unit-tests in node.
 */

/** Ordered: index IS the forward order. A track advances by exactly one step. */
export const STAGES = Object.freeze([
  { value: "verify_eligibility", label: "Verify Anthem Eligibility" },
  { value: "referral_packet", label: "Submit Referral Packet" },
  { value: "wrap_packet", label: "Submit Wrap Packet" },
  { value: "approved", label: "Approved" },
]);

export const STAGE_VALUES = Object.freeze(STAGES.map((s) => s.value));

const LABEL_BY_VALUE = Object.freeze(Object.fromEntries(STAGES.map((s) => [s.value, s.label])));

/** The stage a new track starts at. */
export const FIRST_STAGE = STAGES[0].value;

/** The terminal stage. Reaching it needs the payer's approval already on file. */
export const LAST_STAGE = STAGES[STAGES.length - 1].value;

/** Human label for a stage value; the raw value is never shown to a user. */
export function stageLabel(value) {
  return LABEL_BY_VALUE[value] || "—";
}

/** 0-based position, or -1 for anything not in the list. */
export function stageIndex(value) {
  return STAGE_VALUES.indexOf(value);
}

/** The one stage a track at `value` may move to, or null at the end / unknown. */
export function nextStage(value) {
  const i = stageIndex(value);
  if (i === -1 || i === STAGE_VALUES.length - 1) return null;
  return STAGE_VALUES[i + 1];
}

/**
 * True only for a single forward step — the same rule
 * public.mc_lt_track_advance() enforces. Backwards, standing still, skipping a
 * stage and unknown values are all false.
 */
export function canAdvance(fromStage, toStage) {
  const from = stageIndex(fromStage);
  const to = stageIndex(toStage);
  if (from === -1 || to === -1) return false;
  return to === from + 1;
}
