import { describe, it, expect, vi, beforeEach } from 'vitest';

// ============================================================================
// Re-sending a caregiver's link. The property under test is not "an email was
// attempted" — it is WHICH TOKEN went out, and what the office was told about
// the caregiver's older email. Those two answers are the entire change:
//
//   • a live link is RE-SENT, unchanged, and nothing is revoked → her earlier
//     email still opens the portal, so there is no live/dead pair to tell apart;
//   • only when nothing usable exists is a new token minted, and then the
//     confirmation has to say the earlier email is dead.
//
// A send the mail provider never confirmed must read as a FAILURE. Four rows in
// the last week carry sent_at with resend_email_id NULL: the row said "sent" and
// the caregiver received nothing.
// ============================================================================

const mock = {
  invoke: vi.fn(),
  sendLinkNow: vi.fn(),
  assignment: vi.fn(),
  facility: vi.fn(),
  sender: vi.fn(),
  staff: vi.fn(),
  timecard: vi.fn(),
  payPeriod: vi.fn(),
  links: vi.fn(),
  thread: vi.fn(),
  activity: vi.fn(),
  // The writes this module makes through the raw client — a status-guarded
  // retire of a dead or superseded link row, and (only after an explicit
  // confirmation) a lock-guarded move of pay_period.lock_at. Captured as
  // (table, patch, filters) so a test can assert BOTH that the right row was
  // written and that nothing else was — in particular that valid_until never is.
  update: vi.fn(),
};

vi.mock('@/api/base44Client', () => ({
  base44: {
    entities: {
      ScheduleAssignment: { filter: (...a) => mock.assignment(...a) },
      Facility: { filter: (...a) => mock.facility(...a) },
      LlcSender: { filter: (...a) => mock.sender(...a) },
      Staff: { filter: (...a) => mock.staff(...a) },
      Timecard: { filter: (...a) => mock.timecard(...a) },
      PayPeriod: { filter: (...a) => mock.payPeriod(...a) },
      TimesheetLink: { filter: (...a) => mock.links(...a) },
      CommunicationThread: { filter: (...a) => mock.thread(...a) },
      // The reopen record. pay_period has no audit trigger and audit_log is
      // read-only from the browser, so this is where "who reopened it and why"
      // lands.
      ActivityLog: { create: (...a) => mock.activity(...a) },
    },
    functions: { invoke: (...a) => mock.invoke(...a) },
  },
}));

// The raw client, used only by retireBlockingLinks. Chainable so the call reads
// the way it does in the module; the terminal .select() is what resolves.
vi.mock('@/lib/supabaseClient', () => ({
  supabase: {
    from: (table) => {
      const filters = {};
      const builder = {
        update: (patch) => { builder._patch = patch; return builder; },
        eq: (col, val) => { filters[col] = val; return builder; },
        select: () => mock.update(table, builder._patch, filters),
      };
      return builder;
    },
  },
}));

// The dispatcher is the MINT path and is deliberately untouched by this change,
// so it is stubbed: the test asserts when it is called, never what it does.
vi.mock('@/lib/timesheetLinkSend', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, sendLinkNow: (...a) => mock.sendLinkNow(...a) };
});

import {
  resendTimesheetLink,
  periodLockState,
  reopenLockAt,
  reopenWarningMessage,
  validUntilSentence,
  REOPEN_HOURS,
  chooseResendLink,
  hasReusableLink,
  rowHasReusableLink,
  classifyMintBlockers,
  resendOutcomeMessage,
  notDueYetRefusalMessage,
  autoIssueAt,
  providerMessageId,
} from '@/lib/timesheetLinkResend';

const ASSIGNMENT = 'sa-1';
const STAFF = 'staff-1';
const FUTURE = new Date(Date.now() + 36 * 3600 * 1000).toISOString();
const PAST = new Date(Date.now() - 36 * 3600 * 1000).toISOString();

// A shift that ended two hours ago — past due, so the not-yet-started refusal
// does not fire and the resend path is reachable.
const shiftRow = (over = {}) => ({
  id: ASSIGNMENT,
  staff_id: STAFF,
  facility_id: 'fac-1',
  service_date: '2026-08-24',
  shift_start: new Date(Date.now() - 26 * 3600 * 1000).toISOString(),
  shift_end: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
  status: 'scheduled',
  ...over,
});

// A shift that is HAPPENING — started three hours ago, ends in five. This is
// Manoa's 09/04 case: not past due, so the Past due tab never listed it, and the
// office had no way to re-send the link that was already in his inbox.
const inProgressShift = (over = {}) => shiftRow({
  shift_start: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
  shift_end: new Date(Date.now() + 5 * 3600 * 1000).toISOString(),
  ...over,
});

// A shift TOMORROW — not due. The mint must still be refused here; a re-send of
// a token that already exists must not be.
const futureShift = (over = {}) => shiftRow({
  shift_start: new Date(Date.now() + 20 * 3600 * 1000).toISOString(),
  shift_end: new Date(Date.now() + 28 * 3600 * 1000).toISOString(),
  service_date: '2026-08-26',
  ...over,
});

const liveLink = (over = {}) => ({
  id: 'l-1', token: 't-live', status: 'issued', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST, ...over,
});

const row = { assignmentId: ASSIGNMENT, caregiverName: 'Hellen Conteh', docNoun: 'Service Log' };

// The pay period the shift falls in. Every row on the live database sits at
// status 'open' years ahead, so in practice a period closes when lock_at passes.
const PERIOD = 'pp-1';
const openPeriod = (over = {}) => ({
  id: PERIOD, period_start: '2026-08-15', period_end: '2026-08-28', status: 'open', lock_at: FUTURE, ...over,
});
const lapsedPeriod = (over = {}) => openPeriod({ lock_at: PAST, ...over });

// The row the dispatcher just minted, as the read-back sees it: a NEW id, and
// the valid_until the grace trigger actually stored.
const mintedLink = (over = {}) => ({
  id: 'l-new', token: 't-new', status: 'issued', staff_id: STAFF, sent_at: new Date().toISOString(),
  valid_from: new Date().toISOString(), valid_until: FUTURE, ...over,
});

