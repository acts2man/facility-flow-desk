// ============================================================================
// SSC Care Scheduler (v7) — live data access.
//
// Thin Supabase read/write layer for the scheduler board. The board itself
// (src/pages/SchedulerV7.jsx) is a verbatim port of the standalone v7 file and
// consumes a small set of in-memory shapes (a per-home → per-day matrix of
// caregiver *labels*, a staff directory, etc.). This module fetches the live
// rows and the component reshapes them into those exact structures.
//
// DISPLAY RULE (critical): the caregiver label on every card resolves from the
// LINKED staff record (first + last) via `schedule_assignment.staff_id`. The
// raw spreadsheet text `source_name` is used only as a fallback when the row is
// unlinked (staff_id IS NULL); a row that is neither linked nor named renders
// "Unassigned" — never a bare blank. (The staff record still supplies the
// supplementary phone / active-inactive / coverage data.)
//
// EDIT: schedule_name_map is the single switchboard. Re-pointing one
// source_name updates its map row and every assignment carrying that string.
// This never touches the staff directory.
// ============================================================================
import { supabase } from '@/lib/supabaseClient';
import { base44 } from '@/api/base44Client';
import { readTableFor, filterHasPayRate } from "@/lib/staffTables";

// UI-only "#NN " prefix is stripped for display (CLAUDE.md rule 8).
const stripHash = (name) => (name || '').replace(/^#\d+\s*/, '').trim();

// Fetch every row of a query in ≤1000-row pages so a month (~1.1k rows) is
// never silently truncated by PostgREST's default row cap.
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

// One-time bootstrap: full staff directory, facility lookup, canonical home
// list (the 29 schedulable care homes), and the loaded date range.
export async function getBootstrap() {
  const [staffR, facR, senderR, llcR, ppR] = await Promise.all([
    supabase
      .from(readTableFor('staff'))
      .select('id,first_name,last_name,role,status,do_not_rehire,contact_phone,contact_email')
      .order('first_name', { ascending: true }),
    supabase.from('facility').select('id,home_number,name,capacity,llc_id,status,facility_type'),
    // llc_sender = friendly operating names for the LLC filter/badges, plus
    // doc_noun — the caregiver-facing name that LLC gives the document ("Activity
    // Log", "Time Log", …). Caregivers are 1099 contractors, so the word
    // "timesheet" must never appear in copy about them; see docNounForFacility.
    supabase.from('llc_sender').select('llc_id,display_name,doc_noun'),
    // llc = legal names, used ONLY as a fallback when no llc_sender row exists.
    supabase.from('llc').select('llc_id,name'),
    // pay_period = header indicator. Few rows; fetched whole and matched client-side.
    supabase.from('pay_period').select('period_start,period_end,lock_at,status').order('period_start', { ascending: true }),
  ]);
  if (staffR.error) throw staffR.error;
  if (facR.error) throw facR.error;
  // Label/indicator data is enhancement-only: degrade gracefully, never block
  // the board from loading if one of these reads fails.
  const senderRows = senderR.error ? [] : (senderR.data || []);
  const llcRows = llcR.error ? [] : (llcR.data || []);
  const ppRows = ppR.error ? [] : (ppR.data || []);

  const [minR, maxR] = await Promise.all([
    supabase.from('schedule_assignment').select('service_date').order('service_date', { ascending: true }).limit(1),
    supabase.from('schedule_assignment').select('service_date').order('service_date', { ascending: false }).limit(1),
  ]);
  if (minR.error) throw minR.error;
  if (maxR.error) throw maxR.error;

  const staff = (staffR.data || []).map((s) => ({
    id: s.id,
    first: s.first_name || '',
    last: s.last_name || '',
    name: `${s.first_name || ''} ${s.last_name || ''}`.trim(),
    role: s.role || '',
    st: s.status || 'active',
    // DO NOT REHIRE: retained on the directory record so existing chips still
    // resolve a name, but the add/edit pickers and the pool rail exclude flagged
    // staff (see schedulerV7Core.js) so they can never be newly scheduled.
    dnr: !!s.do_not_rehire,
    ph: s.contact_phone || null,
    em: s.contact_email || null,
  }));

  const facById = {};
  (facR.data || []).forEach((f) => {
    facById[f.id] = {
      id: f.id,
      home_number: f.home_number,
      name: stripHash(f.name),
      capacity: f.capacity || 0,
      llc: (f.llc_id || '').replace(/^LLC-/, ''),
      status: f.status,
    };
  });

  // Canonical schedulable homes: active "main" care homes with a numeric
  // home_number (exactly the 29 that carry assignments). These render on the
  // board even for empty/future weeks so any week is a full, fillable grid.
  const homes = (facR.data || [])
    .filter((f) => f.facility_type === 'main' && f.status === 'active' && /^[0-9]+$/.test(f.home_number || ''))
    .map((f) => ({ id: f.id, n: parseInt(f.home_number, 10), name: stripHash(f.name), llc: (f.llc_id || '').replace(/^LLC-/, ''), cap: f.capacity || 0, status: f.status }))
    .sort((a, b) => a.n - b.n);

  // ── LLC display labels ────────────────────────────────────────────────────
  // Codes are the "LLC-"-stripped form used throughout the board (e.g. "0008").
  const stripCode = (llc_id) => (llc_id || '').replace(/^LLC-/, '');
  const senderByCode = {};
  senderRows.forEach((s) => { const c = stripCode(s.llc_id); if (c && s.display_name) senderByCode[c] = s.display_name; });
  const legalByCode = {};
  llcRows.forEach((l) => { const c = stripCode(l.llc_id); if (c) legalByCode[c] = l.name; });
  // Friendly name: llc_sender.display_name wins; fall back to the legal llc.name
  // ONLY when no llc_sender row exists; last resort is the bare code.
  const llcLabelFor = (code) => senderByCode[code] || legalByCode[code] || ('LLC-' + code);

  // Filter options: only LLCs with ≥1 ACTIVE facility of facility_type 'main'.
  // Excludes bed_lease/room_and_board-only LLCs and LLCs with no facilities.
  const eligible = {};
  (facR.data || []).forEach((f) => {
    if (f.facility_type === 'main' && f.status === 'active') { const c = stripCode(f.llc_id); if (c) eligible[c] = true; }
  });
  const llcOptions = Object.keys(eligible)
    .map((code) => ({ code, name: llcLabelFor(code) }))
    .sort((a, b) => a.name.localeCompare(b.name)); // alphabetical by display name

  // Label lookup for every LLC code that appears on a facility (row badges).
  const llcLabels = {};
  (facR.data || []).forEach((f) => { const c = stripCode(f.llc_id); if (c) llcLabels[c] = llcLabelFor(c); });

  // facility id → the LLC's own name for the caregiver document. Mirrors the rule
  // in the shared edge renderer (docNounOf) and in schedulingData: the literal
  // word "Timesheet" is the fallback ONLY when doc_noun is null/blank.
  const docNounByCode = {};
  senderRows.forEach((s) => {
    const c = stripCode(s.llc_id);
    const n = typeof s.doc_noun === 'string' ? s.doc_noun.trim() : '';
    if (c && n) docNounByCode[c] = n;
  });
  const docNounByFacility = {};
  (facR.data || []).forEach((f) => {
    docNounByFacility[f.id] = docNounByCode[stripCode(f.llc_id)] || 'Timesheet';
  });

  const payPeriods = ppRows.map((p) => ({
    period_start: p.period_start, period_end: p.period_end, lock_at: p.lock_at, status: p.status,
  }));

  return {
    staff,
    facById,
    homes,
    llcOptions,
    llcLabels,
    docNounByFacility,
    payPeriods,
    range: { min: minR.data?.[0]?.service_date || null, max: maxR.data?.[0]?.service_date || null },
  };
}

// Assignments for a single week (inclusive date range, YYYY-MM-DD strings).
// shift_start/shift_end are included so "Copy last week" can carry a source
// row's real times forward instead of inventing them.
export async function getWeek(startISO, endISO) {
  return fetchAll(() =>
    supabase
      .from('schedule_assignment')
      .select('id,service_date,slot,source_name,staff_id,facility_id,shift_start,shift_end,break_1_start,break_1_end,break_2_start,break_2_end,break_3_start,break_3_end,breaks_manual,breaks_manual_reason')
      .gte('service_date', startISO)
      .lte('service_date', endISO)
  );
}

// Assignments for a whole month (used only by the Month overview).
export async function getMonthAssignments(startISO, endISO) {
  return fetchAll(() =>
    supabase
      .from('schedule_assignment')
      .select('service_date,slot,staff_id,facility_id')
      .gte('service_date', startISO)
      .lte('service_date', endISO)
  );
}

// Build a UTC ISO timestamp for `hour` (local wall-clock) on `dateISO` in
// America/Los_Angeles, honouring PST/PDT. e.g. laTimestamp('2026-07-25', 7)
// → the instant that is 07:00 in Sacramento that day.
function laOffsetMinutesAt(utcMs) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs)).reduce((a, p) => { a[p.type] = p.value; return a; }, {});
  const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return Math.round((asUTC - utcMs) / 60000);
}
// Build the UTC instant for a full Los_Angeles wall-clock moment (Y-M-D h:m:s).
// D may overflow its month (e.g. day 38) — Date.UTC normalises it. Two passes
// converge across DST boundaries.
function laTimestampFull(Y, M, D, h, m, s) {
  const wall = Date.UTC(Y, M - 1, D, h, m || 0, s || 0);
  let utc = wall - laOffsetMinutesAt(wall) * 60000;
  utc = wall - laOffsetMinutesAt(utc) * 60000;
  return new Date(utc).toISOString();
}
export function laTimestamp(dateISO, hour) {
  const [Y, M, D] = dateISO.split('-').map(Number);
  return laTimestampFull(Y, M, D, hour, 0, 0);
}

