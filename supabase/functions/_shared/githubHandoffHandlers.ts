// Request handlers for the two edge functions, with every side effect injected so they are unit-tested without a network or a database.
//   ai-dev-github              (browser, administrator JWT)   preview / send / refresh
//   github-engineering-webhook (GitHub, HMAC)                 status facts back into the AI Developer thread
// The thin index.ts files only wire real clients into these.

import { identifyModule, touchesProtectedModule } from "./triageClassification.ts";
import {
  REPO,
  buildAssignment, scanAssignment, sha256Hex, summarizeEvent, verifySignature, type AssignmentKind, type AssignmentInput,
  STATUS_LABELS, type Finding,
} from "./githubHandoff.ts";

export type Res = { status: number; body: Record<string, unknown> };
const res = (status: number, body: Record<string, unknown>): Res => ({ status, body });
const ZERO_REF = "00000000-0000-0000-0000-000000000000";
const KINDS = ["initial", "followup", "implement"];

export type SendDeps = {
  /** Calls the user-scoped RPC (so the database proves the caller is the owning administrator). Throws {code,message} on refusal. */
  prepare(threadId: string, kind: string): Promise<any>;
  reserve(threadId: string, kind: string, approvalSha256: string, releaseAuto?: boolean): Promise<{ link_id: string; ref: string; seq: number; reused: boolean }>;
  residentNames(): Promise<string[]>;
  linkForSend(linkId: string): Promise<{ id: string; ref: string; seq: number; kind: string; status: string; issue_number: number | null }>;
  gh: {
    ensureLabels(): Promise<void>;
    findIssueByRef(ref: string): Promise<{ number: number; html_url: string } | null>;
    createIssue(title: string, body: string, labels: string[]): Promise<{ number: number; html_url: string }>;
  };
  markSent(linkId: string, n: number, url: string): Promise<void>;
  markFailed(linkId: string, reason: string): Promise<void>;
  /** Atomic: true for exactly one caller per reservation (others must not call GitHub). */
  claimCreate(linkId: string): Promise<boolean>;
  /** Best effort, after the issue is recorded: replay GitHub events that arrived before the CRM knew the issue number. Never fails the send. */
  afterSent?(threadId: string): Promise<void>;
};

const uuid = (s: unknown) => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const refusal = (e: any): Res => {
  const code = String(e?.code ?? ""); const msg = String(e?.message ?? "refused").slice(0, 300);
  return res(code === "42501" ? 403 : code === "P0002" ? 404 : code === "22023" ? 400 : 409, { error: msg });
};

/** Turn the prepared (already redacted) thread data into the assignment the administrator reviews. `reportText` lets them edit the report. */
export async function assemble(p: any, kind: AssignmentKind, reportText: string | undefined, ref: string, releaseAuto = false): Promise<ReturnType<typeof buildAssignment>> {
  const tk = p.context?.ticket ?? {};
  const subject = String(tk.subject ?? p.thread?.title ?? "Support ticket");
  const report = typeof reportText === "string" ? reportText : String(tk.description ?? "");
  // Only a prepared implementation can use the database's assessed billing decision.
  // A billing routing hint still protects direct assignments without an assessment.
  const words = { category: p.thread?.module_id ?? tk.category ?? null, subject, description: report };
  const moduleId = p.thread?.module_id ?? identifyModule(words).primary?.module.id ?? null;
  const assessedImplementation = kind === "implement" && p.thread?.protected_review === false
    && Array.isArray(p.assessment?.acceptance_criteria) && p.assessment.acceptance_criteria.length > 0;
  const input: AssignmentInput = {
    kind, ref, seq: Number(p.seq), ticketNumber: tk.ticket_number ?? null,
    moduleId, classification: p.thread?.classification ?? null,
    protectedReview: !!p.thread?.protected_review || touchesProtectedModule(words, { assessedImplementation }),
    assessedImplementation,
    subject, report,
    clarifications: kind === "followup" ? String(p.answers ?? "") : kind === "implement" ? String(p.answers ?? "") : undefined,
    priorIssue: p.prior_issue ?? null,
    plan: kind === "implement" && p.plan ? { text: String(p.plan.text), sha256: String(p.plan.sha256) } : null,
    assessment: kind === "implement" && p.assessment && typeof p.assessment === "object" ? p.assessment : null,
    releaseAuto,
  };
  return buildAssignment(input);
}

