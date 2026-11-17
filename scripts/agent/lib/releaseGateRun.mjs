// The release gate's orchestration: gather facts (GitHub API only), ask the CRM, decide (releasePolicy.mjs), then - and only then - mark ready and merge,
// verify the deployment and the application, and report every outcome to the CRM thread. Every side effect is injected, so the whole flow is unit-tested.
//
// Trusted code, run from the default branch. It never checks out, installs or executes anything from a pull request.
import { decideRelease, refFromBody } from "./releasePolicy.mjs";

const norm = (b) => (b ?? []).map((x) => ({ code: x.code, detail: String(x.detail ?? "").slice(0, 160) }));

/** Gather facts and decide. Never writes to GitHub; asks the CRM with the NON-leasing check. */
export async function evaluatePull({ github, crm, policy, number, assumeAuthorized = false, lease = false }) {
  const pr = await github.getPull(number);
  const ref = refFromBody(pr.body);
  const isClaude = String(pr.head_ref ?? "").startsWith(policy.branchPrefix);
  if (!ref || !isClaude) return { number, skipped: "not a CRM engineering pull request", decision: null };
  const files = await github.listFiles(number);
  const checks = pr.head_sha ? await github.listCheckRuns(pr.head_sha) : [];
  const cmp = pr.head_sha ? await github.compareBase(policy.baseBranch, pr.head_sha) : { behind_by: 0, baseChangedPaths: [] };
  let authorization = null;
  if (assumeAuthorized) authorization = { authorized: true, reason: "ASSUMED for this dry run only" };
  else { try { authorization = lease ? await crm.authorize(ref, number, pr.head_sha) : await crm.check(ref, number, pr.head_sha); } catch (e) { authorization = { authorized: false, reason: "the CRM could not be reached (fail closed)" }; } }
  const fresh = await github.getPull(number);
  const decision = decideRelease({
    pr: { ...pr, behind_by: cmp.behind_by }, files, filesComplete: files.length === pr.changed_files, checks, baseChangedPaths: cmp.baseChangedPaths,
    authorization, ref, refMatchesAuthorization: true, currentHeadSha: fresh.head_sha,
  }, policy);
  return { number, ref, pr, decision, authorization, files: files.map((f) => f.filename) };
}

export async function verifyDeployment({ github, mergeSha, policy, sleep, now }) {
  const d = policy.deploy; const deadline = now() + d.timeoutMinutes * 60_000; let last = [];
  for (;;) {
    last = await github.deploymentSignals(mergeSha, d.signalPatterns);
    if (last.some((s) => s.state === "failure")) return { ok: false, reason: `deployment reported a failure (${last.filter((s) => s.state === "failure").map((s) => s.name).slice(0, 2).join(", ")})`, signals: last };
    if (last.length && last.every((s) => s.state === "success")) return { ok: true, reason: `${last[0].source} "${last[0].name}" succeeded`, signals: last };
    if (now() >= deadline) break;
    await sleep(d.pollSeconds * 1000);
  }
  if (!last.length && !d.requireSignal) return { ok: true, reason: "no deployment signal available; health checks decide", signals: [] };
  return { ok: false, reason: last.length ? "deployment still pending after the time limit" : "no deployment signal was seen for the merge commit within the time limit", signals: last };
}

