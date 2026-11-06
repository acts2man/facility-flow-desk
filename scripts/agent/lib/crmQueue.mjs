// Worker side of the CRM queue. Talks ONLY to the ai_dev_worker_* RPCs (supabase/migrations/*_ai_developer_worker_integration.sql)
// with the PUBLIC anon key (it ships in the browser bundle) and the worker token. The token's only power is those RPCs: claim a job,
// report events/cost/status, renew its lease. It cannot read or write any other table, approve a plan or approve publication.
// No service_role key exists anywhere in this design.
import fs from "node:fs";
import path from "node:path";

export const WORKER_TOKEN_RE = /^[A-Za-z0-9_-]{43,128}$/;
const URL_RE = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;

/** Project URL + anon key from the committed, public src/lib/supabaseConfig.js (read as text; nothing is executed). */
export function readPublicSupabaseConfig(repoRoot) {
  const src = fs.readFileSync(path.join(repoRoot, "src/lib/supabaseConfig.js"), "utf8");
  const url = /export const SUPABASE_URL\s*=\s*'([^']+)'/.exec(src)?.[1];
  const anonKey = /export const SUPABASE_ANON_KEY\s*=\s*'([^']+)'/.exec(src)?.[1];
  if (!URL_RE.test(url ?? "")) throw new Error("src/lib/supabaseConfig.js: SUPABASE_URL not found");
  if (!/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(anonKey ?? "")) throw new Error("src/lib/supabaseConfig.js: SUPABASE_ANON_KEY not found");
  const payload = JSON.parse(Buffer.from(anonKey.split(".")[1], "base64url").toString("utf8"));
  if (payload.role !== "anon") throw new Error("the configured Supabase key is not the anon key; refusing to use it");
  return { url, anonKey };
}

/**
 * @param {{url:string, anonKey:string, token:string, fetchImpl?:typeof fetch, timeoutMs?:number}} o
 */
export function makeQueue({ url, anonKey, token, fetchImpl = globalThis.fetch, timeoutMs = 20_000 }) {
  if (!WORKER_TOKEN_RE.test(token ?? "")) throw new Error("AI_DEV_WORKER_TOKEN is missing or malformed (generate one on the CRM's AI Developer page)");
  const rpc = async (name, args) => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetchImpl(`${url}/rest/v1/rpc/${name}`, {
        method: "POST", signal: ctl.signal, redirect: "error",
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ p_token: token, ...args }),
      });
      const body = await r.text();
      if (!r.ok) {
        let msg = body; try { const j = JSON.parse(body); msg = j.message ?? j.hint ?? body; } catch { /* plain text */ }
        // the token is never echoed by the database; strip it anyway before the message travels anywhere
        const err = new Error(`queue ${name} failed (${r.status}): ${String(msg).split(token).join("[token]").slice(0, 300)}`);
        err.status = r.status; throw err;
      }
      return body ? JSON.parse(body) : null;
    } finally { clearTimeout(t); }
  };
  return {
    heartbeat: ({ state, headSha = null, message = "", jobId = null }) => rpc("ai_dev_worker_heartbeat", { p_state: state, p_head_sha: headSha, p_message: message, p_job_id: jobId }),
    claim: ({ headSha }) => rpc("ai_dev_worker_claim", { p_head_sha: headSha }),
    /** Renews the lease while the job is still in `expected`; returns the job's current status (e.g. "cancelled"). */
    poll: ({ jobId, expected }) => rpc("ai_dev_worker_poll", { p_job_id: jobId, p_expected_status: expected }),
    event: ({ jobId, stage, status, message }) => rpc("ai_dev_worker_event", { p_job_id: jobId, p_stage: stage, p_status: status, p_message: message }),
    addCost: ({ jobId, usd, stage, note }) => rpc("ai_dev_worker_add_cost", { p_job_id: jobId, p_cost_usd: usd, p_stage: stage, p_note: note }),
    transition: ({ jobId, from, to, fields = {} }) => rpc("ai_dev_worker_transition", { p_job_id: jobId, p_from: from, p_to: to, p_fields: fields }),
  };
}
