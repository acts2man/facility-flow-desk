/**
 * Company-level expense coding.
 *
 * Some companies never have an expense coded to a home:
 *   - an ACTIVE company with ZERO homes (e.g. Sacramento Senior Placement LLC;
 *     an inactive company with no homes is NOT company-level), and
 *   - a company flagged `llc.company_level_coding_only` (Sacramento Senior Care
 *     LLC: it owns bed-lease / room-and-board homes, but expenses are never
 *     coded to them — those homes are for resident money in and out only).
 *
 * For those companies auto-coding (Accept all, vendor rules, check payee,
 * bulk bar, "Apply rules to existing") writes a BLANK facility_id: the company
 * itself. A rule's fixed home and a census split are never used for them.
 *
 * Database twin: public.is_company_level_coding(text). Keep both in step.
 */
import { llcShortName } from "@/lib/llcLabel";

/** Dropdown value meaning "the company itself, no home". Never sent to the database. */
export const COMPANY_LEVEL_VALUE = "__company_level__";

/** Dropdown value -> facility_id to store (null for company level / blank). */
export function facilityIdFromPick(value) {
  if (!value || value === COMPANY_LEVEL_VALUE) return null;
  return value;
}

/**
 * Returns { isCompanyLevel(llcKey), isFlagged(llcKey), label(llcKey) }.
 * `llcKey` may be the canonical llc_id or the llc entity id.
 *
 * A company counts as having zero homes only once facilities have actually
 * loaded (non-empty list) — an empty list while loading must never flip every
 * company to company-level.
 */
export function buildCompanyLevelChecker(llcs, facilities) {
  const llcList = Array.isArray(llcs) ? llcs : [];
  const facilityList = Array.isArray(facilities) ? facilities : [];
  const facilitiesLoaded = facilityList.length > 0;

  const byKey = new Map();
  for (const l of llcList) {
    if (l.id) byKey.set(l.id, l);
    if (l.llc_id) byKey.set(l.llc_id, l);
  }
  const homeCountByLlcCode = new Map();
  for (const f of facilityList) {
    if (!f.llc_id) continue;
    homeCountByLlcCode.set(f.llc_id, (homeCountByLlcCode.get(f.llc_id) || 0) + 1);
  }

  const isFlagged = (llcKey) => !!(llcKey && byKey.get(llcKey)?.company_level_coding_only === true);
  const isCompanyLevel = (llcKey) => {
    const llc = llcKey ? byKey.get(llcKey) : null;
    if (!llc) return false;
    if (llc.company_level_coding_only === true) return true;
    return facilitiesLoaded && llc.status === "active" && !(homeCountByLlcCode.get(llc.llc_id) > 0);
  };
  // First dropdown option for a flagged company, e.g. "Sacramento Senior Care".
  const label = (llcKey) => {
    const llc = llcKey ? byKey.get(llcKey) : null;
    const name = llc ? llcShortName(llc) : "Company level";
    return name.replace(/\s+LLC$/i, "").trim() || "Company level";
  };
  return { isCompanyLevel, isFlagged, label };
}
