// ============================================================================
// Caregiver unavailability queue — live data access for the /unavailability
// review queue.
//
// Reads and writes public.time_off (the SAME table the scheduler already uses
// to block days — the table name is deliberately NOT renamed; see
// src/lib/unavailability.js for why, and for the status/scope storage mapping
// this module depends on).
//
// Lifecycle — nobody approves anything:
//   caregiver gives notice  → Submitted     (stored 'requested'),
//                             requested_via='caregiver_link'
//   office acknowledges     → Acknowledged  (stored 'approved'), note OPTIONAL
//   office flags a conflict → Conflict      (stored 'denied'),   note REQUIRED
//
// The conflict note is not paperwork: it is what the office says back to the
// caregiver about the coverage problem, so it is required at both layers (here
// and in the dialog). It is now EMAILED to them verbatim — see
// src/lib/unavailabilityNotify.js, which the page calls once a decision below
// has already landed.
//
// Office-authored scheduler "mark off" rows default to 'approved' at the DB
// level, so they already read as Acknowledged with no backfill.
//
// staff/home enrichment is joined CLIENT-SIDE (fetch staff + facility, map by
// id) rather than via a PostgREST embed, so it never depends on FK-relationship
// naming and degrades gracefully if a lookup is unavailable.
// ============================================================================
import { supabase } from '@/lib/supabaseClient';
import { laDateOf } from '@/lib/dateLA';
import { STATUS, noticeDays, isShortNotice } from '@/lib/unavailability';
import { readTableFor, filterHasPayRate } from "@/lib/staffTables";

// UI-only "#NN " prefix is stripped for display (CLAUDE.md rule 8).
const stripHash = (name) => (name || '').replace(/^#\d+\s*/, '').trim();

// Fetch time_off rows in the given statuses (STORED codes — pass STATUS.*),
// newest-first, enriched with the staff member's display name, their home
// (derived from staff.assigned_facility_id — time_off itself has no facility
// column) and the notice period the caregiver gave.
export async function fetchUnavailabilityQueue(statuses) {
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

// Attach staffName + home info + notice period to a set of time_off rows.
async function enrich(rows) {
  const staffIds = Array.from(new Set(rows.map((r) => r.staff_id).filter(Boolean)));
  if (!staffIds.length) {
    return rows.map((r) => decorateNotice({
      ...r, staffName: null, homeId: null, homeName: null,
      contactEmail: '', emailBouncedAt: null, emailReachable: false,
    }));
  }

  // contact_email / email_bounced_at are carried so the queue can show the
  // office, BEFORE they decide, that this caregiver cannot be emailed back —
  // and so lib/unavailabilityNotify.js doesn't have to re-fetch the same row to
  // find that out. Neither field affects what the queue shows or how a decision
  // is made; they only answer "will they actually hear about this?".
  const { data: staff, error: sErr } = await supabase
    .from(readTableFor('staff'))
    .select('id,first_name,last_name,assigned_facility_id,contact_email,email_bounced_at')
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
    const contactEmail = (s?.contact_email || '').trim();
    const emailBouncedAt = s?.email_bounced_at || null;
    return decorateNotice({
      ...r,
      staffName: s ? `${s.first_name || ''} ${s.last_name || ''}`.trim() || null : null,
      homeId: s?.assigned_facility_id || null,
      homeName: fac ? `${fac.home_number ? `H${fac.home_number} ` : ''}${stripHash(fac.name)}`.trim() : null,
      contactEmail,
      emailBouncedAt,
      // An address that Resend has hard-bounced is functionally identical to no
      // address at all — the same test the scheduling board's NO EMAIL rule uses.
      emailReachable: !!contactEmail && !emailBouncedAt,
    });
  });
}

// Add the notice period to a row: how many days ahead the caregiver told us,
// and whether that falls short of the 14-day expectation. Both are DISPLAY
// facts — nothing here filters, blocks or reorders on its own.
//
// The submission date is the Pacific calendar day of requested_at (falling back
// to created_at for office-authored rows), never a UTC ISO slice.
export function decorateNotice(row) {
  const submittedOn = laDateOf(row.requested_at || row.created_at);
  const days = noticeDays(row.starts_on, submittedOn);
  return { ...row, submittedOn, noticeDays: days, shortNotice: isShortNotice(days) };
}

// Acknowledge a submitted notice: we've seen it and we'll staff around it.
// The note is OPTIONAL — an acknowledgement needs no justification.
//
// The `.eq('status', STATUS.SUBMITTED)` makes this a compare-and-swap, so a
// second tab or a double tap can never re-decide an already-handled row.
export async function acknowledgeUnavailability(id, { decidedBy, note }) {
  const { data, error } = await supabase
    .from('time_off')
    .update({
      status: STATUS.ACKNOWLEDGED,
      decided_by: decidedBy || null,
      decided_at: new Date().toISOString(),
      decision_note: note?.trim() ? note.trim() : null,
    })
    .eq('id', id)
    .eq('status', STATUS.SUBMITTED)
    .select()
    .single();
  if (error) throw error;
  return data;
}

// Flag a coverage conflict on a submitted notice. A note is REQUIRED: it is the
// office's explanation of the coverage problem, and it is reproduced verbatim in
// the email the caregiver gets back, so an empty one is rejected here as well as
// in the form.
//
// This function does NOT send that email. The page sends it AFTER this write
// returns (notifyUnavailabilityDecision), so a mail failure can never roll back
// a conflict — by then the compare-and-swap below has already committed.
export async function flagUnavailabilityConflict(id, { decidedBy, note }) {
  const text = note?.trim();
  if (!text) {
    const err = new Error('Explain the coverage conflict — the caregiver sees this.');
    err.code = 'CONFLICT_NOTE_REQUIRED';
    throw err;
  }
  const { data, error } = await supabase
    .from('time_off')
    .update({
      status: STATUS.CONFLICT,
      decided_by: decidedBy || null,
      decided_at: new Date().toISOString(),
      decision_note: text,
    })
    .eq('id', id)
    .eq('status', STATUS.SUBMITTED)
    .select()
    .single();
  if (error) throw error;
  return data;
}

// NOTE: caregivers never write through this module. They have no CRM login and
// never will — the resolve-by-session-email approach shipped in PR #537 could
// never fire. A notice originates from the anonymous caregiver link portal
// (edge function `timesheet-portal`, action 'submit_unavailability'), which
// resolves identity from the link token alone and writes
// requested_via='caregiver_link', created_by=null. This module serves only the
// office-side queue above.
