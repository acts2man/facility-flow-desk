import { describe, it, expect } from 'vitest';
import {
  decideIssue,
  isLiveLink,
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
