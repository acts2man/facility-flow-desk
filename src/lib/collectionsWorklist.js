/**
 * collectionsWorklist — shaping `collections_worklist_item` rows for the screen.
 *
 * THE DATABASE DECIDES WHAT IS ON THE LIST. NOTHING HERE DOES.
 * `build_collections_worklist()` runs the ladders in Postgres and writes one row
 * per unit of work into `collections_worklist_item` for a given `work_date`.
 * Every function in this module is a pure transform of those rows: attach the
 * case / invoice / resident each row points at, group by `section`, sort, count.
 * There is no scoring, no re-derivation of due dates, and no fallback. If the
 * sweep produced no rows for today, the day's work is empty — the screen says so
 * rather than inventing a list (that divergence is exactly what this replaced:
 * the old client-side rule showed 111 items against the sweep's 54).
 *
 * TWO KINDS OF ROW
 *   Case rows      — `collection_case_id` and/or `invoice_id` set. One resident,
 *                    worked individually. `pre_due_manual` rows carry an invoice
 *                    and MAY carry no case (the sweep left-joins), so a row with
 *                    an invoice but no case is still a resident row.
 *   Batch rows     — BOTH ids null. Not a resident: one action covering many
 *                    invoices ("send the emailed pre-due reminders") or a queue
 *                    to go clear ("unmatched remittance lines").
 *
 * SECTIONS ARE THE DATABASE'S, IN ITS ORDER
 * broken_promise → overdue → due_now → due_soon → mastercare → remittance. The
 * section column says which; this module never re-buckets a row.
 *
 *   broken_promise — someone committed to pay, the date passed, no money came.
 *                    It outranks overdue: a broken word is worse news than an
 *                    unanswered invoice, and the sweep resurfaces it every 7
 *                    days rather than daily so it does not become wallpaper.
 *   due_now        — past the due date but still inside the grace period, so no
 *                    late fee has landed. Ranks under overdue and above
 *                    due_soon, and reads as a nudge, not a collections call.
 */

import { trackLabel, agesByDueDate, diffDaysISO } from "@/lib/collectionsCadence";
import { isPromise } from "@/lib/ptpStatus";

// ── Sections ────────────────────────────────────────────────────────────────

export const SECTION_ORDER = [
  "broken_promise",
  "overdue",
  "due_now",
  "due_soon",
  "mastercare",
  "remittance",
];

/**
 * How each section presents itself.
 *
 *   tone     — the count badge's colour.
 *   emphasis — the section's weight on the page. "strong" is reserved for
 *              broken_promise, which must out-shout everything else; "soft" is
 *              due_now, which is deliberately quieter than overdue because
 *              those people are not late yet. Everything else is default.
 *   note     — one line of operator copy rendered inside the band. Only the two
 *              sections whose meaning is not obvious from the title carry one.
 */
export const SECTION_META = {
  broken_promise: {
    title: "Broken promise",
    description: "Committed to pay and did not",
    tone: "danger",
    emphasis: "strong",
    note: "A promise was made, the date passed, and nothing arrived. Work these first — the sweep brings a broken promise back every 7 days, not daily. A missed payment ARRANGEMENT lands here too, labelled as such: that one is a conversation, not another dunning letter.",
  },
  overdue: {
    title: "Overdue",
    description: "past a cadence milestone",
    tone: "danger",
  },
  due_now: {
    title: "Due now",
    description: "Past the due date, still inside the grace period",
    tone: "warning",
    emphasis: "soft",
    note: "No late fee yet. A reminder is the right touch here, not a collections call.",
  },
  due_soon: {
    title: "Due soon",
    description: "invoices coming due inside the pre-due ladder",
    tone: "warning",
  },
  mastercare: {
    title: "MasterCare",
    description: "worked as a weekly batch",
    tone: "default",
  },
  remittance: {
    title: "Remittance",
    description: "lines the import could not match",
    tone: "default",
  },
};

// ── Reasons ─────────────────────────────────────────────────────────────────