// The default END of a live-in shift: 06:59 the NEXT calendar day, Pacific.
// Sacramento shifts are 24-hour live-in — they run 07:00 → 06:59 the following
// day (23h59m), never 07:00 → 19:00. This is DERIVED FROM THE service_date, not
// computed as start + a fixed duration: that is precisely what keeps the end
// correct for a shift that begins at a non-standard hour (an 11:00 start still
// ends at 06:59 next day, not 23:00). D+1 may overflow the month; laTimestampFull
// normalises it via Date.UTC and is DST-safe. Single source of truth for the
// default end — every creation path uses this, never a hardcoded +12h / 19:00.
export function defaultShiftEnd(dateISO) {
  const [Y, M, D] = dateISO.split('-').map(Number);
  return laTimestampFull(Y, M, D + 1, 6, 59, 0);
}

// Decompose a UTC ISO timestamp into its Los_Angeles wall-clock parts.
function laPartsOf(iso) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(iso)).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
  return { Y: +p.year, M: +p.month, D: +p.day, h: +p.hour % 24, m: +p.minute, s: +p.second };
}

// Shift a timestamp forward by whole days, preserving the Los_Angeles
// wall-clock time-of-day across DST (07:00 stays 07:00, not 06:00/08:00).
export function shiftTimestampDays(iso, days) {
  const p = laPartsOf(iso);
  return laTimestampFull(p.Y, p.M, p.D + days, p.h, p.m, p.s);
}

