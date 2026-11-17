// PR body from a TRUSTED template. Every claim about verification is computed on the host (judge verdict, container exit codes);
// nothing the agent or the verification code could write is copied into those claims. Agent text appears only inside a fenced,
// truncated, neutralised block that is labelled untrusted. The agent does not influence the title.
const ZW = String.fromCharCode(0x200b);
const neutral = (s, max) => String(s ?? "").replace(/`/g, "'").replace(/@/g, "@" + ZW).replace(/#(?=\d)/g, "#" + ZW).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, max);
const md = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").replace(/#(?=\d)/g, "#" + ZW).replace(/[`*_<>\[\]|@#()!\\]/g, (c) => (c === "@" ? "@" + ZW : "\\" + c));
const num = (n) => (Number.isFinite(Number(n)) ? Math.trunc(Number(n)) : 0);
const LABEL = { "offline self-test": "Offline sandbox self-test", "verify-red": "Regression test FAILS on the unfixed code (red)", "verify-green": "Regression test PASSES on the fixed code (green)", "verify-required": "Required new test(s) RAN and PASSED (trusted reporter evidence)", verify: "Tests + build in a fresh no-network sandbox" };
const count = (s) => { const f = s?.verdict?.details?.files; return Array.isArray(f) ? ` — ${f.map((x) => `${num(x.passed)}/${num(x.declared)} declared cases`).filter((t) => !t.startsWith("0/0")).join(", ")}`.replace(/ — $/, "") : ""; };

export function buildPrBody({ task, steps, files, totals, agent, agentNotes, sourceSha, investigation }) {
  const rows = (files ?? []).map((f) => `- \`${String(f.filename).replace(/`/g, "")}\` (+${num(f.added)}/-${num(f.deleted)}, ${f.status === "added" ? "new" : "modified"})`).join("\n");
  const checks = (steps ?? []).map((s) => `- ${LABEL[s.step] ?? "Check"}: ${s.ok ? "passed" : "FAILED"} (exit ${num(s.code)})${s.ok ? count(s) : ""}`).join("\n");
  return [
    `## ${md(task.title).slice(0, 120)}`, "",
    `Prepared by the autonomous developer for task \`${task.id}\` (${task.type}). **Draft. A human must review and merge; nothing deploys until then.**`, "",
    "### Changes", rows || "- (none)", "", `Totals: ${num(totals?.files)} files, ${num(totals?.added)} added lines. Base: \`${String(sourceSha).replace(/[^0-9a-f]/g, "").slice(0, 40)}\`.`, "",
    "### Checks the publisher ran itself (host-observed exit codes)", checks || "- (none)", "",
    "### How the patch was judged (by the publisher, from git objects)",
    "- Every changed path is inside the task's allowed paths and outside the protected areas (billing, finance, payroll, access control, security, migrations, workflows, configuration, the agent's own tooling).",
    "- No deletions, symlinks, submodules, mode changes, binaries or odd file names. Existing tests were only edited where the task named them, and not weakened.",
    "- No secret patterns or forbidden code patterns in added lines. At least one new test is included.", "",
    ...(investigation ? ["### Investigation (validated by the harness)", `- Probable scope: ${(investigation.affected ?? []).slice(0, 8).map((a) => `\`${String(a.path).replace(/`/g, "")}\``).join(", ")}`, ""] : []),
    `Agent repair cycles used: ${num(agent?.cycles)} of at most 3 (${num(agent?.attempts)} model run(s)). Stages: ${(agent?.stages ?? []).map((s) => String(s).replace(/[^a-z-]/g, "")).join(", ") || "n/a"}.`, "",
    "### Reviewer checklist",
    task.proven_when ? `- [ ] ${md(task.proven_when).slice(0, 400)}` : "- [ ] Behaves as the task describes",
    "- [ ] Open the Netlify deploy preview and try the feature",
    "- [ ] Read the whole diff BEFORE running any of its tests locally (test code executes on your machine)",
    "- [ ] Merge only if satisfied (no auto-merge is configured)", "",
    "### Agent notes (untrusted model text, quoted)", "````text", neutral(agentNotes, 3000), "````", "",
  ].join("\n");
}
