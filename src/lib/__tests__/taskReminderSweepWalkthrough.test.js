import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Walkthrough summary email in task-reminder-sweep: ONE email per person for walkthrough_item tasks, every other task type
// unchanged, a per-run email cap, and a dry run that sends and writes nothing.
//
// These tests run the REAL supabase/functions/task-reminder-sweep/index.ts (only the `npm:` import is swapped for a fake
// database), the same way pastDueTimesheetTasks.test.js does. All data below is made up.
const ROOT = path.resolve(__dirname, '../../..');
const SWEEP_PATH = path.join(ROOT, 'supabase/functions/task-reminder-sweep/index.ts');
const SWEEP = fs.readFileSync(SWEEP_PATH, 'utf8');

const laToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
// today +/- n days, as YYYY-MM-DD, without a UTC ISO slice
const offset = (base, n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.parse(`${base}T12:00:00Z`) + n * 86400000));
const TODAY = laToday();
const day = (n) => offset(TODAY, n);

const person = (n) => ({ id: `u${n}`, first_name: `Person${n}`, display_name: null, email: `p${n}@example.test` });

function fakeDb(tasks, { people = [], sendResult = { data: {}, error: null } } = {}) {
  const profiles = new Map(people.map((p) => [p.id, p]));
  const rec = { emails: [], writes: [], reads: [] };
  const builder = (table) => {
    const st = { op: 'select', filters: [], payload: null };
    const b = {
      select() { return b; },
      in(col, vals) { st.filters.push(['in', col, vals]); return b; },
      eq(col, val) { st.filters.push(['eq', col, val]); return b; },
      is() { return b; },
      limit() { return b; },
      maybeSingle() {
        if (st.op === 'insert') return Promise.resolve({ data: { id: `thread-${st.payload?.external_thread_key ?? 'x'}` }, error: null });
        if (table === 'user_profile') { const f = st.filters.find((x) => x[1] === 'id'); return Promise.resolve({ data: profiles.get(f?.[2]) ?? null, error: null }); }
        return Promise.resolve({ data: null, error: null });
      },
      insert(row) { st.op = 'insert'; st.payload = row; rec.writes.push({ table, op: 'insert', payload: row, filters: st.filters }); return b; },
      update(row) { st.op = 'update'; st.payload = row; rec.writes.push({ table, op: 'update', payload: row, filters: st.filters }); return b; },
      then(res, rej) {
        if (st.op === 'select') rec.reads.push(table);
        const data = st.op === 'select' && table === 'task' ? tasks : [];
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return b;
  };
  return {
    rec,
    client: {
      from: builder,
      functions: { invoke: (name, args) => { rec.emails.push({ name, body: args.body }); return Promise.resolve(sendResult); } },
    },
  };
}

async function run(tasks, { people, body = {}, sendResult, source = SWEEP } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-wt-'));
  const file = path.join(dir, `sweep-${Math.random().toString(36).slice(2)}.ts`);
  fs.writeFileSync(file, source.replace('import { createClient } from "npm:@supabase/supabase-js@2";', 'const createClient = (globalThis as any).__fakeCreateClient;'));
  const db = fakeDb(tasks, { people: people ?? tasks.map((t) => t.assigned_to).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).map((id) => person(id.slice(1))), sendResult });
  let handler;
  globalThis.__fakeCreateClient = () => db.client;
  globalThis.Deno = { env: { get: (k) => ({ CRON_TOKEN: 't', SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k' }[k]) }, serve: (h) => { handler = h; } };
  await import(/* @vite-ignore */ pathToFileURL(file).href);
  const res = await handler(new Request('http://x', { method: 'POST', body: JSON.stringify({ cron_token: 't', ...body }) }));
  const out = await res.json();
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, ...db.rec };
}

let seq = 0;
const wt = (to, title, over = {}) => ({
  id: `wt${++seq}`, title, acceptance_criteria: 'The item is resolved. Add a short note when you close it.', due_date: day(2), priority: 'normal',
  status: 'pending', assigned_to: to, assigned_by: to, reviewer_id: null, reminder_stage: null, last_reminder_at: null, escalated_at: null,
  escalated_to: null, task_type: 'walkthrough_item', source_entity_id: null, description: 'PRIVATE: resident Jane Q. Doe room 4', ...over,
});
const plain = (to, title, over = {}) => wt(to, title, { task_type: 'task', description: null, ...over });
const taskIds = (list) => list.map((t) => t.id);
const idsOf = (w) => w.filters.flatMap((f) => (f[0] === 'in' && f[1] === 'id' ? f[2] : f[0] === 'eq' && f[1] === 'id' ? [f[2]] : []));
const stampedIds = (writes) => writes.filter((w) => w.table === 'task' && w.op === 'update' && 'reminder_stage' in w.payload).flatMap(idsOf);
const bodyOf = (e) => e.body.text;

afterEach(() => { delete globalThis.__fakeCreateClient; delete globalThis.Deno; seq = 0; });

describe('one summary email per person', () => {
  it('3 people with 10 / 5 / 1 walkthrough tasks due in 2 days -> exactly 3 emails, one each, the right counts', async () => {
    const tasks = [
      ...Array.from({ length: 10 }, (_, i) => wt('u1', `Item A${i}`)),
      ...Array.from({ length: 5 }, (_, i) => wt('u2', `Item B${i}`)),
      wt('u3', 'Only item'),
    ];
    const { out, emails } = await run(tasks);
    expect(emails.length).toBe(3);
    expect(out.walkthrough_emails).toBe(3);
    const byTo = Object.fromEntries(emails.map((e) => [e.body.to_email, e.body]));
    expect(Object.keys(byTo).sort()).toEqual(['p1@example.test', 'p2@example.test', 'p3@example.test']);
    expect(byTo['p1@example.test'].subject).toMatch(/^You have 10 walkthrough tasks due /);
    expect(byTo['p2@example.test'].subject).toMatch(/^You have 5 walkthrough tasks due /);
    expect(byTo['p3@example.test'].subject).toMatch(/^You have 1 walkthrough task due /); // singular, still one email
    expect(out.reminders).toBe(16);
    expect(bodyOf({ body: byTo['p1@example.test'] }).match(/^• /gm).length).toBe(10);
  });

  it('names the due weekday in the subject and gives each line its label, due date and a link', async () => {
    const { emails } = await run([wt('u1', 'Smoke detectors are functioning properly (check)', { id: 'abc123' })]);
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'long' }).format(new Date(`${day(2)}T12:00:00-07:00`));
    expect(emails[0].body.subject).toBe(`You have 1 walkthrough task due ${weekday}`);
    expect(bodyOf(emails[0])).toContain('Smoke detectors are functioning properly (check)');
    expect(bodyOf(emails[0])).toContain('https://sacseniorcarecrm.com/tasks?task=abc123');
    expect(bodyOf(emails[0])).toMatch(/due \w{3}, \w{3} \d+/);
    // a real clickable link in the HTML part too
    expect(emails[0].body.body_html).toContain('<a href="https://sacseniorcarecrm.com/tasks?task=abc123"');
    expect(emails[0].body.bypass_sandbox).toBe(true);
  });

  it('lists high priority first (then earliest due, then title)', async () => {
    const { emails } = await run([
      wt('u1', 'Normal B'), wt('u1', 'Normal A'),
      wt('u1', 'High Z', { priority: 'high', due_date: day(1) }), // high: reminded 1 day before
      wt('u1', 'High A', { priority: 'high', due_date: day(1) }),
    ]);
    expect(emails.length).toBe(1);
    const lines = bodyOf(emails[0]).split('\n').filter((l) => l.startsWith('• '));
    const label = (l) => { const parts = l.replace(/^• /, '').split(' — '); return parts[0] === 'HIGH PRIORITY' ? `HIGH:${parts[1]}` : parts[0]; };
    expect(lines.map(label)).toEqual(['HIGH:High A', 'HIGH:High Z', 'Normal A', 'Normal B']); // high first, then the rest
    expect(bodyOf(emails[0])).toMatch(/2 high priority, listed first/);
  });

  it('puts no resident or description text in the email, only label, due date and link', async () => {
    const { emails } = await run([wt('u1', 'Rooms are cleaned: beds made'), wt('u1', 'Sample menu posted', { priority: 'high', due_date: day(1) })]);
    const everything = JSON.stringify(emails.map((e) => e.body));
    expect(everything).not.toMatch(/Jane|Doe|PRIVATE|room 4/i);
    expect(everything).not.toMatch(/Done when|Add a short note/); // the per-task "done when" text is not repeated
  });
});

describe('each task in a summary is recorded as reminded', () => {
  it('stamps reminder_stage + last_reminder_at on every task, one event and one alert per task, so tomorrow does not repeat', async () => {
    const tasks = [...Array.from({ length: 7 }, (_, i) => wt('u1', `Item ${i}`)), wt('u2', 'Other person')];
    const { out, writes, emails } = await run(tasks);
    expect(emails.length).toBe(2);
    expect(stampedIds(writes).sort()).toEqual(taskIds(tasks).sort());
    const stamp = writes.find((w) => w.table === 'task' && 'reminder_stage' in w.payload);
    expect(stamp.payload.reminder_stage).toBe('t_minus_2');
    expect(typeof stamp.payload.last_reminder_at).toBe('string');
    const events = writes.filter((w) => w.table === 'task_event').flatMap((w) => w.payload);
    expect(events.length).toBe(8);
    expect(new Set(events.map((e) => e.task_id))).toEqual(new Set(taskIds(tasks)));
    expect(events.every((e) => e.event === 'reminded' && /summary email/.test(e.detail))).toBe(true);
    const alerts = writes.filter((w) => w.table === 'system_alert' && w.op === 'insert').map((w) => w.payload);
    expect(alerts.length).toBe(8);
    expect(alerts.every((a) => a.alert_type === 'task_reminder' && /^task_reminder_wt\d+$/.test(a.context_key))).toBe(true);
    expect(out.reminders).toBe(8);
  });

  it('does not repeat: a task already reminded today at the same stage is left out of the summary', async () => {
    const reminded = { reminder_stage: 't_minus_2', last_reminder_at: new Date().toISOString() };
    const { emails, out } = await run([wt('u1', 'Already reminded', reminded), wt('u1', 'Still to remind')]);
    expect(emails.length).toBe(1);
    expect(bodyOf(emails[0])).toContain('Still to remind');
    expect(bodyOf(emails[0])).not.toContain('Already reminded');
    expect(out.skipped).toBe(1);
    const all = await run([wt('u1', 'Already reminded', reminded)]);
    expect(all.emails.length).toBe(0); // nothing left to say -> no email at all
  });

  it('a summary that fails to send stamps nothing, so the next run tries again', async () => {
    const tasks = [wt('u1', 'A'), wt('u1', 'B')];
    const failed = await run(tasks, { sendResult: { data: { error: 'resend_failed' }, error: null } });
    expect(failed.out.send_failed).toBe(1);
    expect(stampedIds(failed.writes)).toEqual([]);
    expect(failed.writes.filter((w) => w.table === 'task_event' || w.table === 'system_alert')).toEqual([]);
    const thrown = await run(tasks, { sendResult: { data: null, error: { message: 'boom' } } });
    expect(thrown.out.send_failed).toBe(1);
    expect(stampedIds(thrown.writes)).toEqual([]);
  });
});

describe('every other task type is unchanged', () => {
  const mixed = () => [
    plain('u1', 'Pay the invoice', { due_date: TODAY }),            // due today
    plain('u1', 'Call the vendor', { due_date: day(-2) }),          // 2 days overdue, normal -> reminder
    plain('u2', 'Renew the license', { due_date: day(2), priority: 'high', reviewer_id: 'u3' }), // high, 2 days out: not a reminder day
    plain('u3', 'Old and escalated', { due_date: day(-6), assigned_by: 'u4' }), // overdue 6 -> reminder + escalation to u4
  ];

  it('keeps the exact one-email-per-task text, subjects, alerts and stamps', async () => {
    const { out, emails, writes } = await run(mixed(), { people: [1, 2, 3, 4].map(person) });
    expect(emails.map((e) => e.body.subject)).toEqual([
      expect.stringMatching(/^Due today: Pay the invoice$/),
      expect.stringMatching(/^Overdue: Call the vendor — was due /),
      expect.stringMatching(/^Overdue: Old and escalated — was due /),
      'Escalation: Old and escalated is overdue',
    ]);
    const first = emails[0].body;
    expect(first.text.split('\n\n')).toEqual(['Hi Person1,', 'This task is due today.', 'Task: Pay the invoice', 'Done when: The item is resolved. Add a short note when you close it.', expect.stringMatching(/^Due: /), expect.stringMatching(/^Open it here: https:\/\/sacseniorcarecrm\.com\/tasks\?task=wt\d+$/)]);
    expect(out.reminders).toBe(3);
    expect(out.escalations).toBe(1);
    expect(out.walkthrough_emails).toBe(0);
    expect(writes.filter((w) => w.table === 'task' && 'reminder_stage' in w.payload).length).toBe(3); // one stamp per task, as before
  });

  it('is byte-for-byte what the same tasks produce when walkthrough tasks are also open', async () => {
    const shared = mixed();
    const solo = await run(shared, { people: [1, 2, 3, 4].map(person) });
    const withWt = await run([...shared, ...Array.from({ length: 30 }, (_, i) => wt('u1', `Item ${i}`)), wt('u9', 'Someone else')], { people: [1, 2, 3, 4, 9].map(person) });
    const nonSummary = withWt.emails.filter((e) => !/walkthrough task/.test(e.body.subject)).map((e) => e.body);
    expect(nonSummary).toEqual(solo.emails.map((e) => e.body));
    expect(withWt.out.walkthrough_emails).toBe(2);
    expect(withWt.emails.length).toBe(solo.emails.length + 2);
  });

  it('a hand-made task of the same priority and due date is NOT folded into a summary', async () => {
    const { emails } = await run([wt('u1', 'Checklist item'), plain('u1', 'Hand-made task')]);
    expect(emails.length).toBe(2);
    expect(emails.map((e) => e.body.subject).sort()).toEqual([expect.stringMatching(/^Reminder: Hand-made task/), 'You have 1 walkthrough task due ' + new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'long' }).format(new Date(`${day(2)}T12:00:00-07:00`))].sort());
  });
});

