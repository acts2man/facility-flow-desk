/**
 * Data layer for the ACH Setups worklist (/ach-setup).
 *
 * WHAT THIS SCREEN IS FOR
 * The bank approves a payee per funding company, not per person, so a caregiver
 * can be set up to receive ACH at one company and not at another. The bank
 * needs 3 full business days to approve a new payee, so a gap discovered on
 * payday is already too late — that person gets a live check. This module backs
 * the worklist that is worked down while sitting in the bank portal.
 *
 * THE READ IS ALWAYS A DRY RUN
 * check_ach_enrollment_gaps(p_dry_run) does two very different things:
 *   true  → pure read. Returns the gap rows and writes nothing.
 *   false → ALSO writes/resolves alert rows. That is the cron job's job.
 * The UI must only ever pass true. fetchAchGaps() hardcodes it; there is no
 * parameter for it, deliberately, so no call site can get this wrong.
 *
 * THE WRITE IS ADDRESSED BY THE IDS THE RPC RETURNS
 * Every row carries staff_id and llc_id straight from the function, and those
 * are the ONLY keys a write is ever addressed with. Nothing here matches on a
 * worker's name or a company's display name.
 *
 * THE DATABASE OWNS EVERYTHING DOWNSTREAM OF THE WRITE
 * Triggers on staff_llc_ach_enrollment resolve the matching alert and keep the
 * single rollup task (task_type = 'ach_enrollment_gap_rollup') in step. This
 * module therefore never inserts an alert, never resolves one, and never
 * touches the task table. Do not add any of that here.
 */

import { supabase } from "@/lib/supabaseClient";
import { todayLA } from "@/lib/dateLA";

const TABLE = "staff_llc_ach_enrollment";

/** The note prefix the RPC emits for "no bank account on file anywhere". */
export const NO_ACCOUNT_PREFIX = "NO ACCOUNT ANYWHERE";

/**
 * True when this row is the "we don't have their banking details at all" kind.
 * The operator still gets both actions (they may be collecting the details on
 * the phone right now), but the row calls the situation out.
 *
 * @param {{note?: string}} row
 */
export function needsBankingDetails(row) {
  return String(row?.note || "").startsWith(NO_ACCOUNT_PREFIX);
}

/** The (staff, company) pair key rows and enrollment records are lined up on. */
export function achPairKey(staff_id, llc_id) {
  return `${staff_id}::${llc_id}`;
}

/**
 * Coerce one RPC row into the shape the screen renders. Numeric columns come
 * back from PostgREST as strings for `numeric`, and as numbers for `int`, so
 * both are normalised here once rather than at every call site.
 *
 * @param {object} r  raw row from check_ach_enrollment_gaps
 */
export function normalizeGapRow(r) {
  return {
    ...r,
    exposure: Number(r?.exposure) || 0,
    days: Number(r?.days) || 0,
    days_left: r?.days_left == null ? null : Number(r.days_left),
  };
}

/**
 * Every open ACH enrollment gap: one row per person per paying company,
 * already ordered by exposure descending by the function itself.
 *
 * READ ONLY. p_dry_run is pinned to true — see the module header.
 *
 * @returns {Promise<Array<{staff_id:string, llc_id:string, llc_name:string,
 *   worker:string, contact_email:string|null, contact_phone:string|null,
 *   days:number, exposure:number, gap:string, note:string,
 *   account_last4:string|null, payday:string|null, setup_by:string|null,
 *   days_left:number|null}>>}
 */
export async function fetchAchGaps() {
  const { data, error } = await supabase.rpc("check_ach_enrollment_gaps", { p_dry_run: true });
  if (error) throw error;
  return (data || []).map(normalizeGapRow);
}

/**
 * The enrollment records themselves, keyed by (staff, company).
 *
 * The RPC only reports `submitted_on` inside its prose note; the row needs the
 * date itself to say "Submitted <date> — awaiting approval", so read it from
 * the table. Small table — one row per person per company they have ever been
 * set up at.
 *
 * @returns {Promise<Map<string,{status:string, submitted_on:string|null,
 *   approved_on:string|null, bank_name:string|null, account_last4:string|null,
 *   payee_name_at_bank:string|null}>>}
 */
