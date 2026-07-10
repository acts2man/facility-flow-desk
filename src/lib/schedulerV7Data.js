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

// One-time bootstrap: full staff directory, facility lookup, loaded date range.
export async function getBootstrap() {
  const [staffR, facR] = await Promise.all([
    supabase
      .from('staff')
      .select('id,first_name,last_name,role,status,contact_phone,contact_email')
      .order('first_name', { ascending: true }),
    supabase.from('facility').select('id,home_number,name,capacity,llc_id,status'),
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

  return {
    staff,
    facById,
    range: { min: minR.data?.[0]?.service_date || null, max: maxR.data?.[0]?.service_date || null },
  };
}

// Assignments for a single week (inclusive date range, YYYY-MM-DD strings).
export async function getWeek(startISO, endISO) {
  return fetchAll(() =>
    supabase
      .from('schedule_assignment')
      .select('service_date,slot,source_name,staff_id,facility_id')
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

// Time-off rows overlapping a week (starts on/before the week end AND has no
// end or ends on/after the week start).
export async function getWeekTimeOff(startISO, endISO) {
  return fetchAll(() =>
    supabase
      .from('time_off')
      .select('staff_id,scope,reason,starts_on,ends_on,note')
      .lte('starts_on', endISO)
      .or(`ends_on.is.null,ends_on.gte.${startISO}`)
  );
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
