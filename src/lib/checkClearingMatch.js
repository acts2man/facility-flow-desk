/**
 * Check-clearing match path.
 *
 * Outstanding checks are forward-recorded in `check_register` (status
 * 'outstanding') the moment they're written. When the bank CSV is later
 * imported, each cleared check shows up as a `bank_transaction` DEBIT carrying a
 * `check_number`. This module finds those pairs and, on explicit confirm, flips
 * the register entry to 'cleared' — a STATUS-ONLY link.
 *
 * Since PR 4 (pre-coded checks), clearing a check that carries STORED coding
 * (`check_register.allocations`, captured up front in PRs 2/3) also REPLAYS that
 * coding onto the matched bank row: it creates the transaction_allocation rows
 * and runs the SAME `validateAndCodeTransaction` path manual Expense Coding uses,
 * so the bank row flows into the P&L with no second manual coding step. Payments
 * and refunds go through the one normal RPC — a refund coded to category 970
 * passes via the RPC's `allow_refund_coding` escape, so there is no refund
 * special-case here. The replay is best-effort and NON-DESTRUCTIVE: any failure
 * leaves the check 'cleared' and is reported, never rolled back. A LEGACY check
 * with no stored coding clears status-only, exactly as before. Clearing itself
 * still never sets `bank_transaction.reconciled`, so it stays separate from
 * reconciling (statement tie-out).
 *
 * This replaces the dead Base44 `runPayeeAutoMatch` check path (the engine was
 * retired — `base44.functions.invoke('runPayeeAutoMatch')` throws "no RPC
 * route"). Everything here runs CLIENT-SIDE through the entities adapter,
 * mirroring src/lib/cardReceiptMatch.js — no Postgres RPC.
 *
 * Suggest-then-confirm only: this module never auto-clears. Ambiguous matches
 * (one debit matching two outstanding checks, or vice versa) are flagged
 * 'ambiguous' and require an explicit human pick.
 */

import { base44 } from "@/api/base44Client";

/**
 * Date window (days) for pairing a null-check# bank debit to an outstanding
 * check. Checks can clear a few days before or after their written date, so we
 * accept either direction. Tune here — it's the single knob for the null-check#
 * candidate search (findNullCheckCandidates).
 */
const NULL_CHECK_DATE_WINDOW_DAYS = 30;

/** Absolute amount rounded to cents — the only safe way to compare money here. */
function amountKey(n) {
  return Math.abs(Number(n) || 0).toFixed(2);
}

/** Days between two YYYY-MM-DD dates, absolute. Returns Infinity if unparseable. */
function daysApart(a, b) {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return Infinity;
  return Math.abs(ta - tb) / 86400000;
}

/**
 * Signed days from `earlier` to `later` (later - earlier). Positive means
 * `earlier` really is before `later`. NaN if either date is unparseable.
 * Used to enforce "the check was written BEFORE the bank cleared it".
 */
function daysFrom(earlier, later) {
  const te = Date.parse(earlier);
  const tl = Date.parse(later);
  if (Number.isNaN(te) || Number.isNaN(tl)) return NaN;
  return (tl - te) / 86400000;
}

/**
 * Window (days) for matching a bank CHECK debit to an outstanding register
 * check during Expense Coding. A check clears AFTER it's written, so we only
 * accept register entries whose check_date is 0–REGISTER_MATCH_WINDOW_DAYS days
 * BEFORE the bank transaction date. Single knob for findRegisterMatchesForTransaction.
 */
export const REGISTER_MATCH_WINDOW_DAYS = 45;

/**
 * Outflow guard — copied VERBATIM from cardReceiptMatch.js:126.
 *
 * bank_transaction stores outflows as POSITIVE amounts with direction='debit'
 * (and some legacy rows as negative with no direction). A sign-only test
 * therefore silently skips every real positive-with-direction debit and matches
 * NOTHING. Honor direction first, fall back to the sign.
 */
function isOutflow(txn) {
  return txn?.direction === "debit" || Number(txn?.amount) < 0;
}

function trimStr(v) {
  return v == null ? "" : String(v).trim();
}

/** Coerce an empty/blank optional UUID to NULL (never ""), mirroring ExpenseCoding. */
function toUuidOrNull(v) {
  return v == null || String(v).trim() === "" ? null : v;
}

