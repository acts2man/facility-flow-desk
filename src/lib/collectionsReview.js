/**
 * collectionsReview — pure model behind the "Collections Review" report
 * (Financial Reports → Collections). A meeting report: walk each past-due
 * account one by one with the accountant, with every collection effort and
 * its full notes.
 *
 * READ-ONLY. Nothing here writes; the component only reads rows the page
 * already loads (or loads itself) and renders this model.
 *
 * Definitions (owner spec, 2026-10-16):
 *
 *   Past-due invoice  — balance > 0, due_date < today (Pacific), status not
 *                       void/draft/credit_memo/write_off/paid, invoice_type not
 *                       credit_memo, not soft-deleted. A collections hold does
 *                       NOT exclude it (the account is still past due); the
 *                       hold date is shown on the row instead.
 *   Bucket            — days past due_date: 1-30, 31-90, 91-180, 181+.
 *                       Summary totals bucket each INVOICE; an account's own
 *                       bucket is that of its OLDEST past-due invoice.
 *   Account           — one resident + one payer alias.
 *   Payer group       — non-MasterCare, or MasterCare (payer_alias.
 *                       collections_track = 'mastercare') split by canonical
 *                       into Long-Term and Recuperative. Groups are never
 *                       summed together.
 *   Recently recovered — an account with (a) a completed, non-deleted payment
 *                       in the last 30 days applied to an invoice that was
 *                       already past due on the payment date, AND (b) at
 *                       least one collection_effort for that resident (same
 *                       payer, or payer blank) dated STRICTLY BEFORE that
 *                       payment's date — a same-day effort usually just
 *                       records the payment (owner rule, 2026-10-16). "Remaining"
 *                       is the account's past-due balance today: 0 = PAID IN
 *                       FULL.
 *
 * Effort → account: collection_effort.resident_id / payer_alias_id are often
 * blank and are then inherited from the effort's collection_case. An effort
 * whose payer is blank on both sits under every account of that resident and
 * is marked `payerUnknown`. An account with no effort for its own payer but
 * efforts under ANOTHER payer of the same resident carries those in
 * `otherPayerEfforts`, shown separately so nothing is hidden.
 */

export const REVIEW_BUCKETS = ["1-30", "31-90", "91-180", "181+"];

export const PAYER_GROUPS = {
  non_mc:          { key: "non_mc",          label: "Non-MasterCare",          mastercare: false },
  mc_long_term:    { key: "mc_long_term",    label: "MasterCare Long-Term",    mastercare: true },
  mc_recuperative: { key: "mc_recuperative", label: "MasterCare Recuperative", mastercare: true },
  mc_other:        { key: "mc_other",        label: "MasterCare (other)",      mastercare: true },
};
const GROUP_ORDER = ["non_mc", "mc_long_term", "mc_recuperative", "mc_other"];

const EXCLUDED_STATUSES = new Set(["void", "draft", "credit_memo", "write_off", "paid"]);

export const RECOVERY_WINDOW_DAYS = 30;
export const LONG_NOTE_CHARS = 400;

