# Phase 0 hardening proposal (REVIEW ONLY, inert)

Read `PLAN.md` first. This directory is not a protected path and nothing reads it: no workflow, hook, agent, CODEOWNERS rule or `package.json` script takes effect from here.

| Path | What |
|---|---|
| `PLAN.md` | the implementation plan: findings map, architecture, file changes, App setup, rulesets, Supabase design, review procedure, tests, integration order, limits |
| `files/` | every new or replaced file, at its **final repository path** |
| `patches/` | unified diff for each of the 7 modified files, against the post-#998 + post-#999 content |
| `evidence/` | raw outputs: baseline proof of concept, hardened end-to-end, vitest, self-test runs, disposable-Postgres run |
| `MANIFEST.sha256` | sha256 of everything in `files/` and `patches/` (40 entries) |
| `baseline-14-manifest.sha256` | the PR #999 manifest, **unchanged**, as recomputed from its branch |
| `verify-manifest.sh` | `bash verify-manifest.sh` re-checks both manifests |

## Applying (owner only; the agent never writes these paths)

Apply as a **separate commit** after the 14 files of #999, so the two reviews stay distinguishable:

```bash
bash phase0-hardening-proposal/verify-manifest.sh
cp -a phase0-hardening-proposal/files/. .
git status --short
```

Then review `git diff`, run the tests, commit under your own identity. See PLAN.md section 10 for the order (GitHub App and environment first, rulesets last).
