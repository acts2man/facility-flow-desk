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

import { pickLink, linkState, linkStateText, fmtDayTime, rowsToCsv } from '@/lib/timesheetsData';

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
});
