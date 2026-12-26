/**
 * Expense Coding queue grouping — Section A (vendor-rule suggested) and
 * Section B (checks with a known payee in check_register), each split into a
 * "ready" (home already resolved) and "needs a home" sub-group.
 *
 * These helpers only CLASSIFY rows and compute what WOULD be written for
 * display; the actual coding writes happen through the exact same call
 * sequence CodingModal / BulkCodeBar already use (BankTransaction.update ->
 * delete/create TransactionAllocation -> validateAndCodeTransaction), so
 * "Accept all" never reimplements the coding/validation logic — it only
 * orchestrates those same calls per row.
 *
 * COMPANY-LEVEL COMPANIES (flagged `company_level_coding_only`, or zero homes —
 * see src/lib/companyLevelCoding.js): their rows are always "ready" and are
 * written with a BLANK facility_id (the company itself). A rule's fixed home
 * and a census split are never used for them, and no home picker is shown.
 * This is the ONLY case where a blank facility_id is written.
 *
 * MANUAL-ONLY BANK ACCOUNTS (bank_account.exclude_from_auto_coding, see
 * src/lib/manualOnlyAccounts.js): their rows are always "needs review" (Section C),
 * never "ready", and the Accept-all coders below refuse them. Manual coding is
 * unaffected.
 *
 * HARD RULE: for every other company a vendor rule or a check_register row
 * supplies a CATEGORY, not a facility, and no allocation is ever written with
 * a null/blank facility_id. A row only counts as "ready" when a facility is
 * ACTUALLY resolvable without asking a human:
 *   - the transaction's LLC has exactly one active facility (auto-route), OR
 *   - (Section A only) the matched vendor_rule has a fixed facility_id, OR
 *   - (Section A only) the matched vendor_rule has split_by_census = true
 *     (the census-split RPC resolves every home itself — no single
 *     facility_id is ever written for these rows), OR
 *   - (Section B only) the check's stored `allocations` already carry a
 *     facility_id on every line.
 * Every other case is "needs a home": the row is shown with a per-row
 * facility picker, and accept-all for that group stays disabled until every
 * row has a value. If a caller never supplies an override for a needs-a-home
 * row, the write helpers below refuse (return a skip reason) rather than
 * write a null facility_id.
 *
 * Conservative rule (per spec): Section B is check_number + llc_id EXACT
 * match against a non-voided check_register row. A blank/null check_number,
 * or a check_number with no register match, MUST fall through to "needs
 * review" (Section C) — never guessed into Section B.
 */
import { base44 } from "@/api/base44Client";
import { matchVendorRuleForTransaction, resolveRuleVendorLink, facilityOptionsForTransaction } from "@/lib/codingSort";
import { isGiftCard1099CategoryId } from "@/lib/contractorWelfare";
import { clearCheck } from "@/lib/checkClearingMatch";
import { splitTransactionByCensus } from "@/lib/censusSplit";

const NOT_COMPANY_LEVEL = () => false;
const NOT_MANUAL_ONLY = () => false;
const trim = (v) => (v == null ? "" : String(v).trim());
const toUuidOrNull = (v) => (v == null || String(v).trim() === "" ? null : v);

/** Build a Map "<llcKey>|<check_number>" -> check_register row, excluding voided rows. */
export function buildCheckRegisterIndex(checkRegisterRows) {
  const map = new Map();
  (Array.isArray(checkRegisterRows) ? checkRegisterRows : []).forEach((row) => {
    if (!row || row.status === "voided") return;
    const num = trim(row.check_number);
    if (!num || !row.llc_id) return;
    const key = `${row.llc_id}|${num}`;
    // Exact match only — if two non-voided entries share a key (should not
    // happen with real data), keep the first found rather than guess.
    if (!map.has(key)) map.set(key, row);
  });
  return map;
}

/**
 * What a matched vendor_rule resolves to for THIS transaction: whether a
 * facility can be determined without a human, and what it is.
 * `splitByCensus` rows are always "ready" — census-split never needs (or
 * writes) a single facility_id, it resolves every home itself.
 */
