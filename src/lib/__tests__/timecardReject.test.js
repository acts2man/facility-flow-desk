import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the Supabase-backed client the orchestrator writes through. Every entity
// method is a spy so each test can assert exactly what was (and wasn't) called.
const mock = {
  timecardUpdate: vi.fn(),
  taskCreate: vi.fn(),
  staffFilter: vi.fn(),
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
    expect(body.subject).toContain('Timesheet returned');
    expect(body.text).toContain('Missing lunch break.');
    expect(body.text).toContain('Alpha Home');

    // 3. follow-up task assigned to the reviewer, due tomorrow, linked to the card.
    expect(mock.taskCreate).toHaveBeenCalledTimes(1);
    const task = mock.taskCreate.mock.calls[0][0];
    expect(task.title).toBe('Follow up: revised timesheet — Dana Lopez Jul 15, 2026');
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
    expect(task.title).toBe('Follow up (NO EMAIL): revised timesheet — Dana Lopez Jul 15, 2026');
    expect(task.source).toBe('timecard_reject');
    expect(task.timecard_id).toBe('tc1');

    expect(res.emailed).toBe(false);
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
