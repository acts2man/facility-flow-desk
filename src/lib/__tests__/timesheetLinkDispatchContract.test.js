import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// ============================================================================
// The dispatch queue, the reassignment trigger and the nightly reconciliation
// are SQL. Their rules cannot be imported and called, but the ones that matter
// are structural, and structure can be asserted — the same approach
// dischargeContract.test.js takes for discharge_resident.
//
// Everything checked here is a rule whose violation is silent and expensive:
//
//   • a revoke that also wrote sent_at would destroy isFailedSend, the signature
//     five code paths read as "the caregiver received nothing";
//   • a revoke that also wrote valid_until would take the expiry rule away from
//     enforce_timesheet_link_grace, the only thing allowed to set it;
//   • retiring a 'used' link would erase the record of who actually submitted —
//     the exact evidence the Shanice/Deaja incident turns on;
//   • an uncapped drain would turn one bulk import into hundreds of sends;
//   • a non-partial unique index would either allow duplicate queued rows or
//     block a shift from ever being queued a second time.
// ============================================================================

const mig = (name) => fs.readFileSync(
  path.resolve(process.cwd(), 'supabase/migrations', name), 'utf8');

const RUN_LOG   = mig('20260902120000_timesheet_link_run_log.sql');
const DISPATCH  = mig('20260902120100_timesheet_link_dispatch_queue.sql');
const REASSIGN  = mig('20260902120200_timesheet_link_reassignment.sql');
const RECONCILE = mig('20260902120300_check_missing_timesheet_links.sql');

// The reassignment trigger's whole body, so a match cannot come from a comment
// in some other function in the file.
const triggerBody = (() => {
  const start = REASSIGN.indexOf('create or replace function public.tg_timesheet_link_on_schedule_change()');
  const end = REASSIGN.indexOf('comment on function public.tg_timesheet_link_on_schedule_change()');
  expect(start, 'trigger function not found').toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return REASSIGN.slice(start, end);
})();

// Statements only — comments carry the reasoning and would otherwise match.
const statements = (sql) => sql
  .split('\n')
  .filter(l => !l.trim().startsWith('--'))
  .join('\n');

const TRIGGER_STATEMENTS = statements(triggerBody);

describe('the revoke writes status and nothing else', () => {
  // set status = 'revoked'  ... and no other assignment before the WHERE.
  const update = TRIGGER_STATEMENTS.match(
    /update timesheet_link tl\s+set ([\s\S]*?)\s+where ([\s\S]*?);/);

  it('retires stale issued links with a single-column update', () => {
    expect(update, 'the retiring UPDATE was not found').toBeTruthy();
    expect(update[1].trim()).toBe("status = 'revoked'");
  });

  it('never writes sent_at — a revoked row with a NULL sent_at is isFailedSend', () => {
    expect(update[1]).not.toMatch(/sent_at/);
    // Nowhere in the trigger at all: not in this update, not in a second one.
    expect(TRIGGER_STATEMENTS).not.toMatch(/set[\s\S]{0,120}sent_at\s*=/);
  });

  it('never writes valid_until — enforce_timesheet_link_grace owns that column', () => {
    expect(update[1]).not.toMatch(/valid_until/);
    expect(TRIGGER_STATEMENTS).not.toMatch(/valid_until\s*=/);
  });

  it('only touches rows that no longer match the assignment', () => {
    expect(update[2]).toMatch(/tl\.schedule_assignment_id = NEW\.id/);
    expect(update[2]).toMatch(/tl\.staff_id <> NEW\.staff_id or tl\.facility_id <> NEW\.facility_id/);
  });

  it('only touches ISSUED rows — used, revoked and expired are left alone', () => {
    expect(update[2]).toMatch(/tl\.status = 'issued'/);
  });
});

