/**
 * Expense Coding queue grouping — Section A (vendor-rule suggested) and
 * Section B (checks with a known payee in check_register).
 *
 * These helpers only CLASSIFY rows for display; the actual coding writes
 * happen through the exact same call sequence CodingModal / BulkCodeBar
 * already use (BankTransaction.update -> delete/create TransactionAllocation
 * -> validateAndCodeTransaction), so "Accept all" never reimplements the
 * coding/validation logic — it only orchestrates those same calls per row.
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
 * Classify a transaction into 'A' (vendor-rule match), 'B' (known check
 * payee), or 'C' (needs review). `llcKeyForRow` mirrors ExpenseCoding.jsx's
 * own resolver (row llc_id, falling back to its bank account's llc_id).
 */
export function classifyPendingRow(t, { vendorRules, checkRegisterIndex, llcKeyForRow }) {
  const ruleMatch = matchVendorRuleForTransaction(vendorRules, t);
  if (ruleMatch) return { section: "A", ruleMatch };

  const checkNumber = trim(t?.check_number);
  if (checkNumber) {
    const llcKey = llcKeyForRow(t);
    const checkMatch = llcKey ? checkRegisterIndex.get(`${llcKey}|${checkNumber}`) : null;
    if (checkMatch) return { section: "B", checkMatch };
  }
  return { section: "C" };
}

/**
 * Code ONE transaction from its matched vendor rule — same write sequence as
 * BulkCodeBar's rule-suggested path: BankTransaction.update (vendor fields),
 * delete-then-create the single allocation, then validateAndCodeTransaction.
 */
export async function codeTransactionFromVendorRule(t, ruleMatch, { vendors, staff, facilities, llcKeyForRow, categories }) {
  try {
    if (t.reconciled) return { reason: "reconciled — cannot modify" };
    if (!ruleMatch?.category_id) return { reason: "rule has no category" };
    if (isGiftCard1099CategoryId(categories, ruleMatch.category_id)) {
      return { reason: "1099 gift-card category — code individually to assign the worker" };
    }

    const resolvedTx = { ...t, llc_id: llcKeyForRow(t) };
    const { autoFacilityId } = facilityOptionsForTransaction(facilities, resolvedTx);
    const facilityId = ruleMatch.facility_id || autoFacilityId;
    if (!facilityId) return { reason: "needs manual facility (LLC has multiple facilities)" };

    const { vendor, staffId } = resolveRuleVendorLink(ruleMatch.vendor_id, vendors, staff);
    if (ruleMatch.vendor_id || vendor) {
      await base44.entities.BankTransaction.update(t.id, {
        payee_vendor_id: ruleMatch.vendor_id || null,
        vendor_name: vendor ? (vendor.display_name || vendor.legal_name || t.vendor_name) : t.vendor_name,
      });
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
 */
export async function codeTransactionFromCheckRegister(t, checkMatch, { facilities, llcKeyForRow, vendorById }) {
  try {
    if (t.reconciled) return { reason: "reconciled — cannot modify" };

    const resolvedTx = { ...t, llc_id: llcKeyForRow(t) };
    const { autoFacilityId } = facilityOptionsForTransaction(facilities, resolvedTx);
    const defaultFacilityId = autoFacilityId || t.facility_id || "";
    const txAmount = Math.abs(t.amount || 0);

    const allocations = Array.isArray(checkMatch.allocations) && checkMatch.allocations.length > 0
      ? checkMatch.allocations.map((a) => ({
          facility_id: a.facility_id || defaultFacilityId || "",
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

    if (allocations.some((a) => !a.facility_id)) {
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
