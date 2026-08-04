import { describe, it, expect, vi, beforeEach } from 'vitest';

// ============================================================================
// Telling the caregiver what the office decided — and what happens when we
// can't. Three properties matter more than the wording:
//
//   1. The decision has ALREADY landed before this module runs, and this module
//      never touches time_off. A mail failure therefore cannot roll back an
//      acknowledgement or a conflict.
//   2. A caregiver with no email (or a bouncing one) is NEVER silently dropped:
//      the office gets a follow-up task flagged "(NO EMAIL)" telling them to
//      phone. A conflict nobody delivered is an uncovered home.
//   3. The email goes out as that caregiver's OWN LLC, never the parent company.
// ============================================================================

const mock = {
  taskCreate: vi.fn(),
  staffFilter: vi.fn(),
  facilityFilter: vi.fn(),
  llcSenderFilter: vi.fn(),
  threadFilter: vi.fn(),
  threadCreate: vi.fn(),
  invoke: vi.fn(),
  // Present ONLY so the test can prove they are never called: this module must
  // not write to (or re-decide) a notice.
  timeOffUpdate: vi.fn(),
};

vi.mock('@/api/base44Client', () => ({
  base44: {
    entities: {
      Task: { create: (...a) => mock.taskCreate(...a) },
      Staff: { filter: (...a) => mock.staffFilter(...a) },
      Facility: { filter: (...a) => mock.facilityFilter(...a) },
      LlcSender: { filter: (...a) => mock.llcSenderFilter(...a) },
      TimeOff: { update: (...a) => mock.timeOffUpdate(...a) },
      CommunicationThread: {
        filter: (...a) => mock.threadFilter(...a),
        create: (...a) => mock.threadCreate(...a),
      },
    },
    functions: { invoke: (...a) => mock.invoke(...a) },
  },
}));

import { notifyUnavailabilityDecision, NOT_TOLD } from '@/lib/unavailabilityNotify';

// Two LLCs, as unrelated to each other as they are to the parent company.
const LOVING_LEGACY = {
  llc_id: 'LLC-0002',
  display_name: 'Loving Legacy Care',
  from_address: 'care@lovinglegacycare.com',
  reply_to: 'care@lovinglegacycare.com',
  email_variant: 'card',
  brand_color: '#134C3F',
  is_active: true,
};
const SAC_SENIOR_LIVING = {
  llc_id: 'LLC-0010',
  display_name: 'Sacramento Senior Living',
  from_address: 'hello@sacramentoseniorliving.org',
  reply_to: 'hello@sacramentoseniorliving.org',
  email_variant: 'receipt',
  brand_color: '#3B2A6B',
  is_active: true,
};

// A decided queue row, already enriched by fetchUnavailabilityQueue.
const rowFor = (over = {}) => ({
  id: 'notice-1',
  staff_id: 's1',
  staffName: 'Dana Lopez',
  homeId: 'f1',
  homeName: 'H4 Almond',
  starts_on: '2026-08-12',
  ends_on: '2026-08-14',
  contactEmail: 'dana@example.com',
  emailBouncedAt: null,
  emailReachable: true,
  ...over,
});
const USER = { id: 'u-reviewer' };
const DATES = 'Aug 12, 2026 – Aug 14, 2026';

beforeEach(() => {
  Object.values(mock).forEach((fn) => fn.mockReset());
  mock.taskCreate.mockImplementation(async (payload) => ({ id: 'task1', ...payload }));
  mock.staffFilter.mockResolvedValue([]);
  mock.facilityFilter.mockResolvedValue([{ id: 'f1', llc_id: 'LLC-0002' }]);
  mock.llcSenderFilter.mockResolvedValue([LOVING_LEGACY]);
  mock.threadFilter.mockResolvedValue([]);
  mock.threadCreate.mockResolvedValue({ id: 'thread1' });
  mock.invoke.mockResolvedValue({ data: { ok: true } });
});

