import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// task-reminder-sweep records WHO each failed email was for and WHY it failed (table task_sweep_send_failure).
//
// These tests run the REAL supabase/functions/task-reminder-sweep/index.ts (only the `npm:` import is swapped for a fake database),
// the same way taskReminderSweepWalkthrough.test.js does. All data below is made up.
//
// Every behaviour test runs in TWO modes where possible:
//   "in-memory table"  - the failure table is a JavaScript array that enforces the same column rules as the migration.
//   "real Postgres"    - only when supabase/tests/task_sweep_send_failure/run_local_proof.sh has started a throwaway cluster
//                        (SWEEP_PG_SOCKET / SWEEP_PG_PORT are set): each log insert is a real INSERT, as role service_role, into the
//                        real table built by the committed migration, so its CHECKs, NOT NULLs, foreign key and grants really apply.
const ROOT = path.resolve(__dirname, '../../..');
const SWEEP = fs.readFileSync(path.join(ROOT, 'supabase/functions/task-reminder-sweep/index.ts'), 'utf8');
const MIG_DIR = path.join(ROOT, 'supabase/migrations');
const MIG_FILE = fs.readdirSync(MIG_DIR).find((f) => /_task_sweep_send_failure\.sql$/.test(f));
const MIGRATION = fs.readFileSync(path.join(MIG_DIR, MIG_FILE), 'utf8');
const LOG = 'task_sweep_send_failure';
const PG = process.env.SWEEP_PG_SOCKET ? { sock: process.env.SWEEP_PG_SOCKET, port: process.env.SWEEP_PG_PORT || '5432' } : null;

const laToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const offset = (base, n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.parse(`${base}T12:00:00Z`) + n * 86400000));
const TODAY = laToday();
const day = (n) => offset(TODAY, n);

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P1 = uuid(101), P2 = uuid(102), P3 = uuid(103);
const person = (id) => ({ id, first_name: 'Pat', display_name: null, is_active: true, email: `${id.slice(-3)}@example.test` });
const PEOPLE = [P1, P2, P3].map(person);

let seq = 0;
const baseTask = (over) => ({
  id: uuid(++seq), title: `Task ${seq}`, acceptance_criteria: 'DONE-WHEN-TEXT the item is resolved', due_date: TODAY, priority: 'normal',
  status: 'pending', assigned_to: P1, assigned_by: P1, reviewer_id: null, reminder_stage: null, last_reminder_at: null, escalated_at: null,
  escalated_to: null, task_type: 'task', source_entity_id: null, ...over,
});
const single = (to, over = {}) => baseTask({ assigned_to: to, assigned_by: to, ...over });                       // due today -> one reminder email
const wt = (to, over = {}) => baseTask({ assigned_to: to, assigned_by: to, task_type: 'walkthrough_item', due_date: day(2), ...over }); // due in 2 days -> in the summary
const overdue = (to, reviewer) => baseTask({ assigned_to: to, assigned_by: to, reviewer_id: reviewer, due_date: day(-3) }); // 3 days late -> escalation only

