/**
 * Bank reconciliation — the balance-based proof.
 *
 * Real reconciliation is not a per-row tick box. A month reconciles when the
 * money ties out:
 *
 *     opening balance
 *   + deposits in the period
 *   − withdrawals in the period
 *   = calculated closing balance
 *   vs the statement's own closing balance
 *   = VARIANCE
 *
 * Two figures are tracked SEPARATELY and never conflated:
 *   1. Balance variance   — does the money tie out (variance === 0)
 *   2. Dispositioned count — is every row explained yet (status coded/reconciled)
 * A month can tie out perfectly and still have uncoded rows. It is CLOSED only
 * when both are clean.
 *
 * Everything here is a pure function over rows the caller already fetched
 * (bank_transaction rows + bank_statement_balance rows), so the same math
 * serves the monthly view, the any-date-range drift check, and the tests.
 *
 * Cleared/dispositioned state DERIVES from work already done — bank_transaction
 * .status — never from a column this module writes. This module writes nothing.
 *
 * Sign / direction: bank_transaction stores amount as a positive magnitude with
 * a separate `direction` ('credit' = deposit/inflow, 'debit' = withdrawal/
 * outflow). We read direction and use Math.abs(amount) so a stray sign in the
 * data can't flip a deposit into a withdrawal.
 *
 * Variance direction (fixed so the guidance reads right):
 *     variance = statement_closing − calculated_closing
 *   > 0  the bank shows MORE than our books  → likely a missing (deposit) import
 *   < 0  our books show MORE than the bank    → likely a duplicated import
 */

import { isDepositMatched } from "@/lib/depositMatchState";

export const DISPOSITIONED_STATUSES = ["coded", "reconciled"];

