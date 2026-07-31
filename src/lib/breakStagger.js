// ============================================================================
// Break-stagger pure helpers (no Supabase import — safe to unit test).
//
// Breaks are auto-staggered by a Postgres trigger off each caregiver's slot. A
// scheduler may PIN one person's breaks with a reason; the collision check here
// is the compliance guardrail that keeps a 1-3 caregiver home from being left
// unattended on paper by a hand-set window.
// ============================================================================

// "HH:MM" | "HH:MM:SS" | null -> minutes since midnight, or null.
export function breakMinutes(t) {
  if (!t) return null;
  const [h, m] = String(t).split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

// The (start,end) break windows on an assignment row as [[startMin,endMin],…],
// dropping empty/half pairs.
export function rowBreakIntervals(row) {
  return [
    [row.break_1_start, row.break_1_end],
    [row.break_2_start, row.break_2_end],
    [row.break_3_start, row.break_3_end],
  ]
    .map(([s, e]) => [breakMinutes(s), breakMinutes(e)])
    .filter(([s, e]) => s != null && e != null && e > s);
}

// COLLISION CHECK. Given the caregiver's proposed break windows (array of
// { start, end } as 'HH:MM') and the OTHER assignment rows on the same home-day,
// return the overlaps as
//   [{ name, window: 'H:MM–H:MM', otherWindow: 'H:MM–H:MM' }, …].
// Two windows overlap when one starts before the other ends (half-open, so
// touching endpoints do NOT collide). The caller BLOCKS the save on any overlap
// at a 1-3 caregiver home-day, and only WARNS at 4+ (sharing is permitted there
// because coverage still holds).
export function breakCollisions(proposed, otherRows, staffById = {}) {
  const fmt = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
  const mine = (proposed || [])
    .map((w) => [breakMinutes(w.start), breakMinutes(w.end)])
    .filter(([s, e]) => s != null && e != null && e > s);
  const hits = [];
  (otherRows || []).forEach((r) => {
    const name = (r.staff_id && staffById[r.staff_id]?.name) || r.source_name || 'another caregiver';
    rowBreakIntervals(r).forEach(([os, oe]) => {
      mine.forEach(([ms, me]) => {
        if (ms < oe && os < me) hits.push({ name, window: `${fmt(ms)}–${fmt(me)}`, otherWindow: `${fmt(os)}–${fmt(oe)}` });
      });
    });
  });
  return hits;
}
