// The decisions RecordPaymentDialog used to leave to the operator's memory,
// stated once, as pure functions, so vitest can pin every one of them without
// a Supabase client (src/lib/__tests__/paymentDecisions.test.js).
//
// ── THE PRINCIPLE ───────────────────────────────────────────────────────────
// Six defects on the payment dialog were one defect: the database knew
// something that would have changed what the operator did — an active loan, an
// adjustment from a different fortnight, a second paying company, a paying-
// company override, a bank payee who is not the worker — and did not say it at
// the moment of the decision. Each was caught only because somebody remembered.
//
// Every function here answers "how would they know?" with text that goes ON
// THE SCREEN, at the field, before Review is pressed. Nothing here writes, and
// nothing here re-derives a money rule that Postgres already owns: the loan
// attachment comes from get_period_loan_attachment (what payout_run_close
// records), the adjustment sign from the same rule record_contractor_payment
// applies, the paying company from staff.payout_llc_override read directly.
//
// Companies are always named. A bare LLC-0004 never reaches a sentence here;
// the code is used only when the llc row itself is missing.

import { ledgerMethodForStaff } from './paymentDefaults';
import { llcProseName } from './llcLabel';

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** 'YYYY-MM-DD' → 'MM/DD/YYYY', from the string, never through a Date. */
export function fmtDateUS(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[2]}/${m[3]}/${m[1]}` : '—';
}

/**
 * A company's name for a sentence: registered name, then its trading name when
 * it has one — 'Diana Garcia (Sole Proprietor), dba Golden Legacy Senior Care'.
 * Falls back to the code only when there is no row to name.
 *
 * The prose form now lives in the shared LLC-label helper (src/lib/llcLabel.js)
 * so the DBA convention has ONE implementation; this thin wrapper keeps the
 * `fallbackId` argument the payout call sites rely on.
 */
export function llcDisplayName(llc, fallbackId = null) {
  const name = String(llc?.name || '').trim();
  const dba = String(llc?.dba_name || '').trim();
  if (!name) return fallbackId || dba || '';
  return llcProseName(llc);
}

/** Build a code → display-name lookup from llc rows. */
export function llcNamer(llcs = []) {
  const map = new Map((llcs || []).map((l) => [l.llc_id, llcDisplayName(l, l.llc_id)]));
  return (id) => (id ? map.get(id) || id : '');
}

/* ───────────────────── PHYSICAL-CHECK VERIFICATION ─────────────────────── */
//
// A payroll check written straight into the register (bypassing the payout
// screen) is how #1401 happened — a suggested check number and a wrong amount
// both went out unverified. checkVerifyKey() is the pure half of the fix: a
// key that changes whenever the check number, payee, or amount changes, so the
// "I have verified…" checkbox can be reset to unchecked the instant any of
// those three fields moves, rather than trusting a fragile chain of effects.

/**
 * A stable string key for (check number, payee, amount). Two calls return the
 * same key iff all three inputs are equal (after trimming/normalizing) — so a
 * caller can compare `checkVerifyKey(prev) !== checkVerifyKey(next)` to decide
 * whether a "verified against the physical check" confirmation must be reset.
 *
 * @param {object} args
 * @param {string|number|null} args.checkNumber
 * @param {string|null} args.payeeId    a stable identity for the payee — a
 *   vendor id, staff id, or similar. Prefer this over a display name, which
 *   can change without the payee changing.
 * @param {number|string|null} args.amount
 * @returns {string}
 */
export function checkVerifyKey({ checkNumber, payeeId, amount } = {}) {
  const num = String(checkNumber ?? '').trim();
  const payee = String(payeeId ?? '').trim();
  const amt = Number(amount);
  const amtKey = Number.isFinite(amt) ? amt.toFixed(2) : '';
  return `${num}|${payee}|${amtKey}`;
}

/* ────────────────────────────── DEFECT 1 — LOANS ────────────────────────── */

export const LOAN_STATE = Object.freeze({
  ATTACHES: 'attaches',                     // preselected, amount prefilled
  ATTACHES_ELSEWHERE: 'attaches_elsewhere', // due this period, off another company's payout
  PAUSED: 'paused',
  ALREADY_TAKEN: 'already_taken',
  BEFORE_FIRST_PERIOD: 'before_first_period',
  NO_PERIOD: 'no_period',                   // an adjustment-only payment or an advance
  NOT_ON_PREVIEW: 'not_on_preview',         // active, but the close would not take it
});

/**
 * Every non-closed loan of the worker, each with WHY it does or does not
 * attach to this payment.
 *
 * The attachment itself is NOT decided here. `attachments` is the output of
 * get_period_loan_attachment(period) — the exact rule payout_run_close applies,
 * so the dialog cannot drift from what the close records. This function only
 * puts words to the rows that function skipped, reading the same facts it
 * reads: status, first_period_start, an installment already taken for the
 * period, and whether the worker has days at the loan's company.
 *
 * @param {object} args
 * @param {Array}  args.loans        staff_loan rows for the worker, with
 *                                   `installments` (period_start, period_end,
 *                                   taken_on, amount) and paused_at/pause_reason
 * @param {Array}  args.attachments  get_period_loan_attachment rows for the
 *                                   period (loan_id, attached_llc_id, amount)
 * @param {string} args.llcId        the paying company on the dialog
 * @param {string|null} args.periodStart
 * @param {string|null} args.periodEnd
 * @param {(id:string)=>string} [args.llcLabelFor]
 * @returns {{ attached: object|null, entries: object[] }}
 */
export function classifyLoansForPayment({
  loans = [], attachments = [], llcId, periodStart, periodEnd, llcLabelFor = (x) => x,
} = {}) {
  const hasPeriod = !!(periodStart && periodEnd);
  const byLoan = new Map((attachments || []).map((a) => [a.loan_id, a]));

  const entries = [];
  for (const loan of loans || []) {
    const balance = Number(loan.balance_remaining) || 0;
    if (loan.status === 'paid' || loan.status === 'written_off' || balance <= 0) continue;

    const installment = Number(loan.installment_amount) || 0;
    const capped = Math.min(installment, balance);
    const base = {
      loan,
      amount: capped,
      isFinal: capped >= balance,
      balance,
    };

    if (loan.status === 'paused') {
      const reason = String(loan.pause_reason || '').trim();
      entries.push({
        ...base, state: LOAN_STATE.PAUSED, amount: 0,
        message: `Paused${loan.paused_at ? ` on ${fmtDateUS(String(loan.paused_at).slice(0, 10))}` : ''}`
          + `${reason ? ` — ${reason}` : ''}. Nothing comes off until it is resumed on the Advances screen.`,
      });
      continue;
    }

    if (!hasPeriod) {
      entries.push({
        ...base, state: LOAN_STATE.NO_PERIOD,
        message: 'This payment has no pay period, so no installment falls due on it. '
          + 'Pick the advance to deduct one anyway.',
      });
      continue;
    }

    const taken = (loan.installments || []).find(
      (i) => i.period_start === periodStart && i.period_end === periodEnd,
    );
    if (taken) {
      entries.push({
        ...base, state: LOAN_STATE.ALREADY_TAKEN, amount: 0,
        message: `Already taken for this period — ${money(taken.amount)} on ${fmtDateUS(taken.taken_on)}.`,
      });
      continue;
    }

    if (loan.first_period_start && loan.first_period_start > periodStart) {
      entries.push({
        ...base, state: LOAN_STATE.BEFORE_FIRST_PERIOD, amount: 0,
        message: `Repayments start with the ${fmtDateUS(loan.first_period_start)} – `
          + `${fmtDateUS(loan.first_period_end)} period. Nothing is due on this one.`,
      });
      continue;
    }

    const att = byLoan.get(loan.id);
    if (att && att.attached_llc_id === llcId) {
      const amount = Number(att.amount) || 0;
      entries.push({
        ...base, state: LOAN_STATE.ATTACHES, amount,
        isFinal: amount >= balance,
        message: amount >= balance
          ? `Final installment — ${money(amount)} closes the advance.`
          : `${money(amount)} of ${money(balance)} still owed.`,
      });
      continue;
    }
    if (att) {
      // Not preselected here — but still choosable, so the installment is kept
      // as the amount an operator who picks it on purpose starts from.
      entries.push({
        ...base, state: LOAN_STATE.ATTACHES_ELSEWHERE,
        message: `Due this period, but it comes off the ${llcLabelFor(att.attached_llc_id)} payout, `
          + 'not this one.',
      });
      continue;
    }

    entries.push({
      ...base, state: LOAN_STATE.NOT_ON_PREVIEW,
      message: 'Not on the payout preview for this period — the worker has no approved or scheduled '
        + 'days in it — so the payout close would not take it. Pick the advance to deduct one anyway.',
    });
  }

  const rank = (e) => (e.state === LOAN_STATE.ATTACHES ? 0 : 1);
  entries.sort((a, b) => rank(a) - rank(b)
    || String(a.loan.created_at || '').localeCompare(String(b.loan.created_at || '')));

  return {
    attached: entries.find((e) => e.state === LOAN_STATE.ATTACHES) || null,
    entries,
  };
}

/** The note a deliberate skip leaves on the payment. */
export function loanSkipNote(reason) {
  const r = String(reason || '').trim();
  return r ? `Advance deduction skipped: ${r}` : '';
}

/** The operator's notes plus the skip note, one per line, nothing doubled. */
export function composeNotes(notes, skipNote) {
  return [String(notes || '').trim(), String(skipNote || '').trim()].filter(Boolean).join('\n');
}

/* ─────────────────────────── DEFECT 2 — ADJUSTMENTS ─────────────────────── */

/**
 * Where an adjustment's period sits relative to the payment's.
 * @returns {'this_period'|'earlier_period'|'later_period'|'no_period'}
 */
export function adjustmentPeriodRelation(adj, periodStart, periodEnd) {
  if (!periodStart || !periodEnd) return 'no_period';
  if (adj?.period_start === periodStart && adj?.period_end === periodEnd) return 'this_period';
  if (adj?.period_start && adj.period_start > periodEnd) return 'later_period';
  return 'earlier_period';
}

/** The words that go on the line: the period, always, and where it sits. */
export function adjustmentPeriodLabel(adj, periodStart, periodEnd) {
  const range = `${fmtDateUS(adj?.period_start)} – ${fmtDateUS(adj?.period_end)}`;
  switch (adjustmentPeriodRelation(adj, periodStart, periodEnd)) {
    case 'this_period':    return `${range} · this period`;
    case 'later_period':   return `${range} · a LATER period — not this payment's`;
    case 'earlier_period': return `${range} · an earlier period`;
    default:               return `${range} · this payment has no period`;
  }
}

