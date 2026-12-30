// Finance access classification.
//
// The screen these rules drive tells an admin who can see the check register
// right now. It must agree with the database's own access test in both
// directions: never show access the database would deny (the admin thinks
// coverage is in place and it isn't), and never omit access it would allow
// (the admin can't see, or revoke, someone who does have it).
import { describe, it, expect } from 'vitest';

import {
  buildActiveAccessRows,
  buildGrantCandidates,
  isActiveOnDate,
  pastGrantsOf,
  personName,
  standingKind,
} from '@/lib/financeAccess';

const TODAY = '2026-08-05';

const user = (over = {}) => ({
  id: 'u-1', email: 'someone@example.com', first_name: 'Some', last_name: 'One',
  role: 'user', department: null, departments: [], is_active: true, ...over,
});

const grant = (over = {}) => ({
  id: 'g-1', user_id: 'u-1', granted_by: 'u-admin', reason: 'Covering',
  starts_on: '2026-08-01', expires_on: '2026-08-14', revoked_at: null, revoked_by: null, ...over,
});

const DESIREE = user({ id: 'u-des', first_name: 'Desiree', last_name: 'Morales', department: 'accounting' });
const TROY = user({ id: 'u-troy', first_name: 'Owner', last_name: 'Account', role: 'admin' });
const ALYSSA = user({ id: 'u-aly', first_name: 'Alyssa', last_name: 'Kerswell' });
const ESTHER = user({ id: 'u-est', first_name: 'Esther', last_name: 'Waqalala' });

describe('standing access mirrors the database test', () => {
  it('reads role=admin as standing admin access', () => {
    expect(standingKind(TROY)).toBe('admin');
  });

  it('reads the legacy single department field', () => {
    expect(standingKind(DESIREE)).toBe('accounting');
  });

  it('reads the departments array', () => {
    expect(standingKind(user({ departments: ['billing', 'accounting'] }))).toBe('accounting');
  });

  it('does not treat billing as accounting', () => {
    expect(standingKind(user({ department: 'billing', departments: ['billing'] }))).toBeNull();
  });
});

describe('a grant is live only on the days it covers', () => {
  it('covers its first and last day inclusive', () => {
    expect(isActiveOnDate(grant({ starts_on: TODAY, expires_on: TODAY }), TODAY)).toBe(true);
    expect(isActiveOnDate(grant({ expires_on: TODAY }), TODAY)).toBe(true);
  });

  it('is dead the day after it expires', () => {
    expect(isActiveOnDate(grant({ expires_on: '2026-08-04' }), TODAY)).toBe(false);
  });

  it('is dead the moment it is revoked, whatever the expiry says', () => {
    expect(isActiveOnDate(grant({ revoked_at: '2026-08-05T12:00:00Z' }), TODAY)).toBe(false);
  });

  it('crossing a month boundary does not shift the window', () => {
    const g = grant({ starts_on: '2026-07-28', expires_on: '2026-08-01' });
    expect(isActiveOnDate(g, '2026-08-01')).toBe(true);
    expect(isActiveOnDate(g, '2026-08-02')).toBe(false);
  });
});