/** Whole days from date string `a` to date string `b` ('YYYY-MM-DD'). */
export function daysBetween(a, b) {
  const pa = String(a).slice(0, 10).split("-").map(Number);
  const pb = String(b).slice(0, 10).split("-").map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

/** 'YYYY-MM-DD' minus n days. */
export function minusDays(date, n) {
  const [y, m, d] = String(date).slice(0, 10).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d - n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

export function reviewBucket(dueDate, today) {
  const dpd = daysBetween(dueDate, today);
  if (dpd <= 0) return null;
  if (dpd <= 30) return "1-30";
  if (dpd <= 90) return "31-90";
  if (dpd <= 180) return "91-180";
  return "181+";
}

export function isReviewPastDue(inv, today) {
  if (!inv || inv.is_soft_deleted) return false;
  if (EXCLUDED_STATUSES.has(inv.status)) return false;
  if (inv.invoice_type === "credit_memo") return false;
  if (!(Number(inv.balance) > 0)) return false;
  if (!inv.due_date) return false;
  return String(inv.due_date).slice(0, 10) < today;
}

export function payerGroupOf(alias) {
  if (alias?.collections_track !== "mastercare") return "non_mc";
  if (alias.canonical === "mastercare_long_term") return "mc_long_term";
  if (alias.canonical === "mastercare_recuperative") return "mc_recuperative";
  return "mc_other";
}

/** Groups visible for a toggle state. OFF = non-MasterCare only. */
export function visibleGroups(includeMasterCare) {
  return includeMasterCare ? GROUP_ORDER : ["non_mc"];
}

const accountKey = (residentId, payerId) => `${residentId || "none"}|${payerId || "none"}`;
const round2 = (n) => Math.round(n * 100) / 100;

function emptyBuckets() {
  return Object.fromEntries(REVIEW_BUCKETS.map(b => [b, { total: 0, count: 0 }]));
}

function byDateDesc(a, b) {
  const d = String(b.contact_date || "").localeCompare(String(a.contact_date || ""));
  if (d !== 0) return d;
  return String(b.created_at || "").localeCompare(String(a.created_at || ""));
}

/**
 * Build the whole report model.
 *
 * @param {object} p
 * @param {object[]} p.invoices   accounting_invoice rows
 * @param {object[]} p.payments   accounting_payment rows (any; filtered here)
 * @param {object[]} p.cases      collection_case rows
 * @param {object[]} p.efforts    collection_effort rows
 * @param {object[]} p.promises   promise_to_pay rows that are real promises
 * @param {object[]} p.plans      collection_payment_plan rows
 * @param {object}   p.aliasMap   payer_alias by id
 * @param {string}   p.today      'YYYY-MM-DD' (Pacific)
 * @param {boolean}  p.includeMasterCare
 * @param {object}   [p.filters]  { llcCodes:Set|null, llcCode, facilityId, bucket, residentId }
 */
export function buildCollectionsReview({
  invoices = [], payments = [], cases = [], efforts = [], promises = [], plans = [],
  aliasMap = {}, today, includeMasterCare = false, filters = {},
}) {
  const groupsShown = new Set(visibleGroups(includeMasterCare));
  const { llcCodes = null, llcCode = "all", facilityId = "all", bucket = "all", residentId = null } = filters;

  const invoiceInScope = (inv) =>
    (!llcCodes || llcCodes.has(inv.llc_id)) &&
    (llcCode === "all" || inv.llc_id === llcCode) &&
    (facilityId === "all" || inv.facility_id === facilityId) &&
    (!residentId || inv.resident_id === residentId) &&
    groupsShown.has(payerGroupOf(aliasMap[inv.payer_alias_id]));

  // ── effort / case / promise / plan indexes ──
  const caseById = Object.fromEntries(cases.map(c => [c.id, c]));
  const casesByResident = {};
  for (const c of cases) (casesByResident[c.resident_id] ||= []).push(c);

  const effortsByResident = {};
  for (const e of efforts) {
    const c = caseById[e.collection_case_id];
    const rid = e.resident_id || c?.resident_id;
    if (!rid) continue;
    const pid = e.payer_alias_id || c?.payer_alias_id || null;
    (effortsByResident[rid] ||= []).push({ ...e, _resident_id: rid, _payer_alias_id: pid });
  }

  const casesFor = (rid, pid) => (casesByResident[rid] || []).filter(c => !c.payer_alias_id || c.payer_alias_id === pid);
  const effortsFor = (rid, pid) => (effortsByResident[rid] || [])
    .filter(e => !e._payer_alias_id || e._payer_alias_id === pid)
    .map(e => ({ ...e, payerUnknown: !e._payer_alias_id }))
    .sort(byDateDesc);
  const otherPayerEffortsFor = (rid, pid) => (effortsByResident[rid] || [])
    .filter(e => e._payer_alias_id && e._payer_alias_id !== pid)
    .map(e => ({ ...e, otherPayerId: e._payer_alias_id }))
    .sort(byDateDesc);
  const promiseFor = (rid, pid, caseIds) => promises
    .filter(p => (p.collection_case_id && caseIds.has(p.collection_case_id)) ||
      (p.resident_id === rid && (!p.payer_alias_id || p.payer_alias_id === pid)))
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))[0] || null;
  const planFor = (rid, caseIds) => plans.find(pl => pl.status === "active" &&
    ((pl.collection_case_id && caseIds.has(pl.collection_case_id)) || (!pl.collection_case_id && pl.resident_id === rid))) || null;

  function decorate(acc) {
    const accCases = casesFor(acc.resident_id, acc.payer_alias_id);
    const caseIds = new Set(accCases.map(c => c.id));
    acc.cases = accCases;
    acc.caseFlag = accCases.length === 0 ? "NO COLLECTION CASE"
      : accCases.every(c => c.status === "closed") ? "CASES CLOSED ONLY" : null;
    acc.efforts = effortsFor(acc.resident_id, acc.payer_alias_id);
    acc.noEffort = acc.efforts.length === 0;
    acc.otherPayerEfforts = acc.noEffort ? otherPayerEffortsFor(acc.resident_id, acc.payer_alias_id) : [];
    acc.promise = promiseFor(acc.resident_id, acc.payer_alias_id, caseIds);
    acc.plan = planFor(acc.resident_id, caseIds);
    const open = accCases.filter(c => c.status !== "closed");
    acc.caseStatus = (open[0] || accCases[0])?.status || null;
    return acc;
  }

  // ── past-due accounts ──
  const pastDue = invoices.filter(i => isReviewPastDue(i, today));
  const pastDueByAccount = {};
  for (const inv of pastDue) {
    const k = accountKey(inv.resident_id, inv.payer_alias_id);
    (pastDueByAccount[k] ||= []).push(inv);
  }

  const groups = {};
  for (const g of visibleGroups(includeMasterCare)) {
    groups[g] = { ...PAYER_GROUPS[g], buckets: emptyBuckets(), total: 0, invoiceCount: 0, residentIds: new Set(), accounts: [] };
  }

  for (const [k, allInvs] of Object.entries(pastDueByAccount)) {
    const invs = allInvs.filter(invoiceInScope);
    if (invs.length === 0) continue;
    const g = groups[payerGroupOf(aliasMap[invs[0].payer_alias_id])];
    if (!g) continue;
    invs.sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
    const rows = invs.map(i => ({ ...i, bucket: reviewBucket(i.due_date, today), daysPastDue: daysBetween(i.due_date, today) }));
    for (const r of rows) {
      g.buckets[r.bucket].total += Number(r.balance);
      g.buckets[r.bucket].count += 1;
      g.total += Number(r.balance);
      g.invoiceCount += 1;
      g.residentIds.add(r.resident_id);
    }
    const acc = decorate({
      key: k,
      resident_id: invs[0].resident_id,
      payer_alias_id: invs[0].payer_alias_id,
      group: g.key,
      invoices: rows,
      total: round2(rows.reduce((s, r) => s + Number(r.balance), 0)),
      oldestDue: rows[0].due_date,
      bucket: rows[0].bucket,
      facilityIds: [...new Set(rows.map(r => r.facility_id).filter(Boolean))],
      llcCodes: [...new Set(rows.map(r => r.llc_id).filter(Boolean))],
      holdUntil: rows.map(r => r.collections_hold_until).filter(h => h && h >= today).sort().pop() || null,
    });
    g.accounts.push(acc);
  }

  const groupList = visibleGroups(includeMasterCare).map(key => {
    const g = groups[key];
    for (const b of REVIEW_BUCKETS) g.buckets[b].total = round2(g.buckets[b].total);
    g.total = round2(g.total);
    g.residentCount = g.residentIds.size;
    delete g.residentIds;
    // Oldest first (the meeting walks the worst accounts first), then largest.
    g.accounts.sort((a, b) => String(a.oldestDue).localeCompare(String(b.oldestDue)) || b.total - a.total);
    g.shownAccounts = bucket === "all" ? g.accounts : g.accounts.filter(a => a.bucket === bucket);
    return g;
  }).filter(g => g.key !== "mc_other" || g.invoiceCount > 0);

  // ── recently recovered ──
  const since = minusDays(today, RECOVERY_WINDOW_DAYS);
  const invoiceById = Object.fromEntries(invoices.map(i => [i.id, i]));
  const recoveredByAccount = {};
  for (const p of payments) {
    if (p.is_soft_deleted || p.status !== "completed") continue;
    if (!p.payment_date || p.payment_date < since || p.payment_date > today) continue;
    const inv = invoiceById[p.invoice_id];
    if (!inv || !inv.due_date || !(String(inv.due_date).slice(0, 10) < p.payment_date)) continue;
    if (!invoiceInScope(inv)) continue;
    const k = accountKey(inv.resident_id, inv.payer_alias_id);
    (recoveredByAccount[k] ||= { inv, payments: [] }).payments.push({ ...p, invoice: inv });
  }
  const recoveredGroups = visibleGroups(includeMasterCare).map(key => ({ ...PAYER_GROUPS[key], accounts: [] }));
  const recIndex = Object.fromEntries(recoveredGroups.map(g => [g.key, g]));
  for (const [k, { inv, payments: pays }] of Object.entries(recoveredByAccount)) {
    const g = recIndex[payerGroupOf(aliasMap[inv.payer_alias_id])];
    if (!g) continue;
    pays.sort((a, b) => String(b.payment_date).localeCompare(String(a.payment_date)));
    // Rule (b): some effort (same payer or payer blank) dated strictly before
    // a qualifying payment's date. The latest payment is the loosest bound.
    const effortDates = effortsFor(inv.resident_id, inv.payer_alias_id).map(e => e.contact_date).filter(Boolean);
    if (!effortDates.some(d => String(d).slice(0, 10) < pays[0].payment_date)) continue;
    const remainingInvs = (pastDueByAccount[k] || []).filter(invoiceInScope);
    const remaining = round2(remainingInvs.reduce((s, i) => s + Number(i.balance), 0));
    g.accounts.push(decorate({
      key: k,
      resident_id: inv.resident_id,
      payer_alias_id: inv.payer_alias_id,
      group: g.key,
      payments: pays,
      paidTotal: round2(pays.reduce((s, p) => s + Number(p.amount || 0), 0)),
      lastPaymentDate: pays[0].payment_date,
      remaining,
      recoveryStatus: remaining > 0 ? "PARTIAL" : "PAID IN FULL",
      facilityIds: [...new Set(pays.map(p => p.invoice.facility_id).filter(Boolean))],
      llcCodes: [...new Set(pays.map(p => p.invoice.llc_id).filter(Boolean))],
    }));
  }
  for (const g of recoveredGroups) g.accounts.sort((a, b) => String(b.lastPaymentDate).localeCompare(String(a.lastPaymentDate)));

  return {
    today,
    since,
    includeMasterCare,
    groups: groupList,
    recovered: recoveredGroups.filter(g => g.key !== "mc_other" || g.accounts.length > 0),
  };
}

