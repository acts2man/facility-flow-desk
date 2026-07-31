import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the Supabase-backed client the orchestrator writes through. Every entity
// method is a spy so each test can assert exactly what was (and wasn't) called.
const mock = {
  timecardUpdate: vi.fn(),
  taskCreate: vi.fn(),
  staffFilter: vi.fn(),
  facilityFilter: vi.fn(),
  llcSenderFilter: vi.fn(),
  threadFilter: vi.fn(),
  threadCreate: vi.fn(),
  linkFilter: vi.fn(),
  assignmentFilter: vi.fn(),
  issueLink: vi.fn(),
  invoke: vi.fn(),
};

vi.mock('@/api/base44Client', () => ({
  base44: {
    entities: {
      Timecard: { update: (...a) => mock.timecardUpdate(...a) },
      Task: { create: (...a) => mock.taskCreate(...a) },
      Staff: { filter: (...a) => mock.staffFilter(...a) },
      Facility: { filter: (...a) => mock.facilityFilter(...a) },
      LlcSender: { filter: (...a) => mock.llcSenderFilter(...a) },
      TimesheetLink: { filter: (...a) => mock.linkFilter(...a) },
      ScheduleAssignment: { filter: (...a) => mock.assignmentFilter(...a) },
      CommunicationThread: {
        filter: (...a) => mock.threadFilter(...a),
        create: (...a) => mock.threadCreate(...a),
      },
    },
    functions: { invoke: (...a) => mock.invoke(...a) },
  },
}));

// The link re-issuer wraps the issue-timesheet-links dispatcher; stub the wrapper
// so no edge function is invoked from a unit test.
vi.mock('@/lib/timesheetLinkSend', () => ({
  issueCorrectionLink: (...a) => mock.issueLink(...a),
}));

import { rejectTimecard } from '@/lib/timecardReject';

const TC = { id: 'tc1', staff_id: 's1', facility_id: 'f1', work_date: '2026-07-15', schedule_assignment_id: 'sa1' };
const HOUR = 3600_000;
const future = (h) => new Date(Date.now() + h * HOUR).toISOString();
const past = (h) => new Date(Date.now() - h * HOUR).toISOString();
// The live portal_base_url for every LLC is its own bare domain (LLC-0010 is
// exactly this), so the URL never smuggles the word "timesheet" into an email.
const PORTAL = 'https://sacramentoseniorliving.org';
const baseRow = {
  tc: TC,
  caregiverName: 'Dana Lopez',
  homeName: 'Alpha Home',
  llcName: 'LLC One',
  workDate: '2026-07-15',
  facilityId: 'f1',
};
const USER = { id: 'u-reviewer' };

beforeEach(() => {
  Object.values(mock).forEach((fn) => fn.mockReset());
  mock.timecardUpdate.mockResolvedValue({});
  mock.taskCreate.mockImplementation(async (payload) => ({ id: 'task1', ...payload }));
  mock.staffFilter.mockResolvedValue([]);
  // Facility f1 belongs to an LLC whose caregiver-facing doc_noun is "Time Log"
  // and whose own verified sending identity is timelogs@sacramentoseniorliving.org.
  mock.facilityFilter.mockResolvedValue([{ id: 'f1', llc_id: 'LLC-0010' }]);
  mock.llcSenderFilter.mockResolvedValue([{
    llc_id: 'LLC-0010',
    display_name: 'Sacramento Senior Living',
    from_address: 'timelogs@sacramentoseniorliving.org',
    reply_to: 'timelogs@sacramentoseniorliving.org',
    doc_noun: 'Time Log',
    is_active: true,
    portal_base_url: PORTAL,
    brand_button: '#1F6F5C',
  }]);
  // Default: the caregiver still holds a LIVE link for this shift.
  mock.linkFilter.mockResolvedValue([
    { token: 'livetoken1', staff_id: 's1', status: 'issued', valid_until: future(6) },
  ]);
  mock.assignmentFilter.mockResolvedValue([{ id: 'sa1', shift_end: past(2) }]);
  mock.issueLink.mockResolvedValue(null);
  mock.threadFilter.mockResolvedValue([]);
  mock.threadCreate.mockResolvedValue({ id: 'thread1' });
  mock.invoke.mockResolvedValue({ data: { ok: true } });
});