describe('walkthrough escalations join the same single email', () => {
  it('when the assignee is also the escalation target: one email, two sections', async () => {
    const { emails, out } = await run([wt('u1', 'Overdue item', { due_date: day(-4) }), wt('u1', 'Fresh item', { due_date: day(2) })]);
    expect(emails.length).toBe(1);
    expect(bodyOf(emails[0])).toMatch(/Here are your 2 walkthrough tasks/);
    expect(bodyOf(emails[0])).toMatch(/1 overdue walkthrough task you review or assigned and has not been completed/);
    expect(out.escalations).toBe(1);
  });

  it('a different reviewer gets one escalation email naming the assignee, and the assignee one reminder email', async () => {
    const tasks = [wt('u1', 'Late A', { due_date: day(-4), reviewer_id: 'u2' }), wt('u1', 'Late B', { due_date: day(-4), reviewer_id: 'u2' })];
    const { emails, writes } = await run(tasks, { people: [1, 2].map(person) });
    expect(emails.length).toBe(2);
    const reviewer = emails.find((e) => e.body.to_email === 'p2@example.test').body;
    expect(reviewer.subject).toBe('Escalation: 2 overdue walkthrough tasks');
    expect(reviewer.text).toContain('assignee: Person1');
    expect(writes.filter((w) => w.table === 'task' && 'escalated_at' in w.payload).flatMap(idsOf).sort()).toEqual(taskIds(tasks).sort());
  });
});

