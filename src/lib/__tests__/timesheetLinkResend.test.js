import { describe, it, expect, vi } from 'vitest';

// The module under test reaches Supabase two ways — the entity wrapper (to read
// and revoke timesheet_link rows) and the dispatcher wrapper (to probe and send).
// Both are stubbed at the module edge; every behaviour under test is decided in
// this file, not in a client.
vi.mock('@/api/base44Client', () => ({
  base44: { entities: { TimesheetLink: { filter: vi.fn(), update: vi.fn() } } },
}));
vi.mock('@/lib/supabaseClient', () => ({ supabase: { functions: { invoke: vi.fn() } } }));

import {
  resendTimesheetLink, blocksReissue, pickReplaced, reachedCaregiver,
} from '@/lib/timesheetLinkResend';

const SHIFT = 'shift-1';
// The default row is a shift that has ENDED and holds no timecard — the only
// shape the office can legitimately resend for. Each guard test bends one field.
const row = (over = {}) => ({
  assignmentId: SHIFT,
  caregiverName: 'Hellen Conteh',
  caregiverEmail: 'hellen@example.com',
  cancelled: false,
  tc: null,
  workDate: '2026-08-14',
  scheduledStart: '2026-08-14T14:00:00Z',
  scheduledEnd: '2026-08-15T13:59:00Z',
  ...over,
});

// A live link the caregiver actually received.
const sentLink = {
  id: 'link-old', status: 'issued', sent_at: '2026-08-14T20:00:00Z',
  valid_until: '2026-08-20T13:59:00Z', created_at: '2026-08-14T19:59:00Z',
};

// Test seams. `list` is called at most twice — once before the send, once after
// to attribute the new row — so it answers from a two-entry script. Every write
// is recorded in `updates`; the default probe answers "only link_exists is in the
// way" and the default send succeeds.
function seams({ links = [], after = null, probe, send } = {}) {
  const updates = [];
  const calls = { probe: 0, send: 0, listed: 0 };
  const script = [links, after ?? links];
  return {
    updates,
    calls,
    deps: {
      list: vi.fn(async () => script[Math.min(calls.listed++, 1)]),
      probe: vi.fn(async () => { calls.probe++; return probe ?? { wouldSend: false, reason: 'link_exists' }; }),
      send: vi.fn(async () => { calls.send++; return send ?? { sent: 1, results: [{ to: 'hellen@example.com' }] }; }),
      update: vi.fn(async (id, patch) => { updates.push({ id, ...patch }); return { id, ...patch }; }),
      now: () => '2026-08-15T18:00:00Z',
    },
  };
}

describe('blocksReissue — the statuses the issuer refuses through', () => {
  it('matches isLiveLink in the edge guards, expired included', () => {
    expect(blocksReissue({ status: 'issued' })).toBe(true);
    expect(blocksReissue({ status: 'used' })).toBe(true);
    // 'expired' WAS live once, and the issuer still refuses on it — so it has to
    // be revoked for a resend to get through, or the button stays dead for the
    // caregiver whose link ran out.
    expect(blocksReissue({ status: 'expired' })).toBe(true);
    expect(blocksReissue({ status: 'revoked' })).toBe(false);
    expect(blocksReissue(null)).toBe(false);
  });
});

describe('pickReplaced — which link the caregiver is actually holding', () => {
  it('prefers a delivered row over a never-sent stub', () => {
    const stub = { id: 'stub', status: 'issued', sent_at: null, created_at: '2026-08-15T00:00:00Z' };
    expect(pickReplaced([stub, sentLink]).id).toBe('link-old');
    expect(reachedCaregiver(stub)).toBe(false);
  });
});

describe('resendTimesheetLink — a row that already has a live link', () => {
  it('revokes the existing link, then sends, and says the old one is dead', async () => {
    const h = seams({
      links: [sentLink],
      after: [sentLink, { id: 'link-new', status: 'issued', reissue_of: null }],
    });
    const res = await resendTimesheetLink(row(), h.deps);

    expect(res.sent).toBe(true);
    expect(res.revoked).toBe(1);
    expect(res.replacedSent).toBe(true); // drives the "earlier link no longer works" line
    expect(res.to).toBe('hellen@example.com');

    // The old row is revoked AND stamped expired — status alone does not stop the
    // portal opening it (see the module header), and a second working token is
    // how one shift ends up with a raw duplicate-timecard error.
    const revoke = h.updates.find((u) => u.id === 'link-old');
    expect(revoke).toMatchObject({ status: 'revoked', valid_until: '2026-08-15T18:00:00Z' });
    // The new row points back at what it replaced, which is what makes repeated
    // resends to one caregiver countable.
    expect(h.updates).toContainEqual({ id: 'link-new', reissue_of: 'link-old' });
  });

  it('never sets valid_until on the NEW link — the grace trigger owns it', async () => {
    const h = seams({
      links: [sentLink],
      after: [sentLink, { id: 'link-new', status: 'issued', reissue_of: null }],
    });
    await resendTimesheetLink(row(), h.deps);
    const newRowWrites = h.updates.filter((u) => u.id === 'link-new');
    newRowWrites.forEach((w) => expect(w).not.toHaveProperty('valid_until'));
  });

  it('does not warn about a replaced email when the old link never went out', async () => {
    const stub = { id: 'stub', status: 'issued', sent_at: null, valid_until: '2026-08-20T13:59:00Z' };
    const h = seams({ links: [stub], after: [stub, { id: 'link-new', status: 'issued' }] });
    const res = await resendTimesheetLink(row(), h.deps);
    expect(res.sent).toBe(true);
    expect(res.replacedSent).toBe(false);
  });
});

