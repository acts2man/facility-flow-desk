// Preconditions and the human confirmation for the hosted PUBLICATION step. Publication is separate from implementation: this step runs
// with NO model key (it is removed from the environment), and only after a person types a token derived from the verified tree.
export const confirmationToken = (tree) => `publish-${String(tree).slice(0, 10)}`;

/** @param facts { env, git: { branch, head, originMain, porcelain }, meta, isTTY } */
export function checkPublishPreconditions({ env, git, meta, isTTY }) {
  const p = [];
  if (env.ANTHROPIC_API_KEY) p.push("a model key is present in the environment of the publication step; it must never be (the step removes it, this is a defect if it is seen)");
  if (git.branch !== "main") p.push(`the checkout is on branch "${git.branch}", not main`);
  if (!git.head || git.head !== git.originMain) p.push("HEAD is not exactly origin/main");
  if (git.porcelain.trim()) p.push("the working tree is not clean");
  if (!meta || meta.mode !== "implement") p.push("the run is not an implementation run");
  else if (meta.source_sha !== git.head) p.push(`the run was made on ${String(meta.source_sha).slice(0, 12)} but this checkout is ${String(git.head).slice(0, 12)}: main moved, re-run the investigation and implementation`);
  if (!isTTY) p.push("publication needs an interactive terminal: a person must type the confirmation");
  return { ok: p.length === 0, problems: p };
}

const clean = (x, n = 200) => String(x ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "").slice(0, n);

/**
 * The summary shown BEFORE the confirmation prompt. Everything in it comes from the host-side verification (never from model text),
 * except per-file names, which are control-character stripped.
 * @param prepared result of prepare() (ok)   @param numstat optional Map filename -> {added, deleted}
 */
export function renderPublishSummary({ prepared, runDir, numstat = new Map(), token }) {
  const { task, meta, files, totals, steps = [], tree, branch } = prepared;
  const l = [];
  l.push("============ VERIFIED CHANGE SUMMARY (host-side, independent of the agent) ============");
  l.push(`Task:            ${clean(task.id, 80)}  -  ${clean(task.title, 120)}`);
  l.push(`Based on:        main @ ${clean(meta.source_sha, 40).slice(0, 12)}`);
  l.push(`Verified tree:   ${clean(tree, 40).slice(0, 12)}   (the exact content that will be pushed)`);
  l.push(`Will create:     branch ${clean(branch, 100)} on origin, then a DRAFT pull request into main`);
  l.push(`Files changed:   ${totals.files}   (+${totals.added} lines added)`);
  for (const f of files) { const n = numstat.get(f.filename); l.push(`   ${String(f.status ?? "?").padEnd(8)} ${clean(f.filename)}${n ? `   +${n.added} -${n.deleted}` : ""}`); }
  l.push("Independent checks that PASSED (fresh no-network containers, no model key):");
  for (const s of steps) l.push(`   ${s.ok ? "pass" : "FAIL"}  ${clean(s.step, 60)}`);
  l.push(`Policy:          every file inside the task's allowed paths; no protected path; required tests present and executed`);
  l.push(`Full diff:       git diff ${clean(meta.source_sha, 40).slice(0, 12)} ${clean(tree, 40).slice(0, 12)}      PR text: ${clean(runDir, 200)}/pr-body.md`);
  l.push("Publishing does NOT: merge, deploy, run migrations, or change any secret. You merge the PR yourself, on GitHub.");
  l.push("");
  l.push("About this confirmation: it stops ACCIDENTAL or UNATTENDED publishing (pipes, scheduled jobs, a pasted command). It is not a defense");
  l.push("against malicious code already running in this Codespace, which could answer the prompt and already holds your GitHub login.");
  l.push("=======================================================================================");
  return l.join("\n");
}
