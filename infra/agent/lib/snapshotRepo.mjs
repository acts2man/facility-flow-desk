// The verification container extracts the candidate tree from a tarball, so it is NOT a git repository. A large part of this repository's own
// test suite (the architecture index, the domain map, the snapshot secret scan, `git check-ignore` rules, the agent infrastructure tests)
// legitimately needs a checkout, exactly as it has in CI and in the agent's own sandbox (which git-inits its snapshot in main.mjs freshRepo).
// So the verifier turns the extracted tree into a one-commit repository, as the unprivileged test user, with the same hardened git settings
// as every other git call here: no hooks, no fsmonitor, no global config (so no init template directory either), no filters.
import { spawnSync } from "node:child_process";
import { gitSafeEnv } from "./gitEnv.mjs";

const ID = ["-c", "user.name=agent", "-c", "user.email=agent@invalid", "-c", "commit.gpgsign=false"];

/** @param as { uid, gid } the unprivileged identity to run git as (omit in tests) */
export function initSnapshotRepo({ dir, as = {}, spawn = spawnSync, home = "/tmp" }) {
  const env = { ...gitSafeEnv(), HOME: home };
  for (const args of [["init", "-q", "-b", "base"], ["add", "-A"], [...ID, "commit", "-q", "--allow-empty", "-m", "snapshot"]]) {
    // `-C dir`, NOT the cwd option: the spawn option makes the (root, capability-less) runner chdir BEFORE it drops to the test user, and the
    // tmpfs the tree lives on is private to that user, so root gets EACCES. With -C the chdir happens inside git, as the test user.
    const r = spawn("git", ["-C", dir, ...args], { env, encoding: "utf8", ...as });
    if (r.status !== 0) throw new Error(`could not create the snapshot repository (git ${args.filter((a) => !a.startsWith("-") && !a.includes("="))[0]} failed: ${[r.error?.code ?? r.error?.message, r.signal && `signal ${r.signal}`, r.status !== null && r.status !== undefined && `exit ${r.status}`, String(r.stderr ?? "").trim().slice(0, 200)].filter(Boolean).join("; ")})`);
  }
}
