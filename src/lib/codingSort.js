/**
 * Shared dropdown sort helpers for the expense-coding modals.
 *
 * Residents sort by last name, then first name (falls back to full/display
 * name when a last_name isn't present). Keeps the Resident picker in the same
 * alphabetical order across the desktop coding + edit-coding modals.
 */
export function byResidentName(a, b) {
  const key = (r) =>
    (r.last_name || r.full_name || r.display_name || `${r.first_name || ""} ${r.last_name || ""}`)
      .trim()
      .toLowerCase();
  const cmp = key(a).localeCompare(key(b));
  if (cmp !== 0) return cmp;
  return (a.first_name || "").toLowerCase().localeCompare((b.first_name || "").toLowerCase());
}

/**
 * Staff sort by last name, then first name — same rule as residents. Uses the
 * last_name field when present; otherwise derives the last name as the final
 * whitespace-delimited token of the full/display name.
 */
export function byStaffName(a, b) {
  const lastKey = (s) => {
    if (s.last_name) return s.last_name.trim().toLowerCase();
    const full = (s.full_name || s.display_name || `${s.first_name || ""} ${s.last_name || ""}`).trim();
    const parts = full.split(/\s+/).filter(Boolean);
    return (parts[parts.length - 1] || "").toLowerCase();
  };
  const cmp = lastKey(a).localeCompare(lastKey(b));
  if (cmp !== 0) return cmp;
  return (a.first_name || "").toLowerCase().localeCompare((b.first_name || "").toLowerCase());
}

/**
 * Facility sort in natural numeric order (#2, #16, #17 … not string order).
 * Prefers an explicit numeric facility/home number when both records expose a
 * parseable one; otherwise natural-sorts the display label so the embedded
 * "#NN" still orders numerically.
 */
export function byFacilityOrder(a, b) {
  const num = (f) => {
    const raw = f.facility_number ?? f.home_number;
    const n = parseInt(String(raw ?? "").replace(/[^\d]/g, ""), 10);
    return Number.isFinite(n) ? n : null;
  };
  const na = num(a);
  const nb = num(b);
  if (na !== null && nb !== null) return na - nb;
  return (a.name || "").localeCompare(b.name || "", undefined, { numeric: true, sensitivity: "base" });
}

/**
 * LLC-aware Facility picker options for the expense-coding forms.
 *
 * A bank_transaction is imported already carrying the `llc_id` of the account
 * it came from, and every Facility carries its own `llc_id` — the canonical LLC
 * code (e.g. "LLC-0001"), the same form the transaction stores. Scoping the
 * Facility dropdown to just that LLC's facilities keeps the coder from
 * scrolling the whole org list when most LLCs have only a handful (and several
 * exactly one) facility.
 *
 * Returns:
 *   - options: the facilities to render in the picker.
 *       · ≥1 facility shares the transaction's llc_id → those facilities only.
 *       · 0 matches (blank/missing llc_id on the tx, or no facility carries it)
 *         → the FULL list, so the picker is never empty (safety fallback).
 *   - autoFacilityId: the id to pre-select when EXACTLY ONE facility matches the
 *     LLC; "" in every other case (never auto-select in the fallback or the
 *     multi-facility case).
 *
 * This changes display/selection only; it does not touch the same-LLC coding
 * guard enforced server-side by validateAndCodeTransaction.
 */
/**
 * Resolve the first active VendorRule that matches a transaction, or null.
 *
 * This is the SAME matcher the single-transaction coding modal uses to
 * auto-suggest a category (previously inlined in ExpenseCoding's CodingModal).
 * Extracted so bulk coding resolves each transaction's rule-suggested category
 * identically — one code path, no drift.
 *
 * Matches against `(vendor_name || description)`, lower-cased, by match_type:
 *   - exact:      full-string equality
 *   - regex:      case-insensitive RegExp (invalid patterns never match)
 *   - contains:   plain substring, no word boundaries
 *   - substring / default: whole-word \b-boundary substring
 * A returned rule's `category_id` is the suggested category.
 *
 * "contains" mirrors what the server actually does: apply_vendor_rules matches
 * with a bare `ILIKE '%' || match_pattern || '%'`, and every live vendor_rule
 * row is match_type='contains' (it is also the column's Postgres default). It
 * has to stay distinct from "substring" — a \b boundary silently fails on
 * patterns whose edges aren't word characters (e.g. "PG&E"), which would make
 * the coding modal's suggestion disagree with the row the server auto-codes.
 */