/**
 * Find outstanding checks that match a cleared bank debit.
 *
 * Reads (all best-effort — a read failure yields an empty list, never throws):
 *   - check_register where status='outstanding' AND matched_bank_transaction_id IS NULL
 *   - bank_transaction rows carrying a check_number ($exists keeps the set small)
 *   - check_register rows that already carry a matched_bank_transaction_id
 *     (to exclude debits already linked to some other/cleared check)
 *
 * Join in JS on: bank_account_id, check_number (trimmed), and abs(amount) to
 * cents. Confidence is 'exact' ONLY for a clean one-to-one pair; any debit that
 * matches >1 outstanding check (or any check that matches >1 debit) is flagged
 * 'ambiguous' on every pair it touches and must be picked by a human.
 *
 * @returns {Promise<Array<{check_register_entry: object, bank_transaction: object, confidence: 'exact'|'ambiguous'}>>}
 */
export async function findCheckClearingMatches() {
  const entries = await base44.entities.CheckRegister
    .filter({ status: "outstanding", matched_bank_transaction_id: null }, "-check_date", 5000)
    .catch(() => []);
  if (!entries.length) return [];

  const [checkRows, linkedRows] = await Promise.all([
    base44.entities.BankTransaction
      .filter({ check_number: { $exists: true } }, "-transaction_date", 5000)
      .catch(() => []),
    base44.entities.CheckRegister
      .filter({ matched_bank_transaction_id: { $exists: true } }, "-check_date", 5000)
      .catch(() => []),
  ]);

  // Debits a previously-cleared (or otherwise linked) check already claimed are
  // off the table — one bank row can clear at most one check.
  const linkedTxnIds = new Set(
    (linkedRows || []).map((r) => r.matched_bank_transaction_id).filter(Boolean),
  );

  const debits = (checkRows || []).filter(
    (bt) => bt && trimStr(bt.check_number) !== "" && isOutflow(bt) && !linkedTxnIds.has(bt.id),
  );

  // Index debits by their composite match key for an O(n) join.
  const debitsByKey = new Map();
  for (const bt of debits) {
    const key = `${bt.bank_account_id}|${trimStr(bt.check_number)}|${amountKey(bt.amount)}`;
    if (!debitsByKey.has(key)) debitsByKey.set(key, []);
    debitsByKey.get(key).push(bt);
  }

  // Build every candidate pair, tracking how many pairs each side participates
  // in so we can mark collisions on BOTH directions of ambiguity.
  const pairs = [];
  const entryPairCount = new Map(); // entry.id -> # of debits it matched
  const txnPairCount = new Map(); // bt.id   -> # of entries that matched it

  for (const entry of entries) {
    const key = `${entry.bank_account_id}|${trimStr(entry.check_number)}|${amountKey(entry.amount)}`;
    const hits = debitsByKey.get(key);
    if (!hits || !hits.length) continue;
    for (const bt of hits) {
      pairs.push({ entry, bt });
      entryPairCount.set(entry.id, (entryPairCount.get(entry.id) || 0) + 1);
      txnPairCount.set(bt.id, (txnPairCount.get(bt.id) || 0) + 1);
    }
  }

  return pairs.map(({ entry, bt }) => ({
    check_register_entry: entry,
    bank_transaction: bt,
    // Exact ONLY when it's a clean 1:1 — the entry matched exactly one debit and
    // that debit matched exactly one entry. Anything else is a human decision.
    confidence:
      entryPairCount.get(entry.id) === 1 && txnPairCount.get(bt.id) === 1
        ? "exact"
        : "ambiguous",
  }));
}

/**
 * Second matching pass — for imported bank rows labeled "CHECK" that carry NO
 * check_number and therefore can never join in findCheckClearingMatches (which
 * requires the number). Instead of a number join, we surface, per unmatched
 * bank debit, a CANDIDATE LIST of outstanding checks from the SAME LLC + SAME
 * amount within NULL_CHECK_DATE_WINDOW_DAYS. A human picks which check the row
 * is; the pick stamps the number and clears it (see stampAndClear).
 *
 * Eligible bank rows (filtered in JS, mirroring findCheckClearingMatches):
 *   - isOutflow(bt) (debit, honoring direction then sign)
 *   - check_number null or blank
 *   - status === 'pending_coding'  (never coded/reconciled rows)
 *   - description matches /check/i
 *
 * Candidate checks: CheckRegister status='outstanding', matched_bank_transaction_id
 * IS NULL, same llc_id, amountKey equal, |check_date - transaction_date| <= window.
 *
 * group_exact marks rows in a CLEAN EQUAL-COUNT (llc_id, amountKey) group — the
 * distinct unmatched bank rows equal the distinct candidate checks in that group.
 * Only such rows are eligible for the bulk "Auto-pair all exact" action, since
 * identical-amount checks within one LLC are interchangeable and any 1:1
 * assignment inside a clean group is valid.
 *
 * @returns {Promise<Array<{bank_transaction: object, candidates: object[], group_exact: boolean, group_key: string}>>}
 */