// The Los_Angeles calendar date (YYYY-MM-DD) an instant falls on — e.g. the day
// a stored shift_start actually begins, as opposed to its service_date label.
export function laDateOf(iso) {
  const p = laPartsOf(iso);
  return p.Y + '-' + ('0' + p.M).slice(-2) + '-' + ('0' + p.D).slice(-2);
}

// Shift a YYYY-MM-DD service_date forward by whole days (calendar arithmetic).
export function shiftDateDays(dateISO, days) {
  const [Y, M, D] = dateISO.split('-').map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = ('0' + (dt.getUTCMonth() + 1)).slice(-2);
  const dd = ('0' + dt.getUTCDate()).slice(-2);
  return dt.getUTCFullYear() + '-' + mm + '-' + dd;
}

// Create a single manual assignment. Default shift is a 24-hour live-in day:
// 07:00 → 06:59 the NEXT day, Pacific (end derived from service_date, never
// start+12h). Returns the new row.
export async function createAssignment({ facility_id, service_date, slot, staff_id, source_name }) {
  const row = {
    facility_id, service_date, slot,
    staff_id: staff_id || null,
    source_name: source_name || null,
    source: 'manual', status: 'scheduled', match_confidence: 'manual',
    shift_start: laTimestamp(service_date, 7),
    shift_end: defaultShiftEnd(service_date),
  };
  const { data, error } = await supabase.from('schedule_assignment').insert(row).select().single();
  if (error) throw error;
  return data;
}