export async function handlePreview(d: Pick<SendDeps, "prepare" | "residentNames">, input: any): Promise<Res> {
  if (!uuid(input?.thread_id) || !KINDS.includes(input?.kind)) return res(400, { error: "thread_id and kind are required" });
  if (input.report_text !== undefined && (typeof input.report_text !== "string" || input.report_text.length > 4000)) return res(400, { error: "report_text must be at most 4000 characters" });
  let p: any; try { p = await d.prepare(input.thread_id, input.kind); } catch (e) { return refusal(e); }
  let names: string[]; try { names = await d.residentNames(); } catch { return res(503, { error: "the resident-name check could not run, so nothing can be sent" }); }
  let a; try { a = await assemble(p, input.kind, input.report_text, ZERO_REF, input.release_auto === true); } catch (e) { return res(409, { error: String((e as Error).message).slice(0, 300) }); }
  const findings = scanAssignment(a.title + "\n" + a.body, names);
  return res(200, { title: a.title, body: a.body, approval_sha256: a.bodySha256, labels: a.labels, findings, sendable: findings.length === 0, seq: p.seq, protected_review: a.protectedReview, module_id: a.moduleId, mode: a.mode, release_auto: a.releaseAuto });
}

export async function handleSend(d: SendDeps, input: any): Promise<Res> {
  if (!uuid(input?.thread_id) || !KINDS.includes(input?.kind) || !/^[0-9a-f]{64}$/.test(String(input?.approval_sha256 ?? ""))) return res(400, { error: "thread_id, kind and approval_sha256 are required" });
  if (input.report_text !== undefined && (typeof input.report_text !== "string" || input.report_text.length > 4000)) return res(400, { error: "report_text must be at most 4000 characters" });
  let p: any; try { p = await d.prepare(input.thread_id, input.kind); } catch (e) { return refusal(e); }
  // 1. what the administrator approved is exactly what we would send now (same content, reference placeholder)
  let preview; try { preview = await assemble(p, input.kind, input.report_text, ZERO_REF, input.release_auto === true); } catch (e) { return res(409, { error: String((e as Error).message).slice(0, 300) }); }
  if (preview.bodySha256 !== input.approval_sha256) return res(409, { error: "the assignment changed after you reviewed it: preview it again" });
  // 2. fail-closed content scan, including the resident-name check
  let names: string[]; try { names = await d.residentNames(); } catch { return res(503, { error: "the resident-name check could not run, so nothing was sent" }); }
  const findings: Finding[] = scanAssignment(preview.title + "\n" + preview.body, names);
  if (findings.length) return res(422, { error: "the assignment still contains sensitive content; edit the report text", findings });
  // 3. the database serialises, rate-limits and refuses a second live assignment
  let r; try { r = await d.reserve(input.thread_id, input.kind, preview.bodySha256, preview.releaseAuto); } catch (e) { return refusal(e); }
  const link = await d.linkForSend(r.link_id);
  if (link.status !== "reserved") return res(200, { issue_number: link.issue_number, already_sent: true });
  // 4. create the issue exactly once: only the caller that wins the database claim may touch GitHub, and an issue this CRM already created
  //    for this reference (a crash between create and record) is reused.
  if (!(await d.claimCreate(link.id))) return res(409, { error: "this assignment is already being sent; refresh in a minute" });
  let issue: { number: number; html_url: string } | null = null; let existing = false;
  try {
    await d.gh.ensureLabels();
    const found = await d.gh.findIssueByRef(link.ref);
    if (found) { issue = found; existing = true; }
    else { const final = await assemble(p, input.kind, input.report_text, link.ref, preview.releaseAuto); issue = await d.gh.createIssue(final.title, final.body, final.labels); }
  } catch (e) {
    const why = String((e as Error)?.message ?? e).slice(0, 250);
    // GitHub may have created it even though the call failed: if so keep the reservation (the next attempt finds the issue), never mark failed.
    const maybe = await d.gh.findIssueByRef(link.ref).catch(() => null);
    if (!maybe) { await d.markFailed(link.id, why).catch(() => {}); return res(502, { error: `GitHub did not accept the assignment: ${why}` }); }
    issue = maybe; existing = true;
  }
  // The issue exists. Recording it is retried; it is never turned into a "failed" send (that would let a retry create a second issue).
  let lastErr: unknown = null;
  for (let i = 0; i < 3; i++) {
    try { await d.markSent(link.id, issue.number, issue.html_url); await d.afterSent?.(input.thread_id).catch(() => {}); return res(200, { issue_number: issue.number, issue_url: issue.html_url, reused_existing_issue: existing }); }
    catch (e) { lastErr = e; }
  }
  return res(502, { error: `the issue was created (#${issue.number}) but could not be recorded: ${String((lastErr as Error)?.message ?? lastErr).slice(0, 200)}. Retry sending in two minutes; it will be recorded, not duplicated.` });
}