const REOPEN = { reopenPeriod: { confirmed: true, reason: 'Caregiver in the office with four past-due days', userEmail: 'office@example.com' } };
const writesTo = (table) => mock.update.mock.calls.filter((c) => c[0] === table);
const noWriteEverTouchesValidUntil = () =>
  mock.update.mock.calls.forEach((c) => expect(Object.keys(c[1] || {})).not.toContain('valid_until'));
// The two kinds of write this module makes to timesheet_link: retiring a dead or
// superseded row (status → revoked), and stamping the delivery columns after a
// confirmed send (last_emailed_at + email_count, and NOTHING that would change
// which token she holds). Split so a test can assert the stamp happened without
// re-asserting the retire, and vice versa.
const retireWrites = () =>
  mock.update.mock.calls.filter((c) => c[0] === 'timesheet_link' && c[1] && c[1].status === 'revoked');
const stampWrites = () =>
  mock.update.mock.calls.filter((c) => c[0] === 'timesheet_link' && c[1] && 'email_count' in c[1]);
// A stamp must move ONLY last_emailed_at + email_count — never sent_at, the
// token, valid_until or status. sent_at not moving is the whole point (PR #679):
// the token is reused, so the Link column can show "Re-sent …" while still
// reading the original issue time.
const stampTouchesOnlyDeliveryColumns = () =>
  stampWrites().forEach((c) => {
    expect(Object.keys(c[1]).sort()).toEqual(['email_count', 'last_emailed_at']);
    expect(c[1]).not.toHaveProperty('sent_at');
    expect(c[1]).not.toHaveProperty('token');
    expect(c[1]).not.toHaveProperty('valid_until');
    expect(c[1]).not.toHaveProperty('status');
  });

beforeEach(() => {
  Object.values(mock).forEach((m) => m.mockReset());
  mock.assignment.mockResolvedValue([shiftRow()]);
  mock.facility.mockResolvedValue([{
    id: 'fac-1', display_name: '#10 Golden Residence Senior Care II',
    address: '1 Main St', llc_id: 'LLC-0009', facility_type: 'main', status: 'active',
  }]);
  mock.sender.mockResolvedValue([{
    llc_id: 'LLC-0009', display_name: 'Golden Residence', from_address: 'logs@golden.example',
    reply_to: 'office@golden.example', domain_verified: true, is_active: true,
    portal_base_url: 'https://golden.example', doc_noun: 'Service Log',
    email_variant: 'card', email_copy: {}, brand_color: '#1F6F5C', brand_button: '#1F6F5C',
  }]);
  mock.staff.mockResolvedValue([{
    id: STAFF, first_name: 'Hellen', last_name: 'Conteh',
    contact_email: 'hellen@example.com', email_bounced_at: null,
  }]);
  mock.timecard.mockResolvedValue([]);
  mock.payPeriod.mockResolvedValue([openPeriod()]);
  mock.links.mockResolvedValue([]);
  mock.activity.mockResolvedValue({ id: 'act-1' });
  mock.thread.mockResolvedValue([{ id: 'thr-1' }]);
  mock.invoke.mockResolvedValue({ data: { id: 'resend-abc' } });
  mock.sendLinkNow.mockResolvedValue({ ok: true, sent: 1, results: [{ to: 'hellen@example.com', resend_id: 'resend-new' }] });
  mock.update.mockImplementation((_t, _p, f) => Promise.resolve({ data: [{ id: f.id }], error: null }));
});

// ── the pure decision ───────────────────────────────────────────────────────
describe('chooseResendLink — which token, if any, can be re-sent', () => {
  const live = { token: 't-live', status: 'issued', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST };

  it('reuses an issued link whose valid_until is still in the future', () => {
    expect(chooseResendLink([live], { staffId: STAFF })).toEqual({ link: live, why: 'reusable' });
  });

  it('mints when there is no link at all', () => {
    expect(chooseResendLink([], { staffId: STAFF })).toEqual({ link: null, why: 'none' });
  });

  it('mints when the only link has expired — an expired token opens nothing', () => {
    const dead = { token: 't-old', status: 'issued', valid_until: PAST, staff_id: STAFF, sent_at: PAST };
    expect(chooseResendLink([dead], { staffId: STAFF })).toEqual({ link: null, why: 'expired' });
    const flagged = { ...dead, status: 'expired', valid_until: FUTURE };
    expect(chooseResendLink([flagged], { staffId: STAFF }).why).toBe('expired');
  });

  it('mints when the only link was revoked — both kinds of revoke are dead', () => {
    // A failed send (sent_at NULL) and a deliberate reject-flow revoke (sent_at
    // set) are equally unusable at the portal door.
    const failedSend = { token: 't-a', status: 'revoked', valid_until: FUTURE, staff_id: STAFF, sent_at: null };
    const deliberate = { token: 't-b', status: 'revoked', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST };
    expect(chooseResendLink([failedSend], { staffId: STAFF }).why).toBe('revoked');
    expect(chooseResendLink([deliberate], { staffId: STAFF }).why).toBe('revoked');
  });

  it('ignores a revoked stub sitting alongside the live link', () => {
    const stub = { token: 't-stub', status: 'revoked', valid_until: FUTURE, staff_id: STAFF, sent_at: null };
    expect(chooseResendLink([stub, live], { staffId: STAFF }).link).toBe(live);
  });

  it('never hands over another caregiver’s token', () => {
    const someoneElse = { ...live, staff_id: 'staff-2' };
    expect(chooseResendLink([someoneElse], { staffId: STAFF })).toEqual({ link: null, why: 'none' });
  });
});

