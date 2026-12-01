// The edge-function handlers with every side effect faked: what is sent, what is refused, and what is never attempted.
import { describe, it, expect, vi } from "vitest";
import { handlePreview, handleSend, handleRefresh, handleWebhook, handleImplementDispatch, assemble, type SendDeps } from "../githubHandoffHandlers.ts";
import { sha256Hex, REPO, parseMarker, markerMatchesBody, CHECK_TESTS } from "../githubHandoff.ts";

const T = "11111111-1111-4111-8111-111111111111";
const REF = "123e4567-e89b-42d3-a456-426614174000";
const prepared = (over: any = {}) => ({
  seq: 1, kind: "initial", prior_issue: null, answers: "",
  thread: { id: T, title: "TKT-01061: PNI", classification: "missing_feature", module_id: "billing_invoicing", protected_review: true },
  context: { ticket: { ticket_number: "TKT-01061", subject: "Right now we are only able to select the cash not deposited box for invoice payments not for PNI fyi", description: "Same as the subject. Please add it to the PNI payment entry." } },
  plan: null, ...over,
});
function deps(over: Partial<SendDeps> = {}, p = prepared()) {
  const calls: string[] = []; let status = "reserved";
  const d: SendDeps = {
    prepare: vi.fn(async () => p), residentNames: vi.fn(async () => ["Jane Roe"]),
    reserve: vi.fn(async () => { calls.push("reserve"); return { link_id: "l1", ref: REF, seq: 1, reused: false }; }),
    linkForSend: vi.fn(async () => ({ id: "l1", ref: REF, seq: 1, kind: "initial", status, issue_number: null })),
    gh: { ensureLabels: vi.fn(async () => { calls.push("labels"); }), findIssueByRef: vi.fn(async () => null),
          createIssue: vi.fn(async (title: string, body: string, labels: string[]) => { calls.push("create"); return { number: 41, html_url: `https://github.com/${REPO}/issues/41` }; }) },
    markSent: vi.fn(async () => { calls.push("sent"); status = "sent"; }), markFailed: vi.fn(async () => { calls.push("failed"); }), claimCreate: vi.fn(async () => true), ...over,
  };
  return { d, calls, setStatus: (s: string) => { status = s; } };
}
const approval = async (p = prepared()) => (await assemble(p, "initial", undefined, "00000000-0000-0000-0000-000000000000")).bodySha256;

describe("automatic implementation from a recorded assessment", () => {
  const assessment = { acceptance_criteria: ["The display label changes and the stored field value stays the same."] };
  const p = { seq: 2, prior_issue: 39, thread: { id: T, title: "Clarify a display label", module_id: "dashboard", protected_review: false }, assessment };
  function dispatcher(input = p) {
    const { d } = deps();
    return {
      ...d, candidates: async () => ({ candidates: [{ thread_id: T, ticket_number: "TKT-09001" }] }),
      prepare: async () => input, block: vi.fn(async () => {}),
      reserve: vi.fn(async (_threadId: string, _bodyHash: string) => ({ link_id: "l1", ref: REF, seq: 2, reused: false })),
    };
  }
  it("sends an autonomous issue with the reserved assessment scope and a valid body digest", async () => {
    const d = dispatcher();
    const result = await handleImplementDispatch(d, { limit: 1 });
    expect(result.body).toMatchObject({ dispatched: 1 });
    const [, body] = vi.mocked(d.gh.createIssue).mock.calls[0];
    const marker = parseMarker(body);
    expect(marker).toMatchObject({ ref: REF, mode: "autonomous", protectedReview: false });
    const preview = await assemble(p, "implement", undefined, "00000000-0000-0000-0000-000000000000");
    expect(d.reserve.mock.calls[0][1]).toBe(preview.bodySha256);
    expect(body.slice(0, body.lastIndexOf("\n\n<!-- care-hub:v1 ")).replaceAll(REF, "00000000-0000-0000-0000-000000000000"))
      .toBe(preview.body.slice(0, preview.body.lastIndexOf("\n\n<!-- care-hub:v1 ")));
    expect(await markerMatchesBody(body)).toBe(true);
    expect(body).toContain(assessment.acceptance_criteria[0]);
    expect(body).not.toContain("## Approved plan");
  });
  it("will not reserve an implementation for a protected assessment", async () => {
    const d = dispatcher({ ...p, thread: { ...p.thread, protected_review: true } });
    const result = await handleImplementDispatch(d, { limit: 1 });
    expect(result.body).toMatchObject({ dispatched: 0 });
    expect(d.reserve).not.toHaveBeenCalled();
    expect(d.gh.createIssue).not.toHaveBeenCalled();
  });
});

