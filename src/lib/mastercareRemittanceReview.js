/**
 * MasterCare remittance review — Screen 2 of the remittance workflow.
 *
 * Screen 1 (Import) inserts the weekly file and runs
 * match_mastercare_remittance(), which leaves three kinds of leftovers:
 *   - match_status 'review'     — matched, but more than one candidate fit
 *   - match_status 'unmatched'  — nothing matched on name + amount + month
 *   - match_status 'none'       — a human already decided this line gets no
 *                                 record (dismissed or parked, here)
 *
 * This module owns the read + write path for resolving those lines. It does
 * NOT touch the billing engine, invoice generation, or the MasterCare
 * Outstanding Report — it reads accounting_invoice / collection_case /
 * payer_alias only to attribute the rows it writes, exactly the way the
 * import does.
 *
 * Confirming a match records money MasterCare has ALREADY SENT. That is not a
 * promise anybody made, so the promise_to_pay row carries
 * REMITTANCE_PTP_STATUS ('recorded') — the same status the import writes, from
 * the same constant, so the two paths cannot drift. `isPromise()` in
 * lib/ptpStatus returns false for it, which keeps these rows out of every
 * promise list, count and report. MasterCare's own state ('Processed' /
 * 'Scheduled') still lives in `mc_remit_status`, never in `status`.
 */

import { supabase } from "@/lib/supabaseClient";
import {
  REMITTANCE_CREATED_BY,
  REMITTANCE_PTP_STATUS,
  pickCollectionCaseId,
  promiseGuardKey,
} from "@/lib/mastercareRemittanceImport";

/** Statuses a line can be in while it still needs a human decision. */
export const NEEDS_ATTENTION_STATUSES = ["review", "unmatched", "none"];

/**
 * Everything the review screen loads for a batch. 'manual' rows are pulled in
 * too: they are the lines a human already resolved by picking an invoice, and
 * without them the "X of Y resolved" denominator would shrink every time
 * somebody resolved a line.
 */
export const REVIEW_SCOPE_STATUSES = [...NEEDS_ATTENTION_STATUSES, "manual"];

/** Reasons offered by the "already paid / duplicate" action. */
export const DISMISS_REASONS = [
  "Already paid",
  "Duplicate payment",
  "Belongs to closed invoice",
  "Other",
];

export const PARKED_NOTE = "unidentified — parked";

export const REMITTANCE_SELECT =
  "id, batch_ref, confirmation_no, invoice_label, resident_hint, month_hint, process_date, " +
  "expected_arrival_date, amount, payment_method, mc_status, matched_invoice_id, match_status, " +
  "match_confidence, match_notes, import_batch_id, reported_at";

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function throwIf(error, what) {
  if (error) throw new Error(`${what}: ${error.message || error}`);
}

/**
 * True when MasterCare sent nothing usable to identify the resident — the
 * label is literally "N/A …", or the matcher could not derive a hint at all.
 * These lines can never be auto-matched, so they get their own tab.
 */
export function isUnidentified(line) {
  const label = String(line?.invoice_label || "");
  if (/^n\/a/i.test(label.trim())) return true;
  return line?.resident_hint == null;
}

/**
 * True when a human has already dealt with the line.
 *
 * 'manual' means an invoice was picked and confirmed. 'none' means dismissed
 * or parked — but only counts as resolved once it carries the note the
 * dismiss/park actions write, so a 'none' row that arrived some other way
 * still shows up as work to do.
 */
export function isResolved(line) {
  if (line?.match_status === "manual") return true;
  return line?.match_status === "none" && !!String(line?.match_notes || "").trim();
}

/**
 * Which tab a line belongs to. The three buckets partition the unresolved
 * lines: a line with no usable name goes to 'unidentified' even though its
 * match_status is 'unmatched', so it is never listed twice.
 */
export function bucketOf(line) {
  if (isResolved(line)) return "resolved";
  if (isUnidentified(line)) return "unidentified";
  if (line?.match_status === "review") return "review";
  return "unmatched";
}

export function groupReviewLines(lines) {
  const groups = { review: [], unmatched: [], unidentified: [], resolved: [] };
  for (const line of lines || []) groups[bucketOf(line)].push(line);
  return groups;
}

