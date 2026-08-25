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
    },
    functions: { invoke: (...a) => mock.invoke(...a) },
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
  chooseResendLink,
  resendOutcomeMessage,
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

const row = { assignmentId: ASSIGNMENT, caregiverName: 'Hellen Conteh', docNoun: 'Service Log' };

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
  mock.payPeriod.mockResolvedValue([{ period_start: '2026-08-15', period_end: '2026-08-28', status: 'open' }]);
  mock.links.mockResolvedValue([]);
  mock.thread.mockResolvedValue([{ id: 'thr-1' }]);
  mock.invoke.mockResolvedValue({ data: { id: 'resend-abc' } });
  mock.sendLinkNow.mockResolvedValue({ ok: true, sent: 1, results: [{ to: 'hellen@example.com', resend_id: 'resend-new' }] });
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
describe('resendTimesheetLink', () => {
  it('RE-SENDS the live token: same url, no mint, nothing revoked', async () => {
    mock.links.mockResolvedValue([
      { id: 'l-1', token: 't-live', status: 'issued', valid_until: FUTURE, staff_id: STAFF, sent_at: PAST },
    ]);
    const res = await resendTimesheetLink(row);

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('reused');
    expect(res.message).toBe('Sent again — the earlier email still works too.');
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
  });

  it('reports a MINT with a null resend_email_id as a FAILURE, not a send', async () => {
    // The dispatcher writes sent_at and resend_email_id together. A null id is
    // the exact shape of the four rows that said "sent" and reached nobody.
    mock.sendLinkNow.mockResolvedValue({ ok: true, sent: 1, results: [{ to: 'hellen@example.com', resend_id: null }] });
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('send_unconfirmed');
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
    const start = new Date(Date.now() + 20 * 3600 * 1000).toISOString();
    const end = new Date(Date.now() + 44 * 3600 * 1000).toISOString();
    mock.assignment.mockResolvedValue([shiftRow({ shift_start: start, shift_end: end, service_date: '2026-08-26' })]);
    const res = await resendTimesheetLink(row);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('not_due_yet');
    expect(mock.invoke).not.toHaveBeenCalled();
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

  it('never leaves a refusal without words', async () => {
    mock.staff.mockResolvedValue([{ id: STAFF, first_name: 'Hellen', contact_email: '' }]);
    const res = await resendTimesheetLink(row);
    expect(res.message).toBeTruthy();
    expect(res.message).not.toContain('no_email');
    expect(res.title).toContain('Service Log');
  });
});