// ── shared labels for screen, print and CSV ──

export function promiseLabel(acc) {
  const parts = [];
  if (acc.plan) {
    const amt = acc.plan.expected_amount != null ? ` $${Number(acc.plan.expected_amount).toFixed(2)}` : "";
    parts.push(`Plan: ${String(acc.plan.kind || "active").replace(/_/g, " ")}${amt}${acc.plan.frequency ? ` ${acc.plan.frequency}` : ""}`);
  }
  if (acc.promise) {
    const amt = acc.promise.amount != null ? ` $${Number(acc.promise.amount).toFixed(2)}` : "";
    parts.push(`Promise ${acc.promise.status || "pending"}${amt}${acc.promise.promise_date ? ` by ${acc.promise.promise_date}` : ""}`);
  }
  if (acc.caseStatus === "payment_plan" && !acc.plan) parts.push("Case: payment plan");
  if (acc.caseStatus === "promise_to_pay" && !acc.promise) parts.push("Case: promise to pay");
  return parts.join(" · ") || "None";
}

/**
 * CSV rows for the model: one row per effort (account columns repeated), or
 * one row with "NO EFFORT LOGGED", plus one row per effort logged under another
 * payer (effort_under_other_payer filled). Full notes, never truncated.
 * @param {object} model  buildCollectionsReview() output
 * @param {(acc) => {resident, homes, llcs, payer}} names
 * @param {(payerAliasId) => string} [otherPayerName]  label for efforts under another payer
 */