describe("preview", () => {
  it("shows the exact text, its approval hash and whether it may be sent", async () => {
    const { d } = deps(); const r = await handlePreview(d, { thread_id: T, kind: "initial" });
    expect(r.status).toBe(200); expect(r.body.sendable).toBe(true); expect(r.body.findings).toEqual([]);
    expect(String(r.body.body)).toContain("PniTransactionDialog.jsx"); expect(r.body.approval_sha256).toBe(await approval());
  });
  it("blocks sensitive text (counts only) and a failing resident-name check", async () => {
    const dirty = prepared({ context: { ticket: { ticket_number: "T", subject: "x", description: "Jane Roe, born 03/14/1941, ssn 123-45-6789" } } });
    const r = await handlePreview(deps({}, dirty).d, { thread_id: T, kind: "initial" });
    expect(r.body.sendable).toBe(false); expect((r.body.findings as any[]).map((f) => f.kind).sort()).toEqual(["date_of_birth", "resident_name", "ssn"]); expect(JSON.stringify(r.body.findings)).not.toMatch(/Jane|1941|6789/);
    expect((await handlePreview(deps({ residentNames: async () => { throw new Error("db down"); } }).d, { thread_id: T, kind: "initial" })).status).toBe(503);
  });
  it("lets the administrator rewrite the report, and still scans the rewrite", async () => {
    const ok = await handlePreview(deps().d, { thread_id: T, kind: "initial", report_text: "The PNI payment entry has no cash not deposited checkbox." });
    expect(String(ok.body.body)).toContain("no cash not deposited checkbox"); expect(ok.body.sendable).toBe(true);
    const bad = await handlePreview(deps().d, { thread_id: T, kind: "initial", report_text: "call me 916-555-0142" }); expect(bad.body.sendable).toBe(false);
    expect((await handlePreview(deps().d, { thread_id: T, kind: "initial", report_text: "x".repeat(4001) })).status).toBe(400);
  });
  it("database refusals map to HTTP statuses", async () => {
    const e = (code: string) => deps({ prepare: async () => { throw { code, message: "no" }; } }).d;
    expect((await handlePreview(e("42501"), { thread_id: T, kind: "initial" })).status).toBe(403);
    expect((await handlePreview(e("P0002"), { thread_id: T, kind: "initial" })).status).toBe(404);
    expect((await handlePreview(e("P0001"), { thread_id: T, kind: "initial" })).status).toBe(409);
    expect((await handlePreview(deps().d, { thread_id: "nope", kind: "initial" })).status).toBe(400);
    expect((await handlePreview(deps().d, { thread_id: T, kind: "banana" })).status).toBe(400);
  });
  it("an implementation assignment for a protected thread cannot even be previewed", async () => {
    const r = await handlePreview(deps({}, prepared({ kind: "implement", plan: { text: "1. x", sha256: "a".repeat(64) } })).d, { thread_id: T, kind: "implement" });
    expect(r.status).toBe(409); expect(String(r.body.error)).toMatch(/never created for a protected module/);
  });
});

