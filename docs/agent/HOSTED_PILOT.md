# Hosted pilot: first real investigation, no local Docker

## Why GitHub Actions alone is not enough on GitHub Free

On a Free **private** repository, environments cannot be restricted to a branch or require approval, and branches/rulesets cannot be protected. A repository (or "environment") secret can therefore be read by **any workflow file pushed to any branch**, including branches pushed by an AI session or opened as a PR. That breaks the rule "the key is never available to an unreviewed PR workflow". Pasting the key as a workflow input is worse (inputs are stored with the run). A trusted external secret store with OIDC would work but means a new cloud account and IAM setup. So we use **GitHub Codespaces**:

* A Codespaces **user secret** is delivered only to a codespace **you** create. It is not available to Actions, to pull-request workflows, or to AI sessions.
* A codespace is an ephemeral hosted Linux VM with Docker (docker-in-docker via `.devcontainer`), so the existing sandbox, self-tests and gateway are reused unchanged. No Docker on your PC.
* Included in the personal Free plan (120 core-hours/month; the default spending limit is $0, so it cannot bill you).

## READ THIS FIRST: where the key is available

A Codespaces **user secret** is injected into **every codespace of the repositories you authorised, on any branch**, as an environment variable of every shell, extension and lifecycle script in it. The code that runs is the code of the branch the codespace was created on (including its `.devcontainer`). Therefore:

* **Create the codespace only from `main`.** Never open one from a pull-request branch, another branch, or a `codespaces.new/.../tree/<branch>` link someone sends you. Code on another branch can read the key the moment the codespace starts, before any guard in this repository runs.
* The guards below protect against running the wrong commit by mistake; they cannot protect a codespace whose own startup code is untrusted.
* **The Anthropic workspace spending limit is the final financial safeguard.** The per-run limits below (request count, output tokens, request volume, task budget, deadline) shrink the damage of a runaway or malicious run, but only the monthly limit set in the Anthropic console is enforced by Anthropic itself. Keep it at about $10 for the pilot.

## What stops the key from meeting unreviewed code

1. `scripts/agent/hosted-run.mjs` refuses unless it is inside a Codespace, on `main`, `HEAD == origin/main`, with a clean tree (no modified or untracked files), the key is present, the task is within budget/time limits **and you pass `--confirm-sha <first 12 characters of the latest commit on main as shown on GitHub>`**. It prints the HEAD it found; compare it with https://github.com/acts2man/facility-flow-desk/commits/main (the merged, reviewed change) before confirming. No override flag. `scripts/agent/investigate.mjs` applies the same checks itself when run inside a Codespace, and in any run uses safe defaults (150 requests, 30 minutes) when no limits are given. Do **not** create a codespace on any other branch (the user secret is injected into every codespace for the repo).
2. `.devcontainer/devcontainer.json` has **no lifecycle commands**: nothing runs until you run it.
3. It first runs the **credential-free** sandbox validation on that machine with **no key in the environment**. It must be OVERALL PASS or the key is never used.
4. The key is removed from the process environment as soon as the script starts and passed explicitly to one place: the `docker run` that starts the **gateway container**. `git`, `docker rm`, `tar` and every other child get an allowlisted environment without it. The sandbox gets a placeholder; the gateway forwards only `POST /v1/messages`, refuses MCP / server tools / odd betas / non-Claude models, requires `max_tokens` <= 32,000, caps requests (120 for the run), total request volume (40 MB) and body size (4 MB), and exits on its own after at most **30 minutes**.
5. The paid child processes get a scrubbed environment: no `GITHUB_TOKEN`, no Codespaces tokens, no cloud or Supabase variables. No production credential exists in the codespace.
6. Hard limits: task budget <= 1.5 USD (pilot task: 1.00; if the model CLI's usage figure cannot be parsed, the whole budget is treated as spent and the run stops), request cap, token and volume caps, a 25-minute hard deadline for the whole run (containers and networks are removed on expiry), and, above all of these, the key's own monthly limit in the Anthropic console.
6b. Cleanup is verified: after the run every container and network is checked to be gone; if any remains the wrapper prints `CLEANUP FAILED`, exits non-zero and tells you to delete the codespace. Model-generated text is stripped of terminal control sequences before it is printed.
7. Investigation only: no implement stage exists in this wrapper. Only the host-validated `investigation.md/json` are exported, after a secret scan, to `investigation-report/` (git-excluded).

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
