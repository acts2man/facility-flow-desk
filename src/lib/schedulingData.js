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
// laTimestamp: build a UTC instant for a Pacific wall-clock hour on a date,
// honouring PST/PDT. Reused so new manual rows get valid, TZ-correct
// shift_start/shift_end (both NOT NULL, shift_end > shift_start).
import { laTimestamp } from '@/lib/schedulerV7Data';

// UI-only "#NN " prefix is stripped for display (CLAUDE.md rule 8).
const stripHash = (name) => (name || '').replace(/^#\d+\s*/, '').trim();

// ── Write-payload allowlists ────────────────────────────────────────────────
// Only these columns may ever be written to schedule_assignment from this UI.
// pick() drops everything else, so callers can hand in a loose object safely.
const ASSIGNMENT_INSERT_COLS = [
  'facility_id', 'service_date', 'slot', 'staff_id', 'source_name',
  'source', 'status', 'shift_start', 'shift_end',
];
const ASSIGNMENT_UPDATE_COLS = [
  'staff_id', 'source_name', 'lead_note',
  'break_1_start', 'break_1_end', 'break_2_start', 'break_2_end',
  'confirmed_at', 'confirmed_by', 'locked',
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
export async function getSchedulingBootstrap() {
  const [staffR, facR, senderR, llcR] = await Promise.all([
    supabase
      .from('staff')
      .select('id,first_name,last_name,aka_names,role,status,contact_phone,contact_email,pay_rate,payment_method,payout_llc_override')
      .order('first_name', { ascending: true }),
    supabase.from('facility').select('id,home_number,name,display_name,capacity,llc_id,status,facility_type'),
    supabase.from('llc_sender').select('llc_id,display_name'),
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
    phone: s.contact_phone || null,
    email: s.contact_email || null,
    pay_rate: s.pay_rate,
    payment_method: s.payment_method || null,
    payout_llc_override: s.payout_llc_override || null,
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
    }))
    .sort((a, b) => a.n - b.n);

  // LLC filter options: only LLCs that own ≥1 active main home.
  const eligible = {};
  homes.forEach((h) => { if (h.llc_id) eligible[h.llc_id] = true; });
  const llcOptions = Object.keys(eligible)
    .map((llc_id) => ({ llc_id, label: llcLabelFor(llc_id) }))
    .sort((a, b) => a.label.localeCompare(b.label));

  return { staff, staffById, homes, facById, llcOptions, llcLabelFor };
}

// ── Period assignments (grid cells) ─────────────────────────────────────────
// Every editable field the grid needs for a [startISO, endISO] window.
export async function getPeriodAssignments(startISO, endISO) {
  return fetchAll(() =>
    supabase
      .from('schedule_assignment')
      .select('id,facility_id,service_date,slot,staff_id,source_name,note,lead_note,status,shift_start,shift_end,break_1_start,break_1_end,break_2_start,break_2_end,confirmed_at,confirmed_by,locked,exception_type,exception_reason')
      .gte('service_date', startISO)
      .lte('service_date', endISO)
      .order('service_date', { ascending: true })
      .order('slot', { ascending: true })
  );
}

// ── Writes (all allowlisted) ────────────────────────────────────────────────

// Create a new assignment in `slot` (caller computes the next free slot).
// Default shift 07:00–19:00 Pacific unless overridden — satisfies the NOT NULL
// + shift_end > shift_start constraints.
export async function createAssignment({ facility_id, service_date, slot, staff_id, source_name, shift_start, shift_end }) {
  const payload = pick({
    facility_id,
    service_date,
    slot,
    staff_id: staff_id || null,
    source_name: source_name || null,
    source: 'manual',
    status: 'scheduled',
    shift_start: shift_start || laTimestamp(service_date, 7),
    shift_end: shift_end || laTimestamp(service_date, 19),
  }, ASSIGNMENT_INSERT_COLS);
  const { data, error } = await supabase.from('schedule_assignment').insert(payload).select().single();
  if (error) throw error;
  return data;
}

// Reassign the staff on an EXISTING cell (keeps its slot). Pass staff_id=null
// to clear the linkage; source_name carries the display fallback.
export async function reassignCellStaff(id, { staff_id, source_name }) {
  const payload = pick({ staff_id: staff_id || null, source_name: source_name ?? undefined }, ASSIGNMENT_UPDATE_COLS);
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

// Lock / unlock a cell (locked cells are read-only for non-admins).
export async function setCellLocked(id, locked) {
  const payload = pick({ locked: !!locked }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// Update the break windows on one cell. Times are 'HH:MM' or 'HH:MM:SS'
// strings (Postgres `time`), or null to clear a window.
export async function setCellBreaks(id, breaks) {
  const payload = pick({
    break_1_start: breaks.break_1_start ?? null,
    break_1_end: breaks.break_1_end ?? null,
    break_2_start: breaks.break_2_start ?? null,
    break_2_end: breaks.break_2_end ?? null,
  }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase.from('schedule_assignment').update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

// Bulk-apply one set of break windows to every assignment in [startISO,endISO].
// Returns the number of rows updated.
export async function applyBreaksToPeriod(startISO, endISO, breaks) {
  const payload = pick({
    break_1_start: breaks.break_1_start ?? null,
    break_1_end: breaks.break_1_end ?? null,
    break_2_start: breaks.break_2_start ?? null,
    break_2_end: breaks.break_2_end ?? null,
  }, ASSIGNMENT_UPDATE_COLS);
  const { data, error } = await supabase
    .from('schedule_assignment')
    .update(payload)
    .gte('service_date', startISO)
    .lte('service_date', endISO)
    .select('id');
  if (error) throw error;
  return (data || []).length;
}