export function round2(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return null;
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function absAmount(t) {
  return Math.abs(Number(t?.amount) || 0);
}

export function isDeposit(t) {
  return t?.direction === "credit";
}

export function isWithdrawal(t) {
  return t?.direction === "debit";
}

export function isDispositioned(t) {
  return DISPOSITIONED_STATUSES.includes(t?.status);
}

/**
 * Restrict a transaction list to [start, end] inclusive. Dates are ISO
 * (yyyy-MM-dd) strings, so lexical comparison is calendar comparison — no
 * Date object, no timezone slice (CLAUDE.md §3.10). start/end may be null to
 * leave that side unbounded.
 */
export function filterByDateRange(transactions, start, end) {
  return (transactions || []).filter((t) => {
    const d = t?.transaction_date;
    if (!d) return false;
    if (start && d < start) return false;
    if (end && d > end) return false;
    return true;
  });
}

/**
 * Raw activity over a set of transactions: deposits, withdrawals, counts and
 * the imported date span. Used by the monthly view and the drift check alike.
 */
export function computeActivity(transactions) {
  const txns = transactions || [];
  let deposits = 0;
  let withdrawals = 0;
  let dispositionedCount = 0;
  let firstTxDate = null;
  let lastTxDate = null;

  for (const t of txns) {
    if (isDeposit(t)) deposits += absAmount(t);
    else if (isWithdrawal(t)) withdrawals += absAmount(t);
    if (isDispositioned(t)) dispositionedCount += 1;
    const d = t?.transaction_date;
    if (d) {
      if (!firstTxDate || d < firstTxDate) firstTxDate = d;
      if (!lastTxDate || d > lastTxDate) lastTxDate = d;
    }
  }

  return {
    deposits: round2(deposits),
    withdrawals: round2(withdrawals),
    net: round2(deposits - withdrawals),
    txCount: txns.length,
    dispositionedCount,
    undispositionedCount: txns.length - dispositionedCount,
    allDispositioned: txns.length > 0 && dispositionedCount === txns.length,
    firstTxDate,
    lastTxDate,
  };
}

/**
 * The full reconciliation for one set of transactions against an entered
 * opening/closing balance. opening/closing are numbers, or null for
 * "not yet entered" — in which case the derived figures that depend on them are
 * null too (never 0).
 *
 * `balanced` is the money check ONLY. `monthClosed` also requires every row to
 * be dispositioned — the two-figure rule.
 */
export function computeReconciliation({ transactions, opening, closing }) {
  const activity = computeActivity(transactions);
  const openingNum =
    opening === null || opening === undefined || opening === "" ? null : Number(opening);
  const closingNum =
    closing === null || closing === undefined || closing === "" ? null : Number(closing);

  const openingEntered = openingNum !== null && Number.isFinite(openingNum);
  const closingEntered = closingNum !== null && Number.isFinite(closingNum);

  const calculatedClosing = openingEntered
    ? round2(openingNum + activity.net)
    : null;

  const variance =
    calculatedClosing !== null && closingEntered
      ? round2(closingNum - calculatedClosing)
      : null;

  const balanced = variance !== null && Math.abs(variance) < 0.005;

  return {
    ...activity,
    opening: openingEntered ? round2(openingNum) : null,
    closing: closingEntered ? round2(closingNum) : null,
    openingEntered,
    closingEntered,
    calculatedClosing,
    variance,
    balanced,
    // A month is CLOSED only when the money ties out AND every row is explained.
    monthClosed: balanced && activity.txCount > 0 && activity.allDispositioned,
  };
}

/**
 * First (start) and last (end) calendar day of a 'YYYY-MM' month, as ISO
 * strings. Uses Date only to count the month's length (reads getDate(), never a
 * toISOString slice), so it is timezone-safe.
 */
export function monthBounds(month) {
  if (!/^\d{4}-\d{2}$/.test(month || "")) return null;
  const [y, m] = month.split("-").map(Number);
  const lastDay = new Date(y, m, 0).getDate(); // day 0 of next month = last of this
  return { start: `${month}-01`, end: `${month}-${String(lastDay).padStart(2, "0")}` };
}

/**
 * Coverage check: does the imported transaction span cover the whole statement
 * period? Returns days missing at each end and a plain-language summary. A gap
 * is not an error — it may be entirely correct (a quiet account) — so the copy
 * asks the operator to verify, it does not assert a problem.
 */
export function detectGap({ firstTxDate, lastTxDate, periodStart, periodEnd }) {
  if (!periodStart || !periodEnd || !firstTxDate || !lastTxDate) {
    return { hasGap: false, startGapDays: 0, endGapDays: 0, coversFull: false, message: null };
  }
  const dayDiff = (a, b) => {
    // whole days between two ISO dates, a < b
    const da = new Date(`${a}T00:00:00Z`);
    const db = new Date(`${b}T00:00:00Z`);
    return Math.round((db - da) / 86400000);
  };
  const startGapDays = firstTxDate > periodStart ? dayDiff(periodStart, firstTxDate) : 0;
  const endGapDays = lastTxDate < periodEnd ? dayDiff(lastTxDate, periodEnd) : 0;
  const hasGap = startGapDays > 0 || endGapDays > 0;

  let message = null;
  if (hasGap) {
    const parts = [];
    if (startGapDays > 0) {
      parts.push(
        `${startGapDays} day${startGapDays === 1 ? "" : "s"} at the start (before the first imported transaction on ${firstTxDate})`
      );
    }
    if (endGapDays > 0) {
      parts.push(
        `${endGapDays} day${endGapDays === 1 ? "" : "s"} at the end (after the last imported transaction on ${lastTxDate})`
      );
    }
    message =
      `Statement covers ${periodStart} – ${periodEnd}; imported transactions run ` +
      `${firstTxDate} – ${lastTxDate}. ${parts.join(" and ")} have no transactions — ` +
      `verify whether that's correct (a quiet account is fine; a short import is not).`;
  }

  return { hasGap, startGapDays, endGapDays, coversFull: !hasGap, message };
}

/**
 * Plain-language "what do I do about this variance" guidance, keyed off the
 * sign. Never just a number. Explicitly warns against re-importing a whole
 * month, because there is no database-level duplicate protection today.
 *
 * variance = statement_closing − calculated_closing.
 */
export function fixVarianceGuidance(variance) {
  if (variance === null || variance === undefined) return [];
  const abs = Math.abs(variance);
  if (abs < 0.005) return [];
  const dollars = `$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const guidance = [];
  if (variance > 0) {
    // Bank shows more than our books → we're most likely missing an inflow.
    guidance.push({
      type: "missing_transaction",
      title: "The bank shows more than our books",
      text:
        `Off by ${dollars}. Most often this is a transaction that's on the statement ` +
        `but was never imported — usually a deposit. Search your statement for a ` +
        `transaction near ${dollars} and, if you find it, add just that one row from ` +
        `this page. Do NOT re-import the whole month to fill the gap — there is no ` +
        `duplicate protection in the database yet, so a re-import would double every ` +
        `row that's already here.`,
      canAddTransaction: true,
    });
  } else {
    // Our books show more than the bank → most likely a double-counted row.
    guidance.push({
      type: "duplicate_import",
      title: "Our books show more than the bank",
      text:
        `Off by ${dollars}. Most often this is a transaction imported twice — the ` +
        `same deposit counted once too often. Open the duplicate-candidate list for ` +
        `this period and check whether one of the matched groups is a genuine ` +
        `double. Nothing is deleted for you; you decide.`,
      canAddTransaction: false,
    });
  }
  guidance.push({
    type: "wrong_opening",
    title: "…or the opening balance is wrong",
    text:
      `Either direction can also mean the opening balance was entered wrong — and a ` +
      `wrong opening balance carries forward silently into every later month. ` +
      `Confirm the opening balance below against the statement's own opening figure.`,
    canAddTransaction: false,
  });
  return guidance;
}

