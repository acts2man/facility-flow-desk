// The Link column on /timesheets answers "did she get it?" — the question the
// Status column cannot, because "Not submitted" reads identically whether the
// link went out last night, went out three days late, or never went out at all.
//
// These cover the two pieces of pure logic behind it: which link row represents
// an assignment (pickLink) and what that row means (linkState).
import { describe, it, expect, vi } from 'vitest';

// These helpers only derive — they never touch the client — but the module
// imports the Supabase-backed client at load time, so stub it out.
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import {
  pickLink, linkState, linkStateText, fmtDayTime, rowsToCsv,
  linkResentText, fmtRelDayTime, isOverEmailed, overEmailedText, OVER_EMAILED_THRESHOLD,
} from '@/lib/timesheetsData';

// Fixed points either side of "now" so the expiry branch is deterministic.
const PAST = new Date(Date.now() - 86400000).toISOString();
const FUTURE = new Date(Date.now() + 86400000).toISOString();

describe('pickLink', () => {
  it('returns null when an assignment has no link rows', () => {
    expect(pickLink([])).toBeNull();
    expect(pickLink(undefined)).toBeNull();
  });

  it('prefers an OPENED link over a revoked stub that was never sent', () => {
    // The production shape that broke first-wins ordering: 121 revoked rows
    // carry a NULL sent_at, and Postgres sorts DESC as NULLS FIRST, so the stub
    // outranked the real link and the row read "Not sent" for a shift the
    // caregiver had demonstrably opened and submitted.
    const stub = { id: 'stub', status: 'revoked', sent_at: null, used_at: null };
    const real = { id: 'real', status: 'used', sent_at: PAST, used_at: PAST };
    expect(pickLink([stub, real]).id).toBe('real');
    expect(pickLink([real, stub]).id).toBe('real');
  });

  it('prefers a SENT link over a never-sent one', () => {
    const never = { id: 'never', status: 'revoked', sent_at: null };
    const sent = { id: 'sent', status: 'issued', sent_at: PAST };
    expect(pickLink([never, sent]).id).toBe('sent');
  });

  it('takes the most recent row within the same tier', () => {
    const older = { id: 'older', status: 'issued', sent_at: '2026-08-01T12:00:00Z' };
    const newer = { id: 'newer', status: 'issued', sent_at: '2026-08-04T12:00:00Z' };
    expect(pickLink([older, newer]).id).toBe('newer');
    expect(pickLink([newer, older]).id).toBe('newer');
  });
});