describe('caregiver WITH a working email', () => {
  it('sends the acknowledgement as their own LLC and creates no follow-up task', async () => {
    const res = await notifyUnavailabilityDecision({
      row: rowFor(), kind: 'acknowledged', note: 'Got it, thanks.', user: USER,
    });

    expect(res).toMatchObject({ emailed: true, reason: null, taskId: null, llcResolved: true });
    expect(mock.invoke).toHaveBeenCalledTimes(1);
    const [fnName, body] = mock.invoke.mock.calls[0];
    expect(fnName).toBe('crmSendMessage');
    expect(body.to_email).toBe('dana@example.com');
    expect(body.from_email).toBe('care@lovinglegacycare.com');
    expect(body.from_display_name).toBe('Loving Legacy Care');
    expect(body.reply_to_email).toBe('care@lovinglegacycare.com');
    expect(body.subject).toBe(`Acknowledged — ${DATES}`);
    expect(body.text).toContain("that's noted");
    expect(body.body_html).toContain('Loving Legacy Care');
    // Nothing to chase — the caregiver was told.
    expect(mock.taskCreate).not.toHaveBeenCalled();
  });

  it('sends the conflict with the office note verbatim and an unmistakable subject', async () => {
    const note = "You're the only caregiver at H4 those two days — can we talk about the 12th?";
    const res = await notifyUnavailabilityDecision({
      row: rowFor(), kind: 'conflict', note, user: USER,
    });

    expect(res.emailed).toBe(true);
    const body = mock.invoke.mock.calls[0][1];
    expect(body.subject).toBe(`Coverage conflict — ${DATES} is not settled`);
    expect(body.subject).not.toContain('Acknowledged');
    expect(body.text).toContain(note);
    expect(body.text).toContain('speak to your home director');
    expect(body.body_html).toContain('What the office says:');
    expect(mock.taskCreate).not.toHaveBeenCalled();
  });

  it('uses the OTHER LLC\'s identity for a caregiver at the other home', async () => {
    mock.facilityFilter.mockResolvedValue([{ id: 'f9', llc_id: 'LLC-0010' }]);
    mock.llcSenderFilter.mockResolvedValue([SAC_SENIOR_LIVING]);

    await notifyUnavailabilityDecision({
      row: rowFor({ homeId: 'f9' }), kind: 'conflict', note: 'No cover that weekend.', user: USER,
    });

    const body = mock.invoke.mock.calls[0][1];
    expect(body.from_email).toBe('hello@sacramentoseniorliving.org');
    expect(body.from_display_name).toBe('Sacramento Senior Living');
    expect(body.body_html).toContain('#3B2A6B');
    expect(body.body_html).not.toContain('Loving Legacy Care');
    expect(body.from_display_name).not.toMatch(/sacramento senior care/i);
  });

  it('logs the send against a hidden thread that no inbox query can see', async () => {
    await notifyUnavailabilityDecision({ row: rowFor(), kind: 'acknowledged', note: '', user: USER });
    const thread = mock.threadCreate.mock.calls[0][0];
    expect(thread.external_thread_key).toBe('unavailability_notice-1');
    // Not personal / team / internal — a caregiver's unavailability must not
    // land in a shared mailbox.
    expect(['personal', 'team', 'internal']).not.toContain(thread.inbox_type);
    expect(mock.invoke.mock.calls[0][1].thread_id).toBe('thread1');
  });
});

