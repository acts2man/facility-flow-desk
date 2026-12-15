---
name: crm-assignment
description: Procedure for handling one approved CRM engineering assignment from a GitHub issue created by the CRM's GitHub App - validate, accept, investigate, report findings, and for unprotected work carry the whole cycle (implement, test, repair, draft PR, result) in one run; ask only for essential information or a genuine blocker; protected work is plan-only except for the discharge-comment reviewed draft scope in the routine. Use whenever a care-hub issue is assigned.
---

# Handling a CRM engineering assignment

The scheduled task's prompt contains the gate (is this issue really for me?) and the hard rules. This skill is the working procedure after the gate passes. The comment formats below are machine-read by the CRM: reproduce the first line exactly.

## 0. The contract
* `mode=autonomous` (unprotected): the administrator approved the assignment when sending it. **That is the only approval.** You own the whole cycle in this one run: investigate, decide, implement, test, repair, open a draft PR, report. Do not ask for plan approval; do not stop at a plan.
* `mode=initial|followup` with `protected=1`: plan only for `blocked`-tier work, except the verified discharge-comment reviewed draft defined in the routine. `review`-tier files are implemented, not planned. `mode=implement`: implement the recorded assessment or verify and follow the approved plan.
* You interrupt the administrator only for: essential missing information, protected or sensitive work, a genuine blocker, or the finished draft PR (which a person reviews). Ordinary engineering choices (which file, which helper, test structure, naming) are yours.

## 0a. `mode=assess` (the CRM dispatched this by itself)
An assessment is a READ: change no file, create no branch, open no pull request. The issue says what to answer and the exact block to post. What matters:
* **Judge the request by what the system does, not by how the reporter wrote it.** A ticket that reads like "how do I ..." is a `training_request` ONLY if you found the working path and can name it. If a guard, a permission, a missing field or a contradiction blocks it, it is a `workflow_conflict` or a `missing_feature` - say which, and point at the code.
* **Research the records before you ask anyone anything.** The issue carries a `LIVE CRM DATA` block: the CRM itself read the records of the residents the ticket names (status, move-in, assignments, every billing profile with its billing fields, every invoice including voided and hand-made ones, and the latest billing log) at dispatch. Treat it as fact. Combine it with the code to reach a conclusion: work out which branch of the code those values take (for example which guard returned early) and say so. **Never put a question to the reporter about what a record holds** - a field value, whether an invoice exists, how or by whom a record was made, a date. If a record you need is not in the block, name the exact read under `evidence` as `NEEDS LIVE READ: <table and columns>` and give your best-supported conclusion anyway. `questions` are only for what no record can answer: what the person intended, what they saw on screen, what outcome they want.
* **Check the database, not just the client.** `node scripts/agent/knowledge.mjs query --text "<terms>"` first, then `ARCH_ROOT="$PWD" ARCH_DB_INDEX=/tmp/db.json node infra/agent/tools/arch.mjs db <table> | fn <name> | users <table>`. Most tables have no CREATE TABLE in the repository and 112 policies are open to any authenticated caller, so never infer a column, a constraint or an access rule from client code.
* **Requirements and acceptance criteria must be usable by a later run** that will not have read the ticket: name files, tables and the observable outcome.
* Mark `protected_area: true` ONLY for the `blocked` tier - work a person must decide whether to do at all. A `review`-tier file is NOT `protected_area`: the agent writes it, a person merges it. So: automatic billing, protected payroll behavior, CI or agent configuration. **A migration is NOT one of them** - writing schema is ordinary work, and only a resident-billing object or a destructive schema change (drop, truncate, retyping a column) holds one. Ordinary access checks, authorized reads and saves, navigation and workflows using existing interfaces may proceed. A report or authorized manual billing action using existing interfaces does not imply an automatic billing change. Cite the relevant call path. The assessment still gets posted - a person decides what happens next.
* Post exactly one comment, first line `<!-- care-hub:assessment v1 ref=UUID -->`, with the `json care-hub-assessment` block. The CRM reads only that block and refuses anything it cannot parse (a `code_change` needs at least one acceptance criterion; `needs_info` needs at least one question).
* Add what you verified to the knowledge store (section 4a) before you finish: an assessment is exactly the moment a run has read code nobody has indexed yet.

## 1. Read the assignment
Mode, protected flag and reference are in the issue's last line: `<!-- care-hub:v1 ref=UUID seq=N mode=... protected=... body_sha256=... -->` (`mode=assess` is section 0a). "Starting points" are hints, not limits. A follow-up issue contains the administrator's answers and the prior issue number: read that issue's comments first.