/**
 * Distinct import batches represented in a set of rows, plus the story they tell.
 *
 * The batch a row came in on is the difference between two very different
 * problems, and the report has to keep them apart:
 *   - all rows share ONE import_batch_id  → the same file was loaded twice
 *     (a double-loaded import).
 *   - rows carry DIFFERENT import_batch_ids → the same item was entered on
 *     separate occasions (repeated manual entry / re-import).
 * A row with no import_batch_id at all is a hand-entered transaction, which is
 * its own "source" for this purpose — a hand entry sitting next to an imported
 * copy is still two different origins.
 *
 * @returns {{
 *   batchIds: string[],        // distinct non-null batch ids, first-seen order
 *   hasManualEntry: boolean,   // any row with no import_batch_id
 *   distinctSourceCount: number, // batches + (1 for the manual bucket if present)
 *   multiBatch: boolean,       // > 1 distinct source → repeated-entry shape
 * }}
 */
export function batchSummary(rows) {
  const seen = new Set();
  const batchIds = [];
  let hasManualEntry = false;
  for (const r of rows || []) {
    const b = r?.import_batch_id || null;
    if (!b) {
      hasManualEntry = true;
      continue;
    }
    if (!seen.has(b)) {
      seen.add(b);
      batchIds.push(b);
    }
  }
  const distinctSourceCount = batchIds.length + (hasManualEntry ? 1 : 0);
  return {
    batchIds,
    hasManualEntry,
    distinctSourceCount,
    multiBatch: distinctSourceCount > 1,
  };
}

/**
 * Group transactions that are identical on
 * (bank_account_id, transaction_date, |amount|, direction, normalized
 * description) and have more than one member. Read-only report input: each row
 * carries its own coded/matched state so the consequence of deleting is visible.
 * Some groups are legitimate (e.g. several same-amount MasterCare ACHs on one
 * day), which is exactly why this reports and never deletes.
 *
 * Each row also carries the human-readable fields an operator needs to judge a
 * group without opening the database (check number, payee/vendor, the import
 * batch it arrived on, its facility, and its external id). Category, facility
 * name and allocation note that live on TransactionAllocation are joined by the
 * caller (this pure function never fetches). The group-level batch summary
 * distinguishes a double-loaded file (one batch) from repeated manual entry
 * (different batches).
 */
