import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  MIN_ANSWER_CHARS,
  MAX_ANSWER_CHARS,
  pickQuestion,
  otherQuestionCount,
  validateAnswer,
  answerBody,
  askedAgo,
  promptHeadline,
  questionThread,
} from "../aiDeveloperQuestion";

const ROOT = path.resolve(__dirname, "../..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const MIGRATION = read("supabase/migrations/20261202201500_ai_dev_reporter_sees_the_question.sql");
// The executable statements with the `--` commentary stripped. The header
// deliberately NAMES the objects this migration leaves alone (and quotes the
// live measurement), so "does not touch X" has to be asserted against the SQL
// that runs, not against the prose that explains it.
const SQL = MIGRATION.replace(/^\s*--.*$/gm, "").replace(/\n{2,}/g, "\n");

const row = (o = {}) => ({
  ticket_id: "11111111-1111-1111-1111-111111111111",
  ticket_number: "TKT-01055",
  subject: "Deposit screen",
  question: "Which PNI screen were you on?",
  asked_at: "2026-12-01T20:57:40-08:00",
  ...o,
});

describe("pickQuestion", () => {
  it("nothing waiting → null, for every shape of nothing", () => {
    for (const v of [null, undefined, [], "oops", {}]) expect(pickQuestion(v)).toBeNull();
  });

  it("takes the oldest, because that is the work that has waited longest", () => {
    // ai_dev_my_open_question() orders oldest first; we take the first usable row.
    const picked = pickQuestion([row({ ticket_number: "TKT-01030" }), row({ ticket_number: "TKT-01065" })]);
    expect(picked.ticketNumber).toBe("TKT-01030");
  });

  it("skips a row with no question text or no ticket rather than showing an empty prompt", () => {
    expect(pickQuestion([row({ question: "   " }), row({ ticket_number: "TKT-9" })]).ticketNumber).toBe("TKT-9");
    expect(pickQuestion([row({ ticket_id: null })])).toBeNull();
    expect(pickQuestion([row({ question: "" })])).toBeNull();
  });

  it("trims the question and tolerates a missing number or subject", () => {
    const p = pickQuestion([row({ question: "  Which screen?  ", ticket_number: null, subject: null })]);
    expect(p.question).toBe("Which screen?");
    expect(p.ticketNumber).toBeNull();
    expect(p.subject).toBeNull();
  });
});

describe("otherQuestionCount", () => {
  it("counts what is waiting behind the one on screen", () => {
    expect(otherQuestionCount([])).toBe(0);
    expect(otherQuestionCount([row()])).toBe(0);
    expect(otherQuestionCount([row(), row(), row()])).toBe(2);
    expect(otherQuestionCount(null)).toBe(0);
  });

  it("does not count rows that would never be shown", () => {
    expect(otherQuestionCount([row(), row({ question: "" }), row({ ticket_id: null })])).toBe(0);
  });
});

describe("validateAnswer", () => {
  it("empty is refused with a plain instruction", () => {
    expect(validateAnswer("").ok).toBe(false);
    expect(validateAnswer("   ").problem).toBe("Type your answer first.");
  });

  it("a bare 'yes' is refused — it would restart an investigation that asks the same thing again", () => {
    const v = validateAnswer("yes");
    expect(v.ok).toBe(false);
    expect(v.problem).toMatch(/more character/);
  });

  it("says how many characters are missing, not 'invalid'", () => {
    const short = "a".repeat(MIN_ANSWER_CHARS - 3);
    expect(validateAnswer(short).problem).toMatch(/^3 more characters/);
    expect(validateAnswer("a".repeat(MIN_ANSWER_CHARS - 1)).problem).toMatch(/^1 more character —/);
  });

  it("one real sentence passes", () => {
    const v = validateAnswer("I was adding a new deposit on the PNI screen.");
    expect(v).toEqual({ ok: true, problem: null });
  });

  it("an essay is refused and points at the ticket instead", () => {
    const v = validateAnswer("x".repeat(MAX_ANSWER_CHARS + 1));
    expect(v.ok).toBe(false);
    expect(v.problem).toMatch(/reply on the ticket itself/);
    expect(validateAnswer("x".repeat(MAX_ANSWER_CHARS)).ok).toBe(true);
  });
});

describe("answerBody", () => {
  it("sends the answer exactly as typed, only trimmed — never reworded", () => {
    expect(answerBody("  It was the deposit screen.  ")).toBe("It was the deposit screen.");
    expect(answerBody("Line one\n\nLine two")).toBe("Line one\n\nLine two");
    expect(answerBody(null)).toBe("");
  });
});

describe("askedAgo", () => {
  const now = new Date("2026-12-02T20:00:00Z");
  it("reads in plain words", () => {
    expect(askedAgo("2026-12-02T19:59:00Z", now)).toBe("just now");
    expect(askedAgo("2026-12-02T18:30:00Z", now)).toBe("an hour ago");
    expect(askedAgo("2026-12-02T10:00:00Z", now)).toBe("10 hours ago");
    expect(askedAgo("2026-12-01T10:00:00Z", now)).toBe("yesterday");
    expect(askedAgo("2026-11-29T10:00:00Z", now)).toBe("3 days ago");
  });

  it("never claims a question was asked in the future, and never throws", () => {
    expect(askedAgo("2026-12-05T00:00:00Z", now)).toBe("");
    expect(askedAgo("not a date", now)).toBe("");
    expect(askedAgo(null, now)).toBe("");
  });
});

describe("the prompt the reporter reads", () => {
  it("names the ticket so it is obvious what this is about", () => {
    expect(promptHeadline(pickQuestion([row()]))).toBe("The AI developer has a question about TKT-01055");
    expect(promptHeadline(pickQuestion([row({ ticket_number: null })]))).toBe("The AI developer has a question");
    expect(promptHeadline(null)).toBe("");
  });

  it("shows the agent's own question, with the ticket and how long it has waited", () => {
    const [turn] = questionThread(pickQuestion([row()]));
    expect(turn.role).toBe("assistant");
    expect(turn.content).toContain("TKT-01055");
    expect(turn.content).toContain("Deposit screen");
    expect(turn.content).toContain("Which PNI screen were you on?");
    expect(turn.content).toMatch(/asked /);
  });

  it("renders without a subject or a date", () => {
    const [turn] = questionThread(pickQuestion([row({ subject: null, asked_at: null })]));
    expect(turn.content).toContain("Which PNI screen were you on?");
    expect(turn.content).not.toContain("asked ");
    expect(questionThread(null)).toEqual([]);
  });
});

describe("the migration's safety properties", () => {
  it("is reporter-scoped on the REAL auth.uid(), never the impersonation mapping", () => {
    expect(MIGRATION).toMatch(/tk\.reporter_id = auth\.uid\(\)/);
    expect(MIGRATION).toMatch(/auth\.uid\(\) is not null/);
    expect(SQL).not.toContain("effective_actor_uuid");
  });

  it("takes no argument, so a caller cannot ask about somebody else", () => {
    expect(MIGRATION).toMatch(/create or replace function public\.ai_dev_my_open_question\(\)/);
  });

  it("revokes PUBLIC and anon, and grants only authenticated and service_role", () => {
    expect(MIGRATION).toMatch(/revoke all on function public\.ai_dev_my_open_question\(\) from public, anon/);
    expect(MIGRATION).toMatch(/grant execute on function public\.ai_dev_my_open_question\(\) to authenticated/);
  });

  it("returns the question text only — no assessment, evidence, module or thread id", () => {
    const returns = MIGRATION.split("returns table (")[1].split(")")[0];
    for (const forbidden of ["recommendation", "protected", "evidence", "acceptance",
                             "module", "internal_notes", "thread_id", "link_id", "questions"]) {
      expect(returns, forbidden).not.toContain(forbidden);
    }
    for (const needed of ["ticket_id", "ticket_number", "subject", "question", "asked_at"]) {
      expect(returns).toContain(needed);
    }
  });

  it("only ever shows a question that was actually SENT, not one merely written down", () => {
    expect(MIGRATION).toMatch(/not m\.is_internal/);
    expect(MIGRATION).toMatch(/m\.metadata \? 'ai_developer_question'/);
  });

  it("stops prompting as soon as the reporter has said anything since", () => {
    expect(MIGRATION).toMatch(/awaiting_reporter_since is not null/);
    expect(MIGRATION).toMatch(/coalesce\(r\.author_kind, ''\) = 'user'/);
    expect(MIGRATION).toMatch(/r\.created_at > q\.created_at/);
  });

  it("leaves closed and archived tickets alone", () => {
    expect(MIGRATION).toMatch(/tk\.archived_at is null/);
    expect(MIGRATION).toMatch(/coalesce\(tk\.status, 'open'\) in \('open', 'in_progress'\)/);
  });

  it("adds no table, column, trigger, cron job or second write path", () => {
    expect(SQL).not.toMatch(/create table|add column|create trigger|cron\.schedule|cron\.job/i);
    expect(SQL).not.toMatch(/\binsert into\b|\bupdate\s+\w|\bdelete from\b/i);
    expect(SQL).not.toMatch(/drop (table|column|type|schema)|truncate/i);
    // It is one read and its grants, nothing else.
    expect(SQL).not.toMatch(/create (or replace )?(trigger|table|view|policy)/i);
  });

  it("does not touch ai_dev_ask_reporter, the resume trigger or any switch", () => {
    expect(SQL).not.toMatch(/create or replace function public\.ai_dev_ask_reporter/);
    expect(SQL).not.toMatch(/ai_dev_reporter_reply_resumes_work/);
    expect(SQL).not.toMatch(/assess_enabled|implement_enabled|report_to_reporter/);
    // Exactly one function is defined, and it is the new read.
    expect(SQL.match(/create or replace function/gi)).toHaveLength(1);
    expect(SQL).toMatch(/create or replace function public\.ai_dev_my_open_question\(\)/);
  });
});

describe("the client wiring", () => {
  it("the answer is written through the ordinary ticket reply, so the existing trigger resumes the work", () => {
    const api = read("src/lib/aiDeveloperQuestionApi.js");
    expect(api).toContain('import { postReply } from "@/components/support/supportApi"');
    expect(api).toMatch(/return postReply\(\{ ticketId, user, body: answerBody\(text\) \}\)/);
    // No second write path: it must not insert into ticket_message itself.
    expect(api).not.toContain("ticket_message");
  });

  it("naming only the one reporter-scoped RPC", () => {
    const api = read("src/lib/aiDeveloperQuestionApi.js");
    const rpcs = [...api.matchAll(/\.rpc\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(rpcs).toEqual(["ai_dev_my_open_question"]);
  });

  it("the read never throws, so the panel renders even before the migration is applied", () => {
    const api = read("src/lib/aiDeveloperQuestionApi.js");
    expect(api).toMatch(/if \(error\) return \[\]/);
    expect(api).toMatch(/catch \{\s*return \[\]/);
  });

  it("asks nothing while impersonating — the database scopes on the real login", () => {
    const hook = read("src/hooks/useMyOpenQuestion.js");
    expect(hook).toMatch(/const enabled = Boolean\(user\?\.id\) && !isImpersonating/);
    expect(hook).toMatch(/enabled,/);
  });

  it("the bubble and the edge tab say a question is waiting", () => {
    const panel = read("src/components/assistant/DockedAssistant.jsx");
    expect(panel).toContain("The AI developer has a question");
    expect(panel).toContain('{question ? "1 question" : "Ask AI"}');
    expect(panel).toContain("OpenQuestionCard");
  });
});