describe("send", () => {
  it("creates exactly one issue: labels ensured, no existing issue for the reference, created with the approval label, recorded", async () => {
    const { d, calls } = deps(); const r = await handleSend(d, { thread_id: T, kind: "initial", approval_sha256: await approval() });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ issue_number: 41, reused_existing_issue: false }); expect(calls).toEqual(["reserve", "labels", "create", "sent"]);
    const [title, body, labels] = (d.gh.createIssue as any).mock.calls[0]; expect(labels).toEqual(["care-hub:approved"]);
    expect(parseMarker(body)).toMatchObject({ ref: REF, seq: 1, mode: "initial", protectedReview: true }); expect(await markerMatchesBody(body)).toBe(true); expect(title).toMatch(/^\[care-hub\] Billing/);
  });
  it("what is sent is what was approved: identical apart from the reference and the footer", async () => {
    const { d } = deps(); await handleSend(d, { thread_id: T, kind: "initial", approval_sha256: await approval() });
    const sent = (d.gh.createIssue as any).mock.calls[0][1] as string; const body = sent.slice(0, sent.lastIndexOf("\n\n<!-- care-hub:v1 "));
    const approved = (await assemble(prepared(), "initial", undefined, "00000000-0000-0000-0000-000000000000")).body; const approvedBody = approved.slice(0, approved.lastIndexOf("\n\n<!-- care-hub:v1 "));
    expect(body.replaceAll(REF, "00000000-0000-0000-0000-000000000000")).toBe(approvedBody);
  });
  it("refuses a stale approval, sensitive content and a database refusal BEFORE any GitHub call", async () => {
    const stale = deps(); expect((await handleSend(stale.d, { thread_id: T, kind: "initial", approval_sha256: "0".repeat(64) })).status).toBe(409); expect(stale.calls).toEqual([]);
    const dirty = deps({}, prepared({ context: { ticket: { ticket_number: "T", subject: "x", description: "Jane Roe needs this" } } }));
    const sha = await approval(prepared({ context: { ticket: { ticket_number: "T", subject: "x", description: "Jane Roe needs this" } } }));
    const r = await handleSend(dirty.d, { thread_id: T, kind: "initial", approval_sha256: sha }); expect(r.status).toBe(422); expect(dirty.calls).toEqual([]);
    const refused = deps({ reserve: async () => { throw { code: "P0001", message: "three assignments are already running" }; } });
    const r2 = await handleSend(refused.d, { thread_id: T, kind: "initial", approval_sha256: await approval() }); expect(r2.status).toBe(409); expect(refused.d.gh.createIssue).not.toHaveBeenCalled();
    const noNames = deps({ residentNames: async () => { throw new Error("x"); } }); expect((await handleSend(noNames.d, { thread_id: T, kind: "initial", approval_sha256: await approval() })).status).toBe(503); expect(noNames.calls).toEqual([]);
  });
  it("never creates a duplicate: an issue already created for the reference is reused; an already-sent link is left alone", async () => {
    const reuse = deps({ gh: { ensureLabels: async () => {}, findIssueByRef: async () => ({ number: 40, html_url: `https://github.com/${REPO}/issues/40` }), createIssue: vi.fn() } as any });
    const r = await handleSend(reuse.d, { thread_id: T, kind: "initial", approval_sha256: await approval() }); expect(r.body).toMatchObject({ issue_number: 40, reused_existing_issue: true }); expect(reuse.d.gh.createIssue).not.toHaveBeenCalled(); expect(reuse.d.markSent).toHaveBeenCalledWith("l1", 40, expect.any(String));
    const sent = deps({ linkForSend: async () => ({ id: "l1", ref: REF, seq: 1, kind: "initial", status: "sent", issue_number: 41 }) });
    const r2 = await handleSend(sent.d, { thread_id: T, kind: "initial", approval_sha256: await approval() }); expect(r2.body).toMatchObject({ already_sent: true, issue_number: 41 }); expect(sent.d.gh.createIssue).not.toHaveBeenCalled();
  });
  it("a GitHub failure is recorded on the reservation (so it can be retried) and reported", async () => {
    const f = deps({ gh: { ensureLabels: async () => {}, findIssueByRef: async () => null, createIssue: async () => { throw new Error("could not create the issue (502)"); } } as any });
    const r = await handleSend(f.d, { thread_id: T, kind: "initial", approval_sha256: await approval() }); expect(r.status).toBe(502); expect(f.d.markFailed).toHaveBeenCalledWith("l1", expect.stringContaining("502")); expect(f.d.markSent).not.toHaveBeenCalled();
  });
  it("the response never contains the GitHub token or the app key", async () => {
    const { d } = deps(); const r = await handleSend(d, { thread_id: T, kind: "initial", approval_sha256: await approval() }); expect(JSON.stringify(r)).not.toMatch(/ghs_|PRIVATE KEY|Bearer/);
  });
});

