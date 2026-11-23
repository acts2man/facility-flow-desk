# Security scanning (report only)
- **Dependabot** (`.github/dependabot.yml`): weekly checks of npm and GitHub Actions, max 5 open PRs each. Never auto-merged.
- **npm audit** (`.github/workflows/npm-audit-report.yml`): Mondays 14:17 UTC, on PRs that change `package*.json`, or on demand. Prod + dev, level critical.
- The audit result is written to the job summary only. It never fails a build or blocks a release.
- **Who reads the alerts:** Troy (acts2man). Alerts: repo Security tab > Dependabot; audit: Actions > npm-audit-report > latest run summary.
- Updating packages is a separate, deliberate PR. Nothing here upgrades anything.
