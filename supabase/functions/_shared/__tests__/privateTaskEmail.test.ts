import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countsSubject, EVENT_SUBJECTS, eventSubject, FALLBACK_SUBJECT, isPrivateSubject, newTasksSubject, privateTaskMail, taskPath } from "../privateTaskEmail.ts";
import { TASK_ALERT_TYPES } from "../../../../src/lib/taskAlerts.js";

const ID = "0f0e0d0c-1111-4222-8333-444455556666";
const ID2 = "1f0e0d0c-1111-4222-8333-444455556666";

describe("private task emails", () => {
  it("says the counts in plain words", () => {
    expect(countsSubject({ dueToday: 2 })).toBe("You have 2 tasks due today. Open the CRM.");
    expect(countsSubject({ overdue: 1 })).toBe("You have 1 task overdue. Open the CRM.");
    expect(countsSubject({ overdue: 3, dueToday: 2, dueSoon: 1, followUp: 4 }))
      .toBe("You have 3 tasks overdue, 2 tasks due today, 1 task due soon and 4 tasks to follow up on. Open the CRM.");
    expect(countsSubject({})).toBe(FALLBACK_SUBJECT);
    expect(newTasksSubject(1)).toBe("You have 1 new task. Open the CRM.");
  });

  it("accepts every sentence it can make and refuses everything else", () => {
    const made = [FALLBACK_SUBJECT, ...Object.values(EVENT_SUBJECTS), newTasksSubject(12)];
    for (const o of [0, 1]) for (const d of [0, 2]) for (const s of [0, 1]) for (const f of [0, 9]) made.push(countsSubject({ overdue: o, dueToday: d, dueSoon: s, followUp: f }));
    for (const m of made) expect(isPrivateSubject(m), m).toBe(true);
    for (const bad of ["Overdue: Call about A.B.", "You have 2 tasks due today. Open the CRM. A.B.", "A.B. You have 2 tasks due today. Open the CRM.",
      "You have 2 tasks due today.\nA.B.", "You have 2 tasks due today. Open the CRM.\n", "", null, 5, {}]) expect(isPrivateSubject(bad)).toBe(false);
  });

  it("the database accepts exactly this shape of sentence for the phone", () => {
    const sql = readFileSync("supabase/migrations/20270104051700_task_push_queue.sql", "utf8");
    const re = new RegExp(/body ~ '([^']+)'/.exec(sql)![1]);
    for (const m of [FALLBACK_SUBJECT, ...Object.values(EVENT_SUBJECTS), countsSubject({ overdue: 3, dueToday: 2, followUp: 1 }), newTasksSubject(3)]) expect(re.test(m), m).toBe(true);
    expect(re.test("Overdue: call (916) 555-0100")).toBe(false);
  });

  it("rebuilds the whole email: nothing the caller wrote survives except one task link", () => {
    const m = privateTaskMail("Overdue: Refill for Jane Example", `Jane Example at Home 9. https://sacseniorcarecrm.com/tasks?task=${ID}`);
    expect(m.subject).toBe(FALLBACK_SUBJECT);
    expect(m.text).toBe(`${FALLBACK_SUBJECT}\n\nhttps://sacseniorcarecrm.com/tasks?task=${ID}`);
    expect(JSON.stringify(m)).not.toMatch(/Jane|Home 9|Refill/);
  });

  it("links to one task only when there is one, and never to another site", () => {
    const u = (i: string) => `https://sacseniorcarecrm.com/tasks?task=${i}`;
    expect(taskPath(`${u(ID)} ${u(ID)}`)).toBe(`/tasks?task=${ID}`);
    expect(taskPath(`${u(ID)} ${u(ID2)}`)).toBe("/tasks");
    expect(taskPath(`https://evil.example/tasks?task=${ID}`)).toBe("/tasks");
    expect(taskPath(undefined)).toBe("/tasks");
  });

  it("has a sentence for every task alert type the browser emails", () => {
    for (const t of Object.values(TASK_ALERT_TYPES) as string[]) if (t !== "task_reminder") expect(eventSubject(t), t).not.toBe(FALLBACK_SUBJECT);
    expect(eventSubject("constructor")).toBe(FALLBACK_SUBJECT);
  });

  it("crm-send-messages rebuilds task mail before it is sent or logged", () => {
    const src = readFileSync("supabase/functions/crm-send-messages/index.ts", "utf8");
    const i = src.indexOf("privateTaskMail(p.subject, p.text)");
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(src.indexOf("https://api.resend.com/emails"));
    expect(src).toMatch(/inbox_type === "task"/);
    expect(src).toMatch(/p\.cc = undefined; p\.bcc = undefined; p\.attachment_urls = undefined/);
    expect(src.indexOf("task_push_enqueue")).toBeGreaterThan(src.indexOf('error: "resend_failed"'));
  });
});