/**
 * Same-period adjustments at this company PRESELECT. Anything else is offered
 * unchecked and says its own period. A payment with no period preselects
 * nothing — that is an adjustment-only payment, where the operator chooses.
 */
export function partitionAdjustments(adjs = [], periodStart, periodEnd) {
  const thisPeriod = [];
  const otherPeriods = [];
  for (const a of adjs || []) {
    if (adjustmentPeriodRelation(a, periodStart, periodEnd) === 'this_period') thisPeriod.push(a);
    else otherPeriods.push(a);
  }
  return { thisPeriod, otherPeriods, defaultIds: thisPeriod.map((a) => a.id) };
}

/* ─────────────────────── DEFECT 3 — MORE THAN ONE COMPANY ───────────────── */

/**
 * Every company that owes, or has paid, this worker for this period.
 *
 * `outstanding` is get_outstanding_payouts output (one row per worker × paying
 * company × period, unpaid only). `payments` is get_contractor_payments output
 * for the worker. A company appears if it has either — so the half already
 * recorded does not make the other half disappear.
 */
export function companiesForPeriod({
  outstanding = [], payments = [], staffId, periodStart, periodEnd, currentLlcId = null,
} = {}) {
  if (!staffId || !periodStart || !periodEnd) return { companies: [], others: [], multi: false };
  const map = new Map();
  const get = (llcId, name) => {
    if (!map.has(llcId)) {
      map.set(llcId, { llcId, name: name || llcId, days: 0, estNet: 0, recorded: [], owing: false,
        isCurrent: llcId === currentLlcId });
    }
    const c = map.get(llcId);
    if (name && c.name === llcId) c.name = name;
    return c;
  };
  for (const r of outstanding || []) {
    if (r.staff_id !== staffId || r.period_start !== periodStart || r.period_end !== periodEnd) continue;
    const c = get(r.llc_id, r.llc_name);
    c.days += Number(r.days) || 0;
    c.estNet += Number(r.est_net) || 0;
    c.owing = true;
  }
  for (const p of payments || []) {
    if (p.staff_id && p.staff_id !== staffId) continue;
    if (p.period_start !== periodStart || p.period_end !== periodEnd) continue;
    if (p.status === 'voided') continue;
    const c = get(p.llc_id, p.llc_name);
    c.recorded.push({
      id: p.id, payDate: p.pay_date, method: p.method, reference: p.reference,
      net: Number(p.net_amount) || 0,
    });
  }
  const companies = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    companies,
    others: companies.filter((c) => !c.isCurrent),
    multi: companies.length > 1,
  };
}

