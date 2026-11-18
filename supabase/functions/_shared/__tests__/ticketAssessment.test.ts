// Stage B: a support ticket becomes an engineering assessment with no administrator in the loop.
//
// The thing being protected here is not an approval click - it is that nothing leaves the CRM that a person has not seen, and
// that an assessment cannot turn into a change. So these tests are about refusals: a ticket whose own text still looks
// personal is never sent, a run that cannot read the candidate list dispatches nothing, and an assessment issue never asks for
// an implementation.
import { describe, it, expect, vi } from "vitest";
import { handleAssess, assemble, type AssessDeps } from "../githubHandoffHandlers.ts";
import { buildAssignment, summarizeEvent, parseMarker, markerMatchesBody, REPO, MODE_TEXT } from "../githubHandoff.ts";

const T = "11111111-1111-4111-8111-111111111111";
const REF = "123e4567-e89b-42d3-a456-426614174000";
const ZERO = "00000000-0000-0000-0000-000000000000";

const prepared = (over: any = {}) => ({
  seq: 1, kind: "assess", thread_id: T, prior_issue: null, answers: "",
  thread: { id: T, title: "TKT-01067: How to add new lead when they was once a resident", classification: null, module_id: "pipeline", protected_review: false },
  context: { ticket: { ticket_number: "TKT-01067", subject: "How to add new lead when they was once a resident", description: "", category: "placement" } },
  plan: null, ...over,
});

function deps(over: Partial<AssessDeps> = {}, candidates: any[] = [{ ticket_id: "22222222-2222-4222-8222-222222222222", ticket_number: "TKT-01067" }]) {
  const calls: string[] = []; let status = "reserved";
  const d: AssessDeps = {
    candidates: vi.fn(async () => { calls.push("candidates"); return { candidates, limit_left: 3 }; }),
    prepare: vi.fn(async () => { calls.push("prepare"); return prepared(); }),
    reserve: vi.fn(async () => { calls.push("reserve"); return { reused: false, link_id: "l1", ref: REF, seq: 1 }; }),
    block: vi.fn(async (_t: string, reason: string) => { calls.push(`block:${reason.slice(0, 24)}`); }),
    residentNames: vi.fn(async () => ["Walter Whitfield"]),
    linkForSend: vi.fn(async () => ({ id: "l1", ref: REF, seq: 1, kind: "assess", status, issue_number: null })),
    claimCreate: vi.fn(async () => { calls.push("claim"); return true; }),
    markSent: vi.fn(async () => { calls.push("sent"); status = "sent"; }),
    markFailed: vi.fn(async (_id: string, why: string) => { calls.push(`failed:${why.slice(0, 20)}`); }),
    gh: {
      ensureLabels: vi.fn(async () => { calls.push("labels"); }),
      findIssueByRef: vi.fn(async () => null),
      createIssue: vi.fn(async () => { calls.push("create"); return { number: 4100, html_url: `https://github.com/${REPO}/issues/4100` }; }),
    },
    ...over,
  };
  return { d, calls, setStatus: (s: string) => { status = s; } };
}

