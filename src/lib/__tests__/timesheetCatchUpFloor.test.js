import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  catchUpFloor,
  ptMidnightUtcIso,
  todayPT,
} from '../../../supabase/functions/_shared/timesheetLinkGuards.ts';

// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// The catch-up pass in issue-timesheet-links used to sweep only shifts starting
// between NOW and now + 15h. A shift added to the schedule AFTER its start time
// had already passed was invisible to it forever: the caregiver got no link, could
// never submit, and sat on /timesheets as a permanent phantom "missing timesheet".
// Five such shifts in the 08/08–08/21 period had to be found and repaired by hand.
//
// The floor is now the START of the OPEN pay period containing today. These tests
// pin the two things that make that safe: the Pacific-to-UTC conversion (Deno runs
// in UTC; period_start is a Pacific calendar date), and the fallback to `now` when
// there is no open period to bound the sweep.

const NOW_ISO = '2026-08-13T15:30:00.000Z';

describe('ptMidnightUtcIso — Pacific midnight, expressed in UTC', () => {
  it('resolves a PDT date to 07:00Z, less the one-hour DST margin', () => {
    // 2026-08-08 is deep in PDT (UTC-7): midnight PT = 07:00Z, margin → 06:00Z.
    expect(ptMidnightUtcIso('2026-08-08')).toBe('2026-08-08T06:00:00.000Z');
  });

  it('resolves a PST date to 08:00Z, less the one-hour DST margin', () => {
    // 2026-01-09 is deep in PST (UTC-8): midnight PT = 08:00Z, margin → 07:00Z.
    expect(ptMidnightUtcIso('2026-01-09')).toBe('2026-01-09T07:00:00.000Z');
  });

  it('never lands AFTER true Pacific midnight, on any date of the year', () => {
    // An early floor is harmless — every swept shift is re-gated by its own
    // service_date against pay_period. A LATE floor silently drops a shift, which
    // is the exact failure this change exists to end. The DST switch days are the
    // only ones where the offset probe can disagree with midnight, so walk a whole
    // year and assert the invariant directly rather than special-casing them.
    // Built from UTC parts, never from an ISO slice — the repo's ESLint rule bans
    // `.toISOString().slice(0, 10)` outright, and this is a calendar date.
    const pad = (n) => String(n).padStart(2, '0');
    for (let d = new Date(Date.UTC(2026, 0, 1)); d.getUTCFullYear() === 2026; d.setUTCDate(d.getUTCDate() + 1)) {
      const ymd = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
      const floor = Date.parse(ptMidnightUtcIso(ymd));
      // True Pacific midnight is 07:00Z (PDT) or 08:00Z (PST); the earlier of the
      // two is the tightest bound the floor must never exceed.
      const earliestTrueMidnight = Date.parse(`${ymd}T07:00:00Z`);
      expect(floor).toBeLessThanOrEqual(earliestTrueMidnight);
      // ...and it must not run away backwards either — at most two hours early.
      expect(floor).toBeGreaterThanOrEqual(Date.parse(`${ymd}T05:00:00Z`));
    }
  });
});

describe('todayPT — the Pacific calendar date, not the UTC one', () => {
  it('is still "yesterday" in Pacific at 00:30 UTC', () => {
    // 2026-08-14T00:30Z is 2026-08-13 17:30 PDT. A UTC slice would say the 14th
    // and look up the wrong pay period at every month and year boundary.
    expect(todayPT(new Date('2026-08-14T00:30:00Z'))).toBe('2026-08-13');
  });

  it('agrees with UTC once Pacific has caught up', () => {
    expect(todayPT(new Date('2026-08-13T15:30:00Z'))).toBe('2026-08-13');
  });
});