export function collectionsReviewCsvRows(model, names, otherPayerName = () => "") {
  const rows = [];
  const effortCols = (e) => e ? {
    effort_date: e.contact_date || "",
    method: e.contact_method || "",
    outcome: e.outcome || "",
    performed_by: e.performed_by || "",
    amount_collected: e.amount_collected ?? "",
    promised_amount: e.promised_amount ?? "",
    follow_up_date: e.follow_up_date || "",
    notes: e.notes || "",
    effort_under_other_payer: e.otherPayerId ? (otherPayerName(e.otherPayerId) || e.otherPayerId) : "",
  } : {
    effort_date: "", method: "", outcome: "NO EFFORT LOGGED", performed_by: "",
    amount_collected: "", promised_amount: "", follow_up_date: "", notes: "", effort_under_other_payer: "",
  };
  const push = (section, acc, extra) => {
    const n = names(acc);
    const base = {
      section,
      resident: n.resident,
      home: n.homes,
      llc: n.llcs,
      payer: n.payer,
      ...extra,
      plan_promise: promiseLabel(acc),
      case_flag: acc.caseFlag || "",
    };
    if (acc.efforts.length === 0) rows.push({ ...base, ...effortCols(null) });
    else for (const e of acc.efforts) rows.push({ ...base, ...effortCols(e) });
    for (const e of acc.otherPayerEfforts || []) rows.push({ ...base, ...effortCols(e) });
  };
  for (const g of model.groups) {
    for (const acc of g.shownAccounts) {
      push(`Past due — ${g.label}`, acc, {
        total_past_due: acc.total.toFixed(2),
        oldest_due_date: acc.oldestDue,
        bucket: acc.bucket,
        invoices: acc.invoices.map(i => `${i.number || i.id} due ${i.due_date} $${Number(i.balance).toFixed(2)}`).join("; "),
        last_payment_date: "", payments_last_30d: "", recovery_status: "",
      });
    }
  }
  for (const g of model.recovered) {
    for (const acc of g.accounts) {
      push(`Recently Recovered — ${g.label}`, acc, {
        total_past_due: acc.remaining.toFixed(2),
        oldest_due_date: "", bucket: "",
        invoices: acc.payments.map(p => `${p.invoice.number || p.invoice_id} paid ${p.payment_date} $${Number(p.amount).toFixed(2)}`).join("; "),
        last_payment_date: acc.lastPaymentDate,
        payments_last_30d: acc.paidTotal.toFixed(2),
        recovery_status: acc.recoveryStatus,
      });
    }
  }
  return rows;
}