// ── what the dispatcher would refuse around ─────────────────────────────────
//
// The gap that kept the button dead in production: chooseResendLink is scoped to
// ONE caregiver and to valid_until; decideIssue inside issue-timesheet-links is
// scoped to the SHIFT and ignores both. Where they disagree, the office pressed
// Resend, nothing went out, and the toast said a link "was already issued".
describe('classifyMintBlockers — what stands between this caregiver and a mint', () => {
  const foreign = { id: 'l-x', status: 'issued', staff_id: 'staff-2', valid_until: FUTURE, sent_at: PAST };
  const ownDead = { id: 'l-1', status: 'issued', staff_id: STAFF, valid_until: PAST, sent_at: PAST };

  it('retires the PREVIOUS holder’s row on a reassigned shift, and names her', () => {
    const c = classifyMintBlockers([foreign], { staffId: STAFF });
    expect(c.blockedBy).toBeNull();
    expect(c.reassignedFrom).toBe('staff-2');
    expect(c.retire).toEqual([{ id: 'l-x', status: 'issued', staff_id: 'staff-2', kind: 'reassigned' }]);
  });

  it('retires her own lapsed row — nothing flips a link to expired when it dies', () => {
    const c = classifyMintBlockers([ownDead], { staffId: STAFF });
    expect(c.retire.map((r) => r.kind)).toEqual(['expired']);
    expect(c.reassignedFrom).toBeNull();
  });

  it('leaves a revoked row alone — the dispatcher does not count it', () => {
    const revoked = { id: 'l-r', status: 'revoked', staff_id: STAFF, valid_until: FUTURE, sent_at: PAST };
    expect(classifyMintBlockers([revoked], { staffId: STAFF }).retire).toEqual([]);
  });

  it('never retires a USED row — a submission happened and outranks a resend', () => {
    const used = { id: 'l-u', status: 'used', staff_id: 'staff-2', valid_until: PAST, sent_at: PAST };
    const c = classifyMintBlockers([used], { staffId: STAFF });
    expect(c.blockedBy).toBe('used');
    expect(c.retire).toEqual([]);
  });

  it('NEVER retires a live link belonging to this caregiver — the whole point', () => {
    const live = { id: 'l-live', status: 'issued', staff_id: STAFF, valid_until: FUTURE, sent_at: PAST };
    const c = classifyMintBlockers([live], { staffId: STAFF });
    expect(c.retire).toEqual([]);
    expect(c.blockedBy).toBe('own_live');
  });
});

// ── the two sentences ───────────────────────────────────────────────────────
describe('resendOutcomeMessage — the office has to know which email is dead', () => {
  it('says the earlier email STILL WORKS when the token was reused', () => {
    expect(resendOutcomeMessage({ mode: 'reused', hadPriorSend: true }))
      .toBe('Sent again — the earlier email still works too.');
  });

  it('says the earlier email NO LONGER WORKS when a new token was minted', () => {
    const msg = resendOutcomeMessage({ mode: 'minted', why: 'expired' });
    expect(msg).toContain('New link sent — the earlier email no longer works.');
  });

  it('names which of the three cases forced the mint', () => {
    expect(resendOutcomeMessage({ mode: 'minted', why: 'none' })).toContain('no link for this shift before');
    expect(resendOutcomeMessage({ mode: 'minted', why: 'expired' })).toContain('had expired');
    expect(resendOutcomeMessage({ mode: 'minted', why: 'revoked' })).toContain('had been revoked');
  });

  it('does not claim an earlier email exists when none ever left', () => {
    // status 'issued' with sent_at NULL: the send failed and the revoke failed
    // too. The token is live, so reuse is right — but there is no earlier email.
    const msg = resendOutcomeMessage({ mode: 'reused', hadPriorSend: false });
    expect(msg).not.toContain('still works too');
    expect(msg).toContain('ever left');
  });
});

describe('providerMessageId — sent_at without a provider id is not a send', () => {
  it('accepts a real id in any of the shapes crm-send-messages answers with', () => {
    expect(providerMessageId({ data: { id: 'abc' } })).toBe('abc');
    expect(providerMessageId({ message_id: 'def' })).toBe('def');
  });
  it('rejects a missing, blank or null id', () => {
    expect(providerMessageId({ data: { id: null } })).toBeNull();
    expect(providerMessageId({ id: '   ' })).toBeNull();
    expect(providerMessageId({})).toBeNull();
  });
});

// ── end to end ──────────────────────────────────────────────────────────────
// ── what the SCREEN is allowed to decide ────────────────────────────────────
// The button's affordance and the send must answer "is there a token to re-send?"
// the same way, or a row offers a press that always refuses.
describe('hasReusableLink / rowHasReusableLink — the button and the send agree', () => {
  const live = { token: 't-live', status: 'issued', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST };

  it('is true for a live unused token, whatever the shift clock says', () => {
    expect(hasReusableLink([live], { staffId: STAFF })).toBe(true);
    expect(rowHasReusableLink({ staffId: STAFF, link: live })).toBe(true);
  });

  it('is false with no link, a lapsed link or another caregiver’s link', () => {
    expect(rowHasReusableLink({ staffId: STAFF, link: null })).toBe(false);
    expect(rowHasReusableLink({ staffId: STAFF, link: { ...live, valid_until: PAST } })).toBe(false);
    expect(rowHasReusableLink({ staffId: STAFF, link: { ...live, staff_id: 'someone-else' } })).toBe(false);
  });

  it('is false for a used link — that shift has a submission, not a missing email', () => {
    expect(rowHasReusableLink({ staffId: STAFF, link: { ...live, status: 'used' } })).toBe(false);
  });
});

// ── the wait, said out loud ─────────────────────────────────────────────────
describe('notDueYetRefusalMessage — a time the office can repeat on the phone', () => {
  it('says a link is coming, not merely that the shift has not started', () => {
    const msg = notDueYetRefusalMessage('2026-09-05T14:00:00.000Z');
    expect(msg).toContain('No link has been issued yet');
    expect(msg).toContain('4:00 PM the day before the shift');
    expect(msg).toContain('Nothing was sent');
  });

  it('derives the send time from THIS shift — 15 h ahead, on the hour', () => {
    // 7:00 AM Pacific on 09/05 = 14:00Z. 15 h earlier = 23:00Z on 09/04, which
    // is 4:00 PM Pacific the day before.
    expect(autoIssueAt('2026-09-05T14:00:00.000Z')).toBe('2026-09-04T23:00:00.000Z');
    // The job runs hourly, so a start that does not divide evenly waits for the
    // next run rather than claiming an earlier one.
    expect(autoIssueAt('2026-09-05T14:30:00.000Z')).toBe('2026-09-05T00:00:00.000Z');
  });

  it('still answers when the shift has no start time on file', () => {
    expect(notDueYetRefusalMessage(null)).toContain('No link has been issued yet');
    expect(autoIssueAt(null)).toBeNull();
  });
});

