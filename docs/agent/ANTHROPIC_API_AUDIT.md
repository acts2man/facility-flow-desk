# Anthropic API usage audit (2026-11-09)

Found by searching the repository for `api.anthropic.com`, `ANTHROPIC_API_KEY` and `@anthropic-ai`. **Nothing was disabled, deployed or changed in production by this audit.** Costs are not estimated here: the repository holds no billing data.

| # | Consumer | Where | Billing | Status after this change |
|---|---|---|---|---|
| 1 | Support ticket AI triage | `supabase/functions/ai-triage-ticket` (model loop, read-only SQL tool), invoked from `AiTriagePanel.jsx` via `supportApi.js` | **Anthropic API key** (`ANTHROPIC_API_KEY`), pay per token | **Unchanged by default.** New opt-in `AI_TRIAGE_MODE=deterministic` skips the model entirely (module, protected flag, clarifying question only). The live chat is **not** subscription-backed and must not be described as such. |
| 2 | Resident medication-list reading | `supabase/functions/analyze-med-list` (`claude-sonnet-4-6`) | API key | Unchanged. Reads images of resident documents, so it cannot move to a GitHub-issue workflow (no resident data may leave the CRM). |
| 3 | Receipt reading | `supabase/functions/analyze-receipt` (`claude-sonnet-4-6`) | API key | Unchanged. Same reason (financial documents). |
| 4 | Codespaces worker / hosted pilot | `scripts/agent/crm-worker.mjs`, `hosted-*.mjs`, `infra/agent`, `.devcontainer` | API key in Codespaces secrets | Unchanged and unused by the new path. It remains the only route that implements changes without the scheduled task; do not enable both for the same ticket. |
| 5 | Copy-paste ticket session | `scripts/agent/ticket-session.mjs` | Subscription (a person runs Claude Code) | Unchanged; manual fallback. |
| 6 | **New:** Claude Code scheduled task | `docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md` | Owner's Claude subscription, on Anthropic's cloud; **no credential in the CRM** | New, off until the owner configures it and turns the CRM switch on. |

## What replaced what
* First-pass module identification and the "ask before investigating" decision were already deterministic (`triageClassification.ts`); `deterministicDiagnosis()` now makes the whole first pass available without a model.
* Engineering investigation of an approved ticket is done by the scheduled task, not by the API.
* The live support chat (reporter-facing triage) keeps using the API **unless the owner sets `AI_TRIAGE_MODE=deterministic`** as a function secret and (re)deploys the function. That is a manual step; merging deploys nothing because the function is not in `supabase/config.toml`.

## To stop API spend (OWNER)
1. Supabase → Edge Functions → Secrets: add `AI_TRIAGE_MODE=deterministic` after deploying the updated `ai-triage-ticket`; or remove `ANTHROPIC_API_KEY` to disable triage, med-list and receipt reading entirely (they then return an error).
2. Remove `ANTHROPIC_API_KEY` from Codespaces secrets if the hosted pilot is retired.
3. Set a monthly spend limit on the Anthropic workspace that owns the key.
