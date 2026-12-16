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
/** "Payments received" on each card: this many days back. */
export const RECENT_PAYMENTS_DAYS = 60;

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

/** A P&I (personal needs) deposit that counts toward a same-day payment total. */
export function isPniDeposit(t) {
  return !!t && t.txn_type === "deposit" && !t.voided_at && !t.deleted_at && !!t.transaction_date && Number(t.amount) > 0;
}

/**
 * Find what backs an effort's amount_collected, within EFFORT_PAYMENT_MATCH_DAYS
 * of the effort date (either side). Display only. In order:
 *   1. one received payment of exactly that amount;
 *   2. every received payment on ONE day adding up to it (one check split
 *      across several invoices);
 *   3. that day's payments plus that day's P&I deposits adding up to it
 *      (a payer who sends rent and personal-needs money together: $600 + $100).
 * Returns null when nothing matches, else { kind, date, payments, pniTotal }.
 */
export function matchEffortPayment(effort, residentPayments = [], residentPni = []) {
  if (!(Number(effort?.amount_collected) > 0) || !effort.contact_date) return null;
  const want = cents(effort.amount_collected);
  const near = (d) => d && Math.abs(daysBetween(effort.contact_date, d)) <= EFFORT_PAYMENT_MATCH_DAYS;
  const pays = residentPayments.filter(p => isReceivedPayment(p) && near(p.payment_date));
  const single = pays.find(p => cents(p.amount) === want);
  if (single) return { kind: "single", date: String(single.payment_date).slice(0, 10), payments: [single], pniTotal: 0 };
  const byDay = {};
  for (const p of pays) (byDay[String(p.payment_date).slice(0, 10)] ||= []).push(p);
  const pniByDay = {};
  for (const t of residentPni) {
    if (!isPniDeposit(t) || !near(t.transaction_date)) continue;
    const d = String(t.transaction_date).slice(0, 10);
    pniByDay[d] = (pniByDay[d] || 0) + cents(t.amount);
  }
  for (const d of Object.keys(byDay).sort()) {
    const sum = byDay[d].reduce((s, p) => s + cents(p.amount), 0);
    if (sum === want) return { kind: "same_day_total", date: d, payments: byDay[d], pniTotal: 0 };
    if (pniByDay[d] && sum + pniByDay[d] === want) {
      return { kind: "with_pni", date: d, payments: byDay[d], pniTotal: pniByDay[d] / 100 };
    }
  }
  return null;
}

/**
 * True when an effort says money was collected (amount_collected > 0) and
 * nothing in matchEffortPayment backs it. Display only.
 */