describe("send: concurrency and recovery", () => {
  it("a caller that loses the database claim never calls GitHub", async () => {
    const x = deps({ claimCreate: async () => false });
    const r = await handleSend(x.d, { thread_id: T, kind: "initial", approval_sha256: await approval() });
    expect(r.status).toBe(409); expect(x.d.gh.createIssue).not.toHaveBeenCalled(); expect(x.d.gh.findIssueByRef).not.toHaveBeenCalled(); expect(x.d.markFailed).not.toHaveBeenCalled();
  });
  it("an issue that was created but could not be recorded is retried and never marked failed", async () => {
    let n = 0;
    const x = deps({ markSent: vi.fn(async () => { if (++n < 3) throw new Error("db blip"); }) });
    const r = await handleSend(x.d, { thread_id: T, kind: "initial", approval_sha256: await approval() });
    expect(r.status).toBe(200); expect(x.d.markFailed).not.toHaveBeenCalled(); expect(x.d.gh.createIssue).toHaveBeenCalledTimes(1);
    const y = deps({ markSent: vi.fn(async () => { throw new Error("down"); }) });
    const r2 = await handleSend(y.d, { thread_id: T, kind: "initial", approval_sha256: await approval() });
    expect(r2.status).toBe(502); expect(y.d.markFailed).not.toHaveBeenCalled(); expect(String(r2.body.error)).toMatch(/created/);
  });
  it("when the create call errors but GitHub did create the issue, the issue is adopted, not failed", async () => {
    let looks = 0;
    const x = deps({ gh: { ensureLabels: async () => {}, findIssueByRef: async () => (++looks > 1 ? { number: 44, html_url: `https://github.com/${REPO}/issues/44` } : null), createIssue: async () => { throw new Error("timeout"); } } as any });
    const r = await handleSend(x.d, { thread_id: T, kind: "initial", approval_sha256: await approval() });
    expect(r.status).toBe(200); expect(r.body.issue_number).toBe(44); expect(x.d.markFailed).not.toHaveBeenCalled();
  });
});

