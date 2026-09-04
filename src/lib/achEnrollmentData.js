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
 * The RPC returns display strings (worker name, company DBA name), and we are
 * not changing the RPC. So we rebuild the exact two expressions it selects and
 * use them as lookup keys:
 *   worker   = staff.first_name || ' ' || staff.last_name   (status = 'active')
 *   llc_name = coalesce(llc.dba_name, llc.name)
 * See resolveGapIds() for the ambiguity rules. A row we cannot resolve to
 * exactly one (staff_id, llc_id) is rendered without action buttons — we never
 * guess which person or which company a write lands on.
 *
 * (The deployed function does now also return staff_id and llc_id columns.
 * Switching the write path onto them would delete resolveGapIds entirely, but
 * it is a change to how money-affecting writes are addressed and belongs in its
 * own PR, not smuggled into a display change. Until then every consumer keeps
 * using the SAME resolved ids the buttons write with, so a label can never name
 * a different person than the button beside it would act on.)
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

// ────────────────────────────────────────────────────────────────────────────
// The task this screen's work already has
//
// check_ach_enrollment_gaps raises a system_alert per gap, and
// promote_alerts_to_tasks turns each one into a task in someone's duty list.
// Since 20260904130000 a trigger on staff_llc_ach_enrollment keeps that task in
// step with what happens here, so the two can never disagree. What was still
// missing was the LINK being visible: without it somebody reads the task, comes
// to this screen, and has no way to tell it is the same item.
//
// So this screen shows the task as a LABEL — due date and assignee, no button.
// The work is done here; Tasks only ever points back at this screen.
// ────────────────────────────────────────────────────────────────────────────

/** alert_type the ACH gap detector writes. */
export const ACH_GAP_ALERT_TYPE = "ach_enrollment_gap";

/** Task statuses that still want somebody's attention. */
const OPEN_TASK_STATUSES = new Set(["pending", "submitted", "rework"]);

/** The (staff, company) pair key used to line rows up with alerts and tasks. */
export function achPairKey(staff_id, llc_id) {
  return `${staff_id}::${llc_id}`;
}

/**
 * Pull the ids back out of the detector's own context_key.
 *
 * check_ach_enrollment_gaps writes `ach_gap:<staff_id>:<llc_id>` on every alert
 * it raises, and system_alert_open_context_key_uidx makes that unique among
 * open alerts. It is a structured key, not prose — the ids are exact, and no
 * title or description is ever parsed to find them.
 *
 * @param {string} contextKey
 * @returns {{staff_id:string, llc_id:string}|null}
 */
export function parseAchGapContextKey(contextKey) {
  const parts = String(contextKey || "").split(":");
  // Exactly three segments, the first the known prefix. An llc_id never
  // contains a colon (it is the LLC-NNNN code), so anything else is not ours.
  if (parts.length !== 3 || parts[0] !== "ach_gap") return null;
  const [, staff_id, llc_id] = parts;
  if (!staff_id || !llc_id) return null;
  return { staff_id, llc_id };
}

/**
 * Every ACH-gap alert that has been promoted into a task, keyed both by the
 * (staff, company) pair and by alert id.
 *
 * Three plain queries rather than one nested select: the embedding would have
 * to walk system_alert → task → user_profile, and a relationship-name change
 * anywhere on that path fails at runtime with a message an operator cannot act
 * on. These tables are tiny (one row per open gap).
 *
 * @returns {Promise<{byPair:Map<string,object>, byAlertId:Map<string,object>}>}
 */