export function resolveRuleFacility(ruleMatch, t, facilities, llcKeyForRow, isCompanyLevel = NOT_COMPANY_LEVEL) {
  // Company level: blank home, never the rule's fixed home, never a census split.
  if (isCompanyLevel(llcKeyForRow(t))) {
    return { ready: true, facilityId: null, splitByCensus: false, companyLevel: true };
  }
  const splitByCensus = !!ruleMatch?.split_by_census;
  if (splitByCensus) return { ready: true, facilityId: null, splitByCensus: true };

  const resolvedTx = { ...t, llc_id: llcKeyForRow(t) };
  const { autoFacilityId } = facilityOptionsForTransaction(facilities, resolvedTx);
  const facilityId = ruleMatch?.facility_id || autoFacilityId || null;
  return { ready: !!facilityId, facilityId, splitByCensus: false };
}

/**
 * What a matched check_register row resolves to: the allocation(s) that
 * would be written, and whether every one already carries a facility_id
 * (either from the check's own stored allocations, or the LLC's single-home
 * auto-route). check_register has no top-level facility_id column — a
 * "known" facility on a check can only come from its stored per-line
 * allocations or the auto-route fallback.
 */
export function resolveCheckAllocations(checkMatch, t, facilities, llcKeyForRow, isCompanyLevel = NOT_COMPANY_LEVEL) {
  const companyLevel = isCompanyLevel(llcKeyForRow(t));
  const resolvedTx = { ...t, llc_id: llcKeyForRow(t) };
  const { autoFacilityId } = facilityOptionsForTransaction(facilities, resolvedTx);
  const defaultFacilityId = companyLevel ? "" : (autoFacilityId || t.facility_id || "");
  const txAmount = Math.abs(t.amount || 0);

  const allocations = Array.isArray(checkMatch.allocations) && checkMatch.allocations.length > 0
    ? checkMatch.allocations.map((a) => ({
        // Company level: always blank, even if the check's stored line names a home.
        facility_id: companyLevel ? "" : (a.facility_id || defaultFacilityId || ""),
        expense_category_id: a.expense_category_id || "",
        resident_id: a.resident_id || null,
        staff_id: null,
        amount: Number(a.amount) || 0,
        notes: a.notes || "",
      }))
    : [{
        facility_id: defaultFacilityId || "",
        expense_category_id: checkMatch.category_id || "",
        resident_id: null,
        staff_id: null,
        amount: txAmount,
        notes: checkMatch.memo || "",
      }];

  const ready = (companyLevel || allocations.every((a) => !!a.facility_id)) && allocations.every((a) => !!a.expense_category_id);
  return { allocations, ready, companyLevel };
}

/**
 * Classify a transaction into:
 *   A1 - vendor-rule match, facility already resolvable (ready, one-click)
 *   A2 - vendor-rule match, facility NOT resolvable (needs a per-row home)
 *   B1 - known check payee, facility already resolvable (ready, one-click)
 *   B2 - known check payee, facility NOT resolvable (needs a per-row home)
 *   C  - needs review (existing, unchanged)
 * `llcKeyForRow` mirrors ExpenseCoding.jsx's own resolver (row llc_id,
 * falling back to its bank account's llc_id).
 */
export function classifyPendingRow(t, { vendorRules, checkRegisterIndex, llcKeyForRow, facilities, isCompanyLevel = NOT_COMPANY_LEVEL, isManualOnly = NOT_MANUAL_ONLY }) {
  // Manual-only bank account: never ready, whatever rule or check would match.
  if (isManualOnly(t)) return { section: "C", manualOnly: true };

  const ruleMatch = matchVendorRuleForTransaction(vendorRules, t);
  if (ruleMatch) {
    const { ready, facilityId, splitByCensus } = resolveRuleFacility(ruleMatch, t, facilities, llcKeyForRow, isCompanyLevel);
    return { section: ready ? "A1" : "A2", ruleMatch, ready, facilityId, splitByCensus };
  }

  const checkNumber = trim(t?.check_number);
  if (checkNumber) {
    const llcKey = llcKeyForRow(t);
    const checkMatch = llcKey ? checkRegisterIndex.get(`${llcKey}|${checkNumber}`) : null;
    if (checkMatch) {
      const { allocations, ready } = resolveCheckAllocations(checkMatch, t, facilities, llcKeyForRow, isCompanyLevel);
      return { section: ready ? "B1" : "B2", checkMatch, ready, allocations };
    }
  }
  return { section: "C" };
}

