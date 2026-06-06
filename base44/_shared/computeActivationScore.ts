/**
 * computeActivationScore — CANONICAL source
 *
 * Single source of truth for the activation score.
 * Deno backend functions CANNOT cross-import — every consumer inlines a
 * copy of `computeActivationScore` with a `SYNCED FROM` header. Same
 * pattern as base44/_shared/computeAdmissionCatchUp.ts.
 *
 * Synced copies:
 *   - base44/functions/backfillActivationScores/entry.ts
 *   - base44/functions/sweepUnactivatedResidents/entry.ts
 *   - src/lib/computeActivationScore.js  (frontend mirror)
 *
 * If you change the formula here, update ALL THREE consumers and bump
 * the comment-header date in each.
 *
 * Scoring (max 100) — POST-PLACEMENT components only:
 *   35 — active BillingProfile (billing_active=true && recurring_enabled=true)
 *   25 — authorization: full credit if payer doesn't require auth; otherwise
 *        requires authorization_start_date set AND (no exp OR exp >= today)
 *   25 — wrap packet: full credit if payer doesn't require a wrap packet;
 *        otherwise requires resident.wrap_packet_submitted === true.
 *        Mirrors how auth gives free credit when non-applicable. The "is a
 *        wrap packet required?" rule lives canonically in
 *        src/lib/wrapPacket.js (isMCWrapPacketResident → MC Recup OR
 *        MC Long-Term). Caller resolves the resident's primary alias and
 *        passes the boolean in. NOTE: the 5 doc completion checkboxes
 *        (lic_602_completed etc.) remain in the UI as a progress tracker
 *        but no longer gate the score — what matters operationally is the
 *        submission acknowledgment (via the Submit-to-MasterCare button or
 *        the "Submitted outside CRM" acknowledgment).
 *   15 — any profile in `profiles` has billing_contact_id or billing_contact_name
 *
 * REMOVED (pending placement go-live): the prior 15-pt "care_baseline"
 * component checked InPersonAssessment.status === 'complete'. See git
 * history for the full rationale; the InPersonAssessment entity, form,
 * and ConvertToResidentDialog remap are intentionally kept intact for
 * future re-enablement.
 *
 * Inputs:
 *   profiles            — array of BillingProfile records (status='active')
 *   requiresWrapPacket  — boolean. True iff resident's primary alias is MC Recup
 *                         or MC Long-Term (caller computes via isMCWrapPacketResident
 *                         or the inlined canonical check below).
 *   wrapPacketSubmitted — boolean. resident.wrap_packet_submitted (set by
 *                         submitWrapPacket OR the external-ack UI).
 *   nowStr              — today's date as 'YYYY-MM-DD' (auth exp comparison)
 *
 * Returns: { score, breakdown }
 */
export function computeActivationScore({ profiles, requiresWrapPacket, wrapPacketSubmitted, nowStr }) {
  let score = 0;
  const breakdown: Record<string, number> = {};

  const activeProfile = profiles.find((p: any) => p.billing_active && p.recurring_enabled);

  if (activeProfile) {
    score += 35;
    breakdown.billing = 35;
  } else {
    breakdown.billing = 0;
  }

  if (activeProfile?.authorization_required) {
    const authExp = activeProfile.authorization_exp_date;
    const authStart = activeProfile.authorization_start_date;
    if (authStart && authExp && authExp >= nowStr) {
      score += 25;
      breakdown.auth = 25;
    } else if (authStart && !authExp) {
      score += 25;
      breakdown.auth = 25;
    } else {
      breakdown.auth = 0;
    }
  } else {
    // Payer doesn't require auth — award full points (non-applicable)
    score += 25;
    breakdown.auth = 25;
  }

  // Wrap packet: non-applicable payers get full credit (mirrors auth).
  // For payers that DO require a wrap packet (MC Recup, MC Long-Term),
  // the score reads the same wrap_packet_submitted flag that the alerts
  // and auto-resolve already key on. The 5 doc checkboxes are a progress
  // tracker only — submission is the operational signal.
  if (!requiresWrapPacket) {
    score += 25;
    breakdown.wrap_packet = 25;
  } else if (wrapPacketSubmitted === true) {
    score += 25;
    breakdown.wrap_packet = 25;
  } else {
    breakdown.wrap_packet = 0;
  }

  const hasContact = profiles.some((p: any) => p.billing_contact_id || p.billing_contact_name);
  if (hasContact) {
    score += 15;
    breakdown.billing_contact = 15;
  } else {
    breakdown.billing_contact = 0;
  }

  return { score: Math.min(100, score), breakdown };
}