// ---- refresh (read-only reconciliation with GitHub, same facts and same authorisation as a webhook) -------------------------------------------
export type RefreshDeps = {
  status(threadId: string): Promise<any[]>;      // user-scoped: proves ownership
  getLinkRef(linkId: string): Promise<string>;
  gh: {
    issueEvents(n: number): Promise<Array<{ id: number; event: string; actor: string; label: string | null }>>;
    issueComments(n: number): Promise<Array<{ id: number; author: string; body: string }>>;
    pullsForRef(ref: string): Promise<Array<{ number: number; html_url: string; draft: boolean; merged: boolean; state: string; head_sha: string; author: string }>>;
    checkRuns(sha: string): Promise<Array<{ name: string; status: string; conclusion: string | null; app: string | null }>>;
  };
  applyEvent(delivery: string, event: string, action: string, summary: Record<string, unknown>): Promise<unknown>;
};

export async function handleRefresh(d: RefreshDeps, input: any): Promise<Res> {
  if (!uuid(input?.thread_id)) return res(400, { error: "thread_id is required" });
  let links: any[]; try { links = await d.status(input.thread_id); } catch (e) { return refusal(e); }
  const live = links.filter((l) => l.issue_number && !["superseded", "failed"].includes(l.status)).slice(0, 3);
  let applied = 0; const nonce = Date.now().toString(36);
  try {
    for (const l of live) {
      const ref = await d.getLinkRef(l.id);
      for (const ev of await d.gh.issueEvents(l.issue_number)) {
        const kind = ev.event === "labeled" ? "issue_label" : ev.event === "closed" ? "issue_closed" : "issue_reopened";
        await d.applyEvent(`sync:i${l.issue_number}:e${ev.id}`, "issues", ev.event, { kind, sender: ev.actor, issue_number: l.issue_number, ...(ev.label ? { label: ev.label } : {}) }); applied++;
      }
      // The agent's finding / question / plan comments go through the SAME reducer and the SAME database rules as a webhook delivery: the sender must be an
      // allow-listed login, the marker's ref must be this assignment's, and the comment id makes the import idempotent (a comment is never imported twice,
      // whichever path delivers it first). The delivery id carries a per-refresh nonce so a comment rejected earlier (for instance before the agent login was
      // configured) is judged again; applied comments are de-duplicated by comment id, not by delivery id.
      for (const c of await d.gh.issueComments(l.issue_number)) {
        const s = summarizeEvent("issue_comment", { action: "created", repository: { full_name: REPO }, sender: { login: c.author }, issue: { number: l.issue_number }, comment: { id: c.id, body: c.body } });
        if ("ignore" in s || !(s as any).comment_kind) continue;
        const r = await d.applyEvent(`sync:i${l.issue_number}:c${c.id}:${nonce}`, "issue_comment", "created", s as any) as any;
        if (r?.applied) applied++;
      }
      for (const pr of await d.gh.pullsForRef(ref)) {
        await d.applyEvent(`sync:p${pr.number}:${pr.head_sha.slice(0, 12)}:${pr.state}${pr.merged ? "m" : ""}`, "pull_request", "synchronize",
          { kind: "pr", sender: pr.author, pr_number: pr.number, pr_url: pr.html_url, pr_draft: pr.draft, pr_merged: pr.merged, pr_state: pr.state, pr_head_sha: pr.head_sha, pr_ref: ref }); applied++;
        for (const c of await d.gh.checkRuns(pr.head_sha)) {
          const s = summarizeEvent("check_run", { action: "completed", repository: { full_name: "acts2man/facility-flow-desk" }, sender: { login: "sync" }, check_run: { name: c.name, status: c.status, conclusion: c.conclusion, head_sha: pr.head_sha, app: c.app ? { slug: c.app } : null } });
          if (!("ignore" in s) && c.status === "completed") { await d.applyEvent(`sync:c${pr.number}:${pr.head_sha.slice(0, 12)}:${c.name.slice(0, 12).replace(/[^A-Za-z0-9]/g, "")}`, "check_run", "completed", s as any); applied++; }
        }
      }
    }
  } catch (e) { return res(502, { error: `could not read GitHub: ${String((e as Error)?.message ?? e).slice(0, 200)}` }); }
  return res(200, { synced: applied, links: await d.status(input.thread_id) });
}