describe("refresh (read-only)", () => {
  it("replays who did what on the issue and the pull request through the same authorisation as a webhook", async () => {
    const applied: any[] = [];
    const d = { status: async () => [{ id: "l1", issue_number: 41, status: "investigating" }], getLinkRef: async () => REF,
      gh: { issueComments: async () => [], issueEvents: async () => [{ id: 7, event: "labeled", actor: "acts2man", label: "care-hub:accepted" }, { id: 8, event: "closed", actor: "mallory", label: null }],
            pullsForRef: async () => [{ number: 77, html_url: `https://github.com/${REPO}/pull/77`, draft: true, merged: false, state: "open", head_sha: "a".repeat(40), author: "acts2man" }],
            checkRuns: async () => [{ name: CHECK_TESTS, status: "completed", conclusion: "success", app: "github-actions" }, { name: "build", status: "completed", conclusion: "success", app: "github-actions" }] },
      applyEvent: async (delivery: string, event: string, action: string, summary: any) => { applied.push({ delivery, event, summary }); return {}; } };
    const r = await handleRefresh(d as any, { thread_id: T }); expect(r.status).toBe(200);
    expect(applied.map((a) => a.delivery)).toEqual(["sync:i41:e7", "sync:i41:e8", `sync:p77:${"a".repeat(12)}:open`, `sync:c77:${"a".repeat(12)}:carehubtes`]);
    expect(applied[0].summary).toEqual({ kind: "issue_label", sender: "acts2man", issue_number: 41, label: "care-hub:accepted" });
    expect(applied[2].summary).toMatchObject({ kind: "pr", sender: "acts2man", pr_ref: REF }); expect(applied[3].summary).toMatchObject({ kind: "check", check_conclusion: "success", check_app: "github-actions" });
  });
  it("replays the agent's finding / question / plan comments (ids above 1e9) with the AUTHOR as sender, and skips everything else", async () => {
    const applied: any[] = [];
    const mk = (kind: string) => `<!-- care-hub:${kind} v1 ref=${REF} -->\nbody of ${kind}`;
    const comments = [{ id: 6862477288, author: "acts2man", body: mk("finding") }, { id: 6862478971, author: "acts2man", body: mk("plan") },
      { id: 6862478972, author: "mallory", body: mk("plan") }, { id: 6862478973, author: "acts2man", body: "thanks, looks fine" }, { id: 6862478974, author: "acts2man", body: "intro\n" + mk("plan") }];
    const d = { status: async () => [{ id: "l1", issue_number: 1035, status: "plan_proposed" }], getLinkRef: async () => REF,
      gh: { issueEvents: async () => [], issueComments: async () => comments, pullsForRef: async () => [], checkRuns: async () => [] },
      applyEvent: async (delivery: string, event: string, action: string, summary: any) => { applied.push({ delivery, event, action, summary }); return { applied: true }; } };
    const r = await handleRefresh(d as any, { thread_id: T }); expect(r.status).toBe(200);
    expect(applied.map((a) => a.summary.comment_id)).toEqual([6862477288, 6862478971, 6862478972]);       // the plain comment and the marker-not-on-line-one comment are never sent
    expect(applied.map((a) => a.summary.comment_kind)).toEqual(["finding", "plan", "plan"]);
    expect(applied.map((a) => a.summary.sender)).toEqual(["acts2man", "acts2man", "mallory"]);             // the database, not this code, rejects mallory
    expect(applied.every((a) => a.event === "issue_comment" && a.action === "created" && /^sync:i1035:c\d+:[a-z0-9]+$/.test(a.delivery))).toBe(true);
    expect((r.body as any).synced).toBe(3);
  });
  it("a GitHub read failure is a 502, a wrong thread is a 404, and nothing is written to GitHub", async () => {
    const bad = { status: async () => [{ id: "l1", issue_number: 41, status: "sent" }], getLinkRef: async () => REF, gh: { issueEvents: async () => { throw new Error("boom"); } }, applyEvent: vi.fn() };
    expect((await handleRefresh(bad as any, { thread_id: T })).status).toBe(502);
    expect((await handleRefresh({ status: async () => { throw { code: "P0002", message: "unknown thread" }; } } as any, { thread_id: T })).status).toBe(404);
  });
});