describe('resendTimesheetLink', () => {
  it('RE-SENDS the live token: same url, no mint, nothing revoked', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-1', token: 't-live', status: 'issued', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST },
    ]);
    const res = await resendTimesheetLink(row);

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('reused');
    expect(res.message).toMatch(/^Sent again — the earlier email still works too\./);
    // The dispatcher — the only thing that can mint or revoke — is never called.
    expect(mock.sendLinkNow).not.toHaveBeenCalled();

    const [fnName, payload] = mock.invoke.mock.calls[0];
    expect(fnName).toBe('crmSendMessage');
    expect(payload.body_html).toContain('https://golden.example/t/t-live');
    expect(payload.to_email).toBe('hellen@example.com');
    // The re-send must come from the caregiver's OWN LLC, never the parent
    // company, and must not be re-worded — same renderer, same doc noun.
    expect(payload.from_email).toBe('logs@golden.example');
    expect(payload.from_display_name).toBe('Golden Residence');
    expect(payload.body_html.toLowerCase()).not.toContain('timesheet');
    // Logged into the SAME workforce thread the original send went to, so the
    // re-send is visible where the first one is.
    expect(payload.thread_id).toBe('thr-1');
    expect(mock.thread.mock.calls[0][0]).toMatchObject({
      department_key: 'workforce',
      department_inbox_id: 'LLC-0009',
      normalized_subject: `timesheets:${STAFF}:2026-08-15`,
    });
  });

  it('still sends when the workforce thread cannot be found — unlogged beats unsent', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-1', token: 't-live', status: 'issued', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST },
    ]);
    mock.thread.mockRejectedValue(new Error('boom'));
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(true);
    expect(mock.invoke.mock.calls[0][1].thread_id).toBeUndefined();
  });

  it('MINTS through the untouched dispatcher when the link is expired', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-1', token: 't-old', status: 'issued', valid_until: PAST, staff_id: STAFF, sent_at: PAST },
    ]);
    const res = await resendTimesheetLink(row);

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('minted');
    expect(res.message).toContain('the earlier email no longer works');
    expect(mock.sendLinkNow).toHaveBeenCalledWith(ASSIGNMENT);
    expect(mock.invoke).not.toHaveBeenCalled();
  });

  it('MINTS when the link was revoked, and says the earlier email is dead', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-1', token: 't-rev', status: 'revoked', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST },
    ]);
    const res = await resendTimesheetLink(row);
    expect(res.mode).toBe('minted');
    expect(res.why).toBe('revoked');
    expect(res.message).toContain('the earlier email no longer works');
  });

  it('reports a reuse the provider never confirmed as a FAILURE', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-1', token: 't-live', status: 'issued', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST },
    ]);
    mock.invoke.mockResolvedValue({ data: { id: null } });
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('send_unconfirmed');
    expect(res.message).toContain('NOT delivered');
    // An unconfirmed send leaves BOTH new columns untouched, so the row still
    // looks unsent and stays resendable.
    expect(stampWrites()).toHaveLength(0);
  });

  it('reports a MINT with a null resend_email_id as a FAILURE, not a send', async () => {
    // The dispatcher writes sent_at and resend_email_id together. A null id is
    // the exact shape of the four rows that said "sent" and reached nobody.
    mock.sendLinkNow.mockResolvedValue({ ok: true, sent: 1, results: [{ to: 'hellen@example.com', resend_id: null }] });
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('send_unconfirmed');
    // The mint returned before the read-back and stamp, so nothing was stamped.
    expect(stampWrites()).toHaveLength(0);
  });

  it('stamps the FRESHLY MINTED link as emailed — email_count 0 → 1, delivery columns only', async () => {
    // Nothing usable exists, so a new token is minted through the dispatcher. The
    // dispatcher owns sent_at + resend_email_id; this module stamps the office
    // Resend button's own columns on the row it created, read back by id.
    mock.links
      .mockResolvedValueOnce([])                 // no link before the mint
      .mockResolvedValueOnce([mintedLink()]);    // the read-back finds the new row
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe('minted');
    expect(stampWrites()).toHaveLength(1);
    const [, patch, filters] = stampWrites()[0];
    expect(patch.email_count).toBe(1);          // fresh row starts at 0
    expect(filters).toEqual({ id: 'l-new', email_count: 0 });
    stampTouchesOnlyDeliveryColumns();
  });

  it('refuses a cancelled shift, reading the CURRENT assignment not the screen row', async () => {
    mock.assignment.mockResolvedValue([shiftRow({ status: 'cancelled' })]);
    const res = await resendTimesheetLink({ ...row, cancelled: false });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('shift_cancelled');
    expect(mock.invoke).not.toHaveBeenCalled();
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
  });

  it('refuses a shift that has not started yet', async () => {
    mock.assignment.mockResolvedValue([futureShift()]);
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('not_due_yet');
    expect(mock.invoke).not.toHaveBeenCalled();
    // And nothing was minted either — the whole point of the refusal.
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
  });

  // ── THE CHANGE: the clock stopped deciding whether a token can be re-sent ──
  //
  // Manoa Namusudroko, 09/04, #27 Legacy Senior Care II: link issued, delivered,
  // unused, valid to 09/06, shift IN PROGRESS. Every fact says "send it again",
  // and the only reason it could not be was that the shift was not past due.
  it('RE-SENDS on a shift that is IN PROGRESS — the case the office rings about', async () => {
    mock.assignment.mockResolvedValue([inProgressShift()]);
    mock.links.mockResolvedValue([liveLink()]);

    const res = await resendTimesheetLink(row);

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('reused');
    expect(res.message).toMatch(/^Sent again — the earlier email still works too\./);
    // The SAME token. Her original email keeps opening the portal.
    expect(mock.invoke.mock.calls[0][1].body_html).toContain('https://golden.example/t/t-live');
    // Nothing minted, nothing revoked. The one write is the delivery stamp — and
    // it moves ONLY last_emailed_at + email_count, so sent_at (the issue time the
    // Link column still reads) is untouched.
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
    expect(retireWrites()).toHaveLength(0);
    expect(stampWrites()).toHaveLength(1);
    expect(stampWrites()[0][2]).toEqual({ id: 'l-1', email_count: 0 });
    stampTouchesOnlyDeliveryColumns();
  });

  // #671 suppressed Resend on not-due rows to stop an early MINT racing the
  // scheduled issuer. That reasoning is about minting, and a re-send mints
  // nothing — so a not-due shift holding a live token is re-sent, not refused.
  it('RE-SENDS on a NOT-DUE shift that already holds a live token', async () => {
    mock.assignment.mockResolvedValue([futureShift()]);
    mock.links.mockResolvedValue([liveLink()]);

    const res = await resendTimesheetLink(row);

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('reused');
    expect(mock.invoke.mock.calls[0][1].body_html).toContain('https://golden.example/t/t-live');
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
    // Reuse stamps the delivery columns and nothing else — no mint, no revoke.
    expect(retireWrites()).toHaveLength(0);
    expect(stampWrites()).toHaveLength(1);
    stampTouchesOnlyDeliveryColumns();
  });

  // The other half of #671, intact: no token yet on a shift that has not started
  // means the cron is about to create one, and minting here would supersede it.
  it('still refuses to MINT on a not-due shift, and says when the link goes out', async () => {
    const shift = futureShift();
    mock.assignment.mockResolvedValue([shift]);
    mock.links.mockResolvedValue([]);

    const res = await resendTimesheetLink(row);

    expect(res.ok).toBe(false);
    expect(res.reason).toBe('not_due_yet');
    expect(res.message).toContain('No link has been issued yet');
    expect(res.message).toContain('4:00 PM the day before the shift');
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
    expect(mock.invoke).not.toHaveBeenCalled();
  });

  // A DEAD link on a not-due shift is not a reusable one, so this is still the
  // mint case and is still refused. The row would otherwise be minted early.
  it('refuses a not-due shift whose only link has expired — dead is not reusable', async () => {
    mock.assignment.mockResolvedValue([futureShift()]);
    mock.links.mockResolvedValue([liveLink({ valid_until: PAST })]);

    const res = await resendTimesheetLink(row);

    expect(res.ok).toBe(false);
    expect(res.reason).toBe('not_due_yet');
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
  });

  // In progress with nothing usable is a MINT, exactly as past due is — the
  // shift is under way, so there is no scheduled send left to collide with.
  it('MINTS on an IN-PROGRESS shift with no link at all', async () => {
    mock.assignment.mockResolvedValue([inProgressShift()]);
    mock.links.mockResolvedValue([]);

    const res = await resendTimesheetLink(row);

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('minted');
    expect(mock.sendLinkNow).toHaveBeenCalledWith(ASSIGNMENT);
  });

  // The refusals that are NOT about the clock must not have been loosened by
  // moving the one that is. Each keeps its own reason code and its own words.
  it('keeps every other refusal on an in-progress shift', async () => {
    mock.links.mockResolvedValue([liveLink()]);

    mock.assignment.mockResolvedValue([inProgressShift({ status: 'cancelled' })]);
    const cancelled = await resendTimesheetLink(row);
    expect(cancelled.reason).toBe('shift_cancelled');

    mock.assignment.mockResolvedValue([inProgressShift()]);
    mock.timecard.mockResolvedValue([{ id: 'tc-1', status: 'submitted' }]);
    const submitted = await resendTimesheetLink(row);
    expect(submitted.reason).toBe('already_submitted');
    mock.timecard.mockResolvedValue([]);

    const orphan = await resendTimesheetLink({ ...row, noShift: true });
    expect(orphan.reason).toBe('no_shift');

    expect(mock.invoke).not.toHaveBeenCalled();
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
  });

  it('refuses a rejected timecard and points at Reject Again', async () => {
    mock.timecard.mockResolvedValue([{ id: 'tc-1', status: 'rejected' }]);
    mock.links.mockResolvedValue([
      { id: 'l-1', token: 't-live', status: 'issued', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST },
    ]);
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('already_submitted');
    expect(res.message).toContain('Reject Again');
    expect(mock.invoke).not.toHaveBeenCalled();
  });

  it('keeps the issuer’s other refusals: no email, bouncing, unverified domain, closed period', async () => {
    mock.staff.mockResolvedValue([{ id: STAFF, first_name: 'Hellen', contact_email: '' }]);
    expect((await resendTimesheetLink(row)).reason).toBe('no_email');

    mock.staff.mockResolvedValue([{ id: STAFF, first_name: 'Hellen', contact_email: 'h@x.com', email_bounced_at: PAST }]);
    expect((await resendTimesheetLink(row)).reason).toBe('email_bouncing');

    mock.staff.mockResolvedValue([{ id: STAFF, first_name: 'Hellen', contact_email: 'h@x.com', email_bounced_at: null }]);
    mock.sender.mockResolvedValue([{ llc_id: 'LLC-0009', display_name: 'G', from_address: 'a@b.c', domain_verified: false, is_active: true }]);
    expect((await resendTimesheetLink(row)).reason).toBe('domain_not_verified');

    mock.sender.mockResolvedValue([{ llc_id: 'LLC-0009', display_name: 'G', from_address: 'a@b.c', domain_verified: true, is_active: true, portal_base_url: 'https://g.example' }]);
    mock.payPeriod.mockResolvedValue([{ period_start: '2026-08-15', period_end: '2026-08-28', status: 'locked' }]);
    expect((await resendTimesheetLink(row)).reason).toBe('period_closed');

    expect(mock.invoke).not.toHaveBeenCalled();
  });

  // ── the production failure, end to end ────────────────────────────────────
  // 08/18 at #25 Sacramento Senior Living: the shift was Winna Toka's when the
  // link was minted on 08/17 and was handed to Walesi Vakararawa afterwards.
  // Walesi had no link at all, and pressing Resend answered "A time log link was
  // already issued for this shift" — the dispatcher refusing on Winna's row.
  it('MINTS on a reassigned shift, retiring the previous holder’s row and saying whose it was', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-prev', token: 't-prev', status: 'issued', valid_until: FUTURE, staff_id: 'staff-2', sent_at: PAST },
    ]);
    mock.staff.mockImplementation((q) => Promise.resolve(
      q?.id === 'staff-2'
        ? [{ id: 'staff-2', first_name: 'Winna', last_name: 'Toka' }]
        : [{ id: STAFF, first_name: 'Hellen', last_name: 'Conteh', contact_email: 'hellen@example.com', email_bounced_at: null }],
    ));

    const res = await resendTimesheetLink(row);

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('minted');
    expect(res.why).toBe('reassigned');
    expect(res.message).toContain('Winna Toka');
    expect(res.message).toContain('first link for this shift');
    // Retired: status only. sent_at must survive — a revoked row with sent_at
    // NULL is the signature of a FAILED send and blocks the hourly sweep. So
    // must valid_until: enforce_timesheet_link_grace owns that column.
    expect(mock.update).toHaveBeenCalledTimes(1);
    const [table, patch, filters] = mock.update.mock.calls[0];
    expect(table).toBe('timesheet_link');
    expect(patch).toEqual({ status: 'revoked' });
    expect(filters).toEqual({ id: 'l-prev', status: 'issued' });
    expect(mock.sendLinkNow).toHaveBeenCalledWith(ASSIGNMENT);
  });

  it('retires her own lapsed row so the mint is not refused as link_exists', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-old', token: 't-old', status: 'issued', valid_until: PAST, staff_id: STAFF, sent_at: PAST },
    ]);
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(true);
    expect(res.why).toBe('expired');
    expect(res.message).toContain('had expired');
    expect(mock.update.mock.calls[0][2]).toEqual({ id: 'l-old', status: 'issued' });
  });

  it('re-sending a LIVE token stamps the delivery columns but never moves the token or its dates', async () => {
    // PR #679: reuse leaves the token, valid_until and sent_at exactly as they
    // are — her older email keeps working. What it DOES now do (this PR) is record
    // that an email went out, so the Link column can show the re-send: it writes
    // last_emailed_at + email_count and nothing else.
    mock.links.mockResolvedValue([
      { id: 'l-1', token: 't-live', status: 'issued', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST, email_count: 1 },
    ]);
    const res = await resendTimesheetLink(row);
    expect(res.mode).toBe('reused');
    expect(retireWrites()).toHaveLength(0);
    expect(stampWrites()).toHaveLength(1);
    const [table, patch, filters] = stampWrites()[0];
    expect(table).toBe('timesheet_link');
    // email_count read at 1 → written 2, guarded on the 1 it was read at.
    expect(patch.email_count).toBe(2);
    expect(typeof patch.last_emailed_at).toBe('string');
    expect(filters).toEqual({ id: 'l-1', email_count: 1 });
    stampTouchesOnlyDeliveryColumns();
  });

  it('sends NOTHING when the retire fails — no half-done state', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-old', token: 't-old', status: 'issued', valid_until: PAST, staff_id: STAFF, sent_at: PAST },
    ]);
    mock.update.mockResolvedValue({ data: null, error: { message: 'nope' } });
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('retire_failed');
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
  });

  it('loses the race rather than minting twice when two people press Resend', async () => {
    // The guard is `.eq('status', <what we read>)`: the second presser updates
    // zero rows and is told so, instead of both minting a token.
    mock.links.mockResolvedValue([
      { id: 'l-old', token: 't-old', status: 'issued', valid_until: PAST, staff_id: STAFF, sent_at: PAST },
    ]);
    mock.update.mockResolvedValue({ data: [], error: null });
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('retire_raced');
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
  });

  it('refuses a link already USED by the caregiver who held the shift first', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-u', token: 't-u', status: 'used', valid_until: PAST, staff_id: 'staff-2', sent_at: PAST },
    ]);
    mock.staff.mockImplementation((q) => Promise.resolve(
      q?.id === 'staff-2'
        ? [{ id: 'staff-2', first_name: 'Winna', last_name: 'Toka' }]
        : [{ id: STAFF, first_name: 'Hellen', last_name: 'Conteh', contact_email: 'hellen@example.com', email_bounced_at: null }],
    ));
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('link_already_used');
    expect(res.message).toContain('Winna Toka');
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
  });

  it('refuses an orphan row — a timecard with no shift has nothing to link to', async () => {
    // #677. The row builder falls back to the TIMECARD's id for assignmentId, so
    // without this guard the lookup misses and the office is told to refresh a
    // board that never had the shift.
    const res = await resendTimesheetLink({ ...row, noShift: true });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('no_shift');
    expect(res.message).toContain('no shift on the schedule');
    // Nothing was even read: no shift means no send, no probe, no write.
    expect(mock.assignment).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
  });

  it('never leaves a refusal without words', async () => {
    mock.staff.mockResolvedValue([{ id: STAFF, first_name: 'Hellen', contact_email: '' }]);
    const res = await resendTimesheetLink(row);
    expect(res.message).toBeTruthy();
    expect(res.message).not.toContain('no_email');
    expect(res.title).toContain('Service Log');
  });
});