export const REASON_PRE_DUE_MANUAL = "pre_due_manual";
export const REASON_PRE_DUE_EMAIL_BATCH = "pre_due_email_batch";
export const REASON_PRE_DUE_EMAIL_AUTO = "pre_due_email_auto";
export const REASON_POST_DUE = "post_due";
export const REASON_REPEAT = "repeat";
export const REASON_REMITTANCE_UNMATCHED = "remittance_unmatched";
export const REASON_BROKEN_PROMISE = "broken_promise";
/**
 * An ARRANGEMENT that stopped being honoured — not a broken promise.
 *
 * The sweep files these in the `broken_promise` SECTION, because an arrangement
 * going quiet ranks with a broken word rather than with an unanswered invoice.
 * But it is a different event and must never be labelled as one: nobody
 * promised a payment on a date and then failed to send it. Somebody agreed a
 * standing arrangement, and this month it did not happen — which is a
 * conversation, not another dunning letter. A row that reads "broken promise"
 * over a payment plan invites the wrong call.
 */
export const REASON_PLAN_MISSED = "plan_missed";

/** Short label for the kind of work, where `reason_detail` needs framing. */
export const REASON_LABELS = {
  [REASON_PRE_DUE_MANUAL]: "Hand-delivered",
  [REASON_PRE_DUE_EMAIL_BATCH]: "Emailed reminders",
  [REASON_PRE_DUE_EMAIL_AUTO]: "Emailed reminders",
  [REASON_POST_DUE]: "Milestone",
  [REASON_REPEAT]: "Follow-up",
  [REASON_REMITTANCE_UNMATCHED]: "Remittance",
  [REASON_BROKEN_PROMISE]: "Broken promise",
  [REASON_PLAN_MISSED]: "Missed payment plan",
};

/**
 * A row that is an ACTION, not a resident: both ids null.
 *
 * This is the whole test, deliberately. A `pre_due_manual` row whose left join
 * found no open case has `collection_case_id` null but an `invoice_id` — it is
 * still one resident's invoice and must render as a resident row.
 */
export function isBatchRow(row) {
  return !row?.collection_case_id && !row?.invoice_id;
}

// ── Carried-forward provenance ──────────────────────────────────────────────

/**
 * An item is CARRIED when nobody worked it and the morning sweep rolled it on.
 *
 * `carry_forward_collections_worklist()` (cron, 7:44am PT) copies yesterday's
 * still-open rows onto today's `work_date` and APPENDS
 * `" (carried from Mon DD)"` to `reason_detail`. It appends rather than
 * replaces, so a row nobody has touched for three mornings reads:
 *
 *   "14 days past due (carried from Sep 01) (carried from Sep 02) (carried from Sep 03)"
 *
 * That trail is PROVENANCE, not the reason. The reason is still "14 days past
 * due"; the suffixes say how long the row has been asked and not answered. This
 * splits the two so a row can print the reason at full weight and render the
 * trail quietly beside it, and counts the hops — one suffix is one morning the
 * item went unworked.
 *
 * The FIRST suffix carries the date the row originally landed on the list; the
 * suffixes are appended oldest-first, so stripping from the right and unshifting
 * puts them back in chronological order.
 */
const CARRIED_SUFFIX = /\s*\(carried from ([^()]+)\)\s*$/;

/**
 * Hops at which a carried item is called out rather than merely noted. Three
 * mornings asked and not answered is not a busy day — it is something being
 * skipped, and it is the one thing this screen exists to make visible.
 */
export const CARRY_STALE_DAYS = 3;

/**
 * Split a `reason_detail` into the sweep's own reason and its carry trail.
 *
 * @param {string|null} reasonDetail
 * @returns {{ base: string|null, carriedFrom: string|null, carriedDates: string[],
 *             carriedDays: number, isCarried: boolean, isStale: boolean }}
 */
