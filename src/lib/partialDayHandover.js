// ============================================================================
// Partial day / handover — pure helpers (no Supabase import, unit-testable).
//
// THE SITUATION THIS EXISTS FOR
// Two caregivers split ONE day at ONE home. Sat Aug 1 2026, Home 10: Merelisoni
// worked 7:00 AM–5:00 PM; Gabriela was brought in urgently at 5:00 PM and covered
// 5:00 PM–6:59 AM. Both rows carried the standard live-in window, so the board
// showed BOTH as full 7:00 AM–6:59 AM shifts and both timesheets would have
// prefilled a full 24 hours — two people on paper for the same hours, wrong in an
// audit and wrong on the document each of them signs. It was fixed by hand in SQL.
// This module is the arithmetic behind doing it from the UI instead.
//
// NOT the split-shift feature. That one is ONE caregiver across TWO homes and
// explicitly refuses this case ("A split needs the caregiver scheduled at two
// homes on this day"). Different problem, untouched by this file.
//
// PAY IS NOT AFFECTED — ANYWHERE IN THIS FEATURE. Both caregivers receive a FULL
// DAY at their flat daily rate however the hours divide. Nothing here reads or
// writes pay_days, a rate, or the disbursement calc. This changes the RECORD.
//
// TIME MODEL. A live-in day is a WINDOW, not a clock: it starts at the day's
// normal start (07:00 Pacific on service_date) and ends at the day's normal end
// (06:59 Pacific the NEXT day) — 1439 minutes. Everything here is expressed as
// minutes RELATIVE TO THE DAY START, so "5:00 PM" is offset 600 and "3:00 AM" is
// offset 1200, and no comparison ever has to special-case the midnight wrap.
// Wall-clock strings are only reconstituted at the edges (for display and for the
// `time` break columns); the caller turns relative offsets into real instants via
// Pacific wall-clock math, so a handover across a DST boundary stays correct.
// ============================================================================

// The audit marker. Both assignments' notes carry this prefix so the reason a
// day was divided is readable straight off the record — that is the whole point
// of the feature, not a nicety.
export const HANDOVER_NOTE_PREFIX = 'PARTIAL DAY / HANDOVER';

// One break is one hour, matching the auto-stagger windows the DB trigger writes.
export const BREAK_MINUTES = 60;
// Roughly one break per 4 hours on the clock, capped by the home's own
// break_count. 10 hours → 2 breaks; a ~14-hour night → 3. (This is the same
// shape the office arrived at by hand on Aug 1.)
export const HOURS_PER_BREAK = 4;

const MINUTES_PER_DAY = 1440;