export type ImplementDeps = Omit<AssessDeps, "candidates" | "prepare" | "reserve"> & {
  candidates(limit: number): Promise<{ candidates: any[]; reason?: string; limit_left?: number }>;
  prepare(threadId: string): Promise<any>;
  reserve(threadId: string, bodySha256: string): Promise<{ reused: boolean; link_id: string; ref: string; seq: number; status?: string; issue_number?: number | null; release_auto?: boolean }>;
};

// ---- autonomous ticket assessment (Stage B) ------------------------------------------------------------------------------
export type AssessDeps = {
  /** Service-role reads/writes. The dispatcher has no session: the database decides eligibility, the cap and the dedupe. */
  candidates(limit: number): Promise<{ candidates: any[]; reason?: string; limit_left?: number }>;
  prepare(ticketId: string): Promise<any>;
  reserve(threadId: string, bodySha256: string): Promise<{ reused: boolean; link_id: string; ref: string; seq: number; status?: string; issue_number?: number | null }>;
  block(threadId: string, reason: string): Promise<void>;
  residentNames(): Promise<string[]>;
  linkForSend(linkId: string): Promise<{ id: string; ref: string; seq: number; kind: string; status: string; issue_number: number | null }>;
  claimCreate(linkId: string): Promise<boolean>;
  markSent(linkId: string, n: number, url: string): Promise<void>;
  markFailed(linkId: string, reason: string): Promise<void>;
  gh: {
    ensureLabels(): Promise<void>;
    findIssueByRef(ref: string): Promise<{ number: number; html_url: string } | null>;
    createIssue(title: string, body: string, labels: string[]): Promise<{ number: number; html_url: string }>;
  };
};

/**
 * One dispatcher pass: turn eligible support tickets into assessment assignments on GitHub, with no administrator in the loop.
 *
 * WHAT MAKES THIS SAFE WITHOUT AN APPROVAL CLICK. The administrator's hash-bound approval exists so that no text leaves the CRM
 * that a person has not read. Here the text is the ticket's OWN words, already redacted by the database, and it is scanned
 * fail-closed before anything is created: a ticket that still looks like it carries personal or financial detail is recorded as
 * blocked (counts only, never the values) and never sent. Nothing else is added to the issue, and an assessment changes no file.
 */