describe('rejectTimecard — required comment', () => {
  it('throws and writes nothing when the comment is empty', async () => {
    await expect(rejectTimecard({ tc: TC, row: baseRow, comment: '   ', user: USER }))
      .rejects.toThrow(/comment is required/i);
    expect(mock.timecardUpdate).not.toHaveBeenCalled();
    expect(mock.taskCreate).not.toHaveBeenCalled();
    expect(mock.invoke).not.toHaveBeenCalled();
  });
});

describe('rejectTimecard — caregiver WITH email', () => {
  it('stamps rejection, emails the caregiver, and creates a linked task', async () => {
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    const res = await rejectTimecard({ tc: TC, row, comment: 'Missing lunch break.', user: USER });

    // 1. rejection written with reviewer-side fields (NOT dispute_note).
    expect(mock.timecardUpdate).toHaveBeenCalledTimes(1);
    const [tcId, patch] = mock.timecardUpdate.mock.calls[0];
    expect(tcId).toBe('tc1');
    expect(patch.status).toBe('rejected');
    expect(patch.rejection_note).toBe('Missing lunch break.');
    expect(patch.rejected_by).toBe('u-reviewer');
    expect(patch.rejected_at).toBeTruthy();
    expect(patch).not.toHaveProperty('dispute_note');

    // 2. email sent through the shared crm-send-messages sender, comment verbatim.
    expect(mock.invoke).toHaveBeenCalledTimes(1);
    const [fnName, body] = mock.invoke.mock.calls[0];
    expect(fnName).toBe('crmSendMessage');
    expect(body.to_email).toBe('dana@example.com');
    // Subject + body use the LLC's own doc_noun, never the word "timesheet".
    expect(body.subject).toBe('Time Log returned — Jul 15, 2026');
    // The sender is the LLC itself — the parent company must never appear.
    expect(body.from_email).toBe('timelogs@sacramentoseniorliving.org');
    expect(body.from_display_name).toBe('Sacramento Senior Living');
    expect(body.reply_to_email).toBe('timelogs@sacramentoseniorliving.org');
    expect(body.from_display_name).not.toMatch(/sacramento senior care/i);
    // The doc_noun is NOT appended to the from-name — the LLC's other caregiver
    // emails (link, receipt, reminder) don't append it either.
    expect(body.from_display_name).not.toContain('Time Log');
    expect(body.subject).not.toMatch(/timesheet/i);
    expect(body.text).not.toMatch(/timesheet/i);
    expect(body.text).toContain('Time Log');
    expect(body.text).toContain('Missing lunch break.');
    expect(body.text).toContain('Alpha Home');

    // 3. follow-up task assigned to the reviewer, due tomorrow, linked to the card.
    expect(mock.taskCreate).toHaveBeenCalledTimes(1);
    const task = mock.taskCreate.mock.calls[0][0];
    expect(task.title).toBe('Follow up: revised Time Log — Dana Lopez Jul 15, 2026');
    expect(task.title).not.toContain('NO EMAIL');
    expect(task.assigned_to).toBe('u-reviewer');
    expect(task.assigned_by).toBe('u-reviewer');
    expect(task.priority).toBe('normal');
    expect(task.source).toBe('timecard_reject');
    expect(task.facility_id).toBe('f1');
    expect(task.timecard_id).toBe('tc1');
    expect(task.description).toBe('Missing lunch break.');
    expect(task.acceptance_criteria).toBeTruthy();

    expect(res.emailed).toBe(true);
    expect(res.taskId).toBe('task1');
    expect(res.linked).toBe(true);
  });
});