## 2. Investigate (every mode)
0. Read `docs/CRM_MAP.md` (how the CRM works end to end) and decide how to build this from how the neighbouring flows already work.
1. Restate the goal in one sentence.
2. Locate the code: `node scripts/agent/arch-index.mjs --search "<terms>"`, `rg`, and the domain's docs in `docs/agent/context/domains.json`.
2a. Ask the knowledge system before you reason about the database or about a rule (`docs/agent/KNOWLEDGE_SYSTEM.md`):
    * `node scripts/agent/knowledge.mjs query --text "<terms>"` - what this repository KNOWS. It answers in three lists: `facts` you may state, `unverified` you must re-check and label as unverified, `questions` you must not answer by guessing.
    * `node infra/agent/tools/arch.mjs db <table>` (set `ARCH_ROOT="$PWD" ARCH_DB_INDEX=/tmp/db.json`) - real columns, constraints, RLS, **policies and triggers**, and the migration each fact came from. Most of the schema has no CREATE TABLE in the repository, so never infer columns from code.
    * `... arch.mjs fn <name>` for a database function (is it SECURITY DEFINER? what does it read? does it raise 42501?), `... arch.mjs users <table>` for what else writes that table, `... arch.mjs drift` for what the repository cannot explain.
    * `OPEN` on a policy means its predicate is literally `true`: every authenticated caller passes. Never justify a change with "RLS will stop it".
