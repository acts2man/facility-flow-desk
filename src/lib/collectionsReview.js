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
 *   Recently recovered — STRICT rule (owner, 2026-11-01). An account with
 *                       (a) a completed, non-deleted CARE payment dated in
 *                       the last 30 days (Pacific: today-30 … today) applied
 *                       to an invoice that was already past due on the
 *                       payment date, AND (b) at least one collection_effort
 *                       for that resident (same payer, or payer blank — the
 *                       payer comes from the effort's case when blank, so the
 *                       weekly MasterCare report send counts, owner Option A)
 *                       dated INSIDE THAT SAME 30-day window AND STRICTLY
 *                       BEFORE the latest such payment. A same-day effort
 *                       usually just records the payment and does not count;
 *                       an effort older than the window does not count; an
 *                       invoice resend never counts (owner, 2026-11-03,
 *                       isResendEffort).
 *                       "Remaining" is the account's past-due balance today:
 *                       0 = PAID IN FULL.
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
/** An effort's amount_collected is "backed" by a payment of the same amount within this many days. */
export const EFFORT_PAYMENT_MATCH_DAYS = 7;
/** Promise evidence: payments received from the promise date through this many days after. */
export const PROMISE_EVIDENCE_DAYS = 14;

/** Whole days from date string `a` to date string `b` ('YYYY-MM-DD'). */
export function daysBetween(a, b) {
  const pa = String(a).slice(0, 10).split("-").map(Number);
  const pb = String(b).slice(0, 10).split("-").map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

/** Completed, non-deleted, care (non-fee) payment — the only rows that count as money received. */
export function isReceivedPayment(p) {
  if (!p || p.is_soft_deleted || p.status !== "completed") return false;
  const kind = String(p.payment_kind ?? "").trim();
  return kind === "" || kind === "care";
}

const cents = (n) => Math.round(Number(n || 0) * 100);

/**
 * True when an effort says money was collected (amount_collected > 0) but no
 * received payment for that resident has the same amount within
 * EFFORT_PAYMENT_MATCH_DAYS of the effort date (either side). Display only.
 */
export function effortHasNoMatchingPayment(effort, residentPayments = []) {
  if (!(Number(effort?.amount_collected) > 0) || !effort.contact_date) return false;
  const want = cents(effort.amount_collected);
  return !residentPayments.some(p => isReceivedPayment(p) && p.payment_date &&
    cents(p.amount) === want &&
    Math.abs(daysBetween(effort.contact_date, p.payment_date)) <= EFFORT_PAYMENT_MATCH_DAYS);
}

/**
 * Received payments for the resident (any invoice) dated from the promise date
 * through PROMISE_EVIDENCE_DAYS after it. Evidence only — never changes the
 * stored promise status.
 */
export function promisePaymentEvidence(promise, residentPayments = []) {
  if (!promise?.promise_date) return { total: 0, payments: [] };
  const start = String(promise.promise_date).slice(0, 10);
  const end = plusDays(start, PROMISE_EVIDENCE_DAYS);
  const pays = residentPayments
    .filter(p => isReceivedPayment(p) && p.payment_date && p.payment_date >= start && p.payment_date <= end)
    .sort((a, b) => String(a.payment_date).localeCompare(String(b.payment_date)));
  return { total: round2(pays.reduce((s, p) => s + Number(p.amount || 0), 0)), payments: pays };
}

/**
 * The note text the collections resend dialogs write (SendReminderDialog:
 * "Invoice reminder resent: <numbers>."; SendGroupReminderDialog: "Invoice
 * reminder resent to <email> as part of a recipient batch: …"). On live,
 * 2026-11-03: 83 efforts, all email / other, every one starting with this.
 */
export const RESEND_NOTE_PREFIX = "invoice reminder resent";

/**
 * An invoice resend (owner, 2026-11-03): outcome 'reminder_resent' (the
 * explicit marker PR #994 adds) OR a note that starts with the resend dialogs'
 * text. Works with or without #994: before it, resends carry outcome 'other'
 * and are recognised by the note. A hand-written email ("resent invoice",
 * "sent reminder…") is NOT a resend here and keeps counting.
 */
export function isResendEffort(e) {
  if (!e) return false;
  if (e.outcome === "reminder_resent") return true;
  return String(e.notes || "").trim().toLowerCase().startsWith(RESEND_NOTE_PREFIX);
}

/**
 * Recently Recovered rule (b), strict: some effort dated on/after `since`
 * (the 30-day window start) AND strictly before `latestPaymentDate`.
 * Same-day efforts and efforts older than the window do not count.
 * An invoice resend never counts (owner, 2026-11-03); a call, text, written
 * email or the weekly MasterCare report send still does.
 */
export function hasQualifyingRecoveryEffort(efforts, latestPaymentDate, since) {
  return (efforts || []).some(e => {
    if (isResendEffort(e)) return false;
    const d = e?.contact_date ? String(e.contact_date).slice(0, 10) : null;
    return !!d && d >= since && d < latestPaymentDate;
  });
}

/** Recently Recovered counts per visible payer group, for the summary line. */
export function recoveredSummary(model) {
  return (model?.recovered || []).map(g => ({ key: g.key, label: g.label, count: g.accounts.length }));
}

/** 'YYYY-MM-DD' plus n days. */
export function plusDays(date, n) {
  return minusDays(date, -n);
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
  aliasMap = {}, today, includeMasterCare = false, filters = {}, contactFloorByTrack = {},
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
  const paymentsByResident = {};
  for (const p of payments) if (p.resident_id) (paymentsByResident[p.resident_id] ||= []).push(p);
  const flagEffort = (e) => ({ ...e, noMatchingPayment: effortHasNoMatchingPayment(e, paymentsByResident[e._resident_id] || []) });

  const promisesFor = (rid, pid, caseIds) => promises
    .filter(p => (p.collection_case_id && caseIds.has(p.collection_case_id)) ||
      (p.resident_id === rid && (!p.payer_alias_id || p.payer_alias_id === pid)))
    .sort((a, b) => String(b.promise_date || "").localeCompare(String(a.promise_date || "")) ||
      String(b.created_at || "").localeCompare(String(a.created_at || "")))
    .map(p => ({ ...p, evidence: promisePaymentEvidence(p, paymentsByResident[rid] || []) }));
  // Every ACTIVE arrangement for the resident (by the plan's own resident, or its case's).
  const plansFor = (rid) => plans.filter(pl => pl.status === "active" &&
    (pl.resident_id === rid || caseById[pl.collection_case_id]?.resident_id === rid));

  function decorate(acc) {
    const accCases = casesFor(acc.resident_id, acc.payer_alias_id);
    const caseIds = new Set(accCases.map(c => c.id));
    acc.cases = accCases;
    acc.caseFlag = accCases.length === 0 ? "NO COLLECTION CASE"
      : accCases.every(c => c.status === "closed") ? "CASES CLOSED ONLY" : null;
    acc.efforts = effortsFor(acc.resident_id, acc.payer_alias_id).map(flagEffort);
    acc.noEffort = acc.efforts.length === 0;
    // A payer track that is first worked N days past due (Kaiser / ILS / CalAIM:
    // 45, MasterCare: 45, program fast: 14) is not "no effort" before that day:
    // the queue has not handed it to anyone yet. Say when it will.
    acc.firstContactDue = null;
    if (acc.noEffort && acc.oldestDue) {
      const floor = Number(contactFloorByTrack[aliasMap[acc.payer_alias_id]?.collections_track]) || 0;
      if (floor > 0 && daysBetween(acc.oldestDue, today) < floor) {
        acc.firstContactDue = minusDays(acc.oldestDue, -floor);
        acc.firstContactFloor = floor;
        acc.noEffort = false;
      }
    }
    acc.otherPayerEfforts = acc.efforts.length === 0 ? otherPayerEffortsFor(acc.resident_id, acc.payer_alias_id).map(flagEffort) : [];
    acc.noMatchingPaymentCount = acc.efforts.filter(e => e.noMatchingPayment).length;
    acc.promises = promisesFor(acc.resident_id, acc.payer_alias_id, caseIds);
    acc.promise = acc.promises[0] || null;
    acc.plans = plansFor(acc.resident_id);
    acc.plan = acc.plans[0] || null;
    const open = accCases.filter(c => c.status !== "closed");
    acc.caseStatus = (open[0] || accCases[0])?.status || null;
    // Last effort (newest dated effort for this account) and the case follow-up.
    const lastDated = acc.efforts.find(e => e.contact_date);
    acc.lastEffortDate = lastDated ? String(lastDated.contact_date).slice(0, 10) : null;
    acc.lastEffortDaysAgo = acc.lastEffortDate ? daysBetween(acc.lastEffortDate, today) : null;
    const followUps = open.map(c => c.next_follow_up_date).filter(Boolean).map(d => String(d).slice(0, 10)).sort();
    acc.nextFollowUp = followUps[0] || null;
    acc.followUpOverdue = !!acc.nextFollowUp && acc.nextFollowUp < today;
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
    if (!isReceivedPayment(p)) continue;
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
    // Rule (b), strict: an effort (same payer or payer blank) dated inside
    // the same 30-day window AND strictly before the latest qualifying payment.
    if (!hasQualifyingRecoveryEffort(effortsFor(inv.resident_id, inv.payer_alias_id), pays[0].payment_date, since)) continue;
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

const usd = (n) => `$${Number(n || 0).toFixed(2)}`;
const humanize = (v) => String(v || "").replace(/_/g, " ");

/** One active arrangement, every field, FULL terms note. */
export function planLabel(pl) {
  const parts = [
    `${humanize(pl.kind) || "arrangement"}${pl.expected_amount != null ? ` ${usd(pl.expected_amount)}` : ""}${pl.frequency ? ` ${humanize(pl.frequency)}` : ""}`,
    pl.expected_day != null ? `day ${pl.expected_day}` : null,
    pl.starts_on ? `starts ${pl.starts_on}` : null,
    `consecutive misses ${pl.consecutive_misses ?? 0}`,
    `last met ${pl.last_met_period || "never"}`,
  ].filter(Boolean);
  return `${parts.join(" · ")}${pl.terms_note ? ` · Note: ${pl.terms_note}` : ""}`;
}

/** One promise: stored status (labelled as recorded) + payment evidence. */
export function promiseLine(pr) {
  const head = `Promise ${pr.amount != null ? usd(pr.amount) : ""}${pr.promise_date ? ` by ${pr.promise_date}` : ""} — status as recorded: ${pr.status || "pending"}`;
  const ev = pr.evidence || { total: 0, payments: [] };
  const evText = ev.payments.length
    ? `${usd(ev.total)} on ${ev.payments.map(p => `${p.payment_date} (${usd(p.amount)})`).join(", ")}`
    : "none found";
  return `${head} · Payments received within ${PROMISE_EVIDENCE_DAYS} days after the promise date (any invoice): ${evText}`;
}

/** Short header line: arrangement / latest promise. */
export function promiseLabel(acc) {
  const parts = [];
  if (acc.plan) {
    parts.push(`Payment arrangement: ${humanize(acc.plan.kind) || "active"}${acc.plan.expected_amount != null ? ` ${usd(acc.plan.expected_amount)}` : ""}${acc.plan.frequency ? ` ${humanize(acc.plan.frequency)}` : ""}`);
  }
  if (acc.promise) {
    parts.push(`Promise ${acc.promise.amount != null ? usd(acc.promise.amount) : ""}${acc.promise.promise_date ? ` by ${acc.promise.promise_date}` : ""} (status as recorded: ${acc.promise.status || "pending"})`);
  }
  if (acc.caseStatus === "payment_plan" && !acc.plan) parts.push("Case: payment plan");
  if (acc.caseStatus === "promise_to_pay" && !acc.promise) parts.push("Case: promise to pay");
  return parts.join(" · ") || "None";
}

/** "Last effort: <date> (<N> days ago)" or "Last effort: none". */
export function lastEffortLabel(acc) {
  return acc.lastEffortDate
    ? `Last effort: ${acc.lastEffortDate} (${acc.lastEffortDaysAgo} day${acc.lastEffortDaysAgo === 1 ? "" : "s"} ago)`
    : "Last effort: none";
}

/** "Next follow-up: <date>[ OVERDUE]" or "Next follow-up: not set". */
export function followUpLabel(acc) {
  return acc.nextFollowUp ? `Next follow-up: ${acc.nextFollowUp}${acc.followUpOverdue ? " OVERDUE" : ""}` : "Next follow-up: not set";
}

/**
 * What to say for an account with no effort: red "NO EFFORT LOGGED", or, while
 * the payer's first-contact day has not come, when that day is.
 */
export function noEffortLabel(acc) {
  if (acc?.firstContactDue) {
    return `Not worked yet - first contact due ${acc.firstContactDue} (${acc.firstContactFloor} days past due)`;
  }
  return "NO EFFORT LOGGED";
}

/**
 * CSV rows for the model: one row per effort (account columns repeated), or
 * one row with "NO EFFORT LOGGED", plus one row per effort logged under another
 * payer (effort_under_other_payer filled). Full notes, full arrangement terms
 * notes, and every promise with its recorded status and payment evidence.
 * @param {object} model  buildCollectionsReview() output
 * @param {(acc) => {resident, homes, llcs, payer}} names
 * @param {(payerAliasId) => string} [otherPayerName]  label for efforts under another payer
 */
export function collectionsReviewCsvRows(model, names, otherPayerName = () => "") {
  const rows = [];
  const effortCols = (e, acc = null) => e ? {
    effort_date: e.contact_date || "",
    method: e.contact_method || "",
    outcome: e.outcome || "",
    performed_by: e.performed_by || "",
    amount_collected: e.amount_collected ?? "",
    promised_amount: e.promised_amount ?? "",
    follow_up_date: e.follow_up_date || "",
    notes: e.notes || "",
    effort_under_other_payer: e.otherPayerId ? (otherPayerName(e.otherPayerId) || e.otherPayerId) : "",
    effort_flag: e.noMatchingPayment ? "No matching payment found" : "",
  } : {
    effort_date: "", method: "", outcome: noEffortLabel(acc), performed_by: "",
    amount_collected: "", promised_amount: "", follow_up_date: "", notes: "", effort_under_other_payer: "", effort_flag: "",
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
      payment_arrangement: (acc.plans || []).map(planLabel).join(" | "),
      promises: (acc.promises || []).map(promiseLine).join(" | "),
      last_effort: lastEffortLabel(acc),
      next_follow_up: followUpLabel(acc),
      case_flag: acc.caseFlag || "",
    };
    if (acc.efforts.length === 0) rows.push({ ...base, ...effortCols(null, acc) });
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

/**
 * One card per resident: the accounts of one section (one row per payer) gathered
 * under their resident, in the order the section already sorts them (oldest due
 * first), so the resident with the oldest past-due payer comes first.
 */
export function groupAccountsByResident(accounts = []) {
  const byResident = new Map();
  for (const acc of accounts) {
    const key = acc.resident_id || `none:${acc.key}`;
    if (!byResident.has(key)) {
      byResident.set(key, { key, resident_id: acc.resident_id || null, accounts: [], total: 0, oldestDue: null, notWorked: 0 });
    }
    const r = byResident.get(key);
    r.accounts.push(acc);
    r.total += Number(acc.total) || 0;
    if (acc.oldestDue && (!r.oldestDue || acc.oldestDue < r.oldestDue)) r.oldestDue = acc.oldestDue;
    if (acc.noEffort) r.notWorked += 1;
  }
  return [...byResident.values()];
}

/**
 * The plain status of ONE payer's past-due balance:
 *   not_worked - due for contact and no attempt logged (red)
 *   waiting    - inside the payer's contact window, first contact due on a date (grey)
 *   worked     - at least one attempt logged (green), with the last one's date
 */
export function payerWorkStatus(acc, fmt = (d) => d) {
  if (acc?.noEffort) return { kind: "not_worked", label: "Not worked - no attempt logged" };
  if (acc?.firstContactDue) return { kind: "waiting", label: `Not due for contact yet - first contact ${fmt(acc.firstContactDue)}` };
  if (acc?.lastEffortDate) {
    const n = acc.lastEffortDaysAgo;
    return { kind: "worked", label: `Worked - last attempt ${fmt(acc.lastEffortDate)} (${n} day${n === 1 ? "" : "s"} ago)` };
  }
  return { kind: "worked", label: "Worked" };
}

/**
 * The resident's OTHER payers with an open balance that are not rows on this card:
 * not yet due (for example Kaiser billed this month while the resident's portion
 * is late), or past due in another section (MasterCare). `pastDue` says how much
 * of it is past due, so a card names every payer the resident owes on.
 */
export function otherOpenPayers(residentId, invoices = [], excludePayerIds = [], today) {
  if (!residentId) return [];
  const skip = new Set(excludePayerIds);
  const out = new Map();
  for (const inv of invoices) {
    if (inv.resident_id !== residentId || skip.has(inv.payer_alias_id)) continue;
    if (inv.is_soft_deleted || EXCLUDED_STATUSES.has(inv.status) || inv.invoice_type === "credit_memo") continue;
    if (!(Number(inv.balance) > 0)) continue;
    const id = inv.payer_alias_id || "none";
    const row = out.get(id) || { payer_alias_id: inv.payer_alias_id || null, balance: 0, pastDue: 0, nextDue: null };
    row.balance += Number(inv.balance) || 0;
    if (isReviewPastDue(inv, today)) row.pastDue += Number(inv.balance) || 0;
    const d = inv.due_date ? String(inv.due_date).slice(0, 10) : null;
    if (d && (!row.nextDue || d < row.nextDue)) row.nextDue = d;
    out.set(id, row);
  }
  return [...out.values()];
}