describe('linkState', () => {
  it('reports Not sent with no link row at all', () => {
    const s = linkState(null);
    expect(s.key).toBe('not_sent');
    expect(s.tone).toBe('danger'); // must catch the eye
    expect(linkStateText(s)).toBe('Not sent');
  });

  it('reports Not sent when the row exists but sent_at is null', () => {
    expect(linkState({ status: 'issued', sent_at: null }).key).toBe('not_sent');
  });

  it('reports Not sent — not Revoked — when a link was revoked before it was sent', () => {
    // The caregiver received nothing, which is the fact the column exists to
    // convey. The revoke itself survives in the tooltip.
    const s = linkState({ status: 'revoked', sent_at: null, valid_until: FUTURE });
    expect(s.key).toBe('not_sent');
    expect(s.revokedBeforeSend).toBe(true);
  });

  it('reports Sent with the send time while the link is still valid', () => {
    const s = linkState({ status: 'issued', sent_at: '2026-07-31T14:47:00Z', valid_until: FUTURE });
    expect(s.key).toBe('sent');
    expect(s.tone).toBe('muted'); // a normal state, not a warning
    expect(s.at).toBe('2026-07-31T14:47:00Z');
  });

  it('reports Opened once used_at is set, even after the link has expired', () => {
    const s = linkState({ status: 'used', sent_at: PAST, used_at: PAST, valid_until: PAST });
    expect(s.key).toBe('opened');
    expect(s.at).toBe(PAST);
  });

  it('lets Opened outrank a later revoke — reaching the portal is proof of receipt', () => {
    expect(linkState({ status: 'revoked', sent_at: PAST, used_at: PAST, valid_until: PAST }).key).toBe('opened');
  });

  it('reports Expired when valid_until has passed and it was never used', () => {
    const s = linkState({ status: 'issued', sent_at: PAST, used_at: null, valid_until: PAST });
    expect(s.key).toBe('expired');
    expect(s.tone).toBe('warn'); // must catch the eye
    expect(s.at).toBe(PAST);
  });

  it('reports Revoked for a sent, unused, unexpired link', () => {
    expect(linkState({ status: 'revoked', sent_at: PAST, used_at: null, valid_until: FUTURE }).key).toBe('revoked');
  });

  it('counts the reminders that actually went out', () => {
    expect(linkState({ sent_at: PAST, reminder1_sent_at: PAST }).reminders).toBe(1);
    expect(linkState({ sent_at: PAST, reminder1_sent_at: PAST, reminder3_sent_at: PAST }).reminders).toBe(2);
    expect(linkState({ sent_at: PAST }).reminders).toBe(0);
  });

  it('flags a reissue', () => {
    expect(linkState({ sent_at: PAST, reissue_of: 'other-id' }).reissued).toBe(true);
    expect(linkState({ sent_at: PAST }).reissued).toBe(false);
  });

  // ── the re-send trace ───────────────────────────────────────────────────────
  // A re-send reuses the SAME token and deliberately never moves sent_at
  // (PR #679), so last_emailed_at running later than sent_at is the ONLY signal
  // that the office re-sent — and without surfacing it the unchanged "Sent …"
  // reads as a re-send that failed. This is the exact five-row case from the
  // brief: sent_at Sep 8, last_emailed_at Sep 10, email_count 2.
  it('detects a re-send when last_emailed_at is meaningfully later than sent_at', () => {
    const s = linkState({
      status: 'issued', sent_at: '2026-09-08T23:00:00Z', valid_until: FUTURE,
      last_emailed_at: '2026-09-10T20:51:00Z', email_count: 2,
    });
    expect(s.resent).toBe(true);
    expect(s.emailCount).toBe(2);
    expect(s.resentAt).toBe('2026-09-10T20:51:00Z');
  });

  it('does NOT read a link sent only once as a re-send', () => {
    // email_count 1, last_emailed_at == sent_at (the backfill shape for a link the
    // office never re-sent). One line, exactly as before this change.
    const s = linkState({
      status: 'issued', sent_at: '2026-09-08T23:00:00Z', valid_until: FUTURE,
      last_emailed_at: '2026-09-08T23:00:00Z', email_count: 1,
    });
    expect(s.resent).toBe(false);
    expect(s.resentAt).toBeNull();
  });

  it('does not fire on a second count that lands within a minute of issuance', () => {
    // A hair of clock skew between minting and the first email must never read as
    // a re-send — the gap has to be meaningful.
    const s = linkState({
      status: 'issued', sent_at: '2026-09-08T23:00:00Z', valid_until: FUTURE,
      last_emailed_at: '2026-09-08T23:00:30Z', email_count: 2,
    });
    expect(s.resent).toBe(false);
  });

  it('carries emailCount 0 and no re-send for a row that predates the columns', () => {
    const s = linkState({ status: 'issued', sent_at: PAST, valid_until: FUTURE });
    expect(s.emailCount).toBe(0);
    expect(s.resent).toBe(false);
  });
});

describe('linkResentText — the Link cell’s second line', () => {
  const resentToday = linkState({
    status: 'issued', sent_at: '2026-09-08T23:00:00Z', valid_until: FUTURE,
    last_emailed_at: '2026-09-10T20:51:00Z', email_count: 2,
  });

  it('reads "Re-sent today 1:51 PM (2x)" when the re-send was today', () => {
    // 2026-09-10 20:51Z === 1:51 PM PDT. `now` pinned to that day so "today" holds.
    const now = Date.parse('2026-09-10T22:00:00Z');
    expect(linkResentText(resentToday, now)).toBe('Re-sent today 1:51 PM (2x)');
  });

  it('carries the date when the re-send was on an earlier day', () => {
    const now = Date.parse('2026-09-12T22:00:00Z');
    expect(linkResentText(resentToday, now)).toBe('Re-sent Sep 10, 1:51 PM (2x)');
  });

  it('is empty for a link that was only ever sent once', () => {
    const once = linkState({ status: 'issued', sent_at: PAST, valid_until: FUTURE, email_count: 1, last_emailed_at: PAST });
    expect(linkResentText(once)).toBe('');
  });
});

