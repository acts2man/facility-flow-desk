# Unified AI Support and Developer System

> **Update 2026-11-09 - supersedes the "no autonomous subscription path" conclusion below.** Anthropic's documented Claude Code scheduled tasks (routines) can start from a GitHub issue event on the owner's subscription. The CRM now hands approved, redacted assignments to GitHub as issues and reflects verified GitHub facts back into the thread. Setup, boundaries and **unresolved terms questions**: [`CLAUDE_CODE_SCHEDULED_TASK.md`](CLAUDE_CODE_SCHEDULED_TASK.md). API usage inventory: [`ANTHROPIC_API_AUDIT.md`](ANTHROPIC_API_AUDIT.md). The live support chat is still API-backed unless `AI_TRIAGE_MODE=deterministic` is set. The copy-paste flow below remains as a manual fallback.


_Status (2026-11-06):_ **draft architecture + stages 1-3 built and tested; not yet verified end to end through a live Claude Code session.** The existing `/ai-developer` Codespace worker (ai_developer_job, API-key billing) is **still live and untouched**; the subscription path below runs alongside it until the full workflow has been proved. See the Replacement checklist at the end.

## Why this exists

Support tickets and engineering work used to live in two places that did not talk to each other. The AI Developer could be given any free-text task, which is how **TKT-01061** ("the cash-not-deposited checkbox exists for invoice payments but not for PNI") was sent on a tour of Dashboard alert controls instead of the PNI payment form. The AI-triage function then produced a diagnosis from a prompt that gave the model no idea what module the ticket belonged to and no stored taxonomy for classifying bugs, missing features, data problems, configuration problems and user questions distinctly.

The unified system replaces the free-text intake with:

