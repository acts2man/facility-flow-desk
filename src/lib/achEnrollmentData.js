/**
 * Data layer for the ACH Setup Needed worklist.
 *
 * WHAT THIS SCREEN IS FOR
 * The bank approves a payee per funding company, not per person, so a caregiver
 * can be set up to receive ACH at one company and not at another. Wells Fargo
 * needs 3 full business days to approve a new payee, so a gap discovered on
 * payday is already too late — that person gets a live check. The daily sweep
 * writes these gaps to the alert table, but they sit mixed in with everything
 * else; this module backs the standalone worklist.
 *
 * THE READ IS ALWAYS A DRY RUN
 * check_ach_enrollment_gaps(p_dry_run) does two very different things:
 *   true  → pure read. Returns the gap rows and writes nothing.
 *   false → ALSO writes/resolves alert rows. That is the cron job's job.
 * The UI must only ever pass true. fetchAchGaps() hardcodes it; there is no
 * parameter for it, deliberately, so no call site can get this wrong.
 *
 * RESOLVING IDS FOR THE WRITE
 * The RPC returns display strings (worker name, company DBA name) and no ids,
 * and we are not changing the RPC. So we rebuild the exact two expressions it
 * selects and use them as lookup keys:
 *   worker   = staff.first_name || ' ' || staff.last_name   (status = 'active')
 *   llc_name = coalesce(llc.dba_name, llc.name)
 * See resolveGapIds() for the ambiguity rules. A row we cannot resolve to
 * exactly one (staff_id, llc_id) is rendered without action buttons — we never
 * guess which person or which company a write lands on.
 */

import { supabase } from "@/lib/supabaseClient";
import { todayLA } from "@/lib/dateLA";

const TABLE = "staff_llc_ach_enrollment";

/** The note prefix the RPC emits for "no bank account on file anywhere". */
export const NO_ACCOUNT_PREFIX = "NO ACCOUNT ANYWHERE";

/**
 * True when this row is the "we don't have their banking details at all" kind.
 * Those cannot be actioned in the bank portal — they need the person chased for
 * an account first — so they get their own section and no action buttons.
 *
 * @param {{note?: string}} row
 */
export function needsBankingDetails(row) {
  return String(row?.note || "").startsWith(NO_ACCOUNT_PREFIX);
}

/**
 * Every open ACH enrollment gap: one row per person per paying company.
 *
 * READ ONLY. p_dry_run is pinned to true — see the module header.
 *
 * @returns {Promise<Array<{llc_name:string, worker:string, days:number,
 *   exposure:number, gap:string, note:string}>>}
 */
export async function fetchAchGaps() {
  const { data, error } = await supabase.rpc("check_ach_enrollment_gaps", { p_dry_run: true });
  if (error) throw error;
  return (data || []).map(r => ({ ...r, exposure: Number(r.exposure) || 0, days: Number(r.days) || 0 }));
}

/**
 * The lookup tables needed to turn a gap row's display strings back into ids,
 * plus the contact details the "Need banking details" section chases people on.
 *
 * Returns maps keyed exactly as the RPC builds its output strings.
 */
export async function fetchAchLookups() {
  const [staffRes, llcRes] = await Promise.all([
    // status='active' mirrors the RPC's own filter, so the key space matches.
    supabase
      .from("staff")
      .select("id, first_name, last_name, contact_email, contact_phone")
      .eq("status", "active"),
    supabase.from("llc").select("llc_id, name, dba_name, status"),
  ]);
  if (staffRes.error) throw staffRes.error;
  if (llcRes.error) throw llcRes.error;

  // worker name → [staff rows]. A list, not a single row: a name shared by two
  // active people must resolve to "ambiguous", never to whichever came first.
  const staffByName = new Map();
  for (const s of staffRes.data || []) {
    const key = `${s.first_name || ""} ${s.last_name || ""}`;
    if (!staffByName.has(key)) staffByName.set(key, []);
    staffByName.get(key).push(s);
  }

  // company display name → [llc rows], same reasoning.
  const llcByName = new Map();
  for (const l of llcRes.data || []) {
    const key = l.dba_name || l.name || "";
    if (!llcByName.has(key)) llcByName.set(key, []);
    llcByName.get(key).push(l);
  }

  return { staffByName, llcByName };
}

