# Overseer accountability report (draft, not live until merged)

A report inside **Care Home Reports** (`/care-home-reports`, Reports menu; picker entry "Overseer accountability", group "Overseer Accountability"). Executives only. (It is not in Placement Reports; see [`CARE_HOME_REPORTS.md`](CARE_HOME_REPORTS.md) for the page and how to add a report.)
Migration `20261207034443_overseer_accountability_report.sql`; rollback `supabase/rollbacks/20261207034443_rollback_overseer_accountability_report.sql`.

## Shape (same as Former Residents)
- **One SQL function holds every rule:** `public.overseer_accountability_report(p_week_start date default null)`. STABLE, SECURITY DEFINER, 42501 unless `public.can_view_overseer_accountability()` (primary role `executive_director` / `app_manager`; the tagged `/* exec_roles */` array). PUBLIC and anon have no EXECUTE. It stores nothing and writes nothing.
- **Screen gate twin:** the entry's `roles` in `CARE_HOME_REPORT_TYPES` (`src/lib/careHomeReports.js`), exposed as `canViewOverseerAccountability()` / `OVERSEER_ACCOUNTABILITY_ROLES` in `permissions.js`. `overseerAccountability.test.js` fails if the list and the migration's `/* exec_roles */` array differ.
- **One list entry** in `CARE_HOME_REPORT_TYPES`; the page, route and sidebar item belong to Care Home Reports. The page's **Home** picker only narrows the rows already on screen (the SQL function takes the week alone); the **Week** picker is the function's `p_week_start`. A section narrowed to nothing reads "Nothing found - No items at this home this week."; a "Not tracked yet" section is never changed by the Home picker. The exports are the rows on screen, so a Home pick narrows them too.
- **Exports** (CSV / Excel / PDF) are built from the grouped rows on screen (`toOverseerAccountabilityExport`). Typed text starting with `= + - @` is made inert.

## The four sections (per overseer, per Monday-Sunday week, Pacific)
1. **Walkthroughs started but not finished:** `walkthrough.status = 'draft'` for the week whose due date (the `rhythm.walkthrough` rule, holiday-shifted) is before today. Days = calendar days past due. Reason is always "Not recorded" (the table has no reason column; none was added). Never-started walkthroughs are not listed.
2. **Visits needing review:** derived from `walkthrough_visit.over`, `arrival_skipped`, `departure_skipped` (nothing stored, no alert system). Reason shows the over-time reason / skip text, else "Not recorded".
3. **Tasks not done on time:** `v_task_metrics.days_late` (calendar days), tasks **due in the week**; buckets 1-7 / 8-14 / 15+. **Counting stops on the day she first submitted** (cap derived from `days_late` itself, so it holds before and after #1422 changes the view's basis). Cancelled tasks are not counted.
4. **Extensions:** rows of `task_extension_request` requested in the week, read with dynamic SQL behind `to_regclass()`. Works before and after #1422's migration; if the table exists but cannot be read the section becomes "Not tracked yet", never an error.

## Never a misleading zero
A section returns `state = 'not_tracked'` (with the reason in `note`, and NO item rows) when: the week has not started; the week is before `walkthrough_late_start_week` (section 1); the guided visit switch (`page_open.visit_guide`) is off, or the week ended before it last changed (section 2); the extension table does not exist or cannot be read (section 4). Only a tracked section can be `none` ("Nothing found - <what was checked>"). The screen prints "Not tracked yet - <why>" and the exports carry the same words. A section the function did not return at all is also shown as not tracked.

## Excluded everywhere
The pilot test login `9951dc70-566d-4dca-af54-24f110540de3`, home number `5`, Practice walkthroughs (and their visits), inactive logins, anyone without a `home_overseer` role row.

## Proof
- `bash scripts/verify-overseer-accountability-sql.sh` - throwaway Postgres built from the live column shapes + verbatim live helper bodies (`supabase/tests/overseer_accountability/00_local_fixture.sql`); migration applied twice; 83 checks as real roles (`01_rollback_test.sql`, always rolled back).
- `bash scripts/verify-overseer-accountability-mutations.sh` - 28 one-rule breakages of the migration (test login, home 5 x4, Practice x2, every not-tracked rule, submit cap, buckets, cancelled, week filters, gate, grants); each must make the proof fail. Two further mutants are equivalent (documented in the script).
- Unit/screen tests: `src/lib/__tests__/overseerAccountability.test.js`, `src/components/careHomeReports/__tests__/OverseerAccountabilityReport.render.test.jsx`, and the page: `src/lib/__tests__/careHomeReports.test.js`, `src/pages/__tests__/CareHomeReports.client.test.jsx` (jsdom).
- The function itself has **not** been executed on live (nothing may be applied). Its query logic was run as plain selects on live to confirm the objects and columns exist.

## Order of merge
Stamp `20261207034443` is later than the live ledger max (`20261204018000`, read 2026-12-07) and later than #1422 (`20261207002800`) and #1424 (`20261207011500`). Re-read the ledger max right before merging (CLAUDE.md 0A rule 3).

## Known limits
Tasks are a cohort by due week (an old unresolved task shows only in its own week); the submit cap uses `first_submitted_at`, so rework time is not counted; late check-outs / missing check-outs are not separately flagged; the extension section cannot tell "none" from "before the feature existed" for old weeks; the migration's own header comments still say it sits in Placement Reports (the migration file is deliberately unchanged since it was proven; only the front end moved); the test-login uuid and home number are constants in the function.