/* ───────────────────── DEFECT 4 — THE PAYING-COMPANY OVERRIDE ───────────── */

/** Split a worked_at string ('Home A, Home B') or array into distinct names. */
export function homeList(homes) {
  const arr = Array.isArray(homes) ? homes : String(homes || '').split(',');
  return [...new Set(arr.map((h) => String(h || '').trim()).filter(Boolean))];
}

/**
 * The sentence that goes next to the Paying company field for a worker whose
 * staff.payout_llc_override is set. Null for everyone else — the override is
 * the only thing this explains.
 *
 *   "Sera Nakalevu is always paid by Diana Garcia (Sole Proprietor), dba Golden
 *    Legacy Senior Care, whichever home the work was at. This period's days
 *    were at Abounding Peace."
 */
export function overrideExplanation({ workerName, overrideLlcId, llcLabelFor = (x) => x, homes = [] } = {}) {
  if (!overrideLlcId) return null;
  const who = String(workerName || 'This worker').trim() || 'This worker';
  const list = homeList(homes);
  let s = `${who} is always paid by ${llcLabelFor(overrideLlcId)}, whichever home the work was at.`;
  if (list.length === 1) s += ` This period's days were at ${list[0]}.`;
  else if (list.length > 1) s += ` This period's days were at ${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}.`;
  return s;
}

