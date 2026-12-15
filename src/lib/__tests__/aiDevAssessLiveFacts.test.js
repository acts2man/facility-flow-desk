// Pins the "research before asking" fix: the assessment carries the CRM's own records, never a raw id, and the agent's
// rules forbid asking the reporter for anything a record holds.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const mig = readFileSync("supabase/migrations/20261214221500_ai_dev_assess_live_facts.sql", "utf8");
const fn = mig.slice(mig.indexOf("create or replace function public.ai_dev_ticket_live_facts"), mig.indexOf("revoke all on function public.ai_dev_ticket_live_facts"));
const prep = mig.slice(mig.indexOf("CREATE OR REPLACE FUNCTION public.ai_dev_assess_prepare"));

describe("ai_dev_ticket_live_facts", () => {
  it("is service-role only", () => {
    for (const who of ["public", "anon", "authenticated"]) {
      expect(mig).toContain(`revoke all on function public.ai_dev_ticket_live_facts(uuid) from ${who};`);
    }
    expect(mig).toContain("grant execute on function public.ai_dev_ticket_live_facts(uuid) to service_role;");
  });
  it("writes nothing", () => {
    expect(fn).not.toMatch(/\b(insert|update|delete)\s+(into\s+)?public\./i);
    expect(fn).toMatch(/\bstable\b/);
  });
  it("never writes a record id, name or contact field into the text (the issue scan refuses uuids)", () => {
    expect(fn).not.toMatch(/(?<!v_prof )\|\|\s*(r|p|i|g|tk)\.id\b/); // v_prof is a uuid[] used for labels only
    for (const col of ["first_name", "last_name", "date_of_birth", "payer_email", "payer_name", "billing_contact_email", "billing_contact_phone", "responsible_party_name", "created_by_email", "performed_by_email"]) {
      // A column may be tested (is it null?) but never concatenated into the text.
      expect(fn).not.toMatch(new RegExp(`\\|\\|\\s*(coalesce\\()?\\w+\\.${col}\\b`));
    }
    expect(fn).toContain("ai_developer_redact(public.ai_developer_redact_resident_names(");
  });
  it("fits inside the dispatcher's 3000-character section", () => {
    expect(fn).toMatch(/length\(v_out\) > 2550/);
  });
});

describe("ai_dev_assess_prepare", () => {
  it("attaches the live facts to every assessment", () => {
    expect(prep).toContain("public.ai_dev_ticket_live_facts(p_ticket_id)");
    expect(prep).toMatch(/'answers', btrim\(concat_ws/);
  });
});

describe("the agent's rules", () => {
  it("forbid asking the reporter what a record holds", () => {
    const skill = readFileSync(".claude/skills/crm-assignment/SKILL.md", "utf8");
    const agent = readFileSync(".claude/agents/crm-engineer.md", "utf8");
    const issue = readFileSync("supabase/functions/_shared/githubHandoff.ts", "utf8");
    expect(skill).toMatch(/Never put a question to the reporter about what a record holds/);
    expect(agent).toMatch(/never ask a person for something a record holds/);
    expect(issue).toMatch(/Never ask the reporter what a record holds/);
  });
});
