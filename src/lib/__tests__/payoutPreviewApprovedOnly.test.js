import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const MIG = readFileSync(
  new URL('../../../supabase/migrations/20261218124100_payout_preview_approved_only_cleanup.sql', import.meta.url),
  'utf8',
);

describe('payout preview: approved reports only, rejected reports gone (2026-12-17)', () => {
  it('never pays a scheduled day that has no time report', () => {
    expect(MIG).toContain("union all select sid, fid, wd, 'schedule'::text src, 0 from sched");
    expect(MIG).not.toContain('case when v_require then 0 else 1 end');
  });
  it('lists only pending reports, never rejected ones', () => {
    expect(MIG).toContain("and t5.status = 'pending'");
    expect(MIG).not.toContain("t5.status in ('pending','rejected')");
  });
  it('does not count a day whose only report was rejected as open', () => {
    expect(MIG).toMatch(/tr\.status = 'rejected'/);
  });
  it('keeps the signature and the payroll-tier check', () => {
    expect(MIG).toContain('CREATE OR REPLACE FUNCTION public.get_period_payout_preview(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)');
    expect(MIG).toContain('if not (select public.can_run_payout()) then');
  });
  it('deletes only the one named, unapplied adjustment', () => {
    expect(MIG).toContain("where id = 'fac53a1c-cb65-4acd-97d7-b0beed4ba18a'");
    expect(MIG).toContain('and applied = false');
    expect((MIG.match(/delete from/gi) || []).length).toBe(1);
  });
});