describe("the assessment issue asks for an assessment, not a change", () => {
  it("says what must be answered, in which shape, and that no file may change", async () => {
    const a = await buildAssignment({ kind: "assess", ref: REF, seq: 1, ticketNumber: "TKT-01067", moduleId: "pipeline", classification: null,
      protectedReview: false, subject: "How to add new lead when they was once a resident", report: "" });
    expect(a.mode).toBe("assess");
    expect(a.body).toContain("ASSESS THIS SUPPORT TICKET");
    expect(a.body).toContain("change no file, create no branch, open no pull request");
    expect(a.body).toContain("```json care-hub-assessment");
    expect(a.body).toContain(`<!-- care-hub:assessment v1 ref=${REF} -->`);
    for (const k of ["bug", "missing_feature", "data_problem", "configuration_problem", "training_request", "workflow_conflict", "incomplete_requirements", "needs_info"]) {
      expect(a.body, k).toContain(k);
    }
    expect(a.body).toContain("acceptance_criteria");
    expect(a.body).toContain("cross_module_risks");
    expect(parseMarker(a.body)).toMatchObject({ mode: "assess", ref: REF, protectedReview: false });
    expect(await markerMatchesBody(a.body)).toBe(true);
  });
  it("tells the run not to judge the request by the reporter's vocabulary, and how to check the database", async () => {
    const a = await buildAssignment({ kind: "assess", ref: REF, seq: 1, ticketNumber: "TKT-01067", moduleId: null, classification: null,
      protectedReview: false, subject: "How do I do the thing", report: "" });
    expect(MODE_TEXT.assess).toMatch(/never by whether they used technical words/);
    expect(a.body).toMatch(/only `training_request` if you found the working path/);
    expect(a.body).toMatch(/blocked by a guard, a permission or a missing field/);
    expect(a.body).toMatch(/knowledge\.mjs query|arch\.mjs db/);
    expect(a.body).toMatch(/never infer a column or a constraint from client code/);
  });
  it("stays an assessment in a protected area (a read is safe; what follows is a person's decision)", async () => {
    const a = await buildAssignment({ kind: "assess", ref: REF, seq: 1, ticketNumber: "TKT-01061", moduleId: "billing_invoicing", classification: "missing_feature",
      protectedReview: true, subject: "cash not deposited box missing for PNI", report: "" });
    expect(a.mode).toBe("assess");
    expect(a.protectedReview).toBe(true);
    expect(a.body).toContain("Protected-code review: **required.**");
    expect(a.body).toContain("change no file");
  });
  it("never carries a release permission", async () => {
    await expect(buildAssignment({ kind: "assess", ref: REF, seq: 1, ticketNumber: null, moduleId: null, classification: null, protectedReview: false,
      subject: "x", report: "y", releaseAuto: true })).rejects.toThrow(/never releases/);
  });
  it("the webhook recognises an assessment comment, and only with the marker", () => {
    const ev = (body: string) => summarizeEvent("issue_comment", { action: "created", repository: { full_name: REPO }, sender: { login: "acts2man" },
      issue: { number: 4100 }, comment: { id: 9010, body } });
    expect(ev(`<!-- care-hub:assessment v1 ref=${REF} -->\nIt is a workflow conflict.`)).toMatchObject({ comment_kind: "assessment" });
    expect(ev(`<!-- care-hub:result v1 ref=${REF} -->\nDone.`)).toMatchObject({ comment_kind: "result" });
    expect(ev("An assessment, I promise")).toMatchObject({ comment_kind: null, comment_text: null });
    expect(ev(`<!-- care-hub:assessment v2 ref=${REF} -->\nx`)).toMatchObject({ comment_kind: null });
  });
});

