/**
 * MasterCare remittance import — write path (Screen 1 of the remittance
 * workflow; Review and Post screens follow in later PRs).
 *
 * Sequence run by "Import & Match":
 *   1. Insert the parsed lines into `mastercare_remittance` with
 *      ON CONFLICT (batch_ref, confirmation_no) DO NOTHING, so re-importing
 *      the same weekly file is a no-op instead of a duplicate.
 *   2. Processed lines get expected_arrival_date = process_date + 5 days.
 *      Scheduled lines are left null (MasterCare has not sent the money yet).
 *   3. Call the existing public.match_mastercare_remittance() RPC.
 *   4. Record the matched lines as promise_to_pay rows with status
 *      'recorded' — payments on record, NOT promises (see below).
 *
 * This module does NOT touch the billing engine, invoice generation, or the
 * MasterCare Outstanding Report — it only reads accounting_invoice /
 * collection_case / payer_alias to attribute the rows it writes.
 *
 * WHAT THESE ROWS ARE. A remittance line is money MasterCare has ALREADY SENT.
 * Nobody committed to anything, so nobody can keep or break it: it is a payment
 * record, not a promise. Every row this module writes therefore carries
 * status 'recorded' — the vocabulary the promise_to_pay_status_check constraint
 * enforces (pending | kept | kept_late | partial | broken | recorded) and the
 * one value `isPromise()` in lib/ptpStatus returns false for. Writing 'pending'
 * here is what produced 232 phantom promises worth $1,188,744 and reported
 * outstanding promises as $1.6M against a real figure of $6,339.
 *
 * MasterCare's own state ('Processed' / 'Scheduled') still never goes into
 * `status`; it lives in `mc_remit_status`.
 */

import { supabase } from "@/lib/supabaseClient";
import { addDaysISO } from "@/lib/mastercareRemittanceParse";

export const REMITTANCE_CREATED_BY = "mastercare_remittance_import";

/**
 * The promise_to_pay.status every remittance-sourced row carries.
 *
 * 'recorded' is the constraint's word for "this is a payment on record, not a
 * commitment". `isPromise()` excludes it, so these rows never reach a promise
 * list, count or report. Shared with mastercareRemittanceReview so the manual
 * path can never drift from the import path.
 */
export const REMITTANCE_PTP_STATUS = "recorded";

// MasterCare pays roughly 5 calendar days after it marks a line Processed.
export const PROCESSED_ARRIVAL_DAYS = 5;

// Supabase caps a single request payload; chunk both writes and `in()` reads.
const CHUNK = 200;

function chunk(arr, size = CHUNK) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** 'IMP-YYYYMMDD' — matches the id shape already in mastercare_remittance. */
export function buildImportBatchId(reportedAt) {
  return `IMP-${String(reportedAt || "").replace(/-/g, "")}`;
}

export function isProcessed(mcStatus) {
  return String(mcStatus || "").toLowerCase().startsWith("processed");
}

/** Expected arrival: Processed -> process_date + 5 days. Scheduled -> null. */
export function expectedArrivalFor(row) {
  if (!isProcessed(row?.mc_status)) return null;
  if (!row?.process_date) return null;
  return addDaysISO(row.process_date, PROCESSED_ARRIVAL_DAYS);
}

/** Parsed row -> mastercare_remittance insert payload. */
export function toRemittanceInsert(row, { reportedAt, sourceFile, importBatchId }) {
  return {
    batch_ref: row.batch_ref,
    confirmation_no: row.confirmation_no,
    invoice_label: row.invoice_label,
    process_date: row.process_date,
    amount: row.amount,
    payment_method: row.payment_method,
    mc_status: row.mc_status,
    expected_arrival_date: expectedArrivalFor(row),
    import_batch_id: importBatchId,
    source_file: sourceFile || null,
    reported_at: reportedAt || null,
  };
}

export function remittanceKey(row) {
  return `${row?.batch_ref || ""}|${row?.confirmation_no || ""}`;
}

/**
 * Pick the collection case a remittance record belongs to.
 *
 * Preference order (per spec): the resident's case whose payer matches the
 * matched invoice's payer exactly, else any of the resident's MasterCare
 * cases, else null. Within each tier, an open case beats a closed one and the
 * most recently opened beats an older one.
 */
export function pickCollectionCaseId(cases, invoice, mcAliasIds) {
  const forResident = (cases || []).filter((c) => c.resident_id === invoice?.resident_id);
  if (forResident.length === 0) return null;

  const rank = (a, b) => {
    const aClosed = a.status === "closed" ? 1 : 0;
    const bClosed = b.status === "closed" ? 1 : 0;
    if (aClosed !== bClosed) return aClosed - bClosed;
    return String(b.opened_at || "").localeCompare(String(a.opened_at || ""));
  };

  const exact = forResident
    .filter((c) => invoice?.payer_alias_id && c.payer_alias_id === invoice.payer_alias_id)
    .sort(rank);
  if (exact.length > 0) return exact[0].id;

  const mc = forResident.filter((c) => c.payer_alias_id && mcAliasIds?.has(c.payer_alias_id)).sort(rank);
  if (mc.length > 0) return mc[0].id;

  return null;
}