export async function fetchAchGapTasks() {
  const alertsRes = await supabase
    .from("system_alert")
    .select("id, context_key, task_id, resolved_at")
    .eq("alert_type", ACH_GAP_ALERT_TYPE)
    .not("task_id", "is", null);
  if (alertsRes.error) throw alertsRes.error;

  const alerts = (alertsRes.data || []).filter(a => parseAchGapContextKey(a.context_key));
  const taskIds = [...new Set(alerts.map(a => a.task_id).filter(Boolean))];

  let tasks = [];
  if (taskIds.length > 0) {
    const taskRes = await supabase
      .from("task")
      .select("id, status, due_date, assigned_to")
      .in("id", taskIds);
    if (taskRes.error) throw taskRes.error;
    tasks = taskRes.data || [];
  }

  const assigneeIds = [...new Set(tasks.map(t => t.assigned_to).filter(Boolean))];
  let profiles = [];
  if (assigneeIds.length > 0) {
    const profRes = await supabase
      .from("user_profile")
      .select("id, display_name, first_name, last_name, email")
      .in("id", assigneeIds);
    if (profRes.error) throw profRes.error;
    profiles = profRes.data || [];
  }

  const nameById = new Map(profiles.map(p => [p.id, profileName(p)]));
  const taskById = new Map(tasks.map(t => [t.id, t]));

  const byPair = new Map();
  const byAlertId = new Map();
  for (const alert of alerts) {
    const ids = parseAchGapContextKey(alert.context_key);
    const task = taskById.get(alert.task_id) || null;
    const entry = {
      alert_id: alert.id,
      alert_open: alert.resolved_at == null,
      staff_id: ids.staff_id,
      llc_id: ids.llc_id,
      task_id: alert.task_id,
      status: task?.status || null,
      due_date: task?.due_date || null,
      assignee_name: task?.assigned_to ? nameById.get(task.assigned_to) || null : null,
      // The label only claims a task is outstanding when it actually is. A
      // cancelled or approved task is history and must not read as live work.
      open: alert.resolved_at == null && OPEN_TASK_STATUSES.has(task?.status),
    };
    byAlertId.set(alert.id, entry);
    // Newest alert wins for a pair: an older resolved one must not mask the
    // live task. Open beats resolved regardless of insertion order.
    const existing = byPair.get(achPairKey(ids.staff_id, ids.llc_id));
    if (!existing || (entry.open && !existing.open)) {
      byPair.set(achPairKey(ids.staff_id, ids.llc_id), entry);
    }
  }
  return { byPair, byAlertId };
}

/** Same name resolution the Tasks screen uses. */
function profileName(p) {
  return (
    p?.display_name ||
    [p?.first_name, p?.last_name].filter(Boolean).join(" ") ||
    p?.email ||
    null
  );
}

/**
 * The enrollment records themselves, keyed by (staff, company).
 *
 * The sweep reports `submitted_on` only inside its prose note; the row needs
 * the date itself to say when to come back, so read it from the table. Small
 * table — one row per person per company they have ever been set up at.
 *
 * @returns {Promise<Map<string,{status:string, submitted_on:string|null, approved_on:string|null}>>}
 */
export async function fetchAchEnrollments() {
  const { data, error } = await supabase
    .from(TABLE)
    .select("staff_id, llc_id, status, submitted_on, approved_on");
  if (error) throw error;
  return new Map(
    (data || []).map(r => [achPairKey(r.staff_id, r.llc_id), r]),
  );
}

/**
 * `dateStr` plus `n` business days, skipping Saturday and Sunday.
 *
 * The client-side twin of public.add_business_days(date, int). Same rule and
 * same limitation: NO holiday calendar (this repo has no holiday table), so a
 * bank holiday inside the window makes the answer optimistic by a day. The
 * detector computes its own cutoff on the same weekdays-only basis.
 *
 * Arithmetic is done in UTC on a date-only value so it never crosses a DST
 * boundary and never depends on the browser's zone.
 *
 * @param {string} dateStr 'YYYY-MM-DD'
 * @param {number} n
 * @returns {string|null}
 */
export function addBusinessDays(dateStr, n) {
  if (!dateStr) return null;
  const [y, m, d] = String(dateStr).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  let left = Math.max(Number(n) || 0, 0);
  while (left > 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const dow = dt.getUTCDay(); // 0 = Sunday, 6 = Saturday
    if (dow !== 0 && dow !== 6) left -= 1;
  }
  const pad = (v) => String(v).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/**
 * When to look at this row again after submitting it to the bank.
 *
 * The task's due date is the answer whenever there is one: the trigger already
 * settled it (three business days, capped at the bank cutoff, never in the
 * past) and the screen must not tell her a different day than her duty list
 * does. The computation below is the fallback for a row with no promoted task,
 * and applies the identical rule.
 *
 * @param {{submitted_on?:string|null, setup_by?:string|null}} args
 * @param {{due_date?:string|null}|null} task
 * @param {string} today  'YYYY-MM-DD' (Pacific)
 * @returns {string|null}
 */
export function recheckDate({ submitted_on, setup_by }, task, today = todayLA()) {
  if (task?.due_date) return task.due_date;
  const recheck = addBusinessDays(submitted_on, 3);
  if (!recheck) return null;
  const capped = setup_by && recheck > setup_by ? setup_by : recheck;
  return capped < today ? today : capped;
}
