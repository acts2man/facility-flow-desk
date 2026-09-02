import { describe, it, expect } from 'vitest';
import {
  decideIssue,
  isLiveLink,
  isUsableLink,
  isFailedSend,
  isDeliberateRevoke,
  MAX_LINKS_PER_SHIFT,
} from '../../../supabase/functions/_shared/timesheetLinkGuards.ts';

// The run-away this guards against, in the shape production actually stored it:
// between 2026-08-05 16:00 and 2026-08-10 08:24 eight shifts accumulated 16–17
// timesheet_link rows each, every one status='revoked' with sent_at NULL.
const failedSend = () => ({ status: 'revoked', sent_at: null });
const deliberateRevoke = () => ({ status: 'revoked', sent_at: '2026-08-06T23:00:00Z' });
const issuedAndSent = () => ({ status: 'issued', sent_at: '2026-08-06T23:00:00Z' });
const issuedNeverSent = () => ({ status: 'issued', sent_at: null });

const AUTO = { automatic: true };   // the unattended hourly sweep
const HUMAN = { automatic: false }; // targeted { assignment_id } / only_shift_ids

// ── THE LAPSED-LINK CLOCK ───────────────────────────────────────────────────
// Every date below is fixed and passed in, never read off the wall clock, so
// these assertions mean the same thing on 2026-09-05 as they do in 2027.
const NOW = '2026-09-06T15:00:00Z'; // just after the 2026-09-06 06:59 PT lock_at
const LAPSED = '2026-09-06T13:59:00Z'; // valid_until already past at NOW
const FUTURE = '2026-09-20T13:59:00Z'; // valid_until still ahead at NOW

const autoAt = (nowIso) => ({ automatic: true, nowIso });
const humanAt = (nowIso) => ({ automatic: false, nowIso });

// The 114 rows the whole change is about: status 'issued', successfully sent,
// and dead because valid_until passed when the period's lock_at did.
const lapsedIssued = () => ({ status: 'issued', sent_at: '2026-09-01T14:00:00Z', valid_until: LAPSED });
const futureIssued = () => ({ status: 'issued', sent_at: '2026-09-01T14:00:00Z', valid_until: FUTURE });
const lapsedUsed = () => ({ status: 'used', sent_at: '2026-09-01T14:00:00Z', valid_until: LAPSED });

describe('row classification', () => {
  it('reads a revoked row with no sent_at as a failed send', () => {
    expect(isFailedSend(failedSend())).toBe(true);
    expect(isDeliberateRevoke(failedSend())).toBe(false);
  });

  it('reads a revoked row that WAS sent as a deliberate revoke', () => {
    expect(isDeliberateRevoke(deliberateRevoke())).toBe(true);
    expect(isFailedSend(deliberateRevoke())).toBe(false);
  });

  it('counts issued/used/expired as live and revoked as not', () => {
    expect(isLiveLink({ status: 'issued' })).toBe(true);
    expect(isLiveLink({ status: 'used' })).toBe(true);
    expect(isLiveLink({ status: 'expired' })).toBe(true);
    expect(isLiveLink({ status: 'revoked' })).toBe(false);
  });
});

describe('BUILD 2 — the existence check is honest about sent_at', () => {
  it('blocks on an issued row that was never sent', () => {
    // The old check passed this (status was in the IN list) but the bug report
    // predicted a sent_at filter, which would have let it through. Pin it.
    const d = decideIssue([issuedNeverSent()], AUTO);
    expect(d.ok).toBe(false);
    expect(d.reason).toBe('link_exists');
    expect(d.extra.sent).toBe(false);
  });

  it('blocks on an expired row, which the old check ignored entirely', () => {
    expect(decideIssue([{ status: 'expired', sent_at: null }], AUTO).reason).toBe('link_exists');
  });

  it('blocks a live row on the human paths too — this guard is universal', () => {
    expect(decideIssue([issuedAndSent()], HUMAN).reason).toBe('link_exists');
  });

  it('issues when the shift has no rows at all', () => {
    expect(decideIssue([], AUTO)).toEqual({ ok: true });
    expect(decideIssue(null, AUTO)).toEqual({ ok: true });
    expect(decideIssue(undefined, HUMAN)).toEqual({ ok: true });
  });
});

describe('BUILD 1/2 — a failed send is not retried into a loop', () => {
  it('stops the unattended sweep after ONE failed send', () => {
    const d = decideIssue([failedSend()], AUTO);
    expect(d.ok).toBe(false);
    expect(d.reason).toBe('send_previously_failed');
    expect(d.extra.failed_attempts).toBe(1);
  });

  it('would have stopped the real run-away at row 1 instead of row 17', () => {
    // Replay the actual incident hour by hour: each run inserts a row only if
    // the guard lets it. The old behaviour inserted every time.
    const rows = [];
    for (let hour = 0; hour < 20; hour++) {
      if (!decideIssue(rows, AUTO).ok) break;
      rows.push(failedSend()); // the send fails again
    }
    expect(rows.length).toBe(1);
  });

  it('still lets a HUMAN re-send a shift whose automatic send failed', () => {
    // This is the load-bearing case: the 08/10 recovery was a targeted send
    // against shifts that already carried sixteen failed rows.
    expect(decideIssue([failedSend()], HUMAN)).toEqual({ ok: true });
    expect(decideIssue(Array.from({ length: 16 }, failedSend), HUMAN)).toEqual({ ok: true });
  });

  it('lets a deliberate revoke be replaced by a fresh link, as it always could', () => {
    expect(decideIssue([deliberateRevoke()], AUTO)).toEqual({ ok: true });
    expect(decideIssue([deliberateRevoke()], HUMAN)).toEqual({ ok: true });
  });
});