export async function fetchAchEnrollments() {
  const { data, error } = await supabase
    .from(TABLE)
    .select("staff_id, llc_id, status, submitted_on, approved_on, bank_name, account_last4, payee_name_at_bank");
  if (error) throw error;
  return new Map((data || []).map(r => [achPairKey(r.staff_id, r.llc_id), r]));
}

/**
 * Whether the bank cutoff for this row has already gone: the function says
 * there are no days left, or the setup_by date is before today.
 *
 * @param {{days_left?:number|null, setup_by?:string|null}} row
 * @param {string} today  'YYYY-MM-DD' (Pacific)
 */
export function isPastCutoff(row, today = todayLA()) {
  if (row?.days_left != null && Number(row.days_left) <= 0) return true;
  const setupBy = row?.setup_by ? String(row.setup_by).slice(0, 10) : null;
  return Boolean(setupBy && today && setupBy < today);
}

/** Exactly four digits, or nothing at all. */
export function isValidLast4(value) {
  return /^\d{4}$/.test(String(value ?? ""));
}

/**
 * Build the upsert payload for "Mark Submitted".
 *
 * Optional banking details are written only when supplied, so a re-submission
 * that leaves them blank never wipes what is already on the record. A last-4
 * that is present but not exactly four digits is rejected here, before any
 * network call, with a message the dialog shows inline.
 *
 * @param {{staff_id:string, llc_id:string, bank_name?:string,
 *   account_last4?:string, payee_name_at_bank?:string}} args
 * @param {string} today  'YYYY-MM-DD' (Pacific)
 * @returns {{ok:true, payload:object}|{ok:false, error:string}}
 */
export function buildSubmittedPayload(
  { staff_id, llc_id, bank_name, account_last4, payee_name_at_bank },
  today = todayLA(),
) {
  if (!staff_id || !llc_id) return { ok: false, error: "This row has no staff or company id." };
  const payload = { staff_id, llc_id, status: "pending", submitted_on: today };

  // The account last 4 and the bank name are NOT written by this upsert. They
  // describe the worker's one bank account, so they go through the audited
  // savers that set them at EVERY company (save_ach_account_last4 /
  // save_ach_bank_name). A blank never wipes what is on file.
  const bank = String(bank_name ?? "").trim();

  const last4 = String(account_last4 ?? "").trim();
  if (last4 && !isValidLast4(last4)) {
    return { ok: false, error: "Account last 4 must be exactly four digits." };
  }

  const payee = String(payee_name_at_bank ?? "").trim();
  if (payee) payload.payee_name_at_bank = payee;

  return { ok: true, payload, last4: last4 || null, bank: bank || null };
}

/**
 * Record that a payee has been submitted to the bank for approval.
 *
 * UPSERT, NOT UPDATE. A "not set up" gap has no enrollment record at all, so an
 * update would match zero rows and silently do nothing. The unique key on
 * (staff_id, llc_id) makes the upsert the correct single write for both the
 * "no record yet" and the "record exists but isn't active" cases.
 *
 * @param {{staff_id:string, llc_id:string, bank_name?:string,
 *   account_last4?:string, payee_name_at_bank?:string}} args
 */
export async function markSubmitted(args) {
  const built = buildSubmittedPayload(args);
  if (!built.ok) throw new Error(built.error);
  const { error } = await supabase
    .from(TABLE)
    .upsert(built.payload, { onConflict: "staff_id,llc_id" });
  if (error) throw error;
  // The record exists now, so the account details reach it (and every other
  // company the worker is set up at) through the audited savers.
  try {
    if (built.last4) await saveAccountLast4({ staff_id: args.staff_id, account_last4: built.last4 });
    if (built.bank) await saveBankName({ staff_id: args.staff_id, bank_name: built.bank });
  } catch (e) {
    const err = new Error(
      `Marked as submitted, but the account details were not saved: ${describeWriteError(e)} `
      + "Enter them again on the worker's ACH Payees card.",
    );
    err.cause = e;
    throw err;
  }
}