// The email told caregivers to "correct and resubmit" while containing no URL
// and no button at all — there was no way to act on it.
describe('rejectTimecard — the email carries a usable link', () => {
  it('renders a real anchor button to the caregiver’s own timesheet', async () => {
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    const res = await rejectTimecard({ tc: TC, row, comment: 'Redo your breaks.', user: USER });

    const body = mock.invoke.mock.calls[0][1];
    const url = `${PORTAL}/t/livetoken1`;
    // A padded block anchor, not a bare URL in a sentence.
    expect(body.body_html).toContain(`<a href="${url}"`);
    expect(body.body_html).toMatch(/display:block/);
    expect(body.body_html).toMatch(/padding:16px/);
    expect(body.body_html).toContain('Open my Time Log');
    // Table-based, inline styles only — no external CSS, no web fonts.
    expect(body.body_html).toContain('role="presentation"');
    expect(body.body_html).not.toMatch(/<style|stylesheet|@import/i);
    // The plain-text part still carries the raw URL.
    expect(body.text).toContain(url);
    expect(res.linkUrl).toBe(url);
  });

  it('reuses a live token rather than issuing a new one', async () => {
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    expect(mock.issueLink).not.toHaveBeenCalled();
    expect(mock.invoke.mock.calls[0][1].body_html).toContain('/t/livetoken1');
  });

  it('never hands over another caregiver’s token', async () => {
    mock.linkFilter.mockResolvedValue([
      { token: 'someoneelse', staff_id: 's2', status: 'issued', valid_until: future(6) },
    ]);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    const body = mock.invoke.mock.calls[0][1];
    expect(body.body_html).not.toContain('someoneelse');
  });

  it('issues a fresh link when the only link is revoked', async () => {
    // A revoked token is dead in the portal — it must never be sent.
    mock.linkFilter.mockResolvedValue([
      { token: 'deadtoken', staff_id: 's1', status: 'revoked', valid_until: past(48) },
    ]);
    mock.issueLink.mockResolvedValue({ token: 'freshtoken', url: `${PORTAL}/t/freshtoken`, valid_until: future(20) });
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    const res = await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    expect(mock.issueLink).toHaveBeenCalledWith('sa1');
    const body = mock.invoke.mock.calls[0][1];
    expect(body.body_html).toContain('/t/freshtoken');
    expect(body.body_html).not.toContain('deadtoken');
    expect(res.linked).toBe(true);
  });

  it('issues a fresh link when there is no link at all', async () => {
    mock.linkFilter.mockResolvedValue([]);
    mock.issueLink.mockResolvedValue({ token: 'brandnew', url: `${PORTAL}/t/brandnew`, valid_until: future(20) });
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    expect(mock.issueLink).toHaveBeenCalledWith('sa1');
    expect(mock.invoke.mock.calls[0][1].body_html).toContain('/t/brandnew');
  });

  it('re-issues an expired link while a replacement would still be live', async () => {
    // Shift ended 2h ago → the grace trigger would stamp a replacement
    // shift_end + 24h, i.e. 22h in the future. Worth issuing.
    mock.linkFilter.mockResolvedValue([
      { token: 'oldtoken', staff_id: 's1', status: 'used', valid_until: past(1) },
    ]);
    mock.assignmentFilter.mockResolvedValue([{ id: 'sa1', shift_end: past(2) }]);
    mock.issueLink.mockResolvedValue({ token: 'replacement', url: `${PORTAL}/t/replacement`, valid_until: future(22) });
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    expect(mock.issueLink).toHaveBeenCalledWith('sa1');
    expect(mock.invoke.mock.calls[0][1].body_html).toContain('/t/replacement');
  });

  it('reuses an expired token when a replacement would be born just as expired', async () => {
    // Shift ended 4 days ago. enforce_timesheet_link_grace() sets
    // valid_until = shift_end + 24h unconditionally, so a "fresh" link would be
    // stamped 3 days in the past — identical to the one we already hold. Issuing
    // one would add a dead row and change nothing, so reuse instead. The token
    // still opens the portal's "returned" state, which expiry does not gate.
    mock.linkFilter.mockResolvedValue([
      { token: 'expiredbutok', staff_id: 's1', status: 'used', valid_until: past(72) },
    ]);
    mock.assignmentFilter.mockResolvedValue([{ id: 'sa1', shift_end: past(96) }]);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    const res = await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    expect(mock.issueLink).not.toHaveBeenCalled();
    expect(mock.invoke.mock.calls[0][1].body_html).toContain('/t/expiredbutok');
    expect(res.linked).toBe(true);
  });

  it('falls back to the surviving token when issuing fails', async () => {
    mock.linkFilter.mockResolvedValue([
      { token: 'oldtoken', staff_id: 's1', status: 'used', valid_until: past(1) },
    ]);
    mock.assignmentFilter.mockResolvedValue([{ id: 'sa1', shift_end: past(2) }]);
    mock.issueLink.mockResolvedValue(null); // dispatcher unavailable
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    const res = await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    expect(mock.invoke.mock.calls[0][1].body_html).toContain('/t/oldtoken');
    expect(res.linked).toBe(true);
  });
});