export function effortHasNoMatchingPayment(effort, residentPayments = [], residentPni = []) {
  if (!(Number(effort?.amount_collected) > 0) || !effort.contact_date) return false;
  return !matchEffortPayment(effort, residentPayments, residentPni);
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
 * The same promise saved more than once (same payer, amount and date) shows
 * once, newest row kept, with `copies` = how many rows and `statuses` = every
 * status they carry. Nothing is deleted. Newest promise first.
 */
export function dedupePromises(rows = []) {
  const sorted = [...rows].sort((a, b) =>
    String(b.promise_date || "").localeCompare(String(a.promise_date || "")) ||
    String(b.created_at || "").localeCompare(String(a.created_at || "")));
  const byKey = new Map();
  for (const p of sorted) {
    const k = `${p.payer_alias_id || ""}|${cents(p.amount)}|${String(p.promise_date || "").slice(0, 10)}`;
    const hit = byKey.get(k);
    if (hit) {
      hit.copies += 1;
      if (p.status && !hit.statuses.includes(p.status)) hit.statuses.push(p.status);
    } else {
      byKey.set(k, { ...p, copies: 1, statuses: p.status ? [p.status] : [] });
    }
  }
  return [...byKey.values()];
}

/** Plain words for a stored promise status. */
export const PROMISE_STATUS_WORDS = {
  pending: "Waiting (date not reached)",
  kept: "Kept",
  kept_late: "Kept, but late",
  partial: "Partly kept",
  broken: "Broken (not paid)",
  cancelled: "Cancelled",
  renegotiated: "Replaced by a new promise",
};
export function promiseStatusWords(status) {
  const s = status || "pending";
  return PROMISE_STATUS_WORDS[s] || String(s).replace(/_/g, " ");
}

/**
 * Where an active arrangement stands, from the columns the nightly check
 * keeps (consecutive_misses, last_met_period). Plain words + a kind for color.
 */
export function planStatus(pl, today) {
  if (!pl) return null;
  const misses = Number(pl.consecutive_misses) || 0;
  if (misses > 0) return { kind: "missed", label: `Missed - ${misses} payment${misses === 1 ? "" : "s"} in a row` };
  const starts = pl.starts_on ? String(pl.starts_on).slice(0, 10) : null;
  if (starts && today && starts > today) return { kind: "not_started", label: `Starts ${starts}` };
  if (pl.last_met_period) return { kind: "met", label: `On track - last payment met ${pl.last_met_period}` };
  return { kind: "waiting", label: "No payment due under it yet" };
}

/**
 * Who handles the money, from the resident and the account's billing profile:
 *   ceps        - CEPS / payee service (orange)
 *   conservator - conservator / public guardian (pink)
 *   trustee     - trustee / trust (its own tag)
 */
export function accountTags(resident, profiles = []) {
  const contacts = profiles.map(bp => String(bp.billing_contact_name || "")).join(" ").toLowerCase();
  const rel = String(resident?.responsible_party_relationship || "").toLowerCase();
  const relOther = String(resident?.responsible_party_relationship_other || "").toLowerCase();
  const tags = [];
  if (/\bceps\b|payee/.test(contacts) || resident?.income_payee_service === "ceps" || /payee/.test(relOther)) tags.push("ceps");
  if (rel === "conservator" || /conservator|public guardian/.test(contacts) || /conservator/.test(relOther)) tags.push("conservator");
  if (/trust/.test(contacts) || /trust/.test(relOther) || rel === "trustee") tags.push("trustee");
  return tags;
}
export const TAG_LABELS = { ceps: "CEPS / payee service", conservator: "Conservator", trustee: "Trustee", record_only: "Billed for the record only" };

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

/** A Billing - Collections note copied into the history (history, not work). */
export function isNoteEffort(e) {
  return e?.outcome === "note";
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
    if (isResendEffort(e) || isNoteEffort(e)) return false;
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
  pni = [], billingProfiles = [], residents = [], meetingNotes = [],
}) {
  const groupsShown = new Set(visibleGroups(includeMasterCare));
  const { llcCodes = null, llcCode = "all", facilityId = "all", bucket = "all", residentId = null, notWorkedOnly = false } = filters;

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
  const invoiceById = Object.fromEntries(invoices.map(i => [i.id, i]));
  // A payment's payer: its own payer_alias_id, else its invoice's.
  const paymentPayer = (p) => p.payer_alias_id || invoiceById[p.invoice_id]?.payer_alias_id || null;
  const paymentsByResident = {};
  for (const p of payments) if (p.resident_id) (paymentsByResident[p.resident_id] ||= []).push(p);
  const pniByResident = {};
  for (const t of pni) if (t.resident_id) (pniByResident[t.resident_id] ||= []).push(t);
  const flagEffort = (e) => {
    const m = matchEffortPayment(e, paymentsByResident[e._resident_id] || [], pniByResident[e._resident_id] || []);
    const out = { ...e, noMatchingPayment: Number(e.amount_collected) > 0 && !!e.contact_date && !m, paymentMatch: m };
    // The money came in, but on ANOTHER payer's invoice (an effort logged
    // under private pay for a MasterCare payment). Shown, never changed:
    // efforts are append-only.
    if (m && e._payer_alias_id) {
      const other = m.payments.map(paymentPayer).find(pp => pp && pp !== e._payer_alias_id);
      if (other && m.payments.every(p => paymentPayer(p) !== e._payer_alias_id)) out.paidToOtherPayerId = other;
    }
    return out;
  };

  // A promise belongs to the payer it names. Only a promise with NO payer
  // falls back to its case (or, with no case, to every payer of the
  // resident). A promise named for MasterCare but saved on the private-pay
  // case shows under MasterCare and says which case it sits on.
  const promisesFor = (rid, pid, caseIds) => {
    const rows = promises.filter(p => {
      if (p.payer_alias_id) return p.payer_alias_id === pid && (p.resident_id === rid || caseIds.has(p.collection_case_id));
      return (p.collection_case_id && caseIds.has(p.collection_case_id)) || (!p.collection_case_id && p.resident_id === rid);
    });
    return dedupePromises(rows)
      .map(p => {
        const casePayer = caseById[p.collection_case_id]?.payer_alias_id || null;
        return {
          ...p,
          evidence: promisePaymentEvidence(p, paymentsByResident[rid] || []),
          onOtherPayerCaseId: p.payer_alias_id && casePayer && casePayer !== p.payer_alias_id ? casePayer : null,
        };
      });
  };
  // Every ACTIVE arrangement for the resident (by the plan's own resident, or its case's).
  const plansFor = (rid) => plans.filter(pl => pl.status === "active" &&
    (pl.resident_id === rid || caseById[pl.collection_case_id]?.resident_id === rid));

  // Who pays this account, and the tags the meeting asked for.
  const residentById = Object.fromEntries(residents.map(r => [r.id, r]));
  const profilesByAccount = {};
  for (const bp of billingProfiles) {
    if (bp.is_soft_deleted || !bp.resident_id) continue;
    (profilesByAccount[accountKey(bp.resident_id, bp.payer_alias_id)] ||= []).push(bp);
  }
  const notesByResident = {};
  for (const n of meetingNotes) if (n.resident_id && !n.deleted_at) (notesByResident[n.resident_id] ||= []).push(n);
  for (const list of Object.values(notesByResident)) {
    list.sort((a, b) => String(b.created_at || b.created_date || "").localeCompare(String(a.created_at || a.created_date || "")));
  }
  const recentSince = minusDays(today, RECENT_PAYMENTS_DAYS);
  const recentPaymentsFor = (rid, pid) => (paymentsByResident[rid] || [])
    .filter(p => isReceivedPayment(p) && p.payment_date && p.payment_date >= recentSince && p.payment_date <= today && paymentPayer(p) === pid)
    .map(p => {
      const inv = invoiceById[p.invoice_id];
      return { ...p, invoiceNumber: inv?.number || null, invoiceDue: inv?.due_date || null,
        onOldInvoice: !!inv?.due_date && String(inv.due_date).slice(0, 10) < String(p.payment_date).slice(0, 10) };
    })
    .sort((a, b) => String(b.payment_date).localeCompare(String(a.payment_date)));

  function decorate(acc) {
    const accCases = casesFor(acc.resident_id, acc.payer_alias_id);
    const caseIds = new Set(accCases.map(c => c.id));
    acc.cases = accCases;
    acc.caseFlag = accCases.length === 0 ? "NO COLLECTION CASE"
      : accCases.every(c => c.status === "closed") ? "CASES CLOSED ONLY" : null;
    // A Billing - Collections note is copied into the history as outcome
    // 'note' (2026-12-16). It shows in the list but is not work: it never
    // clears "no effort" or sets the last-effort date. A note written from
    // this report's meeting box is already shown under Meeting notes, so its
    // history copy is left out here.
    acc.efforts = effortsFor(acc.resident_id, acc.payer_alias_id)
      .filter(e => !(isNoteEffort(e) && isMeetingNote({ body: e.notes })))
      .map(flagEffort);
    const workEfforts = acc.efforts.filter(e => !isNoteEffort(e));
    acc.noEffort = workEfforts.length === 0;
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
    acc.otherPayerEfforts = workEfforts.length === 0 ? otherPayerEffortsFor(acc.resident_id, acc.payer_alias_id).map(flagEffort) : [];
    acc.noMatchingPaymentCount = acc.efforts.filter(e => e.noMatchingPayment).length;
    acc.plans = plansFor(acc.resident_id);
    acc.plan = acc.plans[0] || null;
    const allPromises = promisesFor(acc.resident_id, acc.payer_alias_id, caseIds);
    // With an active arrangement, a promise made before it was agreed is
    // history: the arrangement's own met / missed status is what counts now.
    const planStart = acc.plan ? String(acc.plan.agreed_on || acc.plan.starts_on || acc.plan.created_at || "").slice(0, 10) : "";
    acc.promises = planStart ? allPromises.filter(p => String(p.promise_date || "") >= planStart) : allPromises;
    acc.olderPromises = planStart ? allPromises.filter(p => String(p.promise_date || "") < planStart) : [];
    acc.promise = acc.promises[0] || null;
    acc.planStatus = acc.plan ? planStatus(acc.plan, today) : null;
    acc.recentPayments = recentPaymentsFor(acc.resident_id, acc.payer_alias_id);
    const profiles = profilesByAccount[accountKey(acc.resident_id, acc.payer_alias_id)] || [];
    const activeProfiles = profiles.filter(bp => bp.status === "active");
    acc.billingContact = [...new Set((activeProfiles.length ? activeProfiles : profiles)
      .map(bp => String(bp.billing_contact_name || "").trim()).filter(Boolean))].join(" / ") || null;
    acc.tags = accountTags(residentById[acc.resident_id], activeProfiles.length ? activeProfiles : profiles);
    // Bill for the record only (2026-12-16): off the daily queue, reviewed quarterly.
    if (accCases.some(c => c.status !== "closed" && c.record_only_since)) acc.tags = [...(acc.tags || []), "record_only"];
    acc.meetingNotes = notesByResident[acc.resident_id] || [];
    const open = accCases.filter(c => c.status !== "closed");
    acc.caseStatus = (open[0] || accCases[0])?.status || null;
    // Last effort (newest dated effort for this account) and the case follow-up.
    const lastDated = workEfforts.find(e => e.contact_date);
    acc.lastEffortDate = lastDated ? String(lastDated.contact_date).slice(0, 10) : null;
    acc.lastEffortDaysAgo = acc.lastEffortDate ? daysBetween(acc.lastEffortDate, today) : null;
    const followUps = open.map(c => c.next_follow_up_date).filter(Boolean).map(d => String(d).slice(0, 10)).sort();
    acc.nextFollowUp = followUps[0] || null;
    acc.followUpOverdue = !!acc.nextFollowUp && acc.nextFollowUp < today;
    // A NEW past-due invoice nobody has worked yet: the account has older
    // attempts, but none since this invoice came due (and the payer's
    // first-contact day for it has come).
    acc.newInvoiceNotWorked = null;
    if (!acc.noEffort && acc.lastEffortDate && acc.invoices?.length) {
      const newest = acc.invoices[acc.invoices.length - 1];
      const due = String(newest.due_date || "").slice(0, 10);
      const floor = Number(contactFloorByTrack[aliasMap[acc.payer_alias_id]?.collections_track]) || 0;
      if (due && acc.lastEffortDate < due && daysBetween(due, today) >= Math.max(floor, 1)) {
        acc.newInvoiceNotWorked = { number: newest.number || null, due };
      }
    }
    acc.notWorked = acc.noEffort || !!acc.newInvoiceNotWorked;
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
    g.shownAccounts = g.accounts.filter(a => (bucket === "all" || a.bucket === bucket) && (!notWorkedOnly || a.notWorked));
    return g;
  }).filter(g => g.key !== "mc_other" || g.invoiceCount > 0);

  // ── recently recovered ──
  const since = minusDays(today, RECOVERY_WINDOW_DAYS);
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
    `missed in a row ${pl.consecutive_misses ?? 0}`,
    `last met ${pl.last_met_period || "never"}`,
  ].filter(Boolean);
  return `${parts.join(" · ")}${pl.terms_note ? ` · Note: ${pl.terms_note}` : ""}`;
}