// Copy an entire week's assignments forward by 7 days. This is the single
// source of truth for "Copy last week" — conflict-aware, time-faithful, and
// idempotent:
//   • Times are carried from each SOURCE row (shift_start/shift_end), shifted
//     +7 days in Pacific wall-clock so the time-of-day and any overnight span
//     are preserved exactly. No hardcoded default times.
//   • A source row is SKIPPED when the target week already has an assignment
//     for the same (facility_id, staff_id, service_date) — so a repeat click
//     or a page refresh can never double-insert (server-side idempotency).
//     Unlinked rows (null staff_id) dedupe on (facility_id, source_name, date).
//   • slot is assigned as the lowest free value 1..4 per (facility, date) only
//     for genuinely new caregiver+home+date rows — never incremented to dodge
//     the UNIQUE(facility_id, service_date, slot) constraint. If the cell is
//     already full (all 4 slots used) the row is skipped, not force-fit.
// Returns { copied, skipped, createdIds }.
export async function copyWeek(sourceStartISO, sourceEndISO, targetStartISO, targetEndISO) {
  const [srcRows, tgtRows] = await Promise.all([
    getWeek(sourceStartISO, sourceEndISO),
    getWeek(targetStartISO, targetEndISO),
  ]);

  // Identity of "the same caregiver+home+date" — keyed on staff_id when linked,
  // else on the raw spreadsheet name so unlinked rows still dedupe on re-run.
  const idKey = (facility_id, staff_id, source_name, service_date) =>
    facility_id + '|' + (staff_id ? 's:' + staff_id : 'n:' + (source_name || '')) + '|' + service_date;

  // Slot occupancy per (facility|date), seeded from the target week and updated
  // as we plan inserts so two new rows can't be assigned the same slot.
  const usedSlots = {};
  const noteSlot = (facility_id, service_date, slot) => {
    const k = facility_id + '|' + service_date;
    (usedSlots[k] || (usedSlots[k] = {}))[slot] = true;
  };
  const freeSlot = (facility_id, service_date) => {
    const set = usedSlots[facility_id + '|' + service_date] || {};
    for (let s = 1; s <= 4; s++) if (!set[s]) return s;
    return 0; // cell full
  };

  const existing = new Set();
  tgtRows.forEach((r) => {
    existing.add(idKey(r.facility_id, r.staff_id, r.source_name, r.service_date));
    noteSlot(r.facility_id, r.service_date, r.slot || 1);
  });

  const toInsert = [];
  let skipped = 0;
  for (const r of srcRows) {
    const service_date = shiftDateDays(r.service_date, 7);
    const key = idKey(r.facility_id, r.staff_id, r.source_name, service_date);
    if (existing.has(key)) { skipped++; continue; } // already scheduled
    const slot = freeSlot(r.facility_id, service_date);
    if (!slot) { skipped++; continue; } // no free slot — do not force-fit
    const shift_start = r.shift_start ? shiftTimestampDays(r.shift_start, 7) : laTimestamp(service_date, 7);
    const shift_end = r.shift_end ? shiftTimestampDays(r.shift_end, 7) : defaultShiftEnd(service_date);
    toInsert.push({
      facility_id: r.facility_id,
      service_date,
      slot,
      staff_id: r.staff_id || null,
      source_name: r.source_name || null,
      source: 'manual',
      status: 'scheduled',
      match_confidence: 'manual',
      shift_start,
      shift_end,
    });
    existing.add(key);
    noteSlot(r.facility_id, service_date, slot);
  }

  let copied = 0;
  const createdIds = [];
  for (const row of toInsert) {
    // The DB UNIQUE(facility_id, service_date, slot) is the final backstop: a
    // concurrent/duplicate insert that trips it is counted as skipped, never
    // retried into another slot.
    const { data, error } = await supabase.from('schedule_assignment').insert(row).select('id').single();
    if (error) { skipped++; continue; }
    copied++;
    if (data && data.id) createdIds.push(data.id);
  }

  return { copied, skipped, createdIds };
}