/**
 * The payee name exactly as the operator typed it, whitespace trimmed, or null
 * when they typed nothing. NOTHING else is normalised: the value is what the
 * bank's payee list shows, and a transposition or misspelling there is the
 * whole point of recording it — "Peti, Ateilaite" is right if that is what the
 * statement will say.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function normalizePayeeName(value) {
  const s = String(value ?? "").trim();
  return s || null;
}

/**
 * Build the upsert payload for "Mark Approved".
 *
 * The payee name is optional and written only when supplied, so approving
 * without it never blanks a name that was captured at submission.
 *
 * @param {{staff_id:string, llc_id:string, payee_name_at_bank?:string}} args
 * @param {string} today  'YYYY-MM-DD' (Pacific)
 * @returns {{ok:true, payload:object}|{ok:false, error:string}}
 */
export function buildApprovedPayload({ staff_id, llc_id, payee_name_at_bank }, today = todayLA()) {
  if (!staff_id || !llc_id) return { ok: false, error: "This row has no staff or company id." };
  const payload = { staff_id, llc_id, status: "active", approved_on: today };
  const payee = normalizePayeeName(payee_name_at_bank);
  if (payee) payload.payee_name_at_bank = payee;
  return { ok: true, payload };
}

/**
 * Record that the bank has approved the payee — the person can now be paid by
 * ACH from this company. Same upsert reasoning as markSubmitted. Works whether
 * or not the row was ever marked submitted.
 *
 * The operator is looking at the bank's payee list at this moment, so this is
 * also where the name the bank shows for the account is captured (optional).
 *
 * @param {{staff_id:string, llc_id:string, payee_name_at_bank?:string}} args
 */
export async function markApproved(args) {
  const built = buildApprovedPayload(args);
  if (!built.ok) throw new Error(built.error);
  const { error } = await supabase
    .from(TABLE)
    .upsert(built.payload, { onConflict: "staff_id,llc_id" });
  if (error) throw error;
}

/**
 * Build the UPDATE for the payee name alone, keyed on (staff, company).
 *
 * This is an UPDATE, not an upsert: it only ever corrects the name on an
 * enrollment that already exists. It must never create an enrollment row —
 * a row's existence is what says the bank has (or is processing) this payee,
 * and a name typed into a payment dialog is not that.
 *
 * A blank value clears the name (null). The callers decide whether blank is
 * allowed: the profile lets an operator clear a wrong entry, the payment
 * dialog disables its Save until something is typed.
 *
 * @param {{staff_id:string, llc_id:string, payee_name_at_bank?:string}} args
 * @returns {{ok:true, match:{staff_id:string, llc_id:string}, payload:{payee_name_at_bank:string|null}}
 *   |{ok:false, error:string}}
 */
export function buildPayeeNamePayload({ staff_id, llc_id, payee_name_at_bank }) {
  if (!staff_id || !llc_id) return { ok: false, error: "This row has no staff or company id." };
  return {
    ok: true,
    match: { staff_id, llc_id },
    payload: { payee_name_at_bank: normalizePayeeName(payee_name_at_bank) },
  };
}

/**
 * Record (or correct) the name the bank's payee list shows for this worker's
 * account at this company. UPDATE only — see buildPayeeNamePayload. Resolves
 * to the row as it now stands; throws if no enrollment exists for the pair,
 * so a caller can never believe a name was saved when nothing was there to
 * carry it.
 *
 * @param {{staff_id:string, llc_id:string, payee_name_at_bank?:string}} args
 * @returns {Promise<{staff_id:string, llc_id:string, status:string, payee_name_at_bank:string|null}>}
 */
export async function savePayeeNameAtBank(args) {
  const built = buildPayeeNamePayload(args);
  if (!built.ok) throw new Error(built.error);
  const { data, error } = await supabase
    .from(TABLE)
    .update(built.payload)
    .eq("staff_id", built.match.staff_id)
    .eq("llc_id", built.match.llc_id)
    .select("staff_id, llc_id, status, payee_name_at_bank")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("No ACH enrollment exists for this worker at this company, so there is nothing to record the name on.");
  return data;
}

/**
 * Every enrollment for ONE worker, at every company they have ever been set
 * up at — the staff profile's banking view. Ordered by company code so the
 * list is stable between refreshes.
 *
 * @param {string} staffId
 * @returns {Promise<Array<{id:string, staff_id:string, llc_id:string, status:string,
 *   submitted_on:string|null, approved_on:string|null, bank_name:string|null,
 *   account_last4:string|null, payee_name_at_bank:string|null}>>}
 */
