# Acceptance record — what is proven, what is simulated, what is waiting

One table per claim, so nothing in this work has to be taken on trust. "Proven" means a command in this repository fails
if the claim stops being true. "Simulated" means it was exercised against a stand-in, not the real service. "Waiting"
means the code is here and switched off.

Run everything:

```bash
npx vitest run --exclude 'src/lib/__tests__/agentV1/**'
npm run build
node scripts/agent/arch-index.mjs --check
node scripts/agent/knowledge.mjs check --changed-since origin/main
node scripts/lint-migrations.mjs
bash scripts/verify-ai-developer-github-sql.sh      # needs a normal user, not root
```

## Stage A — the knowledge system

| Claim | Status | What checks it |
|---|---|---|
| The schema model folds all committed migrations, including statements inside `DO` blocks | Proven | `knowledgeSystem.test.js` (the real repository folds cleanly; cron jobs are found only via `DO` folding) |
| A `rename` carries a table's identity rather than looking like a new table | Proven | `knowledgeSystem.test.js` — `task` keeps its columns from `compliance_task` |
| The live baseline describes every live table either by captured columns or by a `CREATE TABLE` | Proven | `arch-index.mjs --check` |
| The baseline holds no rows, no function bodies and no cron command text | Proven | `db-baseline.mjs` refuses to write a file that trips the repository's secret scanner |
| An assumption or an open question is never served as fact | Proven | `knowledgeSystem.test.js` — `queryKnowledge` returns `facts` / `unverified` / `questions` separately |
| A record whose evidence moved stops being a fact | Proven | `checkFreshness`, and the record is listed under `unverified` |
| A change that stales a record fails CI until the record is re-read | Proven | `knowledge.mjs check --changed-since`, wired into the `care-hub tests` job; found and fixed a real bug in this very pull request |
| The numbers in CLAUDE.md (83 undescribed tables, 112 open policies, 43 crons, 414 dynamic statements) | Proven | recomputable from the committed baseline; the commands are in `KNOWLEDGE_SYSTEM.md` |

## Stage B — autonomous ticket assessment

| Claim | Status | What checks it |
|---|---|---|
| An assessment changes no file, opens no branch and no pull request | Proven | `ticketAssessment.test.ts` — the issue body asks for an assessment and says no file may change |
| The eight classifications are enforced, with no silent mapping onto the old taxonomy | Proven | SQL suite — an invented classification is refused |
| A `code_change` with no acceptance criterion, or no evidence, is refused | Proven | SQL suite |
| A ticket whose redacted text still looks personal is recorded with counts only and never sent | Proven | SQL suite + `ticketAssessment.test.ts` |
| The legacy `ai_diagnosis` is kept and labelled, never rewritten | Proven | `aiDeveloperAssessment.test.js` + the `/support` superseded banner |
| The dispatcher refuses to run without a `CRON_TOKEN` | Proven | `ai-dev-assess/index.ts` returns `server_misconfigured_no_cron_token`; covered by test |
| A real ticket reaches GitHub and comes back as a recorded assessment | **Waiting** | `assess_enabled` is off, `ai-dev-assess` is not deployed, cron `ai-dev-assess-tickets` is inactive |

## Stage C — eligible assessments become the work

| Claim | Status | What checks it |
|---|---|---|
| Eligibility is decided in SQL and re-checked at prepare time | Proven | SQL suite — `prepare` refuses what `candidates` would not return |
| Protected work is never implemented automatically, with every switch on | Proven | `03_acceptance.sql` — candidates, prepare and reserve all refuse; `protected_review` refuses on its own |
| One implementation per thread, ever; a daily cap stops the dispatcher | Proven | SQL suite + `03_acceptance.sql` |
| The assessment reaches the issue verbatim and is not re-scoped | Proven | `autoImplement.test.ts` |
| The release tick is set in SQL only, and the dispatcher cannot grant it | Proven | `autoImplement.test.ts` + `aiDeveloperAcceptance.test.js` |
| A pull request is opened as a draft, which cannot merge | Proven (by GitHub) | the issue body and the skill require a draft; GitHub enforces that a draft cannot merge |
| Progress mirrors to the ticket as internal notes, and never counts as the first response | Proven | SQL suite — `stamp_first_response` ignores internal notes |
| Exactly one public reply ever reaches the reporter | Proven | SQL suite — however many status lines follow |
| A real assessment becomes a real pull request | **Waiting** | `implement_enabled` off; the same undeployed function and inactive cron as Stage B |

## Stage D — the acceptance cases

| Claim | Status | What checks it |
|---|---|---|
| TKT-01067 is engineering work, not a how-to question | Proven | [`tkt-01067-assessment.json`](tkt-01067-assessment.json), validated by the real `ai_dev_assess_problem()` |
| The investigation's findings are real (the guard, the single false-statement route, the reactivation gate) | Proven | `aiDeveloperAcceptance.test.js` reads the migration, the panel and the predicate |
| The fix works and is covered | Proven | 6 new tests in `duplicateCheck.test.js` |
| The fix touched only unprotected files, and the protected residue is written down | Proven | `aiDeveloperAcceptance.test.js` |
| A protected billing change may be investigated but not implemented or released | Proven | `03_acceptance.sql` + `aiDeveloperAcceptance.test.js` |

## What is honestly NOT proven

- **Nothing in Stages B or C has run against the live database or the real GitHub.** Every switch is off, the cron job is
  registered inactive, and `ai-dev-assess` is not in `supabase/config.toml`, so no merge deploys it.
- **The Netlify deploy signal names on `main` are unobserved**, so the release gate's post-merge deployment check is
  unverified in production. Recorded in the knowledge store as an open question, not as a fact.
- **The TKT-01067 assessment was produced by this session, not by a cloud run of the agent.** The investigation is real and
  the assessment passes the same validator a cloud run's would, but the end-to-end path — ticket → issue → agent →
  assessment recorded by the webhook — has not been exercised live.
- **`med_import_batch`, `med_import_line` and `schedule_import_raw`** exist in migrations but not in live, and nobody has
  explained why. Open question, not a fact. (`--db-drift` lists a fourth repo-only table, `ai_developer_assessment`: that
  one is this pull request's own, and it is repo-only until this branch merges and the Supabase integration applies the
  migration. Re-run the drift check after the merge and it should drop to three.)
- The permissive-RLS and `SECURITY DEFINER` findings are **recorded only**, in
  [`../SECURITY_REVIEW_BACKLOG.md`](../SECURITY_REVIEW_BACKLOG.md). Nothing was changed.
