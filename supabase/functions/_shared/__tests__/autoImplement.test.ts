// Stage C: an assessment becomes an implementation assignment with nobody translating it.
//
// The approval click is gone, so these tests are about what still refuses. Protected work must never be dispatched, a run
// that cannot read its candidate list must dispatch nothing, the assessment must reach the issue verbatim rather than be
// re-scoped by the agent, and the release tick must never be something this dispatcher can grant itself.
import { describe, it, expect, vi } from "vitest";
import { handleImplementDispatch, assemble, type ImplementDeps } from "../githubHandoffHandlers.ts";
import { buildAssignment, parseMarker, REPO } from "../githubHandoff.ts";

const T = "11111111-1111-4111-8111-111111111111";
const REF = "123e4567-e89b-42d3-a456-426614174000";

const assessment = (over: any = {}) => ({
  kind: "bug", confidence: "high", protected_area: false,
  summary: "A returning resident cannot be re-entered as a lead: the duplicate guard refuses the insert.",
  requirements: ["Let an authorised user record why the person is being re-entered", "Keep the guard for everyone else"],
  acceptance_criteria: ["A returning resident can be added as a lead with a reason recorded", "A lead with no reason is still refused"],
  cross_module_risks: ["lead and resident share guard_duplicate_person"],
  regression_tests: ["duplicateCheck.test.js"],
  evidence: ["supabase/migrations/20261029132630_duplicate_person_check.sql", "src/lib/duplicateCheck.js"],
  ...over,
});

const prepared = (over: any = {}) => ({
  seq: 2, kind: "implement", thread_id: T, prior_issue: 4100, answers: "",
  thread: { id: T, title: "TKT-01067: How to add new lead when they was once a resident", classification: "bug", module_id: "pipeline", protected_review: false },
  context: { ticket: { ticket_number: "TKT-01067", subject: "How to add new lead when they was once a resident", description: "", category: "placement" } },
  plan: null, assessment: assessment(), ...over,
});

function deps(over: Partial<ImplementDeps> = {}, candidates: any[] = [{ thread_id: T, ticket_number: "TKT-01067" }], prep: any = prepared()) {
  const calls: string[] = []; let status = "reserved";
  const d: ImplementDeps = {
    candidates: vi.fn(async () => { calls.push("candidates"); return { candidates, limit_left: 2 }; }),
    prepare: vi.fn(async () => { calls.push("prepare"); return prep; }),
    reserve: vi.fn(async () => { calls.push("reserve"); return { reused: false, link_id: "l1", ref: REF, seq: 2, release_auto: false }; }),
    block: vi.fn(async (_t: string, reason: string) => { calls.push(`block:${reason.slice(0, 24)}`); }),
    residentNames: vi.fn(async () => ["Walter Whitfield"]),
    linkForSend: vi.fn(async () => ({ id: "l1", ref: REF, seq: 2, kind: "implement", status, issue_number: null })),
    claimCreate: vi.fn(async () => { calls.push("claim"); return true; }),
    markSent: vi.fn(async () => { calls.push("sent"); status = "sent"; }),
    markFailed: vi.fn(async (_id: string, why: string) => { calls.push(`failed:${why.slice(0, 20)}`); }),
    gh: {
      ensureLabels: vi.fn(async () => { calls.push("labels"); }),
      findIssueByRef: vi.fn(async () => null),
      createIssue: vi.fn(async () => { calls.push("create"); return { number: 4101, html_url: `https://github.com/${REPO}/issues/4101` }; }),
    },
    ...over,
  };
  return { d, calls, setStatus: (s: string) => { status = s; } };
}

describe("the implementation assignment carries the assessment, and does not re-open it", () => {
  it("renders the assessment's own requirements, criteria, risks and evidence", async () => {
    const a = await assemble(prepared(), "implement", undefined, REF);
    expect(a.body).toContain("A returning resident can be added as a lead with a reason recorded");
    expect(a.body).toContain("lead and resident share guard_duplicate_person");
    expect(a.body).toContain("supabase/migrations/20261029132630_duplicate_person_check.sql");
    // It must say to build THIS, not to re-decide what the ticket is about.
    expect(a.body).toMatch(/implement THIS, do not re-scope it/i);
    // and every acceptance criterion needs a test or a stated reason it cannot have one
    expect(a.body).toMatch(/each one needs a test or a stated reason it cannot have one/i);
    expect(parseMarker(a.body)?.mode).toBe("autonomous");
  });

  it("tells the agent to use the knowledge store, not to invent schema", async () => {
    const a = await assemble(prepared(), "implement", undefined, REF);
    expect(a.body).toMatch(/knowledge/i);
    expect(a.body).toMatch(/arch\.mjs|knowledge\.mjs/);
  });

  it("an implement assignment with neither an approved plan nor an assessment is refused", async () => {
    await expect(assemble(prepared({ assessment: null, plan: null }), "implement", undefined, REF)).rejects.toThrow(/plan|assessment/i);
  });

  it("still carries the stop-if-protected rule, even though nobody approved this one", async () => {
    const a = await assemble(prepared(), "implement", undefined, REF);
    expect(a.body).toMatch(/protected/i);
    expect(a.body).toMatch(/stop/i);
  });
});

