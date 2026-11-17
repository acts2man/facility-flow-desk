# Autonomous ticket assessment (Stage B)

A Help & Support ticket becomes engineering work **without an administrator translating it**. This document is the contract:
what is dispatched, what is refused, what the assessment contains, and what is deliberately left to a person.

## The problem it fixes

The legacy AI triage (`support_ticket.ai_diagnosis`) classified a ticket from its wording, with no knowledge of the code, and
had one bucket - `user_question` - for anything that read like a question. **TKT-01067**, "How to add new lead when they was
once a resident", was recorded as *"a how-to/process question with no specific case to diagnose"*. What actually happens is
that `guard_duplicate_person` (a BEFORE INSERT trigger on `lead`) **refuses the insert** for a returning resident unless
`duplicate_override_reason` is set - so there was no path for the employee to follow. A ticket must not be dismissed because
its author lacks technical vocabulary.

## The flow

```
support_ticket (open / in_progress)
   │   ai_dev_assess_candidates()        eligibility, the daily cap and the dedupe are decided in SQL
   ▼
ai-dev-assess (edge function, pg_cron 'ai-dev-assess-tickets', INACTIVE until the owner turns it on)
   │   ai_dev_assess_prepare()           creates ONE system-owned thread per ticket (source 'ticket_auto')
   │   assemble(kind='assess')           the same redaction and scanning path an administrator's assignment uses
   │   scanAssignment()                  FAIL CLOSED - a ticket that still looks personal is blocked, never sent
   │   ai_dev_assess_reserve()           single-flight per thread; the cap is enforced here too
   ▼
GitHub issue (mode=assess, label care-hub:approved)
   │   the owner's Claude Code scheduled task picks it up, runs the crm-assignment skill section 0a
   ▼
one comment: <!-- care-hub:assessment v1 ref=... --> + ```json care-hub-assessment block
   │   github-engineering-webhook → ai_dev_gh_apply_event
   ▼
ai_developer_assessment (one row per thread)  →  the engineering evidence for the ticket
```

## What makes this safe without an approval click

The administrator's hash-bound approval exists so that **no text leaves the CRM that a person has not read**. Here:

- the text is the ticket's **own words**, already redacted by `ai_developer_redact` in the database;
- it is scanned fail-closed (`scanAssignment`, including the resident-name check) **before** anything is reserved or created.
  A ticket that still looks like it carries personal or financial detail is recorded on the thread with **counts only** - never
  the values - and is never dispatched again until an administrator clears the block;
- nothing else is added to the issue, and the issue asks for a **read**: `mode=assess` changes no file, creates no branch and
  opens no pull request;
- `assess_enabled` is OFF by default, the daily cap is small (6), and the cron job is registered **inactive**. Two switches and
  a schedule have to be turned on deliberately.

## What the assessment must contain

`ai_dev_assess_problem()` refuses anything it cannot read, so these are hard requirements, not conventions:

| Field | Rule |
|---|---|
| `intent` | 10-600 characters: what the reporter is trying to achieve, in their terms. |
| `classification` | Exactly one of `bug`, `missing_feature`, `data_problem`, `configuration_problem`, `training_request`, `workflow_conflict`, `incomplete_requirements`, `needs_info`. |
| `recommendation` | One of `code_change`, `data_change`, `config_change`, `training_reply`, `needs_info`, `no_action`. |
| `acceptance_criteria` | At least one when the recommendation is `code_change`. |
| `questions` | At least one when the recommendation is `needs_info`. |
| `protected_area` | `true` when the work would touch billing, payroll, payments, access control, resident data, the database, CI or agent configuration. Sticky on the thread once set. |
| `cross_module_risks`, `requirements`, `regression_tests`, `modules`, `tables`, `evidence`, `summary`, `confidence` | Optional, capped, redacted on the way in. |

A classification the database does not know is **refused** - there is no silent mapping onto the old taxonomy. An unreadable
block is stored as text, routed nowhere, and announced in the thread for a person to read.

## What is still a person's decision

- Whether anything is built. An assessment is evidence, not an instruction: the administrator sends the implementation
  assignment (Stage C will automate only the unprotected, eligible case, and the release gate still decides what may merge).
- Everything in a protected area. `protected_area: true` sets `protected_review` on the thread, and a protected thread is
  never implemented by Claude Code.
- Clearing a block, and answering the reporter.

## Switching it on

1. The GitHub handoff must already be on (issuer and agent logins set) - `docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md`.
2. Deploy the dispatcher by hand (it is not declared in `supabase/config.toml`, so a merge does not deploy it):
   `supabase functions deploy ai-dev-assess --no-verify-jwt`, with secrets `CRON_TOKEN` (same value as the Vault secret
   `timesheet_cron_token`), `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY`.
3. In **AI Developer settings**, switch *Assess new support tickets automatically* on and set the daily cap.
4. Activate the schedule only when the first dispatch has been checked by hand:
   `select cron.alter_job((select jobid from cron.job where jobname = 'ai-dev-assess-tickets'), active := true);`
   A single pass can be run by hand first with a POST to the function (body `{"cron_token": "...", "limit": 1}`).

## Proof

- `bash scripts/verify-ai-developer-github-sql.sh` - the whole handoff including Stage B on a throwaway PostgreSQL cluster
  (169 PASS lines; the Stage B block covers the switch, the candidate rules, dedupe, the cap, every refusal of a malformed
  assessment, the protected sticky flag, the blocked-ticket path and the row-level-security scoping).
- `supabase/functions/_shared/__tests__/ticketAssessment.test.ts` - the issue contract and the dispatcher with fakes: the
  blocked path creates nothing, a GitHub error never duplicates an issue, the limit is honoured.
- `src/lib/__tests__/aiDeveloperAssessment.test.js` - the labels match the database exactly, and the legacy diagnosis is
  labelled rather than deleted.