describe('rejectTimecard — when no link can be produced', () => {
  it('still sends the email, without a button, and flags the task NO LINK', async () => {
    mock.linkFilter.mockResolvedValue([]);
    mock.issueLink.mockResolvedValue(null);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    const res = await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    expect(mock.timecardUpdate).toHaveBeenCalledTimes(1); // rejection still written
    expect(mock.invoke).toHaveBeenCalledTimes(1);         // email still sent
    const body = mock.invoke.mock.calls[0][1];
    expect(body.body_html).not.toContain('<a href');
    // Never tell someone to resubmit with no way to do it.
    expect(body.text).not.toMatch(/resubmit it using/i);
    expect(body.text).toMatch(/reply to this email/i);

    const task = mock.taskCreate.mock.calls[0][0];
    expect(task.title).toBe('Follow up (NO LINK): revised Time Log — Dana Lopez Jul 15, 2026');
    expect(task.acceptance_criteria).toMatch(/no link could be produced/i);
    expect(res.linked).toBe(false);
    expect(res.emailed).toBe(true);
  });

  it('flags both gaps when there is no email AND no link', async () => {
    mock.linkFilter.mockResolvedValue([]);
    mock.issueLink.mockResolvedValue(null);
    const row = { ...baseRow, caregiverEmail: null };
    await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    const task = mock.taskCreate.mock.calls[0][0];
    expect(task.title).toBe('Follow up (NO EMAIL, NO LINK): revised Time Log — Dana Lopez Jul 15, 2026');
  });

  it('sends without a button when the LLC has no portal_base_url', async () => {
    mock.llcSenderFilter.mockResolvedValue([{
      llc_id: 'LLC-0010', display_name: 'Sacramento Senior Living',
      from_address: 'timelogs@sacramentoseniorliving.org', reply_to: 'timelogs@sacramentoseniorliving.org',
      doc_noun: 'Time Log', is_active: true, portal_base_url: null,
    }]);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    const res = await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    expect(mock.issueLink).not.toHaveBeenCalled(); // nowhere to point a token
    expect(mock.linkFilter).not.toHaveBeenCalled();
    expect(res.linked).toBe(false);
  });

  it('puts the link in the follow-up task so the reviewer can send it directly', async () => {
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    const task = mock.taskCreate.mock.calls[0][0];
    expect(task.acceptance_criteria).toContain(`${PORTAL}/t/livetoken1`);
  });
});

describe('rejectTimecard — caregiver with NO email', () => {
  it('still rejects and still creates a task, flagged NO EMAIL, with no send attempt', async () => {
    const row = { ...baseRow, caregiverEmail: null }; // explicit: no email on file
    const res = await rejectTimecard({ tc: TC, row, comment: 'Clock-out time wrong.', user: USER });

    expect(mock.timecardUpdate).toHaveBeenCalledTimes(1);   // rejection still written
    expect(mock.invoke).not.toHaveBeenCalled();             // no email attempted
    expect(mock.staffFilter).not.toHaveBeenCalled();        // row already told us: none

    expect(mock.taskCreate).toHaveBeenCalledTimes(1);       // task still created
    const task = mock.taskCreate.mock.calls[0][0];
    expect(task.title).toBe('Follow up (NO EMAIL): revised Time Log — Dana Lopez Jul 15, 2026');
    expect(task.source).toBe('timecard_reject');
    expect(task.timecard_id).toBe('tc1');

    expect(res.emailed).toBe(false);
  });
});

describe('rejectTimecard — doc_noun is per-LLC', () => {
  it('uses a different LLC’s doc_noun (Work Summary Report) throughout', async () => {
    mock.llcSenderFilter.mockResolvedValue([{
      llc_id: 'LLC-0003',
      display_name: 'Golden Heritage Senior Care',
      from_address: 'worksummaryreport@goldenheritagellc.com',
      reply_to: 'worksummaryreport@goldenheritagellc.com',
      doc_noun: 'Work Summary Report',
      is_active: true,
      portal_base_url: 'https://goldenheritagellc.com',
    }]);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Wrong home.', user: USER });

    const body = mock.invoke.mock.calls[0][1];
    expect(body.subject).toBe('Work Summary Report returned — Jul 15, 2026');
    expect(body.from_email).toBe('worksummaryreport@goldenheritagellc.com');
    expect(body.from_display_name).toBe('Golden Heritage Senior Care');
    expect(body.text).not.toMatch(/timesheet/i);
    const task = mock.taskCreate.mock.calls[0][0];
    expect(task.title).toBe('Follow up: revised Work Summary Report — Dana Lopez Jul 15, 2026');
  });

  it('falls back to "Timesheet" only when doc_noun is blank', async () => {
    mock.llcSenderFilter.mockResolvedValue([{
      llc_id: 'LLC-0010', display_name: 'x', from_address: 'a@x.com', reply_to: 'a@x.com', doc_noun: '   ', is_active: true,
    }]);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    const body = mock.invoke.mock.calls[0][1];
    expect(body.subject).toBe('Timesheet returned — Jul 15, 2026');
  });
});