describe("the dispatcher", () => {
  it("dispatches one eligible assessment and records the issue", async () => {
    const { d, calls } = deps();
    const r = await handleImplementDispatch(d, {});
    expect(r.status).toBe(200);
    expect((r.body as any).dispatched).toBe(1);
    expect((r.body as any).results[0]).toMatchObject({ thread: "TKT-01067", outcome: "dispatched", issue_number: 4101 });
    expect(calls).toEqual(["candidates", "prepare", "reserve", "claim", "labels", "create", "sent"]);
  });

  it("dispatches nothing when there is no eligible assessment", async () => {
    const { d, calls } = deps({}, []);
    const r = await handleImplementDispatch(d, {});
    expect((r.body as any).dispatched).toBe(0);
    expect(calls).toEqual(["candidates"]);                                   // nothing was prepared, nothing reserved
  });

  it("dispatches nothing when the candidate list cannot be read - it never guesses at eligibility", async () => {
    const { d, calls } = deps({ candidates: vi.fn(async () => { throw new Error("permission denied"); }) });
    const r = await handleImplementDispatch(d, {});
    expect(r.status).not.toBe(200);                                          // the failure is reported, not swallowed
    expect((r.body as any).error).toMatch(/permission denied/);
    expect((r.body as any).dispatched).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("dispatches nothing when the resident-name check cannot run", async () => {
    // The scan is what keeps a real person's name out of GitHub. If it cannot run, nothing may be sent.
    const { d, calls } = deps({ residentNames: vi.fn(async () => { throw new Error("down"); }) });
    const r = await handleImplementDispatch(d, {});
    expect(r.status).toBe(503);
    expect(calls).toEqual(["candidates"]);
  });

  it("blocks - and does not reserve - an assignment whose text still looks personal", async () => {
    const leaky = prepared();
    leaky.context.ticket.description = "Walter Whitfield cannot be re-added, his SSN is 123-45-6789";
    const { d, calls } = deps({}, [{ thread_id: T, ticket_number: "TKT-01067" }], leaky);
    const r = await handleImplementDispatch(d, {});
    expect((r.body as any).dispatched).toBe(0);
    expect((r.body as any).results[0].outcome).toBe("blocked");
    expect(calls.some((c) => c.startsWith("block:"))).toBe(true);
    expect(calls).not.toContain("reserve");
    expect(calls).not.toContain("create");
  });

  it("refuses to dispatch an assessment the database will not prepare (protected, low confidence, no criteria)", async () => {
    // The eligibility rules live in SQL on purpose. Here: prepare() refusing must stop this thread and nothing else.
    const { d, calls } = deps({ prepare: vi.fn(async () => { throw new Error("the assessment covers protected code"); }) });
    const r = await handleImplementDispatch(d, {});
    expect((r.body as any).dispatched).toBe(0);
    expect((r.body as any).results[0]).toMatchObject({ outcome: "skipped", reason: "the assessment covers protected code" });
    expect(calls).not.toContain("create");
  });

  it("passes the release tick through from the database and never decides it here", async () => {
    const { d } = deps({ reserve: vi.fn(async () => ({ reused: false, link_id: "l1", ref: REF, seq: 2, release_auto: true })) });
    const r = await handleImplementDispatch(d, {});
    expect((r.body as any).results[0].release_auto).toBe(true);
    const off = deps();                                                       // default reserve says false
    expect(((await handleImplementDispatch(off.d, {})).body as any).results[0].release_auto).toBe(false);
    // the dispatcher has no code of its own that can turn it on
    const src = await import("node:fs").then((fs) => fs.readFileSync("supabase/functions/_shared/githubHandoffHandlers.ts", "utf8"));
    expect(src).toMatch(/release_auto: r\.release_auto \?\? false/);
  });

  it("does not create a second issue for a thread another run already sent", async () => {
    const { d, calls, setStatus } = deps();
    setStatus("sent");
    const r = await handleImplementDispatch(d, {});
    expect((r.body as any).results[0].outcome).toBe("already");
    expect(calls).not.toContain("create");
  });

  it("adopts an issue that already exists for this ref rather than opening a duplicate", async () => {
    const { d, calls } = deps({ gh: { ensureLabels: vi.fn(async () => {}), findIssueByRef: vi.fn(async () => ({ number: 4090, html_url: "u" })), createIssue: vi.fn(async () => { throw new Error("must not be called"); }) } as any });
    const r = await handleImplementDispatch(d, {});
    expect((r.body as any).results[0]).toMatchObject({ outcome: "dispatched", issue_number: 4090, reused_existing_issue: true });
    expect(calls).not.toContain("create");
  });

  it("reports created_not_recorded rather than losing an issue it did open", async () => {
    const { d } = deps({ markSent: vi.fn(async () => { throw new Error("crm unreachable"); }) });
    const r = await handleImplementDispatch(d, {});
    expect((r.body as any).results[0]).toMatchObject({ outcome: "created_not_recorded", issue_number: 4101 });
    expect((r.body as any).dispatched).toBe(0);
  });

  it("never dispatches more than three in one run, whatever it is asked for", async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ thread_id: T, ticket_number: `TKT-0${i}` }));
    const { d } = deps({}, many);
    const r = await handleImplementDispatch(d, { limit: 99 });
    expect((r.body as any).considered).toBeLessThanOrEqual(3);
  });
});