export function parseCarriedDetail(reasonDetail) {
  let base = String(reasonDetail ?? "").trim();
  const carriedDates = [];
  for (;;) {
    const m = base.match(CARRIED_SUFFIX);
    if (!m) break;
    carriedDates.unshift(m[1].trim());
    base = base.slice(0, m.index).trim();
  }
  return {
    base: base || null,
    carriedFrom: carriedDates[0] || null,
    carriedDates,
    carriedDays: carriedDates.length,
    isCarried: carriedDates.length > 0,
    isStale: carriedDates.length >= CARRY_STALE_DAYS,
  };
}

// ── Item building ───────────────────────────────────────────────────────────

const nameOfResident = (r) =>
  r ? `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unknown resident" : "Unknown resident";

/**
 * One worklist row + everything already loaded for it. Pure — nothing fetched.
 *
 * `id` is the WORKLIST ROW id, not the case id: it is what a completion writes
 * back to, and it is the selection key. The case id lives on `caseId`.
 */
export function buildWorklistItem(row, ctx = {}) {
  const {
    caseById = {},
    invoiceById = {},
    residentById = {},
    aliasById = {},
    cadenceByTrack = {},
    ptpsByCase = {},
    today,
  } = ctx;

  const batch = isBatchRow(row);
  const caseId = row.collection_case_id || null;
  const invoiceId = row.invoice_id || null;
  const collectionCase = caseId ? caseById[caseId] || null : null;
  const invoice = invoiceId ? invoiceById[invoiceId] || null : null;

  const residentId = collectionCase?.resident_id || invoice?.resident_id || null;
  const resident = residentId ? residentById[residentId] || null : null;

  const cadence = cadenceByTrack[row.track] || null;
  const ptps = caseId ? ptpsByCase[caseId] || [] : [];
  const carry = parseCarriedDetail(row.reason_detail);

  const lastAttemptDate = collectionCase?.last_attempt_date
    ? String(collectionCase.last_attempt_date).slice(0, 10)
    : null;

  const aliasId = collectionCase?.payer_alias_id || invoice?.payer_alias_id || null;

  // The promise behind a `broken_promise` row. The section is the sweep's
  // verdict; this is the RECORD it was reached from, so the collapsed row can
  // show the amount and the date somebody actually committed to rather than
  // only the sweep's sentence about them. Most recent promise date wins where a
  // case has broken more than one. A `recorded` row can never qualify: it is a
  // remittance line, not a promise anybody made, let alone broke.
  const brokenPromise =
    ptps
      .filter((p) => p.status === "broken" && isPromise(p))
      .slice()
      .sort((a, b) => String(b.promise_date || "").localeCompare(String(a.promise_date || "")))[0] ||
    null;
  const promiseDate = brokenPromise?.promise_date
    ? String(brokenPromise.promise_date).slice(0, 10)
    : null;

  return {
    // Identity
    id: row.id,
    rowId: row.id,
    workDate: row.work_date ? String(row.work_date).slice(0, 10) : null,
    caseId,
    invoiceId,
    residentId,

    // Completion
    status: row.status || "open",
    isDone: row.status === "done",
    isDeferred: row.status === "deferred",
    completedAt: row.completed_at || null,
    completedBy: row.completed_by || null,
    // Why a done row was closed (collections_worklist_item.closed_reason):
    // 'worked' (a person ticked it), 'effort_trigger' (a logged contact closed
    // it), 'payment', 'carried_forward', 'plan_deferred'. NULL on rows written
    // before the column existed, which read as worked (the old behaviour).
    closedReason: row.closed_reason || null,

    // What the database said, verbatim
    section: row.section,
    track: row.track,
    trackLabel: trackLabel(row.track, cadenceByTrack),
    reason: row.reason,
    reasonLabel: REASON_LABELS[row.reason] || null,
    // A missed ARRANGEMENT, filed in the broken_promise section by the sweep.
    // Read this flag rather than the section: the section is about weight, the
    // reason is about what actually happened, and the row has to say the second.
    isPlanMissed: row.reason === REASON_PLAN_MISSED,
    // The row's own words for why it is here — "14 days past due",
    // "Never contacted", "Hand-delivered - due in 3 days". Stored verbatim,
    // carry trail and all, because it is what the database wrote.
    reasonDetail: row.reason_detail || null,
    // The same sentence with the carry trail taken off, plus the trail itself.
    // The reason is what the row SAYS; the trail is how long it has been saying
    // it. Rendering them at the same weight reads as one long reason and buries
    // the fact that nobody has answered it.
    reasonDetailBase: carry.base,
    carriedFrom: carry.carriedFrom,
    carriedDates: carry.carriedDates,
    carriedDays: carry.carriedDays,
    isCarried: carry.isCarried,
    isStale: carry.isStale,
    daysOffset: Number.isFinite(Number(row.days_offset)) ? Number(row.days_offset) : null,
    amount: Number(row.amount) || 0,

    // Shape
    isBatch: batch,

    // Resolved records
    collectionCase,
    invoice,
    resident,
    residentName: batch ? null : nameOfResident(resident),
    payerName:
      collectionCase?.payer_name ||
      (aliasId ? aliasById[aliasId]?.canonical : null) ||
      null,
    llcId: collectionCase?.llc_id || null,
    facilityId: collectionCase?.facility_id || null,

    // Cadence presentation
    cadence,
    // MasterCare ages by remittance cycle, not by an 0-30/31-60 bucket. Read
    // this flag before rendering an aging badge; never test the track name.
    agesByDueDate: agesByDueDate(cadence),

    // Case colour, where there is a case
    balanceDue: Number(row.amount) || Number(collectionCase?.balance_due) || 0,
    agingBucket: collectionCase?.aging_bucket || null,
    priority: collectionCase?.priority || null,
    lastAttemptDate,
    lastAttemptMethod: collectionCase?.last_attempt_method || null,
    daysSinceLastContact:
      lastAttemptDate && today ? diffDaysISO(today, lastAttemptDate) : null,
    nextFollowUpDate: collectionCase?.next_follow_up_date
      ? String(collectionCase.next_follow_up_date).slice(0, 10)
      : null,
    activePTP: ptps.find((p) => p.status === "pending") || null,
    brokenPTP: !!brokenPromise,
    // Promise detail, for the `broken_promise` section's collapsed row. Null on
    // every row whose case has no broken promise on file, which is most of them.
    brokenPromise,
    promisedAmount: brokenPromise ? Number(brokenPromise.amount) || 0 : null,
    promisedDate: promiseDate,
    promiseReceived: brokenPromise ? Number(brokenPromise.amount_received) || 0 : 0,
    // How long ago the promise came due. Negative would mean the future, which
    // a broken promise never is, so the sweep's row and this agree or the row
    // is mislabelled — either way it is the record's own date being shown.
    promiseDaysLate: promiseDate && today ? diffDaysISO(today, promiseDate) : null,
  };
}

export function buildWorklistItems(rows = [], ctx = {}) {
  return rows.map((row) => buildWorklistItem(row, ctx));
}

// ── Ordering ────────────────────────────────────────────────────────────────

/**
 * Order inside a section.
 *
 *   1. Batch rows first — one click clears many invoices, so it is the cheapest
 *      work on the section and should not be buried under thirty resident rows.
 *   2. Never contacted before ever contacted. A case nobody has ever chased is
 *      the actual failure mode.
 *   3. Furthest past its milestone first (`days_offset` descending). Pre-due
 *      offsets are NEGATIVE (-1 = due tomorrow), so descending also puts the
 *      nearest due date first inside "Due soon".
 *   4. Money, then name — stable and readable.
 */
export function compareWorklistItems(a, b) {
  if (a.isBatch !== b.isBatch) return a.isBatch ? -1 : 1;
  if (!a.isBatch && !!a.lastAttemptDate !== !!b.lastAttemptDate) {
    return a.lastAttemptDate ? 1 : -1;
  }
  const da = a.daysOffset;
  const db = b.daysOffset;
  if (da !== db) {
    if (da === null) return 1;
    if (db === null) return -1;
    return db - da;
  }
  if ((b.amount || 0) !== (a.amount || 0)) return (b.amount || 0) - (a.amount || 0);
  return String(a.residentName || "").localeCompare(String(b.residentName || ""));
}

/**
 * Split OPEN items into the rendered sections, in the database's order.
 * A row carrying an unrecognised section is kept in an `other` bucket rather
 * than dropped — silently losing a unit of work is worse than an odd heading.
 */
export function groupBySection(items = []) {
  const out = { ...Object.fromEntries(SECTION_ORDER.map((k) => [k, []])), other: [] };
  for (const item of items) {
    if (item.status !== "open") continue;
    (out[item.section] || out.other).push(item);
  }
  for (const key of Object.keys(out)) out[key].sort(compareWorklistItems);
  return out;
}

// ── Progress ────────────────────────────────────────────────────────────────

/**
 * Day progress, straight off the rows.
 *
 * THE DENOMINATOR IS EVERY THING THAT NEEDS ANSWERING TODAY.
 * That means every row carrying today's `work_date` — the ones the sweep raised
 * this morning AND the ones `carry_forward_collections_worklist()` rolled on
 * from a previous day, which are written as ordinary rows dated today. "0 of 49
 * done" has to mean 49 things need an answer today, not 49 things that happen
 * to qualify today: a carried item is the oldest work on the list, and dropping
 * it out of the count would make the day look smaller the longer it is ignored.
 *
 * The one exclusion is `deferred` — a stood-down row, taken off the list on
 * purpose because its case is closed or its follow-up date is still in the
 * future. Leaving those in would make 100% unreachable, which is the exact
 * failure the old client-side worklist had.
 */
/**
 * Closed reasons that are NOT a person working the item. A row closed this way
 * left the list without anyone answering it — a payment arrived, or the
 * carry-forward rolled it to the next day — so it counts neither as done nor
 * as remaining (like `deferred`), and is reported on its own.
 */
export const NOT_WORKED_CLOSED_REASONS = new Set(["carried_forward", "payment"]);

export function isClosedWithoutWork(item) {
  return item.status === "done" && NOT_WORKED_CLOSED_REASONS.has(item.closedReason);
}

export function worklistProgress(items = []) {
  const closedWithoutWork = items.filter(isClosedWithoutWork);
  const counted = items.filter((i) => i.status !== "deferred" && !isClosedWithoutWork(i));
  const doneCount = counted.filter((i) => i.status === "done").length;
  const total = counted.length;
  const remaining = total - doneCount;
  return {
    total,
    doneCount,
    remaining,
    deferredCount: items.filter((i) => i.status === "deferred").length,
    // Closed by a payment or by the carry-forward, not by anyone working them.
    closedWithoutWorkCount: closedWithoutWork.length,
    // How much of today's list is work that already went unanswered at least
    // once, and how much of it has been skipped CARRY_STALE_DAYS mornings or
    // more. Both are inside `total`; they are reported so the bar can say what
    // the number is made of, never to shrink it.
    carriedCount: counted.filter((i) => i.isCarried).length,
    carriedRemaining: counted.filter((i) => i.isCarried && i.status !== "done").length,
    staleCount: counted.filter((i) => i.isStale).length,
    staleRemaining: counted.filter((i) => i.isStale && i.status !== "done").length,
    pct: total > 0 ? Math.round((doneCount / total) * 100) : 100,
    // No rows at all is also "all clear" — the sweep found nothing to work.
    allClear: remaining === 0,
  };
}

/** Sum of `amount` over the items given (open work, or a whole section). */
export function sumAmount(items = []) {
  return Math.round(items.reduce((s, i) => s + (Number(i.amount) || 0), 0) * 100) / 100;
}

/**
 * The worklist row ids covered by a set of collection case ids. Logging a
 * contact or applying a bulk update closes out the rows those cases put on the
 * list; this is how the caller finds them.
 */
export function rowIdsForCases(items = [], caseIds = []) {
  const wanted = new Set((caseIds || []).filter(Boolean));
  return items
    .filter((i) => i.caseId && wanted.has(i.caseId) && i.status === "open")
    .map((i) => i.rowId);
}