describe('caregiver with NO email — the decision still lands, the office is told', () => {
  it('skips the send and flags a NO EMAIL follow-up task', async () => {
    const res = await notifyUnavailabilityDecision({
      row: rowFor({ contactEmail: '', emailReachable: false }),
      kind: 'acknowledged', note: null, user: USER,
    });

    expect(res.emailed).toBe(false);
    expect(res.reason).toBe(NOT_TOLD.NO_ADDRESS);
    expect(mock.invoke).not.toHaveBeenCalled();

    expect(mock.taskCreate).toHaveBeenCalledTimes(1);
    const task = mock.taskCreate.mock.calls[0][0];
    expect(task.title).toBe(`Follow up (NO EMAIL): unavailability acknowledged — Dana Lopez ${DATES}`);
    expect(task.assigned_to).toBe('u-reviewer');
    expect(task.assigned_by).toBe('u-reviewer');
    expect(task.facility_id).toBe('f1');
    expect(task.source).toBe('unavailability_decision');
    expect(task.acceptance_criteria).toContain('has NOT been told');
    expect(res.taskId).toBe('task1');
  });

  it('an undelivered CONFLICT is high priority, due today, and says to call them', async () => {
    const res = await notifyUnavailabilityDecision({
      row: rowFor({ contactEmail: '', emailReachable: false }),
      kind: 'conflict', note: 'No cover on the 13th.', user: USER,
    });

    expect(res.emailed).toBe(false);
    const task = mock.taskCreate.mock.calls[0][0];
    expect(task.title).toBe(`Follow up (NO EMAIL): coverage conflict — Dana Lopez ${DATES}`);
    expect(task.priority).toBe('high');
    expect(task.acceptance_criteria).toContain('Call them');
    // The reason a conflict cannot wait until tomorrow: they will assume it's
    // settled and not come in.
    expect(task.acceptance_criteria).toContain('will assume');
    // Due today, not tomorrow — an undelivered conflict stops being fixable
    // once the date arrives.
    expect(task.due_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const ack = await notifyUnavailabilityDecision({
      row: rowFor({ contactEmail: '', emailReachable: false }),
      kind: 'acknowledged', note: null, user: USER,
    });
    expect(ack.emailed).toBe(false);
    const ackTask = mock.taskCreate.mock.calls[1][0];
    expect(ackTask.priority).toBe('normal');
    expect(ackTask.due_date > task.due_date).toBe(true);
  });

  it('treats a hard-bounced address exactly like no address at all', async () => {
    const res = await notifyUnavailabilityDecision({
      row: rowFor({ emailBouncedAt: '2026-06-01T12:00:00Z', emailReachable: false }),
      kind: 'conflict', note: 'No cover.', user: USER,
    });
    expect(res.emailed).toBe(false);
    expect(res.reason).toBe(NOT_TOLD.BOUNCING);
    expect(mock.invoke).not.toHaveBeenCalled();
    expect(mock.taskCreate.mock.calls[0][0].title).toContain('(NO EMAIL)');
    expect(mock.taskCreate.mock.calls[0][0].acceptance_criteria).toContain('hard-bouncing');
  });

  it('falls back to a staff lookup when the row was not enriched', async () => {
    mock.staffFilter.mockResolvedValue([
      { id: 's1', first_name: 'Dana', last_name: 'Lopez', contact_email: '', email_bounced_at: null },
    ]);
    const row = rowFor();
    delete row.contactEmail;
    delete row.emailBouncedAt;

    const res = await notifyUnavailabilityDecision({ row, kind: 'conflict', note: 'No cover.', user: USER });
    expect(mock.staffFilter).toHaveBeenCalledWith({ id: 's1' });
    expect(res.emailed).toBe(false);
    expect(res.reason).toBe(NOT_TOLD.NO_ADDRESS);
  });
});

describe('a mail failure never undoes the decision', () => {
  it('swallows a send error, reports it, and flags the office to call', async () => {
    mock.invoke.mockRejectedValue(new Error('Resend 503'));

    const res = await notifyUnavailabilityDecision({
      row: rowFor(), kind: 'conflict', note: 'No cover on the 13th.', user: USER,
    });

    // Did not throw…
    expect(res.emailed).toBe(false);
    expect(res.reason).toBe(NOT_TOLD.SEND_FAILED);
    // …did not touch the notice…
    expect(mock.timeOffUpdate).not.toHaveBeenCalled();
    // …and the caregiver not being told is surfaced, not swallowed.
    expect(mock.taskCreate).toHaveBeenCalledTimes(1);
    expect(mock.taskCreate.mock.calls[0][0].title).toContain('(NO EMAIL)');
    expect(mock.taskCreate.mock.calls[0][0].acceptance_criteria).toContain('the send itself failed');
  });

  it('never writes to the notice, on any path', async () => {
    await notifyUnavailabilityDecision({ row: rowFor(), kind: 'acknowledged', note: 'ok', user: USER });
    await notifyUnavailabilityDecision({
      row: rowFor({ contactEmail: '' }), kind: 'conflict', note: 'no cover', user: USER,
    });
    expect(mock.timeOffUpdate).not.toHaveBeenCalled();
  });

  it('still resolves when even the follow-up task cannot be created', async () => {
    mock.taskCreate.mockRejectedValue(new Error('task table down'));
    const res = await notifyUnavailabilityDecision({
      row: rowFor({ contactEmail: '' }), kind: 'conflict', note: 'no cover', user: USER,
    });
    expect(res).toMatchObject({ emailed: false, taskId: null });
  });

  it('a thread-logging failure does not stop the email going out', async () => {
    mock.threadFilter.mockRejectedValue(new Error('thread lookup down'));
    mock.threadCreate.mockRejectedValue(new Error('thread create down'));
    const res = await notifyUnavailabilityDecision({
      row: rowFor(), kind: 'conflict', note: 'no cover', user: USER,
    });
    expect(res.emailed).toBe(true);
    expect(mock.invoke).toHaveBeenCalledTimes(1);
    expect(mock.invoke.mock.calls[0][1].thread_id).toBeUndefined();
  });
});

describe('sender identity resolution', () => {
  it('refuses a placeholder PENDING domain and falls back rather than dropping the send', async () => {
    mock.llcSenderFilter.mockResolvedValue([
      { ...LOVING_LEGACY, from_address: 'care@PENDING.com', reply_to: 'care@PENDING.com' },
    ]);
    const res = await notifyUnavailabilityDecision({
      row: rowFor(), kind: 'conflict', note: 'No cover.', user: USER,
    });
    // A conflict still gets delivered — but from the shared identity, and the
    // caller is told the LLC could not be resolved.
    expect(res.emailed).toBe(true);
    expect(res.llcResolved).toBe(false);
    expect(mock.invoke.mock.calls[0][1].from_email).not.toContain('PENDING');
  });

  it('still sends when the caregiver has no home on file', async () => {
    const res = await notifyUnavailabilityDecision({
      row: rowFor({ homeId: null }), kind: 'conflict', note: 'No cover.', user: USER,
    });
    expect(res.emailed).toBe(true);
    expect(res.llcResolved).toBe(false);
    expect(mock.facilityFilter).not.toHaveBeenCalled();
  });
});
