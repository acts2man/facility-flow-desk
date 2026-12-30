# Care Home Reports (`/care-home-reports`) (draft, not live until merged)

One page under **Reports** in the sidebar. It looks like Financial Reports: header, one controls card with the **Report Type** dropdown (group headings), then the report. Where Financial Reports has "All Entities" this page has a **Home** picker and a **Week** picker.

## Pieces (one source of truth each)
| What | Where |
|---|---|
| The list of reports and each report's roles | `CARE_HOME_REPORT_TYPES` in `src/lib/careHomeReports.js` |
| The page | `src/pages/CareHomeReports.jsx` (names no report) |
| The grouped Report Type dropdown | `src/components/reports/GroupedReportTypeSelector.jsx` (shared with Placement Reports) |
| Home / Week pickers | `src/lib/careHomeReportControls.js` |
| Route / menu item / search entry | `AuthenticatedRoutes.jsx`, `navConfig.js`, `searchablePages.js` (all three decided by the list, via `permissions.js`) |

Financial Reports' own dropdown (`finance/ReportTypeSelector.jsx`) and page are untouched: they are finance-coupled (one 1,299-line component), and sharing them would have meant editing Financial Reports.

## Access: per report, not per page
Each entry lists the PRIMARY functional roles that may open it. Additional roles, tab grants and platform admin do not widen it. The page and the sidebar item open for a seat exactly when it can open **at least one** report; the dropdown shows only the reports that seat may run; a pasted `?report=` link to a report the seat cannot run shows nothing. A report backed by a database function must list exactly the roles that function allows (the function is the real gate; the screen is a courtesy), and a test must read the SQL for the match (see `overseerAccountability.test.js`).

## How to add a report (one entry)
1. Write the screen as a component with a **default export** that takes `{ week, homeNumber, homeLabel }` (week = the Monday, `YYYY-MM-DD`; `homeNumber` is `null` for All Homes). Put it in `src/components/careHomeReports/`. Build exports from the rows on screen with `@/lib/reportExporters`.
2. Add one entry to `CARE_HOME_REPORT_TYPES`:
   ```js
   { id: "my_report", label: "My report", group: "My Group", roles: ["executive_director", "app_manager"],
     load: () => import("@/components/careHomeReports/MyReport") },
   ```
   Entries with the same `group` print under one heading. Do not add an empty group or a placeholder.
3. If it reads from a database function, give that function the same role gate (a `/* tag */` array like `can_view_overseer_accountability()`), and add a test that reads the SQL and compares it with `roles`.
4. Nothing else: the route, the menu item, the search entry and the dropdown follow the list. `careHomeReports.test.js` proves that one pushed entry is picked up by all of them.

The Home picker narrows what is on screen (rows carry `home_number`); if a report cannot be narrowed by home, say so on its screen rather than ignoring the pick.

## Tests
`src/lib/__tests__/careHomeReports.test.js` (list, gates, route / menu / search for every role, one-entry add), `src/pages/__tests__/CareHomeReports.client.test.jsx` (page mounted in jsdom; **jsdom only**, not a real browser), `src/components/reports/__tests__/GroupedReportTypeSelector.test.jsx` (the shared dropdown renders what Placement Reports' did on main).

## Reports today
| Report | Who (primary role) | Source |
|---|---|---|
| Overseer accountability | `executive_director`, `app_manager` | `overseer_accountability_report(week)` |
| Staff missing a LIC 501 | `executive_director`, `app_manager` | `staff_lic501_report()` |
| Walkthrough timing (added 2026-12-30) | `executive_director`, `app_manager`, `home_director`, `compliance_manager` (Team Lead) | `walkthrough_timing_report(week, weeks)`, gate `can_view_walkthrough_timing()` |
| Residents missing an SBA (added 2026-12-31) | `resident_services_coordinator`, `accounting_manager`, `executive_director`, `app_manager`, `office_manager` | `sba_missing_report()`, gate `can_view_sba_report()` (`/* sba_report_roles */`) |

**Residents missing an SBA.** Group "Resident Records". One row per active resident: home, LLC, payer, how many SBAs are on file, newest upload date, a file check, other files found, "may be out of date" and "billing worth checking". SBA = a `resident_document` of type `sba`. MasterCare Long-Term residents with none are listed first; other authorization payers next; private pay is listed separately as "no SBA expected", never as missing. A file named SBA but typed otherwise shows "SBA is there, mislabeled" (nothing is retyped by the report); a charity LOA alone is "LOA / other file only". The CRM stores no SBA rate, dates or home as fields (only the PDF), so the flags are comparisons worth a look, never a finding that a billing profile is wrong: no authorization dates on the MasterCare profile, last invoice for a different home or LLC, last full-month invoice differing from the profile rate, profile not updated since the newest SBA upload, newest SBA older than the current home start. Filters and CSV/Excel export on screen. The five seats are narrower than "can open resident documents" because the report shows billing rates; opening the page to these three extra seats (office manager already had a blanket, accounting manager, resident services coordinator) changed the access baseline for them only. Read only. Rules and drift test: `src/lib/sbaReport.js`, `sbaMissingReport.test.js`.

**Walkthrough timing.** The first report Home Directors and Team Leads can open, so they now see the Care Home Reports page with this one report in it. It shows the 8 weeks ending on the picked week: one row per overseer per week (visits, average active minutes on site, visits over time, pauses and stops with their minutes, average minutes for each of the five visit steps), a tally of every reason given (pause, stop, over time), and every pause and stop with its reason, start, end, minutes and whether a photo was taken. Nothing new is recorded: `walkthrough_visit`, `walkthrough_visit_interruption` and `walkthrough_visit_step` already hold all of it. Practice visits, home 5 and the test login are left out (same `overseer_accountability__overseers()` list as Overseer accountability). Read only; no photo path or location leaves the function. Proof: `bash scripts/verify-walkthrough-timing-sql.sh` (throwaway Postgres, 44 checks); rules and drift test: `src/lib/walkthroughTiming.js`, `walkthroughTiming.test.js`.
