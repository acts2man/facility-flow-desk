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