export async function findNullCheckCandidates() {
  const [btRows, outstanding] = await Promise.all([
    base44.entities.BankTransaction
      .filter({ status: "pending_coding" }, "-transaction_date", 5000)
      .catch(() => []),
    base44.entities.CheckRegister
      .filter({ status: "outstanding", matched_bank_transaction_id: null }, "-check_date", 5000)
      .catch(() => []),
  ]);

  const unmatchedDebits = (btRows || []).filter(
    (bt) =>
      bt &&
      isOutflow(bt) &&
      trimStr(bt.check_number) === "" &&
      bt.status === "pending_coding" &&
      /check/i.test(bt.description || ""),
  );
  if (!unmatchedDebits.length) return [];

  const checks = outstanding || [];

  // Build each row's candidate list.
  const items = unmatchedDebits.map((bt) => {
    const candidates = checks.filter(
      (c) =>
        c &&
        c.llc_id === bt.llc_id &&
        amountKey(c.amount) === amountKey(bt.amount) &&
        daysApart(c.check_date, bt.transaction_date) <= NULL_CHECK_DATE_WINDOW_DAYS,
    );
    return {
      bank_transaction: bt,
      candidates,
      group_key: `${bt.llc_id}|${amountKey(bt.amount)}`,
    };
  });

  // Per (llc_id, amountKey) group: clean equal-count means the distinct bank
  // rows equal the distinct candidate checks. Only then is bulk auto-pair safe.
  const rowsByGroup = new Map(); // group_key -> Set(bank row ids)
  const checksByGroup = new Map(); // group_key -> Set(check ids)
  for (const it of items) {
    if (!rowsByGroup.has(it.group_key)) rowsByGroup.set(it.group_key, new Set());
    rowsByGroup.get(it.group_key).add(it.bank_transaction.id);
    if (!checksByGroup.has(it.group_key)) checksByGroup.set(it.group_key, new Set());
    for (const c of it.candidates) checksByGroup.get(it.group_key).add(c.id);
  }

  return items.map((it) => {
    const rowCount = rowsByGroup.get(it.group_key)?.size || 0;
    const checkCount = checksByGroup.get(it.group_key)?.size || 0;
    return {
      ...it,
      group_exact: rowCount > 0 && rowCount === checkCount,
    };
  });
}

/**
 * Find outstanding register checks that could be THIS bank CHECK debit, for the
 * Expense Coding pre-fill. Unlike findCheckClearingMatches (which joins on
 * check_number) and findNullCheckCandidates (which scans every pending row),
 * this answers one question: "for the single transaction the coder just opened,
 * which written checks match?"
 *
 * Match rule (mirrors the null-check matcher, tightened to a directional date
 * window): status='outstanding', matched_bank_transaction_id IS NULL, same
 * llc_id, amount equal to the cent, and check_date is 0–windowDays days BEFORE
 * the bank date (a check clears after it's written). Returns [] for a non-CHECK
 * description, a missing llc/date, or a read failure — so the modal degrades to
 * today's from-scratch behavior. Sorted closest-date-first.
 *
 * @param {object} transaction - the BankTransaction being coded. Pass a resolved
 *   `llc_id` (derive from the bank account when the row's own is blank).
 * @returns {Promise<object[]>} candidate check_register rows, best match first.
 */
export async function findRegisterMatchesForTransaction(transaction, opts = {}) {
  const { windowDays = REGISTER_MATCH_WINDOW_DAYS } = opts;
  if (!transaction || !/check/i.test(transaction.description || "")) return [];

  const llcId = transaction.llc_id;
  const txDate = transaction.transaction_date;
  if (!llcId || !txDate) return [];
  const amt = amountKey(transaction.amount);

  const outstanding = await base44.entities.CheckRegister
    .filter(
      { status: "outstanding", matched_bank_transaction_id: null, llc_id: llcId },
      "-check_date",
      5000,
    )
    .catch(() => []);

  return (outstanding || [])
    .filter((c) => {
      if (!c || amountKey(c.amount) !== amt) return false;
      const diff = daysFrom(c.check_date, txDate);
      return Number.isFinite(diff) && diff >= 0 && diff <= windowDays;
    })
    // Closest check_date to the bank date first — the most likely pairing.
    .sort((a, b) => daysFrom(a.check_date, txDate) - daysFrom(b.check_date, txDate));
}