// 'HH:MM' | 'HH:MM:SS' → minutes since midnight, or null when unparseable.
export function hmToMinutes(hhmm) {
  const parts = String(hhmm ?? '').split(':');
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

// Minutes since midnight → 'HH:MM', wrapping past midnight (1500 → '01:00').
export function minutesToHm(min) {
  const v = ((Math.round(min) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
}

// 'HH:MM' → compact 12-hour "5:00 PM" (the form the office and the note use).
export function fmt12(hhmm) {
  const min = hmToMinutes(hhmm);
  if (min == null) return '';
  const h = Math.floor((((min % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY) / 60);
  const m = ((min % 60) + 60) % 60;
  const ampm = h < 12 ? 'AM' : 'PM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, '0')} ${ampm}`;
}

// Minutes from `startHM` forward to `hhmm`, wrapping past midnight. Always
// 0..1439, so 07:00 → 17:00 is 600 and 07:00 → 03:00 is 1200.
export function relativeMinutes(startHM, hhmm) {
  const s = hmToMinutes(startHM);
  const t = hmToMinutes(hhmm);
  if (s == null || t == null) return null;
  return ((t - s) % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

// The length of the day window in minutes. A window whose end equals its start
// is a FULL day (1440), never zero — 07:00 → 07:00 means 24 hours on the clock.
export function windowSpan(startHM, endHM) {
  const rel = relativeMinutes(startHM, endHM);
  if (rel == null) return null;
  return rel === 0 ? MINUTES_PER_DAY : rel;
}

// ── The note ────────────────────────────────────────────────────────────────

// "PARTIAL DAY / HANDOVER at 5:00 PM — brought in urgently, nobody else free".
export function handoverNoteLine(handoverHM, reason) {
  const at = fmt12(handoverHM);
  const why = String(reason || '').trim();
  return `${HANDOVER_NOTE_PREFIX}${at ? ` at ${at}` : ''}${why ? ` — ${why}` : ''}`;
}

// True when a note already carries the handover marker.
export function isHandoverNote(note) {
  return String(note || '').trimStart().startsWith(HANDOVER_NOTE_PREFIX);
}

// Drop any previous handover line, keeping every other line of the note intact.
// Re-running the action must not stack four handover lines on one record.
export function stripHandoverNote(note) {
  return String(note || '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith(HANDOVER_NOTE_PREFIX))
    .join('\n')
    .trim();
}

// The new note: the handover line first (it is the headline), then whatever the
// row already said. Returns a trimmed string, never null — callers writing a
// cleared note should pass through null themselves.
export function applyHandoverNote(existingNote, handoverHM, reason) {
  const rest = stripHandoverNote(existingNote);
  const line = handoverNoteLine(handoverHM, reason);
  return rest ? `${line}\n${rest}` : line;
}

// ── Break proposals ─────────────────────────────────────────────────────────

// How many one-hour breaks belong in a window of `spanMinutes`, capped by the
// home's configured break_count. Never more than the window can physically hold.
export function breakCountForSpan(spanMinutes, maxBreaks = 3) {
  if (!Number.isFinite(spanMinutes) || spanMinutes <= 0) return 0;
  const byLength = Math.floor(spanMinutes / (HOURS_PER_BREAK * 60));
  const byRoom = Math.floor(spanMinutes / BREAK_MINUTES) - 1; // always leave working time
  return Math.max(0, Math.min(maxBreaks, byLength, byRoom));
}

// Evenly spaced one-hour breaks INSIDE [startHM, endHM], snapped to the half
// hour, returned as [{ start:'HH:MM', end:'HH:MM' }, …] in wall-clock terms.
// A caregiver working 5 PM–7 AM gets night breaks; nobody is ever shown a 9:00 AM
// break for hours they did not work — that is the bug this replaces.
export function proposeBreaks(startHM, endHM, maxBreaks = 3) {
  const span = windowSpan(startHM, endHM);
  if (span == null) return [];
  const n = breakCountForSpan(span, maxBreaks);
  if (n <= 0) return [];
  const base = hmToMinutes(startHM);
  const out = [];
  for (let i = 1; i <= n; i++) {
    // Centre each break on its even slice of the window, then pull back half an
    // hour so the hour sits around that point rather than starting on it.
    const raw = (span * i) / (n + 1) - BREAK_MINUTES / 2;
    const snapped = Math.round(raw / 30) * 30;
    const offset = Math.max(0, Math.min(snapped, span - BREAK_MINUTES));
    out.push({ start: minutesToHm(base + offset), end: minutesToHm(base + offset + BREAK_MINUTES) });
  }
  return out;
}

// ── Validation ──────────────────────────────────────────────────────────────

// The handover must land strictly inside the day — a handover at the very start
// or the very end is not a handover, it is one person working the whole day.
// Returns null when fine, otherwise a plain-English message for the UI.
export function validateHandoverTime(handoverHM, dayStartHM, dayEndHM) {
  const rel = relativeMinutes(dayStartHM, handoverHM);
  if (rel == null) return 'Enter the time the handover happened.';
  const span = windowSpan(dayStartHM, dayEndHM);
  if (span == null) return 'This day has no usable start and end time.';
  if (rel === 0) {
    return `A handover at ${fmt12(handoverHM)} is the start of the day — the second caregiver would work the whole shift. Pick a time after ${fmt12(dayStartHM)}.`;
  }
  if (rel >= span) {
    return `A handover at ${fmt12(handoverHM)} is at or after the end of the day (${fmt12(dayEndHM)}) — the first caregiver would work the whole shift.`;
  }
  return null;
}

// Every break must sit fully inside the caregiver's ACTUAL hours and must not
// overlap another of their own breaks. Returns null when fine, else a message.
export function validateBreaks(breaks, startHM, endHM) {
  const span = windowSpan(startHM, endHM);
  if (span == null) return 'This shift has no usable start and end time.';
  const spans = [];
  for (const b of breaks || []) {
    if (!b || (!b.start && !b.end)) continue; // an empty row just means "no break"
    if (!b.start || !b.end) return 'Each break needs both a start and an end time.';
    const s = relativeMinutes(startHM, b.start);
    const rawEnd = relativeMinutes(startHM, b.end);
    if (s == null || rawEnd == null) return 'Check the break times — one of them could not be read.';
    const e = rawEnd === 0 ? span : rawEnd; // an end exactly on the day boundary
    if (e <= s) return `Break ${fmt12(b.start)}–${fmt12(b.end)} ends before it starts.`;
    if (e > span) {
      return `Break ${fmt12(b.start)}–${fmt12(b.end)} runs past the end of this caregiver's hours (${fmt12(startHM)}–${fmt12(endHM)}).`;
    }
    spans.push({ s, e, label: `${fmt12(b.start)}–${fmt12(b.end)}` });
  }
  spans.sort((a, b) => a.s - b.s);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].s < spans[i - 1].e) {
      return `Breaks ${spans[i - 1].label} and ${spans[i].label} overlap each other.`;
    }
  }
  return null;
}

// ── The plan ────────────────────────────────────────────────────────────────

/**
 * Turn "the handover happened at 5:00 PM" into the two caregivers' actual hours.
 *
 *   first  → dayStart .. handover      (7:00 AM – 5:00 PM)
 *   second → handover .. dayEnd        (5:00 PM – 6:59 AM next day)
 *
 * Offsets are relative to the day start, so the caller can build real instants
 * with Pacific wall-clock arithmetic (DST-safe) rather than adding raw hours.
 *
 * @returns {{ first, second }} each { startHM, endHM, startOffset, endOffset,
 *          spanMinutes, label } — or null when the inputs cannot make a handover.
 */
export function handoverPlan({ dayStartHM, dayEndHM, handoverHM, maxBreaks = 3 }) {
  if (validateHandoverTime(handoverHM, dayStartHM, dayEndHM)) return null;
  const span = windowSpan(dayStartHM, dayEndHM);
  const cut = relativeMinutes(dayStartHM, handoverHM);
  const leg = (startHM, endHM, startOffset, endOffset) => ({
    startHM,
    endHM,
    startOffset,
    endOffset,
    spanMinutes: endOffset - startOffset,
    label: `${fmt12(startHM)}–${fmt12(endHM)}`,
    breaks: proposeBreaks(startHM, endHM, maxBreaks),
  });
  return {
    first: leg(dayStartHM, handoverHM, 0, cut),
    second: leg(handoverHM, dayEndHM, cut, span),
  };
}