/** "Promise $X by DATE" + "(saved N times)" when the same promise was saved more than once. */
export function promiseHead(pr) {
  return `Promised ${pr.amount != null ? usd(pr.amount) : ""}${pr.promise_date ? ` by ${pr.promise_date}` : ""}${pr.copies > 1 ? ` (saved ${pr.copies} times)` : ""}`;
}

/** The promise's status in plain words (every status when copies disagree). */
export function promiseStatusText(pr) {
  const statuses = pr.statuses?.length ? pr.statuses : [pr.status || "pending"];
  return statuses.map(promiseStatusWords).join(" / ");
}

/** One promise: plain status + what was actually paid after it. */
export function promiseLine(pr) {
  const ev = pr.evidence || { total: 0, payments: [] };
  const evText = ev.payments.length
    ? `${usd(ev.total)} paid (${ev.payments.map(p => `${p.payment_date} ${usd(p.amount)}`).join(", ")})`
    : "nothing paid";
  return `${promiseHead(pr)} - ${promiseStatusText(pr)} · In the ${PROMISE_EVIDENCE_DAYS} days after: ${evText}`;
}

/** Short header line: arrangement (with its met / missed status) or latest promise. */
export function promiseLabel(acc) {
  const parts = [];
  if (acc.plan) {
    const st = acc.planStatus || planStatus(acc.plan);
    parts.push(`Payment arrangement: ${humanize(acc.plan.kind) || "active"}${acc.plan.expected_amount != null ? ` ${usd(acc.plan.expected_amount)}` : ""}${acc.plan.frequency ? ` ${humanize(acc.plan.frequency)}` : ""}${st ? ` - ${st.label}` : ""}`);
  }
  if (acc.promise) {
    parts.push(`${promiseHead(acc.promise)} - ${promiseStatusText(acc.promise)}`);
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
    effort_flag: [e.noMatchingPayment ? "No matching payment found" : "", e.paidToOtherPayerId ? `Paid on a ${otherPayerName(e.paidToOtherPayerId) || "different payer"} invoice` : ""].filter(Boolean).join("; "),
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
      paid_by: acc.billingContact || "",
      tags: (acc.tags || []).map(t => TAG_LABELS[t]).join(", "),
      payment_arrangement: (acc.plans || []).map(pl => `${planLabel(pl)}${acc.planStatus ? ` (${acc.planStatus.label})` : ""}`).join(" | "),
      promises: (acc.promises || []).map(promiseLine).join(" | "),
      older_promises: (acc.olderPromises || []).map(promiseLine).join(" | "),
      payments_received_60d: (acc.recentPayments || []).map(p => `${p.payment_date} $${Number(p.amount).toFixed(2)}${p.invoiceNumber ? ` inv ${p.invoiceNumber}` : ""}`).join("; "),
      meeting_notes: (acc.meetingNotes || []).map(n => `${String(n.created_at || "").slice(0, 10)}: ${n.body || ""}`).join(" | "),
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
    if (acc.notWorked ?? acc.noEffort) r.notWorked += 1;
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
  if (acc?.newInvoiceNotWorked) {
    const n = acc.newInvoiceNotWorked;
    return { kind: "not_worked", label: `Not worked - newest invoice${n.number ? ` ${n.number}` : ""} (due ${fmt(n.due)}) has no attempt; last attempt ${fmt(acc.lastEffortDate)}` };
  }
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

/** Notes typed in the Collections Review meeting start with this (saved as Billing - Collections notes). */
export const MEETING_NOTE_PREFIX = "Collections review meeting: ";
export const isMeetingNote = (n) => String(n?.body || "").startsWith(MEETING_NOTE_PREFIX);
