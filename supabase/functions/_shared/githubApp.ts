// Minimal GitHub App client for the handoff: mint a short-lived installation token, create the assignment issue, make sure the labels exist,
// and read back issue state. The App is meant to hold ONLY: Issues (read/write), Pull requests (read), Checks (read), Metadata (read).
// It has no "Contents" permission, so it cannot read or write code, and it is not the identity Claude Code uses.
//
// The private key never leaves the edge function's environment (GITHUB_APP_PRIVATE_KEY). Nothing here touches an Anthropic credential.

import { ALL_LABELS, REPO } from "./githubHandoff.ts";

type F = typeof fetch;
const API = "https://api.github.com";
const b64url = (b: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof b === "string" ? new TextEncoder().encode(b) : b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = ""; for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

function pemToDer(pem: string): Uint8Array {
  const body = pem.replace(/-----BEGIN [A-Z ]+-----/g, "").replace(/-----END [A-Z ]+-----/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
}

/** RS256 JWT for the App (valid 9 minutes). GitHub hands out PKCS#1 keys; convert to PKCS#8 if needed. */
export async function appJwt(appId: string, pem: string, nowS = Math.floor(Date.now() / 1000)): Promise<string> {
  if (!/^\d{1,12}$/.test(appId)) throw new Error("GITHUB_APP_ID is not a number");
  let der = pemToDer(pem);
  if (/BEGIN RSA PRIVATE KEY/.test(pem)) der = pkcs1ToPkcs8(der);
  const keyData = der.buffer.slice(der.byteOffset, der.byteOffset + der.byteLength) as ArrayBuffer;
  const key = await crypto.subtle.importKey("pkcs8", keyData, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat: nowS - 30, exp: nowS + 540, iss: appId }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${payload}`));
  return `${head}.${payload}.${b64url(sig)}`;
}

function derLen(n: number): number[] { return n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]; }
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const algId = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const octet = [0x04, ...derLen(pkcs1.length)];
  const inner = [0x02, 0x01, 0x00, ...algId, ...octet];
  const total = inner.length + pkcs1.length;
  return Uint8Array.from([0x30, ...derLen(total), ...inner, ...pkcs1]);
}

async function gh(f: F, token: string, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await f(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json", "user-agent": "care-hub-crm", ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text(); let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { ok: res.ok, status: res.status, json };
}

export async function installationToken(f: F, appId: string, pem: string, installationId: string): Promise<string> {
  if (!/^\d{1,12}$/.test(installationId)) throw new Error("GITHUB_APP_INSTALLATION_ID is not a number");
  const r = await gh(f, await appJwt(appId, pem), "POST", `/app/installations/${installationId}/access_tokens`, { repositories: [REPO.split("/")[1]], permissions: { issues: "write", pull_requests: "read", checks: "read", metadata: "read" } });
  if (!r.ok || typeof r.json?.token !== "string") throw new Error(`could not obtain a GitHub installation token (${r.status})`);
  return r.json.token;
}

export async function ensureLabels(f: F, token: string): Promise<void> {
  const have = await gh(f, token, "GET", `/repos/${REPO}/labels?per_page=100`);
  if (!have.ok) throw new Error(`could not list labels (${have.status})`);
  const names = new Set((have.json as any[]).map((l) => String(l.name)));
  for (const name of ALL_LABELS) {
    if (names.has(name)) continue;
    const r = await gh(f, token, "POST", `/repos/${REPO}/labels`, { name, color: name === "care-hub:approved" ? "0e8a16" : "c5def5", description: "Created by the CRM engineering handoff" });
    if (!r.ok && r.status !== 422) throw new Error(`could not create label ${name} (${r.status})`);
  }
}

/** Find an issue this CRM already created for a reference (so a retry after a crash never creates a duplicate). */
export async function findIssueByRef(f: F, token: string, ref: string): Promise<{ number: number; html_url: string } | null> {
  for (let page = 1; page <= 3; page++) {
    const r = await gh(f, token, "GET", `/repos/${REPO}/issues?labels=${encodeURIComponent("care-hub:approved")}&state=all&per_page=100&page=${page}&sort=created&direction=desc`);
    if (!r.ok) throw new Error(`could not list issues (${r.status})`);
    const list = r.json as any[];
    for (const it of list) if (!it.pull_request && typeof it.body === "string" && it.body.includes(`care-hub:v1 ref=${ref} `)) return { number: it.number, html_url: it.html_url };
    if (list.length < 100) break;
  }
  return null;
}

export async function createIssue(f: F, token: string, title: string, body: string, labels: string[]): Promise<{ number: number; html_url: string }> {
  const r = await gh(f, token, "POST", `/repos/${REPO}/issues`, { title, body, labels });
  if (!r.ok || !Number.isInteger(r.json?.number)) throw new Error(`could not create the issue (${r.status})`);
  if (!new RegExp(`^https://github\\.com/${REPO.replace("/", "\\/")}/issues/\\d+$`).test(String(r.json.html_url))) throw new Error("GitHub returned an unexpected issue URL");
  return { number: r.json.number, html_url: r.json.html_url };
}

/** Read-only snapshot used by "refresh from GitHub": labels, state, and the last editor are the only things the database is told. */
export async function readIssue(f: F, token: string, n: number): Promise<{ state: string; labels: string[] }> {
  const r = await gh(f, token, "GET", `/repos/${REPO}/issues/${n}`);
  if (!r.ok) throw new Error(`could not read issue ${n} (${r.status})`);
  return { state: String(r.json.state), labels: (r.json.labels ?? []).map((l: any) => String(l.name)) };
}

/**
 * Withdraw the launch label first so a delayed routine has no authorization to start.
 * Recheck after withdrawing it to avoid closing work that was just acknowledged.
 */
export async function retireUnclaimedIssue(f: F, token: string, n: number): Promise<string | null> {
  const path = `/repos/${REPO}/issues/${n}`;
  const removed = await gh(f, token, "DELETE", `${path}/labels/${encodeURIComponent("care-hub:approved")}`);
  if (!removed.ok && removed.status !== 404) throw new Error(`Could not withdraw the assignment (${removed.status}).`);
  const latest = await gh(f, token, "GET", path);
  if (!latest.ok) throw new Error(`Could not recheck the assignment (${latest.status}).`);
  if (latest.json?.comments !== 0 || !Array.isArray(latest.json?.labels) || latest.json.labels.length) return null;
  if (latest.json?.state === "closed") return latest.json?.closed_by?.login ?? null;
  if (latest.json?.state !== "open") return null;
  const closed = await gh(f, token, "PATCH", path, { state: "closed", state_reason: "not_planned" });
  if (!closed.ok || closed.json?.state !== "closed" || !closed.json?.closed_by?.login) {
    throw new Error(`Could not close the previous assignment (${closed.status}).`);
  }
  return closed.json.closed_by.login;
}

/** Read-only replay source: who did what on the issue (the same facts a webhook would have delivered). */
export async function readIssueEvents(f: F, token: string, n: number): Promise<Array<{ id: number; event: string; actor: string; label: string | null }>> {
  const r = await gh(f, token, "GET", `/repos/${REPO}/issues/${n}/events?per_page=100`);
  if (!r.ok) throw new Error(`could not read events of issue ${n} (${r.status})`);
  return (r.json as any[]).filter((e) => ["labeled", "closed", "reopened"].includes(e.event) && Number.isInteger(e.id))
    .map((e) => ({ id: e.id, event: String(e.event), actor: String(e.actor?.login ?? ""), label: e.label?.name ? String(e.label.name) : null }));
}
/** Comments on an issue (read-only), oldest first, for the replay behind "Refresh from GitHub". Up to 3 pages of 100; ids are 64-bit numbers. */
export async function readIssueComments(f: F, token: string, n: number): Promise<Array<{ id: number; author: string; body: string }>> {
  const out: Array<{ id: number; author: string; body: string }> = [];
  for (let page = 1; page <= 3; page++) {
    const r = await gh(f, token, "GET", `/repos/${REPO}/issues/${n}/comments?per_page=100&page=${page}`);
    if (!r.ok) throw new Error(`could not read comments of issue ${n} (${r.status})`);
    const list = (r.json as any[]) ?? [];
    for (const c of list) if (Number.isSafeInteger(c.id) && typeof c.body === "string") out.push({ id: c.id, author: String(c.user?.login ?? ""), body: c.body });
    if (list.length < 100) break;
  }
  return out;
}
/** Pull requests of this repository that carry a given reference line in their body (read-only). */
export async function readPullsForRef(f: F, token: string, ref: string): Promise<Array<{ number: number; html_url: string; draft: boolean; merged: boolean; state: string; head_sha: string; author: string }>> {
  const r = await gh(f, token, "GET", `/repos/${REPO}/pulls?state=all&per_page=50&sort=created&direction=desc`);
  if (!r.ok) throw new Error(`could not list pull requests (${r.status})`);
  return (r.json as any[]).filter((p) => typeof p.body === "string" && p.body.includes(`care-hub-ref: ${ref}`))
    .map((p) => ({ number: p.number, html_url: p.html_url, draft: !!p.draft, merged: !!p.merged_at, state: String(p.state), head_sha: String(p.head?.sha ?? ""), author: String(p.user?.login ?? "") }));
}
export async function readCheckRuns(f: F, token: string, sha: string): Promise<Array<{ name: string; status: string; conclusion: string | null; app: string | null }>> {
  if (!/^[0-9a-f]{40}$/.test(sha)) return [];
  const r = await gh(f, token, "GET", `/repos/${REPO}/commits/${sha}/check-runs?per_page=100`);
  if (!r.ok) throw new Error(`could not read check runs (${r.status})`);
  return ((r.json?.check_runs ?? []) as any[]).map((c) => ({ name: String(c.name), status: String(c.status), conclusion: c.conclusion ? String(c.conclusion) : null, app: c.app?.slug ? String(c.app.slug) : null }));
}