describe('the active list', () => {
  const users = [TROY, DESIREE, ALYSSA, ESTHER];

  it('labels each way of having access', () => {
    const rows = buildActiveAccessRows({ users, grants: [grant({ user_id: ALYSSA.id })], today: TODAY });
    expect(rows.map((r) => [personName(r.user), r.how || `expires ${r.expiresOn}`])).toEqual([
      ['Desiree Morales', 'Standing (accounting)'],
      ['Owner Account', 'Standing (admin)'],
      ['Alyssa Kerswell', 'expires 2026-08-14'],
    ]);
  });

  it('makes only temporary access revocable', () => {
    const rows = buildActiveAccessRows({ users, grants: [grant({ user_id: ALYSSA.id })], today: TODAY });
    expect(rows.filter((r) => r.revocable).map((r) => r.user.id)).toEqual([ALYSSA.id]);
  });

  it('leaves out a grant that has expired or been revoked', () => {
    const rows = buildActiveAccessRows({
      users,
      grants: [
        grant({ id: 'g-old', user_id: ALYSSA.id, expires_on: '2026-07-31' }),
        grant({ id: 'g-rev', user_id: ESTHER.id, revoked_at: '2026-08-03T00:00:00Z' }),
      ],
      today: TODAY,
    });
    expect(rows.map((r) => r.user.id)).toEqual([DESIREE.id, TROY.id]);
  });

  it('gives an inactive user no access, granted or standing', () => {
    const rows = buildActiveAccessRows({
      users: [user({ id: 'u-off', first_name: 'Gone', department: 'accounting', is_active: false }),
              user({ id: 'u-off2', first_name: 'Also', last_name: 'Gone', is_active: false })],
      grants: [grant({ user_id: 'u-off2' })],
      today: TODAY,
    });
    expect(rows).toEqual([]);
  });

  it('shows someone with both standing and a grant once, as standing', () => {
    const rows = buildActiveAccessRows({ users, grants: [grant({ user_id: DESIREE.id })], today: TODAY });
    expect(rows.filter((r) => r.user.id === DESIREE.id)).toHaveLength(1);
    expect(rows.find((r) => r.user.id === DESIREE.id).revocable).toBe(false);
  });

  // Nothing in the schema stops two overlapping grants for one person, and
  // revoking only one of them would silently leave the access in place.
  it('collapses overlapping grants into one revocable row carrying every id', () => {
    const rows = buildActiveAccessRows({
      users,
      grants: [
        grant({ id: 'g-a', user_id: ALYSSA.id, expires_on: '2026-08-10' }),
        grant({ id: 'g-b', user_id: ALYSSA.id, expires_on: '2026-08-20' }),
      ],
      today: TODAY,
    });
    const row = rows.find((r) => r.user.id === ALYSSA.id);
    expect(rows).toHaveLength(3);
    expect(row.expiresOn).toBe('2026-08-20');       // the furthest expiry wins
    expect(row.grantIds.sort()).toEqual(['g-a', 'g-b']);
  });
});

describe('the person picker', () => {
  const users = [TROY, DESIREE, ALYSSA, ESTHER];

  it('offers only active people without standing access', () => {
    const options = buildGrantCandidates({ users, grants: [], today: TODAY });
    expect(options.map((o) => o.user.id)).toEqual([ALYSSA.id, ESTHER.id]);
  });

  it('flags someone who already has a live grant, with its date', () => {
    const options = buildGrantCandidates({ users, grants: [grant({ user_id: ALYSSA.id })], today: TODAY });
    expect(options.find((o) => o.user.id === ALYSSA.id).alreadyUntil).toBe('2026-08-14');
    expect(options.find((o) => o.user.id === ESTHER.id).alreadyUntil).toBeNull();
  });

  it('does not flag a grant that has already lapsed', () => {
    const options = buildGrantCandidates({
      users,
      grants: [grant({ user_id: ALYSSA.id, expires_on: '2026-08-01' })],
      today: TODAY,
    });
    expect(options.find((o) => o.user.id === ALYSSA.id).alreadyUntil).toBeNull();
  });
});

describe('history keeps everything that is no longer live', () => {
  it('holds revoked and expired grants, and nothing live', () => {
    const live = grant({ id: 'g-live' });
    const expired = grant({ id: 'g-exp', expires_on: '2026-07-01' });
    const revoked = grant({ id: 'g-rev', revoked_at: '2026-08-02T00:00:00Z' });
    expect(pastGrantsOf([live, expired, revoked], TODAY).map((g) => g.id)).toEqual(['g-exp', 'g-rev']);
  });
});

describe('names', () => {
  it('prefers the display name, then first+last, then email', () => {
    expect(personName(user({ display_name: 'Aly K.' }))).toBe('Aly K.');
    expect(personName(ALYSSA)).toBe('Alyssa Kerswell');
    expect(personName(user({ first_name: '', last_name: '', email: 'x@y.z' }))).toBe('x@y.z');
  });
});
