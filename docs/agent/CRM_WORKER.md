# AI Developer: the CRM-connected worker

The CRM page **System → AI Developer** (`/ai-developer`, platform admins only) is the front end. The worker
`scripts/agent/crm-worker.mjs` is the back end: it runs the existing, reviewed harness (`docs/agent/README.md`,
`docs/agent/HOSTED_PILOT.md`) on the jobs you submit in the CRM and reports progress, errors, spend and pull-request links back.

```
 CRM (/ai-developer)                         Supabase (queue)                          Codespace on main (crm-worker.mjs)
 ───────────────────                         ────────────────                          ──────────────────────────────────
 Submit assignment ───────────────────────▶ ai_developer_job: queued ──claim──────────▶ investigate (read-only sandbox, $1.50 cap)
                                            plan_ready / blocked  ◀──transition─────── host-validated report + exact task + sha256
 Review plan, "Approve plan" (task sha256) ▶ approved ───────────────claim──────────▶ implement (sandbox) → verify (no key, no network)
                                            review_ready          ◀──transition─────── verified git tree + files + checks
 Review change, "Approve draft PR" (tree) ─▶ publish_approved ───────claim──────────▶ re-verify; tree must equal the approved tree
                                            pr_open + PR link     ◀──transition─────── push agent/<id>, open a DRAFT pull request
 You review and merge on GitHub. Nothing is merged or deployed by any part of this.
```

## What protects what

| Concern | Control |
|---|---|
| Model key | Codespaces **user** secret, as in the hosted pilot. Removed from the worker's environment at start; given only to the paid child and from it only to the gateway container. Children get an allowlisted environment. |
| CRM credential | `AI_DEV_WORKER_TOKEN`, generated in **your browser** by "Connect worker" and shown once. The database stores only its SHA-256 (`ai_developer_worker_credential`, RLS on, no grants). It can call only the `ai_dev_worker_*` functions: claim a job, report events / spend, renew its lease, and make the fixed status transitions the database allows. It **cannot** approve a plan or publishing, read any other table, or set a PR link outside this repository. No service_role key exists in this design. "Replace worker token" or "Disconnect" revokes it at once. |
| Your two approvals | Database functions that require an **active platform admin** who **requested the job**. `ai_developer_approve_plan` is bound to the sha256 of the exact task the worker will run; `ai_developer_approve_publish` to the exact verified git tree. If either changed after you opened the page, the approval is refused. Browsers no longer have any direct UPDATE on the queue (the `status` grant from #1011 is revoked). |
| Scope | Each job picks one CRM area (Dashboard, Residents, Facilities, Tasks, Reports). The worker refuses any plan that touches files outside that area (plus pure modules in `src/lib/` and their tests) and the harness refuses every protected path (billing, payroll, access control, migrations, the agent itself...). Such jobs stop as **blocked** ("Needs a person"). |
| Budget | Unchanged hosted limits: $1.50 task budget per paid stage, request / token / volume caps, 25-minute hard deadline. When the CLI does not report usage, the whole stage budget is recorded. The Anthropic workspace's monthly limit remains the final cap. |
| Code reaching `main` | Only a DRAFT pull request on `agent/<task-id>`, never overwritten, created from the verified tree. Merging (and therefore Netlify publishing and the migration deploy) stays a manual decision on GitHub. |
| Main moving | The worker checks `HEAD == origin/main ==` the commit you confirmed before every job. When `main` moves it pauses ("Paused" in the CRM) and must be restarted on the new commit. A plan made on an older commit is refused; use **Retry**. |
| Crash / Codespace stopped | Each running stage holds a 15-minute lease, renewed every 45 s. An expired lease marks the job failed on the next claim, so nothing shows "running" forever. Containers are cleaned and checked after every stage; a failed check stops the worker and shows `CLEANUP FAILED` in the CRM (delete the Codespace and rotate the key). |

### What changed compared with the hosted pilot

`hosted-publish.mjs` asks you to type a token in an interactive terminal. In the CRM flow that confirmation is **"Approve draft
pull request"**: an authenticated platform admin, checked by the database, approving one specific verified tree. The worker
re-runs the full independent verification before pushing and refuses if the tree differs. The manual scripts still work as before.

## One-time setup

You only need to do this once (about 10 minutes):

1. **Merge the PR** that adds the worker. The migration `*_ai_developer_worker_integration.sql` is applied by the normal Supabase deploy on merge.
2. **CRM:** open **AI Developer**, click **Connect worker**, copy the token (shown once).
3. **GitHub:** your profile → Settings → Codespaces → Secrets → **New secret** `AI_DEV_WORKER_TOKEN`, paste, *Repository access: only `acts2man/facility-flow-desk`*. `ANTHROPIC_API_KEY` must already be there (hosted pilot setup), with a monthly spend limit on its Anthropic workspace.
4. **Codespace:** follow `HOSTED_PILOT.md` exactly: create it **on `main`** only, and use the reuse rules.

## Each working session

```bash
git -c core.hooksPath=/dev/null fetch origin main
git -c core.hooksPath=/dev/null pull --ff-only origin main
git status --short               # must print nothing
git log -1 --format=%H           # compare the first 12 characters with github.com/acts2man/facility-flow-desk/commits/main
node scripts/agent/crm-worker.mjs --confirm-sha <those 12 characters>
```

Leave the terminal open. The CRM header shows **Worker: Online** within 30 seconds. Submit assignments in the CRM, approve plans and changes there,
and review the draft PRs on GitHub. `Ctrl-C` stops the worker; it cleans up containers first.

Options: `--once` (handle one job, then exit), `--poll-seconds N` (15-600, default 30), `--requests N` (model request cap per stage, default 120, max 300).

**Idle timeout.** Codespaces may stop an idle codespace even while the worker runs. The pilot recommends a 30-minute idle timeout. If you want the worker
to run for longer unattended, raising the timeout is your call. A stopped codespace keeps `/tmp`, so a job that was waiting for your approval continues
once you restart the worker. A **deleted** codespace loses its run files: those jobs fail with "use Retry".

## Statuses you will see

| Status | Meaning | Your action |
|---|---|---|
| Waiting for worker | Queued | Start the worker if it is offline |
| Investigating / Building & testing / Independent verification / Opening draft pull request | A stage is running | You can Cancel (not while publishing) |
| Plan ready for your review | Files, tests, steps, risks, scope and spend limit shown | **Approve plan** or Cancel |
| Verified, ready for your review | Files changed, line counts and the independent checks shown | **Approve draft pull request** or Cancel |
| Draft pull request open | Link shown | Review on GitHub, check the Netlify preview, merge yourself if you agree |
| Needs a person | Protected code or outside the chosen area | Make the change yourself, or rephrase/choose another area and submit again |
| Failed | The reason is shown; spend so far is kept | **Retry** (fresh investigation on the current main) |

## Proofs

* `bash scripts/verify-ai-developer-worker-sql.sh`: the migration on a throwaway Postgres (token gating, hash-bound approvals, allowed transitions,
  lease expiry, cancel/retry, no browser writes). Runs in the `verify-migrations` CI job.
* `npx vitest run src/lib/__tests__/agentV1/crmWorker.test.js src/lib/__tests__/aiDeveloper.test.js`: task building only narrows, area scope,
  hash binding, secret redaction, queue client, worker refuses to start outside the hosted preconditions, and the page/SQL/worker lists agree.

**Not proven until the first live run:** an end-to-end job through a real Codespace (the harness's own first-run caveats in `HOSTED_PILOT.md` still apply),
and whether the Codespace's GitHub token may open pull requests (if not, the branch is pushed and the CRM shows the compare link).
