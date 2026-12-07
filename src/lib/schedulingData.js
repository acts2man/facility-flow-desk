// ============================================================================
// Scheduling tab — live data access.
//
// Read/write layer for the redesigned Scheduling tab (src/pages/Scheduling.jsx).
// The backend is already built; this module ONLY reads the shipped RPCs/tables
// and writes to the columns that exist on schedule_assignment. Every write
// payload is assembled from an EXPLICIT allowlist so a stray field can never be
// sent to a table that lacks it (a hard project rule). Callers wrap each write
// in try/catch and surface the real Supabase error in a toast.
//
// Backend contract (do NOT change the DB here):
//   RPC get_pay_period(p_date date)            -> period + week + deadline info
//   RPC get_period_payout_preview(p_start,p_end)-> per-worker payout rows
//   pay_cycle_setting (id=1)                   -> break/shift defaults
//   schedule_assignment                        -> the editable grid rows
// ============================================================================
import { supabase } from '@/lib/supabaseClient';
import { getPayRateVisibility } from '@/lib/payRateVisibility';
// Time helpers reused from the vetted v7 data layer (single source of truth for
// Pacific wall-clock math). laTimestamp builds a UTC instant for a Pacific hour;
// shiftTimestampDays shifts a timestamp N whole days preserving time-of-day
// across DST; shiftDateDays shifts a YYYY-MM-DD by N days. These are the crux of
// PR #485's time-faithful "Copy last week" and are reused verbatim here.
import { laTimestamp, defaultShiftEnd, shiftTimestampDays, shiftDateDays, laDateOf } from '@/lib/schedulerV7Data';
// Pure intent/plan logic shared with the guardrail dialogs. Importing the split
// rules from one place is what keeps a dialog that says "15 minutes is enough"
// and a write that says it is not from ever both being shipped.
import { MIN_TRAVEL_MINUTES, hmMinutes, validateSplitPlan } from '@/lib/scheduleIntent';
import { fetchAcknowledgedUnavailability, buildUnavailabilityIndex, findUnavailabilityConflict, unavailabilityOverrideNote } from '@/lib/unavailabilityConflicts';
// Double-booking (same caregiver, two homes, OVERLAPPING times) — the pure
// classifier. Times decide, never a row count: a caregiver handing over mid-day
// is ordinary operations and must copy without a word.
import { conflictingRowsFor, doubleBookedOverrideNote } from '@/lib/doubleBooking';
import { isUnavailabilityBlock, isOverrideDenied, isValidOverrideReason, MIN_REASON_LEN } from '@/lib/unavailabilityOverride';
import { MAX_SLOTS } from '@/lib/schedulingConstants';
import { isCancelledShift } from '@/lib/shiftStatus';
// The shift|person key for the timesheet-link map. Defined next to the detection
// rule that reads it (schedulingIssues is pure — no I/O — so this import is safe).
import { timesheetLinkKey } from '@/lib/schedulingIssues';
// Partial day / handover arithmetic — pure, no Supabase, unit-tested separately.
import {
  hmToMinutes, minutesToHm, handoverPlan, handoverNoteLine, applyHandoverNote,
  validateHandoverTime, validateBreaks,
} from '@/lib/partialDayHandover';
import { readTableFor, filterHasPayRate } from "@/lib/staffTables";

