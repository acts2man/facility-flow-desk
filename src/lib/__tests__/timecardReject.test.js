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
      CommunicationThread: {
        filter: (...a) => mock.threadFilter(...a),
        create: (...a) => mock.threadCreate(...a),
      },
    },
    functions: { invoke: (...a) => mock.invoke(...a) },
  },
}));

import { rejectTimecard } from '@/lib/timecardReject';

const TC = { id: 'tc1', staff_id: 's1', facility_id: 'f1', work_date: '2026-07-15' };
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
  }]);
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