// The twelve LLCs are presented to 1099 contractors as unrelated employers. A
// reject email that arrives from the parent company exposes the group, so the
// From identity must be the timecard's own LLC in every resolvable case, and the
// parent identity must only ever appear when there is nothing usable to send as.
describe('rejectTimecard — sender identity is the LLC, never the parent', () => {
  it('sends a Golden Residence rejection as Golden Residence', async () => {
    mock.facilityFilter.mockResolvedValue([{ id: 'f1', llc_id: 'LLC-0005' }]);
    mock.llcSenderFilter.mockResolvedValue([{
      llc_id: 'LLC-0005',
      display_name: 'Golden Residence Senior Care',
      from_address: 'activitylogs@goldenresidenceseniorcarellc.com',
      reply_to: 'activitylogs@goldenresidenceseniorcarellc.com',
      doc_noun: 'Activity Log',
      is_active: true,
    }]);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Please add your breaks.', user: USER });

    const body = mock.invoke.mock.calls[0][1];
    expect(body.from_email).toBe('activitylogs@goldenresidenceseniorcarellc.com');
    expect(body.from_display_name).toBe('Golden Residence Senior Care');
    expect(body.reply_to_email).toBe('activitylogs@goldenresidenceseniorcarellc.com');
    expect(body.subject).toBe('Activity Log returned — Jul 15, 2026');
    expect(JSON.stringify(body)).not.toMatch(/sacseniorcarecrm\.com/i);
    expect(JSON.stringify(body)).not.toMatch(/sacramento senior care/i);
  });

  it('falls back to the shared identity when the LLC has no sender row', async () => {
    mock.llcSenderFilter.mockResolvedValue([]);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    const res = await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    const body = mock.invoke.mock.calls[0][1];
    expect(body.from_email).toBe('support@sacseniorcarecrm.com');
    expect(body.from_display_name).toBe('Sacramento Senior Care');
    expect(body.reply_to_email).toBe('support@inbox.sacseniorcarecrm.com');
    // The rejection itself still lands — an unresolvable LLC never fails it.
    expect(mock.timecardUpdate).toHaveBeenCalledTimes(1);
    expect(res.emailed).toBe(true);
  });

  it('falls back rather than sending from an unverified "@PENDING.com" domain', async () => {
    mock.llcSenderFilter.mockResolvedValue([{
      llc_id: 'LLC-0015',
      display_name: 'Peaceful Living Senior Care',
      from_address: 'timesheets@PENDING.com',
      reply_to: 'peacefullivingseniorcarellc@gmail.com',
      doc_noun: 'Timesheet',
      is_active: true,
    }]);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    const body = mock.invoke.mock.calls[0][1];
    expect(body.from_email).toBe('support@sacseniorcarecrm.com');
    expect(body.from_email).not.toMatch(/pending/i);
  });

  it('falls back when the facility carries no llc_id', async () => {
    mock.facilityFilter.mockResolvedValue([{ id: 'f1', llc_id: null }]);
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    await rejectTimecard({ tc: TC, row, comment: 'Fix it.', user: USER });

    const body = mock.invoke.mock.calls[0][1];
    expect(body.from_email).toBe('support@sacseniorcarecrm.com');
    expect(body.from_display_name).toBe('Sacramento Senior Care');
    // With no LLC there is no doc_noun either — the shared default applies.
    expect(body.subject).toBe('Timesheet returned — Jul 15, 2026');
    expect(mock.llcSenderFilter).not.toHaveBeenCalled();
  });
});

describe('rejectTimecard — email failure is non-blocking', () => {
  it('rejection and task still succeed when the send throws', async () => {
    mock.invoke.mockRejectedValue(new Error('resend down'));
    const row = { ...baseRow, caregiverEmail: 'dana@example.com' };
    const res = await rejectTimecard({ tc: TC, row, comment: 'Fix breaks.', user: USER });

    expect(mock.timecardUpdate).toHaveBeenCalledTimes(1);
    expect(mock.taskCreate).toHaveBeenCalledTimes(1);
    // emailed reflects that we HAD an address and attempted a send, even though it failed.
    expect(res.emailed).toBe(true);
    expect(res.taskId).toBe('task1');
  });
});
