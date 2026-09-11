/**
 * Client-side helpers for "split un-attributable expenses by census" —
 * see supabase/migrations/20260911201500_split_expenses_by_census.sql for
 * the server-side source of truth (census_by_facility / split_transaction_by_census).
 *
 * previewCensusSplit() mirrors the SQL rounding math EXACTLY (round-half-up
 * to the cent per home, entire remainder to the single largest home) so the
 * Expense Coding UI can show the real dollar amounts before saving, without
 * writing anything. The actual write always goes through the
 * split_transaction_by_census RPC — this module never writes
 * transaction_allocation rows itself.
 */
import { supabase } from "@/lib/supabaseClient";

/** Round to cents the same way Postgres ROUND(numeric, 2) does (half away from zero). */
function roundCents(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Read-only census lookup for an LLC/month, via the census_by_facility RPC.
 * Returns [] when there is no qualifying data at all (this month or any
 * earlier one) — callers must treat that as "cannot split", never fabricate one.
 */
export async function fetchCensusByFacility(llcId, month) {
  if (!llcId) return [];
  const monthDate = toMonthDateString(month);
  const { data, error } = await supabase.rpc("census_by_facility", {
    p_llc_id: llcId,
    p_month: monthDate,
  });
  if (error) throw new Error(error.message || "Could not load census data");
  return Array.isArray(data) ? data : [];
}

/** Normalize a Date/ISO string/plain "YYYY-MM" to a date the RPC accepts. */
function toMonthDateString(month) {
  if (month instanceof Date) {
    return `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}-01`;
  }
  const s = String(month || "");
  if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
  return s; // already a full date string
}

/**
 * Compute the same per-home split the RPC computes, for a UI preview.
 * Does NOT write anything. Returns { totalResidents, month, rows } where
 * each row is { facility_id, facility_name, resident_count, amount }.
 * `rows` sums to EXACTLY `totalAmount` (rounding remainder on the largest
 * home, ties broken by facility_name ASC — same order as the SQL).
 */
export function computeCensusSplit(census, totalAmount) {
  const rows = (Array.isArray(census) ? census : [])
    .slice()
    .sort((a, b) => {
      const byCount = (b.resident_count || 0) - (a.resident_count || 0);
      if (byCount !== 0) return byCount;
      return String(a.facility_name || "").localeCompare(String(b.facility_name || ""));
    });

  const totalResidents = rows.reduce((s, r) => s + (Number(r.resident_count) || 0), 0);
  if (!rows.length || totalResidents === 0) {
    return { totalResidents: 0, rows: [] };
  }

  const computed = rows.map((r) => ({
    ...r,
    amount: roundCents((totalAmount * (Number(r.resident_count) || 0)) / totalResidents),
  }));

  const roundedSum = computed.reduce((s, r) => s + r.amount, 0);
  const remainder = roundCents(totalAmount - roundedSum);
  if (computed.length && remainder !== 0) {
    computed[0] = { ...computed[0], amount: roundCents(computed[0].amount + remainder) };
  }

  return { totalResidents, rows: computed };
}

/**
 * Full preview: LLC + month + amount -> { totalResidents, rows } (or an
 * explicit "no data" result the caller must show as a block, never a
 * fabricated split). Throws on any RPC error other than "no data".
 */
export async function previewCensusSplit({ llcId, month, totalAmount }) {
  const census = await fetchCensusByFacility(llcId, month);
  if (!census.length) {
    return { ok: false, reason: "No resident census data found for this company — cannot split by census. Code this transaction to a home manually.", rows: [] };
  }
  const { totalResidents, rows } = computeCensusSplit(census, totalAmount);
  return { ok: true, totalResidents, rows };
}

/**
 * Commit the split — calls the split_transaction_by_census RPC, which does
 * the same rounding server-side (source of truth), deletes any prior
 * allocations for the transaction, writes one row per home, and marks the
 * transaction coded.
 */
export async function splitTransactionByCensus({ bankTransactionId, expenseCategoryId, month = null }) {
  const { data, error } = await supabase.rpc("split_transaction_by_census", {
    p_bank_transaction_id: bankTransactionId,
    p_expense_category_id: expenseCategoryId,
    p_month: month ? toMonthDateString(month) : null,
  });
  if (error) throw new Error(error.message || "Could not split transaction by census");
  return data;
}
