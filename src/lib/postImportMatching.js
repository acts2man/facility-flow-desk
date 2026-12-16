// Post-import matching (vendor rules + payee auto-match), run in SMALL CHUNKS
// on an EXPLICIT list of bank_transaction ids — never as a whole-table sweep.
//
// Why this exists (2026-10-31): the Import Bank Transactions screen used to
// call both RPCs with NO ids. With no ids, run_payee_auto_match scans every
// pending, payee-less debit in the company (up to 5,000; 2,693 that day) and
// runs find_payee_matches once per row (~8 ms each), all inside ONE request.
// The `authenticated` role has statement_timeout = 8s, so after the bulk
// imports a 486-row Love and Serenity import failed with "canceling statement
// due to statement timeout" — and because the RPC is one statement, NOTHING
// from that scan was applied.
//
// Both RPCs already accept an id list (p_bank_transaction_ids /
// p_transaction_ids) and filter on it, so the fix is client-side only: pass
// just the rows in question, CHUNK_SIZE at a time. Each chunk is its own
// request (its own 8 s budget, ~1 s of work), and one failed chunk doesn't
// undo the others. No database change.

import { base44 } from "@/api/base44Client";
import { applyVendorRules } from "@/lib/vendorRules";
import { filterAllColumns } from "@/lib/paginatedFetch";

/** Rows per RPC call. ~8 ms/row measured for find_payee_matches → ~1 s. */
export const CHUNK_SIZE = 100;