// `linkedIds` is the set of deposit ids with a live link row (see
// depositMatchLinks.js). "Matched" is read from it plus status 'reconciled' —
// never from the cached has_matched_payments flag, which drifted.
export function duplicateGroups(transactions, linkedIds = null) {
  const matched = (r) => isDepositMatched(r, linkedIds);
  const norm = (s) => (s || "").toString().toLowerCase().replace(/\s+/g, " ").trim();
  const groups = new Map();
  for (const t of transactions || []) {
    const key = [
      t.bank_account_id || "",
      t.transaction_date || "",
      absAmount(t).toFixed(2),
      t.direction || "",
      norm(t.description),
    ].join("|");
    const list = groups.get(key) || [];
    list.push(t);
    groups.set(key, list);
  }
  return Array.from(groups.entries())
    .filter(([, rows]) => rows.length > 1)
    .map(([key, rows]) => {
      const batches = batchSummary(rows);
      return {
        key,
        count: rows.length,
        transaction_date: rows[0].transaction_date,
        amount: absAmount(rows[0]),
        direction: rows[0].direction,
        description: rows[0].description,
        statement_month: rows[0].statement_month,
        dispositionedCount: rows.filter(isDispositioned).length,
        matchedCount: rows.filter(matched).length,
        ...batches,
        rows: rows
          .map((r) => ({
            id: r.id,
            transaction_date: r.transaction_date,
            amount: absAmount(r),
            direction: r.direction,
            description: r.description,
            status: r.status,
            is_matched: matched(r),
            statement_month: r.statement_month,
            // Human-readable, straight off the bank_transaction row.
            check_number: r.check_number || null,
            vendor_name: r.vendor_name || null,
            import_batch_id: r.import_batch_id || null,
            facility_id: r.facility_id || null,
            external_id: r.external_id || null,
          }))
          // Cluster by import batch first (so same-batch copies sit together and
          // a different-batch outlier stands out), then by status.
          .sort(
            (a, b) =>
              (a.import_batch_id || "").localeCompare(b.import_batch_id || "") ||
              (a.status || "").localeCompare(b.status || "")
          ),
      };
    })
    .sort((a, b) => b.count - a.count || b.amount - a.amount);
}

/**
 * Build the per-statement-month rollup for one bank account. Groups the
 * account's transactions by statement_month, joins the entered balance row for
 * that month, and computes the full reconciliation for each. Sorted newest
 * month first.
 *
 * @param {Array} transactions bank_transaction rows for ONE bank account
 * @param {Array} balances     bank_statement_balance rows for that account
 *                             (statement_month set — monthly rows only)
 */
export function monthlyRollups(transactions, balances) {
  const balByMonth = new Map();
  for (const b of balances || []) {
    if (b.statement_month) balByMonth.set(b.statement_month, b);
  }

  const byMonth = new Map();
  for (const t of transactions || []) {
    const m = t.statement_month || "unknown";
    const list = byMonth.get(m) || [];
    list.push(t);
    byMonth.set(m, list);
  }

  // Include months that have a balance entered but no transactions yet, so an
  // entered statement never silently disappears.
  for (const m of balByMonth.keys()) {
    if (!byMonth.has(m)) byMonth.set(m, []);
  }

  const rows = Array.from(byMonth.entries()).map(([month, txns]) => {
    const balance = balByMonth.get(month) || null;
    const bounds = monthBounds(month);
    const periodStart = balance?.period_start || bounds?.start || null;
    const periodEnd = balance?.period_end || bounds?.end || null;

    const recon = computeReconciliation({
      transactions: txns,
      opening: balance ? balance.opening_balance : null,
      closing: balance ? balance.closing_balance : null,
    });

    const gap = detectGap({
      firstTxDate: recon.firstTxDate,
      lastTxDate: recon.lastTxDate,
      periodStart,
      periodEnd,
    });

    return {
      month,
      periodStart,
      periodEnd,
      balance,
      ...recon,
      gap,
    };
  });

  return rows.sort((a, b) => String(b.month).localeCompare(String(a.month)));
}

/**
 * The opening balance to pre-fill for `month`: the closing balance of the most
 * recent EARLIER month that has one entered. Returned pre-filled but flagged as
 * carried-forward so the UI can require the operator to confirm it (an
 * unconfirmed carry-forward must not count as entered).
 *
 * @returns {{value:number, fromMonth:string}|null}
 */
export function carryForwardOpening(month, balances) {
  let best = null;
  for (const b of balances || []) {
    if (!b.statement_month || b.statement_month >= month) continue;
    if (b.closing_balance === null || b.closing_balance === undefined) continue;
    if (!best || b.statement_month > best.statement_month) best = b;
  }
  if (!best) return null;
  return { value: round2(best.closing_balance), fromMonth: best.statement_month };
}