describe("webhook", () => {
  const sign = async (secret: string, body: string) => { const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return "sha256=" + [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join(""); };
  const hdr = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
  const payload = JSON.stringify({ action: "labeled", repository: { full_name: REPO }, sender: { login: "acts2man" }, issue: { number: 41 }, label: { name: "care-hub:accepted" } });
  const DELIVERY = "6f1c2d3e-0000-4000-8000-000000000001";
  it("verifies the signature, then hands only the reduced facts to the database", async () => {
    const apply = vi.fn(async () => ({ applied: true }));
    const r = await handleWebhook({ secret: "s", applyEvent: apply }, payload, hdr({ "x-hub-signature-256": await sign("s", payload), "x-github-event": "issues", "x-github-delivery": DELIVERY }));
    expect(r.status).toBe(200); expect(apply).toHaveBeenCalledWith("wh:" + (await sha256Hex(payload)).slice(0, 40), "issues", "labeled", { kind: "issue_label", sender: "acts2man", issue_number: 41, label: "care-hub:accepted" });
  });
  it("a replay with a fresh delivery id has the same de-duplication key (the unsigned header is not trusted)", async () => {
    const keys: string[] = []; const apply = vi.fn(async (k: string) => { keys.push(k); return {}; });
    for (const id of ["6f1c2d3e-0000-4000-8000-000000000001", "6f1c2d3e-0000-4000-8000-0000000000ff"])
      await handleWebhook({ secret: "s", applyEvent: apply as any }, payload, hdr({ "x-hub-signature-256": await sign("s", payload), "x-github-event": "issues", "x-github-delivery": id }));
    expect(keys[0]).toBe(keys[1]);
  });
  it("a signed issue_comment delivery with a 10-digit comment id reaches the database (regression: it used to be answered 202 and dropped)", async () => {
    const REF2 = "06247d66-81ab-449f-85a1-143adb007977";
    const body = JSON.stringify({ action: "created", repository: { full_name: REPO }, sender: { login: "acts2man" }, issue: { number: 1035 }, comment: { id: 6862478971, body: `<!-- care-hub:plan v1 ref=${REF2} -->\n**Plan**\nsynthetic` } });
    const apply = vi.fn(async () => ({ applied: true }));
    const r = await handleWebhook({ secret: "s", applyEvent: apply }, body, hdr({ "x-hub-signature-256": await sign("s", body), "x-github-event": "issue_comment", "x-github-delivery": DELIVERY }));
    expect(r.status).toBe(200);
    expect(apply).toHaveBeenCalledWith(expect.stringMatching(/^wh:[0-9a-f]{40}$/), "issue_comment", "created", expect.objectContaining({ kind: "issue_comment", comment_id: 6862478971, comment_kind: "plan", sender: "acts2man", issue_number: 1035 }));
  });
  it("401 on a forged or missing signature (nothing is applied), 500 without a configured secret, 400 on odd headers, 413 on huge bodies", async () => {
    const apply = vi.fn();
    const base = { "x-github-event": "issues", "x-github-delivery": DELIVERY };
    expect((await handleWebhook({ secret: "s", applyEvent: apply }, payload, hdr({ ...base, "x-hub-signature-256": await sign("other", payload) }))).status).toBe(401);
    expect((await handleWebhook({ secret: "s", applyEvent: apply }, payload, hdr(base))).status).toBe(401);
    expect((await handleWebhook({ secret: undefined, applyEvent: apply }, payload, hdr({ ...base, "x-hub-signature-256": await sign("s", payload) }))).status).toBe(500);
    expect((await handleWebhook({ secret: "s", applyEvent: apply }, payload, hdr({ ...base, "x-github-event": "../etc", "x-hub-signature-256": await sign("s", payload) }))).status).toBe(400);
    const big = "x".repeat(1_000_001); expect((await handleWebhook({ secret: "s", applyEvent: apply }, big, hdr({ ...base, "x-hub-signature-256": await sign("s", big) }))).status).toBe(413);
    expect(apply).not.toHaveBeenCalled();
  });
  it("answers ping, ignores unrelated events with 202, and reports a database failure without leaking details", async () => {
    const h = async (event: string, body: string) => hdr({ "x-hub-signature-256": await sign("s", body), "x-github-event": event, "x-github-delivery": DELIVERY });
    expect((await handleWebhook({ secret: "s", applyEvent: vi.fn() }, "{}", await h("ping", "{}"))).status).toBe(200);
    const push = JSON.stringify({ repository: { full_name: REPO }, sender: { login: "x" } }); expect((await handleWebhook({ secret: "s", applyEvent: vi.fn() }, push, await h("push", push))).status).toBe(202);
    const r = await handleWebhook({ secret: "s", applyEvent: async () => { throw new Error("password authentication failed for user postgres"); } }, payload, await h("issues", payload));
    expect(r.status).toBe(500); expect(JSON.stringify(r.body)).not.toMatch(/password|postgres/);
  });
});
