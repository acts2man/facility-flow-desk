/**
 * Check-clearing match path.
 *
 * Outstanding checks are forward-recorded in `check_register` (status
 * 'outstanding') the moment they're written. When the bank CSV is later
 * imported, each cleared check shows up as a `bank_transaction` DEBIT carrying a
 * `check_number`. This module finds those pairs and, on explicit confirm, flips
 * the register entry to 'cleared' — a STATUS-ONLY link.
 *
 * What clearing is NOT: it never creates a TransactionAllocation, never sets
 * `bank_transaction.reconciled`, and never changes `bank_transaction.status`.
 * `check_register` is not a P&L input, so clearing carries no money effect and
 * cannot double-count. The three acts stay separate:
 *   clearing (AP register hygiene) ≠ coding (P&L) ≠ reconciling (statement tie-out).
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

/** Absolute amount rounded to cents — the only safe way to compare money here. */
function amountKey(n) {
  return Math.abs(Number(n) || 0).toFixed(2);
}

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
 * Clear one outstanding check against one bank debit. STATUS-ONLY.
 *
 * Re-reads the entry and refuses if it's no longer outstanding or already
 * linked (guards against a race / double-click / a second tab). On success
 * flips status to 'cleared' and stamps the bank link. Optionally back-fills the
 * debit's vendor_id as a payee HINT for later expense coding — never overwriting
 * an existing vendor, and never touching status/reconciled/allocations.
 *
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function clearCheck(entryId, txId) {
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
    matched_by: "manual",
  });

  // Payee hint only — pre-fills later expense coding. Never overwrite an
  // existing vendor; a failure here must not undo the clear.
  if (entry.vendor_id) {
    const btRows = await base44.entities.BankTransaction.filter({ id: txId }, "", 1).catch(() => []);
    const bt = btRows[0];
    if (bt && !bt.vendor_id) {
      await base44.entities.BankTransaction.update(txId, { vendor_id: entry.vendor_id }).catch(() => {});
    }
  }

  return { ok: true };
}