describe("the dispatcher", () => {
  it("dispatches an eligible ticket end to end, in the right order", async () => {
    const { d, calls } = deps();
    const r = await handleAssess(d, { limit: 2 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ dispatched: 1, considered: 1 });
    expect((r.body as any).results[0]).toMatchObject({ ticket: "TKT-01067", outcome: "dispatched", issue_number: 4100 });
    expect(calls).toEqual(["candidates", "prepare", "reserve", "claim", "labels", "create", "sent"]);
  });
  it("sends the ticket's own redacted words and nothing added to them", async () => {
    const { d } = deps();
    await handleAssess(d, {});
    const [title, body] = (d.gh.createIssue as any).mock.calls[0];
    expect(title).toContain("How to add new lead when they was once a resident");
    expect(body).toContain("care-hub-ref: ") || expect(body).toContain("care-hub:v1");
    expect(body).not.toMatch(/Walter Whitfield/);
    expect(await markerMatchesBody(body)).toBe(true);
  });
  it("refuses to send a ticket whose own text still looks personal, records why in counts, and creates no issue", async () => {
    const { d, calls } = deps({ prepare: vi.fn(async () => prepared({
      context: { ticket: { ticket_number: "TKT-01100", subject: "Roster will not open", description: "It fails for Walter Whitfield, call 916-555-0142" } },
    })) });
    const r = await handleAssess(d, {});
    expect((r.body as any).results[0]).toMatchObject({ outcome: "blocked" });
    expect((r.body as any).results[0].reason).toMatch(/item\(s\) that look personal or financial/);
    expect((r.body as any).results[0].reason).not.toMatch(/Walter|916/);
    expect(calls).toEqual(["candidates", "block:the ticket text still co"]);   // the custom prepare in this case does not log
    expect(d.gh.createIssue).not.toHaveBeenCalled();
    expect(d.reserve).not.toHaveBeenCalled();
  });
  it("dispatches nothing when the switch is off or there is nothing eligible", async () => {
    const { d } = deps({ candidates: vi.fn(async () => ({ candidates: [], reason: "automatic ticket assessment is switched off" })) });
    const r = await handleAssess(d, {});
    expect(r.body).toMatchObject({ dispatched: 0, reason: "automatic ticket assessment is switched off" });
    expect(d.prepare).not.toHaveBeenCalled();
  });
  it("dispatches nothing when the resident-name check cannot run (fail closed)", async () => {
    const { d } = deps({ residentNames: vi.fn(async () => { throw new Error("down"); }) });
    const r = await handleAssess(d, {});
    expect(r.status).toBe(503);
    expect(d.prepare).not.toHaveBeenCalled();
    expect(d.gh.createIssue).not.toHaveBeenCalled();
  });
  it("a database refusal for one ticket is reported and does not stop the others", async () => {
    let n = 0;
    const { d } = deps({ prepare: vi.fn(async () => { n++; if (n === 1) throw Object.assign(new Error("this ticket already has an assessment"), { code: "P0001" }); return prepared(); }) },
      [{ ticket_id: "22222222-2222-4222-8222-222222222222", ticket_number: "TKT-A" }, { ticket_id: "33333333-3333-4333-8333-333333333333", ticket_number: "TKT-B" }]);
    const r = await handleAssess(d, { limit: 2 });
    expect((r.body as any).results.map((x: any) => [x.ticket, x.outcome])).toEqual([["TKT-A", "skipped"], ["TKT-B", "dispatched"]]);
    expect((r.body as any).dispatched).toBe(1);
  });
  it("never creates a second issue for a reservation that is already sent, or when another dispatcher holds the claim", async () => {
    const a = deps(); a.setStatus("sent");
    const r1 = await handleAssess(a.d, {});
    expect((r1.body as any).results[0]).toMatchObject({ outcome: "already" });
    expect(a.d.gh.createIssue).not.toHaveBeenCalled();
    const b = deps({ claimCreate: vi.fn(async () => false) });
    const r2 = await handleAssess(b.d, {});
    expect((r2.body as any).results[0]).toMatchObject({ outcome: "already" });
    expect(b.d.gh.createIssue).not.toHaveBeenCalled();
  });
  it("an issue GitHub may have created despite an error is adopted, never duplicated", async () => {
    let looked = 0;
    const { d } = deps({ gh: {
      ensureLabels: vi.fn(async () => {}),
      findIssueByRef: vi.fn(async () => (++looked === 1 ? null : { number: 4242, html_url: `https://github.com/${REPO}/issues/4242` })),
      createIssue: vi.fn(async () => { throw new Error("502 from GitHub"); }),
    } });
    const r = await handleAssess(d, {});
    expect((r.body as any).results[0]).toMatchObject({ outcome: "dispatched", issue_number: 4242, reused_existing_issue: true });
    expect(d.markFailed).not.toHaveBeenCalled();
  });
  it("an issue that was created but could not be recorded is reported as such, not retried into a duplicate", async () => {
    const { d } = deps({ markSent: vi.fn(async () => { throw new Error("database unreachable"); }) });
    const r = await handleAssess(d, {});
    expect((r.body as any).results[0]).toMatchObject({ outcome: "created_not_recorded", issue_number: 4100 });
    expect((d.markSent as any).mock.calls.length).toBe(3);
  });
  it("honours the limit and never asks for more than five", async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ticket_id: `4444444${i}-4444-4444-8444-444444444444`, ticket_number: `TKT-${i}` }));
    const { d } = deps({}, many);
    await handleAssess(d, { limit: 99 });
    expect((d.candidates as any).mock.calls[0][0]).toBe(5);
    expect((d.prepare as any).mock.calls.length).toBe(5);
  });
  it("assemble produces the same text for the same ticket, so the reservation hash is stable", async () => {
    const p = prepared();
    const one = await assemble(p, "assess", undefined, ZERO);
    const two = await assemble(p, "assess", undefined, ZERO);
    expect(one.bodySha256).toBe(two.bodySha256);
    const withRef = await assemble(p, "assess", undefined, REF);
    expect(withRef.bodySha256).not.toBe(one.bodySha256);
  });
});
