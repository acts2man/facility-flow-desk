# Plaid security attestation record: Sacramento Senior Care

Review date: **2026-12-16** (replaces the record of 2026-11-25, kept unchanged in the project files).
Only statements backed by a check made on or before this date are included. Each line says where the fact was seen.

## 1. End-of-life (EOL) software policy

Each quarter we review the support-end date of our database, Node.js and our major libraries, and upgrade at least
90 days before support ends. The review date is recorded here.

Policy adopted 2026-11-25. Reviews: 2026-11-25, 2026-12-16. **Next review due by 2027-03-16.**

## 2. Dated list of main software (reviewed 2026-12-16)

| Software | Version in use | Where we saw it | Vendor support | Action |
|---|---|---|---|---|
| Node.js (site build on Netlify) | 22.x until this change, **24** after it | `netlify.toml` (this change); a production build now writes its Node version to `/release-commit.json` | 22: security fixes only, ends 2027-04-30. 24: Active LTS, ends 2028-04-30 | Moved to 24 on 2026-12-16, 135 days before Node 22's end (policy: at least 90). Local build on 24.24.0 passed. |
| Postgres (Supabase database) | 17.6 (Supabase image 17.6.1.127) | Supabase project list, 2026-12-16 | Postgres 17 supported to 2029-11-08. Latest patch is 17.12 (2026-11-12), with many security fixes | **Owner action:** apply the Supabase upgrade (Project settings, Infrastructure). Short restart. |
| Vite (build tool) | 6.4.6 | package-lock, 2026-12-16 | Vite 8 is current; 7 gets important and security fixes; 6 gets security patches only (Vite's own policy) | Plan the move to Vite 7 before Vite 9 ships (then 6 gets nothing). Next review. |
| React | 18.3.1 | package-lock | Security fixes only since 2024-12-05; no end date announced. React 19.3 is current | Plan React 19 upgrade; no end date forces it yet. |
| supabase-js | 2.100.1 | package-lock | v2 is the supported line (latest 2.120.1); supports Node 22 and later | Stay on v2; take minor updates. |
| React Router (react-router-dom) | 6.30.6 | package-lock | v6 security fixes stop at 6.x; open-redirect advisories fixed only in 7.18.3+ | Upgrade to v7 (listed in section 3). |
| Vitest (test runner, not shipped) | 2.1.9 | package-lock | Vulnerable before 4.1.11; dev only | Upgrade with Vite 7. |

Sources: nodejs.org release schedule; postgresql.org versioning policy and the 17.12 release notes; vite.dev/releases;
endoflife.ai/react/18; supabase.com changelog (Node 20 support dropped); npm registry (`npm view`), 2026-12-16.

## 3. Dependency vulnerability checks

- **npm audit, 2026-12-16** (before this change): 24 findings (3 critical, 10 high, 10 moderate, 1 low).
  After the lockfile-only fix in this change: **12** (2 critical, 4 high, 6 moderate).
- **In the live app (production dependencies only): 6 findings, 0 critical** (3 high, 3 moderate):
  `xlsx` (high; no fixed version on npm; used only to read spreadsheets that staff upload, and to write exports),
  `react-router` / `react-router-dom` (high; fixed only in v7), `zod` (high; fixed only in v4; validation runs in the
  browser on the user's own input), `react-quill` / `quill` (moderate; no fixed release).
- The 2 critical findings (`vitest`, `tinypool`) are in development-only test tools. They never ship to the website.
- **A release is now blocked by a critical finding in the live app:** `.github/workflows/npm-audit-gate.yml` runs
  `npm audit --omit=dev --audit-level=critical` on every pull request to `main` and weekly. Pull requests merge
  automatically only when every check is green, so a red gate stops the merge. Today it passes (0 critical).
- The report-only weekly job (all dependencies) and GitHub Dependabot alerts stay on. Dependabot's alert count could not
  be read from this session (GitHub API 403); Dependabot rescans after each merge.

## 4. Multi-factor authentication (MFA)

- **All 17 active logins have a verified authenticator (TOTP) factor** and `mfa_required = true`; the 8 inactive
  logins are banned at the sign-in service. Read from the live database, 2026-12-16.
- **Enforced in the database since this change** (migration `20261216061000_mfa_enforced_in_database.sql`): every
  Data API request from a signed-in login is refused unless its token shows the second step was completed (aal2).
  This covers every table, view and function. Restrictive policies apply the same rule to file storage and to the
  live-update (realtime) tables. Proof: 23 of 23 checks on a throwaway database and in a rolled-back run on the live
  database (`supabase/tests/mfa_enforced_in_database/PROOF_RESULT.txt`).
- **The sign-in screen fails closed:** if the second-step check errors, the user sees "try again / sign out", never
  the app. A login with no factor must set one up before anything loads.
- Plaid Link appears only on one signed-in page of the staff CRM. Our Plaid integration has no live bank connections.

## 5. Zero trust

Not attested. What the CRM does today: every request is authenticated per user with MFA enforced by the database;
deactivated logins are banned at the sign-in service; most authorization lives in database functions. What is not
in place: about 39 tables still let any signed-in login read and write them (each needs a role decision), and the
office devices and networks are not managed (see section 6).

## 6. Not covered from code: needs the office

- Scans of staff laptops and any office server (antivirus / endpoint protection with a record of each scan).
- Operating-system and browser updates on staff devices, screen lock, disk encryption.
- Who holds Supabase dashboard, Netlify, GitHub and Plaid dashboard access, each with MFA on.
- The Postgres patch upgrade (section 2, owner action).

## Suggested attestation wording

- **EOL:** "We keep a dated list of our main software with each vendor's end-of-support date and review it quarterly
  (last review 2026-12-16). Our database runs Postgres 17, supported to November 2029. Our site build moved from Node.js
  22 to Node.js 24 (supported to April 2028) more than 90 days before Node 22's end of support."
- **Vulnerability scanning:** "GitHub security alerts are on for our code. A dependency vulnerability check runs on
  every change and weekly, and a critical finding in code that ships to production blocks the release. Remaining
  findings are rated high or below and are tracked for upgrade." (Add device scanning only once section 6 is done.)
- **MFA:** "All user accounts that can access the system where Plaid Link is used must complete multi-factor
  authentication. It is enforced by the application at sign-in and by the database on every request."
- **Zero trust:** do not attest yet.
