import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
const SQL = read("supabase/migrations/20261202100000_ai_dev_talk_to_reporter.sql");

describe("the agent can ask the reporter, and the answer resumes the work", () => {
  it("a question is a DIFFERENT message from the one terminal reply", () => {
    // ai_dev_archive_deployed_ticket and ai_dev_send_training_reply both guard on
    // 'ai_developer_outcome'. A question must not use that marker or it would
    // consume the single reply a ticket is allowed.
    expect(SQL).toMatch(/'ai_developer_question', true/);
    expect(SQL).not.toMatch(/'ai_developer_outcome', true/);
  });

  it("sends the questions verbatim, not rewritten", () => {
    expect(SQL).toMatch(/foreach v_q in array a\.questions loop/);
    expect(SQL).toMatch(/btrim\(v_q\)/);
    expect(SQL).toMatch(/sent VERBATIM/);
  });

  it("only asks when there is something to ask and someone to ask", () => {
    expect(SQL).toMatch(/cardinality\(coalesce\(a\.questions, array\[\]::text\[\]\)\) = 0/);
    expect(SQL).toMatch(/this thread has no ticket, so there is no reporter to ask/);
  });

  it("never asks twice over the top of an unanswered question", () => {
    expect(SQL).toMatch(/if t\.awaiting_reporter_since is not null then/);
    expect(SQL).toMatch(/already been asked and has not replied yet/);
  });

  it("will not write to a closed ticket", () => {
    expect(SQL).toMatch(/tk\.archived_at is not null or coalesce\(tk\.status, 'open'\) not in \('open', 'in_progress'\)/);
  });

  it("the reporter's reply is what resumes the work", () => {
    expect(SQL).toMatch(/create trigger trg_ai_dev_reporter_reply_resumes_work/);
    // only a real reply from the reporter, not our own messages or internal notes
    expect(SQL).toMatch(/if NEW\.is_internal or coalesce\(NEW\.author_kind, ''\) <> 'user' then return NEW; end if;/);
    expect(SQL).toMatch(/set awaiting_reporter_since = null/);
  });

  it("resumes through the EXISTING dispatcher, by queueing a reassessment", () => {
    expect(SQL).toMatch(/insert into public\.ai_developer_reassessment/);
    expect(SQL).toMatch(/completed_at is null/); // one at a time
    expect(SQL).toMatch(/ai_dev_assess_candidates/); // the comment naming why
  });

  it("uses an author_kind the CHECK allows", () => {
    // 'user' is rejected by ai_developer_message_author_kind_check
    expect(SQL).toMatch(/values \(t\.id, 'system', 'status',\s*\n?\s*'The reporter answered: '/);
    expect(SQL).not.toMatch(/values \(t\.id, 'user', 'status'/);
  });

  it("dry run is the default", () => {
    expect(SQL).toMatch(/p_dry_run boolean default true/);
    expect(SQL).toMatch(/if p_dry_run then\s*\n\s*return jsonb_build_object\(\s*\n?\s*'asked', false, 'dry_run', true/);
  });

  it("revokes PUBLIC and anon on both callable functions", () => {
    expect(SQL).toMatch(/revoke all on function public\.ai_dev_ask_reporter\(uuid, boolean\) from public, anon/);
    expect(SQL).toMatch(/revoke all on function public\.ai_dev_reporter_questions_pending\(\) from public, anon/);
  });

  it("touches no billing or resident object", () => {
    for (const bad of ["accounting_invoice", "accounting_payment", "billing_profile", "payer_alias", "public.resident"]) {
      expect(SQL).not.toContain(bad);
    }
  });

  it("records the measured reason it exists", () => {
    // 473 internal notes against 3 public replies is the whole argument.
    expect(SQL).toMatch(/473 internal notes/);
    expect(SQL).toMatch(/11 of the 15 open tickets have never had any/);
  });
});