describe('the email cap', () => {
  it('the cap constant is 100', () => {
    expect(SWEEP).toMatch(/const MAX_EMAILS_PER_RUN = 100;/);
  });

  it('never sends more than the cap: 120 people to remind -> 100 emails, 20 left for the next run, unsent ones not stamped', async () => {
    const tasks = Array.from({ length: 120 }, (_, i) => plain(`u${i + 1}`, `Task ${i + 1}`, { due_date: TODAY }));
    const { out, emails, writes } = await run(tasks);
    expect(emails.length).toBe(100);
    expect(out.emails).toBe(100);
    expect(out.capped).toBe(20);
    expect(out.email_cap).toBe(100);
    expect(stampedIds(writes).length).toBe(100); // the 20 capped ones were neither alerted nor stamped, so tomorrow retries them
    expect(writes.filter((w) => w.table === 'system_alert').length).toBe(100);
  });

  it('a request can lower the cap but never raise it', async () => {
    const tasks = Array.from({ length: 10 }, (_, i) => plain(`u${i + 1}`, `Task ${i + 1}`, { due_date: TODAY }));
    const low = await run(tasks, { body: { max_emails: 3 } });
    expect(low.emails.length).toBe(3);
    expect(low.out.capped).toBe(7);
    const high = await run(tasks, { body: { max_emails: 5000 } });
    expect(high.out.email_cap).toBe(100);
  });

  it('walkthrough summaries are counted against the cap and go first, so they are not starved by other tasks', async () => {
    const tasks = [...Array.from({ length: 5 }, (_, i) => wt(`u${i + 1}`, `Item ${i}`)), ...Array.from({ length: 10 }, (_, i) => plain(`u${i + 20}`, `Other ${i}`, { due_date: TODAY }))];
    const { out, emails } = await run(tasks, { body: { max_emails: 6 } });
    expect(emails.length).toBe(6);
    expect(emails.filter((e) => /walkthrough task/.test(e.body.subject)).length).toBe(5);
    expect(out.capped).toBe(9);
  });
});

