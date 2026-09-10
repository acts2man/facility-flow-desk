/**
 * bankRecHealthChecks — pure, read-only invariant checks for the Bank Rec
 * Health Check page (/bank-activity/health-check).
 *
 * The reconcile and deposit-matching screens now RECOMMEND answers. When a
 * grouping/matching rule is wrong it is wrong silently and at scale, so this
 * module re-derives a fixed set of invariants straight from the raw rows and
 * reports every violation. It is framework-free (no React, no base44) so the
 * math is unit-testable in isolation, mirroring reconcileGrouping.js /
 * checkGroupPosting.js.
 *
 * ┌────────────────────────────────────────────────────────────────────────┐
 * │ HARD CONSTRAINT: READ-ONLY. Nothing in this file — or the page that     │
 * │ calls it — writes, repairs, or deletes anything. It reports and links.  │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Data model (verified against the live schema, May–Sep 2026):
 *   - A payment / PNI row is LINKED to a deposit through its scalar
 *     `bank_transaction_id` column (set by reconcile_deposit_to_payments).
 *     bank_payment_match is a legacy junction and is currently EMPTY; checks 1
 *     and 2 fold it in anyway so a future many-to-many can never hide.
 *   - transaction_allocation is the expense-CODING path (money out, split by
 *     facility/category); it never carries an llc_id — derive it from facility.
 *   - "deposit" == bank_transaction with direction 'credit'. All amounts are
 *     stored as positive numbers (money-in and money-out alike).
 *   - Soft-delete / live filters: accounting_payment & accounting_invoice use
 *     is_soft_deleted; pni_transaction uses deleted_at + voided_at. The CALLER
 *     passes rows already reduced to their live set (see HealthCheck.jsx).
 */

const CENTS = 0.005; // half-cent tolerance, matching reconcileGrouping.js
const DATE_GAP_DAYS = 45; // check 7 threshold, specified by the operator