// ── THE PERIOD'S OWN CLOCK ──────────────────────────────────────────────────
describe('periodLockState — status AND lock_at, the two things the portal reads', () => {
  it('is open while lock_at is ahead', () => {
    expect(periodLockState(openPeriod())).toBe('open');
  });
  it('is lapsed once lock_at has passed, even though status still says open', () => {
    expect(periodLockState(lapsedPeriod())).toBe('lapsed');
  });
  it('is closed when status is not open, whatever the clock says', () => {
    expect(periodLockState(openPeriod({ status: 'locked' }))).toBe('closed');
    expect(periodLockState(lapsedPeriod({ status: 'finalized' }))).toBe('closed');
  });
  it('is none with no period, and open on a lock it cannot read', () => {
    expect(periodLockState(null)).toBe('none');
    expect(periodLockState(openPeriod({ lock_at: null }))).toBe('open');
    expect(periodLockState(openPeriod({ lock_at: 'not a date' }))).toBe('open');
  });
  it('reopens for 48 hours from NOW, not from the old lock', () => {
    const now = Date.parse('2026-09-09T21:00:00Z');
    expect(reopenLockAt(now)).toBe(new Date(now + 48 * 3600 * 1000).toISOString());
    expect(REOPEN_HOURS).toBe(48);
  });
  it('warns that a reopen is period-wide and may cost a correction payment', () => {
    const m = reopenWarningMessage(lapsedPeriod({ lock_at: '2026-09-06T13:59:00Z' }));
    expect(m).toMatch(/^This pay period closed on Sep 6, 2026, 6:59 AM PT\./);
    expect(m).toContain('lets anyone in the period submit');
    expect(m).toContain('correction payment');
  });
  it('says when the link is valid until, in Pacific time, and nothing when unknown', () => {
    expect(validUntilSentence('2026-09-11T21:30:00Z')).toBe('Valid until Sep 11, 2026, 2:30 PM PT.');
    expect(validUntilSentence(null)).toBe('');
  });
});