export async function handleAssess(d: AssessDeps, input: any): Promise<Res> {
  const limit = Math.max(1, Math.min(5, Number(input?.limit) || 2));
  let list: Awaited<ReturnType<AssessDeps["candidates"]>>;
  try { list = await d.candidates(limit); } catch (e) { return refusal(e); }
  const candidates = Array.isArray(list?.candidates) ? list.candidates.slice(0, limit) : [];
  if (!candidates.length) return res(200, { dispatched: 0, considered: 0, reason: list?.reason ?? "no eligible ticket" });

  let names: string[];
  try { names = await d.residentNames(); } catch { return res(503, { error: "the resident-name check could not run, so nothing was dispatched" }); }

  const results: Array<Record<string, unknown>> = [];
  for (const c of candidates) {
    const ticket = { id: String(c?.ticket_id ?? ""), number: String(c?.ticket_number ?? "") };
    if (!uuid(ticket.id)) { results.push({ ticket: ticket.number, outcome: "skipped", reason: "bad ticket id" }); continue; }
    let p: any;
    try { p = await d.prepare(ticket.id); } catch (e) { results.push({ ticket: ticket.number, outcome: "skipped", reason: String((e as Error)?.message ?? e).slice(0, 200) }); continue; }
    const threadId = String(p?.thread_id ?? p?.thread?.id ?? "");
    let preview;
    try { preview = await assemble(p, "assess", undefined, ZERO_REF); }
    catch (e) { results.push({ ticket: ticket.number, outcome: "skipped", reason: String((e as Error)?.message ?? e).slice(0, 200) }); continue; }

    // Fail closed on the ticket's own text. Counts only - the finding kinds, never the values.
    const findings: Finding[] = scanAssignment(preview.title + "\n" + preview.body, names);
    if (findings.length) {
      const reason = `the ticket text still contains ${findings.reduce((n, f) => n + f.count, 0)} item(s) that look personal or financial after redaction (${findings.map((f) => f.kind).join(", ")})`;
      try { await d.block(threadId, reason); } catch { /* recorded best effort; nothing was sent either way */ }
      results.push({ ticket: ticket.number, outcome: "blocked", reason });
      continue;
    }

    let r: Awaited<ReturnType<AssessDeps["reserve"]>>;
    try { r = await d.reserve(threadId, preview.bodySha256); } catch (e) { results.push({ ticket: ticket.number, outcome: "skipped", reason: String((e as Error)?.message ?? e).slice(0, 200) }); continue; }
    const link = await d.linkForSend(r.link_id);
    if (link.status !== "reserved") { results.push({ ticket: ticket.number, outcome: "already", issue_number: link.issue_number }); continue; }
    if (!(await d.claimCreate(link.id))) { results.push({ ticket: ticket.number, outcome: "already", reason: "another dispatcher is creating this issue" }); continue; }

    let issue: { number: number; html_url: string } | null = null; let existing = false;
    try {
      await d.gh.ensureLabels();
      const found = await d.gh.findIssueByRef(link.ref);
      if (found) { issue = found; existing = true; }
      else { const final = await assemble(p, "assess", undefined, link.ref); issue = await d.gh.createIssue(final.title, final.body, final.labels); }
    } catch (e) {
      const why = String((e as Error)?.message ?? e).slice(0, 250);
      const maybe = await d.gh.findIssueByRef(link.ref).catch(() => null);
      if (!maybe) { await d.markFailed(link.id, why).catch(() => {}); results.push({ ticket: ticket.number, outcome: "failed", reason: why }); continue; }
      issue = maybe; existing = true;
    }
    let recorded = false, lastErr: unknown = null;
    for (let i = 0; i < 3 && !recorded; i++) {
      try { await d.markSent(link.id, issue.number, issue.html_url); recorded = true; } catch (e) { lastErr = e; }
    }
    results.push({ ticket: ticket.number, outcome: recorded ? "dispatched" : "created_not_recorded", issue_number: issue.number, reused_existing_issue: existing,
                   ...(recorded ? {} : { reason: String((lastErr as Error)?.message ?? lastErr).slice(0, 200) }) });
  }
  return res(200, { dispatched: results.filter((r) => r.outcome === "dispatched").length, considered: candidates.length, limit_left: list?.limit_left ?? null, results });
}

/**
 * One dispatcher pass for IMPLEMENTATION: an assessment that recommends a code change, in no protected area, with acceptance
 * criteria and evidence, becomes an engineering assignment without an administrator re-typing it.
 *
 * The eligibility rules are the database's (ai_dev_implement_candidates / _prepare / _reserve) - this only carries the text.
 * The database records an implementation assignment and the runner receives an autonomous assignment backed by its assessment.
 * Every later safeguard still applies: the protected-path policy and
 * the guard hook inside the run, the protected-code check on the pull request, human review, and the independent release gate
 * (which re-decides eligibility, the checks and the exact commit for itself even when the release tick is set).
 */