/**
 * Pair a null-check# bank debit to a chosen outstanding check: STAMP the number
 * onto the bank row, then run the existing status-only clear.
 *
 * Guards: re-reads the bank row fresh and refuses unless it is still an outflow,
 * still carries no check_number, and is still 'pending_coding' — so we never
 * overwrite an existing number and never touch coded/reconciled rows. If the
 * stamp succeeds but clearCheck then fails, we report the error but leave the
 * stamp in place: the row now has a number and a later rescan will pair it
 * through the normal matcher (self-healing).
 *
 * @returns {Promise<{ok: boolean, error?: string, stamped?: boolean}>}
 */
export async function stampAndClear(bankRowId, entryId, chosenNumber) {
  if (!bankRowId || !entryId || chosenNumber == null || String(chosenNumber).trim() === "") {
    return { ok: false, error: "missing_args" };
  }

  const btRows = await base44.entities.BankTransaction.filter({ id: bankRowId }, "", 1).catch(() => []);
  const bt = btRows[0];
  if (!bt) return { ok: false, error: "bank_row_not_found" };
  if (!isOutflow(bt) || trimStr(bt.check_number) !== "" || bt.status !== "pending_coding") {
    return { ok: false, error: "bank_row_not_eligible" };
  }

  await base44.entities.BankTransaction.update(bankRowId, { check_number: String(chosenNumber).trim() });

  // Spread the full clearCheck result so the PR-4 coding outcome
  // (coded / skipped_reason / error) propagates to the UI, plus stamped:true.
  const res = await clearCheck(entryId, bankRowId);
  return { ...res, stamped: true };
}

/**
 * Replay a just-cleared check's STORED coding onto its bank row (PR 4).
 *
 * Called by clearCheck AFTER the check is flipped to 'cleared', only when the
 * check carries stored allocations (PRs 2/3). Recreates those allocations as
 * transaction_allocation rows and runs the exact coding call manual Expense
 * Coding uses (validateAndCodeTransaction), which on success flips the bank row
 * to status='coded' so it flows into the P&L. Payments and refunds both go
 * through this one normal path — a refund coded to 970 passes the RPC via its
 * `allow_refund_coding` escape, so there is no refund special-case.
 *
 * Idempotency + safety, in order:
 *   1. Re-read the bank row fresh; replay ONLY if status === 'pending_coding'.
 *      An already-'coded'/'reconciled' row is left untouched (skipped) so we
 *      never overwrite existing coding.
 *   2. Delete any existing transaction_allocation rows for the bank row, THEN
 *      insert the new ones (the delete-then-create pattern CodingModal uses), so
 *      a re-run never duplicates.
 *
 * Never throws to its caller in a way that could unwind the clear — callers wrap
 * it best-effort. `staff_id` is carried across: a check line coded to 150
 * Worker Advances (Repayable) names the staff member the advance went to, and
 * that link is what makes the advance trackable on the bank row.
 *
 * @param {object} entry - the just-cleared check_register row (carries allocations).
 * @param {string} txId - bank_transaction id the check cleared against.
 * @returns {Promise<{coded: boolean, skipped_reason?: string, error?: string}>}
 */
async function replayCheckCodingOntoBankRow(entry, txId) {
  // 1. Re-read the bank row; only code a still-uncoded row, never overwrite.
  const btRows = await base44.entities.BankTransaction.filter({ id: txId }, "", 1).catch(() => []);
  const bt = btRows[0];
  if (!bt) return { coded: false, skipped_reason: "bank_row_not_found" };
  if (bt.status !== "pending_coding") return { coded: false, skipped_reason: "already_coded" };

  // 2. Delete-then-create so a re-run never duplicates allocations.
  const prior = await base44.entities.TransactionAllocation.filter({ bank_transaction_id: txId });
  if (prior.length > 0) {
    await Promise.all(prior.map((a) => base44.entities.TransactionAllocation.delete(a.id)));
  }
  for (const a of entry.allocations) {
    await base44.entities.TransactionAllocation.create({
      bank_transaction_id: txId,
      facility_id: toUuidOrNull(a.facility_id),
      expense_category_id: toUuidOrNull(a.expense_category_id),
      resident_id: toUuidOrNull(a.resident_id),
      staff_id: toUuidOrNull(a.staff_id),
      amount: Number(a.amount) || 0,
      notes: a.notes || "",
    });
  }

  // Same server-validated coding call manual Expense Coding uses. It enforces
  // ≥1 allocation, every line categorized, splits sum to abs(bank amount) within
  // a cent, and every facility's llc_id matches the bank row's — all of which
  // hold by construction (check allocations are LLC-scoped and sum to the check
  // amount = the bank debit). On success it sets status='coded'.
  const res = await base44.functions.invoke("validateAndCodeTransaction", {
    bank_transaction_id: txId,
  });
  const data = res?.data ?? res;
  if (!data?.success) {
    const details = data?.details
      || (Array.isArray(data?.mismatches) && data.mismatches.length > 0
          ? `${data.mismatches[0].facility_name || data.mismatches[0].facility_id} → ${data.mismatches[0].reason}`
          : "");
    return { coded: false, error: [data?.error || "Could not code transaction", details].filter(Boolean).join(" — ") };
  }
  return { coded: true };
}

