# Hosted pilot: investigation, implementation and publication in a GitHub Codespace, no local Docker

## Why GitHub Actions alone is not enough on GitHub Free

On a Free **private** repository, environments cannot be restricted to a branch or require approval, and branches/rulesets cannot be protected. A repository (or "environment") secret can therefore be read by **any workflow file pushed to any branch**, including branches pushed by an AI session or opened as a PR. That breaks the rule "the key is never available to an unreviewed PR workflow". Pasting the key as a workflow input is worse (inputs are stored with the run). A trusted external secret store with OIDC would work but means a new cloud account and IAM setup. So we use **GitHub Codespaces**:

* A Codespaces **user secret** is delivered only to a codespace **you** create. It is not available to Actions, to pull-request workflows, or to AI sessions.
* A codespace is an ephemeral hosted Linux VM with Docker (docker-in-docker via `.devcontainer`), so the existing sandbox, self-tests and gateway are reused unchanged. No Docker on your PC.
* Included in the personal Free plan (120 core-hours/month; the default spending limit is $0, so it cannot bill you).

> **CRM-driven runs:** `scripts/agent/crm-worker.mjs` runs these same stages for jobs submitted on the CRM's AI Developer page, with the same preconditions, caps and Codespace rules. See `docs/agent/CRM_WORKER.md`.

## READ THIS FIRST: where the key is available

A Codespaces **user secret** is injected into **every codespace of the repositories you authorised, on any branch**, as an environment variable of every shell, extension and lifecycle script in it. The code that runs is the code of the branch the codespace was created on (including its `.devcontainer`). Therefore:

* **Create the codespace only from `main`.** Never open one from a pull-request branch, another branch, or a `codespaces.new/.../tree/<branch>` link someone sends you. Code on another branch can read the key the moment the codespace starts, before any guard in this repository runs.
* The guards below protect against running the wrong commit by mistake; they cannot protect a codespace whose own startup code is untrusted.
* **The Anthropic workspace spending limit is the final financial safeguard.** The per-run limits below (request count, output tokens, request volume, task budget, deadline) shrink the damage of a runaway or malicious run, but only the monthly limit set in the Anthropic console is enforced by Anthropic itself. Keep it at about $10 for the pilot.

## What stops the key from meeting unreviewed code

1. `scripts/agent/hosted-run.mjs` refuses unless it is inside a Codespace, on `main`, `HEAD == origin/main`, with a clean tree (no modified or untracked files), the key is present, the task is within budget/time limits **and you pass `--confirm-sha <first 12 characters of the latest commit on main as shown on GitHub>`**. It prints the HEAD it found; compare it with https://github.com/acts2man/facility-flow-desk/commits/main (the merged, reviewed change) before confirming. No override flag. `scripts/agent/investigate.mjs` applies the same checks itself when run inside a Codespace, and in any run uses safe defaults (150 requests, 30 minutes) when no limits are given. Do **not** create a codespace on any other branch (the user secret is injected into every codespace for the repo).
1b. **Trust preflight before anything else** (`scripts/agent/lib/trust.mjs`, run by `hosted-run`, `hosted-implement` and `hosted-publish`): `docker`, `git` (and `gh` for publication) are resolved **only from root-owned system directories** (`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`) and refused unless the file and every parent directory is owned by root and not group/world-writable. Every child gets that fixed `PATH` (the directory of the running `node` is appended last), so a shim in `~/.local/bin`, `node_modules/.bin`, the checkout or a poisoned `PATH` is **ignored**, not detected. Every git/gh call runs with hooks, `core.fsmonitor` and external diff **disabled through the environment** (that beats repo and system config), the **user's global git config switched off** (`GIT_CONFIG_GLOBAL=/dev/null`; only the root-owned `/etc/gitconfig`, which carries Codespaces' own credential helper, still applies), and variables that log credentials, disable TLS checks, add proxies or run code (`GIT_TRACE*`, `GIT_SSL_*`, `SSL_CERT_*`, `*_PROXY`, `GH_CONFIG_DIR`, `TAR_OPTIONS`, `NODE_*`, `LD_*`, ...) removed; `gh` runs with an empty temporary config directory (and only from its absolute, root-owned path; without it no PR step is attempted) and `tar` with no token. **Every host `docker` call gets a fresh, empty `DOCKER_CONFIG` directory**, never `~/.docker`: Docker CLI plugins (`~/.docker/cli-plugins`) run code on `docker info`/`docker build`, and contexts/credential helpers live in `config.json`. Streamed output is redacted as follows: terminal escape sequences are stripped first (a sequence still incomplete at the end of a read is held, never printed in pieces), then every 12-character run of the key is redacted (not only the whole key) and overlapping hits are merged, so a key that is split by escape codes, chunk boundaries, a forced flush of a very long line, or a stray inserted character still has all of its long pieces redacted (at most 11 characters next to each break can remain; CR, soft hyphen and zero-width characters are removed first so they cannot split a key into short pieces). A very long line is flushed early but the tail that could still start a hit stays buffered, and an endless run of key text is flushed as one marker with the straddling characters carried as already redacted (`scripts/agent/lib/lineRedactor.mjs`, with randomized tests). The policy diff that judges the model's patch looks at nested-repository entries too (`--ignore-submodules=none`).