describe('resendTimesheetLink — the refusals that must survive', () => {
  it.each([
    ['no_email'],
    ['already_submitted'],
    ['period_closed'],
    ['domain_not_verified'],
  ])('%s refuses BEFORE anything is revoked', async (reason) => {
    const h = seams({ links: [sentLink], probe: { wouldSend: false, reason } });
    const res = await resendTimesheetLink(row(), h.deps);

    expect(res.sent).toBe(false);
    expect(res.reason).toBe(reason);
    // The caregiver keeps the link they have: nothing was written, nothing sent.
    expect(h.updates).toEqual([]);
    expect(h.calls.send).toBe(0);
  });

  it('puts the old link back when the send is skipped after the revoke', async () => {
    // The race the probe cannot close: the caregiver submits in the seconds
    // between the probe and the send. Leaving them with a revoked link and no
    // replacement is the one outcome worse than the refusal.
    const h = seams({
      links: [sentLink],
      send: { sent: 0, reason: 'already_submitted', results: [{ skipped: 'already_submitted' }] },
    });
    const res = await resendTimesheetLink(row(), h.deps);

    expect(res.sent).toBe(false);
    expect(res.reason).toBe('already_submitted');
    expect(res.restored).toBe(1);
    expect(h.updates.at(-1)).toMatchObject({
      id: 'link-old', status: 'issued', valid_until: sentLink.valid_until,
    });
  });

  it('refuses a cancelled shift outright — no probe, no send', async () => {
    const h = seams({ links: [sentLink] });
    await expect(resendTimesheetLink(row({ cancelled: true }), h.deps)).rejects.toThrow(/cancelled/i);
    expect(h.calls.probe).toBe(0);
    expect(h.calls.send).toBe(0);
    expect(h.updates).toEqual([]);
  });

  // PR #671: a shift that has not started gets its link from the scheduled run
  // ~15h ahead. Hand-issuing now revokes the token that run is about to mint, and
  // the caregiver clicks a dead link on the morning of her shift.
  it('refuses a shift that has not started — no probe, no send, nothing revoked', async () => {
    const h = seams({ links: [sentLink] });
    const future = row({
      workDate: '2099-01-01',
      scheduledStart: '2099-01-01T15:00:00Z',
      scheduledEnd: '2099-01-02T14:59:00Z',
    });
    await expect(resendTimesheetLink(future, h.deps)).rejects.toThrow(/has not started/i);
    expect(h.calls.probe).toBe(0);
    expect(h.calls.send).toBe(0);
    expect(h.updates).toEqual([]);
  });

  // The probe CANNOT catch this one: the issuer checks link_exists before it
  // looks at the timecard, so a rejected card's row would otherwise have its link
  // revoked on the way to an already_submitted refusal.
  it('refuses a shift that already holds a timecard, before any probe or revoke', async () => {
    const h = seams({ links: [sentLink] });
    const res = await resendTimesheetLink(row({ tc: { id: 'tc-1', status: 'rejected' } }), h.deps);
    expect(res).toMatchObject({ sent: false, reason: 'already_submitted', revoked: 0 });
    expect(h.calls.probe).toBe(0);
    expect(h.calls.send).toBe(0);
    expect(h.updates).toEqual([]);
  });
});

describe('resendTimesheetLink — a row with no live link', () => {
  it('sends straight through, with no probe and nothing revoked', async () => {
    const h = seams({ links: [{ id: 'dead', status: 'revoked', sent_at: null }] });
    const res = await resendTimesheetLink(row(), h.deps);
    expect(res.sent).toBe(true);
    expect(res.revoked).toBe(0);
    expect(h.calls.probe).toBe(0);
    expect(h.calls.send).toBe(1);
    expect(h.updates).toEqual([]); // no prior link to attribute the new one to
  });

  it('reports a skip in the issuer’s own vocabulary', async () => {
    const h = seams({ links: [], send: { sent: 0, reason: 'no_email', results: [] } });
    const res = await resendTimesheetLink(row({ caregiverEmail: null }), h.deps);
    expect(res).toMatchObject({ sent: false, reason: 'no_email', revoked: 0 });
  });
});