/** staff rows → id → payout_llc_override (only rows that carry one). */
export function overrideMap(staffRows = []) {
  const m = new Map();
  for (const s of staffRows || []) if (s?.payout_llc_override) m.set(s.id, s.payout_llc_override);
  return m;
}

/* ─────────────── DEPOSIT INTO ANOTHER PERSON'S ACCOUNT ─────────────────── */
//
// staff.payout_deposit_holder_staff_id / _account_last4 / _note. The worker's
// money is deposited into somebody else's bank account (a spouse, say). The
// bank payee will read as that person, which without a note on the screen
// looks like a mis-payment. This changes WHERE the money goes, never who earned
// it: 1099 income stays the worker's, and nothing here touches attribution.
//
// A full account number never reaches this code — last4 only.

/** 'Ratu Peceli Bainitabua' → 'Ratu'. */
function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

/**
 * The sentence for a worker whose deposits go into another person's account.
 * Null when there is no holder — the only thing this explains.
 *
 *   "Pay into Aliti Waqalala's account ending 0932 (owner-approved). The bank
 *    payee will read Aliti Waqalala. This is not a mis-payment. 1099 income
 *    stays Ratu's."
 */
export function depositHolderExplanation({ workerName, holderName, last4, note } = {}) {
  const holder = String(holderName || '').trim();
  if (!holder) return null;
  const digits = /^\d{4}$/.test(String(last4 || '')) ? String(last4) : null;
  const memo = String(note || '').trim();
  const worker = firstName(workerName) || 'the worker';
  let s = `Pay into ${holder}'s account${digits ? ` ending ${digits}` : ''}${memo ? ` (${memo})` : ''}.`;
  s += ` The bank payee will read ${holder}. This is not a mis-payment. 1099 income stays ${worker}'s.`;
  return s;
}

/**
 * Deposit-holder rows (getStaffDepositHolders) → staff id → { holderId,
 * holderName, last4, note }. Only workers WITH a holder come back.
 */
export function depositHolderMap(rows = []) {
  const m = new Map();
  for (const r of rows || []) {
    if (!r?.id || !r?.payout_deposit_holder_staff_id) continue;
    m.set(r.id, {
      holderId: r.payout_deposit_holder_staff_id,
      // The link is set but the name could not be read: still say SOMETHING,
      // never fall silent on a deposit that goes to someone else.
      holderName: String(r.holder_name || '').trim() || 'another person (name not found)',
      last4: r.payout_deposit_account_last4 || null,
      note: r.payout_deposit_note || null,
    });
  }
  return m;
}