export async function checkHealth({ fetchImpl, policy, sleep, now }) {
  const h = policy.health; const base = h.siteUrl.replace(/\/$/, ""); const deadline = now() + h.timeoutMinutes * 60_000; let why = "not checked";
  for (;;) {
    try {
      const r = await fetchImpl(`${base}/`, { redirect: "follow" }); const html = await r.text();
      if (r.status !== 200) why = `GET / returned ${r.status}`;
      else if (!/id=["']root["']/.test(html)) why = "the page has no application root";
      else {
        const assets = [...html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+\.(?:js|css))["']/g)].map((m) => m[1]);
        const js = assets.find((a) => a.endsWith(".js")); const css = assets.find((a) => a.endsWith(".css"));
        if (!js) why = "the page references no application bundle";
        else {
          const jr = await fetchImpl(`${base}${js}`); const jb = await jr.arrayBuffer();
          if (jr.status !== 200 || jb.byteLength < h.minBundleBytes || !/javascript/.test(jr.headers.get("content-type") ?? "")) why = `the application bundle did not load (${jr.status}, ${jb.byteLength} bytes)`;
          else if (css) { const cr = await fetchImpl(`${base}${css}`); await cr.arrayBuffer(); if (cr.status !== 200) why = `the stylesheet returned ${cr.status}`; else return { ok: true, reason: "site, bundle and stylesheet load" }; }
          else return { ok: true, reason: "site and bundle load" };
        }
      }
    } catch (e) { why = `request failed (${String(e?.message ?? e).slice(0, 80)})`; }
    if (now() >= deadline) return { ok: false, reason: why };
    await sleep(h.pollSeconds * 1000);
  }
}

/**
 * One attempt to release one pull request. Returns { outcome, ... } and has reported to the CRM whenever the CRM knew about the pull request.
 *  dryRun: decide and report nothing, change nothing (the proof mode). assumeAuthorized only ever applies in a dry run.
 */
export async function attemptRelease({ github, crm, policy, number, dryRun = false, assumeAuthorized = false, fetchImpl, sleep, now, log = () => {} }) {
  if (assumeAuthorized && !dryRun) throw new Error("assumeAuthorized is only allowed in a dry run");
  const ev = await evaluatePull({ github, crm, policy, number, assumeAuthorized });
  if (ev.skipped) { log(`PR #${number}: ${ev.skipped}`); return { outcome: "skipped", number, reason: ev.skipped }; }
  const { decision, ref, pr } = ev;
  log(`PR #${number}: ${decision.action} ${decision.category ?? ""} ${decision.blockers.map((b) => b.code).join(",")}`);
  if (dryRun) return { outcome: decision.action === "merge" ? "would_merge" : "would_hold", number, decision, files: ev.files };
  if (decision.action !== "merge") {
    if (decision.definitive) { try { await crm.record(ref, "blocked", pr.head_sha, null, { pr: number, codes: decision.blockers.map((b) => b.code), reason: decision.blockers[0]?.detail ?? "", checks: decision.checks }); } catch { /* reporting failure must not change the outcome */ } }
    return { outcome: "held", number, decision };
  }
  // ---- a real attempt: take the single-flight lease, then verify AGAIN against fresh facts before touching anything ------------------------------------------
  const sha = pr.head_sha;
  const hold = async (codes, reason) => { try { await crm.record(ref, "blocked", sha, null, { pr: number, codes, reason }); } catch { /* best effort */ } return { outcome: "held", number, decision: { action: "hold", blockers: codes.map((c) => ({ code: c, detail: reason })) } }; };
  let lease;
  try { lease = await crm.authorize(ref, number, sha); } catch { return { outcome: "held", number, decision: { action: "hold", blockers: [{ code: "NOT_AUTHORIZED", detail: "the CRM could not be reached (fail closed)" }] } }; }
  if (!lease?.authorized) return { outcome: "held", number, decision: { action: "hold", blockers: [{ code: "NOT_AUTHORIZED", detail: lease?.reason ?? "refused" }] } };
  const second = await evaluatePull({ github, crm: { check: async () => lease, authorize: async () => lease }, policy, number });
  if (second.decision?.action !== "merge" || second.pr.head_sha !== sha) return hold(second.decision?.blockers?.map((b) => b.code) ?? ["HEAD_CHANGED"], "the facts changed while the release was being verified");
  try {
    const fresh = await github.getPull(number);
    if (fresh.head_sha !== sha) return hold(["HEAD_CHANGED"], "the branch changed just before the merge");
    if (fresh.draft) await github.markReady(fresh.node_id);
    const mergeSha = await github.merge(number, sha, policy.mergeMethod, `${pr.title} (#${number})`, `Merged automatically by the care-hub release gate after independent verification.\n\ncare-hub-ref: ${ref}`);
    log(`merged ${mergeSha}`);
    await crm.record(ref, "merged", sha, mergeSha, { pr: number, category: decision.category, files: decision.totals.files, checks: decision.checks });
    // ---- the merge is irreversible from here: verify the deployment and the application; on failure pause every later release -------------------------------
    let dep;
    try { dep = await verifyDeployment({ github, mergeSha, policy, sleep, now }); } catch (e) { dep = { ok: false, reason: `deployment check failed (${String(e?.message ?? e).slice(0, 80)})` }; }
    if (!dep.ok) { await crm.record(ref, "deploy_failed", sha, mergeSha, { pr: number, reason: dep.reason }); return { outcome: "merged_deploy_failed", number, mergeSha, reason: dep.reason }; }
    const health = await checkHealth({ fetchImpl, policy, sleep, now });
    if (!health.ok) { await crm.record(ref, "health_failed", sha, mergeSha, { pr: number, reason: health.reason }); return { outcome: "merged_health_failed", number, mergeSha, reason: health.reason }; }
    await crm.record(ref, "deployed", sha, mergeSha, { pr: number, reason: `${dep.reason}; ${health.reason}` });
    return { outcome: "released", number, mergeSha };
  } catch (e) {
    const msg = String(e?.message ?? e).slice(0, 160);
    if (e?.status) return hold(["MERGE_REFUSED"], msg);              // GitHub refused: nothing merged
    return hold(["GATE_ERROR"], msg);
  }
}