/**
 * Code ONE transaction from its matched vendor rule — same write sequence as
 * BulkCodeBar's rule-suggested path: BankTransaction.update (vendor fields),
 * delete-then-create the allocation(s), then validateAndCodeTransaction (or,
 * for a split_by_census rule, splitTransactionByCensus).
 *
 * `overrideFacilityId` is the per-row home picked in the "needs a home" (A2)
 * group. HARD RULE: if no facility can be resolved (no override AND no
 * auto-route AND no rule facility_id AND not split_by_census), this returns a
 * skip reason — it NEVER writes an allocation with a null facility_id.
 */
export async function codeTransactionFromVendorRule(t, ruleMatch, { vendors, staff, facilities, llcKeyForRow, categories, isCompanyLevel = NOT_COMPANY_LEVEL, isManualOnly = NOT_MANUAL_ONLY }, overrideFacilityId = null) {
  try {
    if (t.reconciled) return { reason: "reconciled — cannot modify" };
    if (isManualOnly(t)) return { reason: "manual-only bank account — code by hand" };
    if (!ruleMatch?.category_id) return { reason: "rule has no category" };
    if (isGiftCard1099CategoryId(categories, ruleMatch.category_id)) {
      return { reason: "1099 gift-card category — code individually to assign the worker" };
    }

    const { vendor, staffId } = resolveRuleVendorLink(ruleMatch.vendor_id, vendors, staff);
    if (ruleMatch.vendor_id || vendor) {
      await base44.entities.BankTransaction.update(t.id, {
        payee_vendor_id: ruleMatch.vendor_id || null,
        vendor_name: vendor ? (vendor.display_name || vendor.legal_name || t.vendor_name) : t.vendor_name,
      });
    }

    // Company level: never a census split, never a home (see header).
    const companyLevel = isCompanyLevel(llcKeyForRow(t));

    if (ruleMatch.split_by_census && !companyLevel) {
      try {
        await splitTransactionByCensus({ bankTransactionId: t.id, expenseCategoryId: ruleMatch.category_id });
        return { coded: true };
      } catch (err) {
        return { reason: err?.message || "census split failed" };
      }
    }

    const { ready, facilityId: resolvedFacilityId } = resolveRuleFacility(ruleMatch, t, facilities, llcKeyForRow, isCompanyLevel);
    // Company level ignores any picked home and writes a blank one.
    const facilityId = companyLevel ? null : (overrideFacilityId || resolvedFacilityId);
    // HARD RULE: outside company-level companies, never write a null/blank facility_id — skip instead.
    if (!facilityId && !companyLevel) {
      return { reason: ready ? "unexpected: facility resolved then lost" : "needs manual facility (LLC has multiple facilities)" };
    }

    const prior = await base44.entities.TransactionAllocation.filter({ bank_transaction_id: t.id });
    if (prior.length > 0) {
      await Promise.all(prior.map((a) => base44.entities.TransactionAllocation.delete(a.id)));
    }
    await base44.entities.TransactionAllocation.create({
      bank_transaction_id: t.id,
      facility_id: toUuidOrNull(facilityId),
      expense_category_id: toUuidOrNull(ruleMatch.category_id),
      resident_id: null,
      staff_id: toUuidOrNull(staffId),
      amount: Math.abs(t.amount || 0),
      notes: "",
    });

    const res = await base44.functions.invoke("validateAndCodeTransaction", { bank_transaction_id: t.id });
    const data = res?.data ?? res;
    if (!data?.success) {
      const details = data?.details
        || (Array.isArray(data?.mismatches) && data.mismatches.length > 0
            ? `${data.mismatches[0].facility_name || data.mismatches[0].facility_id} → ${data.mismatches[0].reason}`
            : "");
      return { reason: [data?.error || "validation failed", details].filter(Boolean).join(" — ") };
    }
    return { coded: true };
  } catch (err) {
    return { reason: err?.message || "unexpected error" };
  }
}

