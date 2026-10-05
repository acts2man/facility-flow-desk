import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/supabaseClient', () => ({ supabase: { rpc: vi.fn() } }));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  laLocalToIso, isoToLaLocal, defaultDeadlineLocal, validateExtend, periodWarning,
  planWillWrite, ALREADY_PAID_WARNING,
} from '@/lib/timesheetLinkExtend';

const NOW = Date.parse('2026-10-05T20:00:00Z'); // 1:00 PM PDT

describe('Pacific wall time', () => {
  it('reads the picker value as Pacific, not browser time (PDT)', () => {
    expect(laLocalToIso('2026-10-08T23:59')).toBe('2026-10-09T06:59:00.000Z');
  });
  it('handles PST after the November change', () => {
    expect(laLocalToIso('2026-11-10T09:00')).toBe('2026-11-10T17:00:00.000Z');
  });
  it('round-trips', () => {
    expect(isoToLaLocal(laLocalToIso('2026-10-12T06:59'))).toBe('2026-10-12T06:59');
  });
  it('rejects junk', () => {
    expect(laLocalToIso('')).toBeNull();
    expect(laLocalToIso('2026-10-08')).toBeNull();
  });
  it('defaults to 3 days out at 11:59 PM Pacific', () => {
    expect(defaultDeadlineLocal(NOW)).toBe('2026-10-08T23:59');
  });
});

describe('validateExtend mirrors the RPC', () => {
  const ok = { deadlineLocal: '2026-10-08T23:59', reason: 'born expired', count: 2 };
  it('accepts a good request', () => expect(validateExtend(ok, NOW)).toBeNull());
  it('refuses no shifts', () => expect(validateExtend({ ...ok, count: 0 }, NOW)).toMatch(/at least one/));
  it('refuses a past date', () => expect(validateExtend({ ...ok, deadlineLocal: '2026-10-05T12:00' }, NOW)).toMatch(/future/));
  it('refuses more than 14 days out', () => expect(validateExtend({ ...ok, deadlineLocal: '2026-10-20T13:01' }, NOW)).toMatch(/14 days/));
  it('requires a reason', () => expect(validateExtend({ ...ok, reason: '  ' }, NOW)).toMatch(/reason/));
});

describe('periodWarning', () => {
  it('warns that a closed period still refuses at the portal', () => {
    expect(periodWarning({ period_status: 'locked', period_lock_at: '2026-10-04T13:59:00Z' }, null, NOW)).toMatch(/closed/);
  });
  it('warns when an open period lock has already passed', () => {
    expect(periodWarning({ period_status: 'open', period_lock_at: '2026-10-04T13:59:00Z' }, null, NOW)).toMatch(/lock has passed/);
  });
  it('warns when the deadline runs past the lock', () => {
    expect(periodWarning({ period_status: 'open', period_lock_at: '2026-10-07T13:59:00Z' }, '2026-10-09T06:59:00Z', NOW)).toMatch(/locks before/);
  });
  it('is quiet inside an open period', () => {
    expect(periodWarning({ period_status: 'open', period_lock_at: '2026-10-18T13:59:00Z' }, '2026-10-09T06:59:00Z', NOW)).toBeNull();
  });
});

describe('the action never emails', () => {
  it('only extend/create write', () => {
    expect(planWillWrite('extend')).toBe(true);
    expect(planWillWrite('create')).toBe(true);
    expect(planWillWrite('skip_used')).toBe(false);
  });
  it('carries the exact advance-paid warning', () => {
    expect(ALREADY_PAID_WARNING).toBe('Already paid this period. Signing this timesheet must not create another payment.');
  });
  it('neither the module nor the dialog calls a send path', () => {
    const root = join(__dirname, '..', '..');
    for (const f of ['lib/timesheetLinkExtend.js', 'components/timesheets/ExtendDeadlineDialog.jsx']) {
      const src = readFileSync(join(root, f), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      expect(src).not.toMatch(/resendTimesheetLink|issue-timesheet-links|functions\.invoke|sendEmail/);
    }
  });
  it('the migration never writes a money table or sends', () => {
    const sql = readFileSync(join(__dirname, '..', '..', '..', 'supabase', 'migrations', '20261005200639_extend_timesheet_links.sql'), 'utf8')
      .replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/\b(insert\s+into|update|delete\s+from)\s+(public\.)?(timecard|contractor_payment|check_register|pay_period)\b/i);
    expect(sql).not.toMatch(/net\.http_post|timesheet_link_dispatch/i);
  });
});
