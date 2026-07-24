// ============================================================================
// PTO review queue + caregiver self-service requests — live data access.
//
// Reads and writes public.time_off (the SAME table the scheduler already uses
// to block time). This module surfaces the request-lifecycle columns that
// nothing rendered before: status, requested_at, requested_via, decided_by,
// decided_at, decision_note.
//
// Lifecycle:
//   caregiver submits  → status='pending',  requested_via='caregiver_portal'
//   reviewer approves  → status='approved', decided_by/decided_at set
//   reviewer denies    → status='denied',   decision_note REQUIRED
//
// Scheduler-authored "mark off" rows default to status='approved' (see the DB
// default), so they already read as approved time off with no backfill.
//
// staff/home enrichment is joined CLIENT-SIDE (fetch staff + facility, map by
// id) rather than via a PostgREST embed, so it never depends on FK-relationship
// naming and degrades gracefully if a lookup is unavailable.
// ============================================================================
import { supabase } from '@/lib/supabaseClient';

// UI-only "#NN " prefix is stripped for display (CLAUDE.md rule 8).
const stripHash = (name) => (name || '').replace(/^#\d+\s*/, '').trim();

// Fetch time_off rows in the given statuses, newest-first, enriched with the
// staff member's display name + their home (derived from
// staff.assigned_facility_id — time_off itself has no facility column).
export async function fetchTimeOffQueue(statuses) {
  const wanted = Array.isArray(statuses) ? statuses : [statuses];
  const { data: rows, error } = await supabase
    .from('time_off')
    .select('id,staff_id,scope,reason,starts_on,ends_on,note,status,requested_at,requested_via,decided_by,decided_at,decision_note,created_by,created_at')
    .in('status', wanted)
    .order('requested_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false });
  if (error) throw error;
  return enrich(rows || []);
}

// Attach staffName + home info to a set of time_off rows.
async function enrich(rows) {
  const staffIds = Array.from(new Set(rows.map((r) => r.staff_id).filter(Boolean)));
  if (!staffIds.length) return rows.map((r) => ({ ...r, staffName: null, homeId: null, homeName: null }));

  const { data: staff, error: sErr } = await supabase
    .from('staff')
    .select('id,first_name,last_name,assigned_facility_id')
    .in('id', staffIds);
  if (sErr) throw sErr;
  const staffById = {};
  (staff || []).forEach((s) => { staffById[s.id] = s; });

  const facilityIds = Array.from(new Set((staff || []).map((s) => s.assigned_facility_id).filter(Boolean)));
  const facById = {};
  if (facilityIds.length) {
    const { data: facs } = await supabase
      .from('facility')
      .select('id,home_number,name')
      .in('id', facilityIds);
    (facs || []).forEach((f) => { facById[f.id] = f; });
  }

  return rows.map((r) => {
    const s = r.staff_id ? staffById[r.staff_id] : null;
    const fac = s?.assigned_facility_id ? facById[s.assigned_facility_id] : null;
    return {
      ...r,
      staffName: s ? `${s.first_name || ''} ${s.last_name || ''}`.trim() || null : null,
      homeId: s?.assigned_facility_id || null,
      homeName: fac ? `${fac.home_number ? `H${fac.home_number} ` : ''}${stripHash(fac.name)}`.trim() : null,
    };
  });
}

// Approve a pending request. Optional note. Writes status + decision audit.
export async function approveTimeOff(id, { decidedBy, decisionNote }) {
  const { data, error } = await supabase
    .from('time_off')
    .update({
      status: 'approved',
      decided_by: decidedBy || null,
      decided_at: new Date().toISOString(),
      decision_note: decisionNote?.trim() ? decisionNote.trim() : null,
    })
    .eq('id', id)
    .eq('status', 'pending') // never re-decide an already-decided row
    .select()
    .single();
  if (error) throw error;
  return data;
}

// Deny a pending request. A decision note is REQUIRED (enforced here and in the
// form) so the caregiver always gets a reason.
export async function denyTimeOff(id, { decidedBy, decisionNote }) {
  const note = decisionNote?.trim();
  if (!note) {
    const err = new Error('A reason is required to deny a request.');
    err.code = 'DECISION_NOTE_REQUIRED';
    throw err;
  }
  const { data, error } = await supabase
    .from('time_off')
    .update({
      status: 'denied',
      decided_by: decidedBy || null,
      decided_at: new Date().toISOString(),
      decision_note: note,
    })
    .eq('id', id)
    .eq('status', 'pending')
    .select()
    .single();
  if (error) throw error;
  return data;
}

// NOTE: caregiver-facing time-off REQUESTS are NOT written from here.
// Caregivers have no CRM login, so a request originates from the anonymous
// caregiver timesheet-link portal (edge function `timesheet-portal`,
// action 'request_time_off'), which resolves identity from the link token and
// writes requested_via='caregiver_link', created_by=null. This module only
// serves the reviewer-side queue above.