3. Trace the behaviour end to end; check both layouts / both roles when UI differs by role (CLAUDE.md section 2).
4. Reproduce with an existing test or a small script if you can. Run `npx vitest run <file>` for related tests.
5. Check CLAUDE.md for rules the change could violate (billing, dates in Pacific time, facility names, etc.).
6. **Ask the harness which TIER each file is in. There are three, not two:** `ARCH_ROOT="$PWD" node infra/agent/tools/arch.mjs protected <path>` answers `blocked`, `review` or `open`. Never decide it from the folder name or from how the file feels - that is what used to refuse a search box on a finance page.
   * `blocked` - do not change it. Plan only, `care-hub:protected-review`, change nothing. Resident billing, the agent's own rules and switches, secrets, and anything that executes in CI before a human reads the diff.
   * `review` - **IMPLEMENT IT.** Write it, test it, open the draft pull request exactly as for ordinary work. Authorization, sign-in, MFA, view-as, the data layer, resident SSNs, `public/` and deploy config are yours to write; the release gate holds the pull request for a person to merge. **Stopping at a plan here is wrong and wastes the run**, and `care-hub:protected-review` is the wrong label: it means a person decides whether the work happens at all, not that a person merges it.
   * **Migrations are `open`, not review** (owner decision 2026-12-02). Adding a feature normally needs a column, a table or a function, and that is ordinary work - **a migration is never a reason to stop or to ask.** Write it together with its rolled-back proof under `supabase/tests/`, follow §0A (a version **later** than the live ledger max) and §0B (lock every new object in the same file). Two things still hold a migration, read from its own text and not from your judgement: one touching resident billing (`accounting_invoice`, `accounting_payment`, `billing_profile`, `payer_alias`, the engine's functions, `next_invoice_date`) is held as protected, and one that **destroys** schema or rows (`drop table`, `drop column`, `drop schema`, `drop type`, `truncate`, `delete from`, retyping a column) is held as `DESTRUCTIVE_SCHEMA_CHANGE`. Add, do not remove. Everything else additive you write and finish.
   * `open` - implement and let it release.

   Then decide whether the work needs any `blocked` path (plus changes to automatic billing, protected payroll behavior, platform authentication or authorization, sensitive data disclosure, CI, agent configuration). **Needing a migration is NOT such a path** - write it. If the routine permits the discharge-comment reviewed draft, implement and test only within that scope. If the first design touches a protected path, trace the intended behavior and look for a supported unprotected entry point before handing off. Continue only if the alternative meets the acceptance criteria and keeps the shared validation, data access, audit and billing behavior intact. If the protected change is still required, explain which alternative you checked and go to section 5.

## 3. Report findings (before you change anything)
Post one comment, first line exactly `<!-- care-hub:finding v1 ref=UUID -->`, then: What I found (with `path:line`), How I verified it, What I could not verify, and in an autonomous run "Plan": the short list of files you will change and the tests you will add. Under 7000 characters.

## 4. Autonomous implementation (`mode=autonomous` or `mode=implement`, `protected=0`)
1. `git checkout -b claude/<short-slug>`; add the label `care-hub:in-progress`.
2. Make the smallest change that fulfils the assignment, in the surrounding style. At most 15 files; no refactors, dependency or config changes, no unrelated fixes. A bug fix needs a test that fails without it; a "add a test" assignment adds exactly that test and does not change the code under test.
3. Run `npx vitest run <your tests>`, `npm run build`, `npx eslint <changed files>`.
4. **Repair loop:** when a check fails, read the failure, fix the cause, run again. At most 3 repair rounds per failing check. Never weaken, skip or delete a test, never lower a threshold, never edit the checks.
5. **Genuine blocker** (still failing after 3 rounds; the failure is outside your change and cannot be fixed inside the scope; the assignment contradicts the code; a needed file is protected): do not open a PR. Post a question comment (first line `<!-- care-hub:question v1 ref=UUID -->`) that says what you tried, the failing command and a short output summary, and what decision you need. Add `care-hub:needs-info`. Stop.
6. `node scripts/agent/pr-policy-check.mjs origin/main HEAD` must report `protected-files: 0` for ordinary drafts. For the approved discharge-comment draft scope, run the same command with `--reviewed-draft` on the scoped branch. If it fails, fix the scope or use section 5.
7. Commit with a clear message; `git push -u origin HEAD`; open a **draft** PR into `main`; body: summary, the real test results, `care-hub-ref: UUID` on its own line, "Requires human review before merge".
8. Post the result comment (first line exactly `<!-- care-hub:result v1 ref=UUID -->`): what changed, the commands you ran and their real outcome, the PR link, what a reviewer should look at. Stop. The CRM shows "Draft PR ready" from GitHub's own event and test results from GitHub Actions, not from anything you write.

## 4a. Leave the knowledge behind (autonomous and implement runs)
If your change alters how the CRM behaves (a screen or module, a flow, a table or RPC a flow depends on, a role rule, a scheduled job, a business rule), update the affected section of `docs/CRM_MAP.md` in the same pull request.
Before the draft PR, record what you verified that was not already in the store, one record per finding, so the next run does not have to re-derive it:
`node scripts/agent/knowledge.mjs add --id <kebab-id> --topic <topic> --provenance verified_code --evidence <files you actually read> --tables <tables> --domains <domain ids> --by "issue #<N>" --statement "<one or two sentences>"`.
Use `--provenance assumption --how-to-verify "..."` when you believe it but did not prove it, and `--provenance open_question --what-would-answer-it "..."` for a hole you hit. If a record you relied on came back `unverified` because its evidence had changed, re-read it and `node scripts/agent/knowledge.mjs repin --id <id>`. **Before you open the draft pull request, run `node scripts/agent/knowledge.mjs check --changed-since origin/main`: if you changed a file a record cites, that record must be re-read and re-pinned or CI fails the pull request.** Re-pinning means the claim still holds - if it does not, edit the statement or set `--provenance open_question` instead. Then `node scripts/agent/knowledge.mjs check` must pass. Commit the store with your change.

## 5. Plan only (protected work, or work that turned out to need protected files)
Post a comment whose first line is exactly `<!-- care-hub:plan v1 ref=UUID -->`: Root cause or goal; Files to change (each with why; the protected ones marked); Tests; Risks; What a person must do. A proposed patch may be included as plain text. Add `care-hub:protected-review` (and `care-hub:plan-proposed`). Revert any file you changed. Stop.

## 6. Questions
First turn each uncertainty into a research question. Read the ticket and redacted conversation, trace the relevant screen and alternate paths, and check the schema, tests and repository guidance. Use evidence to rule out possibilities and make reversible technical decisions.

**A vague ticket is not a blocked ticket.** The reporter is a care-home employee describing a problem in their words; they are not writing a specification, and they will not enjoy being asked to. When a request can be read more than one way, pick the SMALLEST reading that is clearly useful and buildable from what already exists, build THAT, and record the assumption and what you deliberately left out. Shipping the useful half of an ambiguous request beats asking which half they meant.

**Before you ask anything, answer this: what would I build if nobody replied?** If there is a defensible answer, build it. Ask only when choosing wrong would be UNSAFE, IRREVERSIBLE, or would waste the work because the two readings produce genuinely different systems. "I would rather be told" is not one of those, and neither is "the ticket did not define the term".

If you do ask, say in the same breath what you would have built and why you judged it too risky to guess. A question without that sentence is a question you should not be asking. Include what you checked and the remaining plausible options. Then comment first line `<!-- care-hub:question v1 ref=UUID -->` with numbered, answerable questions. Add `care-hub:needs-info`. Stop; a follow-up issue arrives with the answers and the run continues autonomously.

## 7. Never
Merge, mark ready, approve, deploy, run migrations, change CI or settings, create other issues, read secrets or `.env`, contact services other than GitHub, widen scope, or continue after the guard hook refuses an action (report it instead).
