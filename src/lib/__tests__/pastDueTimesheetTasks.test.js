import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Past-due time-report tasks for overseers (migration 20261204017000).
// Static pins on the migration, the one-line skip in task-reminder-sweep, and a RUN of the repo's sweep code against a fake
// database to answer "does a new task type trigger reminder emails?". The behaviour of the generator itself is proved on a
// throwaway Postgres cluster: scripts/verify-past-due-timesheet-tasks-sql.sh.
const ROOT = path.resolve(__dirname, '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const MIG_NAME = '20261204017000_past_due_timesheet_tasks.sql';
const MIG = read(`supabase/migrations/${MIG_NAME}`);
// The SQL with comment lines removed, so a pin cannot be satisfied (or tripped) by prose.
const CODE = MIG.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');

describe('migration: reuse, privacy, safety', () => {
  it('reuses the existing rules and defines none of them again', () => {
    expect(CODE).toMatch(/public\.pay_period_outstanding_shifts\(\s*p\.pid,\s*v_now\s*\)/);
    expect(CODE).toMatch(/public\.overseer__my_homes\(\)/);
    expect(CODE).toMatch(/public\.recurring_task_platform_owner\(\)/);
    expect(CODE).not.toMatch(/create (or replace )?function public\.(pay_period_outstanding_shifts|overseer__my_homes|recurring_task_platform_owner)/i);
    // not a third copy of the past-due predicate
    expect(CODE).not.toMatch(/shift_end\s*<\s*/i);
    expect(CODE).not.toMatch(/from\s+(public\.)?(schedule_assignment|timecard)\b/i);
  });

  it('writes no alert and sends no email', () => {
    expect(CODE).not.toMatch(/system_alert/i);
    expect(CODE).not.toMatch(/communication_(message|thread)/i);
    expect(CODE).not.toMatch(/net\.http_post|crm-send-messages|resend|functions\.invoke/i);
  });

  it('keeps names out of everything but the description', () => {
    // the caregiver name is read into the description line only
    const uses = CODE.match(/cname/g) || [];
    expect(uses.length).toBeGreaterThan(0);
    const insertTask = CODE.slice(CODE.indexOf('insert into public.task ('), CODE.indexOf('on conflict do nothing'));
    expect(insertTask).toMatch(/values \(v_title, v_desc,/);
    expect(insertTask).toMatch(/'Each caregiver listed has turned in a time report/);
    const title = CODE.match(/v_title := [^;]+;/)[0];
    expect(title).not.toMatch(/cname|caregiver_name/);
    expect(CODE).not.toMatch(/phone|contact_email|pay_rate|hours/i);
  });

  it('stores no person: nobody is named in code, and the test login is handled by the flag alone', () => {
    for (const bad of [/kristine|diana|jackee|lyenna/i, /troy|nina|johnson/i, /acts238/i, /@aol\.com|@example\.com/i]) {
      expect(MIG).not.toMatch(bad);
    }
    expect(CODE).toMatch(/not coalesce\(up\.exclude_from_task_assignment, false\)/);
  });

  it('due date: the next work day, from ONE small function the generator calls', () => {
    expect(CODE).toMatch(/create or replace function public\.past_due_task_due_date\(p_date date\)/);
    expect(CODE).toMatch(/when 5 then 3\s+-- Friday -> Monday/);
    expect(CODE).toMatch(/when 6 then 2\s+-- Saturday -> Monday/);
    expect(CODE).toMatch(/revoke all on function public\.past_due_task_due_date\(date\) from public, anon, authenticated;/);
    const insertTask = CODE.slice(CODE.indexOf('insert into public.task ('), CODE.indexOf('on conflict do nothing'));
    expect(insertTask).toMatch(/public\.past_due_task_due_date\(v_today\), 'normal'/);
    expect(insertTask).not.toMatch(/\bv_today, 'normal'/); // never due the same day
    // no holiday table is read: weekday holidays are deliberately not skipped
    expect(CODE.replace(/--[^\n]*/g, '')).not.toMatch(/\bholidays?\b/i);
  });

  it('one task per overseer per day: key, partial unique index, and a safe re-run', () => {
    expect(CODE).toMatch(/md5\('past_due_timesheets:' \|\| r\.id::text \|\| ':' \|\| v_today::text\)::uuid/);
    expect(CODE).toMatch(/create unique index if not exists uq_task_past_due_timesheets_once\s+on public\.task \(source_entity_id, assigned_to\)\s+where task_type = 'past_due_timesheets'/);
    expect(CODE).toMatch(/skipped: already created/);
    expect(CODE).toMatch(/p_dry_run boolean\s+default true/);
  });

  it('is a definer function nobody signed in can call', () => {
    expect(CODE).toMatch(/security definer/);
    expect(CODE).toMatch(/revoke all on function public\.generate_past_due_timesheet_tasks\(boolean, date, timestamptz\) from public, anon, authenticated;/);
    expect(CODE).not.toMatch(/grant execute on function public\.generate_past_due_timesheet_tasks/i);
  });

  it('the cron job is registered inactive, fires at both UTC hours, runs only in the 7 AM Pacific hour', () => {
    expect(CODE).toMatch(/'past-due-timesheet-tasks-daily', '0 14,15 \* \* 1-5'/);
    expect(CODE).toMatch(/where extract\(hour from \(now\(\) at time zone 'America\/Los_Angeles'\)\) = 7;/);
    expect(CODE).toMatch(/cron\.alter_job\(v_jobid, active := false\)/);
    expect(CODE).not.toMatch(/active := true/);
    // re-applying must not switch off a job the owner turned on
    expect(CODE).toMatch(/if exists \(select 1 from cron\.job where jobname = 'past-due-timesheet-tasks-daily'\) then\s+return;/);
  });

  it('restores the signed-in claim it borrows', () => {
    expect(CODE).toMatch(/set_config\('request\.jwt\.claims', coalesce\(v_prev_claims, ''\), true\)/);
    expect(CODE).toMatch(/set_config\('request\.jwt\.claim\.sub', coalesce\(v_prev_sub, ''\), true\)/);
    expect(CODE).not.toMatch(/set_config\([^)]*,\s*false\)/); // always transaction-local
  });

  it('has a unique version and is stamped after the migrations it builds on', () => {
    // Version uniqueness is global (a duplicate collides on schema_migrations_pkey). Stamp order is checked against the files this
    // migration depends on, NOT against "nothing newer exists": a later migration landing on main must not break this test.
    const files = fs.readdirSync(path.join(ROOT, 'supabase/migrations')).filter((f) => f.endsWith('.sql'));
    const mine = MIG_NAME.slice(0, 14);
    expect(mine).toMatch(/^\d{14}$/);
    const others = files.filter((f) => f !== MIG_NAME).map((f) => f.slice(0, 14));
    expect(others.filter((v) => v === mine)).toEqual([]);
    const deps = [
      '20261203040000_overseer_portal_core.sql', // overseer__my_homes()
      '20261021021900_hold_pay_period_lock_while_timesheets_outstanding.sql', // pay_period_outstanding_shifts()
      '20261204016500_overseer_timecard_function_gate.sql', // owner-decided order: merges right after the time card work
    ];
    for (const d of deps) {
      expect(files).toContain(d);
      expect(d.slice(0, 14) < mine).toBe(true);
    }
    expect(fs.existsSync(path.join(ROOT, 'supabase/rollbacks/20261204017000_rollback_past_due_timesheet_tasks.sql'))).toBe(true);
  });
});

// ── the reminder sweep ───────────────────────────────────────────────────────
const SWEEP_PATH = 'supabase/functions/task-reminder-sweep/index.ts';
const SWEEP = read(SWEEP_PATH);
const SKIP_LINE = 'if (t.task_type && SKIP_SWEEP_TASK_TYPES.has(t.task_type)) { skipped++; continue; }';

describe('task-reminder-sweep source', () => {
  it('still skips the two heads-up types, before any reminder or escalation logic', () => {
    // The skip set grows as new silent task types are added (the two appointment types joined it on 2026-12-10, v55).
    // What this pins is that THESE two are still in it and the skip still runs before any reminder logic.
    expect(SWEEP).toMatch(/const SKIP_SWEEP_TASK_TYPES = new Set<string>\(\["past_due_timesheets", "birthday_heads_up"(?:, "[a-z_]+")*\]\);/);
    expect(SWEEP).toContain(SKIP_LINE);
    expect(SWEEP.indexOf(SKIP_LINE)).toBeLessThan(SWEEP.indexOf('const d = t.due_date ? dayDiff(today, t.due_date)'));
    expect(SWEEP).toMatch(/escalated_at, escalated_to, task_type, source_entity_id"\)/);
    // the repo copy is the version live ran on 2026-12-04 (v53) plus the one skip: the recurring-task rules must still be in it,
    // so a hand-deploy from this file cannot drop them
    expect(SWEEP).toContain('const REMINDED_CADENCES = new Set(["weekly", "every_other_week", "monthly_first_work_day", "monthly_day"]);');
    expect(SWEEP).toContain('recurring_task_occurrence');
  });
});

// Run the real sweep code against a fake database. The same file is run twice: as committed, and with the one skip line removed
// (what the live, hand-deployed sweep does today). Only the `npm:` import is swapped for the fake client.
function fakeDb(tasks) {
  const calls = { emails: [], alerts: [], taskUpdates: [], events: [] };
  const profile = { id: 'u1', email: 'overseer@example.com', first_name: 'Overseer', display_name: null, is_active: true };
  const builder = (table) => {
    const state = { table, filters: [], op: 'select', payload: null };
    const b = {
      select() { return b; },
      in() { return b; },
      eq(col, val) { state.filters.push([col, val]); return b; },
      is() { return b; },
      limit() { return b; },
      maybeSingle() { return Promise.resolve({ data: table === 'user_profile' ? profile : null, error: null }); },
      insert(row) {
        if (table === 'system_alert') calls.alerts.push(row);
        if (table === 'task_event') calls.events.push(row);
        state.op = 'insert';
        return b;
      },
      update(row) { if (table === 'task') calls.taskUpdates.push(row); state.op = 'update'; return b; },
      then(res, rej) {
        let data = [];
        if (state.op === 'select' && table === 'task') data = tasks;
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return b;
  };
  return {
    calls,
    client: {
      from: builder,
      functions: { invoke: (name, args) => { calls.emails.push({ name, body: args.body }); return Promise.resolve({ data: {}, error: null }); } },
    },
  };
}

async function runSweep(source, tasks) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-'));
  const file = path.join(dir, `sweep-${Math.random().toString(36).slice(2)}.ts`);
  fs.writeFileSync(file, source.replace('import { createClient } from "npm:@supabase/supabase-js@2";', 'const createClient = (globalThis as any).__fakeCreateClient;')
    // the sentence builder is the real one; only its path changes because the copy runs from a temp folder
    .replace('"../_shared/privateTaskEmail.ts"', JSON.stringify(path.resolve('supabase/functions/_shared/privateTaskEmail.ts'))));
  const db = fakeDb(tasks);
  let handler;
  globalThis.__fakeCreateClient = () => db.client;
  globalThis.Deno = { env: { get: (k) => ({ CRON_TOKEN: 't', SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k' }[k]) }, serve: (h) => { handler = h; } };
  await import(/* @vite-ignore */ pathToFileURL(file).href);
  const res = await handler(new Request('http://x', { method: 'POST', body: JSON.stringify({ cron_token: 't' }) }));
  const out = await res.json();
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, calls: db.calls };
}

describe('task-reminder-sweep, run against a fake database', () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const mk = (id, type, over = {}) => ({
    id, title: 'Past-due time reports at your homes (2)', acceptance_criteria: 'Each caregiver listed has turned in a time report.',
    due_date: today, priority: 'normal', status: 'pending', assigned_to: 'u1', assigned_by: 'u2', reviewer_id: null,
    reminder_stage: null, last_reminder_at: null, escalated_at: null, escalated_to: null, task_type: type, ...over,
  });
  afterEach(() => { delete globalThis.__fakeCreateClient; delete globalThis.Deno; });

  it('WITHOUT the skip a past_due_timesheets task due today IS emailed and alerted', async () => {
    const { out, calls } = await runSweep(SWEEP.replace(SKIP_LINE, ''), [mk('t1', 'past_due_timesheets')]);
    expect(out.reminders).toBe(1);
    expect(calls.emails.length).toBe(1);
    expect(calls.emails[0].body.subject).toBe('You have 1 task due today. Open the CRM.');
    expect(calls.alerts.length).toBe(1);
    // and it never carries the description, so a name could not leak through it
    expect(JSON.stringify(calls.emails[0].body)).not.toMatch(/Okafor/);
  });

  it('WITH the skip: no email, no alert, no task update, no event, for that type', async () => {
    const { out, calls } = await runSweep(SWEEP, [mk('t1', 'past_due_timesheets'), mk('t2', 'past_due_timesheets', { due_date: '2020-01-01' })]);
    expect(out.reminders).toBe(0);
    expect(out.escalations).toBe(0);
    expect(calls.emails).toEqual([]);
    expect(calls.alerts).toEqual([]);
    expect(calls.taskUpdates).toEqual([]);
    expect(calls.events).toEqual([]);
  });

  it('birthday_heads_up: emailed without the skip, silent with it (due today and overdue)', async () => {
    const tasks = [mk('h1', 'birthday_heads_up', { priority: 'low' }), mk('h2', 'birthday_heads_up', { priority: 'low', due_date: '2020-01-01' })];
    const without = await runSweep(SWEEP.replace(SKIP_LINE, ''), tasks);
    expect(without.out.reminders).toBeGreaterThan(0);
    expect(without.calls.emails.length).toBeGreaterThan(0);
    const { out, calls } = await runSweep(SWEEP, tasks);
    expect(out.reminders).toBe(0);
    expect(out.escalations).toBe(0);
    expect(calls.emails).toEqual([]);
    expect(calls.alerts).toEqual([]);
    expect(calls.taskUpdates).toEqual([]);
    expect(calls.events).toEqual([]);
  });

  it('WITH the skip: every other task type is reminded exactly as before', async () => {
    const withSkip = await runSweep(SWEEP, [mk('a', 'birthday_report'), mk('b', null), mk('c', 'recurring_task', { due_date: '2020-01-01' })]);
    const without = await runSweep(SWEEP.replace(SKIP_LINE, ''), [mk('a', 'birthday_report'), mk('b', null), mk('c', 'recurring_task', { due_date: '2020-01-01' })]);
    expect(withSkip.out.reminders).toBe(without.out.reminders);
    expect(withSkip.out.escalations).toBe(without.out.escalations);
    expect(withSkip.calls.emails.map((e) => e.body.subject)).toEqual(without.calls.emails.map((e) => e.body.subject));
    expect(withSkip.calls.emails.length).toBeGreaterThan(0);
  });
});
