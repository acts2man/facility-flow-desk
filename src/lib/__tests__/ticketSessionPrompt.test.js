// renderPrompt shape + protected-review wording. Pure, no network, no Claude.
import { describe, it, expect } from "vitest";
import { renderPrompt } from "../../../scripts/agent/ticket-session.mjs";

const SAMPLE = {
  thread: { classification: "missing_feature", module_id: "billing_invoicing", protected_review: true },
  context: {
    ticket: {
      ticket_number: "TKT-01061",
      subject: "cash not deposited box missing for PNI",
      description: "Only invoice payments have it. Phone [phone]. SSN [ssn].",
      category: "billing_invoicing", reporter_role: "executive_director", referrer_path: "/residents",
    },
    prior_triage: { confidence: "high", fix_type: "reply_only", classification: null, root_cause: "x", proposed_fix: "y", evidence: "z" },
    messages: [{ author_kind: "user", body: "Please add it to PNI too." }],
  },
  messages: [{ author: "system", kind: "status", body: "Thread opened." }],
};

describe("ticket-session renderPrompt", () => {
  it("protected tickets carry the explicit refusal line and the forbidden paths", () => {
    const p = renderPrompt(SAMPLE);
    expect(p).toContain("Protected review: YES");
    expect(p).toContain("billing/");
    expect(p).toContain("permissions.js");
    expect(p).toContain("migration");
    expect(p).toContain("supabase/functions");
  });
  it("tells Claude Code the prior triage is a hypothesis, not a conclusion", () => {
    expect(renderPrompt(SAMPLE)).toMatch(/treat it as a hypothesis to verify/);
  });
  it("prints the engineering conversation and the ticket thread separately", () => {
    const p = renderPrompt(SAMPLE);
    expect(p).toContain("## Ticket thread");
    expect(p).toContain("## Engineering conversation so far");
  });
  it("asks for exactly one JSON object with a kind from the fixed list", () => {
    const p = renderPrompt(SAMPLE);
    expect(p).toContain('{"kind":"message"|"question"|"plan"|"finding","body":"..."}');
    expect(p).toMatch(/every path ends at a human-reviewed pull request/);
  });
  it("non-protected ticket does not shout the refusal line", () => {
    const soft = { ...SAMPLE, thread: { ...SAMPLE.thread, protected_review: false, module_id: "dashboard" } };
    expect(renderPrompt(soft)).toContain("Protected review: no");
  });
});