/** Guard key for "this promise already exists": invoice + amount + created_by. */
export function promiseGuardKey(invoiceId, amount) {
  return `${invoiceId}|${round2(amount).toFixed(2)}`;
}

/**
 * Build the promise_to_pay rows for the matched remittance lines.
 *
 * Skips a line when: it has no matched invoice, the invoice could not be
 * loaded, or a row for that invoice + amount already exists under
 * created_by = 'mastercare_remittance_import' (either from a previous import
 * or from an earlier line in this same run).
 */
export function buildPromiseRows(remitRows, { invoiceById, cases, mcAliasIds, aliasNameById, existingKeys }) {
  const rows = [];
  const skipped = [];
  const seen = new Set(existingKeys || []);

  for (const r of remitRows || []) {
    if (!r.matched_invoice_id) {
      skipped.push({ remit: r, reason: "no_matched_invoice" });
      continue;
    }
    const invoice = invoiceById?.[r.matched_invoice_id];
    if (!invoice) {
      skipped.push({ remit: r, reason: "invoice_not_found" });
      continue;
    }
    const amount = round2(r.amount);
    const key = promiseGuardKey(invoice.id, amount);
    if (seen.has(key)) {
      skipped.push({ remit: r, reason: "promise_exists" });
      continue;
    }
    seen.add(key);

    rows.push({
      collection_case_id: pickCollectionCaseId(cases, invoice, mcAliasIds),
      resident_id: invoice.resident_id || null,
      payer_alias_id: invoice.payer_alias_id || null,
      payer_name: (invoice.payer_alias_id && aliasNameById?.[invoice.payer_alias_id]) || null,
      llc_id: invoice.llc_id || null,
      invoice_id: invoice.id,
      amount,
      promise_date: r.process_date || null,
      expected_arrival_date: r.expected_arrival_date || null,
      // Always 'recorded' — see the module note. This is money already sent,
      // not a promise. MasterCare's own state goes to mc_remit_status.
      status: REMITTANCE_PTP_STATUS,
      mc_remit_status: r.mc_status ? String(r.mc_status).toLowerCase() : null,
      promise_group_id: `MC-REMIT-${r.batch_ref}`,
      created_by: REMITTANCE_CREATED_BY,
      notes: `Auto-imported from MasterCare remittance (${r.batch_ref} - ${r.confirmation_no}), ${r.mc_status || "unknown status"}`,
    });
  }

  return { rows, skipped };
}

function throwIf(error, what) {
  if (error) throw new Error(`${what}: ${error.message || error}`);
}

/**
 * Run the whole import. `rows` are parse results from
 * mastercareRemittanceParse. Returns the summary the screen renders.
 */