describe('catchUpFloor — how far back the sweep looks', () => {
  const openPeriod = { period_start: '2026-08-08', period_end: '2026-08-21', status: 'open' };

  it('starts at the open period, so a shift whose start already passed is swept', () => {
    const f = catchUpFloor(openPeriod, NOW_ISO);
    expect(f.source).toBe('open_period_start');
    expect(f.period).toEqual({ period_start: '2026-08-08', period_end: '2026-08-21' });
    // The whole point: the floor is BEFORE now, so back-dated shifts are visible.
    expect(Date.parse(f.floorIso)).toBeLessThan(Date.parse(NOW_ISO));
    expect(f.floorIso).toBe('2026-08-08T06:00:00.000Z');
  });

  it('reads the period length from the row rather than assuming 14 days', () => {
    const weekly = catchUpFloor(
      { period_start: '2026-08-15', period_end: '2026-08-21', status: 'open' },
      NOW_ISO,
    );
    expect(weekly.floorIso).toBe('2026-08-15T06:00:00.000Z');
  });

  it('falls back to now when the period containing today is LOCKED', () => {
    const f = catchUpFloor({ ...openPeriod, status: 'locked' }, NOW_ISO);
    expect(f.source).toBe('now');
    expect(f.floorIso).toBe(NOW_ISO);
    expect(f.period).toBeNull();
  });

  it('falls back to now when there is no period at all', () => {
    for (const row of [null, undefined, {}, { period_start: '2026-08-08' }]) {
      const f = catchUpFloor(row, NOW_ISO);
      expect(f.source).toBe('now');
      expect(f.floorIso).toBe(NOW_ISO);
      expect(f.period).toBeNull();
    }
  });

  it('treats a null status as open, matching the per-shift pay-period gate', () => {
    // The gate in the edge function reads `(pp.status ?? "open") !== "open"`.
    // These two must not disagree, or the sweep would look at rows the gate then
    // rejects (or worse, the reverse).
    const f = catchUpFloor({ ...openPeriod, status: null }, NOW_ISO);
    expect(f.source).toBe('open_period_start');
  });
});

// ── SOURCE-LEVEL REGRESSION GUARD ───────────────────────────────────────────
// The floor arithmetic being right is worth nothing if the edge function stops
// calling it. This reads the actual source and fails if PASS 2 goes back to the
// `now` floor, or if the guards that make a widened floor safe are removed.
const here = path.dirname(fileURLToPath(import.meta.url));
const ISSUER_SRC = path.resolve(here, '../../../supabase/functions/issue-timesheet-links/index.ts');
// Assert against CODE, not commentary. This file documents the old `now` floor at
// length, so a naive substring search over the raw source would find the very thing
// the change removed. Whole-line comments are dropped; inline trailing comments are
// left alone because none of the patterns below can appear in one.
const src = fs.readFileSync(ISSUER_SRC, 'utf8')
  .split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join('\n');

describe('issue-timesheet-links source — the catch-up sweep stays wired up', () => {
  it('bounds the catch-up query by the computed floor, not by now', () => {
    expect(src).toContain('.gte("shift_start", catchUpFloorIso)');
    expect(src).not.toContain('.gte("shift_start", nowIso)');
  });

  it('leaves PASS 1 on its original lo/hi window', () => {
    expect(src).toContain('q = q.gte("shift_start", lo).lte("shift_start", hi)');
  });

  it('keeps the catch-up upper bound at now + windowHours', () => {
    expect(src).toContain('const catchUpHi = target.toISOString()');
    expect(src).toContain('.lte("shift_start", catchUpHi)');
  });

  it('keeps the open-pay-period gate — a widened floor without it re-opens locked periods', () => {
    expect(src).toContain('if (isCatchUp || isTargeted)');
    expect(src).toContain('skip("period_closed")');
  });

  it('still runs every per-shift guard the widened floor relies on', () => {
    for (const guard of [
      'decideIssue(priorLinks',
      'skip("already_submitted")',
      'skip("no_email"',
      'skip("email_bouncing"',
      'skip("domain_not_verified"',
      'skip("not_a_care_home")',
    ]) {
      expect(src).toContain(guard);
    }
  });

  it('tags catch-up rows so they stay auditable, and counts the back-dated ones', () => {
    expect(src).toContain('reason: "catch_up"');
    expect(src).toContain('catch_up_back_dated_sent');
    expect(src).toContain('catch_up_back_dated_considered');
  });

  it('caps catch-up sends per run so a first sweep cannot burst past Resend', () => {
    expect(src).toMatch(/const CATCH_UP_SEND_CAP = \d+;/);
    expect(src).toContain('skip("catch_up_cap_reached"');
    // The pacing that keeps the burst under Resend's 10 req/s must survive too.
    expect(src).toContain('await sleep(SEND_SPACING_MS)');
  });

  it('leaves the requested grace alone — the DB trigger owns the real valid_until', () => {
    // enforce_timesheet_link_grace(), a BEFORE INSERT trigger, overwrites
    // valid_until with the LATER of shift_end + 24h and the open period's lock_at.
    // That is what makes a back-dated link usable instead of born-expired, and it
    // is why this function must keep asking for the plain shift_end + 24h and
    // nothing cleverer.
    expect(src).toContain('const GRACE_MINUTES_AFTER_SHIFT_END = 24 * 60;');
    expect(src).toContain(
      'const validUntil = new Date(new Date(s.shift_end).getTime() + GRACE_MINUTES_AFTER_SHIFT_END * 60_000).toISOString();',
    );
    // No lock_at arithmetic on this side of the boundary.
    expect(src).not.toContain('lock_at');
  });
});
