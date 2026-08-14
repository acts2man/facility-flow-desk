// ============================================================================
// Schedule overrides — read-only data for the report and for the Unavailability
// screen's "was worked anyway" marker.
//
// An override is a shift that a Team Lead, Home Director or executive placed on
// a day the caregiver gave notice for and the office APPROVED. The database
// records it on schedule_assignment itself:
//
//   unavailability_override            true
//   unavailability_override_reason     what the scheduler typed (>= 10 chars)
//   unavailability_override_by         the user_profile id, stamped by the trigger
//   unavailability_override_at         when, stamped by the trigger
//   unavailability_override_time_off_id the notice it overrode, stamped by the trigger
//
// EVERYTHING HERE READS THOSE COLUMNS, NEVER audit_log. The assignment row IS
// the record: it is what the trigger wrote at the moment it allowed the shift,
// it survives an audit-log rotation, and it cannot drift from the schedule the
// way a parallel log can. audit_log carries a second copy (trg_log_unavailability_override)
// and is the wrong source for a report that has to agree with the board.
//
// THE JOIN IS DONE HERE, NOT IN POSTGREST
// ----------------------------------------------------------------------------
// unavailability_override_time_off_id carries no foreign key, so PostgREST
// cannot embed time_off through it; and schedule_assignment has TWO foreign keys
// into staff (staff_id and created_by), which makes a bare `staff(...)` embed
// ambiguous. So the four tables are read separately and joined by id in JS —
// the same shape getSchedulingBootstrap already uses for staff and facility.
// ============================================================================
import { supabase } from '@/lib/supabaseClient';
import { getUserDisplayNames } from '@/lib/schedulingData';

// Every overridden shift in [startISO, endISO], newest date first, with the
// notice it overrode and the name of whoever overrode it resolved.
//
// Returns rows shaped for the report:
//   { id, service_date, staff_id, facility_id, reason,
//     overridden_by_id, overridden_by_name, overridden_at,
//     time_off_id, notice_starts_on, notice_ends_on, notice_reason, notice_status }
//
// Caregiver and home NAMES are not resolved here: the caller already holds
// staffById / facById from getSchedulingBootstrap, and facById.name is the
// hash-stripped home name this report is required to use (CLAUDE.md rule 8).
export async function getScheduleOverrides(startISO, endISO) {
  if (!startISO || !endISO) return [];

  const { data: rows, error } = await supabase
    .from('schedule_assignment')
    .select('id,service_date,staff_id,facility_id,unavailability_override_reason,unavailability_override_by,unavailability_override_at,unavailability_override_time_off_id')
    .eq('unavailability_override', true)
    .gte('service_date', startISO)
    .lte('service_date', endISO)
    .order('service_date', { ascending: false });
  if (error) throw error;
  if (!rows?.length) return [];

  const noticeIds = [...new Set(rows.map((r) => r.unavailability_override_time_off_id).filter(Boolean))];
  const userIds = [...new Set(rows.map((r) => r.unavailability_override_by).filter(Boolean))];

  const [noticeRes, names] = await Promise.all([
    noticeIds.length
      ? supabase.from('time_off').select('id,starts_on,ends_on,reason,status').in('id', noticeIds)
      : Promise.resolve({ data: [], error: null }),
    getUserDisplayNames(userIds),
  ]);
  // The notice read is context, not the record. If it fails the override still
  // happened and must still be reported — the notice columns just read blank.
  if (noticeRes.error) console.error('[ScheduleOverrides] notice lookup failed:', noticeRes.error);
  const noticeById = {};
  (noticeRes.data || []).forEach((n) => { noticeById[n.id] = n; });

  return rows.map((r) => {
    const notice = r.unavailability_override_time_off_id ? noticeById[r.unavailability_override_time_off_id] : null;
    return {
      id: r.id,
      service_date: r.service_date,
      staff_id: r.staff_id,
      facility_id: r.facility_id,
      reason: r.unavailability_override_reason || '',
      overridden_by_id: r.unavailability_override_by || null,
      overridden_by_name: (r.unavailability_override_by && names[r.unavailability_override_by]) || null,
      overridden_at: r.unavailability_override_at || null,
      time_off_id: r.unavailability_override_time_off_id || null,
      notice_starts_on: notice?.starts_on || null,
      notice_ends_on: notice?.ends_on || null,
      notice_reason: notice?.reason || null,
      notice_status: notice?.status || null,
    };
  });
}

// For the Unavailability queue: which of these notices were overridden, and on
// which dates. Keyed by time_off id → sorted array of service_date strings.
//
// This is a READ. It says a shift was worked on a day the notice covers; it says
// NOTHING about the notice, whose status stays Approved. Nothing on that screen
// may write to time_off.
export async function getOverrideDatesByNotice(noticeIds) {
  const ids = [...new Set((noticeIds || []).filter(Boolean))];
  if (!ids.length) return {};
  const { data, error } = await supabase
    .from('schedule_assignment')
    .select('service_date,unavailability_override_time_off_id')
    .eq('unavailability_override', true)
    .in('unavailability_override_time_off_id', ids);
  if (error) {
    // Enhancement-only: the queue must render with or without this marker.
    console.error('[ScheduleOverrides] notice-override lookup failed:', error);
    return {};
  }
  const out = {};
  (data || []).forEach((r) => {
    const key = r.unavailability_override_time_off_id;
    if (!key || !r.service_date) return;
    (out[key] || (out[key] = [])).push(r.service_date);
  });
  // Dedupe (a caregiver can be on two homes in one day via a split) and sort.
  Object.keys(out).forEach((k) => {
    out[k] = [...new Set(out[k])].sort();
  });
  return out;
}