// Delete a single assignment.
export async function removeAssignment(id) {
  const { error } = await supabase.from('schedule_assignment').delete().eq('id', id);
  if (error) throw error;
  return true;
}

// Correct ONE assignment cell: re-point its staff_id + source_name. Distinct
// from the switchboard relinkName (which affects every occurrence of a name).
export async function changeAssignmentStaff(id, staffId, sourceName) {
  const { error } = await supabase
    .from('schedule_assignment')
    .update({ staff_id: staffId || null, source_name: sourceName, match_confidence: 'manual' })
    .eq('id', id);
  if (error) throw error;
  return true;
}

// Unavailability rows overlapping a week (starts on/before the week end AND has
// no end or ends on/after the week start). Still public.time_off — the table
// name is deliberately unchanged; see src/lib/unavailability.js.
export async function getWeekUnavailability(startISO, endISO) {
  return fetchAll(() =>
    supabase
      .from('time_off')
      .select('id,staff_id,scope,reason,starts_on,ends_on,note')
      .lte('starts_on', endISO)
      .or(`ends_on.is.null,ends_on.gte.${startISO}`)
  );
}

// The drawer's duration vocabulary → the values time_off.chk_scope actually
// allows ('today','week','range','indefinite','permanent'). The drawer has
// always sent the abbreviated 'indef' / 'perm', which the CHECK constraint
// rejects — so "Indefinite" and "Permanent" silently failed to save. Normalising
// here fixes both without a migration.
const SCOPE_ALIASES = { indef: 'indefinite', perm: 'permanent' };

// Persist an unavailability block. Requires a linked staff_id — unlinked
// spreadsheet names cannot be marked unavailable in the database (there's no FK
// target). Returns the created row(s).
export async function createUnavailability({ staff_id, scope, reason, starts_on, ends_on, note }) {
  if (!staff_id) throw new Error('Cannot mark an unlinked spreadsheet name unavailable — link the name to a staff member first.');
  const requested = scope || 'range';
  const row = {
    staff_id,
    scope: SCOPE_ALIASES[requested] || requested,
    reason: reason || null,
    starts_on,
    ends_on: ends_on || null,
    note: note || null,
  };
  const { data, error } = await supabase.from('time_off').insert(row).select().single();
  if (error) throw error;
  return data;
}

// Delete every unavailability row for `staff_id` that overlaps
// [startISO, endISO]. Used by the drawer's "Clear" affordance.
export async function clearUnavailabilityInRange(staff_id, startISO, endISO) {
  if (!staff_id) return true;
  const { error } = await supabase
    .from('time_off')
    .delete()
    .eq('staff_id', staff_id)
    .lte('starts_on', endISO)
    .or(`ends_on.is.null,ends_on.gte.${startISO}`);
  if (error) throw error;
  return true;
}

