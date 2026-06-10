## Goal
Make the Lovable preview render the Supabase login screen reliably on first paint, eliminating the recurring "Preview has not been built yet" cold-start race.

## Root cause recap
Today `main.jsx` → `App.jsx` → `AuthProvider` synchronously imports:
- `@/api/base44Client`
- `@/lib/supabaseClient`
- `@/lib/permissions` (and its transitive graph)
- `MobileTitleProvider`, `MobileDrawerProvider`, `PWAInstallProvider`, `ErrorBoundary`, React Query client, Toaster, Router, etc.

Even though `AuthenticatedRoutes` is lazy, the first paint still waits on the whole provider tree + Base44 SDK before it can show `<Login />`. On a cold preview boot, Vite is still warming those modules when the browser polls — so Lovable's preview proxy shows "Preview has not been built yet."

## Fix: a true "login-only" first paint

Split the app into two stages:

### Stage 1 — `PreAuthBoot` (tiny, synchronous)
A new ultra-light entry that loads ONLY:
- React
- `@/lib/supabaseClient` (already needed for login)
- `@/pages/Login`
- Tailwind CSS

It calls `supabase.auth.getSession()` once:
- If no session → render `<Login />` immediately. Done. No Base44 client, no providers, no Router, no React Query.
- If session exists → `React.lazy` import the full app shell (`AuthenticatedApp`) which contains today's `AuthProvider`, providers, Router, and `AuthenticatedRoutes`.

It also subscribes to `onAuthStateChange` so that a successful sign-in flips state and triggers the lazy load of the authenticated app.

### Stage 2 — `AuthenticatedApp` (today's heavy tree, lazy)
Move everything currently inside `App.jsx` (AuthProvider, QueryClientProvider, MobileTitleProvider, MobileDrawerProvider, PWAInstallProvider, Router, ErrorBoundary, AuthenticatedRoutes) into a new `src/AuthenticatedApp.jsx`. It is only imported via `React.lazy` once a session exists.

## File changes

1. **Create `src/PreAuthBoot.jsx`**
   - Local `useState` for `session` (`undefined` = checking, `null` = none, object = signed in).
   - On mount: `supabase.auth.getSession()` + `onAuthStateChange` subscription.
   - While `session === undefined`: render a minimal spinner (inline CSS, no UI lib).
   - When `session === null`: render `<Login />`.
   - When `session` is truthy: `<Suspense fallback={spinner}><AuthenticatedApp /></Suspense>`.

2. **Create `src/AuthenticatedApp.jsx`**
   - Move the current `App.jsx` provider tree here, but drop the `<Login />` branch — this component only runs when a session exists.
   - `AuthGate` becomes "always render `AuthenticatedRoutes`" wrapped in `Suspense`.

3. **Rewrite `src/App.jsx`**
   - Becomes a one-liner that exports `PreAuthBoot` as default (keeps `main.jsx` untouched).

4. **Verify `src/pages/Login.jsx` has no heavy transitive imports**
   - It currently imports only `supabaseClient` and shadcn `card`/`input`/`button`/`label`. Confirm those don't transitively pull Base44 or the route bundle. If any do, swap for plain HTML/Tailwind in Login to keep stage 1 truly minimal.

5. **No changes** to `AuthenticatedRoutes.jsx`, `AuthContext.jsx`, `main.jsx`, routing, or any business logic.

## Why this fixes the preview issue
The first paint now depends on a handful of modules instead of the entire provider + Base44 SDK graph. Vite can serve the login screen in the time it takes to compile ~5 files, well before Lovable's preview proxy times out. The Base44 SDK, React Query, contexts, and route bundle only load after the user signs in — exactly when they're needed.

## Verification checklist
- [ ] Hard-reload preview at `/` while logged out → login renders within ~1s, no "Preview has not been built yet."
- [ ] Sign in → spinner briefly shows, then full CRM loads.
- [ ] Sign out → returns to login without full page reload.
- [ ] No regression: existing routes, AuthContext behavior, impersonation, and profile photo upload all still work after sign-in.
- [ ] Build succeeds.

## Out of scope
- No changes to `AuthContext`, role resolution, Base44 client, or any business logic.
- No changes to the profile photo upload flow (already fixed in earlier turn).
