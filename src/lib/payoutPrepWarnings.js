// ============================================================================
// Payout-prep warnings — two report-only lists for the payroll tier, shown
// before payout day (Payout Runs, Payout Preview, Contractor Pay & Time).
//
//   1. No pay rate   public.get_missing_pay_rates()
//      Everyone with a timecard (pending / approved / paid) or a board day in
//      the window at a home where the ONE rate definition,
//      public.payout_rate_at_home(), resolves to nothing: no rate for that
//      home and no default rate. Lookup order lives in that function only.
//   2. Overlapping timecards   public.get_timecard_overlaps()
//      The same person with two timecards (approved / pending / paid, not time
//      off) at DIFFERENT homes whose clock-in/clock-out ranges overlap.
//
// Both functions are payroll tier only (can_run_payout) and return zero rows
// for anyone else. Neither changes anything; nothing here writes.
//
// The window is public.payout_prep_window(): from the earliest pay period that
// has not reached its pay day (or the current period, if earlier) through the
// end of the next one. Every row carries window_start / window_end.
// ============================================================================
import { supabase } from '@/lib/supabaseClient';

export async function getMissingPayRates() {
  const { data, error } = await supabase.rpc('get_missing_pay_rates');
  if (error) throw error;
  return data || [];
}

export async function getTimecardOverlaps() {
  const { data, error } = await supabase.rpc('get_timecard_overlaps');
  if (error) throw error;
  return data || [];
}

// "2026-10-17" -> "10/17/2026". Never parsed into a Date: a bare ISO date is
// UTC midnight, which renders as the day before in Pacific time.
export function fmtDay(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return m && d ? `${Number(m)}/${Number(d)}/${y}` : String(iso);
}

// "2026-10-17T14:00:00+00:00" -> "10/17 7:00 AM" (Pacific).
export function fmtClock(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).replace(',', '');
}

// The link that opens one timecard on /timesheets: the page selects the pay
// period containing `date` and opens that card's preview.
export function timecardHref({ timecardId, date, worker }) {
  const p = new URLSearchParams();
  if (timecardId) p.set('timecard', timecardId);
  if (date) p.set('date', String(date).slice(0, 10));
  if (worker) p.set('caregiver', worker);
  return `/timesheets?${p.toString()}`;
}

// The staff profile, with the edit form open so the rate can be set at once.
export function setRateHref(staffId) {
  return `/staff/${staffId}?edit=pay`;
}

export function windowLabel(rows) {
  const r = (rows || []).find((x) => x?.window_start && x?.window_end);
  return r ? `${fmtDay(r.window_start)} – ${fmtDay(r.window_end)}` : null;
}