/**
 * Code ONE transaction from its matched check_register row — mirrors
 * CodingModal's matched-check save path: stamp vendor, replay the check's
 * allocations (or a single row seeded from its category), validate + code,
 * then mark the check cleared (non-fatal on failure, exactly as the modal).
 *
 * `overrideFacilityId` is the per-row home picked in the "needs a home" (B2)
 * group — applied to any allocation line still missing a facility_id after
 * resolveCheckAllocations. HARD RULE: any allocation still missing a
 * facility_id after that is a skip, never a null write.
 */
export async function codeTransactionFromCheckRegister(t, checkMatch, { facilities, llcKeyForRow, vendorById, isCompanyLevel = NOT_COMPANY_LEVEL, isManualOnly = NOT_MANUAL_ONLY }, overrideFacilityId = null) {
  try {
    if (t.reconciled) return { reason: "reconciled — cannot modify" };
    if (isManualOnly(t)) return { reason: "manual-only bank account — code by hand" };

    let { allocations, companyLevel } = resolveCheckAllocations(checkMatch, t, facilities, llcKeyForRow, isCompanyLevel);
    if (overrideFacilityId && !companyLevel) {
      allocations = allocations.map((a) => (a.facility_id ? a : { ...a, facility_id: overrideFacilityId }));
    }

    // HARD RULE: never write a null/blank facility_id — skip instead.
    if (!companyLevel && allocations.some((a) => !a.facility_id)) {
      return { reason: "needs manual facility (LLC has multiple facilities)" };
    }
    if (allocations.some((a) => !a.expense_category_id)) {
      return { reason: "check has no category on file" };
    }

    const vendor = checkMatch.vendor_id ? vendorById?.[checkMatch.vendor_id] : null;
    await base44.entities.BankTransaction.update(t.id, {
      payee_vendor_id: checkMatch.vendor_id || null,
      vendor_name: vendor ? (vendor.display_name || vendor.legal_name) : t.vendor_name,
    });

    const prior = await base44.entities.TransactionAllocation.filter({ bank_transaction_id: t.id });
    if (prior.length > 0) {
      await Promise.all(prior.map((a) => base44.entities.TransactionAllocation.delete(a.id)));
    }
    for (const alloc of allocations) {
      await base44.entities.TransactionAllocation.create({
        ...alloc,
        facility_id: toUuidOrNull(alloc.facility_id),
        expense_category_id: toUuidOrNull(alloc.expense_category_id),
        resident_id: toUuidOrNull(alloc.resident_id),
        staff_id: toUuidOrNull(alloc.staff_id),
        bank_transaction_id: t.id,
      });
    }

    const res = await base44.functions.invoke("validateAndCodeTransaction", { bank_transaction_id: t.id });
    const data = res?.data ?? res;
    if (!data?.success) {
      const details = data?.details
        || (Array.isArray(data?.mismatches) && data.mismatches.length > 0
            ? `${data.mismatches[0].facility_name || data.mismatches[0].facility_id} → ${data.mismatches[0].reason}`
            : "");
      return { reason: [data?.error || "validation failed", details].filter(Boolean).join(" — ") };
    }

    await clearCheck(checkMatch.id, t.id, { matchedBy: "expense_coding", stampCheckNumber: checkMatch.check_number }).catch(() => {});
    return { coded: true };
  } catch (err) {
    return { reason: err?.message || "unexpected error" };
  }
}