1. **A deterministic classification layer** (`supabase/functions/_shared/triageClassification.ts`): taxonomy of classifications, a CRM module registry (billing/invoicing, payroll/1099, access, communications, dashboard, residents, facilities, tasks, reports, pipeline, support), and a ranker that chooses a module from the ticket's own category, wording and page. The module is **never taken from the model** — the module is identified by rules and handed to the model, which may then add detail. A module whose files are protected under `infra/agent/lib/policy.mjs` is flagged `protectedReview`, and a plan touching one can never be auto-implemented.
2. **A revamped AI triage function** (`supabase/functions/ai-triage-ticket`) that
   - identifies the module deterministically before any model call,
   - refuses to spend money on an ambiguous report with no conversation (zero-cost `needs_clarification` with questions),
   - asks the model for the full engineering verdict (classification, clarifying questions, engineering summary, independent check against any prior diagnosis),
   - and re-derives the module and `protected_review` flag from the ticket text once the model has answered (the model's own module guess is never trusted).
3. **A ticket-linked engineering thread** (`public.ai_developer_thread` + `ai_developer_message`, 1:1 with `support_ticket`): a persistent chat between the owner and the AI Developer, visible in `TicketDetail.jsx` to admins, with hash-bound plan approval and a mandatory protected-review acknowledgement before any plan touching money / payroll / access can be approved.
4. **A Claude Code session worker** (`scripts/agent/ticket-session.mjs`) the owner runs inside their own `claude` CLI. The worker polls a thread, writes a prompt, and accepts the Claude Code reply back as a message, question, plan or finding. The CRM never sees the owner's Anthropic OAuth token (see "Subscription compliance" below).

## Security: what the protected-review acknowledgement does, and what it does NOT do

The acknowledgement in `EngineeringThreadPanel` is **administrative**, not a technical authorization. Ticking it means "I have read this plan, I understand it discusses billing / payroll / access code, and I take responsibility for reviewing the resulting pull request." It does **not** change any file's protection:

1. `infra/agent/lib/policy.mjs` still refuses every protected path when the **Codespace worker** (`ai_developer_job`, API-key billing) tries to touch it. The acknowledgement cannot be reached from that worker; the two credentials (`ai_developer_worker_credential` and `ai_developer_session_credential`) are different tables, and the Codespace worker's state machine never reads from `ai_developer_thread`.
2. When the **owner's own Claude Code session** carries out an approved plan, the policy file does not run inside that session — the session is a general-purpose IDE. The real safeguards are: human-written code, a pull request manually opened on `agent/*` or a feature branch, **manual merge by the owner**, and all the database-layer protections (RLS, SECURITY DEFINER with role checks, migration gate) that already exist regardless of who wrote the code.
3. `ai_dev_session_set_pr` only accepts a URL matching `^https://github\.com/acts2man/facility-flow-desk/pull/[0-9]{1,7}$`; no other repository and no non-PR URL can be recorded.
4. Supabase migrations continue to reach production **only by merging a file to `main`** (CLAUDE.md §0A). The AI Developer path does not bypass this.
5. The `ai-triage-ticket` function's deterministic classifier re-derives the module and the `protected_review` flag from the ticket text; the model's own guess is thrown away. Once set, `protected_review` on a thread is sticky (trigger `ai_developer_thread_protected_sticky`); it cannot be flipped back to false by anyone.
6. The session worker's prompt explicitly names the protected path prefixes (`billing/`, `payment/`, `payout/`, `payroll/`, `1099`, `permissions.js`, `threadAccess.js`, `migration`, `supabase/functions`, `infra/`, `scripts/`) and tells Claude Code never to propose edits to them.

What the acknowledgement does enable: the thread can transition from `plan_proposed` to `plan_approved`, which lets the session worker record a PR URL for the owner's own PR. That URL carries no implicit approval — merging is a separate, manual step on GitHub.

## Subscription compliance (what IS and what is NOT verified permitted)

Verified in the current Claude Code docs and compliance page:

- A user may sign their own Claude subscription into the **unmodified** Claude Code binary.
- Anthropic does **not** permit a third-party product to offer claude.ai login for its users, route requests through subscription credentials for them, or collect/store/intermediate Claude.ai credentials or session tokens.
- The compliance text explicitly says the restrictions "do not prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription".

What is explicitly **permitted** by that exception, as this system uses it:

- The owner reading the prompt printed by `ticket-session.mjs` in a terminal and pasting it into their own `claude` session (copy / paste; a human is in the loop).
- The owner, from inside a running `claude` session, asking Claude Code to `node scripts/agent/ticket-session.mjs` once and to read the printed prompt as ordinary bash-tool output. One tool call per tick. A human is in the loop because they asked for that tick.

What is **NOT verified permitted** and is therefore not supported by this design:

- Running `ticket-session.mjs` as an unattended daemon that posts replies on its own (hence **no `--watch` flag**).
- Having `ticket-session.mjs` shell out to `claude -p` and feed its output back, which would be "CRM-integrated automation of the CLI" — different from "ordinary use". A written answer from Anthropic sales is required before anyone does that.
- Any multi-user CRM path that holds or routes other users' Anthropic tokens. That is prohibited.

Design consequences:

- The engineering session **runs inside the owner's own `claude` CLI on their own machine**, not inside the CRM. `scripts/agent/ticket-session.mjs` is a user-facing one-shot tool, not a server, and it has no CLI-invocation of `claude`.
- The scoped token the owner generates in `/ai-developer` authorises writing into their own `ai_developer_thread` rows only, through `ai_dev_session_*` functions whose bodies CHECK the token. **The token is NOT a Claude credential**; it is a per-owner, revocable, SHA-256-hashed credential to read a thread and post replies. It is a different table (`ai_developer_session_credential`) and a different set of functions from the existing Codespace worker credential.
- The database redacts personal identifiers before the session ever sees a ticket (regex-based mask for email, SSN, phone and long account-like numbers in `ai_developer_redact`).
- The existing `/ai-developer` Codespace worker (`ai_developer_job` + `ai_dev_worker_*`) continues to run on API-key billing. It is **not deleted** by this change; the subscription path is additive.

## What was built (stage by stage)

Stage 1 — classification + thread schema (committed `1f81d89f`):

- `supabase/functions/_shared/triageClassification.ts` (pure, no network) + its tests, pinned to the TKT-01061 wording.
- `src/lib/__tests__/ticketModuleRegistry.test.js` checks every registered file exists and every protected file flips `protectedReview`.
- Migration `20261106040000_ai_developer_ticket_threads.sql` adds `ai_developer_thread`, `ai_developer_message`, `ai_developer_session_credential`, the `ai_developer_*` owner functions, `ai_dev_session_*` worker functions, redaction and context readers. All reviewed, grants revoked from public/anon/authenticated, executions granted narrowly.
- `scripts/verify-ai-developer-threads-sql.sh` runs 37 PASS checks on a throwaway PostgreSQL cluster, wired into `.github/workflows/verify-migrations.yml`.

Stage 2 — triage revamp + UI (committed `6f328f7e`):

- `ai-triage-ticket` prompt rewritten: taxonomy, module context, prior-diagnosis independent check.
- Pre-flight: a ticket with no identifiable module and no conversation returns a zero-cost `needs_clarification` with questions.
- `AiTriagePanel.jsx` renders classification, module, protected-review badge, clarifying questions, engineering summary and the independent check.
- `EngineeringThreadPanel.jsx`: open-thread button, persistent message list, plan/question/finding/message badges, hash-bound plan approval with a mandatory protected-review acknowledgement.

Stage 3 — Claude Code session worker + this doc (committing now):

- `scripts/agent/ticket-session.mjs`: polls `ai_dev_session_threads`, prints a prompt, posts the reply (one of message/question/plan/finding). Never sees a Claude credential.

## Delivery status

| Piece | Built | Tested | Deployed | Verified end-to-end |
|---|---|---|---|---|
| Classification taxonomy, module registry, TKT-01061 regression | ✅ | ✅ 13 vitest checks | n/a (pure) | n/a |
| Ticket-linked thread + session credential migration | ✅ | ✅ 37 PASS SQL proofs in CI; 9-step end-to-end rollback script | — needs merge to `main` so the Supabase integration applies it | — |
| Revamped `ai-triage-ticket` function | ✅ | ✅ unit tests of the classifier | — **needs a manual deploy** (not in `supabase/config.toml`; §11 of CLAUDE.md says `main` only redeploys declared functions) | — |
| `AiTriagePanel` + `EngineeringThreadPanel` in `/support/*` | ✅ | ✅ 5,765 tests pass; production build passes | — Netlify publishes on merge to `main` | — |
| "Connect Claude Code session" UI in `/ai-developer` | ✅ | ✅ build passes | — Netlify publishes on merge to `main` | — |
| `scripts/agent/ticket-session.mjs` | ✅ | ✅ prompt shape unit test; interactive-only (no `--watch`, no CLI shell-out) | n/a (runs on the owner's own machine) | — needs one live run against a real thread |
| **Not supported by the subscription-based architecture** | | | | |
| Autonomous, CRM-triggered implementation across many users | — | — | — | — |
| Replacing the API-key Codespace worker | — | — | — | — |

## Deployment checklist (every step is manual; nothing deploys on its own)

**On merging PR #1014 to `main`:**

1. **Supabase migration `20261106040000_ai_developer_ticket_threads.sql` applies** (the Supabase GitHub integration, see CLAUDE.md §0A). Verify afterwards with `select to_regclass('public.ai_developer_thread')`; it must return the OID.
2. **Netlify publishes the frontend** including the new Triage fields, the Engineering Thread panel, and the "Connect Claude Code session" card in `/ai-developer`.

**Separately — manual deploys:**

3. **`ai-triage-ticket` edge function.** The function is not declared in `supabase/config.toml`, so the merge does not redeploy it. Deploy by hand (`supabase functions deploy ai-triage-ticket --no-verify-jwt` if that's its current setting, or the MCP / dashboard). Required before any new ticket uses the revamped classifier.

**Before relying on the Claude Code session path:**

4. In `/ai-developer`, click **Connect Claude Code session** and store the token as `AI_DEV_SESSION_TOKEN` in the owner's shell.
5. Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in that same shell.
6. On a real ticket, open the engineering thread, then run `node scripts/agent/ticket-session.mjs`. Paste the prompt into `claude`, paste the JSON reply back on stdin, Ctrl-D. Verify the message shows up in the thread.
7. Only after that end-to-end run succeeds is this system ready to replace any part of the existing `/ai-developer` Codespace worker.

**What this PR does NOT do:**

- It does not merge itself. It does not deploy.
- It does not remove the API-key Codespace worker.
- It does not change any existing table, column, function, policy, role or permission outside the new `ai_developer_*` namespace. The migration only adds objects, with the single exception of a nullable `support_ticket.id` foreign key on `ai_developer_thread.ticket_id` (which does not alter `support_ticket`).

## Replacement checklist (what finishing the job looks like)

1. Deploy `ai-triage-ticket` by hand to Supabase. Verify a new ticket produces the engineering verdict and TKT-01061-shaped reports classify as `missing_feature` on `billing_invoicing` with `protected_review = true`.
2. Merge this PR so `20261106040000_ai_developer_ticket_threads.sql` is applied through the normal Supabase deploy and the two new UI panels go live.
3. In `/ai-developer`, add a "Connect Claude Code session" button that calls `ai_developer_register_session(token_sha256, label)` with a freshly generated token (same pattern as the existing worker credential). This UI piece is **not yet built**; it is the gating control for the session worker. (PR 2.)
4. Run `scripts/agent/ticket-session.mjs` inside the owner's local `claude` session against a test ticket. Confirm the thread advances through `discussing → plan_proposed → plan_approved`, that an approval is bound to the plan's SHA-256, and that a revised plan invalidates the approval.
5. Once (3) and (4) have been verified in production for one real ticket, decide whether to shut off the API-key Codespace worker. **Do not remove it before that point.**

## What the system will not do

- Merge or deploy anything. Every path ends at a draft pull request a human reviews on GitHub.
- Change billing, payroll, access control or migrations without an explicit protected-review acknowledgement, and even then only through a reviewed PR.
- Hold or route a user's Anthropic subscription credentials. If multi-user subscription-billed automation becomes a requirement, Anthropic sales is the required next step.
