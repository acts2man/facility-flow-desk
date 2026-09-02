import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// The predicates in timesheetLinkGuards.ts are unit-tested next door. This file
// pins the WIRING, which is where the fix actually lives or dies:
//
//   1. the per-shift read must SELECT valid_until, or the new predicate has
//      nothing to test and silently reverts to today's behaviour;
//   2. decideIssue must be PASSED nowIso, for the same reason;
//   3. the bulk catch-up prune must NOT change — it serves the automatic sweep,
//      where isLiveLink semantics are deliberately unchanged;
//   4. the dispatch queue's targeted post must land on isAutomatic === false,
//      which is what makes it take the human path too.
//
// All four are one-line properties of source text that no unit test can observe.

const here = path.dirname(fileURLToPath(import.meta.url));
const strip = (p) => fs.readFileSync(path.resolve(here, p), 'utf8')
  .split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*|--)/.test(line))
  .join('\n');

const ISSUER = strip('../../../supabase/functions/issue-timesheet-links/index.ts');
const DISPATCH = strip('../../../supabase/migrations/20260902120100_timesheet_link_dispatch_queue.sql');

describe('the per-shift guard is fed what it needs', () => {
  it('selects valid_until on the per-shift link read', () => {
    expect(ISSUER).toContain('.select("id, status, sent_at, valid_until").eq("schedule_assignment_id", s.id)');
  });

  it('threads nowIso into decideIssue rather than letting it read the clock', () => {
    expect(ISSUER).toContain('decideIssue(priorLinks, { automatic: isAutomatic, nowIso })');
  });

  it('leaves the bulk catch-up prune alone', () => {
    // The prune serves the AUTOMATIC path. Widening it would make the hourly
    // sweep re-mint on lapsed rows, which is the August run-away all over again.
    expect(ISSUER).toContain('.select("schedule_assignment_id, status, sent_at").in("schedule_assignment_id", ids)');
    expect(ISSUER).toContain('if (isLiveLink(r as any)) live.add((r as any).schedule_assignment_id);');
  });
});

describe('the dispatch queue takes the human path', () => {
  // VERIFIED, not assumed. drain_timesheet_link_dispatch posts
  // { cron_token, assignment_id }. In the handler that makes isCron true AND
  // targetedId non-null; onlyShifts becomes [targetedId]; and
  // isAutomatic = isCron && !onlyShifts is therefore FALSE. So a queued dispatch
  // is fenced by exactly the guards a human "Send link now" is — which means it
  // stops dead-ending on lapsed links too, for free.
  it('posts a targeted assignment_id alongside the cron token', () => {
    expect(DISPATCH).toMatch(
      /body := jsonb_build_object\('cron_token', v_token,\s*'assignment_id', r\.schedule_assignment_id::text\)/);
  });

  it('has a handler whose isAutomatic is false whenever a shift is named', () => {
    expect(ISSUER).toContain('const isAutomatic = isCron && !onlyShifts;');
    expect(ISSUER).toContain('const onlyShifts: string[] | null = targetedId');
    expect(ISSUER).toContain('? [targetedId]');
  });
});
