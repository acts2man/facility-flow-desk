/**
 * MasterCare Long-Term lead track — the gate, the access rule, and the
 * configuration PR 4 will route follow-ups by.
 *
 * Every constant here has a database twin in
 * supabase/migrations/20261118145747_mc_lt_track_foundation.sql, and
 * src/lib/__tests__/mcLongTermTrack.test.js reads that migration and FAILS if
 * the two drift. Change both sides in the same PR.
 *
 * PURE — no React, no data layer. The data layer (PR 2) will call the
 * mc_lt_* RPCs; nothing here touches a table.
 *
 * WHY THE ROLE LIST IS HERE AND NOT IN src/lib/permissions.js: PR 1 adds no
 * route and no nav item, so there is nothing for canAccess() to gate yet, and
 * permissions.js is the file every other gate in the app reads. When PR 2 adds
 * /leads/:id's MasterCare card there is still no new route — the track lives on
 * the existing lead page, which already has its own gate. If a dedicated route
 * is ever added, move MC_LT_TRACK_ROLES into permissions.js then and point this
 * file at it, so there is still only one list.
 */

import { isMCLongTerm } from "@/lib/payerCanonical";
import { heldInFull } from "@/lib/dualRoles";

/**
 * The lead's PayerAlias record, or null. Accepts the alias list the lead page
 * already loads (["payer-aliases"] query), so no extra fetch.
 */
export function leadPayerAlias(lead, payerAliases) {
  if (!lead?.payer_alias_id || !Array.isArray(payerAliases)) return null;
  return payerAliases.find((a) => a && a.id === lead.payer_alias_id) || null;
}

/**
 * JS twin of public.is_mc_lt_lead(lead_id).
 *
 * Dispatches on the alias CANONICAL via isMCLongTerm() from payerCanonical.js —
 * never on the alias name and never on a substring (that file's header records
 * the ILS / ASC / CalAIM / Charity bugs substring matching caused).
 *
 * MasterCare RECUPERATIVE is deliberately NOT on this track. A lead with no
 * payer, or marked "Not known yet" (lead.payer_not_known), is not on it either.
 */
export function isMCLongTermLead(lead, payerAliases) {
  return isMCLongTerm(leadPayerAlias(lead, payerAliases));
}

/**
 * Does this lead go through the MasterCare Long-Term referral / Wrap track? Yes for a MasterCare Long-Term lead,
 * unless the lead card says the person is ALREADY a MasterCare Long-Term resident (lead.mc_lt_existing_resident,
 * owner ask at the Dec 28 training): that person needs only the rate letter, 602 and scorecard, so the track card,
 * the pipeline chip, the auto-start and the Wrap / SBA rule for Placed are all skipped. isMCLongTermLead() itself
 * stays the payer test (twin of public.is_mc_lt_lead).
 */
export function needsMcLtTrack(lead, payerAliases) {
  return isMCLongTermLead(lead, payerAliases) && !lead?.mc_lt_existing_resident;
}

/** A MasterCare Long-Term lead marked "already a MasterCare Long-Term resident". */
export function isExistingMcLtResident(lead, payerAliases) {
  return isMCLongTermLead(lead, payerAliases) && !!lead?.mc_lt_existing_resident;
}

/**
 * JS twin of public.can_use_mc_lt_track(). PRIMARY functional role only —
 * additional_roles, tab_access tokens and platform role "admin" do not widen
 * it, exactly like canRecordWeeklyInsuranceCheck().
 */
export const MC_LT_TRACK_ROLES = Object.freeze([
  "placement_agent",
  "resident_services_coordinator",
  "executive_director",
  "app_manager",
  "office_manager",
]);

const MC_LT_TRACK_ROLE_SET = new Set(MC_LT_TRACK_ROLES);

export function canUseMcLtTrack(functionalRole) {
  return heldInFull(functionalRole, MC_LT_TRACK_ROLE_SET);
}

/** Twin of the mc_lt_track_event_type_check CHECK constraint (as last replaced: 20261201012000). */
export const EVENT_TYPES = Object.freeze([
  "stage_change",
  "navigator_captured",
  "followup_attempt",
  "referral_accepted",
  "wrap_submitted",
  "wrap_approved",
  "note",
  // Added by 20261201012000_mc_lt_referral_send.sql (the referral email was sent from the CRM).
  "referral_sent",
]);

/** Twin of the p_kind values public.mc_lt_record_decision() accepts. */
export const DECISION_KINDS = Object.freeze([
  "referral_accepted",
  "wrap_submitted",
  "wrap_approved",
]);

/**
 * Follow-up routing, for PR 4. Recorded here so the rule and the stored
 * configuration are read together; NOTHING in PR 1 creates a task.
 *
 *   • the work copy goes to EVERY login whose primary role is placement_agent
 *     (today Mike Her and Jose Aranda) — resolved from the role at run time,
 *     never a stored name list, so a new hire inherits it;
 *   • a SEPARATE copy goes to the resident_services_coordinator, whose job is to
 *     CHASE rather than to do the work;
 *   • overdue by 2 business days escalates to tier 2; by 5, to tier 5.
 *
 * The PEOPLE per tier live in public.mc_lt_escalation_rule, which changes ONLY
 * by a migration (RLS on, no policy, no grant) and must never move to
 * app_config — any signed-in user can write app_config. Read them with
 * public.mc_lt_escalation_targets(). the owner is deliberately in no tier.
 */
export const FOLLOWUP_WORK_ROLE = "placement_agent";
export const FOLLOWUP_CHASE_ROLE = "resident_services_coordinator";
export const ESCALATION_TIER_DAYS = Object.freeze([2, 5]);