describe('dry run', () => {
  it('sends nothing and writes nothing (no email, no alert, no stamp, no event, not even a thread), and shows who would be emailed and what it says', async () => {
    const tasks = [...Array.from({ length: 4 }, (_, i) => wt('u1', `Item ${i}`)), wt('u2', 'Solo'), plain('u3', 'Plain task', { due_date: TODAY })];
    const { out, emails, writes } = await run(tasks, { body: { dry_run: true } });
    expect(emails).toEqual([]);
    expect(writes).toEqual([]);
    expect(out.dry_run).toBe(true);
    const summaries = out.results.filter((r) => r.kind === 'walkthrough_summary');
    expect(summaries.length).toBe(2);
    expect(summaries.map((s) => [s.to, s.reminder_tasks, s.would_send]).sort()).toEqual([['p1@example.test', 4, true], ['p2@example.test', 1, true]]);
    expect(summaries[0].body).toContain('Item');
    expect(out.results.filter((r) => r.task_id && r.kind === 'reminder').length).toBe(1);
    expect(out.emails).toBe(3);
  });

  it('as_of lets a dry run look at a later day; a real run ignores it', async () => {
    const tasks = [wt('u1', 'High item', { priority: 'high', due_date: day(3) })];
    // today it is 3 days out: a high-priority reminder day. Looking one day ahead it is 2 days out: not a reminder day.
    const now = await run(tasks, { body: { dry_run: true } });
    expect(now.out.results.length).toBe(1);
    const later = await run(tasks, { body: { dry_run: true, as_of: day(1) } });
    expect(later.out.results.length).toBe(0);
    expect(later.out.today).toBe(day(1));
    const real = await run(tasks, { body: { as_of: day(1) } });
    expect(real.out.as_of).toBe(null);
    expect(real.out.today).toBe(TODAY);
    expect(real.emails.length).toBe(1);
  });
});

describe('source pins', () => {
  it('keeps the earlier skips and recurring rules, and only walkthrough_item is summarised', () => {
    expect(SWEEP).toContain('const SKIP_SWEEP_TASK_TYPES = new Set<string>(["past_due_timesheets", "birthday_heads_up"]);');
    expect(SWEEP).toContain('const REMINDED_CADENCES = new Set(["weekly", "every_other_week", "monthly_first_work_day", "monthly_day"]);');
    expect(SWEEP).toContain('const WALKTHROUGH_TASK_TYPE = "walkthrough_item";');
    expect((SWEEP.match(/WALKTHROUGH_TASK_TYPE/g) || []).length).toBeGreaterThan(2);
  });
  it('sends only through crm-send-messages with the sandbox bypass, and never reads resident or description fields', () => {
    expect(SWEEP).toContain('bypass_sandbox: true');
    expect(SWEEP).not.toMatch(/\bdescription\b\s*[,)]?\s*"|select\([^)]*\bdescription\b/); // description is not selected
    expect(SWEEP).toMatch(/\.select\("id, title, acceptance_criteria, due_date, priority/);
    expect(SWEEP).not.toMatch(/resident_id|resident_name/);
  });
});