describe('BUILD 3 — the hard ceiling', () => {
  it('skips a shift that already carries the ceiling in rows of any status', () => {
    const rows = [deliberateRevoke(), deliberateRevoke(), deliberateRevoke()];
    const d = decideIssue(rows, AUTO);
    expect(d.ok).toBe(false);
    expect(d.reason).toBe('link_ceiling_reached');
    expect(d.extra.existing_rows).toBe(3);
    expect(d.extra.ceiling).toBe(MAX_LINKS_PER_SHIFT);
  });

  it('lets two rows through and stops at the third', () => {
    expect(decideIssue([deliberateRevoke(), deliberateRevoke()], AUTO)).toEqual({ ok: true });
  });

  it('reports the ceiling ahead of the failed-send reason on a deep loop', () => {
    // 16 failed rows trip both guards; the operator needs to see the loop.
    expect(decideIssue(Array.from({ length: 16 }, failedSend), AUTO).reason)
      .toBe('link_ceiling_reached');
  });

  it('never fences off the human recovery path', () => {
    // A ceiling on the targeted send would have blocked the only call that
    // delivered the 08/06–08/07 shifts.
    const rows = Array.from({ length: 17 }, failedSend);
    expect(decideIssue(rows, HUMAN)).toEqual({ ok: true });
  });
});


describe('isUsableLink — status AND the clock', () => {
  it('reads a lapsed issued row as unusable and a future-dated one as usable', () => {
    expect(isUsableLink(lapsedIssued(), NOW)).toBe(false);
    expect(isUsableLink(futureIssued(), NOW)).toBe(true);
  });

  it('keeps a used row usable however old it is', () => {
    // A submission happened. The already_submitted guard downstream owns this
    // case; answering "unusable" here would hand a second link to somebody who
    // has already submitted.
    expect(isUsableLink(lapsedUsed(), NOW)).toBe(true);
  });

  it('treats a null or absent valid_until as usable — today\'s behaviour', () => {
    expect(isUsableLink({ status: 'issued', valid_until: null }, NOW)).toBe(true);
    expect(isUsableLink({ status: 'issued' }, NOW)).toBe(true);
  });

  it('never unblocks on a date it could not parse', () => {
    expect(isUsableLink({ status: 'issued', valid_until: 'not-a-date' }, NOW)).toBe(true);
    expect(isUsableLink(futureIssued(), 'not-a-date')).toBe(true);
  });

  it('is false for every status isLiveLink would accept but a caregiver cannot use', () => {
    // 'expired' is live (it was minted) but not usable. Nothing in production
    // ever sets it — this pins the predicate, not the data.
    expect(isUsableLink({ status: 'expired', valid_until: FUTURE }, NOW)).toBe(false);
    expect(isUsableLink({ status: 'revoked', valid_until: FUTURE }, NOW)).toBe(false);
    expect(isUsableLink(null, NOW)).toBe(false);
  });
});

describe('a dead link must stop blocking its own replacement', () => {
  it('BLOCKS the automatic sweep on a lapsed issued row', () => {
    // The load-bearing half. A not-live row is what let the hourly issuer mint
    // 122 duplicates in August; "the link died" is never a reason for an
    // unattended job to silently mint another.
    const d = decideIssue([lapsedIssued()], autoAt(NOW));
    expect(d.ok).toBe(false);
    expect(d.reason).toBe('link_exists');
  });

  it('LETS A HUMAN-NAMED SEND THROUGH on that same lapsed row', () => {
    // The bug: the office presses Resend for a caregiver whose link is dead and
    // is told "A link was already issued for this shift."
    expect(decideIssue([lapsedIssued()], humanAt(NOW))).toEqual({ ok: true });
  });

  it('blocks BOTH paths on a future-dated issued row', () => {
    // Still alive: the caregiver holds a working link and a second one would be
    // a duplicate, whoever asked for it.
    expect(decideIssue([futureIssued()], autoAt(NOW)).reason).toBe('link_exists');
    expect(decideIssue([futureIssued()], humanAt(NOW)).reason).toBe('link_exists');
  });

  it('blocks BOTH paths on a used row regardless of date', () => {
    expect(decideIssue([lapsedUsed()], autoAt(NOW)).reason).toBe('link_exists');
    expect(decideIssue([lapsedUsed()], humanAt(NOW)).reason).toBe('link_exists');
  });

  it('leaves a null valid_until behaving exactly as it does today', () => {
    const nullUntil = [{ status: 'issued', sent_at: '2026-09-01T14:00:00Z', valid_until: null }];
    expect(decideIssue(nullUntil, autoAt(NOW)).reason).toBe('link_exists');
    expect(decideIssue(nullUntil, humanAt(NOW)).reason).toBe('link_exists');
  });

  it('falls back to isLiveLink when no clock is supplied', () => {
    // A caller with no opinion about the clock gets today's behaviour, never a
    // surprise unblock from a forgotten argument.
    expect(decideIssue([lapsedIssued()], HUMAN).reason).toBe('link_exists');
  });

  it('still applies the ceiling and failed-send guards to the sweep only', () => {
    // Guards 2 and 3 are untouched by the split. A lapsed row that no longer
    // blocks the human path must not let the sweep past the other two either.
    const rows = [lapsedIssued(), failedSend(), failedSend()];
    expect(decideIssue(rows, autoAt(NOW)).reason).toBe('link_exists');
    expect(decideIssue([failedSend(), failedSend(), failedSend()], autoAt(NOW)).reason)
      .toBe('link_ceiling_reached');
    expect(decideIssue([failedSend()], autoAt(NOW)).reason).toBe('send_previously_failed');
    expect(decideIssue([failedSend()], humanAt(NOW))).toEqual({ ok: true });
  });
});