/**
 * Clear one outstanding check against one bank debit.
 *
 * Re-reads the entry and refuses if it's no longer outstanding or already
 * linked (guards against a race / double-click / a second tab). On success
 * flips status to 'cleared' and stamps the bank link. Optionally back-fills the
 * debit's vendor_id as a payee HINT for later expense coding — never overwriting
 * an existing vendor.
 *
 * PR 4: after the clear succeeds, if the check carries stored coding it also
 * replays that coding onto the bank row (see replayCheckCodingOntoBankRow) —
 * best-effort, so a coding failure never unwinds the clear.
 *
 * @param {string} entryId - check_register row id.
 * @param {string} txId - bank_transaction id this check cleared against.
 * @param {object} [opts]
 * @param {string} [opts.matchedBy="manual"] - provenance stamp for check_register.matched_by.
 *   The Suggested-clears UI uses the default "manual"; the Expense Coding
 *   auto-match passes "expense_coding" so the source of the pairing is auditable.
 * @param {string|number|null} [opts.stampCheckNumber=null] - when the bank row
 *   carries no check_number, stamp this one so the number-based matcher can
 *   self-heal the link later. Never overwrites an existing number.
 * @returns {Promise<{ok: boolean, cleared?: boolean, coded?: boolean, skipped_reason?: string, error?: string}>}
 *   On a successful clear: ok=true, cleared=true, plus the coding outcome
 *   (coded / skipped_reason / error). On a failed clear: ok=false with error.
 */
export async function clearCheck(entryId, txId, opts = {}) {
  const { matchedBy = "manual", stampCheckNumber = null } = opts;
  if (!entryId || !txId) return { ok: false, error: "missing_args" };

  const rows = await base44.entities.CheckRegister.filter({ id: entryId }, "", 1).catch(() => []);
  const entry = rows[0];
  if (!entry) return { ok: false, error: "entry_not_found" };
  if (entry.status !== "outstanding" || entry.matched_bank_transaction_id) {
    return { ok: false, error: "already_cleared" };
  }

  await base44.entities.CheckRegister.update(entryId, {
    status: "cleared",
    matched_bank_transaction_id: txId,
    matched_at: new Date().toISOString(),
    matched_by: matchedBy,
  });

  // Payee hint + optional check-number stamp on the bank row. Never overwrite an
  // existing value; a failure here must not undo the clear.
  const wantVendorHint = !!entry.vendor_id;
  const wantStamp = stampCheckNumber != null && String(stampCheckNumber).trim() !== "";
  if (wantVendorHint || wantStamp) {
    const btRows = await base44.entities.BankTransaction.filter({ id: txId }, "", 1).catch(() => []);
    const bt = btRows[0];
    if (bt) {
      const patch = {};
      if (wantVendorHint && !bt.vendor_id) patch.vendor_id = entry.vendor_id;
      if (wantStamp && trimStr(bt.check_number) === "") patch.check_number = String(stampCheckNumber).trim();
      if (Object.keys(patch).length) {
        await base44.entities.BankTransaction.update(txId, patch).catch(() => {});
      }
    }
  }

  // PR 4 — auto-code on clear. The check is now 'cleared'. If it carries stored
  // coding (PRs 2/3), replay it onto the bank row via the normal coding path so
  // the row flows into the P&L with no second manual step. Best-effort and
  // NON-DESTRUCTIVE: any failure leaves the check 'cleared' and is reported,
  // never rolled back. A legacy check with no stored coding clears status-only.
  if (entry.allocations?.length > 0) {
    try {
      const replay = await replayCheckCodingOntoBankRow(entry, txId);
      return { ok: true, cleared: true, ...replay };
    } catch (err) {
      return { ok: true, cleared: true, coded: false, error: err?.message || "auto-coding failed" };
    }
  }

  return { ok: true, cleared: true, coded: false, skipped_reason: "no_allocations" };
}