export async function importRemittanceBatch({ rows, reportedAt, sourceFile }) {
  const parsedRows = rows || [];
  if (parsedRows.length === 0) throw new Error("Nothing to import — no valid data rows were parsed.");
  if (!reportedAt) throw new Error("A report date is required.");

  const importBatchId = buildImportBatchId(reportedAt);

  // ── 1 + 2. Insert (on-conflict-do-nothing) with expected arrival dates ────
  let insertedCount = 0;
  for (const part of chunk(parsedRows.map((r) => toRemittanceInsert(r, { reportedAt, sourceFile, importBatchId })))) {
    const { data, error } = await supabase
      .from("mastercare_remittance")
      .upsert(part, { onConflict: "batch_ref,confirmation_no", ignoreDuplicates: true })
      .select("id");
    throwIf(error, "Inserting remittance lines failed");
    insertedCount += (data || []).length;
  }
  const duplicateCount = parsedRows.length - insertedCount;

  // ── 3. Match ─────────────────────────────────────────────────────────────
  const { data: rpcData, error: rpcError } = await supabase.rpc("match_mastercare_remittance");
  throwIf(rpcError, "Matching failed");
  const rpcRow = Array.isArray(rpcData) ? rpcData[0] : rpcData;
  const rpcTotals = {
    matched: Number(rpcRow?.matched) || 0,
    review: Number(rpcRow?.review) || 0,
    unmatched: Number(rpcRow?.unmatched) || 0,
  };

  // ── Re-read THIS file's lines ────────────────────────────────────────────
  // The RPC re-matches the whole table and returns table-wide counts, so the
  // batch-scoped numbers are read back from the rows this file covers. Keyed
  // on (batch_ref, confirmation_no) rather than import_batch_id so a re-import
  // still reports on the rows it skipped as duplicates.
  const fileKeys = new Set(parsedRows.map(remittanceKey));
  const batchRefs = Array.from(new Set(parsedRows.map((r) => r.batch_ref).filter(Boolean)));
  const batchRows = [];
  for (const part of chunk(batchRefs, 50)) {
    const { data, error } = await supabase
      .from("mastercare_remittance")
      .select("id, batch_ref, confirmation_no, invoice_label, process_date, amount, payment_method, mc_status, expected_arrival_date, matched_invoice_id, match_status, match_confidence, match_notes, resident_hint, month_hint")
      .in("batch_ref", part);
    throwIf(error, "Reading back the imported batch failed");
    for (const row of data || []) {
      if (fileKeys.has(remittanceKey(row))) batchRows.push({ ...row, amount: Number(row.amount) || 0 });
    }
  }

  // ── 4. Promises for the matched lines ────────────────────────────────────
  const matchedRows = batchRows.filter((r) => r.matched_invoice_id);
  const invoiceIds = Array.from(new Set(matchedRows.map((r) => r.matched_invoice_id)));

  const invoiceById = {};
  for (const part of chunk(invoiceIds)) {
    const { data, error } = await supabase
      .from("accounting_invoice")
      .select("id, number, resident_id, payer_alias_id, llc_id, facility_id, period_start, total, balance, status")
      .in("id", part);
    throwIf(error, "Loading matched invoices failed");
    for (const inv of data || []) invoiceById[inv.id] = inv;
  }

  const residentIds = Array.from(
    new Set(Object.values(invoiceById).map((i) => i.resident_id).filter(Boolean))
  );
  const cases = [];
  for (const part of chunk(residentIds)) {
    const { data, error } = await supabase
      .from("collection_case")
      .select("id, resident_id, payer_alias_id, status, opened_at")
      .in("resident_id", part);
    throwIf(error, "Loading collection cases failed");
    cases.push(...(data || []));
  }

  const { data: aliases, error: aliasError } = await supabase.from("payer_alias").select("id, alias");
  throwIf(aliasError, "Loading payer aliases failed");
  const aliasNameById = Object.fromEntries((aliases || []).map((a) => [a.id, a.alias]));
  const mcAliasIds = new Set(
    (aliases || []).filter((a) => String(a.alias || "").toLowerCase().includes("mastercare")).map((a) => a.id)
  );

  const existingKeys = new Set();
  for (const part of chunk(invoiceIds)) {
    const { data, error } = await supabase
      .from("promise_to_pay")
      .select("invoice_id, amount")
      .eq("created_by", REMITTANCE_CREATED_BY)
      .in("invoice_id", part);
    throwIf(error, "Checking existing promises failed");
    for (const p of data || []) existingKeys.add(promiseGuardKey(p.invoice_id, p.amount));
  }

  const { rows: promiseRows, skipped: promiseSkipped } = buildPromiseRows(matchedRows, {
    invoiceById,
    cases,
    mcAliasIds,
    aliasNameById,
    existingKeys,
  });

  let promisesCreated = 0;
  for (const part of chunk(promiseRows)) {
    const { data, error } = await supabase.from("promise_to_pay").insert(part).select("id");
    throwIf(error, "Creating promises to pay failed");
    promisesCreated += (data || []).length;
  }

  // ── Summary ──────────────────────────────────────────────────────────────
  const byStatus = (status) => batchRows.filter((r) => r.match_status === status);
  const total = (list) => round2(list.reduce((s, r) => s + (Number(r.amount) || 0), 0));

  const auto = byStatus("auto");
  const review = byStatus("review");
  const unmatched = byStatus("unmatched");
  const manual = byStatus("manual");

  return {
    importBatchId,
    reportedAt,
    sourceFile: sourceFile || null,
    parsedCount: parsedRows.length,
    insertedCount,
    duplicateCount,
    parsedTotal: round2(parsedRows.reduce((s, r) => s + (Number(r.amount) || 0), 0)),
    rpcTotals,
    batch: {
      rows: batchRows,
      autoCount: auto.length,
      reviewCount: review.length,
      unmatchedCount: unmatched.length,
      manualCount: manual.length,
      autoTotal: total(auto),
      reviewTotal: total(review),
      unmatchedTotal: total(unmatched),
      manualTotal: total(manual),
      total: total(batchRows),
    },
    invoiceById,
    promises: {
      created: promisesCreated,
      skippedExisting: promiseSkipped.filter((s) => s.reason === "promise_exists").length,
      skippedNoInvoice: promiseSkipped.filter((s) => s.reason !== "promise_exists").length,
      noCaseLink: promiseRows.filter((r) => !r.collection_case_id).length,
      total: round2(promiseRows.reduce((s, r) => s + (Number(r.amount) || 0), 0)),
    },
  };
}