/** Free-text search over the resident label, the amount, and the confirmation #. */
export function matchesSearch(line, term) {
  const q = String(term || "").trim().toLowerCase();
  if (!q) return true;
  const amount = String(round2(line?.amount).toFixed(2));
  const haystack = [
    line?.invoice_label,
    line?.resident_hint,
    line?.confirmation_no,
    line?.batch_ref,
    amount,
    // "3,040.50" should find the same line as "3040.50".
    amount.replace(/\B(?=(\d{3})+(?!\d))/g, ","),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

/**
 * Header numbers. `unresolvedTotal` is the money still awaiting a decision;
 * `resolvedTotal` is what has been decided (matched or dismissed) so far.
 */
export function summarizeReviewLines(lines) {
  const all = lines || [];
  const resolved = all.filter(isResolved);
  const unresolved = all.filter((l) => !isResolved(l));
  const sum = (list) => round2(list.reduce((s, l) => s + (Number(l.amount) || 0), 0));
  return {
    total: all.length,
    resolvedCount: resolved.length,
    unresolvedCount: unresolved.length,
    resolvedTotal: sum(resolved),
    unresolvedTotal: sum(unresolved),
    grandTotal: sum(all),
  };
}

// ── Update payloads ────────────────────────────────────────────────────────

export function buildManualMatchUpdate({ invoiceId, userLabel }) {
  return {
    matched_invoice_id: invoiceId,
    match_status: "manual",
    match_confidence: "high",
    match_notes: `manually matched by ${userLabel || "unknown user"}`,
  };
}

/**
 * "Already paid / duplicate". Writes nothing to promise_to_pay.
 *
 * matched_invoice_id is deliberately left alone: match_status 'none' is the
 * gate downstream, and keeping the invoice the matcher had guessed preserves
 * why the operator called it a duplicate.
 */
export function buildDismissUpdate({ reason, userLabel }) {
  return {
    match_status: "none",
    match_notes: `${reason || "Other"} — ${userLabel || "unknown user"}`,
  };
}

export function buildParkUpdate() {
  return { match_status: "none", match_notes: PARKED_NOTE };
}

/**
 * The promise_to_pay row for a manually matched line — same shape and same
 * 'recorded' status the import writes, with notes that say a human picked it.
 */
export function buildManualPromiseRow({ line, invoice, cases, mcAliasIds, aliasNameById }) {
  return {
    collection_case_id: pickCollectionCaseId(cases, invoice, mcAliasIds),
    resident_id: invoice.resident_id || null,
    payer_alias_id: invoice.payer_alias_id || null,
    payer_name: (invoice.payer_alias_id && aliasNameById?.[invoice.payer_alias_id]) || null,
    llc_id: invoice.llc_id || null,
    invoice_id: invoice.id,
    amount: round2(line.amount),
    promise_date: line.process_date || null,
    expected_arrival_date: line.expected_arrival_date || null,
    // Always 'recorded' — see the module note. Confirming a match records a
    // payment that already left MasterCare; it promises nothing.
    status: REMITTANCE_PTP_STATUS,
    mc_remit_status: line.mc_status ? String(line.mc_status).toLowerCase() : null,
    promise_group_id: `MC-REMIT-${line.batch_ref}`,
    created_by: REMITTANCE_CREATED_BY,
    notes: `Manually matched from MasterCare remittance (${line.batch_ref} - ${line.confirmation_no}), ${line.mc_status || "unknown status"}`,
  };
}

// ── Reads ──────────────────────────────────────────────────────────────────

/**
 * The import batches on record, newest reported_at first.
 *
 * PostgREST has no GROUP BY, so this reads the batch columns and folds them
 * client-side. Bounded at 5000 rows — well past the size of a year of weekly
 * files, and the fold is over two short text columns.
 */
export async function fetchRemittanceBatches() {
  const { data, error } = await supabase
    .from("mastercare_remittance")
    .select("import_batch_id, reported_at")
    .order("reported_at", { ascending: false, nullsFirst: false })
    .limit(5000);
  throwIf(error, "Loading remittance batches failed");

  const byId = new Map();
  for (const row of data || []) {
    const id = row.import_batch_id || "(no batch id)";
    const existing = byId.get(id);
    if (existing) existing.lineCount += 1;
    else byId.set(id, { importBatchId: id, reportedAt: row.reported_at || null, lineCount: 1 });
  }
  return Array.from(byId.values()).sort((a, b) =>
    String(b.reportedAt || "").localeCompare(String(a.reportedAt || ""))
  );
}

/** Every line in scope for review, for one batch or (importBatchId null) all. */
export async function fetchReviewLines(importBatchId) {
  let query = supabase
    .from("mastercare_remittance")
    .select(REMITTANCE_SELECT)
    .in("match_status", REVIEW_SCOPE_STATUSES);
  if (importBatchId) query = query.eq("import_batch_id", importBatchId);

  const { data, error } = await query
    .order("match_status", { ascending: true })
    .order("invoice_label", { ascending: true })
    .limit(2000);
  throwIf(error, "Loading remittance lines failed");
  return (data || []).map((r) => ({ ...r, amount: Number(r.amount) || 0 }));
}

/** Ranked candidate invoices for one line, straight from the existing RPC. */
export async function fetchMatchCandidates(remitId) {
  const { data, error } = await supabase.rpc("get_remittance_match_candidates", {
    p_remit_id: remitId,
  });
  throwIf(error, "Loading match candidates failed");
  return (data || []).map((c) => ({
    ...c,
    invoice_total: Number(c.invoice_total) || 0,
    invoice_balance: Number(c.invoice_balance) || 0,
  }));
}

/** Read one line back after a write so the row can re-render from the truth. */
export async function fetchRemittanceLine(id) {
  const { data, error } = await supabase
    .from("mastercare_remittance")
    .select(REMITTANCE_SELECT)
    .eq("id", id)
    .maybeSingle();
  throwIf(error, "Re-reading the remittance line failed");
  return data ? { ...data, amount: Number(data.amount) || 0 } : null;
}

// ── Writes ─────────────────────────────────────────────────────────────────

/**
 * Confirm a manually picked invoice for one remittance line.
 *
 * Order is deliberate: the promise_to_pay row is written BEFORE the remittance
 * row is flipped to 'manual'. If the second write fails the line stays in the
 * review queue and a retry is safe — the duplicate guard (invoice + amount +
 * created_by) makes the insert a no-op the second time. The reverse order
 * would strand a 'manual' line with no record and no way back into the
 * queue.
 *
 * Returns { line, promiseCreated, skipReason, caseLinked }.
 */
export async function confirmManualMatch({ line, invoiceId, userLabel }) {
  if (!line?.id) throw new Error("No remittance line to update.");
  if (!invoiceId) throw new Error("Pick an invoice first.");

  const { data: invoice, error: invoiceError } = await supabase
    .from("accounting_invoice")
    .select("id, number, resident_id, payer_alias_id, llc_id, facility_id, period_start, total, balance, status")
    .eq("id", invoiceId)
    .maybeSingle();
  throwIf(invoiceError, "Loading the chosen invoice failed");
  if (!invoice) throw new Error("That invoice could not be loaded — refresh and try again.");

  const amount = round2(line.amount);

  // Duplicate guard: has the import (or an earlier manual match) already
  // recorded this invoice for this amount?
  const { data: existing, error: existingError } = await supabase
    .from("promise_to_pay")
    .select("invoice_id, amount")
    .eq("created_by", REMITTANCE_CREATED_BY)
    .eq("invoice_id", invoice.id);
  throwIf(existingError, "Checking existing promises failed");
  const alreadyPromised = (existing || []).some(
    (p) => promiseGuardKey(p.invoice_id, p.amount) === promiseGuardKey(invoice.id, amount)
  );

  let promiseRow = null;
  let promiseCreated = false;

  if (!alreadyPromised) {
    // No resident on the invoice means there is no case to hang the record
    // on; pickCollectionCaseId returns null for an empty list anyway, so skip
    // the round-trip rather than querying for a resident_id of null.
    const casesPromise = invoice.resident_id
      ? supabase
          .from("collection_case")
          .select("id, resident_id, payer_alias_id, status, opened_at")
          .eq("resident_id", invoice.resident_id)
      : Promise.resolve({ data: [], error: null });

    const [{ data: cases, error: casesError }, { data: aliases, error: aliasError }] = await Promise.all([
      casesPromise,
      supabase.from("payer_alias").select("id, alias"),
    ]);
    throwIf(casesError, "Loading collection cases failed");
    throwIf(aliasError, "Loading payer aliases failed");

    const aliasNameById = Object.fromEntries((aliases || []).map((a) => [a.id, a.alias]));
    const mcAliasIds = new Set(
      (aliases || [])
        .filter((a) => String(a.alias || "").toLowerCase().includes("mastercare"))
        .map((a) => a.id)
    );

    promiseRow = buildManualPromiseRow({
      line,
      invoice,
      cases: cases || [],
      mcAliasIds,
      aliasNameById,
    });

    const { error: insertError } = await supabase.from("promise_to_pay").insert(promiseRow);
    throwIf(insertError, "Recording the remittance payment failed");
    promiseCreated = true;
  }

  const { error: updateError } = await supabase
    .from("mastercare_remittance")
    .update(buildManualMatchUpdate({ invoiceId: invoice.id, userLabel }))
    .eq("id", line.id);
  throwIf(updateError, "Updating the remittance line failed");

  return {
    line: await fetchRemittanceLine(line.id),
    invoice,
    promiseCreated,
    skipReason: alreadyPromised ? "promise_exists" : null,
    caseLinked: promiseCreated ? !!promiseRow?.collection_case_id : null,
  };
}

/** "Already paid / duplicate" — resolves the line, records nothing. */
export async function dismissRemittanceLine({ line, reason, userLabel }) {
  if (!line?.id) throw new Error("No remittance line to update.");
  const { error } = await supabase
    .from("mastercare_remittance")
    .update(buildDismissUpdate({ reason, userLabel }))
    .eq("id", line.id);
  throwIf(error, "Updating the remittance line failed");
  return { line: await fetchRemittanceLine(line.id) };
}

/** "Can't identify — park" — resolves the line, records nothing. */
export async function parkRemittanceLine({ line }) {
  if (!line?.id) throw new Error("No remittance line to update.");
  const { error } = await supabase
    .from("mastercare_remittance")
    .update(buildParkUpdate())
    .eq("id", line.id);
  throwIf(error, "Updating the remittance line failed");
  return { line: await fetchRemittanceLine(line.id) };
}