export async function fetchAchEnrollmentsForStaff(staffId) {
  if (!staffId) return [];
  const { data, error } = await supabase
    .from(TABLE)
    .select("id, staff_id, llc_id, status, submitted_on, approved_on, bank_name, account_last4, payee_name_at_bank")
    .eq("staff_id", staffId)
    .order("llc_id");
  if (error) throw error;
  return data || [];
}

/**
 * Group gap rows by paying company (llc_name — never the raw code).
 *
 * Companies are ordered by total exposure descending and people within a
 * company by exposure descending, because the operator works one bank portal at
 * a time — everything for one company has to be on screen together, and the
 * biggest money first.
 *
 * @param {Array<object>} rows
 */
export function groupByCompany(rows) {
  const byCompany = new Map();
  for (const row of rows) {
    if (!byCompany.has(row.llc_name)) byCompany.set(row.llc_name, []);
    byCompany.get(row.llc_name).push(row);
  }
  return [...byCompany.entries()]
    .map(([llc_name, items]) => ({
      llc_name,
      rows: [...items].sort((a, b) => b.exposure - a.exposure),
      exposure: items.reduce((sum, r) => sum + r.exposure, 0),
    }))
    .sort((a, b) => b.exposure - a.exposure);
}

/**
 * The human-readable message for a Supabase/PostgREST error, so the operator
 * sees what the database actually said rather than a generic apology.
 *
 * @param {unknown} err
 */
export function describeWriteError(err) {
  if (!err) return "Unknown error.";
  const parts = [err.message, err.details, err.hint].filter(Boolean);
  if (parts.length) return parts.join(" — ");
  return typeof err === "string" ? err : String(err);
}

/**
 * ── Account last 4 and bank name ─────────────────────────────────────────────
 *
 * WHY THESE TWO GO THROUGH RPCs WHEN payee_name_at_bank DOES NOT
 * Three reasons, all structural (see the migration
 * 20261123143000_ach_payee_bank_details_edit.sql for the long form):
 *   1. Every change is written to the universal audit_log, and `authenticated`
 *      holds SELECT only on that table — there is no INSERT grant, so a client
 *      cannot write an audit row at all.
 *   2. The standing rule "every ACH setup for the same worker carries the same
 *      last 4" is about a SET of rows. Doing it from the browser would be a
 *      multi-row update plus N audit writes, non-atomically, with a
 *      half-applied state reachable by closing the tab.
 *   3. staff_llc_ach_enrollment has RLS off and full write grants for
 *      `authenticated`, so the existing payee-name field is gated by the client
 *      alone. These two fields are gated in the database as well.
 *
 * The browser therefore sends no column values of its own for these two: it
 * names the worker (and, for the bank name, the company) and the new value, and
 * the database decides which rows move and what history is written.
 */

/**
 * The roles that can edit these fields on screen. The database gate is
 * public.can_edit_ach_bank_details() = can_manage_ach_enrollment(), the same
 * predicate as the table's row security (an active platform admin, or
 * can_run_payout() on an active login).
 *
 * DOCUMENTATION AND A DRIFT TEST, NOT A SECOND GATE. The card itself mounts
 * behind canAccessPayroll (StaffDetail's showPayroll), which is the same three
 * roles; achEnrollmentData.test.js fails if this list and canViewPayRates stop
 * agreeing. Nothing reads it at runtime, deliberately — a parallel runtime
 * predicate is exactly how a client gate and a database gate drift apart.
 */
export const ACH_BANK_DETAIL_ROLES = Object.freeze([
  "app_manager",
  "executive_director",
  "office_manager",
]);

/**
 * The confirmation an operator reads before a last-4 save propagates.
 *
 * The sentence has to survive the state the data is actually in. Measured on
 * live 2026-11-23: 8 of 75 workers already hold DIFFERENT last 4s across their
 * companies, and 13 of 259 rows hold none at all — so "the account ending in X"
 * is not always a single X, and sometimes there is no X. Each case gets its own
 * wording rather than a sentence that quietly lies.
 *
 * @param {{rows: Array<{llc_id?:string, account_last4?:string|null}>,
 *          newLast4: string, workerName?: string}} args
 * @returns {{ok:boolean, error?:string, message?:string, detail?:string|null,
 *            companyCount:number, currentValues:string[], changingCount:number}}
 */
