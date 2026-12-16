import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const MIG = path.join(process.cwd(), "supabase/migrations/20261202070000_send_training_reply.sql");
const SQL = fs.readFileSync(MIG, "utf8");
const PROGRESS = fs.readFileSync(path.join(process.cwd(), "src/lib/aiDeveloperTicketProgress.js"), "utf8");

describe("a training_reply ticket can be finished", () => {
  it("the stall this fixes is real: 40% is the Assessment-returned milestone", () => {
    // reached = 3 -> the fourth entry of the percent table -> 40.
    const table = /\[0, 5, 15, 40, 55, 75\]\[progress\.reached\]/;
    expect(PROGRESS).toMatch(table);
    // and the label already says the guidance needs sending
    expect(PROGRESS).toContain("Assessment returned — guidance to send");
  });

  it("only answers a ticket the assessment says needs no code", () => {
    expect(SQL).toMatch(/a\.recommendation <> 'training_reply'/);
    expect(SQL).toMatch(/finish that work instead of answering it/);
  });

  it("never generates the reply from the assessment's field lists", () => {
    expect(SQL).toMatch(/not between 40 and 4000/);
    expect(SQL).toMatch(/it is never generated from the assessment/);
    // the reply is a parameter, not assembled from requirements/acceptance_criteria
    expect(SQL).not.toMatch(/array_to_string\(\s*a\.(requirements|acceptance_criteria)/);
  });

  it("keeps ONE public reply per ticket, across this path and the deployed-fix path", () => {
    // same marker ai_dev_archive_deployed_ticket tests, so the two cannot double up
    expect(SQL).toMatch(/metadata \? 'ai_developer_outcome'/);
    expect(SQL).toMatch(/ai_developer_outcome', true/);
    expect(SQL).toMatch(/already had a reply on this ticket/);
  });

  it("the reply is public and the thread status stays internal", () => {
    expect(SQL).toMatch(/kind, body, is_internal, metadata\)\s*\n\s*values \(tk\.id, 'ai', 'AI Developer', 'resolution', v_text, false/);
    // the thread message goes through the existing mirror trigger, which marks it internal
    expect(SQL).toMatch(/ai_developer_message \(thread_id, author_kind, kind, body\)/);
    expect(SQL).toMatch(/'system', 'status'/);
  });

  it("uses the terminal engineering_status the CHECK actually allows", () => {
    expect(SQL).toMatch(/engineering_status = 'closed'/);
    expect(SQL).not.toMatch(/engineering_status = 'resolved'/);
  });

  it("dry run is the default and writes nothing", () => {
    expect(SQL).toMatch(/p_dry_run boolean default true/);
    expect(SQL).toMatch(/if p_dry_run then\s*\n\s*return jsonb_build_object/);
  });

  it("both functions apply the SAME gate", () => {
    const gate = /ai_developer_is_admin\(\)/g;
    expect((SQL.match(gate) || []).length).toBeGreaterThanOrEqual(2);
    expect(SQL).toMatch(/or session_user in \('postgres', 'supabase_admin'\)\)/);
    expect(SQL).toMatch(/could SEND a reply but could never SEE/);
  });

  it("does not redact, because this reply stays inside the CRM", () => {
    expect(SQL).not.toMatch(/ai_developer_redact\(/);
    expect(SQL).toMatch(/NOT REDACTED, deliberately/);
  });

  it("revokes PUBLIC and anon on both definer functions", () => {
    expect(SQL).toMatch(/revoke all on function public\.ai_dev_send_training_reply\(uuid, text, boolean\) from public, anon/);
    expect(SQL).toMatch(/revoke all on function public\.ai_dev_training_replies_pending\(\) from public, anon/);
  });

  it("touches no billing or resident object", () => {
    for (const bad of ["accounting_invoice", "accounting_payment", "billing_profile", "payer_alias", "next_invoice_date"]) {
      expect(SQL).not.toContain(bad);
    }
  });
});