export function matchVendorRuleForTransaction(vendorRules, transaction) {
  if (!Array.isArray(vendorRules) || vendorRules.length === 0) return null;
  const text = (transaction?.vendor_name || transaction?.description || "").toLowerCase();
  return (
    vendorRules.find((r) => {
      if (!r.active || !r.match_pattern) return false;
      const pattern = String(r.match_pattern).toLowerCase();
      switch (r.match_type) {
        case "exact":
          return text === pattern;
        case "regex":
          try {
            return new RegExp(r.match_pattern, "i").test(text);
          } catch {
            return false;
          }
        case "contains":
          // Same semantics as apply_vendor_rules' ILIKE '%pattern%'.
          return text.includes(pattern);
        case "substring":
        default: {
          // Whole-word substring match using \b word boundaries.
          // rule "PG" does NOT match "PGANDE" but "CITY OF SAC WATER" matches
          // "CITY OF SAC WATER UTIL PYMT".
          const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          return new RegExp(`\\b${escaped}\\b`).test(text);
        }
      }
    }) || null
  );
}

/**
 * Resolve a vendor_rule's `vendor_id` into the two things the coding forms need
 * beyond the category: the vendor record (for `payee_vendor_id` + a clean
 * `vendor_name`) and the staff row the spend should be attributed to.
 *
 * WHY THIS EXISTS: matchVendorRuleForTransaction returns the FULL rule, but the
 * coding forms used to read only `category_id` — so a rule that knew its payee
 * still left the Vendor field on "Select vendor…", and a contractor's 1099
 * attribution was silently dropped. Both the single-coding suggester and the
 * bulk rule-suggested path now go through here, so they can't drift.
 *
 * THE STAFF HOP IS TWO STEPS: `vendor_rule` has no staff column at all. The
 * link is `vendor.staff_id` (written by provisionVendorFromStaff), so the only
 * route from a rule to a staff member is rule → vendor → staff.
 *
 * staffId is returned ONLY for `payee_type === "1099_contractor"` with an
 * ACTIVE staff row. AllocationRow's Staff/Contractor picker lists active staff
 * only, so handing it an inactive — or non-contractor — staff_id would set
 * state the dropdown cannot render (the field would read "None" while a real id
 * sat underneath it). Non-contractor vendors, and contractors with no staff
 * record, resolve to null and leave the picker for the coder.
 *
 * Returns:
 *   - vendor:       the matched vendor record, or null when unresolvable.
 *   - staffId:      the active contractor's staff id, else null.
 *   - resolved:     true once `vendorId` was found in `vendors`. Callers use
 *                   this to tell "no vendor on the rule" apart from "the vendor
 *                   list hasn't loaded yet".
 *   - staffPending: true when the vendor is a contractor carrying a staff_id but
 *                   the staff list is still empty — i.e. the hop is unfinished
 *                   rather than genuinely absent, so a caller can retry once the
 *                   staff fetch settles.
 *
 * Callers label the vendor with vendorLabel() themselves; this stays a pure
 * data helper with no dependency on the picker component.
 */
export function resolveRuleVendorLink(vendorId, vendors, staff) {
  if (!vendorId) return { vendor: null, staffId: null, resolved: false, staffPending: false };
  const vendor = (Array.isArray(vendors) ? vendors : []).find((v) => v.id === vendorId) || null;
  if (!vendor) return { vendor: null, staffId: null, resolved: false, staffPending: false };

  const wantsStaff = vendor.payee_type === "1099_contractor" && !!vendor.staff_id;
  const staffList = Array.isArray(staff) ? staff : [];
  const staffId = wantsStaff
    ? staffList.find((s) => s.id === vendor.staff_id && s.status === "active")?.id || null
    : null;

  return {
    vendor,
    staffId,
    resolved: true,
    staffPending: wantsStaff && !staffId && staffList.length === 0,
  };
}

export function facilityOptionsForTransaction(facilities, transaction) {
  const list = Array.isArray(facilities) ? facilities : [];
  const llcId = transaction?.llc_id || null;
  const matching = llcId ? list.filter((f) => f.llc_id === llcId) : [];
  if (matching.length === 0) {
    // Fallback: never leave the picker empty. Do not auto-select.
    return { options: list, autoFacilityId: "" };
  }
  return {
    options: matching,
    autoFacilityId: matching.length === 1 ? matching[0].id : "",
  };
}