// UI-only "#NN " prefix is stripped for display (CLAUDE.md rule 8).
const stripHash = (name) => (name || '').replace(/^#\d+\s*/, '').trim();

// ── Write-payload allowlists ────────────────────────────────────────────────
// Only these columns may ever be written to schedule_assignment from this UI.
// pick() drops everything else, so callers can hand in a loose object safely.
const ASSIGNMENT_INSERT_COLS = [
  'facility_id', 'service_date', 'slot', 'staff_id', 'source_name',
  'source', 'status', 'shift_start', 'shift_end',
  // `note` carries the "UNAVAILABLE OVERRIDE: <reason>" marker when a scheduler books a
  // shift over a caregiver's ACKNOWLEDGED unavailable day (warn-and-override). It's a real
  // column; the allowlist keeps every other stray field out.
  'note',
  // Approved-unavailability override. Only these TWO of the five override
  // columns are ever written from a client: block_schedule_for_unavailability()
  // stamps unavailability_override_by / _at / _time_off_id itself, from auth.uid()
  // and the notice it matched. Sending those from here would let a caller
  // mis-attribute an override, so they are deliberately absent from every
  // allowlist in this file.
  'unavailability_override', 'unavailability_override_reason',
];
const ASSIGNMENT_UPDATE_COLS = [
  'staff_id', 'source_name', 'lead_note',
  // Break windows are auto-staggered by the DB trigger (recompute_staggered_breaks)
  // off each caregiver's slot; these stay in the read/allowlist so the board can
  // render them and legacy manual writers keep working on guarded (past/locked) days.
  'break_1_start', 'break_1_end', 'break_2_start', 'break_2_end', 'break_3_start', 'break_3_end',
  // Manual break override: pins a hand-set window past the auto-stagger trigger.
  'breaks_manual', 'breaks_manual_reason', 'breaks_manual_by', 'breaks_manual_at',
  'confirmed_at', 'confirmed_by', 'locked',
  // Per-shift trainee marker (boolean NOT NULL DEFAULT false). Visual/operational
  // only — never touches pay, rates, or coverage math.
  'is_trainee',
  // Reassigning an existing cell to a caregiver who is on approved time off trips
  // the same trigger an insert does (it fires on UPDATE OF staff_id), so the
  // override pair has to be writable on this path too.
  'unavailability_override', 'unavailability_override_reason',
];
// Attendance ack fields. Caregivers write these from their emailed shift link;
// the office writes the SAME fields from the Scheduling cell menu when a
// caregiver phones in or simply doesn't show.
//   ack_status is CHECK-constrained to (NULL | 'confirmed' | 'late' | 'absent').
//   There is NO enum value for no-call-no-show and NO migration in this PR, so
//   an explicit office no-call-no-show is recorded on the table's generic,
//   otherwise-unused exception_type/exception_reason columns instead of forcing
//   a value the CHECK would reject. (The report ALSO derives NCNS once a shift
//   ends with no timecard, so this flag is only for marking it proactively.)
//   There is NO column that records WHO set the ack (office vs caregiver). We
//   deliberately do not overload confirmed_by / source / acknowledged_by for
//   that; a dedicated `ack_source` column is proposed in the PR for a later
//   migration.
const ASSIGNMENT_ACK_COLS = [
  'ack_status', 'ack_at', 'expected_arrival', 'absence_reason',
  'exception_type', 'exception_reason',
];
// Moving an assignment cell→cell rewrites its placement (facility/date/slot) and
// its shift instants (kept in step with the new date). These are real columns;
// the allowlist keeps a stray field from ever reaching the table.
const ASSIGNMENT_MOVE_COLS = [
  'facility_id', 'service_date', 'slot', 'shift_start', 'shift_end',
  // Moving a shift onto an acknowledged unavailable date records the override reason too.
  'note',
  // A move rewrites service_date, which the trigger watches — dragging a shift
  // onto an approved-time-off day is blocked exactly like creating one there.
  'unavailability_override', 'unavailability_override_reason',
];
// Split-shift columns (BUILD 1). These are NOT yet on schedule_assignment — the
// PR reports the one-time additive migration and this UI degrades gracefully
// until it is applied (reads return empty, writes surface a clear message). When
// the migration lands, splits light up with no further code change.
//   split_group_id uuid  — links the caregiver's two rows for one split day
//                          (NULL = a normal, single-home day).
//   is_pay_home    bool   — TRUE on the START home row (the 07:00 clock); this is
//                          the home whose LLC pays the single daily rate. Stored
//                          explicitly, never inferred from row ordering.
// Leave/arrive times reuse the existing shift_end (leave the pay home) and
// shift_start (arrive at the second home) instants — no new time columns needed.
const ASSIGNMENT_SPLIT_COLS = [
  'split_group_id', 'is_pay_home', 'shift_start', 'shift_end',
];
// Partial day / handover columns. Two caregivers divide ONE day at ONE home, so
// each row gets its REAL hours, its own breaks inside those hours, and the shared
// audit note. All of these already exist on schedule_assignment — no migration.
// breaks_manual MUST ride along in the same UPDATE: trg_stagger_breaks fires
// AFTER every write and recompute_staggered_breaks would otherwise put the
// slot-pattern breaks straight back (it skips only `breaks_manual is not true`).
const ASSIGNMENT_HANDOVER_COLS = [
  'shift_start', 'shift_end', 'note',
  'break_1_start', 'break_1_end', 'break_2_start', 'break_2_end', 'break_3_start', 'break_3_end',
  'breaks_manual', 'breaks_manual_reason', 'breaks_manual_by', 'breaks_manual_at',
];
function pick(obj, allow) {
  const out = {};
  for (const k of allow) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

// Fetch every row of a query in ≤1000-row pages (PostgREST caps at 1000), so a
// full 14-day period (~800+ rows) is never silently truncated.
async function fetchAll(build) {
  const PAGE = 1000;
  let from = 0;
  const out = [];
  for (;;) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return out;
}

// ── Pay period (RPC) ────────────────────────────────────────────────────────
// get_pay_period(p_date) returns a single-row set. Passing p_date lets the
// prev/next arrows jump periods (a date inside the desired period).
export async function getPayPeriod(dateISO) {
  const { data, error } = await supabase.rpc('get_pay_period', dateISO ? { p_date: dateISO } : {});
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error('get_pay_period returned no rows');
  // The real period-close time is pay_period.lock_at. The RPC doesn't return it,
  // so read it straight from the table for this period (matched on period_start).
  // Enhancement-only: any failure degrades to no lock_at, never blocks the header.
  if (row.period_start) {
    const { data: pp, error: ppErr } = await supabase
      .from('pay_period')
      .select('lock_at')
      .eq('period_start', row.period_start)
      .limit(1);
    if (!ppErr && pp && pp[0]?.lock_at) row.lock_at = pp[0].lock_at;
  }
  return row; // { period_start, period_end, week1_start, week2_start, lock_at, days_remaining }
}

// ── Payout preview (RPC) ────────────────────────────────────────────────────
// Defaults to the current period when start/end are omitted.
export async function getPayoutPreview(startISO, endISO) {
  const args = {};
  if (startISO) args.p_start = startISO;
  if (endISO) args.p_end = endISO;
  const { data, error } = await supabase.rpc('get_period_payout_preview', args);
  if (error) throw error;
  return data || [];
}

// ── Pay cycle settings (break/shift defaults) ───────────────────────────────
export async function getPayCycleSetting() {
  const { data, error } = await supabase
    .from('pay_cycle_setting')
    .select('id,frequency,anchor_period_start,submission_cutoff_time,default_break_1_start,default_break_1_end,default_break_2_start,default_break_2_end,default_shift_start')
    .eq('id', 1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// ── Bootstrap: homes, staff pool, LLC labels ────────────────────────────────
// One call feeds the whole tab: the canonical schedulable homes (grid rows),
// the active staff directory (assign pool + display/aka lookup), and friendly
// LLC labels (row sub-label, filters, "Paid by" badges).
//
// `staffIds` (view-only board, Administrator Overseer): when an ARRAY is given the staff read is narrowed to those ids and to the
// display columns only (no phone, no email, no bounce or do-not-rehire fields), through the SAME staff_directory read. The ids are the
// caregivers on shifts at her homes, taken from the rows the board already loaded from schedule_assignment_overseer. Any other call
// (including a React Query context object, as PayoutPreview / PayoutRuns pass) reads exactly what it always did.
const STAFF_ID_CHUNK = 100;
export async function getSchedulingBootstrap(opts) {
  const staffIds = Array.isArray(opts?.staffIds) ? [...new Set(opts.staffIds.filter(Boolean))] : null;
  // FETCH-level pay-rate enforcement: only include the pay columns in the SELECT
  // when the viewer is authorized (payRateVisibility.js). This query bypasses the
  // Supabase entity adapter, so it must gate the columns itself — otherwise a
  // scheduler / Team Lead loading the coverage board would receive pay_rate in
  // the network response even though the Payout Preview page is gated away.
  const canSeePay = getPayRateVisibility();
  const staffCols = staffIds
    ? 'id,first_name,last_name,aka_names,role,status'
    : canSeePay
    ? 'id,first_name,last_name,aka_names,role,status,do_not_rehire,contact_phone,contact_email,email_bounced_at,email_bounce_reason,pay_rate,payment_method,payout_llc_override'
    : 'id,first_name,last_name,aka_names,role,status,do_not_rehire,contact_phone,contact_email,email_bounced_at,email_bounce_reason';
  const readStaff = () => supabase.from(readTableFor('staff')).select(staffCols).order('first_name', { ascending: true });
  const readStaffNarrow = async () => {
    const chunks = [];
    for (let i = 0; i < staffIds.length; i += STAFF_ID_CHUNK) chunks.push(staffIds.slice(i, i + STAFF_ID_CHUNK));
    const parts = await Promise.all(chunks.map((c) => readStaff().in('id', c)));
    const failed = parts.find((r) => r.error);
    return { data: failed ? null : parts.flatMap((r) => r.data || []), error: failed ? failed.error : null };
  };
  const [staffR, facR, senderR, llcR] = await Promise.all([
    staffIds ? readStaffNarrow() : readStaff(),
    supabase.from('facility').select('id,home_number,name,display_name,capacity,llc_id,status,facility_type,break_count'),
    // doc_noun = the caregiver-facing name each LLC gives the document ("Activity
    // Log", "Time Log", "Service Log", …). Caregivers are 1099 contractors, so the
    // word "timesheet" must never reach them OR the scheduler prompting on their
    // behalf — see docNounForFacility below.
    supabase.from('llc_sender').select('llc_id,display_name,doc_noun'),
    supabase.from('llc').select('llc_id,name'),
  ]);
  if (staffR.error) throw staffR.error;
  if (facR.error) throw facR.error;
  // Label data is enhancement-only — degrade gracefully, never block the tab.
  const senderRows = senderR.error ? [] : (senderR.data || []);
  const llcRows = llcR.error ? [] : (llcR.data || []);

  const staff = (staffR.data || []).map((s) => ({
    id: s.id,
    first: s.first_name || '',
    last: s.last_name || '',
    name: `${s.first_name || ''} ${s.last_name || ''}`.trim() || '(unnamed)',
    aka: Array.isArray(s.aka_names) ? s.aka_names.filter(Boolean) : [],
    role: s.role || '',
    status: s.status || 'active',
    // DO NOT REHIRE: kept on the directory record so existing chips still
    // resolve a name/label, but the pickers/rails exclude flagged staff so they
    // can never be newly scheduled. See StaffPicker / AvailableStaffPanel.
    do_not_rehire: !!s.do_not_rehire,
    phone: s.contact_phone || null,
    email: s.contact_email || null,
    // Deliverability, not just presence. staff.email_bounced_at is set by the
    // resend-inbound webhook on a hard bounce or spam complaint; while it is set,
    // mail is demonstrably not reaching this person, so the board must treat the
    // address as unusable even though contact_email is filled in. See
    // emailReachable() in schedulingIssues.js — this is what NO EMAIL now keys on.
    emailBouncedAt: s.email_bounced_at || null,
    emailBounceReason: s.email_bounce_reason || null,
    // Only present when authorized (the columns aren't even selected otherwise).
    pay_rate: canSeePay ? s.pay_rate : undefined,
    payment_method: canSeePay ? (s.payment_method || null) : undefined,
    payout_llc_override: canSeePay ? (s.payout_llc_override || null) : undefined,
  }));
  const staffById = {};
  staff.forEach((s) => { staffById[s.id] = s; });

  // LLC label resolution: llc_sender.display_name wins, then legal llc.name,
  // then the bare code. Codes here keep the full "LLC-NNNN" form.
  const senderByCode = {};
  senderRows.forEach((s) => { if (s.llc_id && s.display_name) senderByCode[s.llc_id] = s.display_name; });
  const legalByCode = {};
  llcRows.forEach((l) => { if (l.llc_id) legalByCode[l.llc_id] = l.name; });
  const llcLabelFor = (code) => senderByCode[code] || legalByCode[code] || code || '—';

  // Facility → the LLC's own name for the caregiver document. Mirrors the rule in
  // the shared edge renderer (docNounOf in _shared/caregiverEmails.ts) and in
  // timecardReject.resolveDocNoun: the literal word "Timesheet" is the fallback
  // ONLY when doc_noun is null/blank, never a substitute for a configured noun.
  const docNounByCode = {};
  senderRows.forEach((s) => {
    const n = typeof s.doc_noun === 'string' ? s.doc_noun.trim() : '';
    if (s.llc_id && n) docNounByCode[s.llc_id] = n;
  });

  const facById = {};
  (facR.data || []).forEach((f) => {
    facById[f.id] = {
      id: f.id,
      home_number: f.home_number,
      name: stripHash(f.display_name || f.name),
      capacity: f.capacity || 0,
      llc_id: f.llc_id || null,
      llc_label: llcLabelFor(f.llc_id),
      status: f.status,
      facility_type: f.facility_type,
      // How many breaks this home gives per shift. Used when proposing break
      // windows for a partial-day handover so a 10-hour leg is not handed the
      // full-day pattern. Defaults to 3 (the value every main home carries).
      break_count: Number.isFinite(f.break_count) ? f.break_count : 3,
    };
  });

  // Canonical schedulable homes: active "main" care homes with a numeric
  // home_number, sorted by that number. These are the grid rows.
  const homes = (facR.data || [])
    .filter((f) => f.facility_type === 'main' && f.status === 'active' && /^[0-9]+$/.test(f.home_number || ''))
    .map((f) => ({
      id: f.id,
      home_number: f.home_number,
      n: parseInt(f.home_number, 10),
      name: stripHash(f.display_name || f.name),
      llc_id: f.llc_id || null,
      llc_label: llcLabelFor(f.llc_id),
      capacity: f.capacity || 0,
      break_count: Number.isFinite(f.break_count) ? f.break_count : 3,
    }))
    .sort((a, b) => a.n - b.n);

  // LLC filter options: only LLCs that own ≥1 active main home.
  const eligible = {};
  homes.forEach((h) => { if (h.llc_id) eligible[h.llc_id] = true; });
  const llcOptions = Object.keys(eligible)
    .map((llc_id) => ({ llc_id, label: llcLabelFor(llc_id) }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const docNounForFacility = (facilityId) => {
    const llcId = facilityId ? facById[facilityId]?.llc_id : null;
    return (llcId && docNounByCode[llcId]) || 'Timesheet';
  };

  return { staff, staffById, homes, facById, llcOptions, llcLabelFor, docNounForFacility };
}

// ── Staff who HAVE a pay rate on file (id-only — never an amount) ───────────
// Used by the board's NO-PAY-RATE issue detector. A scheduler / Team Lead may
// not see pay AMOUNTS (payRateVisibility gates the columns), but they must be
// able to see WHO would be paid $0. Same lookup order as the one rate
// definition, public.payout_rate_at_home() (2026-11-04): a home's own rate,
// else the person's default. The set holds
//   '<staff_id>'               a DEFAULT rate on `staff.pay_rate` (every home)
//   '<staff_id>@<facility_id>' an ACTIVE role row with its own rate there
// built by FILTERING on the pay column without ever SELECTING it. The dollar
// figure never crosses the wire; only ids do. Enhancement-only: on any error it
// returns an empty set and the detector simply skips the rule (see caller).
export const payRateHomeKey = (staffId, facilityId) => `${staffId}@${facilityId}`;

export async function getStaffWithPayRate() {
  const ids = new Set();
  const [staffR, sraR] = await Promise.all([
    filterHasPayRate(supabase.from(readTableFor('staff')).select('id')),
    filterHasPayRate(supabase.from(readTableFor('staff_role_assignment')).select('staff_id,facility_id').eq('status', 'active')),
  ]);
  if (staffR.error) throw staffR.error;
  (staffR.data || []).forEach((r) => { if (r.id) ids.add(r.id); });
  // staff_role_assignment is enhancement data — degrade gracefully if it errors.
  if (!sraR.error) (sraR.data || []).forEach((r) => {
    if (r.staff_id && r.facility_id) ids.add(payRateHomeKey(r.staff_id, r.facility_id));
  });
  return ids;
}

// ── Period assignments (grid cells) ─────────────────────────────────────────
// Every editable field the grid needs for a [startISO, endISO] window.
export async function getPeriodAssignments(startISO, endISO) {
  return fetchAll(() =>
    supabase
      .from('schedule_assignment')
      .select('id,facility_id,service_date,slot,staff_id,source_name,note,lead_note,status,shift_start,shift_end,break_1_start,break_1_end,break_2_start,break_2_end,break_3_start,break_3_end,breaks_manual,breaks_manual_reason,breaks_manual_by,breaks_manual_at,confirmed_at,confirmed_by,locked,is_trainee,exception_type,exception_reason,ack_status,ack_at,expected_arrival,absence_reason,unavailability_override,unavailability_override_reason,unavailability_override_by,unavailability_override_at,unavailability_override_time_off_id')
      .gte('service_date', startISO)
      .lte('service_date', endISO)
      .order('service_date', { ascending: true })
      .order('slot', { ascending: true })
  );
}

// ── Period assignments for the Administrator Overseer (view only) ───────────
// She has no policy on schedule_assignment. She reads public.schedule_assignment_overseer (migration 20261204011000): her own
// homes only, and ONLY these columns. No free-text column (note, lead_note, absence_reason, exception_*, breaks_manual*,
// unavailability_override*), no source_name and no who/when column exists in the view, so none can reach her screen.
// `name_hidden` marks a shift with no linked caregiver: the grid shows "Unassigned name" for it (ScheduleGrid staffLabel).
export const OVERSEER_SCHEDULE_VIEW = 'schedule_assignment_overseer';
export const OVERSEER_SCHEDULE_COLUMNS = 'id,facility_id,service_date,slot,staff_id,shift_start,shift_end,break_1_start,break_1_end,break_2_start,break_2_end,break_3_start,break_3_end,status';
export async function getPeriodAssignmentsOverseer(startISO, endISO) {
  const rows = await fetchAll(() =>
    supabase
      .from(OVERSEER_SCHEDULE_VIEW)
      .select(OVERSEER_SCHEDULE_COLUMNS)
      .gte('service_date', startISO)
      .lte('service_date', endISO)
      .order('service_date', { ascending: true })
      .order('slot', { ascending: true })
  );
  return (rows || []).map((r) => ({ ...r, name_hidden: !r.staff_id }));
}

// ── Display names for CRM users (not caregivers) ────────────────────────────
// unavailability_override_by is an auth user id, stamped by the trigger from
// auth.uid(). It resolves against user_profile — the OFFICE staff table — not
// `staff`, which holds caregivers. Used to name who overrode an approved notice
// on the board chip and on the override report.
//
// Enhancement-only: on any error, or for an id with no profile row, the caller
// simply omits the "by" clause. A uuid must never be shown to a user.
export async function getUserDisplayNames(ids) {
  const wanted = [...new Set((ids || []).filter(Boolean))];
  if (!wanted.length) return {};
  const { data, error } = await supabase
    .from('user_profile')
    .select('id,display_name,first_name,last_name,email')
    .in('id', wanted);
  if (error) {
    console.error('[Scheduling] override-by name lookup failed:', error);
    return {};
  }
  const out = {};
  (data || []).forEach((u) => {
    const full = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
    const name = (u.display_name || '').trim() || full || u.email || null;
    if (name) out[u.id] = name;
  });
  return out;
}

// ── Writes (all allowlisted) ────────────────────────────────────────────────

// ── Planned shift windows (shared with the double-booking check) ────────────
// The board has to know WHEN a shift it is about to write will run, before it
// writes it — that is the only way to tell an impossible overlap from a
// legitimate mid-day handover. These two helpers are the single source of truth
// for those instants, used BOTH by the writers below and by the caller's
// pre-write check, so the times the check compares are byte-for-byte the times
// that will be stored. A second copy of this arithmetic in the page is exactly
// how a check drifts out of step with the write it is guarding.

// The window createAssignment will store for these arguments.
export function plannedShiftWindow({ service_date, shift_start, shift_end }) {
  return {
    shift_start: shift_start || laTimestamp(service_date, 7),
    shift_end: shift_end || defaultShiftEnd(service_date),
  };
}

// The window the SECOND leg of a split will store: from the Pacific arrival time
// on the service date to the documented overnight boundary (next-day 06:59 PT).
// Exported so the double-booking guard can be run against the instants
// createSplitDay will actually write, rather than a guess at them — a check that
// tests different times from the write it guards is worse than no check.
export function plannedSplitLegWindow(service_date, arriveTime) {
  return {
    shift_start: laTimeStampHM(service_date, arriveTime),
    shift_end: laTimeStampHM(shiftDateDays(service_date, 1), '06:59'),
  };
}

// The window moveAssignment will store when `row` lands on `service_date`: the
// same instants shifted by the whole-day delta, so 07:00 → next-day 06:59 stays
// intact across the move (and across a DST boundary).
export function plannedMoveWindow(row, service_date) {
  const [Y1, M1, D1] = String(row.service_date).split('-').map(Number);
  const [Y2, M2, D2] = String(service_date).split('-').map(Number);
  const dayDelta = Math.round(
    (Date.UTC(Y2, M2 - 1, D2) - Date.UTC(Y1, M1 - 1, D1)) / 86400000,
  );
  return {
    dayDelta,
    shift_start: dayDelta && row.shift_start ? shiftTimestampDays(row.shift_start, dayDelta) : row.shift_start,
    shift_end: dayDelta && row.shift_end ? shiftTimestampDays(row.shift_end, dayDelta) : row.shift_end,
  };
}

// Create a new assignment in `slot` (caller computes the next free slot).
// Default shift is a 24-hour live-in day: 07:00 → 06:59 the NEXT day, Pacific,
// unless the caller passes explicit times (a hand-set custom shift is honored).
// The end is derived from the service_date via defaultShiftEnd — never start+12h
// — and satisfies the NOT NULL + shift_end > shift_start constraints.
export async function createAssignment({
  facility_id, service_date, slot, staff_id, source_name, shift_start, shift_end, note,
  unavailability_override, unavailability_override_reason,
}) {
  const payload = pick({
    facility_id,
    service_date,
    slot,
    staff_id: staff_id || null,
    source_name: source_name || null,
    source: 'manual',
    status: 'scheduled',
    ...plannedShiftWindow({ service_date, shift_start, shift_end }),
    note: note?.trim() ? note.trim() : undefined,
    // Sent only on an override retry; omitted entirely on a normal create so the
    // column keeps its `false` default.
    unavailability_override: unavailability_override ? true : undefined,
    unavailability_override_reason: unavailability_override ? unavailability_override_reason : undefined,
  }, ASSIGNMENT_INSERT_COLS);
  const { data, error } = await supabase.from('schedule_assignment').insert(payload).select().single();
  if (error) throw error;
  return data;
}

// Reassign the staff on an EXISTING cell (keeps its slot). Pass staff_id=null
// to clear the linkage; source_name carries the display fallback.
export async function reassignCellStaff(id, { staff_id, source_name, unavailability_override, unavailability_override_reason }) {
  const payload = pick({
    staff_id: staff_id || null,
    source_name: source_name ?? undefined,
    unavailability_override: unavailability_override ? true : undefined,
    unavailability_override_reason: unavailability_override ? unavailability_override_reason : undefined,
  }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// Delete a cell assignment.
export async function removeAssignment(id) {
  const { error } = await supabase.from('schedule_assignment').delete().eq('id', id);
  if (error) throw error;
  return true;
}

// True when a timecard already exists for this assignment's staff + facility +
// work_date. A timecard is keyed (staff_id, facility_id, work_date); the
// assignment's service_date is that work_date. Unlinked rows (no staff_id) can
// never have a timecard, so they short-circuit to false.
export async function assignmentHasTimecard({ staff_id, facility_id, service_date }) {
  if (!staff_id || !facility_id || !service_date) return false;
  const { data, error } = await supabase
    .from('timecard')
    .select('id')
    .eq('staff_id', staff_id)
    .eq('facility_id', facility_id)
    .eq('work_date', service_date)
    .limit(1);
  if (error) throw error;
  return (data || []).length > 0;
}

// Remove an assignment, but refuse when a timesheet has already been submitted
// for that shift — a timecard is downstream of the schedule and must be handled
// from the Timesheets screen, never silently orphaned by deleting its shift.
// The thrown error carries code 'TIMECARD_EXISTS' so callers can toast a
// specific, non-technical message.
export async function removeAssignmentGuarded(row) {
  if (await assignmentHasTimecard(row)) {
    const err = new Error(
      'A timesheet has already been submitted for this shift. It must be handled from the Timesheets screen.',
    );
    err.code = 'TIMECARD_EXISTS';
    throw err;
  }
  return removeAssignment(row.id);
}

// Set / clear the team-lead note on a cell.
export async function setLeadNote(id, lead_note) {
  const payload = pick({ lead_note: lead_note?.trim() ? lead_note.trim() : null }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// Confirm (or un-confirm) a shift. `confirmed_by` is free text (user email).
export async function setCellConfirmed(id, { confirmed, confirmed_by, nowISO }) {
  const payload = pick(
    confirmed
      ? { confirmed_at: nowISO || new Date().toISOString(), confirmed_by: confirmed_by || null }
      : { confirmed_at: null, confirmed_by: null },
    ASSIGNMENT_UPDATE_COLS,
  );
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// Record an attendance ack on a cell from the OFFICE (BUILD 2). Writes the same
// columns the caregiver's emailed link writes, so the Attendance Exceptions
// report treats an office-recorded and a caregiver-reported ack identically.
// One call keeps the ack group and the no-show flag mutually consistent:
//   'confirmed' → ack_status='confirmed'; clear arrival/reason + no-show flag
//   'late'      → ack_status='late', expected_arrival set; clear the rest
//   'absent'    → ack_status='absent', absence_reason set; clear the rest
//   'no_show'   → CHECK forbids this ack_status, so record it on the generic
//                 exception_type='no_call_no_show' (+ optional reason) and leave
//                 ack_status NULL (the caregiver never responded)
//   null        → clear the ack entirely (both groups)
// ack_at is stamped for any real ack so "has responded" logic sees it.
export async function setCellAck(id, { ack_status, expected_arrival, absence_reason, nowISO } = {}) {
  const norm = ack_status || null;
  const isAck = norm === 'confirmed' || norm === 'late' || norm === 'absent';
  const now = nowISO || new Date().toISOString();
  const reason = absence_reason?.trim() ? absence_reason.trim() : null;
  const payload = pick({
    ack_status: isAck ? norm : null,
    ack_at: isAck ? now : null,
    expected_arrival: norm === 'late' ? (expected_arrival || null) : null,
    absence_reason: norm === 'absent' ? reason : null,
    exception_type: norm === 'no_show' ? 'no_call_no_show' : null,
    exception_reason: norm === 'no_show' ? reason : null,
  }, ASSIGNMENT_ACK_COLS);
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// Lock / unlock a cell (locked cells are read-only for non-admins).
export async function setCellLocked(id, locked) {
  const payload = pick({ locked: !!locked }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// ── Trainee marker ──────────────────────────────────────────────────────────
// is_trainee is a per-shift, visual/operational flag ONLY — it is never wired
// into pay, rates, or payout. These writers just flip the boolean.

// Flag / unflag ONE shift as a trainee shift.
export async function setCellTrainee(id, isTrainee) {
  const payload = pick({ is_trainee: !!isTrainee }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// Flag / unflag a caregiver's remaining shifts at ONE home through the end of the
// current pay period. Training typically runs a few days to a week, so the office
// sets it once instead of touching every cell. The write matches
// (staff_id, facility_id) with service_date in [fromDateISO, periodEndISO] — the
// toggled date forward, never backward, and never past period_end. Returns the
// number of rows updated.
export async function setTraineeForRemainingShifts({ staff_id, facility_id, fromDateISO, periodEndISO, isTrainee }) {
  if (!staff_id || !facility_id || !fromDateISO || !periodEndISO) {
    throw new Error('setTraineeForRemainingShifts needs staff_id, facility_id, fromDateISO and periodEndISO.');
  }
  const payload = pick({ is_trainee: !!isTrainee }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase
    .from('schedule_assignment')
    .update(payload)
    .eq('staff_id', staff_id)
    .eq('facility_id', facility_id)
    .gte('service_date', fromDateISO)
    .lte('service_date', periodEndISO)
    .select('id');
  if (error) throw error;
  return (data || []).length;
}

// ── Manual break overrides ──────────────────────────────────────────────────
// Breaks are auto-staggered by the DB trigger off each caregiver's slot. A
// scheduler can PIN one person's breaks (a medical appointment, a resident
// crisis, a shift swap): recompute_staggered_breaks skips rows with
// breaks_manual=true, so a pinned window survives every later write. The other
// caregivers on the day keep restaggering around the pinned one.
// The collision guardrail lives in the pure, unit-tested breakStagger module.

// PIN one cell's breaks: write the three windows plus breaks_manual=true and the
// provenance (reason, who, when). A non-empty reason is REQUIRED. The trigger
// fires but recompute skips this (now-manual) row, so the windows stick.
export async function setCellBreaksManual(id, { breaks, reason, userId }) {
  const r = (reason || '').trim();
  if (!r) throw new Error('A reason is required to hand-set a break.');
  const payload = pick({
    break_1_start: breaks.break_1_start ?? null,
    break_1_end: breaks.break_1_end ?? null,
    break_2_start: breaks.break_2_start ?? null,
    break_2_end: breaks.break_2_end ?? null,
    break_3_start: breaks.break_3_start ?? null,
    break_3_end: breaks.break_3_end ?? null,
    breaks_manual: true,
    breaks_manual_reason: r,
    breaks_manual_by: userId || null,
    breaks_manual_at: new Date().toISOString(),
  }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// Unpin ("Reset to auto"): clear the flag + provenance. This is an ordinary
// UPDATE, so the trigger re-runs and the row restages to the computed pattern.
export async function clearCellBreaksManual(id) {
  const payload = pick({
    breaks_manual: false,
    breaks_manual_reason: null,
    breaks_manual_by: null,
    breaks_manual_at: null,
  }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// ── Copy forward (scoped) ───────────────────────────────────────────────────
// Reuses the vetted copyWeek algorithm from schedulerV7Data.js (the PR #485
// behaviour) and adds a scope filter. Source rows are copied forward into the
// target window, shifted by EXACTLY the gap between the two windows' start dates
// (the copied span — 14 days for a whole pay period, 7 for a single week, always
// derived here, never hardcoded). This is the whole point of copy forward: what
// was worked becomes the starting scaffold for what is being built.
//   • The offset is computed from sourceStart → targetStart, so a source date of
//     7/11 lands on 7/25 when the span is 14, and 8/15 lands on 8/22 when it is
//     7. Never a fixed +7 and never a fixed +14 — the CALLER chooses the windows
//     (see copyForwardWindows in src/lib/copyForwardRange.js) and this function
//     honours whatever gap they describe.
//   • shift_start/shift_end are carried FROM THE SOURCE ROW and shifted by that
//     same offset in Pacific wall-clock (shiftTimestampDays), preserving the
//     time-of-day and any overnight day-offset (07:00 → next-day 06:59). Times
//     are never hardcoded.
//   • A source row is SKIPPED when the TARGET window already holds the same
//     (facility_id, staff_id, service_date) — unlinked rows dedupe on
//     (facility_id, source_name, service_date). The dedupe set is built ONLY
//     from target rows, so an empty target (the normal "building next period"
//     case) skips nothing, and shifts already scheduled in the target are kept:
//     re-running only fills gaps. A repeat click / refresh is a no-op
//     (server-side idempotency), never a double-insert.
//   • slot is the lowest free value 1..MAX_SLOTS per (facility, date); a full
//     cell is skipped, never slot-hopped, so UNIQUE(facility_id, service_date, slot)
//     is respected. The DB constraint is the final backstop (tripped inserts
//     count as skipped).
// `facilityIds` (array | null): null = entire board; otherwise only source rows
// in those facilities are copied (one LLC's homes, or a single home).
//
// ACKNOWLEDGED-UNAVAILABILITY GUARD — three outcomes, never two
// ----------------------------------------------------------------------------
// Before committing, every planned insert is checked against ACKNOWLEDGED
// unavailability in the target window (a SUBMITTED notice nobody has ruled on
// yet is not consulted and never blocks — same view the DB trigger takes).
//   1. Conflicts, and the caller has decided nothing yet (no `overrideReason`,
//      no `skipConflicts`) → NOTHING is written; returns
//      { needsOverride: true, conflicts } so the caller can put the choice to
//      the scheduler.
//   2. `skipConflicts: true` → the conflicting rows are dropped from the plan
//      before any slot is claimed and before any insert is attempted, and every
//      OTHER shift copies. One caregiver's acknowledged day off can no longer
//      hold up a whole board copy, and nothing is rostered over a day the
//      office itself acknowledged. Returns them in `skippedConflicts` so the
//      caller can name who was left off and why.
//   3. `overrideReason` (unchanged) → everything writes, and the conflicting
//      rows carry unavailability_override + _reason and the
//      "UNAVAILABLE OVERRIDE: <reason>" note.
//
// DOUBLE-BOOKING GUARD — the copy must not propagate the impossible
// ----------------------------------------------------------------------------
// The copy does not CREATE double-bookings; it faithfully reproduces the ones
// already on the source board. That faithfulness is the bug: 60 double-booked
// shifts across 15 caregivers were carried from 8/8–8/21 into 8/22–9/4, and a
// caregiver is paid ONE DAY RATE PER DAY, so each duplicate becomes a phantom
// missing timesheet, a shift cancelled by hand, or a second paid timecard.
//
// Every planned row is therefore also checked against the caregiver's OTHER
// shifts that day — the ones already in the target window AND the ones this same
// copy is about to plan — and classified BY TIME:
//   OVERLAPPING  the intervals intersect. Physically impossible. Offered for
//                skipping, and skipping is the default.
//   SPLIT DAY    the intervals don't intersect (a mid-day handover). Legitimate:
//                copied, reported, never blocked and never counted as a conflict.
// Same home, same day, second slot is NOT a double-booking and is untouched.
//   1. Overlaps, and the caller has decided nothing yet →
//      { needsDoubleBookingDecision: true, doubleBookings, splitDays }, nothing written.
//   2. `skipDoubleBookings: true` → the duplicate rows are dropped from the plan
//      before any slot is claimed and before any insert, exactly like the
//      unavailability skip: no cancelled row, no placeholder, nothing that can
//      later surface as a missing timesheet. Returned in `skippedDoubleBookings`
//      so the caller can name each one and the home it was already at.
//   3. `doubleBookingReason` → everything writes; the duplicate rows carry the
//      "DOUBLE-BOOKED OVERRIDE: <reason>" note. This never touches the
//      unavailability_override_* columns or the unavailability override report.
// The two guards are independent and compose: a row can be flagged by both, and
// each decision is taken on its own terms.
//
// CANCELLED SOURCE SHIFTS are never copied at all — they are dropped before
// either guard runs. A cancelled row is a CLOSED shift; copying it would
// resurrect it as live, scheduled work at the target dates. (The 249 shifts
// cancelled on 2026-08-21 were themselves created by a Copy Forward onto the
// wrong pay period; without this, undoing that by cancelling would be silently
// re-done by the next copy.) Reported as `skippedCancelled`.
//
// Returns { copied, skipped, blocked, found, conflicts, skippedConflicts,
// doubleBookings, skippedDoubleBookings, splitDays, skippedCancelled } —
// `found` is the number of LIVE source shifts in scope, so the caller can
// always report an outcome even when nothing was written.
export async function copyWeekScoped(
  sourceStartISO, sourceEndISO, targetStartISO, targetEndISO, facilityIds = null,
  { overrideReason = null, skipConflicts = false, skipDoubleBookings = false, doubleBookingReason = null } = {},
) {
  // chk_unavailability_override_reason requires >= 10 trimmed characters. Fail
  // here with a sentence a scheduler can act on rather than letting every
  // conflicting insert come back as an opaque 23514 further down.
  if (overrideReason != null && overrideReason.trim() && !isValidOverrideReason(overrideReason)) {
    throw new Error(`The override reason must be at least ${MIN_REASON_LEN} characters.`);
  }
  // Copying a known-impossible double-booking forward anyway is a decision
  // somebody has to own, so it carries the same reason floor as the
  // unavailability override. It is stored in the note only — the unavailability
  // override columns and its report are a different fact and stay untouched.
  if (doubleBookingReason != null && doubleBookingReason.trim() && !isValidOverrideReason(doubleBookingReason)) {
    throw new Error(`The double-booking reason must be at least ${MIN_REASON_LEN} characters.`);
  }
  const scope = Array.isArray(facilityIds) && facilityIds.length ? new Set(facilityIds) : null;
  // Whole-day offset between the two windows' starts = the copied span. Every
  // source row (date + times) is shifted forward by this, so the copy lands in
  // the target window whether the caller asked for 7 days or the whole period.
  const dayGap = (aISO, bISO) => {
    const [Y1, M1, D1] = String(aISO).split('-').map(Number);
    const [Y2, M2, D2] = String(bISO).split('-').map(Number);
    return Math.round((Date.UTC(Y2, M2 - 1, D2) - Date.UTC(Y1, M1 - 1, D1)) / 86400000);
  };
  const offsetDays = dayGap(sourceStartISO, targetStartISO);
  const [srcAll, tgtAll] = await Promise.all([
    getPeriodAssignments(sourceStartISO, sourceEndISO),
    getPeriodAssignments(targetStartISO, targetEndISO),
  ]);
  // CANCELLED source shifts are never copied forward. A cancelled row is a
  // CLOSED shift — copying it would resurrect it as live, scheduled work at the
  // target dates, which is exactly the failure this guard exists to stop. (The
  // 249 shifts cancelled on 2026-08-21 were themselves created by a Copy Forward
  // onto the wrong pay period; without this, undoing that by cancelling would be
  // silently re-done by the next copy.) They are counted in `found` and reported
  // as `skippedCancelled` so the caller can say what was left behind and why.
  const scoped = scope ? srcAll.filter((r) => scope.has(r.facility_id)) : srcAll;
  const srcRows = scoped.filter((r) => !isCancelledShift(r));
  const skippedCancelled = scoped.length - srcRows.length;

  const idKey = (facility_id, staff_id, source_name, service_date) =>
    facility_id + '|' + (staff_id ? 's:' + staff_id : 'n:' + (source_name || '')) + '|' + service_date;

  // Slot occupancy per (facility|date), seeded from ALL target rows (slot
  // uniqueness is global to the cell, not scoped) and updated as inserts plan.
  const usedSlots = {};
  const noteSlot = (facility_id, service_date, slot) => {
    const k = facility_id + '|' + service_date;
    (usedSlots[k] || (usedSlots[k] = {}))[slot] = true;
  };
  const freeSlot = (facility_id, service_date) => {
    const set = usedSlots[facility_id + '|' + service_date] || {};
    for (let s = 1; s <= MAX_SLOTS; s++) if (!set[s]) return s;
    return 0;
  };

  const existing = new Set();
  tgtAll.forEach((r) => {
    existing.add(idKey(r.facility_id, r.staff_id, r.source_name, r.service_date));
    noteSlot(r.facility_id, r.service_date, r.slot || 1);
  });

  // ── Pass 1: plan the rows ──────────────────────────────────────────────────
  // Slots are NOT assigned yet. A row that is about to be skipped for an
  // acknowledged notice must not burn a slot in its cell on the way out.
  const planned = [];
  let skipped = 0;
  for (const r of srcRows) {
    const service_date = shiftDateDays(r.service_date, offsetDays);
    const key = idKey(r.facility_id, r.staff_id, r.source_name, service_date);
    if (existing.has(key)) { skipped++; continue; }
    planned.push({
      facility_id: r.facility_id,
      service_date,
      staff_id: r.staff_id || null,
      source_name: r.source_name || null,
      source: 'manual',
      status: 'scheduled',
      shift_start: r.shift_start ? shiftTimestampDays(r.shift_start, offsetDays) : laTimestamp(service_date, 7),
      shift_end: r.shift_end ? shiftTimestampDays(r.shift_end, offsetDays) : defaultShiftEnd(service_date),
    });
    existing.add(key);
  }

  // ── Pass 2: acknowledged-unavailability conflict check ─────────────────────
  // Which planned rows land on a caregiver's ACKNOWLEDGED unavailable days in the
  // target window. Only linked rows (staff_id) can conflict, so skip the fetch
  // entirely when nothing planned is linked to a staff member. A SUBMITTED
  // (not-yet-acknowledged) or CONFLICT notice is not read here and never blocks:
  // nobody has ruled on it, and the database trigger takes the same view.
  const anyLinked = planned.some((r) => r.staff_id);
  const unavailIndex = anyLinked
    ? buildUnavailabilityIndex(await fetchAcknowledgedUnavailability(targetStartISO, targetEndISO))
    : new Map();
  const conflicts = [];
  planned.forEach((row) => {
    if (!row.staff_id) return;
    const block = findUnavailabilityConflict(unavailIndex, row.staff_id, row.service_date);
    if (block) {
      row.__unavailBlock = block; // transient marker; not in ASSIGNMENT_INSERT_COLS, so never inserted
      conflicts.push({
        staff_id: row.staff_id,
        source_name: row.source_name || null,
        service_date: row.service_date,
        facility_id: row.facility_id,
        reason: block.reason || null,
        starts_on: block.starts_on,
        ends_on: block.ends_on,
      });
    }
  });

  // ── Pass 2b: double-booking scan (BY TIME, never by row count) ─────────────
  // For each caregiver+date, walk the rows in board order and keep a running
  // list of the shifts they are already HOLDING that day: the ones already in the
  // target window, then each planned row as it is accepted. A planned row that
  // overlaps something in that list AT ANOTHER HOME is the duplicate — it is the
  // one flagged, and it does NOT join the list, so the shift that was already
  // there (or planned first) is the one that survives. That makes the outcome
  // deterministic and always leaves the caregiver holding exactly one of the two.
  // A row that shares the day WITHOUT overlapping is a split day: it joins the
  // list like any other shift and is reported, never flagged.
  // A CANCELLED target row is not a shift the caregiver is holding — nobody will
  // work it — so it can never be the other half of a double-booking. Seeding it
  // here would block a legitimate copy against a phantom conflict, which is the
  // very bug class this guard exists to catch (see isCancelledShift).
  const heldByStaffDate = new Map();
  const heldKey = (staffId, date) => staffId + '|' + date;
  tgtAll.forEach((r) => {
    if (!r.staff_id || isCancelledShift(r)) return;
    const k = heldKey(r.staff_id, r.service_date);
    (heldByStaffDate.get(k) || heldByStaffDate.set(k, []).get(k)).push(r);
  });
  const doubleBookings = [];
  const splitDays = [];
  planned.forEach((row) => {
    if (!row.staff_id) return; // an unlinked spreadsheet name is not a person we can track
    const k = heldKey(row.staff_id, row.service_date);
    const held = heldByStaffDate.get(k) || heldByStaffDate.set(k, []).get(k);
    const clashes = conflictingRowsFor(row, held);
    const record = {
      staff_id: row.staff_id,
      source_name: row.source_name || null,
      service_date: row.service_date,
      facility_id: row.facility_id,
      againstFacilityIds: [...new Set(
        (clashes.length ? clashes : held.filter((h) => h.facility_id !== row.facility_id))
          .map((h) => h.facility_id),
      )],
    };
    if (clashes.length) {
      row.__doubleBooking = record; // transient marker; not in ASSIGNMENT_INSERT_COLS
      doubleBookings.push(record);
      return; // the duplicate never joins `held` — the shift already there wins
    }
    if (record.againstFacilityIds.length) splitDays.push(record);
    held.push(row);
  });

  const reason = overrideReason?.trim() || null;
  const dbReason = doubleBookingReason?.trim() || null;

  // Either guard with an undecided conflict commits NOTHING and hands the whole
  // picture back, so the scheduler decides both questions before a single row is
  // written. The two flags are separate: the caller renders one panel per guard
  // and can answer them independently.
  const unavailUndecided = conflicts.length > 0 && !reason && !skipConflicts;
  const doubleUndecided = doubleBookings.length > 0 && !dbReason && !skipDoubleBookings;
  if (unavailUndecided || doubleUndecided) {
    return {
      needsOverride: unavailUndecided,
      needsDoubleBookingDecision: doubleUndecided,
      conflicts, skippedConflicts: [],
      doubleBookings, skippedDoubleBookings: [], splitDays,
      copied: 0, skipped: 0, blocked: 0, found: srcRows.length, skippedCancelled,
    };
  }

  // SKIP: the conflicting rows are dropped from the plan here, before any slot
  // is claimed and before any insert is attempted. trg_block_schedule_unavailability
  // is therefore never given the chance to reject them — the copy does not rely
  // on catching a check_violation, and no rejected row can hurt the rest of the
  // batch. A skipped shift leaves NO trace: no cancelled row, no placeholder,
  // nothing that could later surface as a missing document. It simply is not
  // created, and the cell reads uncovered on the board — which is the signal
  // that somebody still has to staff it.
  const skipping = !reason && skipConflicts && conflicts.length > 0;
  // Same treatment for a duplicate the scheduler chose to skip, and for the same
  // reason: a shift that is never created can never become a missing timesheet,
  // a hand-cancelled shift, or a second paid timecard. The cell simply reads as
  // it did before the copy, which is the honest signal that a human still has to
  // decide which home this caregiver is actually at.
  const skippingDouble = !dbReason && doubleBookings.length > 0;
  const keep = planned.filter(
    (r) => !(skipping && r.__unavailBlock) && !(skippingDouble && r.__doubleBooking),
  );
  const skippedConflicts = skipping ? conflicts : [];
  const skippedDoubleBookings = skippingDouble ? doubleBookings : [];

  // ── Pass 3: slots ──────────────────────────────────────────────────────────
  // Lowest free value 1..MAX_SLOTS per (facility, date); a full cell is skipped,
  // never slot-hopped, so UNIQUE(facility_id, service_date, slot) is respected.
  const toInsert = [];
  for (const row of keep) {
    const slot = freeSlot(row.facility_id, row.service_date);
    if (!slot) { skipped++; continue; } // cell full — never force-fit
    noteSlot(row.facility_id, row.service_date, slot);
    toInsert.push({ ...row, slot });
  }

  const note = reason ? unavailabilityOverrideNote(reason) : null;
  const doubleNote = dbReason ? doubleBookedOverrideNote(dbReason) : null;
  let copied = 0;
  // Rows the DATABASE refused (trg_block_schedule_unavailability) rather than
  // rows we chose to skip. They are counted apart from `skipped` because a
  // silent "3 skipped" for a shift the DB actively rejected reads as "the cell
  // was full", which is a different fact entirely. See the caller's summary.
  let blocked = 0;
  for (const row of toInsert) {
    const hadConflict = !!row.__unavailBlock;
    // Stamp the override marker only on the rows that actually conflict. The
    // note is the legacy human marker; unavailability_override + _reason are what
    // the trigger reads and what the board and the override report render.
    // _by / _at / _time_off_id are left for the trigger to stamp.
    //
    // A row copied over a KNOWN double-booking carries its own note prefix and
    // NOTHING else — no override column, no time_off linkage. The unavailability
    // override is a different decision about a different fact and its report must
    // keep meaning exactly what it meant before. When a row is both (rare, and it
    // is one row in two kinds of trouble), the unavailability note wins the field
    // because that one is the DB trigger's own marker.
    let overridden = row;
    if (hadConflict && reason) {
      overridden = { ...row, note, unavailability_override: true, unavailability_override_reason: reason };
    } else if (row.__doubleBooking && doubleNote) {
      overridden = { ...row, note: doubleNote };
    }
    const finalRow = pick(overridden, ASSIGNMENT_INSERT_COLS);
    // UNIQUE(facility_id, service_date, slot) is the final backstop: a
    // duplicate/racing insert that trips it is counted skipped, never retried.
    // One rejected row never aborts the batch — the loop continues, so a partial
    // copy can't silently lose everything after the first refusal.
    const { error } = await supabase.from('schedule_assignment').insert(finalRow);
    if (error) {
      // A notice acknowledged between the conflict scan above and this insert
      // lands here. Nothing to retry with — the caller reports it and the
      // scheduler places that one shift from the board, where the override
      // dialog lives.
      if (isUnavailabilityBlock(error) || isOverrideDenied(error)) blocked++;
      else skipped++;
      continue;
    }
    copied++;
  }
  return {
    needsOverride: false, needsDoubleBookingDecision: false,
    copied, skipped, blocked, found: srcRows.length,
    conflicts, skippedConflicts, skippedCancelled,
    doubleBookings, skippedDoubleBookings, splitDays,
  };
}

// ── Move an assignment cell → cell (BUILD 3) ────────────────────────────────
// Rewrites placement (facility_id/service_date/slot). When the date changes the
// shift instants shift by the same whole-day delta so 07:00→next-day 06:59 stays
// intact (Pacific wall-clock, DST-safe). The caller supplies the current row and
// the target cell + a pre-computed free slot; UNIQUE(facility_id, service_date,
// slot) is respected by the caller (free-slot lookup) and enforced by the DB —
// a conflict throws (Postgres 23505) and is surfaced, never slot-hopped.
export async function moveAssignment(row, {
  facility_id, service_date, slot, note,
  unavailability_override, unavailability_override_reason,
}) {
  const { shift_start, shift_end } = plannedMoveWindow(row, service_date);
  // Only rewrite note when an override reason is supplied — a normal move never
  // clobbers an existing note.
  const payload = pick({
    facility_id, service_date, slot, shift_start, shift_end,
    note: note?.trim() ? note.trim() : undefined,
    unavailability_override: unavailability_override ? true : undefined,
    unavailability_override_reason: unavailability_override ? unavailability_override_reason : undefined,
  }, ASSIGNMENT_MOVE_COLS);
  const { data, error } = await supabase
    .from('schedule_assignment')
    .update(payload)
    .eq('id', row.id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

// ── Split shifts (BUILD 1 / 2 / 4) ──────────────────────────────────────────
// A split day = one caregiver covering two homes on one date. The two
// schedule_assignment rows (one per home) are LINKED by a shared split_group_id;
// the START/pay home carries is_pay_home=true. Reads and writes here are
// enhancement-only: they never break the board if the columns are not present.

// Build a Pacific wall-clock timestamp for `HH:MM` on `dateISO`. Reuses the
// vetted laTimestamp (hour, DST-safe) and adds the minutes on top — the UTC
// offset is constant within an hour, so this is exact for daytime split times.
function laTimeStampHM(dateISO, hhmm) {
  const [h, m] = String(hhmm || '').split(':').map((n) => parseInt(n, 10));
  const base = laTimestamp(dateISO, Number.isFinite(h) ? h : 7);
  return new Date(new Date(base).getTime() + (Number.isFinite(m) ? m : 0) * 60000).toISOString();
}

// Travel-gap math now lives in @/lib/scheduleIntent (MIN_TRAVEL_MINUTES,
// validateSplitPlan) so the dialog's live validation and this module's refusal
// are the SAME rule rather than two copies that have to be kept in step.

// A Supabase error that means the split columns aren't in the table yet.
function isMissingSplitColumn(err) {
  const code = err?.code;
  const msg = `${err?.message || ''} ${err?.details || ''}`.toLowerCase();
  return code === '42703' || code === 'PGRST204' ||
    (msg.includes('split_group_id') || msg.includes('is_pay_home')) &&
    (msg.includes('does not exist') || msg.includes('column') || msg.includes('schema cache'));
}
function splitColumnsError() {
  const err = new Error(
    'Split shifts need a one-time database update (columns split_group_id and is_pay_home on schedule_assignment). See the PR notes — nothing was changed.',
  );
  err.code = 'SPLIT_COLUMNS_MISSING';
  return err;
}

// Read split metadata for the visible range. Best-effort: if the columns don't
// exist yet, returns [] and the board simply shows no splits. Only returns rows
// that ARE part of a split (split_group_id not null).
export async function getPeriodSplitMeta(startISO, endISO) {
  try {
    const { data, error } = await supabase
      .from('schedule_assignment')
      .select('id,split_group_id,is_pay_home')
      .gte('service_date', startISO)
      .lte('service_date', endISO)
      .not('split_group_id', 'is', null);
    if (error) throw error;
    return data || [];
  } catch (err) {
    if (isMissingSplitColumn(err)) return []; // migration not applied — degrade
    console.error('[Scheduling] split meta read failed:', err);
    return [];
  }
}

// The travel-gap refusal, in ONE place, thrown identically by every split write
// (markDayAsSplit for an existing pair, createSplitDay for a brand-new one). The
// codes are load-bearing: SplitShiftDialog and MoveOrSplitDialog both turn them
// into the sentence the scheduler reads.
function assertSplitTimes(leaveTime, arriveTime) {
  if (!leaveTime || !arriveTime) throw new Error('Enter both the leave time and the arrival time.');
  const leave = hmMinutes(leaveTime);
  const arrive = hmMinutes(arriveTime);
  if (leave === null || arrive === null) throw new Error('Enter both the leave time and the arrival time.');
  const travelGap = arrive - leave;
  if (travelGap < 0) {
    const err = new Error(
      `Times overlap: they arrive at the second home (${arriveTime}) before they leave the first (${leaveTime}). A caregiver can’t be in two homes at once.`,
    );
    err.code = 'SPLIT_TIME_OVERLAP';
    throw err;
  }
  if (travelGap < MIN_TRAVEL_MINUTES) {
    const err = new Error(
      'They need time to travel between homes — the arrival must be at least 15 minutes after they leave.',
    );
    err.code = 'SPLIT_TRAVEL_GAP';
    throw err;
  }
}

// ── Split instants: clock times → real moments INSIDE the shift ─────────────
//
// A live-in shift crosses midnight: service_date 2026-10-01 runs 07:00 PT that
// day → 06:59 PT on 2026-10-02. A clock time the scheduler types ("14:00",
// "03:00") therefore names a moment on EITHER calendar day, and which one is
// decided by the shift itself, never by service_date:
//
//   the clock time on the calendar day the pay row's shift_start falls on; if
//   that is before shift_start, the NEXT calendar day (the shift is still
//   running — 03:00 on a 07:00 start is the small hours of the following day).
//
// Building these from service_date is what produced "leave 2026-10-01 06:59" on
// a row that starts 2026-10-01 07:00, and chk_shift_order (shift_end >
// shift_start) rightly refused it. The constraint is correct; the instants were
// not. Everything here is derived from the rows' own stored timestamptz values.
function clockInstantInShift(shiftStartIso, hhmm) {
  const day = laDateOf(shiftStartIso);
  let ts = laTimeStampHM(day, hhmm);
  if (new Date(ts).getTime() < new Date(shiftStartIso).getTime()) {
    ts = laTimeStampHM(shiftDateDays(day, 1), hhmm);
  }
  return ts;
}

// "7:00 AM" for a stored instant — for messages the scheduler reads.
function laClockLabel(iso) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit',
  }).format(new Date(iso));
}

function splitError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * The instants a split would write, or the plain-language reason it can't.
 * The ONE rule used by SplitShiftDialog (live validation, save button) and by
 * markDayAsSplit (the refusal before any write), so they cannot disagree.
 *
 *   payRow   — the START / pay home row. Its shift_start is kept (and anchors
 *              both clock times); its shift_end becomes the leave instant.
 *   moveRow  — the SECOND home row. Its shift_start becomes the arrival instant;
 *              its shift_end is kept exactly (it carries the overnight rollover).
 *
 * Returns { ok: true, leaveTs, arriveTs, moveEnd } or { ok: false, code, message }.
 * Never throws.
 */
export function planSplitInstants({ payRow, moveRow, leaveTime, arriveTime }) {
  const fail = (code, message) => ({ ok: false, code, message });
  if (hmMinutes(leaveTime) === null || hmMinutes(arriveTime) === null) {
    return fail('SPLIT_TIME_MISSING', 'Enter both the leave time and the arrival time.');
  }
  // The split day runs from the pay row's start to the move row's end. (Not the
  // pay row's end: once a day is split that is the old leave time, and "Update
  // split" must be free to move it later.)
  const payStart = payRow?.shift_start;
  const moveEnd = moveRow?.shift_end;
  if (!payStart || !moveEnd) {
    return fail('SPLIT_SHIFT_TIMES_MISSING', 'One of these shifts has no start or end time recorded, so it can’t be split. Set its hours first.');
  }
  const ms = (iso) => new Date(iso).getTime();
  const window = `${laClockLabel(payStart)} – ${laClockLabel(moveEnd)}`;

  const leaveTs = clockInstantInShift(payStart, leaveTime);
  if (!(ms(leaveTs) > ms(payStart) && ms(leaveTs) < ms(moveEnd))) {
    return fail(
      'SPLIT_OUTSIDE_SHIFT',
      `${laClockLabel(leaveTs)} is outside this shift (${window}). Pick a leave time while the shift is running.`,
    );
  }

  // Anchored to the SAME shift start, so "leave 23:30 → arrive 00:15" is 45
  // minutes later, not 23 hours earlier.
  const arriveTs = clockInstantInShift(payStart, arriveTime);
  const gap = (ms(arriveTs) - ms(leaveTs)) / 60000;
  if (gap < 0) {
    return fail(
      'SPLIT_TIME_OVERLAP',
      `Times overlap: they arrive at the second home (${arriveTime}) before they leave the first (${leaveTime}). A caregiver can’t be in two homes at once.`,
    );
  }
  if (gap < MIN_TRAVEL_MINUTES) {
    return fail(
      'SPLIT_TRAVEL_GAP',
      'They need time to travel between homes — the arrival must be at least 15 minutes after they leave.',
    );
  }
  if (ms(arriveTs) >= ms(moveEnd)) {
    return fail(
      'SPLIT_OUTSIDE_SHIFT',
      `${laClockLabel(arriveTs)} is outside this shift (${window}). Pick an arrival time while the shift is running.`,
    );
  }
  return { ok: true, leaveTs, arriveTs, moveEnd };
}

// A shift-order CHECK failure must never reach a caregiver or scheduler as a
// raw constraint name. planSplitInstants should make this unreachable; this is
// the backstop.
function isShiftOrderViolation(err) {
  const msg = `${err?.message || ''} ${err?.details || ''}`;
  return err?.code === '23514' && /chk_shift_order/i.test(msg);
}

// Mark a caregiver's day as a split across two homes.
//   payRow     — the START / PAY home row (needs id, shift_start, shift_end)
//   moveRow    — the SECOND home row      (needs id, shift_end)
//   leaveTime  — 'HH:MM' they leave the pay home  → pay row shift_end
//   arriveTime — 'HH:MM' they reach the 2nd home  → move row shift_start
// Clock times are resolved against the pay row's OWN shift_start (see
// planSplitInstants), never service_date, so a live-in shift that crosses
// midnight splits correctly at 14:00 or at 03:00. The pay row keeps its start;
// the move row keeps its end.
// BUILD 4 integrity: arrival at least MIN_TRAVEL_MINUTES after leaving
// (SPLIT_TIME_OVERLAP / SPLIT_TRAVEL_GAP); a time outside the shift is refused
// with SPLIT_OUTSIDE_SHIFT. Any refusal writes nothing.
export async function markDayAsSplit({ payRow, moveRow, leaveTime, arriveTime }) {
  const payAssignmentId = payRow?.id;
  const moveAssignmentId = moveRow?.id;
  if (!payAssignmentId || !moveAssignmentId || payAssignmentId === moveAssignmentId) {
    throw new Error('A split needs two distinct assignments (a start home and a second home).');
  }
  const plan = planSplitInstants({ payRow, moveRow, leaveTime, arriveTime });
  if (!plan.ok) throw splitError(plan.code, plan.message);
  const { leaveTs, arriveTs, moveEnd } = plan;

  const splitGroupId = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `${payAssignmentId}-${moveAssignmentId}`;

  const payPayload = pick({ split_group_id: splitGroupId, is_pay_home: true, shift_end: leaveTs }, ASSIGNMENT_SPLIT_COLS);
  const movePayload = pick({ split_group_id: splitGroupId, is_pay_home: false, shift_start: arriveTs, shift_end: moveEnd }, ASSIGNMENT_SPLIT_COLS);

  try {
    const payR = await supabase.from('schedule_assignment').update(payPayload).eq('id', payAssignmentId).select('id').single();
    if (payR.error) throw payR.error;
    const moveR = await supabase.from('schedule_assignment').update(movePayload).eq('id', moveAssignmentId).select('id').single();
    if (moveR.error) {
      // Roll back the pay row — link AND its original end — so we never leave a
      // half-linked or silently shortened shift behind.
      await supabase.from('schedule_assignment')
        .update(pick({ split_group_id: payRow.split_group_id ?? null, is_pay_home: payRow.is_pay_home ?? false, shift_end: payRow.shift_end }, ASSIGNMENT_SPLIT_COLS))
        .eq('id', payAssignmentId);
      throw moveR.error;
    }
    return { split_group_id: splitGroupId };
  } catch (err) {
    if (isMissingSplitColumn(err)) throw splitColumnsError();
    if (isShiftOrderViolation(err)) {
      throw splitError('SPLIT_OUTSIDE_SHIFT', 'Those times don’t fit inside the shift, so nothing was saved. Check the leave and arrival times and try again.');
    }
    throw err;
  }
}

// ── Build a split day from a board drag (guardrails PR) ─────────────────────
//
// markDayAsSplit above links TWO ROWS THAT ALREADY EXIST. This builds the pair
// from a drag: the caregiver is on `stayRow` at one home and the scheduler has
// just dropped them on a second home for the same date and answered "this is a
// split shift, not a move".
//
// WHAT IT WRITES
//   stayRow   shift_end  -> the time they leave the first home
//   new row   at `toFacilityId`, shift_start = the time they arrive
//   both      split_group_id = one new uuid; is_pay_home = true on the home the
//             scheduler chose to pay the day, false on the other.
//
// THE PAYING HOME IS MANDATORY, and it is not inferred from which home they
// started at. Either home can be the payer — the office decides — and a split
// that does not say which is exactly the unmarked pair this PR exists to stop.
// validateSplitPlan (the same function the dialog disables its save button on)
// is re-checked here so a caller that skipped the dialog cannot write one.
//
// WHAT IT DOES NOT DO: it never touches timesheet_link. Creating the second row
// and changing nothing else is precisely what trg_timesheet_link_on_schedule_change
// is waiting for — a back-dated insert enqueues its own dispatch, and the stay
// row keeps the link it already has because neither its staff nor its home
// changed. Revocation and re-issue belong to the database.
//
// ROLLBACK. The new row is created first, then the three column writes. Any
// failure after the insert deletes the row again and restores the stay row's
// original shift_end, so a half-built split is never left on the board.
export async function createSplitDay({
  stayRow,
  toFacilityId,
  slot,
  payHomeId,
  leaveTime,
  arriveTime,
  staff_id,
  source_name,
  unavailability_override,
  unavailability_override_reason,
}) {
  if (!stayRow?.id || !toFacilityId || !slot) {
    throw new Error('A split needs the existing shift, the second home, and a free slot.');
  }
  const check = validateSplitPlan({
    payHomeId,
    homeIds: [stayRow.facility_id, toFacilityId],
    leaveTime,
    arriveTime,
  });
  if (!check.ok) {
    const err = new Error(
      check.error === 'pay_home_required' || check.error === 'pay_home_unknown'
        ? 'Choose which home pays the day before saving the split.'
        : check.error === 'same_home'
          ? 'A split needs two different homes.'
          : 'Enter a leave time and an arrival time at least 15 minutes apart.',
    );
    err.code = check.error === 'time_overlap'
      ? 'SPLIT_TIME_OVERLAP'
      : check.error === 'travel_gap'
        ? 'SPLIT_TRAVEL_GAP'
        : 'SPLIT_PAY_HOME_REQUIRED';
    throw err;
  }
  // Belt and braces: the same thrower every other split write uses, so the
  // messages the scheduler sees are identical whichever path produced them.
  assertSplitTimes(leaveTime, arriveTime);

  const serviceDate = stayRow.service_date;
  const leaveTs = laTimeStampHM(serviceDate, leaveTime);
  const arriveTs = laTimeStampHM(serviceDate, arriveTime);
  // The second leg runs from the arrival to the documented overnight boundary
  // (next-day 06:59 PT), which is what every other write in this file uses and
  // always satisfies shift_end > shift_start.
  const moveEnd = laTimeStampHM(shiftDateDays(serviceDate, 1), '06:59');

  const created = await createAssignment({
    facility_id: toFacilityId,
    service_date: serviceDate,
    slot,
    staff_id: staff_id || stayRow.staff_id || null,
    source_name: source_name || stayRow.source_name || null,
    shift_start: arriveTs,
    shift_end: moveEnd,
    unavailability_override,
    unavailability_override_reason,
  });

  const splitGroupId = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `${stayRow.id}-${created.id}`;

  const rollback = async () => {
    try { await supabase.from('schedule_assignment').delete().eq('id', created.id); } catch { /* best effort */ }
    try {
      await supabase.from('schedule_assignment')
        .update(pick({ shift_end: stayRow.shift_end }, ASSIGNMENT_SPLIT_COLS))
        .eq('id', stayRow.id);
    } catch { /* best effort */ }
  };

  try {
    const stayPayload = pick({
      split_group_id: splitGroupId,
      is_pay_home: payHomeId === stayRow.facility_id,
      shift_end: leaveTs,
    }, ASSIGNMENT_SPLIT_COLS);
    const stayR = await supabase.from('schedule_assignment').update(stayPayload).eq('id', stayRow.id).select('id').single();
    if (stayR.error) throw stayR.error;

    const newPayload = pick({
      split_group_id: splitGroupId,
      is_pay_home: payHomeId === toFacilityId,
    }, ASSIGNMENT_SPLIT_COLS);
    const newR = await supabase.from('schedule_assignment').update(newPayload).eq('id', created.id).select('id').single();
    if (newR.error) throw newR.error;

    return { split_group_id: splitGroupId, created, pay_facility_id: payHomeId };
  } catch (err) {
    await rollback();
    if (isMissingSplitColumn(err)) throw splitColumnsError();
    throw err;
  }
}

// ── Has this shift already been submitted against? ──────────────────────────
//
// The question every guardrail in this PR has to answer before it lets a shift
// change hands or disappear. Two independent kinds of evidence, both read at the
// moment of the change rather than from the period map the board loaded minutes
// ago — a stale "nobody has submitted" is the one answer that must never be
// given confidently.
//
//   timesheet_link.status = 'used'  the portal accepted a submission against
//                                   THIS shift. Carries the submitter's own
//                                   staff_id, snapshotted when the link was
//                                   minted, which is how it can differ from the
//                                   person now on the board.
//   timecard                        hours already recorded for (staff, home,
//                                   date) by any route, including an office
//                                   entry that never used a link at all.
//
// READ ONLY. Nothing here writes to timesheet_link, and nothing may: revoking a
// stranded link is trg_timesheet_link_on_schedule_change's job, and a 'used' row
// is never revoked by anyone — it is the only record of who filed the hours.
//
// `nameFor(staffId)` resolves a display name from the board's own directory (the
// caller has it; this module does not). Best-effort on failure: an unreadable
// answer degrades to "not submitted" and the write proceeds as it did before —
// this guard may never be the reason a scheduler cannot fix the board.
export async function getShiftSubmissionEvidence(row, nameFor) {
  const empty = { submitted: false, submitterName: null, via: null, status: null };
  if (!row?.id) return empty;
  try {
    const [linkR, cardR] = await Promise.all([
      supabase
        .from('timesheet_link')
        .select('id,staff_id,status,used_at')
        .eq('schedule_assignment_id', row.id)
        .eq('status', 'used')
        .order('used_at', { ascending: false })
        .limit(1),
      row.staff_id && row.facility_id && row.service_date
        ? supabase
            .from('timecard')
            .select('id,staff_id,status,signature_name')
            .eq('staff_id', row.staff_id)
            .eq('facility_id', row.facility_id)
            .eq('work_date', row.service_date)
            .limit(1)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (linkR.error) throw linkR.error;
    if (cardR.error) throw cardR.error;

    const link = (linkR.data || [])[0] || null;
    if (link) {
      return {
        submitted: true,
        via: 'link',
        status: link.status,
        usedAt: link.used_at || null,
        submitterStaffId: link.staff_id || null,
        submitterName: (nameFor && nameFor(link.staff_id)) || null,
      };
    }
    const card = (cardR.data || [])[0] || null;
    if (card) {
      return {
        submitted: true,
        via: 'timecard',
        status: card.status || null,
        submitterStaffId: card.staff_id || null,
        submitterName: card.signature_name || (nameFor && nameFor(card.staff_id)) || null,
      };
    }
    return empty;
  } catch (err) {
    console.error('[Scheduling] submission evidence read failed:', err);
    return empty;
  }
}

// Clear a split: unlink both rows (split_group_id → null, is_pay_home → false).
// Shift instants are left as-is (the scheduler can re-time them from the cell).
export async function clearSplit(splitGroupId) {
  if (!splitGroupId) return 0;
  try {
    const { data, error } = await supabase
      .from('schedule_assignment')
      .update(pick({ split_group_id: null, is_pay_home: false }, ASSIGNMENT_SPLIT_COLS))
      .eq('split_group_id', splitGroupId)
      .select('id');
    if (error) throw error;
    return (data || []).length;
  } catch (err) {
    if (isMissingSplitColumn(err)) throw splitColumnsError();
    throw err;
  }
}

// ── Partial day / handover ──────────────────────────────────────────────────
// TWO caregivers divide ONE day at ONE home. Not the split-shift feature (that
// is ONE caregiver across TWO homes and is untouched by everything below).
//
// It happens for real: Sat Aug 1 2026, Home 10 — Merelisoni worked 7:00 AM–5:00
// PM and Gabriela was brought in urgently at 5:00 PM for 5:00 PM–6:59 AM. Both
// rows carried the standard live-in window, so the board showed two full 24-hour
// shifts over the same hours and both documents would have prefilled a full day.
// It had to be fixed by hand in SQL. This is that fix, done properly.
//
// PAY IS UNAFFECTED. Both caregivers are paid a FULL DAY at their flat daily
// rate however the hours divide. Nothing here reads or writes pay_days, a rate,
// or the disbursement calc — this changes the RECORD only.

// The pay period containing a date, with its lock state. `status` is the
// authority ('open' = editable); this is the same rule recompute_staggered_breaks
// applies in Postgres — coalesce(status,'open') <> 'open' means locked.
export async function getPayPeriodForDate(dateISO) {
  const { data, error } = await supabase
    .from('pay_period')
    .select('period_start,period_end,status,lock_at')
    .lte('period_start', dateISO)
    .gte('period_end', dateISO)
    .limit(1);
  if (error) throw error;
  return (data || [])[0] || null;
}

/**
 * Everything that would stop a handover being recorded on this cell, found
 * BEFORE the dialog lets anyone type — so the UI can say why instead of failing
 * silently on save.
 *
 *   • a submitted timecard for either caregiver — their signed hours are already
 *     downstream of the schedule and must not be rewritten underneath them;
 *   • a locked / finalized pay period — the same guard the DB itself applies.
 *
 * @returns {{ blockers: Array<{kind:string,message:string}>, period: object|null }}
 */
export async function getHandoverBlockers({ rows, serviceDate, nameFor }) {
  const blockers = [];
  const who = (r) => (nameFor ? nameFor(r) : null) || r?.source_name || 'This caregiver';

  const period = await getPayPeriodForDate(serviceDate);
  if (period && (period.status || 'open') !== 'open') {
    blockers.push({
      kind: 'period_locked',
      message: `The pay period ${period.period_start} – ${period.period_end} is ${period.status}. Shift times in a closed period can't be changed here — reopen the period first.`,
    });
  }

  const checks = await Promise.all(
    (rows || []).map(async (r) => ({ row: r, hasCard: await assignmentHasTimecard(r) })),
  );
  checks.forEach(({ row, hasCard }) => {
    if (hasCard) {
      blockers.push({
        kind: 'timecard_submitted',
        message: `${who(row)} has already submitted their hours for this day. Changing the shift now would contradict a document they signed — handle it from the Timesheets screen instead.`,
      });
    }
  });

  return { blockers, period };
}

// A real instant for an offset in minutes from the day's start, built in PACIFIC
// WALL-CLOCK terms (never start + N milliseconds), so a handover on a DST
// changeover day still lands on the intended clock time.
function instantFromDayOffset(serviceDate, dayStartHM, offsetMinutes) {
  const base = hmToMinutes(dayStartHM);
  const abs = base + offsetMinutes;
  const dayShift = Math.floor(abs / 1440);
  const dateISO = dayShift ? shiftDateDays(serviceDate, dayShift) : serviceDate;
  return laTimeStampHM(dateISO, minutesToHm(abs));
}

// Break windows → the six `time` columns, padding unused slots with null so a
// shorter leg never keeps a stale third break from the auto-stagger pattern.
function breakColumns(breaks) {
  const b = (breaks || []).filter((x) => x && x.start && x.end).slice(0, 3);
  return {
    break_1_start: b[0]?.start ?? null, break_1_end: b[0]?.end ?? null,
    break_2_start: b[1]?.start ?? null, break_2_end: b[1]?.end ?? null,
    break_3_start: b[2]?.start ?? null, break_3_end: b[2]?.end ?? null,
  };
}

// The subset of a row we can put back if the second write fails.
const HANDOVER_SNAPSHOT_FIELDS = [
  'shift_start', 'shift_end', 'note',
  'break_1_start', 'break_1_end', 'break_2_start', 'break_2_end', 'break_3_start', 'break_3_end',
  'breaks_manual', 'breaks_manual_reason', 'breaks_manual_by', 'breaks_manual_at',
];

/**
 * Record a partial day / handover on two assignments of the SAME home-day.
 *
 *   first  → shift_start = the day's normal start, shift_end = the handover time
 *   second → shift_start = the handover time,      shift_end = the day's normal end
 *
 * Both rows also get:
 *   • the shared audit note, prefixed "PARTIAL DAY / HANDOVER at <time> — <reason>"
 *     (a reason is REQUIRED — it is the audit trail and the point of the feature);
 *   • breaks re-set INSIDE their own hours, with breaks_manual = true so
 *     trg_stagger_breaks stops putting the slot pattern back over them. The pin
 *     and the times go in ONE update per row precisely because that trigger fires
 *     AFTER every write.
 *
 * The guards are re-checked here, not just in the UI: a submitted timecard or a
 * locked pay period aborts before anything is written. If the second row's write
 * fails the first is restored, so a day is never left half-divided.
 *
 * Writes NOTHING pay-related. Returns { first, second }.
 */
export async function applyPartialDayHandover({
  serviceDate,
  first,
  second,
  handoverTime,
  reason,
  firstBreaks,
  secondBreaks,
  userId,
  nameFor,
}) {
  if (!first?.id || !second?.id || first.id === second.id) {
    throw new Error('A handover needs two different caregivers on the same home and day.');
  }
  if (first.facility_id !== second.facility_id || first.service_date !== second.service_date) {
    throw new Error('Both shifts must be at the same home on the same day.');
  }
  const why = String(reason || '').trim();
  if (!why) throw new Error('A reason is required — it is the audit record for why the day was divided.');

  // The day's normal window, taken from the shifts themselves: earliest start,
  // latest end. For an ordinary live-in day that is 07:00 → 06:59 next morning.
  const dayStartHM = laWallHM(earliestInstant([first.shift_start, second.shift_start])) || '07:00';
  const dayEndHM = laWallHM(latestInstant([first.shift_end, second.shift_end])) || '06:59';

  const timeError = validateHandoverTime(handoverTime, dayStartHM, dayEndHM);
  if (timeError) { const e = new Error(timeError); e.code = 'HANDOVER_TIME_INVALID'; throw e; }

  const plan = handoverPlan({ dayStartHM, dayEndHM, handoverHM: handoverTime });
  if (!plan) throw new Error('That handover time does not divide this day into two shifts.');

  const firstBreakErr = validateBreaks(firstBreaks, plan.first.startHM, plan.first.endHM);
  if (firstBreakErr) { const e = new Error(firstBreakErr); e.code = 'HANDOVER_BREAKS_INVALID'; throw e; }
  const secondBreakErr = validateBreaks(secondBreaks, plan.second.startHM, plan.second.endHM);
  if (secondBreakErr) { const e = new Error(secondBreakErr); e.code = 'HANDOVER_BREAKS_INVALID'; throw e; }

  // Re-check the guards against the live database, not just the loaded board.
  const { blockers } = await getHandoverBlockers({ rows: [first, second], serviceDate, nameFor });
  if (blockers.length) {
    const e = new Error(blockers.map((b) => b.message).join(' '));
    e.code = blockers[0].kind === 'period_locked' ? 'PERIOD_LOCKED' : 'TIMECARD_EXISTS';
    throw e;
  }

  const stamp = new Date().toISOString();
  const pinned = { breaks_manual: true, breaks_manual_reason: handoverNoteLine(handoverTime, why), breaks_manual_by: userId || null, breaks_manual_at: stamp };

  const firstPayload = pick({
    shift_start: instantFromDayOffset(serviceDate, dayStartHM, plan.first.startOffset),
    shift_end: instantFromDayOffset(serviceDate, dayStartHM, plan.first.endOffset),
    note: applyHandoverNote(first.note, handoverTime, why),
    ...breakColumns(firstBreaks),
    ...pinned,
  }, ASSIGNMENT_HANDOVER_COLS);

  const secondPayload = pick({
    shift_start: instantFromDayOffset(serviceDate, dayStartHM, plan.second.startOffset),
    shift_end: instantFromDayOffset(serviceDate, dayStartHM, plan.second.endOffset),
    note: applyHandoverNote(second.note, handoverTime, why),
    ...breakColumns(secondBreaks),
    ...pinned,
  }, ASSIGNMENT_HANDOVER_COLS);

  // Snapshot the first row so a failure on the second can put it back exactly.
  const before = {};
  HANDOVER_SNAPSHOT_FIELDS.forEach((k) => { before[k] = first[k] ?? null; });

  const firstR = await supabase.from('schedule_assignment').update(firstPayload).eq('id', first.id).select().single();
  if (firstR.error) throw firstR.error;

  const secondR = await supabase.from('schedule_assignment').update(secondPayload).eq('id', second.id).select().single();
  if (secondR.error) {
    await supabase.from('schedule_assignment')
      .update(pick(before, ASSIGNMENT_HANDOVER_COLS))
      .eq('id', first.id);
    throw secondR.error;
  }

  return { first: firstR.data, second: secondR.data };
}

// The Pacific wall-clock 'HH:MM' of an instant (null-safe).
function laWallHM(ts) {
  if (!ts) return null;
  const s = String(ts);
  const d = new Date(/[Zz]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  if (isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
}
const instantMs = (ts) => {
  if (!ts) return null;
  const s = String(ts);
  const t = new Date(/[Zz]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`).getTime();
  return isNaN(t) ? null : t;
};
const earliestInstant = (list) => (list || []).filter(Boolean).sort((a, b) => (instantMs(a) ?? 0) - (instantMs(b) ?? 0))[0] || null;
const latestInstant = (list) => (list || []).filter(Boolean).sort((a, b) => (instantMs(b) ?? 0) - (instantMs(a) ?? 0))[0] || null;

// ── Timesheet links for the visible range (BUILD 5) ─────────────────────────
// Which caregiver already had a timesheet link issued for which shift. Keyed by
// `${schedule_assignment_id}|${staff_id}` (timesheetLinkKey) → the strongest status
// seen ('used' > 'issued'). Used to paint the "no timesheet issued" marker on
// same-day shifts that slipped past the 15-hour dispatch window. Best-effort: any
// failure degrades to an empty map.
//
// ⚠️ THE KEY INCLUDES staff_id, AND MUST. timesheet_link snapshots its own
// staff_id and nothing ever retired those rows when a shift changed hands, so a
// shift can hold a live link belonging to a caregiver who is no longer on it.
// Keyed by assignment alone this map answered "does the SHIFT have a link?", which
// is how Deaja Colline Malcolm's missing link stayed invisible behind Shanice
// Downer's on the same 08/31 shift. See timesheetLinkKey in lib/schedulingIssues.
export async function getPeriodTimesheetLinks(startISO, endISO) {
  try {
    // Links are stamped valid_from ≈ send time (~15h before the shift), so a
    // period's links fall a little before its start; widen the low bound a day.
    const lo = shiftDateDays(startISO, -1);
    const hi = shiftDateDays(endISO, 1);
    const { data, error } = await supabase
      .from('timesheet_link')
      .select('schedule_assignment_id,staff_id,status,sent_at,valid_from')
      .gte('valid_from', `${lo}T00:00:00Z`)
      .lte('valid_from', `${hi}T23:59:59Z`);
    if (error) throw error;
    const byAssignmentStaff = {};
    (data || []).forEach((l) => {
      if (!l.schedule_assignment_id) return;
      const key = timesheetLinkKey(l.schedule_assignment_id, l.staff_id);
      const prev = byAssignmentStaff[key];
      // 'used' beats 'issued' beats 'revoked'; keep the strongest.
      const rank = { used: 3, issued: 2, sent: 2, revoked: 1 };
      if (!prev || (rank[l.status] || 0) > (rank[prev.status] || 0)) {
        byAssignmentStaff[key] = { status: l.status, sent_at: l.sent_at, staff_id: l.staff_id };
      }
    });
    return byAssignmentStaff;
  } catch (err) {
    console.error('[Scheduling] timesheet link read failed:', err);
    return {};
  }
}

// Every timecard in the visible range, as ROWS.
//
// This used to return only the (staff, facility, date) key set, which was all the
// NO LINK ISSUED detector needed. The board now needs the cards themselves: a
// timecard whose caregiver has NO schedule row at that home that day renders as
// its own "unscheduled" chip in the cell (it belongs to nobody's assignment, so
// there was previously nothing to hang it on and it rendered NOWHERE), and the
// two timecard-vs-schedule issue rules key off `status` to tell a day that is
// merely recorded from a day that has already been PAID.
//
// Paged through fetchAll: a month view spans ~30 homes × 31 days, which is close
// enough to PostgREST's 1000-row default that a silent truncation would quietly
// re-hide exactly the cards this exists to surface.
//
// Best-effort: any failure degrades to an empty list, which turns both new rules
// off (they are opt-in on a non-null value) rather than flagging anything wrongly.
export async function getPeriodTimecards(startISO, endISO) {
  try {
    return await fetchAll(() =>
      supabase
        .from('timecard')
        .select('id,staff_id,facility_id,work_date,status,entry_source,signature_name,signed_at,schedule_assignment_id')
        .gte('work_date', startISO)
        .lte('work_date', endISO)
        .order('work_date', { ascending: true })
    );
  } catch (err) {
    console.error('[Scheduling] timecard read failed:', err);
    return [];
  }
}

// The (staff, facility, date) triples that already have a timecard. Feeds the NO
// LINK ISSUED detector: a shift that was never sent a link but whose hours were
// nonetheless captured (an admin_manual card, say) is NOT a payroll gap and must
// not be flagged. Keyed the way timecard itself is keyed.
export function timecardKeySet(timecards) {
  const keys = new Set();
  (timecards || []).forEach((t) => {
    if (t.staff_id && t.facility_id && t.work_date) {
      keys.add(`${t.staff_id}|${t.facility_id}|${t.work_date}`);
    }
  });
  return keys;
}

// ── SSN context for a caregiver (BUILD 2) ───────────────────────────────────
// Fetched lazily, only when the detail panel opens, to keep sensitive material
// out of the board bootstrap. `staff` holds no encrypted column; the encrypted
// blob lives on the LINKED vendor row (mirrors StaffFormDialog). The blob is
// opaque and only decrypts server-side via the PIN-gated, audit-logged
// reveal_ssn RPC — this function never decrypts anything.
export async function getStaffSsnContext(staffId) {
  if (!staffId) return { encrypted: null, last4: null, tax_id_type: null, has_tax_id: false, last4_hidden: false };
  // The last 4 digits are a pay-seat field (canViewPayRates; owner decision 2026-11-26) and the database enforces it: the real `staff`
  // table only answers a pay seat. Every other seat reads the directory view, which carries the ID type and a yes/no `has_tax_id` but
  // never the digits, and this function does not ask the linked vendor row for its copy of the digits either. The encrypted blob and the
  // PIN-gated reveal_ssn() path are unchanged, so a seat that may reveal an SSN still can.
  const paySeat = getPayRateVisibility();
  const [staffR, vendorR] = await Promise.all([
    paySeat
      ? supabase.from('staff').select('id,tax_id_type,tax_id_last4').eq('id', staffId).maybeSingle()
      : supabase.from(readTableFor('staff')).select('id,tax_id_type,has_tax_id').eq('id', staffId).maybeSingle(),
    supabase.from('vendor').select(paySeat ? 'tax_id_encrypted,tax_id_last4,tax_id_type' : 'tax_id_encrypted,tax_id_type').eq('staff_id', staffId).limit(1),
  ]);
  if (staffR.error) throw staffR.error;
  const vendor = vendorR.error ? null : (vendorR.data && vendorR.data[0]) || null;
  const staff = staffR.data || null;
  const last4 = paySeat ? (staff?.tax_id_last4 || vendor?.tax_id_last4 || null) : null;
  const encrypted = vendor?.tax_id_encrypted || null;
  const hasTaxId = paySeat ? !!(last4 || encrypted) : !!(staff?.has_tax_id || encrypted);
  return {
    encrypted,
    last4,
    tax_id_type: staff?.tax_id_type || vendor?.tax_id_type || null,
    has_tax_id: hasTaxId,
    // true when a number exists but this seat is not shown its last 4 (the panel says so instead of "No SSN on file")
    last4_hidden: !paySeat && hasTaxId,
  };
}