describe('a used link is never retired — it raises an alert instead', () => {
  it('reads used links, and only reads them', () => {
    expect(TRIGGER_STATEMENTS).toMatch(/from timesheet_link tl[\s\S]*?tl\.status = 'used'/);
    // The only UPDATE against timesheet_link in the whole trigger is the
    // issued-only revoke asserted above.
    const updates = TRIGGER_STATEMENTS.match(/update timesheet_link/g) || [];
    expect(updates).toHaveLength(1);
  });

  it('raises a critical alert naming submitter, board caregiver, home and date', () => {
    expect(TRIGGER_STATEMENTS).toMatch(/'timesheet_link_submitted_by_other', 'workforce', 'critical'/);
    expect(TRIGGER_STATEMENTS).toMatch(/v_submitter/);   // who submitted
    expect(TRIGGER_STATEMENTS).toMatch(/v_board/);       // who is on the board now
    expect(TRIGGER_STATEMENTS).toMatch(/v_home/);        // which home
    expect(TRIGGER_STATEMENTS).toMatch(/NEW\.service_date, 'FMMon FMDD'/); // which date
    expect(TRIGGER_STATEMENTS).toMatch(/'\/timesheets'/);
  });

  it('queues NO dispatch when a used link blocked it — a human decides first', () => {
    // The enqueue is unreachable once v_blocked is set.
    expect(TRIGGER_STATEMENTS).toMatch(/v_blocked := true;/);
    const blockIdx = TRIGGER_STATEMENTS.indexOf('if v_blocked then return NEW; end if;');
    const enqueueIdx = TRIGGER_STATEMENTS.indexOf('insert into timesheet_link_dispatch');
    expect(blockIdx).toBeGreaterThan(-1);
    expect(enqueueIdx).toBeGreaterThan(blockIdx);
  });
});

