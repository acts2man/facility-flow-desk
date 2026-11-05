# Hosted pilot: first real investigation, no local Docker

## Why GitHub Actions alone is not enough on GitHub Free

On a Free **private** repository, environments cannot be restricted to a branch or require approval, and branches/rulesets cannot be protected. A repository (or "environment") secret can therefore be read by **any workflow file pushed to any branch**, including branches pushed by an AI session or opened as a PR. That breaks the rule "the key is never available to an unreviewed PR workflow". Pasting the key as a workflow input is worse (inputs are stored with the run). A trusted external secret store with OIDC would work but means a new cloud account and IAM setup. So we use **GitHub Codespaces**:

* A Codespaces **user secret** is delivered only to a codespace **you** create. It is not available to Actions, to pull-request workflows, or to AI sessions.
* A codespace is an ephemeral hosted Linux VM with Docker (docker-in-docker via `.devcontainer`), so the existing sandbox, self-tests and gateway are reused unchanged. No Docker on your PC.
* Included in the personal Free plan (120 core-hours/month; the default spending limit is $0, so it cannot bill you).

## What stops the key from meeting unreviewed code

1. `scripts/agent/hosted-run.mjs` refuses unless it is inside a Codespace, on `main`, `HEAD == origin/main`, with a clean tree (no modified or untracked files), the key is present, and the task is within budget/time limits. No override flag. Do **not** create a codespace on any other branch (the user secret is injected into every codespace for the repo).
2. `.devcontainer/devcontainer.json` has **no lifecycle commands**: nothing runs until you run it.
3. It first runs the **credential-free** sandbox validation on that machine with **no key in the environment**. It must be OVERALL PASS or the key is never used.
4. The key reaches only the launcher, which hands it only to the **gateway container**. The sandbox gets a placeholder; the gateway forwards only `POST /v1/messages`, refuses MCP / server tools / odd betas / non-Claude models, caps requests (default 120 for the run) and exits on its own.
5. The paid child processes get a scrubbed environment: no `GITHUB_TOKEN`, no Codespaces tokens, no cloud or Supabase variables. No production credential exists in the codespace.
6. Hard limits: task budget <= 1.5 USD (pilot task: 1.00), request cap, 25-minute hard deadline for the whole run (containers and networks are removed on expiry), plus the key's own monthly limit in the Anthropic console.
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
   It prints each step. Roughly 5-8 minutes for the build and sandbox validation, then the investigation.
7. When it finishes, open `investigation-report/investigation.md` in the editor and send it back (or paste it). Then **delete the codespace** (github.com/codespaces > ... > Delete), check spend in the Anthropic console, and rotate or delete the key when the pilot ends.

If anything fails, copy the lines starting with `FAIL`/`REFUSED` and send them; nothing paid has run unless step 2/2 appears.

## Not proven yet

Docker-in-docker behaves differently from the hosted CI runner; the validation step re-checks every boundary there and refuses to continue if any fails. A real model run through the gateway, the Claude CLI honouring `ANTHROPIC_BASE_URL`, and the sandbox memory fit are first proven by this run.
