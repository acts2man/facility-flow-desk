# Unified AI Support and Developer System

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

## Subscription compliance (why the session path is as it is)

Anthropic's policy, verified today in the Claude Code docs:

- A user may sign their own Claude subscription into the **unmodified** Claude Code binary.
- Anthropic does **not** permit a third-party product to offer claude.ai login for its users, route requests through subscription credentials for them, or collect/store/intermediate Claude.ai credentials or session tokens.
- Scheduled-task triggers (`POST /v1/claude_code/routines/<id>/fire`), GitHub Action with `CLAUDE_CODE_OAUTH_TOKEN`, and the `@claude` mention path are subscription-billed and documented for the user's own repo and schedule, but all three come with the same caveat: the credentials belong to the person who created them, not to their product's users. A written answer from Anthropic sales is required before any multi-user CRM product relies on them.

So the design here:

- The engineering session **runs inside the owner's own `claude` CLI on their own machine**, not inside the CRM. `scripts/agent/ticket-session.mjs` is a user-facing tool, not a server. It is launched by the owner and reads/writes the thread through Supabase.
- The scoped token the owner generates in `/ai-developer` authorises writing into their own `ai_developer_thread` rows only, through `ai_dev_session_*` functions whose bodies CHECK the token. **The token is NOT a Claude credential**; it is a per-owner, revocable, SHA-256-hashed credential to read a thread and post replies. It is deliberately a different table (`ai_developer_session_credential`) and a different set of functions from the existing Codespace worker credential.
- The database redacts personal identifiers before the session ever sees a ticket (regex-based mask for email, SSN, phone and long account-like numbers in `ai_developer_redact`), so what the session sees is already shaped for an external automation.
- The existing `/ai-developer` Codespace worker (ai_developer_job + `ai_dev_worker_*`) continues to run on API-key billing. It is **not deleted** by this change; the subscription path is additive.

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
| Ticket-linked thread + session credential migration | ✅ | ✅ 37 SQL proofs in CI | — needs merge to `main` so the Supabase deploy applies it | — |
| Revamped `ai-triage-ticket` function | ✅ | ✅ code review | — **needs manual deploy** (not in `supabase/config.toml`; §11 of CLAUDE.md: `main` only redeploys declared functions) | — |
| AiTriagePanel + EngineeringThreadPanel in the CRM | ✅ | ✅ build passes | — Netlify publishes on merge to `main` | — |
| Claude Code session worker (`ticket-session.mjs`) | ✅ | Prompt shape only | n/a (runs on the owner's Mac) | — needs a live run against a real thread |
| **Not supported by the subscription-based architecture** | | | | |
| Autonomous, CRM-triggered implementation across many users | — | — | — | — |
| Replacing the API-key Codespace worker | — | — | — | — |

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