/**
 * Resolve one gap row to the (staff_id, llc_id) pair its enrollment record is
 * keyed on.
 *
 * AMBIGUITY IS A HARD STOP, NOT A GUESS. A wrong resolution writes "approved"
 * against the wrong person or the wrong company, which is exactly the failure
 * this screen exists to prevent — so anything short of a single match returns
 * `{ resolved: false, reason }` and the caller disables the row's buttons.
 *
 * The one tiebreak we do apply is on company status: a company display name can
 * legitimately be reused by a retired entity (today: "Golden Legacy Elderly
 * Care" exists as an inactive legacy row and as the active company's DBA). An
 * inactive company has no facilities and no payout override pointing at it, so
 * the sweep can never emit a row for one — preferring the active company is a
 * disambiguation, not a preference between two live candidates.
 *
 * @param {{worker:string, llc_name:string}} row
 * @param {{staffByName:Map, llcByName:Map}} lookups
 * @returns {{resolved:boolean, staff_id?:string, llc_id?:string, staff?:object, reason?:string}}
 */
export function resolveGapIds(row, lookups) {
  const staffMatches = lookups?.staffByName?.get(row.worker) || [];
  if (staffMatches.length !== 1) {
    return {
      resolved: false,
      reason: staffMatches.length === 0
        ? "This person could not be matched to a staff record."
        : "More than one active staff record shares this name.",
    };
  }

  let llcMatches = lookups?.llcByName?.get(row.llc_name) || [];
  if (llcMatches.length > 1) {
    const active = llcMatches.filter(l => l.status === "active");
    if (active.length === 1) llcMatches = active;
  }
  if (llcMatches.length !== 1) {
    return {
      resolved: false,
      reason: llcMatches.length === 0
        ? "This company could not be matched."
        : "More than one company shares this name.",
    };
  }

  return {
    resolved: true,
    staff_id: staffMatches[0].id,
    llc_id: llcMatches[0].llc_id,
    staff: staffMatches[0],
  };
}

/**
 * Record that a payee has been submitted to the bank for approval.
 *
 * UPSERT, NOT UPDATE. A "not set up" gap has no enrollment record at all, so an
 * update would match zero rows and silently do nothing. The unique key on
 * (staff_id, llc_id) makes the upsert the correct single write for both the
 * "no record yet" and the "record exists but isn't active" cases.
 *
 * @param {{staff_id:string, llc_id:string}} ids
 */
export async function markSubmitted({ staff_id, llc_id }) {
  const { error } = await supabase
    .from(TABLE)
    .upsert(
      { staff_id, llc_id, status: "pending", submitted_on: todayLA() },
      { onConflict: "staff_id,llc_id" },
    );
  if (error) throw error;
}

/**
 * Record that the bank has approved the payee — the person can now be paid by
 * ACH from this company. Same upsert reasoning as markSubmitted.
 *
 * @param {{staff_id:string, llc_id:string}} ids
 */
export async function markApproved({ staff_id, llc_id }) {
  const { error } = await supabase
    .from(TABLE)
    .upsert(
      { staff_id, llc_id, status: "active", approved_on: todayLA() },
      { onConflict: "staff_id,llc_id" },
    );
  if (error) throw error;
}

/**
 * Approve several payees in one go — what actually happens after a bank visit,
 * where 6-10 payees clear at once.
 *
 * One upsert call, not N: a partial failure part-way through a loop would leave
 * the worklist disagreeing with the bank portal, which is worse than failing the
 * whole batch and letting the operator retry.
 *
 * @param {Array<{staff_id:string, llc_id:string}>} ids
 */
export async function markManyApproved(ids) {
  if (!ids?.length) return;
  const approved_on = todayLA();
  const { error } = await supabase
    .from(TABLE)
    .upsert(
      ids.map(({ staff_id, llc_id }) => ({ staff_id, llc_id, status: "active", approved_on })),
      { onConflict: "staff_id,llc_id" },
    );
  if (error) throw error;
}

/**
 * Group gap rows by paying company for the main worklist.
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
 * Group the "no account anywhere" rows by PERSON instead of by company.
 *
 * Different job, different shape: chasing someone for their banking details is
 * one phone call that fixes every company they're short at, so the person is the
 * unit of work and the companies are the detail.
 *
 * @param {Array<object>} rows
 * @param {{staffByName:Map}} lookups  used only to attach contact details
 */
export function groupByPerson(rows, lookups) {
  const byPerson = new Map();
  for (const row of rows) {
    if (!byPerson.has(row.worker)) byPerson.set(row.worker, []);
    byPerson.get(row.worker).push(row);
  }
  return [...byPerson.entries()]
    .map(([worker, items]) => {
      const matches = lookups?.staffByName?.get(worker) || [];
      const staff = matches.length === 1 ? matches[0] : null;
      return {
        worker,
        companies: [...items].sort((a, b) => b.exposure - a.exposure),
        exposure: items.reduce((sum, r) => sum + r.exposure, 0),
        days: items.reduce((sum, r) => sum + r.days, 0),
        contact_email: staff?.contact_email || null,
        contact_phone: staff?.contact_phone || null,
      };
    })
    .sort((a, b) => b.exposure - a.exposure);
}
