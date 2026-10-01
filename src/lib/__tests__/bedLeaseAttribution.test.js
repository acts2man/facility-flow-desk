import { describe, it, expect } from 'vitest';
import { buildUserNameById, recordedByLabel } from '@/lib/userDisplay';

// Bed-lease write attribution (see the 20261001190716 migration). These helpers
// only DISPLAY who recorded a write — they gate nothing. Bed Lease is
// deliberately ungated (CLAUDE.md §10) and this must never become a permission
// signal.
const USERS = [
  { id: 'u-desiree', first_name: 'Desiree', last_name: 'Morales', email: 'd@example.com' },
  { id: 'u-esther', display_name: 'Esther W.', first_name: 'Esther', last_name: 'Waqalala' },
  { id: 'u-noname', email: 'noname@example.com' },
  { id: 'u-blank' },
];

describe('buildUserNameById', () => {
  const nameFor = buildUserNameById(USERS);

  it('resolves first + last name', () => {
    expect(nameFor('u-desiree')).toBe('Desiree Morales');
  });

  it('prefers display_name when set', () => {
    expect(nameFor('u-esther')).toBe('Esther W.');
  });

  it('falls back to email, then to null', () => {
    expect(nameFor('u-noname')).toBe('noname@example.com');
    expect(nameFor('u-blank')).toBe(null);
  });

  it('returns null rather than echoing an unknown or empty id', () => {
    // A bare uuid on screen is worse than no attribution line.
    expect(nameFor('u-not-in-list')).toBe(null);
    expect(nameFor(null)).toBe(null);
    expect(nameFor(undefined)).toBe(null);
    expect(nameFor('')).toBe(null);
  });

  it('tolerates an empty or missing user list', () => {
    expect(buildUserNameById()('u-desiree')).toBe(null);
    expect(buildUserNameById([])('u-desiree')).toBe(null);
  });
});

describe('recordedByLabel', () => {
  const nameFor = buildUserNameById(USERS);

  it('renders name and Pacific date', () => {
    expect(recordedByLabel({ actorId: 'u-desiree', at: '2026-09-16T18:30:00Z', nameFor }))
      .toBe('Recorded by Desiree Morales on 2026-09-16');
  });

  it('uses the PACIFIC day, not the UTC day', () => {
    // 2026-09-17T02:30:00Z is 7:30pm PT on Sep 16. A UTC slice would say the
    // 17th and put the payout on the wrong day. CLAUDE.md §3 rule 10.
    expect(recordedByLabel({ actorId: 'u-desiree', at: '2026-09-17T02:30:00Z', nameFor }))
      .toBe('Recorded by Desiree Morales on 2026-09-16');
  });

  it('omits the person for a background-job write (NULL actor)', () => {
    // The nightly sweeps run without a JWT, so auth.uid() is NULL. The line
    // must not invent or imply a person.
    expect(recordedByLabel({ actorId: null, at: '2026-09-16T18:30:00Z', nameFor }))
      .toBe('Recorded 2026-09-16');
  });

  it('omits the date when there is no timestamp', () => {
    expect(recordedByLabel({ actorId: 'u-esther', at: null, nameFor }))
      .toBe('Recorded by Esther W.');
  });

  it('returns null when there is nothing to show, so the row renders no line', () => {
    // Rows written before the attribution columns existed.
    expect(recordedByLabel({ actorId: null, at: null, nameFor })).toBe(null);
    expect(recordedByLabel({ actorId: undefined, at: undefined, nameFor })).toBe(null);
    expect(recordedByLabel({})).toBe(null);
    expect(recordedByLabel()).toBe(null);
  });

  it('returns null for an unparseable timestamp with no resolvable actor', () => {
    expect(recordedByLabel({ actorId: 'nope', at: 'not-a-date', nameFor })).toBe(null);
  });
});