describe('fmtRelDayTime', () => {
  it('says "today" for an instant on the current Pacific day', () => {
    const now = Date.parse('2026-09-10T22:00:00Z');
    expect(fmtRelDayTime('2026-09-10T20:51:00Z', now)).toBe('today 1:51 PM');
  });
  it('falls back to the plain day for any other day', () => {
    const now = Date.parse('2026-09-11T22:00:00Z');
    expect(fmtRelDayTime('2026-09-10T20:51:00Z', now)).toBe('Sep 10, 1:51 PM');
  });
  it('is empty for a missing timestamp', () => {
    expect(fmtRelDayTime(null)).toBe('');
  });
});

describe('isOverEmailed / overEmailedText — repeated chasing that is not working', () => {
  const chased = linkState({
    status: 'issued', sent_at: PAST, valid_until: FUTURE,
    last_emailed_at: FUTURE, email_count: 6,
  });

  it('flags a link emailed the threshold number of times with no timecard', () => {
    expect(OVER_EMAILED_THRESHOLD).toBe(4);
    expect(isOverEmailed(chased, false)).toBe(true);
    expect(overEmailedText(chased)).toBe('Emailed 6 times — not working. Call them.');
  });

  it('never flags a link that produced a timecard, however many times it was emailed', () => {
    // A submission exists — the emails did their job; the count is history, not a
    // problem to surface.
    expect(isOverEmailed(chased, true)).toBe(false);
  });

  it('does not flag below the threshold', () => {
    const three = linkState({ status: 'issued', sent_at: PAST, valid_until: FUTURE, email_count: 3, last_emailed_at: FUTURE });
    expect(isOverEmailed(three, false)).toBe(false);
  });

  it('is safe on a null state', () => {
    expect(isOverEmailed(null, false)).toBe(false);
  });
});

describe('fmtDayTime', () => {
  it('renders an exact Pacific day + clock time, never a relative string', () => {
    // Jul 31 2026 07:47 PDT === 14:47 UTC. The exact time is the whole point:
    // it is how a Team Lead sees a Jul 28 shift whose link went out on Jul 31.
    expect(fmtDayTime('2026-07-31T14:47:00Z')).toBe('Jul 31, 7:47 AM');
  });
  it('returns empty string for a missing timestamp', () => {
    expect(fmtDayTime(null)).toBe('');
  });
});

describe('rowsToCsv link columns', () => {
  const row = {
    caregiverName: 'Samantha Keni Makire',
    homeName: 'Love and Serenity II',
    llcName: 'Love and Serenity',
    workDate: '2026-08-06',
    statusLabel: 'Not submitted',
    docNoun: 'Task Completion',
    senderAddress: 'taskcompletion@loveandserenityllc.com',
    tc: null,
    link: { status: 'issued', sent_at: '2026-08-05T23:00:00Z', valid_until: '2026-08-08T13:59:00Z', token: 'SECRET-TOKEN' },
  };
  row.linkState = linkState(row.link);

  it('exports the link state, the sender and the caregiver-facing document name', () => {
    const csv = rowsToCsv([row]);
    expect(csv).toContain('Link');
    expect(csv).toContain('Sent');
    expect(csv).toContain('taskcompletion@loveandserenityllc.com');
    expect(csv).toContain('Task Completion');
  });

  it('NEVER exports the token or a portal URL — that token is the caregiver identity', () => {
    const csv = rowsToCsv([row]);
    expect(csv).not.toContain('SECRET-TOKEN');
    expect(csv).not.toMatch(/\/t\//);
  });

  it('leaves the link columns blank when the loader never queried timesheet_link', () => {
    // linkState null means UNKNOWN. It must not export a false "Not sent".
    const csv = rowsToCsv([{ ...row, link: null, linkState: null }]);
    expect(csv).not.toContain('Not sent');
  });

  it('exports the re-send trace — the last re-send time and the total emailed count', () => {
    const resent = {
      ...row,
      link: {
        status: 'issued', sent_at: '2026-09-08T23:00:00Z', valid_until: FUTURE,
        last_emailed_at: '2026-09-10T20:51:00Z', email_count: 2, token: 'SECRET-TOKEN',
      },
    };
    resent.linkState = linkState(resent.link);
    const csv = rowsToCsv([resent]);
    expect(csv).toContain('Re-sent');       // the header
    expect(csv).toContain('Sep 10, 1:51 PM'); // the last re-send time
  });
});