**Residual risk, stated plainly.** Everything above is a tripwire and defense in depth against configuration or files left lying around. Code that already runs as your user in the Codespace can read the key from `/proc/<pid>/environ` of the running scripts (deleting a variable from a Node process does not clear that copy), edit these very scripts and hide the edit, or replace `node`. The real control is the **fresh-Codespace rule** in the reuse section. A stronger design (not built): run the key-holding code from a clean `git archive` of `origin/main` under a separate user or inside a container. The git helpers that run inside processes holding a key or token (archive, worktree, snapshot, index, image build, runtime test, cleanup) use the same hardened environment (`infra/agent/lib/gitEnv.mjs`), so neither `~/.gitconfig` filters nor askpass/editor/pager overrides can run. If `git fetch origin main` fails the scripts stop instead of trusting a stale `origin/main`. The scripts refuse to start if the shell has `NODE_OPTIONS`, `NODE_PATH`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `BASH_ENV`, `ENV`, `GIT_EXEC_PATH`, `GIT_SSH(_COMMAND)`, `GIT_DIR`, `GIT_CONFIG_*`, `GIT_TRACE*`, `GIT_SSL_*`, `SSL_CERT_*`, any `*_PROXY`, `GH_CONFIG_DIR`, `TAR_OPTIONS`, any `DOCKER_HOST` other than the local socket `unix:///var/run/docker.sock`, a non-default `DOCKER_CONTEXT`, or if `~/.docker/config.json` selects another context or sets proxies/plugins (the gateway's `docker run` sends the key to whatever daemon the CLI talks to), if `.git/config` sets anything that can run code or redirect credentials (`core.hooksPath`, `core.fsmonitor`, `core.sshCommand`, `credential.*`, `url.*`, `alias.*`, `include*`, `filter.*`, `remote.*.pushurl`, ...) or if `remote.origin.url` is not the **https** URL of this repository on GitHub (ssh would read `~/.ssh/config`), or if `.git/hooks` holds anything but `*.sample` files or a `.git/config.worktree` exists, if `.git/info/attributes` selects filters, if `.git/objects/info/alternates` is non-empty (with `core.alternateRefsCommand` it can run a command during `git fetch`), or if `.git` is not a plain directory, if `.git/modules` exists or the index holds a nested-repository (mode 160000) entry (a nested repository's own config and filters would run during `git status`, which therefore also runs with `--ignore-submodules=all`), if files are hidden from `git status` with `skip-worktree`/`assume-unchanged`, or if the index cannot be read (a failing git is never read as "clean"). `gh` is optional: if it is not installed, the branch is still pushed and the script prints the compare URL for you to open the draft PR in the browser (the devcontainer now installs it; an existing Codespace needs a rebuild for that). (If your terminal legitimately sets one of those variables, run `unset NAME` in that shell and start the script again; the refusal names each variable.)
2. `.devcontainer/devcontainer.json` has **no lifecycle commands**: nothing runs until you run it.
3. It first runs the **credential-free** sandbox validation on that machine with **no key in the environment**. It must be OVERALL PASS or the key is never used.
4. The key is removed from the process environment as soon as the script starts and passed explicitly to one place: the `docker run` that starts the **gateway container**. `git`, `docker rm`, `tar` and every other child get an allowlisted environment without it. The sandbox gets a placeholder; the gateway forwards only `POST /v1/messages`, refuses MCP / server tools / odd betas / non-Claude models, requires `max_tokens` <= 32,000, caps requests (120 for the run), total request volume (40 MB) and body size (4 MB), and exits on its own after at most **30 minutes**.
5. The paid child processes get a scrubbed environment: no `GITHUB_TOKEN`, no Codespaces tokens, no cloud or Supabase variables. No production credential exists in the codespace.
6. Hard limits: task budget <= 1.5 USD (pilot task: 1.50; if the model CLI's usage figure cannot be parsed, the whole budget is treated as spent and the run stops), request cap, token and volume caps, a 25-minute hard deadline for the whole run (containers and networks are removed on expiry), and, above all of these, the key's own monthly limit in the Anthropic console.
6b. Cleanup is verified: after the run every container and network is checked to be gone; if any remains the wrapper prints `CLEANUP FAILED`, exits non-zero and tells you to delete the codespace. Model-generated text is stripped of terminal control sequences before it is printed.
7. `hosted-run.mjs` is investigation only: no implement stage exists in it (implementation is the separate `hosted-implement.mjs`, below). Only the host-validated `investigation.md/json` are exported, after a secret scan, to `investigation-report/` (git-excluded).

## Owner setup (once, about 10 minutes, browser only)

1. **Merge the PR that adds this** (so `main` contains `.devcontainer/` and `scripts/agent/hosted-run.mjs`).
2. **Anthropic console**: you already made a dedicated key. Confirm it belongs to its own workspace with a monthly limit of about **$10**.
3. **GitHub, Settings (your profile) > Codespaces > Secrets > New secret**: name `ANTHROPIC_API_KEY`, paste the key, **Repository access: only `acts2man/facility-flow-desk`**. (Do **not** add it under the repository's Settings > Secrets > Actions.)
4. Same page, **Default idle timeout** 30 minutes and **Default retention** 1 day.
5. Open the repository on GitHub, branch **main**, **Code > Codespaces > Create codespace on main** (machine type: 2-core, 8 GB). Wait for it to open in the browser.
6. In its terminal run:
   ```bash
   node scripts/agent/hosted-run.mjs
   ```
   The first time it refuses and prints the commit it is on. Check that commit against the latest commit on `main` at https://github.com/acts2man/facility-flow-desk/commits/main, then run it again with the first 12 characters:
   ```bash
   node scripts/agent/hosted-run.mjs --confirm-sha <12 characters>
   ```
   It prints each step. Roughly 5-8 minutes for the build and sandbox validation, then the investigation.
7. When it finishes, open `investigation-report/investigation.md` in the editor and send it back (or paste it). Then **delete the codespace** (github.com/codespaces > ... > Delete), check spend in the Anthropic console, and rotate or delete the key when the pilot ends.

If anything fails, copy the lines starting with `FAIL`/`REFUSED` and send them; nothing paid has run unless step 2/2 appears.

## When an existing Codespace may be reused, and when a fresh one is required

The key is injected into every shell of the codespace, so the question is only whether anything in it could have been changed by code you did not review. The scripts verify what code can verify (`main` == `origin/main`, clean tree, root-owned executables, clean environment, `.git/config`, `.git/hooks`). They **cannot** see (or defend against) your shell startup files (`~/.bashrc`, `~/.profile`, aliases, shell functions), VS Code settings/extensions, `~/.gitconfig`, `~/.docker`, dotfiles, or a replaced `node` binary. Those run before the script does.

**Reuse is fine** (this is the normal workflow) when ALL of these hold:
1. The codespace was created **from `main`** (Code > Codespaces > Create codespace on main) and has only ever had `main` checked out.
2. In it you only ran the commands in this document (`git pull --ff-only` on `main`, the three `hosted-*.mjs` scripts, reading files). You did not run `npm install`/`npm test`/`npm run ...`, any other repository script, or code from a PR, an issue, a chat or an AI session; you did not edit dotfiles or install extensions or dev-container features.
3. No other person or tool has used its terminal.
4. Update `main` with hooks disabled, then check, before each session:
   ```bash
   git -c core.hooksPath=/dev/null fetch origin main
   git -c core.hooksPath=/dev/null checkout main
   git -c core.hooksPath=/dev/null pull --ff-only origin main
   git status --short                      # must print nothing
   type -a node docker git gh              # each must resolve ONLY to /usr/... or /usr/local/... (nvm's node under /usr/local/share/nvm is expected)
   alias; declare -F | head                # must show nothing you did not create
   env | grep -E '^(NODE_OPTIONS|LD_PRELOAD|BASH_ENV|GIT_)' || echo clean
   ```
   If `main` changed `.devcontainer/` (rarely), rebuild the codespace instead of pulling.

**A fresh Codespace (created on `main`) is REQUIRED** when any of these is true, or you are not sure:
* it was ever created from, or had checked out, a branch other than `main`, a pull request, a fork or a link someone sent;
* you ran `npm install`, `npm test`, `npm run`, `npx`, or any script or code other than the ones named above, in it;
* a script refused with "not in a trusted state", or `type -a`/`alias`/`env` above shows anything unexpected;
* the preflight reported a hook, a `.git/config` key or an environment variable, or `git status` shows any file;
* it has been shared, or you pasted a command from an untrusted source into it;
* a run printed `CLEANUP FAILED` (a gateway container may still hold the key): delete it and rotate the key.

Deleting a codespace and creating a new one on `main` takes about two minutes and costs nothing; when in doubt, do that.

## Hosted implementation and publication (second stage)

Two further scripts, deliberately separate. Nothing here merges or deploys, and the model never gets a GitHub credential or a way to publish.

| Script | Holds the model key? | Pushes / opens a PR? | What it does |
|---|---|---|---|
| `hosted-run.mjs` | yes (gateway only) | no | read-only investigation, exports `investigation-report/` |
| `hosted-implement.mjs` | yes (gateway only) | **no, never** | implementation + repair loop in the sandbox, then independent verification (no key) |
| `hosted-publish.mjs` | **no** (removed from its environment) | yes, **only after you type a token** | re-verifies, shows the file list, pushes `agent/<task-id>`, opens a **draft** PR with the Codespace's GitHub login |

**`hosted-implement.mjs`** (`--investigation <file> --confirm-sha <12 hex> [task] [--requests N]`), in order, each step gating the next:

1. The same preconditions as the investigation (Codespace, branch `main` == `origin/main`, clean tree, key present, `--confirm-sha`, task budget <= 1.5 USD / 20 min), plus: the task must require an investigation.
2. **The report is revalidated against this exact commit** (`scripts/agent/lib/revalidate.mjs`): schema version, status `ready`, same task and type, `source_sha` equal to the full current HEAD (if `main` moved, even by a docs commit, it is refused and the investigation must be re-run), the task may only *narrow* what the report supports, every required test is planned in the report, no secret-shaped content. The file must be `investigation-report/investigation.json` or inside `/tmp/care-hub-agent/`. A refused report is never repaired.
3. The credential-free runtime test on this machine (no key present); must be OVERALL PASS.
4. `run-agent.mjs` with the capped key: request cap, 25-minute hard deadline, 32k token cap, volume cap. The key reaches only the gateway container; the sandbox has the placeholder, no GitHub credential and no network except the gateway. Repair loop, protected paths, forbidden patterns and required tests are exactly those of V1: nothing is relaxed for this run.
5. Verification with **no key**: `publish.mjs` in dry-run mode. The patch is re-judged against policy from git objects and tested in fresh no-network containers (offline self-test, required tests actually ran, full tests, build; bugfix red/green).
6. Verified cleanup of containers and networks (`CLEANUP FAILED` banner otherwise). The run directory stays in `/tmp/care-hub-agent/<id>`.

`run-agent.mjs` and `investigate.mjs` themselves now also run this same trust preflight (inside a Codespace with a key), remove the key from `process.env`, applies safe default limits and (in a Codespace) the same trust checks as `investigate.mjs`, so using it directly is no weaker than using the wrapper.

**Interruption.** Every child of `hosted-implement.mjs` (runtime test, the paid `run-agent.mjs`, the verification) runs in its **own process group**. SIGINT, SIGTERM and SIGHUP kill all of those groups (the paid run and everything it spawned) **first**, then run the verified cleanup, then exit (130 for SIGINT, 143 otherwise); the 27-minute hard deadline kills the whole group the same way; and a `finally` kills any straggler before cleanup. If `hosted-implement` itself is killed with SIGKILL (nothing can catch that), the paid child holds an open pipe to it, sees the pipe close and runs the launcher's own SIGTERM cleanup (containers removed, key gone). `hosted-run.mjs` does the same for the investigation child. Steps that never hold the key (runtime test, verification) are supervised the same way, so a signal is never deferred behind a blocking call. A second Ctrl-C during cleanup is ignored by the handler, and cleanup (and its docker commands) run in their own session, so cleanup is not aborted half-way and a docker command that could not be asked counts as FAILED, never as "nothing remains"; cleanup re-checks once after a short delay for a container created at the moment a docker client was killed.

**`hosted-publish.mjs <run-dir> <task>`** needs an interactive terminal. It refuses unless `main` == `origin/main`, the tree is clean and `main` is still the commit the run was made on. It re-runs the independent verification and prints a **verified change summary** (task, base commit, verified tree, branch, every file with lines added/removed, the independent checks that passed, the exact `git diff` command, what publishing does not do) before it asks you to type `publish-<first 10 characters of the verified tree>`. Anything else pushes nothing.

**What the confirmation is and is not.** It stops *accidental or unattended* publishing: a piped or scripted run has no terminal and is refused, a pasted command cannot answer it, and nothing is pushed before the summary was shown. It is not a defense against malicious code already running in the Codespace: such code can allocate a pseudo-terminal, type the token (it is printed on screen) and already holds the Codespace's GitHub login. That is why the trust preflight, the clean `main` checkout and the reuse rules below matter more than the prompt. **Hooks never run during publication:** `git fetch`, `ls-remote`, `commit-tree` and `push` run with `core.hooksPath=/dev/null` and `core.fsmonitor=false` from the environment, and `git push --no-verify`; the PR is created with a hardened git environment and the fixed `PATH`. On confirmation it publishes the verified **tree object** as a single commit on `agent/<task-id>` (refusing if that branch exists) and opens a **draft** PR. Codespaces' GitHub token may not be allowed to open pull requests; if the push works but the PR step fails, the script prints the compare URL so you can open the draft in the browser.

### Safest exact sequence for the next live implementation test

1. Review and merge the PR that adds these scripts (on GitHub; nothing here merges it for you). **Do not reuse the earlier report**: `main` changed, so the old report (made for `eda98b04`) is correctly refused.
2. In the existing Codespace, only if it meets the reuse conditions above (otherwise create a new one **on main**):
   ```bash
   git -c core.hooksPath=/dev/null fetch origin main
   git -c core.hooksPath=/dev/null checkout main
   git -c core.hooksPath=/dev/null pull --ff-only origin main
   git status --short        # must print nothing (run the `type -a` / `alias` / `env` checks from the reuse section too)
   git log -1 --format=%H    # compare the first 12 characters with github.com/acts2man/facility-flow-desk/commits/main
   ```
3. Re-run the investigation on the new commit (about 5-8 minutes, small cost), then read `investigation-report/investigation.md`:
   ```bash
   node scripts/agent/hosted-run.mjs --confirm-sha <12 characters>
   ```
4. Only if the report says `ready` and you agree with the plan, run the implementation (budget at most 1.50 USD, 25 minutes):
   ```bash
   node scripts/agent/hosted-implement.mjs --investigation investigation-report/investigation.json --confirm-sha <12 characters>
   ```
5. If it ends with `VERIFIED`, review the change yourself before publishing: the run directory printed at the end holds `changes.patch` (in `out/`) and `pr-body.md`.
6. Separate decision, same Codespace:
   ```bash
   node scripts/agent/hosted-publish.mjs <run-dir printed above> docs/agent/tasks/transportation-rides-csv-export.task.json
   ```
   Read the file list, then type the token it asks for. Review the **draft** PR and its Netlify preview on GitHub; merging is your decision.
7. Afterwards: check spend in the Anthropic console, **delete the Codespace**, and revoke or rotate the key when testing ends.

If step 4 ends without `VERIFIED`, nothing is publishable; send the lines starting with `REFUSED`, `FAIL` or `diagnosis`. Not proven yet: the Claude CLI's Edit/Write tool use through the gateway, and whether a 2-core / 8 GB Codespace has memory for the full test run plus build inside the sandbox; both are first proven by this run.

### If an implementation attempt ends with a verification failure (first live run, 2026)

The first live implementation produced code that the policy accepted, then failed the full `npx vitest run` for reasons unrelated to the change: (1) infrastructure tests used the surrounding checkout as the "before the change" snapshot and objected to the files the task creates; (2) a test shelled out to `ps`, which the sandbox image does not have; (3) a test expected one refusal message but, in an image without docker, got the earlier "docker not found" trust failure; (4) the verification container's tree was not a git repository, which much of the repository's own suite needs; (5) the task's "never mention money fields" patterns also rejected the TEST that proves the fields are excluded. All five are fixed (see `src/lib/__tests__/agentV1/verifyTree.test.js`, which verifies the same stand-in implementation in a verification-shaped tree and checks that a genuinely failing test still fails). The money-field patterns now live in `forbidden_added_patterns_source_only` (source files only; the test may name the fields; data-layer, network and clock patterns still apply to tests). Because the task file changed, **the earlier investigation report is invalid for the new commit**: run `hosted-run.mjs` again on the merged `main` before `hosted-implement.mjs`.

## Not proven yet

Docker-in-docker behaves differently from the hosted CI runner; the validation step re-checks every boundary there and refuses to continue if any fails. A real model run through the gateway, the Claude CLI honouring `ANTHROPIC_BASE_URL`, and the sandbox memory fit are first proven by this run.

## If the model run fails: what the output tells you

`hosted-run.mjs` / `investigate.mjs` now print a `diagnosis` and a `gateway` block instead of an empty reason. Nothing in them is a prompt, response, header or key (everything is scrubbed and capped, and the host re-validates what the container reports).

| `diagnosis.category` | Meaning | First thing to check |
|---|---|---|
| `gateway-refused` | OUR gateway refused the request (tokens, tools, model, beta header, path) | `gateway.refused` shows which rule and how often. The first live failure was this: the CLI asked for `max_tokens` 128000, above the 32000 ceiling. Fixed by pinning the model and `CLAUDE_CODE_MAX_OUTPUT_TOKENS=16000`. |
| `gateway-limit` | request / volume / concurrency cap reached | raise nothing; the run was too chatty |
| `gateway-unreachable` | the CLI could not connect to the gateway | `gateway.listening` false or `forwarded` 0 |
| `gateway-upstream` | the gateway could not reach api.anthropic.com | codespace network / DNS |
| `auth` | the Anthropic API rejected the key | the Codespaces secret value, or the key was revoked |
| `account-limit` | credit / spend limit | Anthropic console |
| `provider-rate-limit`, `provider-unavailable`, `provider-rejected`, `model-not-found` | Anthropic-side responses | `gateway.upstream_status` shows the HTTP codes |
| `cli-usage`, `cli-config`, `cli-missing`, `cli-install` | the Claude CLI itself | flags / read-only state directory / not installed |
| `timeout`, `killed`, `budget-exceeded` | limits | deadline, memory limit, per-call budget |
| `unknown` | not recognised | send the `excerpt` |

The credential-free CI job (`sandbox isolation (real Docker)`) now also runs the real Claude CLI inside the sandbox against the real gateway code and a fake upstream (dummy key, no network): it would have caught the first failure, and it asserts that a refused request is reported as `gateway-refused`.

## If the investigation report is rejected (second live run)

The run reached Claude and the gateway worked, but all three reports failed validation. Causes (all in the prompt/validator contract, none a protection rule): the model was given a one-line field list with no rules, did not know the repository keeps tests under `src/**/__tests__/`, mistook `proposed_modifiable_tests` (EXISTING tests to edit) for "tests to add", never saw the owner's approved scope, and on each repair got only a bare error list with no task, schema or its own previous report (every call is a new conversation).

Now: the first prompt carries the full schema with types and limits, the rules, the owner's approved `allowed_paths` / `required_tests`, and a worked example that the tests validate against the real validator; the model can self-check for free with `node /opt/agent/tools/arch.mjs check-report`; every error is explained ("-> ..."); a repair prompt re-sends the task, the schema, the errors and the model's own previous report. Nothing about protection changed: protected files are reported (`needs_elevated_review`), never allowed, and the host re-validates every report itself. The per-attempt error lists are kept in the run's `repair-ledger.json`.
