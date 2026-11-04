// PR body from a TRUSTED template. Agent-written text is quoted in a fenced block, truncated, with mentions and fence
// characters neutralised. Nothing from the agent is placed in the title.
const neutral = (s, max) => String(s ?? "").replace(/`/g, "'").replace(/@/g, "@\u200b").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, max);

export function buildPrBody({ task, result, verify, files, totals, ledger, agentNotes, sourceSha }) {
  const rows = (files ?? []).map((f) => `- \`${f.filename}\` (+${f.added}/-${f.deleted})`).join("\n");
  const cmds = (verify?.results ?? []).map((r) => `- \`${r.command}\`: ${r.code === 0 ? "passed" : `FAILED (exit ${r.code})`}`).join("\n");
  return [
    `## ${neutral(task.title, 120)}`, "",
    `Prepared by the autonomous developer for task \`${task.id}\`. **Draft. A human must review and merge; nothing deploys until then.**`, "",
    "### Changes", rows || "- (none)", "",
    `Totals: ${totals?.files ?? 0} files, ${totals?.added ?? 0} added lines. Base: \`${sourceSha}\`.`, "",
    "### Checks the publisher ran itself (secret-free, no network)", cmds || "- (none)", "",
    "### How the patch was judged",
    "- Every changed path is inside the task's allowed paths and outside the protected-path list.",
    "- No deletions, symlinks, submodules, mode changes, binaries or odd file names.",
    "- No secret patterns or forbidden code patterns in added lines.", "",
    `Agent repair cycles used: ${result?.repair_cycles_used ?? "?"} of at most 3.`,
    ledger?.length ? `Ledger: ${ledger.map((l) => `#${l.attempt}:${l.stage || "?"}`).join(", ")}` : "", "",
    "### Reviewer checklist",
    task.proven_when ? `- [ ] ${neutral(task.proven_when, 400)}` : "",
    "- [ ] Open the Netlify deploy preview and try the feature",
    "- [ ] Read the diff; confirm it only touches the files listed above",
    "- [ ] Merge only if satisfied (no auto-merge is configured)", "",
    "### Agent notes (untrusted model text, quoted)", "````text", neutral(agentNotes, 3000), "````", "",
  ].filter((l) => l !== null).join("\n");
}