export async function handleImplementDispatch(d: ImplementDeps, input: any): Promise<Res> {
  const limit = Math.max(1, Math.min(3, Number(input?.limit) || 1));
  let list: Awaited<ReturnType<ImplementDeps["candidates"]>>;
  try { list = await d.candidates(limit); } catch (e) { return refusal(e); }
  const candidates = Array.isArray(list?.candidates) ? list.candidates.slice(0, limit) : [];
  if (!candidates.length) return res(200, { dispatched: 0, considered: 0, reason: list?.reason ?? "no eligible assessment" });

  let names: string[];
  try { names = await d.residentNames(); } catch { return res(503, { error: "the resident-name check could not run, so nothing was dispatched" }); }

  const results: Array<Record<string, unknown>> = [];
  for (const c of candidates) {
    const threadId = String(c?.thread_id ?? "");
    const label = String(c?.ticket_number ?? threadId.slice(0, 8));
    if (!uuid(threadId)) { results.push({ thread: label, outcome: "skipped", reason: "bad thread id" }); continue; }
    let p: any;
    try { p = await d.prepare(threadId); } catch (e) { results.push({ thread: label, outcome: "skipped", reason: String((e as Error)?.message ?? e).slice(0, 200) }); continue; }
    let preview;
    try { preview = await assemble(p, "implement", undefined, ZERO_REF); }
    catch (e) { results.push({ thread: label, outcome: "skipped", reason: String((e as Error)?.message ?? e).slice(0, 200) }); continue; }
    const findings: Finding[] = scanAssignment(preview.title + "\n" + preview.body, names);
    if (findings.length) {
      const reason = `the assignment text contains ${findings.reduce((n, f) => n + f.count, 0)} item(s) that look personal or financial (${findings.map((f) => f.kind).join(", ")})`;
      try { await d.block(threadId, reason); } catch { /* recorded best effort */ }
      results.push({ thread: label, outcome: "blocked", reason });
      continue;
    }
    let r: Awaited<ReturnType<ImplementDeps["reserve"]>>;
    try { r = await d.reserve(threadId, preview.bodySha256); } catch (e) { results.push({ thread: label, outcome: "skipped", reason: String((e as Error)?.message ?? e).slice(0, 200) }); continue; }
    const link = await d.linkForSend(r.link_id);
    if (link.status !== "reserved") { results.push({ thread: label, outcome: "already", issue_number: link.issue_number }); continue; }
    if (!(await d.claimCreate(link.id))) { results.push({ thread: label, outcome: "already", reason: "another dispatcher is creating this issue" }); continue; }
    let issue: { number: number; html_url: string } | null = null; let existing = false;
    try {
      await d.gh.ensureLabels();
      const found = await d.gh.findIssueByRef(link.ref);
      if (found) { issue = found; existing = true; }
      else { const final = await assemble(p, "implement", undefined, link.ref); issue = await d.gh.createIssue(final.title, final.body, final.labels); }
    } catch (e) {
      const why = String((e as Error)?.message ?? e).slice(0, 250);
      const maybe = await d.gh.findIssueByRef(link.ref).catch(() => null);
      if (!maybe) { await d.markFailed(link.id, why).catch(() => {}); results.push({ thread: label, outcome: "failed", reason: why }); continue; }
      issue = maybe; existing = true;
    }
    let recorded = false, lastErr: unknown = null;
    for (let i = 0; i < 3 && !recorded; i++) {
      try { await d.markSent(link.id, issue.number, issue.html_url); recorded = true; } catch (e) { lastErr = e; }
    }
    results.push({ thread: label, outcome: recorded ? "dispatched" : "created_not_recorded", issue_number: issue.number, release_auto: r.release_auto ?? false,
                   reused_existing_issue: existing, ...(recorded ? {} : { reason: String((lastErr as Error)?.message ?? lastErr).slice(0, 200) }) });
  }
  return res(200, { dispatched: results.filter((r) => r.outcome === "dispatched").length, considered: candidates.length, limit_left: list?.limit_left ?? null, results });
}

// ---- webhook --------------------------------------------------------------------------------------------------------------------------------
export type WebhookDeps = { secret: string | undefined; applyEvent(delivery: string, event: string, action: string, summary: Record<string, unknown>): Promise<unknown> };
export async function handleWebhook(d: WebhookDeps, rawBody: string, headers: { get(name: string): string | null }): Promise<Res> {
  if (!d.secret) return res(500, { error: "webhook secret is not configured" });                  // fail closed
  if (new TextEncoder().encode(rawBody).length > 1_000_000) return res(413, { error: "payload too large" });
  if (!(await verifySignature(d.secret, rawBody, headers.get("x-hub-signature-256")))) return res(401, { error: "bad signature" });
  const event = headers.get("x-github-event") ?? ""; const delivery = headers.get("x-github-delivery") ?? "";
  if (!/^[A-Za-z0-9_]{1,40}$/.test(event) || !/^[0-9a-f-]{36}$/.test(delivery)) return res(400, { error: "bad event headers" });
  if (event === "ping") return res(200, { ok: true });
  let payload: any; try { payload = JSON.parse(rawBody); } catch { return res(400, { error: "not json" }); }
  const s = summarizeEvent(event, payload);
  if ("ignore" in s) return res(202, { ignored: s.ignore });
  // The delivery header is not covered by the signature, so it cannot be the de-duplication key: a captured (body, signature) pair could be replayed with a new id.
  // The key is the hash of the signed body itself (a GitHub redelivery has the same body, a replay too).
  const key = "wh:" + (await sha256Hex(rawBody)).slice(0, 40);
  try { return res(200, { result: await d.applyEvent(key, event, String(payload.action ?? ""), s as any) }); }
  catch (e) { return res(500, { error: "could not record the event" }); }
}

export const _labels = STATUS_LABELS;   // (kept so the tests can assert the label list the SQL maps)
export { sha256Hex };