// Publish a week: flip every schedule_assignment in [startISO, endISO] from
// status='scheduled' to status='published'. Idempotent — re-publishing a
// week that's already fully published is a no-op and reports 0 newly
// published. Returns { published, alreadyPublished, total }.
export async function publishWeek(startISO, endISO) {
  const rows = await fetchAll(() =>
    supabase
      .from('schedule_assignment')
      .select('id,status')
      .gte('service_date', startISO)
      .lte('service_date', endISO)
  );
  const total = rows.length;
  const already = rows.filter((r) => r.status === 'published').length;
  const toFlip = rows.filter((r) => r.status !== 'published').map((r) => r.id);
  if (toFlip.length) {
    const { error } = await supabase
      .from('schedule_assignment')
      .update({ status: 'published' })
      .in('id', toFlip);
    if (error) throw error;
  }
  return { published: toFlip.length, alreadyPublished: already, total };
}

// Send schedule notifications to one caregiver on one channel via the
// existing crmSendMessage edge function (Resend email; SMS is not connected and answers sms_not_enabled). Callers
// pass a fully-rendered subject/body string. Returns the edge function reply.
export async function sendScheduleNotification({ channel, to_email, to_phone, subject, body, from_display_name }) {
  const payload = {
    type: channel === 'text' ? 'sms' : 'email',
    subject: subject || 'Your schedule',
    text: body,
    from_display_name: from_display_name || 'Sacramento Senior Care',
  };
  if (channel === 'text') {
    if (!to_phone) throw new Error('missing phone');
    payload.to_phone = to_phone;
  } else {
    if (!to_email) throw new Error('missing email');
    payload.to_email = to_email;
  }
  return base44.functions.invoke('crmSendMessage', payload);
}

// Re-point one spreadsheet name (source_name) to a staff member (or unlink when
// staffId is null). Updates the switchboard row AND every assignment carrying
// that exact string, so the correction propagates to all occurrences at once.
// Never modifies the staff table.
export async function relinkName(sourceName, staffId) {
  const marker = `manual ${staffId ? 'link' : 'unlink'} via scheduler UI`;

  // Append the marker to the existing note rather than clobbering it.
  const { data: existing, error: readErr } = await supabase
    .from('schedule_name_map')
    .select('note')
    .eq('source_name', sourceName)
    .maybeSingle();
  if (readErr) throw readErr;
  const prevNote = existing?.note ? String(existing.note).trim() : '';
  const note = prevNote ? `${prevNote} | ${marker}` : marker;

  const { error: mapErr } = await supabase
    .from('schedule_name_map')
    .upsert(
      { source_name: sourceName, staff_id: staffId, status: 'confirmed', confidence: 'manual', note },
      { onConflict: 'source_name' }
    );
  if (mapErr) throw mapErr;

  // Re-link every assignment for this source_name (skip rows already correct).
  let q = supabase
    .from('schedule_assignment')
    .update({ staff_id: staffId, match_confidence: 'manual' })
    .eq('source_name', sourceName);
  q = staffId ? q.or(`staff_id.is.null,staff_id.neq.${staffId}`) : q.not('staff_id', 'is', null);
  const { error: asgErr } = await q;
  if (asgErr) throw asgErr;

  return true;
}

// ── Targeted caregiver-link send (re-export) ────────────────────────────────
// The legacy board reaches the shared helper through its own `api` surface (it
// imports * as schedApi and never imports schedulingData.js — doing so would
// close an import cycle, since schedulingData.js already imports THIS module).
// The implementation lives in one place: src/lib/timesheetLinkSend.js.
export { sendLinkNow, linkSkipMessage, isInsideLinkWindow } from '@/lib/timesheetLinkSend';
