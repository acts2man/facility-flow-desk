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

  const bank = String(bank_name ?? "").trim();
  if (bank) payload.bank_name = bank;

  const last4 = String(account_last4 ?? "").trim();
  if (last4) {
    if (!isValidLast4(last4)) {
      return { ok: false, error: "Account last 4 must be exactly four digits." };
    }
    payload.account_last4 = last4;
  }

  const payee = String(payee_name_at_bank ?? "").trim();
  if (payee) payload.payee_name_at_bank = payee;

  return { ok: true, payload };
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

/* ─────────────── Edit bank name / payee name / last 4 (staff profile card) ─────────────── */

/** Digits only, at most four: what the last-4 box lets through as the user types. */
export function sanitizeLast4Input(value) {
  return String(value ?? "").replace(/\D/g, "").slice(0, 4);
}

// Names a person is likely to type into the payee box by mistake when they meant
// the BANK. Compared after lower-casing and stripping punctuation and a trailing
// "bank" / "n a". Deliberately short: the check is a nudge, never a block.
const KNOWN_BANK_NAMES = new Set([
  "wells fargo", "chase", "jpmorgan chase", "jp morgan chase", "jpmorgan", "bank of america", "bofa",
  "us bank", "u s bank", "citibank", "citi", "capital one", "pnc", "td", "td bank", "truist", "ally",
  "usaa", "navy federal", "golden 1", "golden one", "schools first", "sacramento credit union",
  "american river", "river city", "union bank", "wescom", "chime", "sofi", "discover",
]);

function bankKey(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(bank|n a|na)\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when the payee box holds just a bank (no "Last, First" comma): "Wells
 * Fargo", "Chase Bank", "Golden 1 Credit Union".
 */
export function looksLikeBankName(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw.includes(",")) return false;
  const key = bankKey(raw);
  if (KNOWN_BANK_NAMES.has(key) || KNOWN_BANK_NAMES.has(bankKey(`${raw} bank`))) return true;
  return /\bcredit union\b/i.test(raw) || /\bbank\b\s*$/i.test(raw);
}

/**
 * The bank-name / payee-name mix-up check. Warnings only — nothing here blocks a save.
 *
 * @returns {string[]}
 */
export function bankingMixupWarnings({ bank_name, payee_name_at_bank } = {}) {
  const out = [];
  if (String(bank_name ?? "").includes(",")) {
    out.push("Bank name has a comma, which usually means a person's name (Last, First). Check the two boxes are not swapped.");
  }
  if (looksLikeBankName(payee_name_at_bank)) {
    out.push("Payee name looks like a bank, not a person. It should read the way the bank lists the payee, such as Last, First.");
  }
  return out;
}

/**
 * Build the UPDATE for an edit of the three banking fields.
 *
 * Only fields that actually changed are included, and status / approved_on /
 * submitted_on are never in the payload, so an edit cannot move the approval.
 * Last 4 must be exactly four digits (a blank is allowed only when it is
 * already blank). Bank and payee names are trimmed; blank clears to null.
 *
 * @param {{bank_name?:string, payee_name_at_bank?:string, account_last4?:string}} draft
 * @param {{bank_name?:string|null, payee_name_at_bank?:string|null, account_last4?:string|null}} stored
 * @returns {{ok:true, payload:object, changes:Array<{field:string, old:string|null, new:string|null}>}
 *   |{ok:false, error:string}}
 */
export function buildBankingUpdatePayload(draft = {}, stored = {}) {
  const clean = (v) => { const s = String(v ?? "").trim(); return s || null; };
  const next = {
    bank_name: clean(draft.bank_name),
    payee_name_at_bank: clean(draft.payee_name_at_bank),
    account_last4: clean(draft.account_last4),
  };
  const prev = {
    bank_name: clean(stored.bank_name),
    payee_name_at_bank: clean(stored.payee_name_at_bank),
    account_last4: clean(stored.account_last4),
  };
  if (next.account_last4 ? !isValidLast4(next.account_last4) : prev.account_last4) {
    return { ok: false, error: "Last 4 of the account must be exactly four digits (numbers only)." };
  }
  const payload = {};
  const changes = [];
  for (const field of ["bank_name", "payee_name_at_bank", "account_last4"]) {
    if (next[field] !== prev[field]) {
      payload[field] = next[field];
      changes.push({ field, old: prev[field], new: next[field] });
    }
  }
  return { ok: true, payload, changes };
}

/**
 * Save an edit of the banking fields on one enrollment, addressed by its id.
 * UPDATE only; never creates a row and never writes status or any date. The
 * audit row is written by the database trigger on this table, not here.
 * Throws if the row is gone or the database refuses the change.
 *
 * @param {{id:string, payload:object}} args  payload from buildBankingUpdatePayload
 */
export async function saveEnrollmentBanking({ id, payload }) {
  if (!id) throw new Error("This enrollment has no id.");
  const forbidden = ["status", "approved_on", "submitted_on", "staff_id", "llc_id", "id"];
  if (!payload || Object.keys(payload).length === 0 || Object.keys(payload).some((k) => forbidden.includes(k))) {
    throw new Error("Nothing to save, or the change touches a field this screen may not edit.");
  }
  const { data, error } = await supabase
    .from(TABLE)
    .update(payload)
    .eq("id", id)
    .select("id, staff_id, llc_id, status, approved_on, bank_name, account_last4, payee_name_at_bank")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("This ACH enrollment no longer exists.");
  return data;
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