/** The two Export CSV cells: holder name, account last 4. Blank when none. */
export const DEPOSIT_CSV_HEADERS = ['Deposit Account Holder', 'Deposit Account Last 4'];
export function depositHolderCsvCells(info) {
  if (!info?.holderId) return ['', ''];
  return [info.holderName || '', info.last4 || ''];
}

/* ───────────────────────── DEFECT 5 — THE BANK PAYEE ────────────────────── */

/** Letters only, lower-cased, 'Last, First' put back in reading order. */
export function nameTokens(name) {
  let s = String(name || '').toLowerCase();
  // "Dokonivalu, Alifereti" → "alifereti dokonivalu"
  const comma = s.indexOf(',');
  if (comma > 0 && !/\(/.test(s)) s = `${s.slice(comma + 1)} ${s.slice(0, comma)}`;
  return s
    .replace(/['’.]/g, '')
    .split(/[^a-z]+/)
    .filter(Boolean);
}

/**
 * Is the payee at the bank the worker?
 *
 * Surname-first, punctuation, case and a stray middle initial are the SAME
 * person and must not be flagged. Extra whole words ('spouse', another
 * surname) or a missing half of the name are a DIFFERENT person.
 *
 * @returns {'match'|'different'|'blank'}
 */
export function comparePayeeName(workerName, payeeName, akaNames = []) {
  const payee = nameTokens(payeeName);
  if (payee.length === 0) return 'blank';
  const candidates = [workerName, ...(Array.isArray(akaNames) ? akaNames : [])]
    .map(nameTokens)
    .filter((t) => t.length > 0);
  for (const worker of candidates) {
    const w = new Set(worker);
    const p = new Set(payee);
    const shared = [...p].filter((t) => w.has(t)).length;
    // Every word of the payee is in the worker's name, and at least two of them
    // (a first name alone is not an identity), or vice versa with only initials
    // left over.
    const payeeWithinWorker = shared === p.size && shared >= Math.min(2, w.size);
    const extras = [...p].filter((t) => !w.has(t));
    const workerWithinPayee = worker.every((t) => p.has(t)) && extras.every((t) => t.length <= 2);
    if (payeeWithinWorker || workerWithinPayee) return 'match';
  }
  return 'different';
}

/**
 * What to say about the bank payee BEFORE an ACH is recorded. Three states,
 * worded differently, and 'pending' never looks like 'active'.
 *
 * @returns {{ state, tone: 'quiet'|'prominent'|'warn', title, detail, needsName?: true }}
 */
/**
 * Shown instead of payeeNotice when the signed-in login cannot read ACH enrolments
 * (staff_llc_ach_enrollment is gated by can_manage_ach_enrollment). An empty read
 * there means "can't tell", never "no payee", so this never claims either way.
 */
export function payeeNoticeUnknown({ workerName, companyName } = {}) {
  const who = String(workerName || 'this worker').trim();
  const co = companyName || 'this company';
  return {
    state: 'unknown', tone: 'warn',
    title: `Your login can't check ${who}'s ACH payee at ${co}.`,
    detail: 'Before sending by ACH, ask payroll to confirm the bank payee is set up and active, or pay another way.',
  };
}

export function payeeNotice({ enrolment, workerName, akaNames = [], companyName } = {}) {
  const who = String(workerName || 'this worker').trim();
  const co = companyName || 'this company';
  if (!enrolment) {
    return {
      state: 'none', tone: 'warn',
      title: `No ACH payee on file for ${who} at ${co}.`,
      detail: 'Nothing says the bank can route this. Set the payee up at this company before '
        + 'sending, or pay another way. No name is assumed.',
    };
  }
  const payee = String(enrolment.payee_name_at_bank || '').trim();
  const last4 = enrolment.account_last4 ? ` · ..${enrolment.account_last4}` : '';
  const cmp = comparePayeeName(workerName, payee, akaNames);
  const sendTo = payee ? `Send to: ${payee}${last4}` : `Payee name not recorded${last4}`;

  if (enrolment.status === 'pending') {
    return {
      state: 'pending', tone: 'warn',
      title: `${sendTo} · enrolment PENDING at ${co}`,
      detail: `Submitted${enrolment.submitted_on ? ` ${fmtDateUS(enrolment.submitted_on)}` : ''}, not yet `
        + 'approved by the bank. An ACH sent now may be rejected — pending is not active.',
    };
  }
  if (enrolment.status !== 'active') {
    return {
      state: 'inactive', tone: 'warn',
      title: `${sendTo} · enrolment ${String(enrolment.status || 'inactive').toUpperCase()} at ${co}`,
      detail: 'This payee is not active at the bank for this company. Set it up again before sending.',
    };
  }
  if (cmp === 'different') {
    // The stored name does not read as the worker. That covers a spouse on the
    // account AND a one-letter transposition the bank has on file ("Peti,
    // Ateilaite" for Atelaite Peti) — both are surfaced, never silently
    // accepted, because the statement will carry the name exactly as stored.
    return {
      state: 'different', tone: 'prominent',
      title: `${sendTo} · enrolment active at ${co}`,
      detail: `Bank payee reads "${payee}" for ${who}. Confirm this is the right account. `
        + 'Send the ACH to the payee exactly as written — sending it to the worker\'s name gets it '
        + 'rejected or misrouted.',
    };
  }
  if (cmp === 'blank') {
    // needsName tells the screen this is the moment to capture the name: the
    // operator is looking at the bank's payee list right now.
    return {
      state: 'match', tone: 'quiet', needsName: true,
      title: `${sendTo} · enrolment active at ${co}`,
      detail: `No payee name is recorded for this account. Confirm it is ${who}'s before sending.`,
    };
  }
  return {
    state: 'match', tone: 'quiet',
    title: `${sendTo} · enrolment active at ${co}`,
    detail: null,
  };
}

/* ────────────────────── DEFECT 6 — THE METHOD DEFAULT ───────────────────── */

/**
 * The ledger method to preselect. The per-company enrolment is the more
 * precise fact: an ACTIVE enrolment at the selected company means the bank
 * routes ACH there, whatever the worker's file says. Anything else falls back
 * to staff.payment_method. Always overridable by the operator.
 *
 * @returns {{ method: string, source: 'enrolment'|'staff'|null }}
 */
export function defaultLedgerMethod({ enrolment, staffMethod } = {}) {
  if (enrolment?.status === 'active') return { method: 'ach', source: 'enrolment' };
  const m = ledgerMethodForStaff(staffMethod);
  return { method: m, source: m ? 'staff' : null };
}

/** Same rule in the payout run's vocabulary ('direct_deposit', 'live_check'). */
export function defaultPayoutRunMethod({ enrolment, entryMethod } = {}) {
  if (enrolment?.status === 'active') return { method: 'direct_deposit', source: 'enrolment' };
  return { method: entryMethod || '', source: entryMethod ? 'staff' : null };
}

// ── The duplicate-payment notice ────────────────────────────────────────────
//
// Payments already recorded for the same worker, company and period have
// always been WARNED about, never blocked: a fortnight legitimately goes out as
// two checks (John Conteh's 08/08–08/21 Vita Bella payout did), and an
// adjustment-only top-up settles no days by design. The database has no unique
// constraint here for that reason.
//
// But one shape is not a split payout. 2026-09-08, Rupeni Nakauciri, Loving
// Legacy, 08/22–09/04: a $960 payment settled all four of his timecards; his
// row stayed on screen; a second $320 payment went in 29 seconds later and
// settled ZERO. An existing payment that settled days, plus a new one that
// would settle none, is a re-entry — and the amber "split payouts are normal"
// note read as reassurance at exactly the wrong moment.
//
// So: when an existing payment for this worker/company/period settled days
// AND this payment would settle none, the notice turns red and says so. Still
// a warning — a second real check with only adjustments on it is legitimate —
// but one that reads as "stop and look", not "carry on".

export const DUPLICATE_TONE = Object.freeze({
  NONE: 'none',       // nothing recorded for this worker/company/period
  SPLIT: 'split',     // something is recorded; a second check is plausible
  REENTRY: 'reentry', // the days are already settled and this would settle none
});

/**
 * Which duplicate notice to show, and what it says.
 *
 * @param {object[]} existing  rows from get_contractor_payments for this
 *   (worker, company, period), voided rows excluded. `days` on a row is the
 *   pay-days the payment settled — record_contractor_payment stores
 *   SUM(timecard.pay_days) there and NULL when it settled none.
 * @param {number|null} wouldSettleDays  how many days THIS payment would
 *   settle: the dry run's timecards_covered once it has run, else the
 *   outstanding row's days for this worker/company/period; null while unknown
 *   (no red notice on a guess).
 * @returns {{ tone: string, title: string|null, body: string|null }}
 */
export function duplicateNotice({ existing = [], wouldSettleDays = null } = {}) {
  const rows = Array.isArray(existing) ? existing : [];
  if (rows.length === 0) return { tone: DUPLICATE_TONE.NONE, title: null, body: null };

  const settledBefore = rows.some((p) => (Number(p?.days) || 0) > 0);
  const known = wouldSettleDays !== null && wouldSettleDays !== undefined
    && Number.isFinite(Number(wouldSettleDays));
  const wouldSettleNone = known && Number(wouldSettleDays) <= 0;

  if (settledBefore && wouldSettleNone) {
    return {
      tone: DUPLICATE_TONE.REENTRY,
      title: 'A payment for this worker, company and period already settled all their days.',
      body: 'This payment would settle no days at all. If you are recording a second real check, '
        + 'continue — otherwise cancel.',
    };
  }
  return {
    tone: DUPLICATE_TONE.SPLIT,
    title: 'A payment for this worker, company and period already exists',
    body: 'Split payouts are normal — confirm this is a second check, not a duplicate.',
  };
}

/**
 * The days an outstanding row says are still owed for one worker, company and
 * period — the pre-dry-run estimate of what a payment would settle. Zero when
 * the list has been read and has no such row (nothing left to settle); null
 * while the list has not been read yet.
 */
export function outstandingDaysFor({ outstanding, fetched = true, staffId, llcId, periodStart, periodEnd } = {}) {
  if (!fetched || !Array.isArray(outstanding)) return null;
  if (!staffId || !llcId || !periodStart || !periodEnd) return null;
  const row = outstanding.find((r) => r.staff_id === staffId && r.llc_id === llcId
    && r.period_start === periodStart && r.period_end === periodEnd);
  return row ? (Number(row.days) || 0) : 0;
}

/* ─────────────────────── THE BANK ACCOUNT DEFAULT ──────────────────────── */

/**
 * The bank account to preselect for a paying company: the SAME one
 * public.payout_default_bank_account(p_llc_id) resolves when the dialog sends
 * null — exactly one active account, and nothing otherwise. Two accounts on a
 * company means the operator picks; there is no "probably the first one" for
 * money leaving a bank.
 *
 * record_contractor_payment already falls back to this rule, so nothing has
 * ever been recorded without an account. What was wrong was the screen: an
 * empty "Choose" dropdown on a field the operator did not need to fill in.
 *
 * @param {Array<{id:string}>} accounts the company's ACTIVE accounts, as
 *   getBankAccounts() or a payout-run entry's bank_accounts return them
 * @returns {{ account: object|null, single: boolean }} the account to
 *   preselect (null when ambiguous or absent) and whether the field has only
 *   one possible value — the case with no decision in it.
 */
export function defaultBankAccount(accounts = []) {
  const list = Array.isArray(accounts) ? accounts.filter((a) => a && a.id) : [];
  if (list.length === 1) return { account: list[0], single: true };
  return { account: null, single: false };
}

/**
 * How a bank account is named on the payment screens: the account, then the
 * bank when the account's own name does not already say it, then the last four
 * — "Operating ····7959", "Wells Fargo Checking ····7959". Payout-run entries
 * arrive with a `label` already built in SQL, which is used as-is.
 */
export function bankAccountLabel(account) {
  if (!account) return '';
  if (account.label) return account.label;
  const name = (account.account_name || '').trim();
  const bank = (account.bank_name || '').trim();
  const head = bank && !name.toLowerCase().includes(bank.toLowerCase())
    ? [name, bank].filter(Boolean).join(' · ')
    : name || bank;
  const last4 = account.last_four ? ` ····${account.last_four}` : '';
  return `${head}${last4}`.trim();
}