// ── THE CASE THAT FAILED ON 2026-09-09 ──────────────────────────────────────
// Four past-due days, links delivered, every one reading "period closed".
// Extending the links by hand did nothing: the portal gates on pay_period.lock_at
// as well, and a link minted into a lapsed period is born expired.
describe('resendTimesheetLink — the pay period gate', () => {
  it('expired link, period OPEN: mints, no period write, and reports the stored expiry', async () => {
    mock.links
      .mockResolvedValueOnce([liveLink({ valid_until: PAST })])                       // before the mint
      .mockResolvedValueOnce([liveLink({ valid_until: PAST, status: 'revoked' }), mintedLink()]); // read-back
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe('minted');
    expect(res.validUntil).toBe(FUTURE);
    expect(res.reopenedUntil).toBeNull();
    expect(res.message).toContain('the earlier email no longer works');
    expect(res.message).toContain('Valid until ');
    expect(res.message).not.toContain('reopened');
    expect(writesTo('pay_period')).toHaveLength(0);
    expect(mock.activity).not.toHaveBeenCalled();
    noWriteEverTouchesValidUntil();
  });

  it('expired link, period LOCKED: stops and asks — nothing written, nothing sent', async () => {
    mock.payPeriod.mockResolvedValue([lapsedPeriod()]);
    mock.links.mockResolvedValue([liveLink({ valid_until: PAST })]);
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.needsReopen).toBe(true);
    expect(res.reason).toBe('period_lock_lapsed');
    expect(res.period).toEqual({ id: PERIOD, period_start: '2026-08-15', period_end: '2026-08-28', lock_at: PAST });
    expect(res.message).toContain('Reopening it lets anyone in the period submit');
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
    expect(mock.invoke).not.toHaveBeenCalled();
    expect(mock.activity).not.toHaveBeenCalled();
  });

  it('a bare `reopenPeriod` without confirmed:true is not a confirmation', async () => {
    mock.payPeriod.mockResolvedValue([lapsedPeriod()]);
    mock.links.mockResolvedValue([liveLink({ valid_until: PAST })]);
    const res = await resendTimesheetLink(row, { reopenPeriod: { reason: 'x' } });
    expect(res.needsReopen).toBe(true);
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
  });

  it('expired link, period LOCKED, confirmed: moves lock_at 48 h out, records who and why, then mints inside the window', async () => {
    mock.payPeriod.mockResolvedValue([lapsedPeriod()]);
    mock.links
      .mockResolvedValueOnce([liveLink({ valid_until: PAST })])
      .mockResolvedValueOnce([liveLink({ valid_until: PAST, status: 'revoked' }), mintedLink()]);
    const before = Date.now();
    const res = await resendTimesheetLink(row, REOPEN);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe('minted');
    expect(res.why).toBe('expired');

    // The period write: guarded on the lock it was read at, lock_at only.
    const pp = writesTo('pay_period');
    expect(pp).toHaveLength(1);
    const [, patch, filters] = pp[0];
    expect(Object.keys(patch)).toEqual(['lock_at']);
    expect(filters).toEqual({ id: PERIOD, lock_at: PAST });
    const newLock = Date.parse(patch.lock_at);
    expect(newLock).toBeGreaterThanOrEqual(before + 48 * 3600 * 1000 - 5000);
    expect(newLock).toBeLessThanOrEqual(Date.now() + 48 * 3600 * 1000);
    expect(res.reopenedUntil).toBe(patch.lock_at);
    expect(res.message).toContain('The pay period was reopened until ');

    // The record: who, which period, from what lock to what, whose shift, why.
    expect(mock.activity).toHaveBeenCalledTimes(1);
    const rec = mock.activity.mock.calls[0][0];
    expect(rec.action_type).toBe('pay_period_reopened');
    expect(rec.entity_type).toBe('PayPeriod');
    expect(rec.entity_id).toBe(PERIOD);
    expect(rec.user_email).toBe('office@example.com');
    expect(rec.description).toContain('2026-08-15 – 2026-08-28');
    expect(rec.description).toContain('Hellen Conteh');
    expect(rec.description).toContain('2026-08-24');
    expect(rec.description).toContain('Reason: Caregiver in the office with four past-due days');

    // Order: the reopen happens BEFORE the mint, so the trigger sees the open window.
    const reopenOrder = mock.update.mock.invocationCallOrder[pp.length - 1];
    expect(mock.sendLinkNow.mock.invocationCallOrder[0]).toBeGreaterThan(reopenOrder);
    // Her lapsed row was retired (#697) and the dispatcher minted.
    expect(retireWrites()).toEqual([['timesheet_link', { status: 'revoked' }, { id: 'l-1', status: 'issued' }]]);
    // The freshly minted link was then stamped as emailed — delivery columns only.
    expect(stampWrites()).toHaveLength(1);
    stampTouchesOnlyDeliveryColumns();
    expect(mock.sendLinkNow).toHaveBeenCalledWith(ASSIGNMENT);
    noWriteEverTouchesValidUntil();
  });

  it('LIVE link, period LOCKED: the same gate — a working token re-sent into a closed period opens a page that refuses', async () => {
    // The 2026-09-09 shape exactly: links extended by hand, period still closed.
    mock.payPeriod.mockResolvedValue([lapsedPeriod()]);
    mock.links.mockResolvedValue([liveLink()]);
    const asked = await resendTimesheetLink(row);
    expect(asked.needsReopen).toBe(true);
    expect(mock.invoke).not.toHaveBeenCalled();

    const res = await resendTimesheetLink(row, REOPEN);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe('reused');
    // The same token, nothing revoked (#679) — only the period moved, plus the
    // delivery stamp that records the re-send went out.
    expect(mock.invoke.mock.calls[0][1].body_html).toContain('https://golden.example/t/t-live');
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
    expect(retireWrites()).toHaveLength(0);
    expect(stampWrites()).toHaveLength(1);
    stampTouchesOnlyDeliveryColumns();
    expect(writesTo('pay_period')).toHaveLength(1);
    expect(res.message).toMatch(/^Sent again — the earlier email still works too\. Valid until .* The pay period was reopened until /);
    noWriteEverTouchesValidUntil();
  });

  it('live link, period OPEN: re-sends the same token and says nothing about periods (#679)', async () => {
    mock.links.mockResolvedValue([liveLink()]);
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe('reused');
    expect(res.reopenedUntil).toBeNull();
    expect(res.message).not.toContain('reopened');
    // No retire and no period write — only the delivery stamp.
    expect(retireWrites()).toHaveLength(0);
    expect(writesTo('pay_period')).toHaveLength(0);
    expect(stampWrites()).toHaveLength(1);
    stampTouchesOnlyDeliveryColumns();
    expect(mock.activity).not.toHaveBeenCalled();
  });

  it('loses the reopen race rather than sending a link into a period someone else just changed', async () => {
    mock.payPeriod.mockResolvedValue([lapsedPeriod()]);
    mock.links.mockResolvedValue([liveLink({ valid_until: PAST })]);
    mock.update.mockImplementation((table) => Promise.resolve({ data: table === 'pay_period' ? [] : [{ id: 'x' }], error: null }));
    const res = await resendTimesheetLink(row, REOPEN);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('reopen_raced');
    expect(res.message).toContain('nothing was sent');
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
    expect(mock.invoke).not.toHaveBeenCalled();
    expect(mock.activity).not.toHaveBeenCalled();
    // The retire is AFTER the gate, so a lost reopen leaves her row untouched too.
    expect(writesTo('timesheet_link')).toHaveLength(0);
  });

  it('a failed reopen sends nothing — a link minted into a closed period is dead on arrival', async () => {
    mock.payPeriod.mockResolvedValue([lapsedPeriod()]);
    mock.links.mockResolvedValue([]);
    mock.update.mockResolvedValue({ data: null, error: { message: 'permission denied for table pay_period' } });
    const res = await resendTimesheetLink(row, REOPEN);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('reopen_failed');
    expect(res.message).toContain('permission denied for table pay_period');
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
  });

  it('a send that fails AFTER the reopen says the period is open anyway', async () => {
    mock.payPeriod.mockResolvedValue([lapsedPeriod()]);
    mock.links.mockResolvedValue([]);
    mock.sendLinkNow.mockResolvedValue({ ok: true, sent: 0, skipped: 1, reason: 'no_resend_key', results: [] });
    const res = await resendTimesheetLink(row, REOPEN);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('no_resend_key');
    expect(res.message).toContain('The pay period was reopened until ');
    expect(res.message).toContain('even though nothing was sent');
    expect(writesTo('pay_period')).toHaveLength(1);
    expect(mock.activity).toHaveBeenCalledTimes(1);
  });

  it('still refuses a finalized period outright — the trigger ignores non-open periods, so a reopen would do nothing', async () => {
    mock.payPeriod.mockResolvedValue([lapsedPeriod({ status: 'locked' })]);
    mock.links.mockResolvedValue([liveLink({ valid_until: PAST })]);
    const res = await resendTimesheetLink(row, REOPEN);
    expect(res.ok).toBe(false);
    expect(res.needsReopen).toBeUndefined();
    expect(res.reason).toBe('period_closed');
    expect(mock.update).not.toHaveBeenCalled();
  });

  it('never asks to reopen a payroll for a shift it must refuse anyway', async () => {
    mock.payPeriod.mockResolvedValue([lapsedPeriod()]);

    mock.assignment.mockResolvedValue([shiftRow({ status: 'cancelled' })]);
    expect((await resendTimesheetLink(row)).reason).toBe('shift_cancelled');

    mock.assignment.mockResolvedValue([shiftRow()]);
    expect((await resendTimesheetLink({ ...row, noShift: true })).reason).toBe('no_shift');

    mock.timecard.mockResolvedValue([{ id: 'tc-1', status: 'rejected' }]);
    expect((await resendTimesheetLink(row)).reason).toBe('already_submitted');
    mock.timecard.mockResolvedValue([]);

    mock.links.mockResolvedValue([liveLink({ id: 'l-used', status: 'used', valid_until: PAST })]);
    expect((await resendTimesheetLink(row)).reason).toBe('link_already_used');

    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.sendLinkNow).not.toHaveBeenCalled();
    expect(mock.invoke).not.toHaveBeenCalled();
  });

  it('reports a link that came back already expired as a FAILURE, not a send', async () => {
    // No period row covers the date: the trigger falls back to shift_end + 24 h,
    // which for a shift that ended two hours ago is still ahead — but a row
    // that reads back dead must never be reported as "sent".
    mock.payPeriod.mockResolvedValue([]);
    mock.links
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([mintedLink({ valid_until: PAST })]);
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('link_born_expired');
    expect(res.message).toContain('already expired');
    expect(res.message).toContain('No pay period covers this date');
  });

  it('does not mistake the row it just retired for the new one', async () => {
    // The read-back returns the same rows as before (a stale replica, say): the
    // retired row still carries its dead valid_until. It is a KNOWN id, so it is
    // not the new link, and the expiry is simply not reported.
    mock.links.mockResolvedValue([liveLink({ valid_until: PAST })]);
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(true);
    expect(res.validUntil).toBeNull();
    expect(res.message).not.toContain('Valid until');
  });
});
