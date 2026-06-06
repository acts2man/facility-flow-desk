# Mobile CRM Changelog

Phase-by-phase log of mobile-experience work. See the build brief in the
project conversation history for context. All work lands on the single
branch `claude/mobile-crm-build-YdHud`.

---

## Phase 8b — Service worker (app-shell caching + kill switch) (2026-05-12)

Hand-rolled service worker. No `workbox` dependency. The PWA can now boot
from cache in flaky-network conditions; live API data still hits the
network on every request.

### Files added

- **`public/sw.js`** (~85 LOC). Cache strategy:
  - **Install**: precache `[/, /index.html]` as the minimal app shell.
  - **Activate**: delete every cache whose name doesn't match the current `CACHE_NAME` (the version constant). Then `clients.claim()`.
  - **Fetch**:
    - Pass-through for non-GET requests and cross-origin requests. Base44 API (`api.base44.com`), media (`media.base44.com`), Supabase, and any third-party request all live off-origin and never get cached.
    - Skip same-origin requests under `/api/`, the manifest, any `/icon-*` path, and `/sw.js` itself.
    - **Navigations (HTML)**: network-first with cached fallback. Fresh deploys are visible immediately when online; the app still boots when offline.
    - **`/assets/*` (Vite's hashed JS/CSS/images)**: cache-first. Once cached, served forever — the filename hash uniquely identifies content, and a new build emits a new filename, so we never serve stale chunks.
    - Everything else same-origin: network-first with cache fallback.
- **`src/lib/registerServiceWorker.js`** — registration helper. Registers only when:
  - `navigator.serviceWorker` exists, AND
  - `import.meta.env.DEV` is `false` (Vite dev never registers — the SW isn't emitted there), AND
  - location is HTTPS, `localhost`, `127.0.0.1`, or `[::1]`.
  Listens for `updatefound` + `statechange("installed")` on a controlled page, fires `onUpdateAvailable(registration)` for the caller. A single `controllerchange` listener reloads the page exactly once after `SKIP_WAITING` lands. Also defines and exposes `window.__unregisterSW` (kill switch — see below).
- **`src/components/ServiceWorkerUpdateNotifier.jsx`** — registers the SW from React's lifecycle and surfaces an update toast via the existing `useToast` from `@/components/ui/use-toast`. The toast's `action` is a "Reload" button that posts `{ type: "SKIP_WAITING" }` to `registration.waiting`. The controllerchange listener then triggers a single, user-driven page reload. **Never silent / force**.

### Files modified

- **`src/App.jsx`** — mounts `<ServiceWorkerUpdateNotifier />` as a sibling of `<Toaster />`.
- **`MOBILE_CHANGELOG.md`** — Phase 8b entry (this section).

### Registration rules

| Environment | Behavior |
| --- | --- |
| Vite dev (`npm run dev`) | **No registration.** `import.meta.env.DEV` gate. |
| `localhost` / `127.0.0.1` / `[::1]` over HTTP, production build | Registers. (Dev convenience.) |
| Production HTTPS | Registers. |
| Production HTTP (no SSL) | **No registration.** |
| Browsers without `serviceWorker` support | No-op, no errors. |

### Update flow (what end users see)

1. New build deployed. User visits the app.
2. Browser fetches `/sw.js`, detects byte difference, installs the new SW in the background.
3. New SW reaches `installed` state with `controller` present (existing SW still active).
4. `ServiceWorkerUpdateNotifier` fires a non-intrusive toast: **"A new version is available — Reload"**.
5. User taps **Reload** → toast posts `SKIP_WAITING` → new SW activates → `controllerchange` fires once → page reloads with the new bundle.
6. User dismisses toast or ignores it → app continues to work on the old version until next visit / manual reload.

### Version bump procedure

The version constant lives at the top of `public/sw.js`:

```js
const VERSION = "v1-2026-05-12";
```

**Bump it (e.g., to `"v2-…"`) whenever the cached set changes shape**:

- Adding / removing entries from the `APP_SHELL` array.
- Renaming `/index.html`, changing the public asset layout, or moving where Vite emits hashed bundles.
- Changing the fetch handler's strategy (cache-first vs network-first).

**You do NOT need to bump for routine app changes** — Vite's hashed asset filenames provide their own busting. Bumping forces a full cache wipe on every client at activation, so reserve it for genuine shape changes.

### Kill switch (REQUIRED — how to wipe a broken SW from your phone)

If something goes wrong with the cache or a broken SW gets stuck on your phone, you don't need to uninstall the PWA. Two paths:

#### Path A: from the running app

1. Open the app (mobile or desktop browser).
2. Open the browser DevTools console (Chrome remote-debugging from your laptop works; iOS Safari needs Web Inspector via macOS Safari).
3. Run:
   ```js
   window.__unregisterSW()
   ```
4. The function:
   - Posts `UNREGISTER_AND_NUKE` to the active SW. The SW deletes all caches, unregisters itself, and navigates every controlled client to its current URL.
   - As belt-and-suspenders fallback, also deletes every Cache Storage entry from the page side and unregisters every registration directly.
   - Reloads the page.
5. You should now be on a service-worker-less version of the app.

#### Path B: when the app won't load at all

If the SW is in such a bad state that the app shell won't render and you can't open DevTools console on it, use the browser's built-in tools:

- **Android Chrome**: `chrome://serviceworker-internals` → find `https://sacseniorcarecrm.com/` (or your dev URL) → click **Unregister**.
- **iOS Safari** (the installed PWA): Settings → Safari → Advanced → Website Data → search "Sacramento" → swipe-delete. This nukes the app's storage including the SW.
- **Desktop Chrome / Edge**: DevTools → Application → Service Workers → Unregister + Application → Clear storage → Clear site data.

### Verification

- `npm run build` — exit 0; `dist/sw.js` is copied through unchanged from `public/`.
- `npm run lint` — clean for every Phase 8b file.
- `npm run typecheck` — clean for every Phase 8b file.
- `npm run dev` — confirmed: `import.meta.env.DEV` is `true`, so `shouldRegister()` returns false and no SW request is made. No `/sw.js` 404 in dev console.
- Build output: `dist/sw.js` ≈ 4 KB; precaches nothing more than `/` + `/index.html` at install time.
- New dependencies: **none**.
- Desktop: untouched. The SW serves the same app shell to desktop and mobile alike — registration logic is platform-agnostic.

### What you'll see at 375px after merge

- **First visit on an HTTPS production build**: SW installs silently in the background; no UI change.
- **Subsequent visits (same version)**: app loads from cache instantly even on a slow connection.
- **After a new deploy**: a small toast appears in the bottom corner — "A new version is available · Reload". Tap **Reload** to switch.
- **Offline**: the app shell + any previously-cached `/assets/*` chunks still load. API data won't load (intentional — Base44 calls are never cached) but the UI renders and shows its empty / error states.

### Phase 8b follow-ups

- **Phase 8c** (next): offline mutation queue for incident reports, care notes, MAR entries, time-clock punches. Builds on top of this SW.
- **Phase 8d** (next): GPS-tagged time-clock punches.
- **`PHASE_8E_PUSH_PROPOSAL.md`** — drafted alongside 8c/8d, will describe the `User.push_subscription` field + `sendPushNotification` backend function we need before push can ship.

---

## Phase 8a — PWA manifest + install prompt (2026-05-12)

First slice of the "native-feeling capabilities" phase. Sets up the
manifest + icons + install prompt so the app can be installed to a home
screen. No service worker yet (that's Phase 8b). No push, no biometric,
no offline queue.

### Files added

- **`src/contexts/PWAInstallContext.jsx`** — single source of truth for the deferred `beforeinstallprompt` event. Provider listens once at the app root and exposes `{ canInstall, isStandalone, isIOS, install() }` to consumers. Both the auto-prompt card and the manual drawer button share the same single-use deferred event through this context. The `install()` call from the drawer intentionally bypasses the 30-day snooze — manual action wins over auto-prompt suppression.
- **`public/manifest.webmanifest`**.
  - `name: "Sacramento Senior Care"`, `short_name: "SSC"`.
  - `start_url: "/"`, `scope: "/"`, `display: "standalone"`, `orientation: "any"`.
  - `background_color: "#000000"` (matches the black-background brand icon).
  - `theme_color: "#3372cc"` (resolved from the `--primary` HSL in `index.css`).
  - 3 `any`-purpose icons at 192/256/512 pointing to `/icons/icon-source.png` + 1 `maskable`-purpose icon at 512 pointing to `/icons/icon-maskable-512.png` so Android can render the icon inside its safe area without cropping the logo.
- **`public/icons/`** directory (icon PNGs uploaded out-of-band).
- **`src/components/mobile/MobilePWAInstallPrompt.jsx`** — auto-surfaced install card.
  - Reads `canInstall` / `isStandalone` from `PWAInstallContext`; the context owns the `beforeinstallprompt` listener so the auto-card and the drawer "Install app" item don't race for the deferred event.
  - Surfaces on the **first eligible visit** — no session-count gating. Rationale: SSC users are required to use the CRM daily, so install-first is appropriate.
  - Suppressed if the app is already installed (`display-mode: standalone` or iOS `navigator.standalone`).
  - Once dismissed (X / "Not now" / browser-level "dismissed" outcome), snoozes for **30 days** via `mobile-pwa-prompt-dismissed-until` in `localStorage`. The drawer-initiated install path **does not** apply the snooze — that's the manual escape hatch.
  - Renders only on mobile (`useIsMobile()`); desktop browsers can install via their own address-bar UI.
  - Sits above the bottom tab bar (`bottom: calc(64px + env(safe-area-inset-bottom) + 12px)`).

### Files modified

- **`index.html`**.
  - Manifest link points to `/manifest.webmanifest` (was the 404'd `/manifest.json`).
  - Added `<meta name="theme-color" content="#3372cc">`.
  - Added `<link rel="apple-touch-icon" sizes="180x180" href="/icons/icon-source.png">`.
  - Added the three Apple PWA meta tags (`apple-mobile-web-app-capable`, `-status-bar-style`, `-title`).
- **`src/components/Layout.jsx`** — mounts `<MobilePWAInstallPrompt />` inside the mobile branch alongside `<MobileDrawer />`.
- **`src/App.jsx`** — wraps the app with `<PWAInstallProvider>`.
- **`src/components/mobile/MobileDrawer.jsx`** — new "Install app" row in the footer area (above brand line + Log out), gated by `usePWAInstall()`:
  - **Hidden** when the app is already installed (`isStandalone`).
  - **Hidden** when neither `canInstall` is true nor we're on iOS.
  - On **Android Chrome / Edge / Samsung** (`canInstall` true): tapping the row fires the stored prompt via `install()`; manual action so no snooze applied.
  - On **iOS Safari** (`isIOS` true, not standalone, no `beforeinstallprompt`): tapping the row opens a small `IOSInstallInstructions` overlay with a 4-step walkthrough (Share button → scroll → "Add to Home Screen" → Add). Visual cues are inline Lucide icons (`Share`, `Plus`) — no external assets needed.
- **`MOBILE_CHANGELOG.md`** — Phase 8a entry.

### Files NOT in this commit (uploaded separately to the branch)

- `public/icons/icon-source.png` — black background, 15% padding, SSC logo. Uploaded directly to the PR branch via the GitHub web UI.
- `public/icons/icon-maskable-512.png` — same logo at ~60% of canvas for Android maskable icons. Optional; if missing the browser falls back to the `any`-purpose icons.

### What you'll see at 375px after merge

**Auto-prompt card (the primary install gesture)**:
1. **First eligible mobile visit on a supported browser** (Chrome / Edge / Samsung on Android): a small card slides up above the bottom tab bar — "Install the app" with **Install / Not now / X**.
   - **Install** → triggers the browser's native install dialog. If the user accepts, our card hides. If they dismiss the native dialog, we snooze for 30 days.
   - **Not now** or **X** → snooze for 30 days.
2. **iOS Safari**: the auto-card never shows (no `beforeinstallprompt` on iOS). Users install via the manual drawer path below.
3. **Already-installed** (PWA launched in standalone mode): auto-card never shows.

**Manual install path (the escape hatch — drawer "Install app" row)**:
4. **Anytime, anywhere on mobile** (unless already installed): tap the hamburger → drawer slides in → "Install app" row near the bottom (above the Log out footer).
   - **Android Chrome / Edge / Samsung**: tapping it fires the same install prompt the auto-card would. **No snooze applied** — useful escape hatch if the user dismissed the auto-card by accident.
   - **iOS Safari**: tapping it opens a small overlay with the 4-step Add-to-Home-Screen instructions (Share button → scroll → Add to Home Screen → Add). Visual cues are inline icons; no images required.
   - **Already-installed PWA**: the row is hidden entirely.

### Verification

- `npm run build` — exit 0; `dist/manifest.webmanifest` copied; `dist/icons/` empty until you upload the PNGs.
- `npm run lint` — clean for every Phase 8a file.
- `npm run typecheck` — clean for every Phase 8a file. (The two Layout.jsx errors carry over unchanged from Phase 1.)
- New dependencies: **none**.
- Desktop: untouched (component self-suppresses via `useIsMobile`).

### Follow-ups

- **Phase 8b**: register a service worker that caches the app shell and survives reloads.
- **Backend follow-up filed**: add `lat`/`lng` to the `Facility` entity to enable the radius check on GPS clock punches (Phase 8d) and downstream features (mileage auto-calc, nearest-facility routing).

---

## Phase 7 — Shared mobile components (consolidation pass) (2026-05-11)

No new features. This phase audited everything built in Phases 1–6 and
extracted recurring one-off patterns into shared primitives so future
work (and any future contributor) has a single place to look.

### Audit summary

| Primitive | Status before Phase 7 | Action |
| --- | --- | --- |
| `MobileBottomSheet` | 3 consumers reimplemented identical chrome around `Sheet side="bottom"` | **Extracted** |
| `MobileFilterChip` + `MobileChipRow` | 3+ pages each had their own inline `Chip` button + scroll row | **Extracted** |
| `MobileListSkeleton` | `Array.from + animate-pulse` pattern in 6+ files | **Extracted** |
| `MobileEmptyState` | Already shared (28+ consumers) | No action |
| `CameraCapture` | Already shared (`src/components/billing/CameraCapture.jsx`) | No action |
| `GlobalSearchBar` mobile overlay | Already shared | No action |
| `useToast` from shadcn | Convention enforced across all mutations | No action |
| `PullToRefresh` | Existed but only one consumer (MobileHome) | **Adopted widely** |
| `MobileStepper` | Single consumer (IncidentReportWizard); not worth extracting yet | Skipped |
| Generic "white card" | `HomeCard` covers dashboard semantics; 3 Tailwind classes for everything else | Skipped |

### New shared primitives

- **`src/components/mobile/MobileBottomSheet.jsx`** — wraps `<Sheet side="bottom">` with a consistent header (optional eyebrow + title + subtitle), padded scrollable body, and sticky footer slot. Built-in `env(safe-area-inset-bottom)` padding so footer buttons clear the home indicator. `max-h-[90vh]` default (overridable via the `maxHeight` prop, used by `CodeTransactionSheet` at `92vh`).
- **`src/components/mobile/MobileChip.jsx`** — exports `MobileChip` (the chip button itself, `h-8` not `min-h-44` because it's an inline filter pill) and `MobileChipRow` (horizontally-scrollable container with `-mx-1 px-1 overflow-x-auto mobile-scroll`).
- **`src/components/mobile/MobileListSkeleton.jsx`** — `<MobileListSkeleton rows={N} height="h-20" />` replaces the inline `Array.from + animate-pulse` pattern. `aria-hidden` so screen readers don't read the placeholder.

### Refactored consumers

**MobileBottomSheet adopters (3)**:
- `src/components/mobile/occupancy/ReserveBedSheet.jsx`
- `src/components/mobile/finance/CodeTransactionSheet.jsx`
- `src/components/mobile/residents/CareNoteComposer.jsx`

**MobileChip / MobileChipRow adopters (3)** (each previously had its own `function Chip(...)`):
- `src/pages/MobileResidents.jsx` (status + facility chip rows)
- `src/pages/MobilePipeline.jsx` (status chip row)
- `src/components/mobile/residents/tabs/NotesTab.jsx` (note-type chip row)

**MobileListSkeleton adopters (6)**:
- `src/pages/MobileResidents.jsx`
- `src/pages/MobilePipeline.jsx`
- `src/pages/MobileExpenseCoding.jsx`
- `src/components/mobile/residents/tabs/NotesTab.jsx`
- `src/components/mobile/residents/tabs/MARTab.jsx`
- `src/components/mobile/residents/tabs/DocumentsTab.jsx`
- `src/components/mobile/residents/tabs/BillingTab.jsx`

### PullToRefresh — broad adoption

Previously only on `MobileHome`. Added to every list / dashboard page that consumes server state:

- `src/pages/MobileResidents.jsx` — refetches `residents`, `assignments`, `all-beds`, `all-rooms`, `facilities`.
- `src/pages/MobilePipeline.jsx` — refetches `leads`.
- `src/pages/MobileOccupancy.jsx` — refetches `facilities`, `all-rooms`, `all-beds`, `assignments`, `all-active-holds`.
- `src/pages/MobileExpenseCoding.jsx` — refetches `bank-transactions`.
- `src/pages/MobileFacilityDetail.jsx` — refetches the facility's queries.

Each page's `handleRefresh` invalidates only the keys it actually consumes (more efficient than the home screen's blanket `qc.invalidateQueries()` — the home screen will be revisited if we want to narrow it).

### Verification

- `npm run build` — exit 0; `dist/` produced.
- `npm run lint` — clean for every Phase 7 file. (Two repo-wide unrelated errors remain in `ResidentBillingTab.jsx` and `StaffDocumentsTab.jsx`, both desktop, pre-existing.)
- `npm run typecheck` — the recurring shadcn `SheetContent` `forwardRef<any>` typing error is now **consolidated to a single file** (`MobileBottomSheet.jsx`) instead of three (`ReserveBedSheet`, `CodeTransactionSheet`, `CareNoteComposer`). Net improvement. All other Phase 7 files clean.
- New dependencies: **none**.
- Desktop: untouched.

### Phase 7 follow-ups (filed)

- **`MobileStepper` extraction** when a second multi-step wizard lands (currently only IncidentReportWizard uses one).
- **`MobileBottomSheet` SheetContent typing** — could be fixed for good with a JSDoc cast on the SheetContent props, but it's the same pre-existing shadcn pattern affecting 100+ desktop files. Held off so we don't go beyond scope here.
- **Generic `MobileCard` primitive** for the "white box with rounded-xl" pattern was considered and rejected — it's 3 Tailwind classes and constraining it through a single component would hurt composability. `HomeCard` remains the only card primitive (for dashboard cards specifically).
- **PullToRefresh on MobileResidentDetail / MobileLeadDetail / MobileResidentStatement / MobilePendingApprovals / MobilePostPayment.** These were skipped this phase because they're detail/form pages where pull-to-refresh has lower utility; can be added if users ask.

---

## Phase 6 — Finance flows (mobile-appropriate only) (2026-05-11)

`/expense-coding` and `/PendingApprovals` route to mobile-specific pages
below 768px via `<ResponsiveContainer>`. Two new mobile-only routes were
added: `/post-payment` and `/residents/:id/statement`. Desktop pages are
unchanged.

Per the Phase 6 brief, only these flows landed on mobile: expense coding
("My Charges"), the existing manager approval queue, post payment, and
read-only statements. Bank reconciliation, GL coding, financial reports,
the rest of `/finance-*` stay desktop-only — the routes simply don't
have mobile variants.

### Entity findings (per Phase 6 brief note #2)

- **`BankTransaction`** + **`TransactionAllocation`** + **`Facility`** + **`ExpenseCategory`** back the expense-coding flow. Mobile single-allocation flow follows the desktop pattern in `src/pages/ExpenseCoding.jsx` (replace any prior allocations on the transaction, write one allocation for the full amount, then call the `validateAndCodeTransaction` Base44 function to flip status).
- **`AccountingPayment`** + **`AccountingInvoice`** + `logBillingAudit` from `src/lib/billingAudit.js` back the post-payment flow. One AccountingPayment per invoice (per CLAUDE.md).
- **Statements are computed, not an entity.** Built from `AccountingInvoice` (charges + write-offs) and `AccountingPayment` (payments). PDF export goes through the existing `generateStatementDocument` Base44 function — no JS PDF generation.
- **`User.approval_status`** (account requests) + **`ManagerApproval`** (resident change requests) back the approvals queue. **Expense reports / reimbursement entities do NOT exist** in this codebase — those flows are skipped for Phase 6 entirely rather than built as fake placeholders.

### Files added

- `src/pages/MobileExpenseCoding.jsx` — "My Charges" list (Pending coding + Needs a receipt).
- `src/components/mobile/finance/CodeTransactionSheet.jsx` — bottom sheet that codes a transaction with a single facility + expense category allocation; captures receipt via the existing `CameraCapture` component (no parallel component). Uploads via `base44.integrations.Core.UploadFile()` and flips status by invoking `validateAndCodeTransaction`.
- `src/pages/MobilePendingApprovals.jsx` — mirror of `src/pages/PendingApprovals.jsx` showing pending User account requests + ManagerApproval requests. Approve / Deny with reason for account requests; manager-approval rows are read-only with a note pointing power users to desktop (matches what the desktop page does today).
- `src/pages/MobilePostPayment.jsx` — full-screen page; mirrors the desktop `PostPaymentDialog` field-for-field. Same `AccountingPayment.create`, same invoice `balance` / `amount_paid` / `status` update, same `logBillingAudit` entry. Receipt photo via `CameraCapture`. Three URL stages:
  - `/post-payment` → resident picker → invoice picker → form
  - `/post-payment?resident=<id>` → invoice picker → form
  - `/post-payment?invoice=<id>` → form pre-filled against that invoice
- `src/pages/MobileResidentStatement.jsx` — read-only mobile statement at `/residents/:id/statement`. Builds the chronological ledger (charges + write-offs + payments) with a running balance, shows totals (charges / payments / write-offs / ending balance), and has a **Generate PDF** button that calls the existing `generateStatementDocument` Base44 function with the same payload shape the desktop `StatementsTab` builds (minus the per-facility / per-payer filters).

### Files modified

- `src/components/mobile/residents/tabs/BillingTab.jsx` — replaced the "Phase 6 coming soon" footer with two new buttons: **Post payment** (→ `/post-payment?resident=<id>`) and **View statement** (→ `/residents/:id/statement`).
- `src/components/mobile/home/HomeFAB.jsx` — Accounting "Post Payment" action now points to `/post-payment` instead of the previous `/finance-revenue` placeholder.
- `src/App.jsx` — `/expense-coding` and `/PendingApprovals` wrapped with `<ResponsiveContainer>`; added new mobile-only routes for `/post-payment` and `/residents/:id/statement`.
- `MOBILE_CHANGELOG.md` — Phase 6 entry.

### What's still desktop-only by design

- Multi-line expense splits (one charge across multiple facilities or categories) — desktop only. Mobile sheet captures a single allocation and points users to desktop for splits.
- Multi-invoice payment splits (one event applied across multiple invoices) — desktop only via `PostPaymentSplitDialog`. Mobile posts one payment to one invoice; this matches CLAUDE.md ("1 AccountingPayment row = 1 invoice").
- Statement filters (per payer, per facility, date range) — desktop only. Mobile statement shows full activity.
- Bank reconciliation, GL coding, financial reports, export wizard — never on mobile per the brief.

### Verification

- `npm run build` — exit 0; `dist/` produced.
- `npm run lint` — clean for every Phase 6 file.
- `npm run typecheck` — clean for every Phase 6 file. The single remaining error (`CodeTransactionSheet.jsx`, `SheetContent`) is the same shadcn `forwardRef<any>` children-prop pattern carrying over from earlier phases.
- 375px live verification still deferred (no browser).
- New dependencies: **none**.

### Phase 6 follow-ups (filed)

- **Reimbursement / expense-report entity** — no backend support today. The brief listed it as in scope; documented as backlog. Nothing in mobile.
- **Expense approval routing** — Phase 3 accounting home "Pending Approvals" card now routes to `/expense-coding` (uncoded charges), while the bottom-tab "Approvals" tab routes to `/PendingApprovals` (User accounts + ManagerApproval). Same naming, different surfaces, different entities. If we add a real expense-approval entity later, both should unify.
- **Mobile expense splits** — single-allocation only today. Power users still need desktop for splits; long-term a mobile multi-line UX is fine.
- **Mobile multi-invoice payment** — single-invoice only today; users with split payments need desktop. Same reasoning.
- **Statement filters on mobile** — date range + payer + facility filters would be a follow-up; current mobile statement is whole-history.
- **CardHolder.user_id scoping for MobileExpenseCoding** — today shows all pending charges. Scoping to "this user's card" needs the join from Phase 3 follow-ups.

---

## Phase 5 — Occupancy, leads, and matching (2026-05-11)

`/occupancy`, `/facilities/:id`, `/pipeline`, and `/leads/:id` now route to
mobile-specific pages below 768px via `<ResponsiveContainer>`. Desktop
renders the existing pages unchanged at ≥ 768px.

### Entity / terminology discovery (per Phase 5 brief note #6)

**`BedReservation` entity does NOT exist.** The brief asked for a "Reserve
Bed bottom sheet using the existing BedReservation entity," but the audit
confirmed that reservations are represented as an `Assignment` row with
`status: "reserved"` (see `src/pages/Assignments.jsx`). Desktop creates
them the same way. The mobile `ReserveBedSheet` follows that pattern:
creates an Assignment with `status: "reserved"`, then mirrors `Bed.status`
to `"reserved"` so the desktop bed-grid color picks it up. Payer is
captured as a hint in the Assignment's `notes` field (the entity has no
payer column).

### Shared matching engine + new hook

`buildFacilitySummaries({ facilities, rooms, beds, activeAssignments })`
was previously inlined in `src/pages/FacilityMatching.jsx`. Phase 5
extracted it to `src/lib/matchingEngine.js` and updated
`FacilityMatching.jsx` to import the shared version (desktop behavior
unchanged). The new `src/hooks/useFacilityMatching.js` wraps the same
queries and calls `scoreResident()` once a `resident` arg is provided —
mobile `MobileLeadDetail` uses it to surface matching results without
reimplementing the algorithm.

### Mobile Occupancy (`/occupancy`)

- **Headline card.** Overall occupancy % + occupied/total + horizontal progress bar.
- **6 horizontally-scrollable summary chips.** Vacant, Reserved, Hospital Hold, SNF Hold, Maintenance, Upcoming. Counts:
  - **Vacant** = useOccupancyData().vacantBeds (scoped to allowedFacilityIds).
  - **Reserved** = union of beds where `Bed.status==="reserved"` and active Assignments with `status==="reserved"`.
  - **Hospital Hold** / **SNF Hold** = ResidentHoldEvent.status==="active", split by `hold_type` ("snf" → SNF, anything else → Hospital so we never silently hide events).
  - **Maintenance** = beds where `Bed.status==="maintenance"`.
  - **Upcoming** = future-dated reserved Assignments within the next 30 days.
- **Facility list.** Card per facility with occupied/total + mini progress bar + tap-to-drill-down chevron. Tap → `/facilities/:id`.

### Mobile Facility Detail (`/facilities/:id` at <md)

- **Header** with back arrow, facility name (no `#NN` prefix), live occupied/reserved/total + progress bar.
- **Legend chips.** Six color swatches: Occupied (emerald), Vacant (gray), Reserved (blue), On hold (amber), Recuperative (fuchsia), Maintenance (slate). Matches the desktop palette per the Phase 5 audit.
- **Room cards.** One card per room, each containing a flex-wrap row of bed chips. Each chip is min-44px tall, shows the bed label and (when occupied) the resident first name.
- **Bed tap behavior:**
  - Occupied / on hold / recuperative → navigate to `/residents/:id` (the Phase 4 mobile resident detail).
  - Vacant → open `ReserveBedSheet` bottom sheet.
  - Reserved / maintenance → no-op for now (could be a status-detail sheet in a later phase).

### `ReserveBedSheet` bottom sheet

`src/components/mobile/occupancy/ReserveBedSheet.jsx`. Fields:
- **Resident or lead search** (cross-entity, top 5 results from each).
- **Expected move-in date.**
- **Payer hint** (free text, stored in Assignment.notes — Assignment entity has no payer field).
- **Notes** (free text).

Submitting creates an `Assignment` with `status: "reserved"` and mirrors
`Bed.status` to `"reserved"`. Lead-only reservations are flagged as needing
conversion to a Resident first (Phase 6+ follow-up).

### Mobile Pipeline (`/pipeline`)

Replaces the desktop kanban with a flat scrollable list at <md. The brief
asked for 5 status chips (New / Under Review / Approved / Scheduled / Lost)
but the real `Lead.status` enum has 9 stages, plus 2 terminals (placed,
closed_lost). To avoid hiding real lead state we expose all stages
using `PIPELINE_STAGES` from `src/lib/assessmentPipeline.js` as the
single source of truth (also used by the desktop kanban). Each chip shows
its count next to the label.

- Sticky search input at top.
- Lead cards: avatar, name, stage chip, source, days-since-added.
- Tap → `/leads/:id`.

### Mobile Lead Detail (`/leads/:id` at <md)

Stacked card sections per the brief:

- **Header** with back arrow + name + stage chip + (when present) scheduled move-in date.
- **Contact** — phone, email, link to the converted resident profile if linked.
- **Source** — source, referred_by, created date.
- **Care Needs** — primary / secondary diagnoses + flag chips (12 known flags from PreAssessment).
- **Assessments** — status of the PreAssessment with a pointer to the desktop for full scheduling.
- **Matching** — "Run match" button. Tapping it kicks off `useFacilityMatching()` which runs `scoreResident()` against the linked resident (or the lead itself when no resident exists yet). Results render as expandable rows showing the score badge, rank, available beds, occupancy summary, and on expand the full per-criterion breakdown.
- **Notes** — summary + agent notes from PreAssessment.

### Files added

- `src/hooks/useFacilityMatching.js`
- `src/pages/MobileOccupancy.jsx`
- `src/pages/MobileFacilityDetail.jsx`
- `src/pages/MobilePipeline.jsx`
- `src/pages/MobileLeadDetail.jsx`
- `src/components/mobile/occupancy/ReserveBedSheet.jsx`

### Files modified

- `src/lib/matchingEngine.js` — added `export function buildFacilitySummaries` (moved from FacilityMatching.jsx). Tightened `scoreResident` options typing via bracket access so checkJs is happy.
- `src/pages/FacilityMatching.jsx` — replaced inline `buildFacilitySummaries` with a shared import; removed unused `Badge` import that surfaced after the deletion. Desktop matching behavior unchanged.
- `src/App.jsx` — `/occupancy`, `/facilities/:id`, `/pipeline`, `/leads/:id` now wrap with `<ResponsiveContainer>`.
- `MOBILE_CHANGELOG.md` — Phase 5 entry.

### Verification

- `npm run build` — exit 0; `dist/` produced.
- `npm run lint` — clean for every Phase 5 file.
- `npm run typecheck` — clean for every Phase 5 file. The single remaining error (`ReserveBedSheet.jsx`, `SheetContent`) is the same shadcn `forwardRef<any>` children-prop pattern carrying over from Phase 2/3/4 (`MobileDrawer.jsx`, `MobileTopBar.jsx`, `CareNoteComposer.jsx`); not introduced by Phase 5.
- 375px live verification still deferred (no browser).
- New dependencies: **none**.

### Phase 5 follow-ups (filed)

- **Lead-only reservations.** ReserveBedSheet currently requires picking a Resident. Lead → Resident conversion still happens on desktop; a mobile conversion flow would let placement agents reserve directly from a lead.
- **`ResidentHoldEvent.hold_type` field audit.** The Hospital / SNF split assumes this field exists; if every record has it null, all holds fall into the Hospital bucket. Worth a quick data audit.
- **Maintenance bed lifecycle.** `Bed.status==="maintenance"` is supported by the desktop legend but no UI today writes to it. Mobile shows the count but can't move beds in/out of maintenance.
- **Stored matching-suggestion queue** — `useFacilityMatching()` is on-demand only. The Phase 3 placement-home "Matching Suggestions" card is still a "coming soon" until a stored queue lands.
- **Pipeline status filter chip simplification (optional).** If 9 chips feels too granular on mobile, an "Under review" mega-chip could collapse the four mid-pipeline stages. Held off until users report it.

---

## Phase 4 — Resident-centric mobile flows (2026-05-11)

`/residents` and `/residents/:id` now route to mobile-specific pages below
768px via `<ResponsiveContainer>`. Desktop renders the existing pages
unchanged at ≥ 768px.

### Two entity-status discoveries

Two items from the Phase 3 follow-up list were re-investigated and are
**not actually missing**:

1. **MAR — not missing.** Earlier audit was wrong. MAR is implemented as
   two entities: `Medication` (active prescription rows) + `MedicationLog`
   (administration events, statuses `given`/`missed`/`refused`). Mobile
   MAR tab is now built against the real entities. The previous Phase 3
   caregiver-home "MAR coming soon" card and the FAB "Quick MAR" pending
   action will be re-wired in a polish pass.

2. **Care Notes — not missing.** Backed by the `CareNote` entity with
   `resident_id, note_type ("care"|"communication"|"internal"), note_text,
   created_by`. Same shape the desktop `CareNotesTab` writes. Mobile Notes
   tab and bottom-sheet composer write through it.

Genuine gap still flagged: **IncidentReport has no photo / attachment
field.** The wizard's photo step renders an explicit placeholder rather
than capturing photos that wouldn't get saved.

### Mobile Resident Directory

`src/pages/MobileResidents.jsx`. Shares the `["residents"]` query key with
the desktop page so the React Query cache stays warm across breakpoint
toggles.

- Sticky search input at the top — client-side filter over `Resident.list()`
  by full name. Clearing the field is a one-tap X button.
- Two scrollable filter-chip rows: status (`all / active / on_hold / hospitalized / pending`)
  and (if the user has access to more than one facility) facility. Picking
  any chip resets pagination.
- Resident cards: avatar (photo or initials), name, age, status chip, and
  the live facility/room/bed derived from the `Assignment → Bed → Room →
  Facility` chain — never `Resident.assigned_facility_id` alone.
- "Load more" sentinel paginates client-side in batches of 25. Infinite
  scroll via `IntersectionObserver` is a Phase 7 polish item; the explicit
  button keeps the UX predictable and accessible meanwhile.

### Mobile Resident Detail

`src/pages/MobileResidentDetail.jsx`. Shares its `["resident", id]`,
`["assignments"]`, `["all-beds"]`, `["all-rooms"]`, `["facilities"]`
queries with other pages.

- **Header card.** Back arrow + avatar + full name + facility/room/bed
  subtitle.
- **Three primary actions** sit inside the header: **Care Note** (opens
  bottom-sheet composer), **Incident** (opens full-screen wizard), **MAR**
  (switches the tab bar to MAR).
- **Mobile title.** `useMobileTitle(fullName)` so the top bar shows the
  resident's name once loaded.
- **Tab bar.** Horizontally scrollable pill tabs: Overview / Notes / MAR /
  Documents / Billing / More. Active in brand-primary, inactive carded.
  Sticky to the top under the global top bar.

### Tab contents

| Tab | What it shows | Entities |
| --- | --- | --- |
| **Overview** | Status + hold chips, DOB + age, facility, room/bed, active alerts, primary contact (if present on Resident). | `ResidentHoldEvent`, `ResidentAlert` |
| **Notes** | CareNote chronological feed, filterable by type. "Add note" button opens the composer. | `CareNote` |
| **MAR** | Today's view. Each active `Medication` shows latest log status today; tap **Record administration** for a bottom-sheet log form with **Given / Missed / Refused** + optional reason for missed/refused. Time-stamps to `Date.now()` on save. | `Medication`, `MedicationLog` |
| **Documents** | Unified read-only list of `CareHomeFile` + `ResidentDocument` + `CommunicationAttachment`, sorted by date desc. Mobile uploads are a Phase 7 follow-up. | three entities |
| **Billing** | A/R summary (outstanding + overdue), profile count, last 20 invoices with status pills and balances. | `BillingProfile`, `AccountingInvoice` |
| **More** | List of links to less-frequent tabs (Assessments, Placement history, Compliance, Insurance, Contacts, Communications, Alerts log). Each is a thin pointer to the desktop equivalent under `/residents/:id#section` — mobile-native rebuilds land in a later phase. | n/a |

### Care Note composer

`src/components/mobile/residents/CareNoteComposer.jsx`. Bottom-sheet using
the shadcn `Sheet side="bottom"`. Type segmented control (Care /
Communication / Internal) → textarea + mic → optional author → save.

### Incident Report wizard

`src/components/mobile/residents/IncidentReportWizard.jsx`. Full-screen
overlay above the mobile shell. Five steps with progress dots:

1. **Type** (8 incident types in a 2-column grid) + date/time.
2. **Description** (textarea + voice-to-text mic). Witnesses and notifications
   live inline in description for now — the entity has no separate fields.
3. **Billing impact** (4 mutually-exclusive options matching the existing
   `billing_signal` enum).
4. **Photos** — explicit "coming soon" placeholder. The entity has no
   `photo_urls` / `attachments` field; saving photos that get silently
   dropped would be worse than showing the gap. Flagged as a follow-up.
5. **Review & submit.**

**Drafts auto-save to `localStorage`** on every field change, scoped by
`mobile-incident-draft:<resident_id>`. Re-opening the wizard for the same
resident rehydrates the draft; submitting clears it.

### Voice-to-text

`src/components/mobile/VoiceToTextButton.jsx`. Browser-native Web Speech
API. Used by the Care Note composer and the Incident wizard description
step. Renders nothing in unsupported browsers (silent fallback per the
brief). Interim transcript chunks update the field as the user dictates;
final segments commit on speech-end. Mic button has a pulsing red
animation while listening.

### Files added

- `src/pages/MobileResidents.jsx`
- `src/pages/MobileResidentDetail.jsx`
- `src/components/mobile/VoiceToTextButton.jsx`
- `src/components/mobile/residents/CareNoteComposer.jsx`
- `src/components/mobile/residents/IncidentReportWizard.jsx`
- `src/components/mobile/residents/tabs/OverviewTab.jsx`
- `src/components/mobile/residents/tabs/NotesTab.jsx`
- `src/components/mobile/residents/tabs/MARTab.jsx`
- `src/components/mobile/residents/tabs/DocumentsTab.jsx`
- `src/components/mobile/residents/tabs/BillingTab.jsx`
- `src/components/mobile/residents/tabs/MoreTab.jsx`

### Files modified

- `src/App.jsx` — `/residents` and `/residents/:id` routes wrapped with `<ResponsiveContainer>`.
- `MOBILE_CHANGELOG.md` — Phase 4 entry.

### Verification

- `npm run build` — exit 0; `dist/` produced.
- `npm run lint` — clean for every Phase 4 file.
- `npm run typecheck` — clean for every Phase 4 file. The `SheetContent` error in `CareNoteComposer.jsx` is the same shadcn `forwardRef<any>` children-prop pattern carrying over from Phase 2/3, not introduced here. `VoiceToTextButton` uses bracket access on `window` to keep TS happy without lib augmentation.
- 375px live verification still deferred (no browser in this environment).
- New dependencies: **none**.

### Phase 4 follow-ups (filed)

- **Backend: `IncidentReport.photo_urls` / attachment field** — wizard step 4 is currently a placeholder. Once the field lands, this step swaps to the existing `CameraCapture` component with multi-shot capture and Supabase upload.
- **Mobile document upload UX** — read-only on mobile today; needs a bottom-sheet file picker + camera entry built on top of `CameraCapture`. Phase 7.
- **Incident witnesses / notifications fields** — currently inlined into the description. Adding structured fields requires both an entity update and form rebuild.
- **Mobile-native rebuilds of the "More" tabs** — Assessments, Placement history, Compliance, Insurance, Contacts, Communications, Alerts log. Each currently links to the desktop equivalent; mobile rebuilds will follow on a tab-by-tab cadence.
- **Resident.primary_contact_*** — Overview tab assumes denormalized fields; if the canonical contact lives in `ResidentContactsSection`'s entity, swap once confirmed.
- **MAR scheduling / dose-times** — current view treats each `Medication` as a single row regardless of frequency. Grouping into morning / noon / evening / night windows (per the brief) requires parsing `frequency` strings or adding a structured schedule field.

---

## Phase 3 — Role-aware mobile home screens (2026-05-11)

Built `src/pages/MobileHome.jsx` and routed it at `"/"` via
`<ResponsiveContainer mobileView={<MobileHome />} desktopView={<Dashboard />} />`.
The existing desktop Dashboard is untouched.

Five home variants, all consuming real data from existing `base44.entities`
queries — no mock data, no placeholders. Cards whose backing entity does
not exist yet (MAR, ShiftHandoff, StaffCertification, etc.) render a
"coming soon" empty state with an amber Soon chip, called out explicitly so
they're visible as gaps in the data model rather than silent omissions.

### `useOccupancyData()` hook added

New file: `src/hooks/useOccupancyData.js`. Thin wrapper around the four
existing inline `base44.entities.{Facility,Room,Bed,Assignment}.list()`
queries used by `Occupancy.jsx` / `Dashboard.jsx`. Same query keys, so
consumers share the React Query cache with those pages — reads are
deduplicated automatically.

Returns: `facilities, rooms, beds, assignments, activeAssignments,
totalBeds, occupiedBeds, vacantBeds, occupancyPct, perFacility,
isLoading, isError`. Optional `{ facilityIds }` arg scopes totals to a
user's `allowedFacilityIds`. Source of truth is the
`Assignment → Bed → Room → Facility` chain — `Bed.status` is never used
to derive occupancy, per CLAUDE.md.

First consumers: AdministratorHome (scoped to user) and PlacementHome /
ExecutiveHome (portfolio-wide). Other pages can migrate over time; this
phase does not refactor the existing inline queries.

### Cards rendered per variant

**Caregiver** (`functionalRole === "caregiver"`):
1. **Shift Status** — `TimeLog` entity, active row = no `clock_out_time`. Shows elapsed time + "Started X ago".
2. **Open Incidents** — `IncidentReport` filtered to facility + open statuses.
3. **Residents Requiring Attention** — `ResidentAlert.is_active=true` scoped to facility via `Resident.assigned_facility_id`. Top 3 names with reason chips.
4. **Today's MAR** — **coming soon** (no MAR entity).
5. **Care Notes** — **coming soon** (entity exists but no "due" concept).
6. **Shift Brief** — **coming soon** (no `ShiftHandoff` entity).

**Administrator** (`home_admin`, `home_director`):
1. **Occupancy** — `useOccupancyData()` scoped to `allowedFacilityIds`. Big % + occupied/total + progress bar + top 3 facilities.
2. **Alerts** — `SystemAlert` unresolved + role-filtered. Top 3 listed.
3. **Pending Admissions (next 7d)** — `Lead.scheduled_move_in` date filter.
4. **Backfill Alerts** — `BackfillPlan` w/ `expected_vacancy_date` within 7 days, status not completed/cancelled.
5. **Hospitalized** — `ResidentHoldEvent.status="active"` scoped to facility.
6. **Today's Schedule** — `Shift` entity, today's `shift_date`.
7. **Staff Certifications** — **coming soon** (no `StaffCertification` entity).

**Placement** (`placement_agent`, `resident_services_coordinator`):
1. **Open Beds (primary)** — derived from `useOccupancyData()`. Big number.
2. **New Leads (last 7d)** — `Lead.created_date` filter, top 3 listed.
3. **Scheduled Move-Ins (next 7d)** — same field as Pending Admissions.
4. **Matching Suggestions** — **coming soon** (matching engine is on-demand only; no stored queue).
5. **Backfill Alerts** — same as Administrator.
6. **Assessments** — **coming soon** (no "due" concept on `AssessmentSchedule`).

**Accounting** (`accounting_manager`, `office_manager`):
1. **Pending Approvals** — `BankTransaction.status="pending_coding"`.
2. **Missing Receipts** — `BankTransaction.status="coded"` && `!receipt_url` && `|amount| ≥ $25`.
3. **A/R Snapshot** — `AccountingInvoice` balances summed; 1–30 / 31–60 / 60+ aging buckets from `due_date` deltas.
4. **Recent Payments** — `AccountingPayment.list("-payment_date", 50)`, top 5.

**Executive** (`app_manager`, `executive_director`, `compliance_manager`, `it_department`):
1. **Financial Snapshot** — total outstanding + total overdue across all LLCs (filters out `paid`/`void`, sums `balance`).
2. Then renders `<AdministratorHome portfolio />`, which forces all facility-scoped queries portfolio-wide (no `allowedFacilityIds` filter).

`null` or unrecognized functionalRole → Administrator variant (safe default).

### FAB

Role-aware floating action button at bottom-right, sitting above the bottom
tab bar (`bottom: calc(64px + 16px + env(safe-area-inset-bottom))`). Tap
opens a bottom sheet with role-appropriate actions. Each action either:

- Navigates to an existing page (Pipeline new lead, Expense Coding receipt camera, Pending Approvals, etc.), or
- Shows a "coming soon" toast (Quick MAR for caregivers).

Action sets per role match the brief: caregivers get incident / care note /
clock / quick MAR; admins get add lead / admit resident / reserve bed /
approve timecards; placement gets add lead / reserve bed / run match /
schedule assessment; accounting gets snap receipt / approve expense / post
payment.

### Pull-to-refresh

Built from scratch in `src/components/mobile/PullToRefresh.jsx` — no new
dependencies. Pure touch-event handling: detects a downward drag when the
inner scroll container is at `scrollTop=0`, animates an offset with
resistance (divide-by-2), shows a `Loader2` indicator above the threshold,
and on release past 72px calls `onRefresh()`. `MobileHome` invalidates ALL
React Query keys on refresh, so every card refetches.

### Greeting header

Above the variant cards: dynamic time-of-day greeting (`Good morning, Dani`)
plus a small `Tuesday, May 11 · Administrator` subline so the user always
knows which variant they're looking at.

### Files added

- `src/hooks/useOccupancyData.js`
- `src/pages/MobileHome.jsx`
- `src/components/mobile/PullToRefresh.jsx`
- `src/components/mobile/MobileEmptyState.jsx`
- `src/components/mobile/home/HomeCard.jsx`
- `src/components/mobile/home/HomeFAB.jsx`
- `src/components/mobile/home/CaregiverHome.jsx`
- `src/components/mobile/home/AdministratorHome.jsx`
- `src/components/mobile/home/PlacementHome.jsx`
- `src/components/mobile/home/AccountingHome.jsx`
- `src/components/mobile/home/ExecutiveHome.jsx`

### Files modified

- `src/App.jsx` — `/` route now uses `<ResponsiveContainer mobileView={<MobileHome />} desktopView={<Dashboard />} />`. No other routes affected.
- `MOBILE_CHANGELOG.md` — Phase 3 entry.

### Verification

- `npm run build` — exit 0; `dist/` produced.
- `npm run lint` — clean for every file added or modified in Phase 3.
- `npm run typecheck` — clean for every file added in Phase 3 (including `HomeCard.jsx` and `MobileEmptyState.jsx`, where JSDoc `@param` annotations mark optional props). The remaining typecheck errors carry over unchanged from Phase 2 in `MobileTopBar.jsx` / `MobileDrawer.jsx` — the same shadcn `forwardRef<any>` children-prop pattern that affects 100+ pre-existing pages.
- 375px live verification still deferred (no browser available). Visual description is in the PR body.

### Phase 3 follow-ups (not in this PR)

- **MAR entity** — flagged for backend modeling. Caregiver home, FAB Quick MAR, and Phase 4 MAR page all blocked on this.
- **ShiftHandoff entity** — flagged. Shift Brief card depends on this.
- **StaffCertification entity** — flagged. Cert-expiry card depends on this.
- **AssessmentSchedule "due" semantics** — needs SLA / due-date fields. Phase 4 may revisit.
- **Stored matching-suggestion queue** — currently the matching engine is on-demand. A queue / pending-match concept needs to be modeled before that card can show real data.
- **CardHolder / current-user expense scope** — Accounting cards currently show portfolio-wide pending charges and missing receipts. Scoping to "this user's card transactions" needs `CardHolder.user_id` join logic; deferred to a future polish pass.
- **No React Query staleTime convention** — most queries still use the default `0`. A global `staleTime` would improve stale-while-revalidate UX on every card. Brief, low-risk follow-up.

---

## Phase 2 — Mobile navigation shell (2026-05-11)

Filled the empty 56px top region and 64px bottom region reserved in Phase 1
with `MobileTopBar` and `MobileBottomTabBar`. Added `MobileDrawer` slide-in
nav. Layout.jsx structure unchanged beyond mounting the three new components
inside the existing `if (isMobile)` branch.

### Nav config extracted to `src/lib/navConfig.js`

To avoid duplicating the nav tree between the desktop sidebar and the mobile
drawer, `ALL_NAV_ITEMS`, `SECURITY_NAV_ITEMS`, `IT_COMMUNICATIONS_NAV_ITEMS`,
`CAREGIVER_NAV`, `CARE_HOME_ROLES`, `GROUP_ORDER`, `buildNavGroups`,
`buildSecurityGroup`, and `isItemActive` were moved from `Layout.jsx` to a
new shared module. The desktop `NavGroup` / `NavItem` / `CaregiverSidebarNav`
JSX components remain in `Layout.jsx` (presentation-only, desktop-specific).

### Role → tab set mapping (approved Phase 2 mapping)

| Functional role | Home screen / tab set |
| --- | --- |
| `caregiver` | Caregiver: Home / Residents / Tasks / Schedule / More |
| `home_admin`, `home_director` | Administrator: Home / Residents / Occupancy / Alerts / More |
| `placement_agent`, `resident_services_coordinator` | Placement: Home / Leads / Occupancy / Residents / More |
| `accounting_manager`, `office_manager` | Accounting: Home / Approvals / Receipts / Statements / More |
| `app_manager`, `executive_director`, `compliance_manager`, `it_department` | Executive (same set as Administrator) |
| `null` / unrecognized | Administrator (safe default) |

The "Statements" tab points to `/finance-dashboard` as a placeholder until
Phase 6 builds a mobile statements view.

### Files added

- `src/lib/navConfig.js` — shared nav config and helpers (no JSX).
- `src/contexts/MobileDrawerContext.jsx` — `MobileDrawerProvider`, `useMobileDrawer()` (open / close / toggle).
- `src/components/mobile/MobileTopBar.jsx` — sticky top, 56px + safe-area-inset-top. Hamburger (opens drawer), title from `useMobileTitle`, `<GlobalSearchBar />` (already renders mobile-icon variant at <md), notifications bell linking to `/alerts` with an `<AlertBadge />` dot.
- `src/components/mobile/MobileBottomTabBar.jsx` — fixed bottom, 64px + safe-area-inset-bottom. Role-aware 5-tab bar. Tabs use `Link` for nav; the "More" tab opens the drawer instead of navigating. Active state by exact pathname (or `?section=` match for caregivers) with prefix fallback so `/residents/123` keeps the Residents tab highlighted.
- `src/components/mobile/MobileDrawer.jsx` — `<Sheet side="left" />` at 85vw width. Header shows user avatar / name / role / "Access to N facilities" label / impersonation warning. Body renders the same `buildNavGroups()` output as the desktop sidebar, with shadcn `<Accordion type="multiple" />` for collapsible groups; auto-expands any group containing the active route. Caregivers see the `CAREGIVER_NAV` section list instead. Footer has Log out.

### Files modified

- `src/components/Layout.jsx` — mounted `<MobileTopBar />`, `<MobileBottomTabBar />`, `<MobileDrawer />` inside the mobile branch. Removed inline nav arrays / helpers (now imported from `navConfig.js`). Removed unused `mobileTitle` local + import (title is read inside `MobileTopBar` via context). Lucide imports trimmed; icon refs flow through `navConfig.js` to the consumers.
- `src/App.jsx` — wraps with `<MobileDrawerProvider>`.

### What changed inside Layout.jsx (structural diff)

- Inline `const ALL_NAV_ITEMS` (~150 entries), `const SECURITY_NAV_ITEMS`, `const IT_COMMUNICATIONS_NAV_ITEMS`, `const CAREGIVER_NAV`, plus `function buildSecurityGroup` / `buildNavGroups` / `isItemActive` — **removed** (moved to `navConfig.js`, no behavior change).
- `const CARE_HOME_ROLES = new Set([...])` was duplicated inline inside the Layout component body — **removed** in favor of the import.
- Mobile branch JSX: the placeholder `<header>` and `{/* Phase 2 will mount… */}` comment replaced with `<MobileTopBar />`, `<MobileBottomTabBar />`, and a sibling `<MobileDrawer />`. The Outlet, access-denied guard, and bottom-padding for safe-area are unchanged.
- Desktop branch JSX: unchanged.

### What the mobile shell shows at 375px now

- **Top strip (56px + safe-area-inset-top):** white bar; left hamburger icon (44×44 tap target); center page title from `MobileTitleContext` (empty for now — pages will start setting it via `useMobileTitle` as Phase 3+ wires up individual screens); right search icon (the existing `GlobalSearchBar` renders its mobile icon variant at <md and opens the full-screen overlay) and a notifications bell linking to `/alerts` with an `AlertBadge` dot.
- **Main content:** the existing Outlet, padded for safe-area at top and `64px + safe-area-inset-bottom` at bottom. Pages still render in their current desktop-styled form below `md` — Phase 3+ will rebuild them as mobile cards.
- **Bottom tab bar (64px + safe-area-inset-bottom):** 5 evenly-spaced tabs with icon + label; active tab in brand color, inactive in muted foreground. Role-aware per the table above. The "More" tab opens the drawer instead of navigating; the other four are direct route links. Tap targets are full-cell, well above 44px.
- **Drawer (when hamburger or "More" tapped):** slide in from the left, 85vw wide capped at ~22rem, with a dark backdrop. Header has avatar + name + role + (if applicable) "Access to N facilities" and impersonation warning. Body has collapsible accordion sections per nav group, mirroring the desktop sidebar's grouping, filtered through `canAccess()`. The group containing the active route auto-expands. Caregiver-role users see the section list (`?section=…` style nav) instead. Footer has Sacramento Senior Care text + Log out button.

### Verification

- `npm run build` — exit 0, `dist/` produced.
- `npm run lint` — clean for all files in this commit.
- `npm run typecheck` — clean for `navConfig.js`, `MobileDrawerContext.jsx`, and `MobileBottomTabBar.jsx`. Errors in `MobileTopBar.jsx` and `MobileDrawer.jsx` are the same shadcn-`forwardRef<any>` / `children` prop typing pattern that affects 100+ pre-existing pages (e.g. `WorkflowBuilder.jsx`, `WhoIsWhereReport.jsx`); not introduced by this phase. The two `Layout.jsx` errors carry over from Phase 1 (only line numbers shifted from the nav-config extraction).
- 375px live verification: still deferred until an actual browser is available — see "what the mobile shell shows" above for the expected render.

### Phase 2 follow-ups (not in this PR)

- Pages don't yet call `useMobileTitle("…")`, so the mobile top bar's center title is empty for now. Phase 3 will wire titles on the role-specific home screens; Phase 4+ will wire them on resident/occupancy/etc. pages.
- The Accounting "Statements" tab points to `/finance-dashboard` as a placeholder; Phase 6 will build a dedicated mobile statements view.
- The "Access to N facilities" header label is read-only; a facility switcher requires a global facility context that doesn't yet exist and was intentionally deferred.

---

## Phase 1 — Responsive foundation (2026-05-11)

Plumbing only. No mobile pages built yet. Below 768px the app renders an
empty mobile shell with reserved chrome regions; subsequent phases fill in
the top bar, drawer, bottom tab bar, and role-aware home screens.

### Mobile/desktop cutoff moved from `lg` (1024px) to `md` (768px)

Per the build brief, the mobile experience activates **below 768px**.
Previously Layout.jsx used `lg:` responsive utilities, which left the
768–1023 range stuck behind the hamburger. That range is now treated as
desktop. A dedicated tablet layout can be added later if needed.

Cutoff utilities swapped in `src/components/Layout.jsx`:
- `lg:hidden` → `md:hidden` (backdrop, hamburger button)
- `lg:translate-x-0` → `md:translate-x-0` (sidebar visibility)
- `lg:ml-[15rem]` → `md:ml-[15rem]` (main content offset)

The `hidden lg:block` on the header welcome subtitle was intentionally
left at `lg:` — it only controls whether a secondary line of text shows
on wide screens, not the mobile/desktop layout split.

Tailwind safelist updated correspondingly: `lg:ml-[15rem]` → `md:ml-[15rem]`.

### Files added

- `src/hooks/useViewport.js` — returns `{ isMobile, isTablet, isDesktop, width, height, orientation }`. Debounced via `requestAnimationFrame`. SSR-safe.
- `src/contexts/MobileTitleContext.jsx` — `<MobileTitleProvider>` plus `useMobileTitle(title)` (set) and `useMobileTitleValue()` (read). Pages call `useMobileTitle("…")` to drive the mobile top bar. No-op on desktop.
- `src/components/layout/ResponsiveContainer.jsx` — `<ResponsiveContainer mobileView={…} desktopView={…} />` for pages whose mobile and desktop layouts diverge structurally. Backed by the existing `useIsMobile()` hook.
- `src/styles/mobile.css` — mobile-only resets (no tap highlight, 44px min tap target, `-webkit-overflow-scrolling: touch`), plus `.safe-pt/.safe-pb/.safe-pl/.safe-pr` utilities for `env(safe-area-inset-*)` insets.

### Files modified

- `src/components/Layout.jsx` — added `useIsMobile()` / `useMobileTitleValue()` imports, mobile branch with empty top-bar region (56px + safe-area) and main content padded for a future 64px + safe-area bottom tab bar. Desktop tree untouched aside from the `lg:` → `md:` cutoff swap. Inline comment documents the cutoff move.
- `src/main.jsx` — imports `@/styles/mobile.css` after `@/index.css`.
- `src/App.jsx` — wraps `<Router>` with `<MobileTitleProvider>`.
- `index.html` — viewport meta now `width=device-width, initial-scale=1, viewport-fit=cover` (dropped `.0`, added `viewport-fit=cover`, no `maximum-scale` so users can still pinch-zoom for accessibility).
- `jsconfig.json` — fixed stale include path `src/Layout.jsx` → `src/components/Layout.jsx`.
- `tailwind.config.js` — safelist `lg:ml-[15rem]` → `md:ml-[15rem]`.

### Files NOT touched

- `src/hooks/use-mobile.jsx` — already implements the 768px boundary correctly; reused as-is.
- All 134 page components in `src/pages/` — Phase 1 is shell-only.
- All shared UI components in `src/components/ui/` — left untouched.

### Acceptance criteria (Phase 1)

- [x] Desktop layout structurally byte-identical at ≥ 768px (only `lg:` → `md:` cutoff swap, which **extends** the desktop layout downward into the previously-broken 768–1023 range).
- [x] Below 768px, sidebar fully hidden; top 56px + bottom 64px reserved with safe-area awareness; existing route content renders between them.
- [x] Access-denied guard preserved on the mobile branch.
- [x] No new dependencies installed.

### Verification

- `npm run build` — see PR for exact output.
- `npm run lint` — see PR.
- `npm run typecheck` — see PR.
- Live 375px DevTools verification: deferred — this Phase 1 commit is shell-only with no visual content below `md`; visual verification will be done at the top of Phase 2 once the top bar / tab bar / drawer have something to render. Noted in PR.

### Phase 1 follow-ups (no action needed yet)

- `public/manifest.json` referenced by `index.html:7` does not exist; needed for Phase 8 PWA work.
- React Query global `staleTime` / `gcTime` defaults still unset; Phase 3 home-screen cards will likely need stale-while-revalidate defaults applied.
- No `useOccupancyData()` hook yet; will be added in Phase 3 as a thin wrapper per the agreed plan.