// ── the failure table, two ways ──────────────────────────────────────────────────────────────────────────────────────
const KINDS = ['single_task', 'walkthrough_digest', 'escalation'];
function memoryTable() {
  const rows = [];
  return {
    name: 'in-memory table',
    reset: () => { rows.length = 0; },
    seed: () => {},
    insert(row) { // the migration's column rules, checked in JavaScript
      for (const c of ['run_at', 'kind', 'recipient_user_id', 'error_text']) if (row[c] == null) return `null value in column "${c}" violates not-null constraint`;
      if (!KINDS.includes(row.kind)) return 'violates check constraint task_sweep_send_failure_kind_check';
      if (String(row.error_text).length > 500) return 'violates check constraint task_sweep_send_failure_error_text_len';
      const extra = Object.keys(row).filter((k) => !['run_at', 'kind', 'task_id', 'recipient_user_id', 'error_text'].includes(k));
      if (extra.length) return `column "${extra[0]}" does not exist`;
      rows.push({ id: `row${rows.length + 1}`, task_id: null, resolved_at: null, ...row });
      return null;
    },
    rows: () => rows.map((r) => ({ ...r })),
  };
}
function psql(sql) {
  return execFileSync('psql', ['-h', PG.sock, '-p', PG.port, '-U', 'postgres', '-d', 't', '-v', 'ON_ERROR_STOP=1', '-qAt', '-f', '-'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}
function pgTable() {
  return {
    name: 'real Postgres table',
    reset: () => { psql(`truncate public.${LOG};`); },
    seed: (taskIds) => { if (taskIds.length) psql(`insert into public.task (id) values ${taskIds.map((i) => `('${i}')`).join(',')} on conflict do nothing;`); },
    insert(row) { // a real INSERT as service_role; an unknown column or a broken rule is a real database error
      const cols = Object.keys(row);
      const tag = `j${Math.random().toString(36).slice(2)}`;
      try {
        psql(`set role service_role;\ninsert into public.${LOG} (${cols.join(', ')}) select ${cols.join(', ')} from json_populate_record(null::public.${LOG}, $${tag}$${JSON.stringify(row)}$${tag}$::json);`);
        return null;
      } catch (e) { return String(e.stderr || e.message).split('\n').find((l) => /ERROR/.test(l)) || String(e.message); }
    },
    rows: () => JSON.parse(psql(`select coalesce(json_agg(r order by created_at, id), '[]'::json) from (select * from public.${LOG}) r;`).trim()),
  };
}

// ── a small in-memory database (same idea as taskReminderSweepWalkthrough.test.js) ──────────────────────────────────
function fakeDb(state, table, { sendResult, failLog = null } = {}) {
  const profiles = new Map(PEOPLE.map((p) => [p.id, p]));
  const rec = { emails: [], writes: [] };
  let n = 0;
  const builder = (name) => {
    const st = { op: 'select', filters: [], payload: null };
    const eqv = (c) => st.filters.find((f) => f[0] === 'eq' && f[1] === c)?.[2];
    const ids = () => st.filters.flatMap((f) => (f[1] === 'id' && f[0] === 'in' ? f[2] : f[1] === 'id' && f[0] === 'eq' ? [f[2]] : []));
    const b = {
      select() { return b; },
      in(col, vals) { st.filters.push(['in', col, vals]); return b; },
      eq(col, val) { st.filters.push(['eq', col, val]); return b; },
      is() { return b; },
      limit() { return b; },
      maybeSingle() {
        if (st.op === 'insert') return Promise.resolve({ data: { id: `thread-${st.payload?.external_thread_key ?? 'x'}` }, error: null });
        if (name === 'user_profile') { const f = st.filters.find((x) => x[1] === 'id'); return Promise.resolve({ data: profiles.get(f?.[2]) ?? null, error: null }); }
        return Promise.resolve({ data: null, error: null });
      },
      insert(row) {
        if (name === LOG && failLog === 'throw') throw new Error('log table connection reset');
        st.op = 'insert'; st.payload = row; rec.writes.push({ table: name, op: 'insert', payload: row, filters: st.filters }); return b;
      },
      update(row) { st.op = 'update'; st.payload = row; rec.writes.push({ table: name, op: 'update', payload: row, filters: st.filters }); return b; },
      then(res, rej) {
        let data = [], error = null;
        if (name === LOG && st.op === 'insert') {
          const msg = failLog === 'error' ? 'relation "task_sweep_send_failure" does not exist' : table.insert(st.payload);
          if (msg) error = { message: msg };
        } else if (st.op === 'select') {
          if (name === 'task') data = state.tasks.filter((t) => !eqv('task_type') || t.task_type === eqv('task_type'));
          else if (name === 'task_event') data = state.events.filter((e) => !eqv('event') || e.event === eqv('event'));
          else if (name === 'system_alert') data = state.alerts.filter((a) => a.context_key === eqv('context_key') && !a.resolved_at);
        } else if (st.op === 'insert') {
          const rows = Array.isArray(st.payload) ? st.payload : [st.payload];
          if (name === 'task_event') for (const r of rows) state.events.push({ ...r, created_at: new Date().toISOString() });
          if (name === 'system_alert') for (const r of rows) state.alerts.push({ ...r, id: `alert${++n}`, resolved_at: null });
        } else if (st.op === 'update') {
          if (name === 'task') for (const t of state.tasks) if (ids().includes(t.id)) Object.assign(t, st.payload);
          if (name === 'system_alert') for (const a of state.alerts) if (ids().includes(a.id)) Object.assign(a, st.payload);
        }
        return Promise.resolve({ data, error }).then(res, rej);
      },
    };
    return b;
  };
  return {
    rec,
    client: { from: builder, functions: { invoke: (fn, args) => { rec.emails.push({ fn, body: args.body }); return Promise.resolve(typeof sendResult === 'function' ? sendResult(args.body) : sendResult ?? { data: {}, error: null }); } } },
  };
}

async function run(tasks, table, opts = {}) {
  const state = { tasks: tasks.map((t) => ({ ...t })), events: [], alerts: [], facilities: [] };
  table.seed(tasks.map((t) => t.id));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-fail-'));
  const file = path.join(dir, `sweep-${Math.random().toString(36).slice(2)}.ts`);
  fs.writeFileSync(file, SWEEP.replace('import { createClient } from "npm:@supabase/supabase-js@2";', 'const createClient = (globalThis as any).__fakeCreateClient;'));
  const db = fakeDb(state, table, opts);
  let handler;
  globalThis.__fakeCreateClient = () => db.client;
  globalThis.Deno = { env: { get: (k) => ({ CRON_TOKEN: 't', SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k' }[k]) }, serve: (h) => { handler = h; } };
  await import(/* @vite-ignore */ pathToFileURL(file).href);
  const res = await handler(new Request('http://x', { method: 'POST', body: JSON.stringify({ cron_token: 't', ...(opts.body ?? {}) }) }));
  const out = await res.json();
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, state, ...db.rec };
}

afterEach(() => { delete globalThis.__fakeCreateClient; delete globalThis.Deno; seq = 0; });

const FAIL_ALL = { data: { error: 'resend_failed' }, error: null };
const stamped = (writes) => writes.filter((w) => w.table === 'task' && w.op === 'update' && 'reminder_stage' in w.payload);
const issueAlerts = (writes) => writes.filter((w) => w.table === 'system_alert' && w.payload.alert_type === 'task_sweep_issue');
const logWrites = (writes) => writes.filter((w) => w.table === LOG);

const MODES = [memoryTable, ...(PG ? [pgTable] : [])];
describe.each(MODES.map((make) => ({ name: make().name, make })))('failed sends are recorded ($name)', ({ make }) => {
  const table = make();
  beforeEach(() => { table.reset(); });

  it('ONE failed single-task email and ONE failed walkthrough summary -> exactly 1 row for each, with the person, the task and the error', async () => {
    const task = single(P1, { title: 'Pay the invoice' });
    const walk = wt(P2);
    const { out, writes } = await run([task, walk], table, { sendResult: (b) => (b.to_email === person(P1).email ? { data: null, error: { message: 'smtp 550 mailbox full' } } : FAIL_ALL) });
    const rows = table.rows();
    expect(rows.length).toBe(2);
    expect(rows.filter((r) => r.kind === 'single_task').length).toBe(1);
    expect(rows.filter((r) => r.kind === 'walkthrough_digest').length).toBe(1);
    const s = rows.find((r) => r.kind === 'single_task');
    expect(s).toMatchObject({ task_id: task.id, recipient_user_id: P1, error_text: 'smtp 550 mailbox full', resolved_at: null });
    expect(s.run_at).toBeTruthy();
    const d = rows.find((r) => r.kind === 'walkthrough_digest');
    expect(d).toMatchObject({ task_id: null, recipient_user_id: P2, error_text: 'resend_failed', resolved_at: null });
    expect(out.send_failed).toBe(2);
    expect(out.send_failures_logged).toBe(2);
    expect(logWrites(writes).length).toBe(2); // one insert each, nothing more
  });

  it('a failed single-task email alone: 1 row; nothing about stamping changes (it is still marked reminded, as before)', async () => {
    const task = single(P1);
    const { writes, state } = await run([task], table, { sendResult: { data: null, error: { message: 'boom' } } });
    expect(table.rows().length).toBe(1);
    expect(table.rows()[0]).toMatchObject({ kind: 'single_task', task_id: task.id, recipient_user_id: P1, error_text: 'boom' });
    expect(stamped(writes).length).toBe(1);                                      // unchanged: stamped even though it failed
    expect(state.events.filter((e) => e.event === 'reminded').length).toBe(1);    // unchanged
  });

  it('a failed walkthrough summary alone: 1 row with no task; nothing is stamped (unchanged: tomorrow retries)', async () => {
    const { writes } = await run([wt(P2), wt(P2)], table, { sendResult: FAIL_ALL });
    expect(table.rows().length).toBe(1);                                         // one summary = one row, not one per task
    expect(table.rows()[0]).toMatchObject({ kind: 'walkthrough_digest', task_id: null, recipient_user_id: P2, error_text: 'resend_failed' });
    expect(stamped(writes).length).toBe(0);                                      // unchanged
  });

  it('a failed escalation email: 1 row, for the person who was to be told', async () => {
    const task = overdue(P1, P2);
    const { writes } = await run([task], table, { sendResult: FAIL_ALL });
    expect(table.rows().length).toBe(1);
    expect(table.rows()[0]).toMatchObject({ kind: 'escalation', task_id: task.id, recipient_user_id: P2, error_text: 'resend_failed' });
    expect(writes.some((w) => w.table === 'task' && w.op === 'update' && 'escalated_at' in w.payload)).toBe(true); // unchanged: still stamped
  });

  it('SUCCESS writes 0 rows, and does not even touch the table', async () => {
    const { out, writes, emails } = await run([single(P1), wt(P2), overdue(P3, P1)], table);
    expect(emails.length).toBeGreaterThanOrEqual(3);
    expect(out.send_failed).toBe(0);
    expect(table.rows().length).toBe(0);
    expect(logWrites(writes).length).toBe(0);
    expect(out.send_failures_logged).toBe(0);
    expect(out.problems).toBe(false);
    expect(issueAlerts(writes).length).toBe(0);
  });

  it('a person with no e-mail address is not a send failure and writes no row (unchanged)', async () => {
    const withAddress = await run([single(P3)], table, { sendResult: FAIL_ALL });
    expect(withAddress.out.send_failed).toBe(1);   // control: with an address the same failure is counted and logged
    expect(table.rows().length).toBe(1);
    table.reset();
    const r = await run([single(uuid(999))], table, { sendResult: FAIL_ALL }); // no profile, so no address: nothing is sent
    expect(r.emails.length).toBe(0);
    expect(r.out.send_failed).toBe(0);
    expect(table.rows().length).toBe(0);
  });

  it('the row is written BEFORE the sweep moves on (before the task is stamped)', async () => {
    const { writes } = await run([single(P1)], table, { sendResult: FAIL_ALL });
    const iLog = writes.findIndex((w) => w.table === LOG);
    const iStamp = writes.findIndex((w) => w.table === 'task' && w.op === 'update' && 'reminder_stage' in w.payload);
    expect(iLog).toBeGreaterThanOrEqual(0);
    expect(iLog).toBeLessThan(iStamp);
  });

  it('the alert says where to look, and still holds counts only (no names, no addresses)', async () => {
    const { writes } = await run([single(P1)], table, { sendResult: FAIL_ALL });
    const a = issueAlerts(writes)[0].payload;
    expect(a.description).toMatch(/1 email failed to send/);
    expect(a.description).toContain('See task_sweep_send_failure for who and why');
    expect(a.title).toBe('Task reminders: 1 email failed');
    expect(`${a.title} ${a.description}`).not.toMatch(/@|Pat|Task \d/);
  });

  it('a long, messy error is cut to 500 characters and scrubbed: no address, bearer value, JWT, key or e-mail body', async () => {
    // Built at run time on purpose: a token-shaped literal in a committed file trips the repository's secret scan.
    const jwt = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abcDEFghiJKL'].join('.');
    const key = ['re', 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'].join('_');
    const messy = `rejected ${person(P1).email} Authorization: Bearer abc123SECRET ${jwt} apikey ${key} opaque ${'Z9'.repeat(30)} ${'filler '.repeat(120)}`;
    await run([single(P1)], table, { sendResult: { data: { error: messy }, error: null } });
    const text = table.rows()[0].error_text;
    expect(text.length).toBeLessThanOrEqual(500);
    expect(text).toContain('rejected');
    for (const bad of [person(P1).email, 'abc123SECRET', jwt, 'eyJhbGci', key, 'Z9Z9Z9Z9', 'DONE-WHEN-TEXT']) expect(text).not.toContain(bad);
    expect(text).toMatch(/\[email\]/);
  });

  it('a non-2xx answer records the error message the sweep already read, and never reads the response body', async () => {
    let bodyReads = 0;
    const ctx = new Response(JSON.stringify({ error: 'recipient_suppressed', body_html: 'PRIVATE-EMAIL-BODY', text: 'PRIVATE-EMAIL-BODY' }), { status: 422 });
    const origText = ctx.text.bind(ctx);
    ctx.text = () => { bodyReads++; return origText(); };
    await run([single(P1)], table, { sendResult: { data: null, error: { message: 'Edge Function returned a non-2xx status code', context: ctx } } });
    const text = table.rows()[0].error_text;
    expect(text).toBe('Edge Function returned a non-2xx status code');
    expect(text).not.toContain('PRIVATE-EMAIL-BODY');
    expect(text).not.toContain('recipient_suppressed');
    expect(bodyReads).toBe(0);
  });

  it('a thrown error is recorded too', async () => {
    await run([single(P1)], table, { sendResult: () => { throw new Error('network down'); } });
    expect(table.rows()[0].error_text).toBe('Error: network down');
  });

  it('a dry run sends and writes nothing, so it logs nothing', async () => {
    const { out, writes } = await run([single(P1), wt(P2)], table, { body: { dry_run: true }, sendResult: FAIL_ALL });
    expect(out.send_failed).toBe(0);
    expect(logWrites(writes).length).toBe(0);
    expect(table.rows().length).toBe(0);
  });
});

describe('the sweep finishes when a failure cannot be logged', () => {
  const table = memoryTable();
  beforeEach(() => { table.reset(); });
  for (const mode of ['error', 'throw']) {
    it(`log insert ${mode === 'error' ? 'returns an error (table missing)' : 'throws'}: ok stays true, every other write still happens, the existing alert still fires and says so`, async () => {
      const ok = await run([single(P1), wt(P2), overdue(P3, P1)], table, { failLog: null, sendResult: FAIL_ALL });
      table.reset();
      const r = await run([single(P1), wt(P2), overdue(P3, P1)], table, { failLog: mode, sendResult: FAIL_ALL });
      expect(r.out.ok).toBe(true);
      expect(r.out.send_failed).toBe(ok.out.send_failed);                       // same count as when logging works
      expect(r.out.send_failed).toBe(3);
      expect(r.out.send_failures_logged).toBe(0);
      expect(r.out.send_failure_log_errors.length).toBe(3);
      expect(table.rows().length).toBe(0);
      // everything the sweep always did is identical to the run where logging worked
      expect(stamped(r.writes).length).toBe(stamped(ok.writes).length);
      expect(r.writes.filter((w) => w.table !== LOG).length).toBe(ok.writes.filter((w) => w.table !== LOG).length);
      expect(r.emails.length).toBe(ok.emails.length);
      expect(r.out.issue_alert).toBe('written');
      const a = issueAlerts(r.writes)[0].payload;
      expect(a.severity).toBe('critical');
      expect(a.description).toMatch(/3 emails failed to send/);
      expect(a.description).toMatch(/3 failures could not be written to task_sweep_send_failure/);
    });
  }
});

describe('what the sweep writes matches the migration', () => {
  const columns = (() => {
    const m = /create table if not exists public\.task_sweep_send_failure \(([\s\S]*?)\n\);/.exec(MIGRATION)[1];
    return m.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('constraint') && !l.startsWith('--')).map((l) => {
      const [name, ...rest] = l.replace(/,$/, '').split(/\s+/);
      const def = rest.join(' ');
      return { name, required: /not null/.test(def) && !/default/.test(def) && !/primary key/.test(def) };
    });
  })();

  it('every field the sweep inserts is a column, and every column that must be given is given', async () => {
    const table = memoryTable();
    const { writes } = await run([single(P1), wt(P2), overdue(P3, P1)], table, { sendResult: FAIL_ALL });
    const inserts = logWrites(writes).map((w) => w.payload);
    expect(inserts.length).toBe(3);
    const names = columns.map((c) => c.name);
    for (const p of inserts) {
      for (const k of Object.keys(p)) expect(names).toContain(k);
      for (const c of columns.filter((x) => x.required)) expect(Object.keys(p)).toContain(c.name);
    }
    expect(new Set(inserts.map((p) => p.kind))).toEqual(new Set(KINDS));
  });

  it('the kinds, the 500 limit and the table name in the sweep are the ones in the migration', () => {
    const check = /kind in \(([^)]*)\)/.exec(MIGRATION)[1].split(',').map((s) => s.trim().replace(/'/g, ''));
    expect(check).toEqual(KINDS);
    expect(MIGRATION).toMatch(/char_length\(error_text\) <= 500/);
    expect(SWEEP).toContain('const ERROR_TEXT_MAX = 500;');
    expect(SWEEP).toContain(`const SEND_FAILURE_TABLE = "${LOG}";`);
    for (const k of KINDS) expect(SWEEP).toContain(`"${k}"`);
  });

  it('the log insert is inside its own try/catch and the three call sites log before they stamp', () => {
    const fn = /const logSendFailure = async[\s\S]*?\n  };/.exec(SWEEP)[0];
    expect(fn).toMatch(/try \{[\s\S]*await sb\.from\(SEND_FAILURE_TABLE\)\.insert\([\s\S]*\} catch \(e\) \{ failureLogErrors\.push/);
    expect(SWEEP).toMatch(/await logSendFailure\("walkthrough_digest", null, uid, failure\);[\s\S]{0,80}results\.push/);
    expect(SWEEP).toMatch(/await logSendFailure\("single_task", t\.id, t\.assigned_to, failure\);\s*}\s*\n\s*await sb\.from\("task"\)\.update\(\{ reminder_stage/);
    expect(SWEEP).toMatch(/await logSendFailure\("escalation", t\.id, target, failure\);\s*}\s*\n\s*await sb\.from\("task"\)\.update\(\{ escalated_to/);
    expect((SWEEP.match(/logSendFailure\(/g) || []).length).toBe(3); // exactly the 3 call sites (the definition is `logSendFailure = async (`)
  });

  it('leaves who is emailed and what is stamped alone: the skip set and the retry/stamp lines are still there', () => {
    // Deliberately NOT an exact-line pin on SKIP_SWEEP_TASK_TYPES or the version comment: other open changes edit those lines.
    expect(SWEEP).toMatch(/const SKIP_SWEEP_TASK_TYPES = new Set<string>\(\[[^\]]*"past_due_timesheets"[^\]]*"birthday_heads_up"/);
    expect(SWEEP).toContain('if (failure) { sendFailed++; sendFailedWalkthrough++; await logSendFailure(');
    expect(SWEEP).toContain('results.push({ ...entry, sent: false, error: failure }); continue; } // nothing stamped: tomorrow retries'); // still retried, still unstamped
  });
});

describe('the table is locked the way the migration says (static; the role-by-role proof is supabase/tests/task_sweep_send_failure/run_local_proof.sh)', () => {
  const code = MIGRATION.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  it('row security on; anon and PUBLIC revoked; only SELECT for authenticated; writes for service_role', () => {
    expect(code).toMatch(/alter table public\.task_sweep_send_failure enable row level security;/);
    expect(code).toMatch(/revoke all on public\.task_sweep_send_failure from anon;/);
    expect(code).toMatch(/revoke all on public\.task_sweep_send_failure from public;/);
    expect(code).toMatch(/revoke all on public\.task_sweep_send_failure from authenticated;/);
    expect(code).toMatch(/grant select on public\.task_sweep_send_failure to authenticated;/);
    expect(code).toMatch(/grant select, insert, update on public\.task_sweep_send_failure to service_role;/);
    expect(code).not.toMatch(/grant [^;]*\b(insert|update|delete|truncate|references|trigger|all)\b[^;]* to (anon|public|authenticated)/i);
  });
  it('service_role cannot delete or truncate (Supabase grants it everything by default, so the file revokes both) and the self-check enforces it', () => {
    // the revoke comes AFTER the grant, and the self-check refuses to finish if either privilege is still held
    expect(code).toMatch(/revoke delete, truncate on public\.task_sweep_send_failure from service_role;/);
    expect(code.indexOf('revoke delete, truncate on public.task_sweep_send_failure from service_role;')).toBeGreaterThan(code.indexOf('grant select, insert, update on public.task_sweep_send_failure to service_role;'));
    expect(code).toMatch(/has_table_privilege\('service_role', 'public\.task_sweep_send_failure', 'DELETE,TRUNCATE'\)/);
    expect(code).toMatch(/service_role can still DELETE or TRUNCATE/);
    for (const p of ['SELECT', 'INSERT', 'UPDATE']) expect(code).toContain(`not has_table_privilege('service_role', 'public.task_sweep_send_failure', '${p}')`);
    // the file never grants service_role delete or truncate
    expect(code).not.toMatch(/grant [^;]*\b(delete|truncate|all)\b[^;]* to [^;]*service_role/i);
  });
  it('one policy only: the SELECT for authenticated through the existing executive predicate; nothing says "any signed-in login"', () => {
    expect((code.match(/create policy/gi) || []).length).toBe(1);
    expect(code).toMatch(/create policy task_sweep_send_failure_select on public\.task_sweep_send_failure\s+for select to authenticated\s+using \(\(select public\.is_legal_exec\(\)\)\)/);
    expect(code).not.toMatch(/authenticated_all|using \(true\)/i);
    expect(code).not.toMatch(/create (or replace )?function/i);   // no new function was invented
  });
  it('touches nothing else: one table, no other object is created, altered or dropped', () => {
    expect((code.match(/create table/gi) || []).length).toBe(1);
    expect(code).not.toMatch(/drop table|drop column|truncate table|delete from|alter table (?!public\.task_sweep_send_failure)/i);
    expect(code).not.toMatch(/cron\./i);
  });
  it('has a rollback that only drops that table', () => {
    const rb = fs.readdirSync(path.join(ROOT, 'supabase/rollbacks')).find((f) => /_rollback_task_sweep_send_failure\.sql$/.test(f));
    expect(rb).toBeTruthy();
    expect(rb.split('_')[0]).toBe(MIG_FILE.split('_')[0]);
    const body = fs.readFileSync(path.join(ROOT, 'supabase/rollbacks', rb), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
    expect(body).toBe('drop table if exists public.task_sweep_send_failure;');
  });
});

// Must stay LAST: leaves its rows in the real table for supabase/tests/task_sweep_send_failure/02_after_sweep.sql to read back by seat.
describe.skipIf(!PG)('real Postgres: leave the sweep\'s rows in place for the read-back', () => {
  it('runs the sweep once more with failures and does not clean up', async () => {
    const table = pgTable();
    table.reset();
    const { out } = await run([single(P1), wt(P2), overdue(P3, P1)], table, { sendResult: { data: { error: `refused for ${person(P1).email} Bearer abc123SECRET` }, error: null } });
    expect(out.send_failures_logged).toBe(3);
    expect(table.rows().length).toBe(3);
  });
});