export function describeLast4Change({ rows, newLast4, workerName } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const next = String(newLast4 ?? "").trim();
  const companyCount = list.length;
  const valueOf = (r) => String(r?.account_last4 ?? "").trim();
  const currentValues = [...new Set(list.map(valueOf).filter(Boolean))].sort();
  const changingCount = list.filter((r) => valueOf(r) !== next).length;
  const base = { companyCount, currentValues, changingCount };

  if (!isValidLast4(next)) {
    return { ...base, ok: false, error: "The account last 4 must be exactly four digits." };
  }
  if (companyCount === 0) {
    return {
      ...base,
      ok: false,
      error: "This worker is not set up as an ACH payee at any company, so there is nothing to record an account number on.",
    };
  }

  const who = String(workerName ?? "").trim() || "this worker";
  if (changingCount === 0) {
    return { ...base, ok: true, message: `Every company already reads ${next} for ${who}.`, detail: null };
  }

  // Only the numbers that will actually be replaced; the target is never one of them.
  const fromValues = [...new Set(
    list.map(valueOf).filter((v) => v && v !== next),
  )].sort();
  const where = companyCount === 1
    ? "the 1 company"
    : changingCount === companyCount
      ? `all ${companyCount} companies`
      : `${changingCount} of the ${companyCount} companies`;
  const head = fromValues.length === 0
    ? `This will set the account ending in ${next} at ${where} for ${who}.`
    : `This will change the account ending in ${fromValues.join(" or ")} to ${next} at ${where} for ${who}.`;

  let detail = null;
  const blanks = list.filter((r) => !valueOf(r)).length;
  if (currentValues.length > 1) {
    detail = `These records do not currently agree — ${currentValues.length} different account numbers are on file for ${who}. Saving makes every company read ${next}.`;
  } else if (blanks > 0 && fromValues.length > 0) {
    detail = blanks === 1
      ? `1 of the ${companyCount} records has no account number yet. Saving fills it in too.`
      : `${blanks} of the ${companyCount} records have no account number yet. Saving fills them in too.`;
  }

  return { ...base, ok: true, message: head, detail };
}

/** True when saving `value` would change at least one of the worker's records. */
export function wouldChangeAny(rows, field, value) {
  const next = String(value ?? "").trim();
  return (Array.isArray(rows) ? rows : []).some((r) => String(r?.[field] ?? "").trim() !== next);
}

/**
 * Set the worker's ACH account last 4 at EVERY company they are set up at.
 *
 * The amount of trust placed in the client here is deliberately nil: it sends
 * the worker id and four digits. Which rows move, what the old values were and
 * what goes in the audit log are all decided by the database.
 *
 * p_dry_run is passed EXPLICITLY as false. The function defaults it to true, so
 * a forgotten argument reports and changes nothing; a real save has to say so.
 *
 * @param {{staff_id:string, account_last4:string}} args
 * @returns {Promise<{worker:string|null, new_last4:string, company_count:number,
 *   changed_count:number, changed:Array<{llc_id:string, llc_name:string, old_last4:string|null}>}>}
 */
export async function saveAccountLast4({ staff_id, account_last4 }) {
  if (!staff_id) throw new Error("This row has no staff id.");
  const last4 = String(account_last4 ?? "").trim();
  if (!isValidLast4(last4)) throw new Error("The account last 4 must be exactly four digits.");
  const { data, error } = await supabase.rpc("save_ach_account_last4", {
    p_staff_id: staff_id,
    p_last4: last4,
    p_dry_run: false,
  });
  if (error) throw error;
  return data;
}

/**
 * Set the worker's bank name at EVERY company they are set up at (one account
 * per worker, like the last 4). A blank clears it everywhere.
 *
 * @param {{staff_id:string, bank_name?:string}} args
 * @returns {Promise<{worker:string|null, new_bank_name:string|null, company_count:number,
 *   changed_count:number, changed:Array<{llc_id:string, llc_name:string, old_bank_name:string|null}>}>}
 */
export async function saveBankName({ staff_id, bank_name }) {
  if (!staff_id) throw new Error("This row has no staff id.");
  const { data, error } = await supabase.rpc("save_ach_bank_name", {
    p_staff_id: staff_id,
    p_bank_name: String(bank_name ?? "").trim() || null,
    p_dry_run: false,
  });
  if (error) throw error;
  return data;
}
