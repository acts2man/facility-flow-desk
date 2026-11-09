# Anthropic terms: what is documented, what is not, and the question to send

Checked 2026-11-09 against the live pages. **Authorization for this exact workflow is NOT confirmed. Do not enable the CRM switch until Anthropic answers in writing.** Everything up to that point (GitHub App, secrets, functions, the task created but with the CRM switch off) can be set up.

## What the documentation says (https://code.claude.com/docs/en/routines, "scheduled tasks (formerly routines)", research preview)
* Supported: a GitHub trigger on **Issue** events (opened, edited, closed, reopened, labeled, assigned, …), one action or all. Needs the Claude GitHub App on the repository. Each event starts an independent session.
* **Filters are documented for pull-request events only.** None are documented for issue events, so the prompt does its own checks and exits.
* Runs "draw down subscription usage the same way interactive sessions do"; available on Pro, Max, Ultra, Team, Enterprise. GitHub events have per-task and per-account hourly caps (**number not published**); events beyond the cap are **dropped**. If usage credits are off and the window is spent, runs are rejected.
* Runs act as **you**: "Commits and pull requests carry your GitHub user." Pushes go to `claude/`-prefixed branches. All your connected connectors are **included by default**.
* "Behavior, limits, and the API surface may change" (research preview).

## What it does not say
* Nothing about events created by a bot or another system (here: the CRM's GitHub App opening an issue), nor about loop prevention.
* The page links no terms or usage policy.

## Terms that may apply (not specific to routines)
* Consumer Terms (effective Oct 8, 2025), you may not access the Services "through automated or non-human means, whether through a bot, script, or otherwise" except via an API key "or where we otherwise explicitly permit it". Routines are an explicit product feature, but the documentation does not say that *third-party-originated* triggers are within it.
* No credential sharing: "You may not share your Account login information, API key, or Account credentials with anyone else." This design shares **none**: the CRM holds only a GitHub App key; Claude Code runs inside your own account.
* Usage Policy page (shows effective date Nov 12, 2026): prohibits reselling or proxying access to Claude "including services that route requests through consumer subscriptions". Here only your own engineering tickets are processed, for your own organisation, but a support-ticket-driven pipeline is the kind of thing worth confirming.
* If your claude.ai plan is Team or Enterprise, Commercial Terms may govern instead of the Consumer Terms; confirm which applies to the account that owns the task.

## The question to send (support@anthropic.com or the in-product support chat, from the account that will own the task)

> Subject: Is a GitHub-triggered Claude Code scheduled task started by a bot-created issue permitted on my plan?
>
> I own a Claude [Pro/Max/Team/Enterprise] subscription (account email: [your account email]). I plan to create one Claude Code scheduled task (https://code.claude.com/docs/en/routines) in my own account, on a private GitHub repository I own, with a GitHub trigger on `issues.opened`, no connectors, no API trigger/token, and a custom network allow-list. The issues that will start it are created by my own GitHub App (a bot account), automatically, after I approve an engineering ticket in my own business software; roughly [N] per week. The task only reads the repository, comments on the issue, and opens draft pull requests on `claude/` branches that I review myself; it never merges or deploys. No Anthropic credential or my account login is stored in or sent to my software.
>
> 1. Is a scheduled-task run started by a GitHub event that was itself created by an automated bot account (my GitHub App) within the documented feature and my plan's terms, or does "automated or non-human means" (Consumer Terms §3.7) rule it out?
> 2. Does the Usage Policy language about services that "route requests through consumer subscriptions" apply to a pipeline where my own business software only opens GitHub issues, and the run happens inside my own Claude account?
> 3. Is there a published per-account or per-task cap for GitHub-triggered runs, and what happens to events over the cap (the docs say they are dropped)?
> 4. Is there any supported way to filter issue-triggered runs by label or author, so unrelated issues do not start a session?
> 5. If this workflow is not permitted on my plan, which plan or product (for example an API-key-based Claude Code GitHub Action) does Anthropic recommend?
>
> Please reply in writing so I can keep it with my records.

Record the answer and date in this file before enabling the switch.
