// TKT-01067 — pure rules for converting a lead raised for a FORMER resident.
//
// The CRM already had every piece except the join: `lead.converted_resident_id` exists, and ConvertToResidentDialog
// already REUSES the resident it names instead of creating one — it only creates when that column is null. What was
// missing was any way to point a NEW lead at a PRE-EXISTING discharged resident. So this module decides, from the
// duplicate matches the guard already returns, whether the "returning resident" route is offered at all.
//
// Nothing here authorises anything: `convert_lead_to_returning_resident` re-checks every rule in SQL and is the
// authority. These helpers only decide what the screen offers, and the words it uses.
import { canConvertToResident, canReactivateResident } from "@/lib/permissions";

/**
 * The strong duplicate matches that are a returning resident: an existing resident record, discharged, same person.
 * A match on an ACTIVE resident is NOT offered — that means the person is already placed, and quietly re-pointing a
 * lead at them would hide a real data problem instead of fixing one. A matching open LEAD is not a resident at all.
 */
export function returningResidentMatches(matches = []) {
  if (!Array.isArray(matches)) return [];
  return matches.filter((m) => m && m.kind === "resident" && m.strong === true && m.status === "discharged");
}

/**
 * May this user take the route? BOTH gates, never either:
 *   - canConvertToResident, because this IS a conversion, and
 *   - canReactivateResident, because it reactivates a resident record.
 * Taking the narrower of the two cannot grant anyone a power they did not already have. A seat that may convert but
 * not reactivate is told to hand over, rather than being quietly widened — that call is the owner's, not ours.
 */
export function canConvertReturningResident(functionalRole, platformRole, user = null, additionalRoles = [], tabAccess = []) {
  return canConvertToResident(functionalRole, platformRole, additionalRoles, tabAccess)
    && canReactivateResident(functionalRole, platformRole, user);
}

/** Why the route is not on offer, in words a care-home employee can act on. Null when it is available. */
export function whyNotReturningResident({ matches = [], functionalRole, platformRole, user, additionalRoles = [], tabAccess = [], lead } = {}) {
  if (lead?.converted_resident_id) return "This lead is already linked to a resident record.";
  if (lead?.status === "closed_lost") return "This lead is closed - lost. Reopen it before converting.";
  if (returningResidentMatches(matches).length === 0) return null;   // nothing to offer, and nothing to explain
  if (!canConvertReturningResident(functionalRole, platformRole, user, additionalRoles, tabAccess)) {
    return "Reactivating a former resident is done by Resident Services or an administrator. Ask them to convert this lead.";
  }
  return null;
}

/** One match, as a sentence for the confirmation step. */
export function describeReturningMatch(m) {
  if (!m) return "";
  const when = m.discharge_date ? `discharged ${m.discharge_date}` : "previously discharged";
  const where = m.home_or_stage ? ` from ${m.home_or_stage}` : "";
  return `${m.display_name} (${when}${where})`;
}

/**
 * A database refusal, turned into something readable. The SQL function raises the sentence it wants shown, so this
 * passes it through rather than inventing a parallel vocabulary; it only tidies the Postgres prefix.
 */
export function explainReturningError(err) {
  const raw = String(err?.message ?? err ?? "").trim();
  if (!raw) return "Something went wrong. Nothing was changed.";
  const cleaned = raw.replace(/^(error|ERROR):\s*/i, "").replace(/^P0001:\s*/i, "").trim();
  if (/not authorized/i.test(cleaned)) {
    return "Reactivating a former resident is done by Resident Services or an administrator. Nothing was changed.";
  }
  if (/DO NOT READMIT/i.test(cleaned)) return cleaned;
  return cleaned;
}
