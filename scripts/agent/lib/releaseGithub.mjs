// Minimal GitHub REST/GraphQL client for the release gate, and the CRM client. Both take an injected fetch so tests never touch a network.
// The token is the workflow's GITHUB_TOKEN (contents + pull-requests write, scoped to this repository, expires with the run). It is never given to Claude.
import { createHmac } from "node:crypto";

const API = "https://api.github.com";

export function createGithubClient({ token, repo, fetchImpl = fetch }) {
  const call = async (method, path, body) => {
    const r = await fetchImpl(`${API}${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json", "user-agent": "care-hub-release-gate" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
    return { ok: r.ok, status: r.status, json };
  };
  const get = async (path) => { const r = await call("GET", path); if (!r.ok) throw new Error(`GitHub ${path.split("?")[0]} -> ${r.status}`); return r.json; };
  const paged = async (path, pick, max = 10) => { const out = []; for (let p = 1; p <= max; p++) { const j = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${p}`); const items = pick(j) ?? []; out.push(...items); if (items.length < 100) break; } return out; };
  return {
    async listOpenClaudePulls(prefix) { const all = await get(`/repos/${repo}/pulls?state=open&per_page=100&sort=created&direction=asc`); return all.filter((p) => String(p.head?.ref ?? "").startsWith(prefix)).map((p) => p.number); },
    async getPull(n) {
      let j = await get(`/repos/${repo}/pulls/${n}`);
      for (let i = 0; i < 4 && j.mergeable === null && j.state === "open"; i++) { await new Promise((r) => setTimeout(r, 2000)); j = await get(`/repos/${repo}/pulls/${n}`); }
      return { number: j.number, node_id: j.node_id, title: j.title, state: j.state, merged: !!j.merged, merge_commit_sha: j.merge_commit_sha ?? null, draft: !!j.draft, base_ref: j.base?.ref, base_repo: j.base?.repo?.full_name, head_repo: j.head?.repo?.full_name ?? null, head_ref: j.head?.ref, head_sha: j.head?.sha, body: j.body ?? "", mergeable: j.mergeable, changed_files: j.changed_files, user: j.user?.login };
    },
    async listFiles(n) { return paged(`/repos/${repo}/pulls/${n}/files`, (j) => j.map((f) => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch, previous_filename: f.previous_filename })), 3); },
    async getFileAt(filename, sha) {
      if (!/^[0-9a-f]{40}$/.test(sha)) return null;
      const encoded = filename.split("/").map(encodeURIComponent).join("/");
      const file = await get(`/repos/${repo}/contents/${encoded}?ref=${sha}`);
      if (file.type !== "file" || file.encoding !== "base64" || typeof file.content !== "string" || !Number.isInteger(file.size) || file.size > 250_000) return null;
      const bytes = Buffer.from(file.content, "base64");
      return bytes.length === file.size ? new TextDecoder("utf-8", { fatal: true }).decode(bytes) : null;
    },
    async listCheckRuns(sha) { return paged(`/repos/${repo}/commits/${sha}/check-runs`, (j) => (j.check_runs ?? []).map((c) => ({ id: c.id, name: c.name, status: c.status, conclusion: c.conclusion, app_slug: c.app?.slug ?? null, head_sha: c.head_sha })), 5); },
    /** how far the branch is behind the base, and which paths the base changed since the merge base */
    async compareBase(base, sha) {
      const c = await get(`/repos/${repo}/compare/${base}...${sha}`);
      const behind = Number(c.behind_by ?? 0); let baseChangedPaths = [];
      if (behind > 0) { const mb = c.merge_base_commit?.sha; if (mb) { const d = await get(`/repos/${repo}/compare/${mb}...${base}`); baseChangedPaths = (d.files ?? []).map((f) => f.filename); } else baseChangedPaths = ["?"]; }
      return { behind_by: behind, baseChangedPaths, merge_base_sha: c.merge_base_commit?.sha ?? null };
    },
    async markReady(nodeId) {
      const r = await call("POST", "/graphql", { query: "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }", variables: { id: nodeId } });
      if (!r.ok || r.json?.errors) throw new Error(`could not mark the pull request ready (${r.status})`);
    },
    async merge(n, sha, method, title, message) {
      const r = await call("PUT", `/repos/${repo}/pulls/${n}/merge`, { merge_method: method, sha, commit_title: title, commit_message: message });
      if (!r.ok || !/^[0-9a-f]{40}$/.test(String(r.json?.sha ?? ""))) throw Object.assign(new Error(`GitHub refused the merge (${r.status}): ${String(r.json?.message ?? "").slice(0, 120)}`), { status: r.status });
      return r.json.sha;
    },
    /** Deployment signals for a commit from commit statuses, check runs and the Deployments API: [{ source, name, state: success|failure|pending }] */
    async deploymentSignals(sha, patterns) {
      const re = new RegExp(patterns.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
      const out = [];
      try { const st = await get(`/repos/${repo}/commits/${sha}/status`); for (const s of st.statuses ?? []) if (re.test(s.context ?? "")) out.push({ source: "status", name: s.context, state: s.state === "success" ? "success" : s.state === "pending" ? "pending" : "failure" }); } catch { /* not readable */ }
      try { for (const c of await paged(`/repos/${repo}/commits/${sha}/check-runs`, (j) => j.check_runs ?? [], 3)) if (re.test(`${c.name} ${c.app?.slug ?? ""}`)) out.push({ source: "check", name: c.name, state: c.status !== "completed" ? "pending" : c.conclusion === "success" || c.conclusion === "neutral" ? "success" : "failure" }); } catch { /* not readable */ }
      try {
        for (const d of await get(`/repos/${repo}/deployments?sha=${sha}&per_page=20`)) {
          if (!re.test(`${d.environment ?? ""} ${d.creator?.login ?? ""} ${d.description ?? ""}`)) continue;
          const sts = await get(`/repos/${repo}/deployments/${d.id}/statuses?per_page=1`); const s = sts[0]?.state;
          out.push({ source: "deployment", name: d.environment ?? "deployment", state: s === "success" ? "success" : (s === "failure" || s === "error") ? "failure" : "pending" });
        }
      } catch { /* not readable */ }
      return out;
    },
  };
}

/** Signed client for the ai-dev-release edge function: HMAC-SHA256 over "<unix seconds>.<body>". */
export function createCrmClient({ url, secret, fetchImpl = fetch, nowSeconds = () => Math.floor(Date.now() / 1000) }) {
  const post = async (payload) => {
    const body = JSON.stringify(payload); const ts = String(nowSeconds());
    const sig = "sha256=" + createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
    const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json", "x-gate-timestamp": ts, "x-gate-signature": sig }, body });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    if (!r.ok) throw new Error(`CRM ${payload.op} -> ${r.status}`);
    return json;
  };
  return {
    check: (ref, pr, headSha) => post({ op: "check", ref, pr, head_sha: headSha }),
    authorize: (ref, pr, headSha) => post({ op: "authorize", ref, pr, head_sha: headSha }),
    record: (ref, phase, headSha, mergeSha, detail) => post({ op: "record", ref, phase, head_sha: headSha ?? null, merge_sha: mergeSha ?? null, detail: detail ?? {} }),
  };
}
