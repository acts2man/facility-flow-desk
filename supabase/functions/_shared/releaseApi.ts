// ai-dev-release: the CRM's side of the automatic release gate. Called ONLY by the GitHub Actions release gate (trusted code from main, never PR code), with an
// HMAC over "<timestamp>.<body>" using a secret that exists nowhere else (GitHub Actions secret + this function's secret). It exposes exactly two things:
//   authorize / check  "may this pull request be released automatically?"  (the database decides: administrator permission, protected flag, switch, pause, lease)
//   record             "here is what the gate did" -> fixed-wording messages in the engineering thread; failed deploy / health check pauses releases
// It cannot merge, read data, or do anything else, and it holds no GitHub or Anthropic credential.

import { verifySignature } from "./githubHandoff.ts";

export type ReleaseRes = { status: number; body: Record<string, unknown> };
const res = (status: number, body: Record<string, unknown>): ReleaseRes => ({ status, body });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const PHASES = ["blocked", "merged", "deployed", "deploy_failed", "health_failed"];
export const MAX_SKEW_SECONDS = 300;

export type ReleaseDeps = {
  secret: string | undefined;
  nowSeconds(): number;
  authorize(ref: string, pr: number, headSha: string, lease: boolean): Promise<any>;
  record(ref: string, phase: string, headSha: string | null, mergeSha: string | null, detail: Record<string, unknown>): Promise<any>;
};

export async function handleRelease(d: ReleaseDeps, rawBody: string, headers: { get(name: string): string | null }): Promise<ReleaseRes> {
  if (!d.secret) return res(500, { error: "release secret is not configured" });                                  // fail closed
  if (new TextEncoder().encode(rawBody).length > 20_000) return res(413, { error: "payload too large" });
  const ts = headers.get("x-gate-timestamp") ?? "";
  if (!/^\d{10}$/.test(ts) || Math.abs(d.nowSeconds() - Number(ts)) > MAX_SKEW_SECONDS) return res(401, { error: "stale or missing timestamp" });
  if (!(await verifySignature(d.secret, `${ts}.${rawBody}`, headers.get("x-gate-signature")))) return res(401, { error: "bad signature" });
  let b: any; try { b = JSON.parse(rawBody); } catch { return res(400, { error: "not json" }); }
  if (typeof b?.ref !== "string" || !UUID.test(b.ref)) return res(400, { error: "ref must be a uuid" });
  try {
    if (b.op === "authorize" || b.op === "check") {
      if (!Number.isInteger(b.pr) || b.pr < 1 || b.pr > 9_999_999 || typeof b.head_sha !== "string" || !SHA.test(b.head_sha)) return res(400, { error: "pr and head_sha are required" });
      return res(200, await d.authorize(b.ref, b.pr, b.head_sha, b.op === "authorize"));
    }
    if (b.op === "record") {
      if (!PHASES.includes(b.phase)) return res(400, { error: "unknown phase" });
      if (b.head_sha != null && !(typeof b.head_sha === "string" && SHA.test(b.head_sha))) return res(400, { error: "bad head_sha" });
      if (b.merge_sha != null && !(typeof b.merge_sha === "string" && SHA.test(b.merge_sha))) return res(400, { error: "bad merge_sha" });
      if (b.detail != null && (typeof b.detail !== "object" || Array.isArray(b.detail) || JSON.stringify(b.detail).length > 3500)) return res(400, { error: "bad detail" });
      return res(200, await d.record(b.ref, b.phase, b.head_sha ?? null, b.merge_sha ?? null, b.detail ?? {}));
    }
    return res(400, { error: "op must be authorize, check or record" });
  } catch (e) { return res(500, { error: "could not complete the request" }); }
}