describe('the trigger enqueues — it never posts', () => {
  it('makes no HTTP call of its own', () => {
    // The trigger's own body — the migration's prose and its COMMENT ON both say
    // at length that it must never call net.http_post, and neither is a call.
    expect(TRIGGER_STATEMENTS).not.toMatch(/net\.http_post/);
  });

  it('fires only on insert and on a real staff/facility change', () => {
    expect(REASSIGN).toMatch(
      /create trigger trg_timesheet_link_on_schedule_change\s+after insert or update of staff_id, facility_id/);
    expect(TRIGGER_STATEMENTS).toMatch(
      /NEW\.staff_id\s+is not distinct from OLD\.staff_id[\s\S]*?NEW\.facility_id\s+is not distinct from OLD\.facility_id[\s\S]*?return NEW;/);
  });

  it('only enqueues a back-dated insert', () => {
    expect(TRIGGER_STATEMENTS).toMatch(/if NEW\.shift_start >= now\(\) then return NEW; end if;/);
  });

  it('skips the enqueue when the shift is outside the open pay period', () => {
    expect(TRIGGER_STATEMENTS).toMatch(
      /if not exists \(select 1 from current_open_pay_period\(\) p[\s\S]*?return NEW;/);
  });

  it('never leaves a scheduler unable to save the board', () => {
    expect(TRIGGER_STATEMENTS).toMatch(/exception when others then[\s\S]*?raise warning/);
  });
});

describe('the queue cannot hold two outstanding requests for one shift', () => {
  it('is a UNIQUE index, PARTIAL on status = queued', () => {
    expect(DISPATCH).toMatch(
      /create unique index if not exists uq_timesheet_link_dispatch_queued\s+on public\.timesheet_link_dispatch \(schedule_assignment_id\)\s+where status = 'queued';/);
  });

  it('every enqueue defers to that index instead of inserting blindly', () => {
    const enqueues = [...(DISPATCH + REASSIGN + RECONCILE)
      .matchAll(/insert into timesheet_link_dispatch[\s\S]*?;/g)].map(m => m[0]);
    expect(enqueues.length).toBeGreaterThanOrEqual(2); // trigger + reconciliation
    for (const e of enqueues) {
      expect(e).toMatch(/on conflict \(schedule_assignment_id\) where status = 'queued' do nothing/);
    }
  });

  it('a settled row falls out of the index so the shift can be queued again', () => {
    expect(DISPATCH).toMatch(/check \(status in \('queued', 'sent', 'skipped', 'failed'\)\)/);
  });
});

describe('the drain is capped and idempotent', () => {
  it('takes at most 25 rows per run, oldest first', () => {
    expect(DISPATCH).toMatch(/c_cap\s+constant int\s+:= 25;/);
    expect(DISPATCH).toMatch(
      /where status = 'queued' and request_id is null\s+order by requested_at\s+limit c_cap/);
  });

  it('never re-dispatches a request that is still in flight', () => {
    // Dispatch selects request_id IS NULL; the settle phase is the only thing
    // that clears it, so a row can never be posted twice in one tick or across
    // two overlapping runs.
    expect(DISPATCH).toMatch(/set attempts = attempts \+ 1, last_attempt_at = now\(\), request_id = v_req/);
  });

  it('sends the TARGETED shape — one named assignment per call', () => {
    expect(DISPATCH).toMatch(
      /body := jsonb_build_object\('cron_token', v_token,\s*'assignment_id', r\.schedule_assignment_id::text\)/);
  });

  it('gives up after 3 attempts and raises a self-resolving alert', () => {
    expect(DISPATCH).toMatch(/if r\.attempts >= 3 then/);
    expect(DISPATCH).toMatch(/set status = 'failed'/);
    expect(DISPATCH).toMatch(/perform public\.raise_link_dispatch_alert/);
    expect(DISPATCH).toMatch(/alert_type = 'link_dispatch_failed'\s+and a\.resolved_at is null/);
    expect(DISPATCH).toMatch(/tl\.staff_id = sa\.staff_id/); // resolved on the RIGHT person's link
  });

  it('treats a decided skip as terminal, not as a failure to retry', () => {
    expect(DISPATCH).toMatch(/set status = 'skipped', request_id = null/);
  });

  it('installs its cron job idempotently', () => {
    expect(DISPATCH).toMatch(
      /if exists \(select 1 from cron\.job where jobname = 'drain-timesheet-link-dispatch'\) then\s+perform cron\.unschedule\('drain-timesheet-link-dispatch'\);/);
    expect(DISPATCH).toMatch(/'drain-timesheet-link-dispatch',\s+'\*\/5 \* \* \* \*'/);
  });
});

describe('the nightly reconciliation asks about the PERSON, not the shift', () => {
  it('joins timesheet_link on assignment AND staff', () => {
    expect(RECONCILE).toMatch(
      /not exists \(\s*select 1 from timesheet_link tl\s+where tl\.schedule_assignment_id = sa\.id\s+and tl\.staff_id = sa\.staff_id\s+and tl\.status in \('issued', 'used'\)\)/);
  });

  it('excuses a shift that already has a timecard for that staff and date', () => {
    expect(RECONCILE).toMatch(
      /not exists \(\s*select 1 from timecard tc\s+where tc\.staff_id = sa\.staff_id\s+and tc\.work_date = sa\.service_date\)/);
  });

  it('raises ONE grouped alert on a fixed context key and self-resolves', () => {
    expect(RECONCILE).toMatch(/'missing_timesheet_links', 'workforce', 'critical'/);
    expect(RECONCILE).toMatch(/on conflict \(context_key\) where resolved_at is null/);
    expect(RECONCILE).toMatch(
      /if v_n = 0 then\s+update system_alert set resolved_at = now\(\)/);
  });

  it('queues every listed shift for a real send', () => {
    expect(RECONCILE).toMatch(/select m\.assignment_id, 'reconciliation' from _missing_links m/);
  });

  it('is safe to run twice inside one transaction', () => {
    expect(RECONCILE).toMatch(/drop table if exists _missing_links;/);
  });

  it('installs its cron job idempotently', () => {
    expect(RECONCILE).toMatch(
      /if exists \(select 1 from cron\.job where jobname = 'check-missing-timesheet-links'\) then\s+perform cron\.unschedule\('check-missing-timesheet-links'\);/);
  });
});

describe('the run log', () => {
  it('carries every counter the run reports', () => {
    for (const col of [
      'started_at', 'finished_at', 'mode', 'ok', 'considered', 'catch_up_considered',
      'catch_up_candidates', 'catch_up_pruned_existing_link', 'catch_up_back_dated_considered',
      'catch_up_back_dated_sent', 'catch_up_sent', 'catch_up_cap_reached',
      'catch_up_prune_failed', 'catch_up_floor', 'catch_up_floor_source',
      'sent', 'skipped', 'send_failures', 'ceiling_hits', 'results', 'error',
    ]) {
      expect(RUN_LOG, `column ${col} missing`).toMatch(new RegExp(`\\n  ${col}\\s`));
    }
  });

  it('accepts exactly the four modes the function can run in', () => {
    expect(RUN_LOG).toMatch(
      /check \(mode in \('cron', 'targeted', 'only_shift_ids', 'reissue_rejected'\)\)/);
  });

  it('is pruned at 90 days by an idempotent nightly job', () => {
    expect(RUN_LOG).toMatch(/delete from timesheet_link_run where started_at < now\(\) - interval '90 days'/);
    expect(RUN_LOG).toMatch(
      /if exists \(select 1 from cron\.job where jobname = 'prune-timesheet-link-runs'\) then\s+perform cron\.unschedule\('prune-timesheet-link-runs'\);/);
  });
});

describe('every migration reloads the PostgREST schema cache', () => {
  for (const [name, sql] of Object.entries({ RUN_LOG, DISPATCH, REASSIGN, RECONCILE })) {
    it(`${name} ends its DDL with NOTIFY pgrst`, () => {
      expect(sql.toLowerCase()).toMatch(/notify pgrst, 'reload schema'/);
    });
  }
});