/** Split `list` into arrays of at most `size`. */
export function chunk(list, size = CHUNK_SIZE) {
  const out = [];
  const arr = Array.isArray(list) ? list : [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Resolve the import_batch_id values returned by importBankTransaction
 * (ingest_bank_transactions mints a fresh batch id per call, and the import
 * screen calls it once per row) to the bank_transaction ids just created.
 * Read-only; ids only.
 */
export async function idsForImportBatches(batchIds) {
  const unique = Array.from(new Set((batchIds || []).filter(Boolean)));
  const ids = [];
  for (const part of chunk(unique)) {
    const rows = await filterAllColumns("BankTransaction", "id", { import_batch_id: { $in: part } });
    rows.forEach((r) => ids.push(r.id));
  }
  return ids;
}

/**
 * The rows run_payee_auto_match's scan would consider, narrowed to ONE LLC:
 * pending_coding debits with no payee yet (same predicate as the RPC's scan;
 * direction is NOT NULL, so its "direction IS NULL AND amount < 0" arm never
 * applies). Read-only; ids only.
 */
export async function eligiblePayeeMatchIdsForLlc(llcId) {
  if (!llcId) return [];
  const rows = await filterAllColumns(
    "BankTransaction",
    "id",
    { status: "pending_coding", direction: "debit", payee_vendor_id: null, llc_id: llcId },
    "-transaction_date",
  );
  return rows.map((r) => r.id);
}

/** Merge one run_payee_auto_match scan result into the running total. */
export function mergePayeeResult(total, part) {
  const p = part || {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    scanned: total.scanned + n(p.scanned),
    confident: total.confident + n(p.by_state?.confident),
    needsReview: total.needsReview + n(p.by_state?.needs_review),
    unmatched: total.unmatched + n(p.by_state?.unmatched),
    excluded: total.excluded + n(p.excluded?.total),
    committed: total.committed.concat(Array.isArray(p.committed) ? p.committed : []),
    partialFailures: total.partialFailures.concat(Array.isArray(p.partial_failures) ? p.partial_failures : []),
  };
}

export const EMPTY_PAYEE_TOTAL = Object.freeze({
  scanned: 0, confident: 0, needsReview: 0, unmatched: 0, excluded: 0, committed: [], partialFailures: [],
});

/**
 * Run run_payee_auto_match (REAL run: dry_run=false, confident matches only —
 * the RPC never auto-applies needs_review rows) over `ids`, CHUNK_SIZE at a
 * time. Never sends an empty/null id list (that would be the whole-table
 * sweep). Returns the merged counts plus per-chunk errors; a failed chunk is
 * recorded and the rest still run.
 */
export async function runPayeeAutoMatchChunked(ids, { onProgress } = {}) {
  const parts = chunk(ids);
  let total = { ...EMPTY_PAYEE_TOTAL };
  const chunkErrors = [];
  for (let i = 0; i < parts.length; i++) {
    try {
      const res = await base44.functions.invoke("runPayeeAutoMatch", {
        dry_run: false,
        bank_transaction_ids: parts[i],
      });
      const data = res?.data ?? res;
      if (data?.error) chunkErrors.push({ chunk: i + 1, rows: parts[i].length, error: String(data.error) });
      else total = mergePayeeResult(total, data);
    } catch (err) {
      chunkErrors.push({ chunk: i + 1, rows: parts[i].length, error: err?.message || "Unknown error" });
    }
    onProgress?.({ done: i + 1, of: parts.length });
  }
  return { ...total, chunks: parts.length, chunkErrors };
}

/**
 * Run apply_vendor_rules (REAL run) over `ids`, CHUNK_SIZE at a time. Same
 * never-empty and keep-going rules as above. Counts are summed.
 */
export async function applyVendorRulesChunked(ids) {
  const parts = chunk(ids);
  const total = { dryRun: false, examined: 0, vendorFilled: 0, fullyCoded: 0, needsFacility: 0, ranAt: null };
  const chunkErrors = [];
  for (let i = 0; i < parts.length; i++) {
    try {
      const r = await applyVendorRules({ transactionIds: parts[i], dryRun: false });
      total.examined += r.examined;
      total.vendorFilled += r.vendorFilled;
      total.fullyCoded += r.fullyCoded;
      total.needsFacility += r.needsFacility;
      total.ranAt = r.ranAt || total.ranAt;
    } catch (err) {
      chunkErrors.push({ chunk: i + 1, rows: parts[i].length, error: err?.message || "Unknown error" });
    }
  }
  return { ...total, chunks: parts.length, chunkErrors };
}

/**
 * Plain-words reason for each error code run_payee_auto_match puts in
 * partial_failures[].error (the SQLERRM of the per-row RAISE). Codes not listed
 * here are shown as "failed: <code>" so a new code is never hidden behind a
 * wrong message.
 */
export const PAYEE_FAILURE_LABELS = Object.freeze({
  intercompany_vendor_blocked: "blocked: intercompany vendor",
  transaction_already_matched_or_missing: "already matched elsewhere",
  register_entry_raced: "check-register entry already matched",
  disbursement_entry_raced: "caregiver payout already matched",
});

export function payeeFailureLabel(code) {
  const c = String(code || "").trim();
  if (!c) return "failed: no reason given";
  return PAYEE_FAILURE_LABELS[c] || `failed: ${c}`;
}

/**
 * Count partial_failures by reason, largest first:
 * [{ code, label, count }]. Pure; reads only `error`.
 */
export function summarizePayeeFailures(partialFailures) {
  const counts = new Map();
  for (const f of Array.isArray(partialFailures) ? partialFailures : []) {
    const code = String(f?.error || "").trim();
    counts.set(code, (counts.get(code) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([code, count]) => ({ code, label: payeeFailureLabel(code), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** "41 matches could not be applied: 41 blocked: intercompany vendor." */
export function describePayeeFailures(partialFailures) {
  const groups = summarizePayeeFailures(partialFailures);
  const total = groups.reduce((s, g) => s + g.count, 0);
  if (!total) return "";
  const parts = groups.map((g) => `${g.count} ${g.label}`).join("; ");
  return `${total} match${total === 1 ? "" : "es"} could not be applied: ${parts}.`;
}

/** One-line summary of a chunked payee run for toasts / the result screen. */
export function describePayeeRun(run) {
  if (!run) return "";
  const matched = run.committed?.length || 0;
  const bits = [
    `${matched} payee${matched === 1 ? "" : "s"} auto-matched by check #/ACH tail`,
    `${run.needsReview || 0} need review`,
    `${run.scanned || 0} checked`,
  ];
  if (run.chunkErrors?.length) {
    const rows = run.chunkErrors.reduce((s, e) => s + (e.rows || 0), 0);
    bits.push(`${run.chunkErrors.length} of ${run.chunks} batch${run.chunks === 1 ? "" : "es"} failed (${rows} rows not checked): ${run.chunkErrors[0].error}`);
  }
  return bits.join(", ");
}
