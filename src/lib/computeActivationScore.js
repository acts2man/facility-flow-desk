// ─── SYNCED FROM base44/_shared/computeActivationScore.ts ─────────────────
// Frontend mirror of the canonical scoring formula. Deno backend functions
// cannot import from `src/` and vice versa, so this file must stay in sync
// with the canonical source. Update both together.
//
// Synced copies:
//   - base44/_shared/computeActivationScore.ts  (canonical)
//   - base44/functions/backfillActivationScores/entry.ts  (inlined)
//   - base44/functions/sweepUnactivatedResidents/entry.ts  (inlined)
//
// Scoring (max 100, post-placement components only):
//   35 billing + 25 auth + 25 wrap + 15 billing_contact = 100
//
// Wrap packet: non-applicable payers get full 25 (mirrors auth). For payers
// that require it (MC Recup or MC Long-Term — canonical rule in
// src/lib/wrapPacket.js isMCWrapPacketResident), award 25 iff
// resident.wrap_packet_submitted === true. The 5 doc checkboxes are a
// progress tracker only — submission is the operational signal that the
// wrap-packet alerts also read.
// ──────────────────────────────────────────────────────────────────────────
export function computeActivationScore({ profiles, requiresWrapPacket, wrapPacketSubmitted, nowStr }) {
  let score = 0;
  const breakdown = {};

  const activeProfile = profiles.find(p => p.billing_active && p.recurring_enabled);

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
    score += 25;
    breakdown.auth = 25;
  }

  if (!requiresWrapPacket) {
    score += 25;
    breakdown.wrap_packet = 25;
  } else if (wrapPacketSubmitted === true) {
    score += 25;
    breakdown.wrap_packet = 25;
  } else {
    breakdown.wrap_packet = 0;
  }

  const hasContact = profiles.some(p => p.billing_contact_id || p.billing_contact_name);
  if (hasContact) {
    score += 15;
    breakdown.billing_contact = 15;
  } else {
    breakdown.billing_contact = 0;
  }

  return { score: Math.min(100, score), breakdown };
}