function round2(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

function num(n) {
  return Number(n) || 0;
}

/** Parse a YYYY-MM-DD (or ISO) date to a UTC-midnight ms value, or null. */
function dateMs(d) {
  if (!d) return null;
  const s = String(d).slice(0, 10);
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isNaN(t) ? null : t;
}

/** Absolute whole-day gap between two dates, or null if either is unparseable. */
function dayGap(a, b) {
  const ma = dateMs(a);
  const mb = dateMs(b);
  if (ma === null || mb === null) return null;
  return Math.abs(Math.round((ma - mb) / 86400000));
}

// ── check 8 helpers ─────────────────────────────────────────────────────────
// Reference tokens that carry no identity of their own — a linked row whose
// only reference is one of these does NOT satisfy the "has a real reference"
// gate (spec) and never anchors a crossed-reference comparison.
const GENERIC_REFS = new Set(["ACH", "CHECK", "WIRE", "EFT"]);

/** Uppercase, strip every non-alphanumeric char (for comparing references). */
function normRef(s) {
  return (s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Description tokens worth comparing against a linked reference: alphanumeric
 * runs of >= 8 chars that contain BOTH a letter and a digit.
 *
 * The mixed-alphanumeric restriction is the one judgement call in this file and
 * is deliberate — see the note on check 8 in CHECK_DEFS. Processor / Bill.com
 * references ("016UZWGBP10T792", "026MVBRZZ1TS8H9") are mixed; a bank
 * mobile-deposit slip number ("214040427637") and a check number ("1425885")
 * are pure digits, and a vendor word ("Mastercare") is pure letters. Only the
 * mixed tokens are references that a crossed-reconcile can actually swap.
 */
function referenceTokens(desc) {
  const raw = (desc || "").match(/[A-Za-z0-9]{8,}/g) || [];
  const mixed = raw.filter((t) => /[A-Za-z]/.test(t) && /[0-9]/.test(t));
  return [...new Set(mixed)];
}

/** Does a normalized reference correspond to a normalized description token? */
function refMatchesToken(refNorm, tokNorm) {
  if (!refNorm || !tokNorm) return false;
  return refNorm === tokNorm || refNorm.includes(tokNorm) || tokNorm.includes(refNorm);
}

/**
 * Static presentation metadata for every card, so the page and any test read
 * one source of truth. `group` drives the Critical / Review / Informational
 * banding requested by the operator; `blurb` is the one plain-English sentence
 * a non-developer needs (what a violation means + what to do); `link`/`linkLabel`
 * point at the screen where the row is investigated (never auto-repaired).
 */
export const CHECK_DEFS = [
  // ── Critical ──────────────────────────────────────────────────────────────
  {
    id: "1", group: "critical", title: "Payment linked to more than one deposit",
    blurb: "An invoice payment is tied to two or more bank deposits, so the same money is counted against two transactions. Open Reconciliation and unlink the wrong deposit.",
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "2", group: "critical", title: "PNI row linked to more than one deposit",
    blurb: "A resident-trust (PNI) deposit is tied to two or more bank deposits. Open Reconciliation and unlink the wrong deposit.",
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "3", group: "critical", title: "Reconciled deposit whose linked rows don't sum to the deposit",
    blurb: "A reconciled bank deposit's linked payments + PNI rows do not add up to the deposit amount (off by more than half a cent). The deposit was matched to the wrong set of rows — re-open it in Reconciliation.",
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "4", group: "critical", title: "Deposit flagged matched but has no linked rows",
    blurb: "A reconciled deposit is flagged as having matched payments but nothing is actually linked to it. The link was lost — re-match it in Reconciliation.",
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "5", group: "critical", title: "Linked payment/PNI belongs to a different company",
    blurb: "A payment or PNI row is linked to a bank deposit owned by a DIFFERENT LLC — money is being attributed across companies. Investigate in Reconciliation and re-match to the correct company's deposit.",
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "6", group: "critical", title: "Coded allocation on a different company's transaction",
    blurb: "An expense-coding allocation points at a facility whose LLC differs from the transaction's LLC — the expense is booked to the wrong company. Re-code it in Expense Coding.",
    link: "/expense-coding", linkLabel: "Expense Coding",
  },
  {
    id: "9", group: "critical", title: "Transaction is both coded and matched",
    blurb: "One bank transaction carries expense-coding allocations AND linked invoice payments at the same time — it cannot be both an expense and a deposit. Open it and remove whichever side is wrong.",
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "10", group: "critical", title: "Coded transaction whose allocations don't sum to its amount",
    blurb: "A transaction marked 'coded' has allocations that do not add up to the transaction amount (off by more than half a cent). Fix the split in Expense Coding.",
    link: "/expense-coding", linkLabel: "Expense Coding",
  },
  {
    id: "13", group: "critical", title: "Invoice balance doesn't reconcile",
    blurb: "An invoice's balance does not equal total − amount paid − credits − write-offs. The stored balance is wrong. Open the invoice in Billing Activity and recompute it.",
    link: "/billing-activity", linkLabel: "Billing Activity",
  },
  {
    id: "14", group: "critical", title: "Invoice amount-paid doesn't match its payments",
    blurb: "An invoice's amount-paid does not equal the sum of its (non-deleted) payment rows. Either a payment is missing/duplicated or amount-paid drifted. Investigate in Billing Activity.",
    link: "/billing-activity", linkLabel: "Billing Activity",
  },

  // ── Review ────────────────────────────────────────────────────────────────
  {
    id: "7", group: "review", title: "Reconciled deposit dated far from its payment",
    blurb: `A reconciled deposit's linked payment is dated more than ${DATE_GAP_DAYS} days from the deposit date. This is a plausibility flag, not a hard error — the biggest gaps (top of the list) are the most likely mismatches. Confirm in Reconciliation.`,
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "8_real", group: "review", title: "Crossed reference across MORE THAN ONE resident",
    blurb: "A reconciled deposit's description carries a reference that matches none of its linked rows, and those rows span more than one resident — a real risk that money was applied to the wrong resident. Investigate in Reconciliation.",
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "15", group: "review", title: "Payment linked to a transaction that isn't reconciled",
    blurb: "A payment points at a bank transaction whose status is not 'reconciled' — a stale or half-finished link. Re-open it in Reconciliation to complete or clear the match.",
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "16", group: "review", title: "Worker Advance allocation with no staff member",
    blurb: "An expense coded to 150 Worker Advances (Repayable) has no staff member attached, so the advance can never be tied back to a person for repayment. Set the staff member in Expense Coding.",
    link: "/expense-coding", linkLabel: "Expense Coding",
  },

  // ── Informational ─────────────────────────────────────────────────────────
  {
    id: "8_cosmetic", group: "informational", title: "Crossed reference within ONE resident",
    blurb: "A reconciled deposit's description carries a reference that matches none of its linked rows, but every linked row is the same resident — a cosmetic crossed pair. Accounting is unaffected; the reference on the payment just doesn't match the deposit slip.",
    link: "/transaction-reconciliation", linkLabel: "Reconciliation",
  },
  {
    id: "11", group: "informational", title: "Live PNI row with no company (LLC)",
    blurb: "A live resident-trust (PNI) row has no llc_id, so it cannot be attributed to a company. Set its LLC from the resident's record.",
    link: null, linkLabel: null,
  },
  {
    id: "12", group: "informational", title: "Live PNI row with no resident",
    blurb: "A live resident-trust (PNI) row has no resident_id, so it belongs to no one. Attach it to the correct resident.",
    link: null, linkLabel: null,
  },
];

/**
 * Run every invariant check over the already-fetched, live-filtered datasets.
 *
 * @param {object} data
 * @param {Array}  data.bankTransactions  All bank_transaction rows in view.
 * @param {Array}  data.payments          LIVE accounting_payment rows.
 * @param {Array}  data.pnis              LIVE pni_transaction rows.
 * @param {Array}  data.allocations       All transaction_allocation rows.
 * @param {Array}  data.invoices          LIVE accounting_invoice rows.
 * @param {Array}  data.paymentMatches    bank_payment_match rows (legacy junction).
 * @param {Map}    data.facilityById      facility id -> { llc_id, name, home_number }.
 * @param {Map}    data.residentById      resident id -> display name string.
 * @param {Set}    data.workerAdvCategoryIds  expense_category ids where code === '150'.
 * @param {object} [opts]
 * @param {Set<string>|null} [opts.scopeSet]  llc_id codes in scope, or null for all.
 * @returns {Map<string,{scanned:number, violations:Array}>} keyed by check id.
 */
export function runHealthChecks(data, { scopeSet = null } = {}) {
  const {
    bankTransactions = [],
    payments = [],
    pnis = [],
    allocations = [],
    invoices = [],
    paymentMatches = [],
    facilityById = new Map(),
    residentById = new Map(),
    workerAdvCategoryIds = new Set(),
  } = data || {};

  const inScope = (llcId) => !scopeSet || (llcId != null && scopeSet.has(String(llcId).trim()));
  const facLlc = (facilityId) => facilityById.get(facilityId)?.llc_id ?? null;
  const resName = (id) => (id ? residentById.get(id) || `resident ${String(id).slice(0, 8)}` : "(no resident)");

  const btById = new Map(bankTransactions.map((b) => [b.id, b]));
  const results = new Map();
  const set = (id, scanned, violations) => results.set(id, { scanned, violations });

  // Linked-row indexes (payment/PNI keyed by their deposit).
  const paymentsByBt = new Map();
  const pnisByBt = new Map();
  for (const p of payments) {
    if (!p.bank_transaction_id) continue;
    (paymentsByBt.get(p.bank_transaction_id) || paymentsByBt.set(p.bank_transaction_id, []).get(p.bank_transaction_id)).push(p);
  }
  for (const t of pnis) {
    if (!t.bank_transaction_id) continue;
    (pnisByBt.get(t.bank_transaction_id) || pnisByBt.set(t.bank_transaction_id, []).get(t.bank_transaction_id)).push(t);
  }
  const allocByBt = new Map();
  for (const a of allocations) {
    if (!a.bank_transaction_id) continue;
    (allocByBt.get(a.bank_transaction_id) || allocByBt.set(a.bank_transaction_id, []).get(a.bank_transaction_id)).push(a);
  }

  const isDeposit = (b) => b.direction === "credit";
  const isReconciledDeposit = (b) => b.status === "reconciled" && isDeposit(b);

  // ── 1 & 2: a payment / PNI tied to more than one bank_transaction ──────────
  // Scalar bank_transaction_id is single-valued, so a violation can only appear
  // via the (currently empty) bank_payment_match junction — folded in so the
  // invariant survives a future many-to-many rather than silently going stale.
  const linksByPayment = new Map();
  const addLink = (map, key, btId) => {
    if (!key || !btId) return;
    (map.get(key) || map.set(key, new Set()).get(key)).add(btId);
  };
  let scanned1 = 0;
  for (const p of payments) {
    if (!inScope(p.llc_id)) continue;
    if (p.bank_transaction_id) { addLink(linksByPayment, p.id, p.bank_transaction_id); scanned1 += 1; }
  }
  for (const m of paymentMatches) {
    const p = payments.find((x) => x.id === m.payment_id);
    if (p && !inScope(p.llc_id)) continue;
    addLink(linksByPayment, m.payment_id, m.bank_transaction_id);
  }
  set("1", scanned1, [...linksByPayment.entries()]
    .filter(([, s]) => s.size > 1)
    .map(([pid, s]) => ({ key: pid, primary: `Payment ${String(pid).slice(0, 8)}`, secondary: `linked to ${s.size} deposits`, meta: [...s].map((x) => String(x).slice(0, 8)).join(", ") })));

  let scanned2 = 0;
  const linksByPni = new Map();
  for (const t of pnis) {
    if (!inScope(t.llc_id)) continue;
    if (t.bank_transaction_id) { addLink(linksByPni, t.id, t.bank_transaction_id); scanned2 += 1; }
  }
  set("2", scanned2, [...linksByPni.entries()]
    .filter(([, s]) => s.size > 1)
    .map(([tid, s]) => ({ key: tid, primary: `PNI ${String(tid).slice(0, 8)}`, secondary: `linked to ${s.size} deposits`, meta: [...s].map((x) => String(x).slice(0, 8)).join(", ") })));

  // Reconciled deposits in scope — shared by checks 3, 4, 7, 8.
  const reconDeposits = bankTransactions.filter((b) => isReconciledDeposit(b) && inScope(b.llc_id));

  // ── 3: linked rows don't sum to the deposit ────────────────────────────────
  const v3 = [];
  for (const b of reconDeposits) {
    const linked = [...(paymentsByBt.get(b.id) || []), ...(pnisByBt.get(b.id) || [])];
    const sum = round2(linked.reduce((s, r) => s + num(r.amount), 0));
    const diff = round2(num(b.amount) - sum);
    if (Math.abs(diff) > CENTS && linked.length > 0) {
      v3.push({ key: b.id, primary: depositLabel(b), secondary: `deposit ${money(b.amount)} vs linked ${money(sum)} (off ${money(diff)})`, meta: `${linked.length} linked row(s)` });
    }
  }
  set("3", reconDeposits.length, v3);

  // ── 4: flagged matched, but nothing linked ─────────────────────────────────
  const v4 = reconDeposits
    .filter((b) => b.has_matched_payments === true && (paymentsByBt.get(b.id) || []).length === 0 && (pnisByBt.get(b.id) || []).length === 0)
    .map((b) => ({ key: b.id, primary: depositLabel(b), secondary: `${money(b.amount)} — flagged matched, 0 linked rows`, meta: b.transaction_date || "" }));
  set("4", reconDeposits.length, v4);

  // ── 5: linked payment/PNI whose LLC differs from its deposit ───────────────
  let scanned5 = 0;
  const v5 = [];
  const scanLink = (row, kind) => {
    const b = btById.get(row.bank_transaction_id);
    if (!b) return;
    if (!inScope(b.llc_id) && !inScope(row.llc_id)) return;
    scanned5 += 1;
    const rl = row.llc_id == null ? null : String(row.llc_id).trim();
    const bl = b.llc_id == null ? null : String(b.llc_id).trim();
    if (rl && bl && rl !== bl) {
      v5.push({ key: `${kind}:${row.id}`, primary: `${kind === "payment" ? "Payment" : "PNI"} ${money(row.amount)} — ${resName(row.resident_id)}`, secondary: `row LLC ${rl} ≠ deposit LLC ${bl}`, meta: depositLabel(b) });
    }
  };
  for (const p of payments) if (p.bank_transaction_id) scanLink(p, "payment");
  for (const t of pnis) if (t.bank_transaction_id) scanLink(t, "pni");
  set("5", scanned5, v5);

  // ── 6: allocation whose facility LLC differs from its transaction LLC ──────
  let scanned6 = 0;
  const v6 = [];
  for (const a of allocations) {
    const b = btById.get(a.bank_transaction_id);
    if (!b || !inScope(b.llc_id)) continue;
    scanned6 += 1;
    const fl = facLlc(a.facility_id);
    const bl = b.llc_id == null ? null : String(b.llc_id).trim();
    if (fl && bl && String(fl).trim() !== bl) {
      const fac = facilityById.get(a.facility_id);
      v6.push({ key: a.id, primary: `${money(a.amount)} → ${fac?.name || "facility"}`, secondary: `facility LLC ${String(fl).trim()} ≠ transaction LLC ${bl}`, meta: depositLabel(b) });
    }
  }
  set("6", scanned6, v6);

  // ── 7: reconciled deposit dated far from a linked row (rank by gap desc) ───
  const v7 = [];
  for (const b of reconDeposits) {
    const linked = [
      ...(paymentsByBt.get(b.id) || []).map((p) => ({ row: p, kind: "payment", date: p.payment_date })),
      ...(pnisByBt.get(b.id) || []).map((t) => ({ row: t, kind: "pni", date: t.transaction_date })),
    ];
    for (const l of linked) {
      const gap = dayGap(b.transaction_date, l.date);
      if (gap !== null && gap > DATE_GAP_DAYS) {
        v7.push({ key: `${b.id}:${l.row.id}`, gap, primary: depositLabel(b), secondary: `${gap} days from ${l.kind} dated ${l.date || "?"} — ${resName(l.row.resident_id)}`, meta: `deposit ${b.transaction_date || "?"}` });
      }
    }
  }
  v7.sort((a, z) => z.gap - a.gap);
  set("7", reconDeposits.length, v7);

  // ── 8: crossed reference (split by one resident vs many) ───────────────────
  const v8real = [];
  const v8cos = [];
  for (const b of reconDeposits) {
    const linked = [...(paymentsByBt.get(b.id) || []), ...(pnisByBt.get(b.id) || [])];
    if (linked.length === 0) continue;
    const hasRealRef = linked.some((r) => {
      const v = (r.reference_number || "").trim();
      return v !== "" && !GENERIC_REFS.has(v.toUpperCase());
    });
    if (!hasRealRef) continue;
    const tokens = referenceTokens(b.description);
    if (tokens.length === 0) continue;
    const refNorms = linked.map((r) => normRef(r.reference_number)).filter(Boolean);
    const unmatched = tokens.filter((tok) => {
      const tn = normRef(tok);
      return !refNorms.some((rn) => refMatchesToken(rn, tn));
    });
    if (unmatched.length === 0) continue;
    const residents = new Set(linked.map((r) => r.resident_id).filter(Boolean));
    const rec = {
      key: b.id,
      primary: depositLabel(b),
      secondary: `deposit ref not on linked rows: ${unmatched.join(", ")}`,
      meta: `linked refs: ${linked.map((r) => r.reference_number || "—").join(", ")} · ${residents.size || 0} resident(s)`,
    };
    if (residents.size > 1) v8real.push(rec); else v8cos.push(rec);
  }
  set("8_real", reconDeposits.length, v8real);
  set("8_cosmetic", reconDeposits.length, v8cos);

  // ── 9: transaction both coded (allocations) and matched (payments) ─────────
  let scanned9 = 0;
  const v9 = [];
  for (const b of bankTransactions) {
    if (!inScope(b.llc_id)) continue;
    scanned9 += 1;
    const hasAlloc = (allocByBt.get(b.id) || []).length > 0;
    const hasPay = (paymentsByBt.get(b.id) || []).length > 0;
    if (hasAlloc && hasPay) {
      v9.push({ key: b.id, primary: depositLabel(b), secondary: `${money(b.amount)} — coded AND matched`, meta: `${(allocByBt.get(b.id) || []).length} allocation(s), ${(paymentsByBt.get(b.id) || []).length} payment(s)` });
    }
  }
  set("9", scanned9, v9);

  // ── 10: coded transaction whose allocations don't sum to its amount ────────
  const codedTxns = bankTransactions.filter((b) => b.status === "coded" && inScope(b.llc_id));
  const v10 = [];
  for (const b of codedTxns) {
    const allocs = allocByBt.get(b.id) || [];
    const sum = round2(allocs.reduce((s, a) => s + num(a.amount), 0));
    const diff = round2(num(b.amount) - sum);
    if (Math.abs(diff) > CENTS) {
      v10.push({ key: b.id, primary: depositLabel(b), secondary: `amount ${money(b.amount)} vs allocations ${money(sum)} (off ${money(diff)})`, meta: `${allocs.length} allocation(s)` });
    }
  }
  set("10", codedTxns.length, v10);

  // ── 11 & 12: live PNI completeness ─────────────────────────────────────────
  // When a specific LLC is selected, a null-LLC row can't be attributed to it,
  // so it only surfaces under "All Entities" (scopeSet null → inScope is true).
  const pniInScope = scopeSet ? pnis.filter((t) => inScope(t.llc_id)) : pnis;
  set("11", pniInScope.length, pniInScope
    .filter((t) => t.llc_id == null)
    .map((t) => ({ key: t.id, primary: `PNI ${money(t.amount)} — ${resName(t.resident_id)}`, secondary: "no LLC", meta: t.transaction_date || "" })));
  set("12", pniInScope.length, pniInScope
    .filter((t) => t.resident_id == null)
    .map((t) => ({ key: t.id, primary: `PNI ${money(t.amount)}`, secondary: "no resident", meta: `${t.reference_number || ""} ${t.transaction_date || ""}`.trim() })));

  // ── 13: invoice balance ≠ total − amount_paid − credits − write-offs ───────
  // NOTE: the spec wrote "balance = total − amount_paid". Extended to also
  // subtract credits_applied and write_offs_applied per CLAUDE.md §17 — without
  // it every invoice carrying a legitimate credit or write-off false-positives.
  const invInScope = invoices.filter((inv) => inScope(inv.llc_id));
  const v13 = [];
  for (const inv of invInScope) {
    const expected = round2(num(inv.total) - num(inv.amount_paid) - num(inv.credits_applied) - num(inv.write_offs_applied));
    const diff = round2(num(inv.balance) - expected);
    if (Math.abs(diff) > CENTS) {
      v13.push({ key: inv.id, primary: `Invoice ${inv.number || String(inv.id).slice(0, 8)}`, secondary: `balance ${money(inv.balance)} vs expected ${money(expected)} (off ${money(diff)})`, meta: `total ${money(inv.total)} · paid ${money(inv.amount_paid)} · credits ${money(inv.credits_applied)} · write-offs ${money(inv.write_offs_applied)}` });
    }
  }
  set("13", invInScope.length, v13);

  // ── 14: invoice amount_paid ≠ sum of its non-deleted payments ──────────────
  const paidByInvoice = new Map();
  for (const p of payments) {
    if (!p.invoice_id) continue;
    paidByInvoice.set(p.invoice_id, round2((paidByInvoice.get(p.invoice_id) || 0) + num(p.amount)));
  }
  const v14 = [];
  for (const inv of invInScope) {
    const summed = round2(paidByInvoice.get(inv.id) || 0);
    const diff = round2(num(inv.amount_paid) - summed);
    if (Math.abs(diff) > CENTS) {
      v14.push({ key: inv.id, primary: `Invoice ${inv.number || String(inv.id).slice(0, 8)}`, secondary: `amount-paid ${money(inv.amount_paid)} vs payments ${money(summed)} (off ${money(diff)})`, meta: `status ${inv.status || "?"}` });
    }
  }
  set("14", invInScope.length, v14);

  // ── 15: payment linked to a transaction that isn't reconciled ──────────────
  let scanned15 = 0;
  const v15 = [];
  for (const p of payments) {
    if (!p.bank_transaction_id || !inScope(p.llc_id)) continue;
    scanned15 += 1;
    const b = btById.get(p.bank_transaction_id);
    if (b && b.status !== "reconciled") {
      v15.push({ key: p.id, primary: `Payment ${money(p.amount)} — ${resName(p.resident_id)}`, secondary: `linked transaction status is '${b.status}'`, meta: depositLabel(b) });
    }
  }
  set("15", scanned15, v15);

  // ── 16: Worker Advance (150) allocation with no staff member ───────────────
  // Scope worker-advance allocations by their transaction's LLC (fallback: facility LLC).
  const scoped16 = allocations.filter((a) => {
    if (!workerAdvCategoryIds.has(a.expense_category_id)) return false;
    const b = btById.get(a.bank_transaction_id);
    const llc = b ? b.llc_id : facLlc(a.facility_id);
    return inScope(llc);
  });
  const v16 = scoped16
    .filter((a) => a.staff_id == null)
    .map((a) => ({ key: a.id, primary: `Worker Advance ${money(a.amount)}`, secondary: "no staff member attached", meta: facilityById.get(a.facility_id)?.name || "" }));
  set("16", scoped16.length, v16);

  return results;
}

// ── small formatting helpers (display only) ──────────────────────────────────
function money(n) {
  const v = num(n);
  return v.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** A deposit's human label: cleaned description (or amount) + date. */
function depositLabel(b) {
  const desc = (b.description || "").replace(/\s+/g, " ").trim();
  const short = desc.length > 64 ? `${desc.slice(0, 64)}…` : desc;
  return short || `${money(b.amount)} ${b.transaction_date || ""}`.trim();
}

export { CENTS, DATE_GAP_DAYS, referenceTokens, refMatchesToken, normRef, GENERIC_REFS };
