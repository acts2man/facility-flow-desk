// ============================================================================
// SSC Care Scheduler (v7) — live data access.
//
// Thin Supabase read/write layer for the scheduler board. The board itself
// (src/pages/SchedulerV7.jsx) is a verbatim port of the standalone v7 file and
// consumes a small set of in-memory shapes (a per-home → per-day matrix of
// caregiver *labels*, a staff directory, etc.). This module fetches the live
// rows and the component reshapes them into those exact structures.
//
// DISPLAY RULE (critical): the caregiver label on every card is the spreadsheet
// text `schedule_assignment.source_name`. When `staff_id` is linked we use the
// staff record only for supplementary data (phone, active/inactive, coverage) —
// never to relabel the card. Unlinked rows still render by their source_name.
//
// EDIT: schedule_name_map is the single switchboard. Re-pointing one
// source_name updates its map row and every assignment carrying that string.
// This never touches the staff directory.
// ============================================================================
import { supabase } from '@/lib/supabaseClient';
import { base44 } from '@/api/base44Client';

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
  const [staffR, facR] = await Promise.all([
    supabase
      .from('staff')
      .select('id,first_name,last_name,role,status,contact_phone,contact_email')
      .order('first_name', { ascending: true }),
    supabase.from('facility').select('id,home_number,name,capacity,llc_id,status,facility_type'),
  ]);
  if (staffR.error) throw staffR.error;
  if (facR.error) throw facR.error;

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

  return {
    staff,
    facById,
    homes,
    range: { min: minR.data?.[0]?.service_date || null, max: maxR.data?.[0]?.service_date || null },
  };
}

// Assignments for a single week (inclusive date range, YYYY-MM-DD strings).
export async function getWeek(startISO, endISO) {
  return fetchAll(() =>
    supabase
      .from('schedule_assignment')
      .select('id,service_date,slot,source_name,staff_id,facility_id')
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
export function laTimestamp(dateISO, hour) {
  const [Y, M, D] = dateISO.split('-').map(Number);
  const wall = Date.UTC(Y, M - 1, D, hour, 0, 0);
  // Two passes converge across DST boundaries.
  let utc = wall - laOffsetMinutesAt(wall) * 60000;
  utc = wall - laOffsetMinutesAt(utc) * 60000;
  return new Date(utc).toISOString();
}

// Create a single manual assignment (07:00–19:00 Pacific). Returns the new row.
export async function createAssignment({ facility_id, service_date, slot, staff_id, source_name }) {
  const row = {
    facility_id, service_date, slot,
    staff_id: staff_id || null,
    source_name: source_name || null,
    source: 'manual', status: 'scheduled', match_confidence: 'manual',
    shift_start: laTimestamp(service_date, 7),
    shift_end: laTimestamp(service_date, 19),
  };
  const { data, error } = await supabase.from('schedule_assignment').insert(row).select().single();
  if (error) throw error;
  return data;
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

// Time-off rows overlapping a week (starts on/before the week end AND has no
// end or ends on/after the week start).
export async function getWeekTimeOff(startISO, endISO) {
  return fetchAll(() =>
    supabase
      .from('time_off')
      .select('id,staff_id,scope,reason,starts_on,ends_on,note')
      .lte('starts_on', endISO)
      .or(`ends_on.is.null,ends_on.gte.${startISO}`)
  );
}

// Persist a time-off block. Requires a linked staff_id — unlinked spreadsheet
// names cannot be marked off in the database (there's no FK target). Returns
// the created row(s). `scope` mirrors the drawer UI vocabulary.
export async function createTimeOff({ staff_id, scope, reason, starts_on, ends_on, note }) {
  if (!staff_id) throw new Error('Cannot save time-off for an unlinked spreadsheet name — link the name to a staff member first.');
  const row = {
    staff_id,
    scope: scope || 'range',
    reason: reason || null,
    starts_on,
    ends_on: ends_on || null,
    note: note || null,
  };
  const { data, error } = await supabase.from('time_off').insert(row).select().single();
  if (error) throw error;
  return data;
}

// Delete every time-off row for `staff_id` that overlaps [startISO, endISO].
// Used by the drawer's "Clear" affordance to reset time-off for the week.
export async function clearTimeOffInRange(staff_id, startISO, endISO) {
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
// existing crmSendMessage edge function (Pingram SMS + Resend email). Callers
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
