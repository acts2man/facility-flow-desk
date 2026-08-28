---
name: supabase-password-reset
description: Build the complete Supabase forgot-password / reset-password flow — an in-place "Forgot password?" mode on the login screen, a correct redirect URL, a PASSWORD_RECOVERY gate ahead of the authenticated app, and a set-new-password screen. Use when adding password reset, when a reset email links to localhost, or when the reset link signs the user straight in without asking for a new password.
---

# Supabase password reset that actually works

The default Supabase reset flow has three failure modes that bite every project:

1. **"Forgot password?" is a dead link, an `alert()`, or a `prompt()`** that assumes it
   already knows the email. It should swap the login panel to a proper reset form.
2. **Email link points to `http://localhost:3000`** — happens when `resetPasswordForEmail`
   is called without an explicit `redirectTo`, or the project's Site URL is still the dev
   default.
3. **User clicks the link and is silently logged in with no chance to set a new password**
   — happens when there's no route/component handling the `PASSWORD_RECOVERY` auth event.
   Supabase establishes a short-lived recovery session, and if the app renders the
   authenticated UI on any session, the user is dumped into the app without resetting.

This skill fixes all three.

## The five pieces

1. **A two-mode login screen** — "Forgot password?" flips the panel in place to a reset
   form with an editable, pre-filled email field, then to a "Check your email" state.
2. **`resetPasswordForEmail`** with an explicit `redirectTo` of `window.location.origin`.
3. **A `ResetPassword` screen** that collects + confirms a new password and calls
   `supabase.auth.updateUser({ password })`.
4. **A pre-auth router/gate** that detects recovery state and renders `ResetPassword`
   *instead of* the authenticated app, even though a session exists.
5. **Supabase dashboard config** — Site URL + Redirect URLs include production and
   preview origins.

Install in that order. Pieces 3 and 4 are the ones that are usually missing.

## Step 1 — The login screen's forgot mode

Full pattern, state, handlers and render shape:
`references/login-forgot-mode.md`. Read it before touching the login screen.

Short version — one component, `const [mode, setMode] = useState("signin")`, and:

```js
await supabase.auth.resetPasswordForEmail(resetEmail.trim(), {
  redirectTo: window.location.origin,
});
```

- `window.location.origin` is intentional — works in preview, prod, custom domain and
  Netlify with no code change. Never hardcode it.
- Pre-fill the reset field from whatever the user already typed into the sign-in email
  field, but keep it editable.
- On success, REPLACE the form with a "Check your email" state that echoes the address.
  Don't leave a live submit button behind — users will re-send and hit rate limits.
- Always show "← Back to sign in".

## Step 2 — Detect recovery BEFORE rendering the app

The recovery link drops the user back at the app with a URL hash like
`#access_token=...&type=recovery&...`, then Supabase fires an `onAuthStateChange` event of
`PASSWORD_RECOVERY`. The pre-auth gate must:

- Initialize a `recovery` flag from `window.location.hash` (covers the case where the gate
  mounts after the event already fired).
- Subscribe to `onAuthStateChange` and set `recovery = true` on `PASSWORD_RECOVERY`.
- When `recovery === true`, render `ResetPassword` and SKIP the authenticated app, even if
  `session` is non-null.

Minimal shape (drop into the existing pre-auth boot component):

```jsx
const [session, setSession] = useState(undefined);
const [recovery, setRecovery] = useState(() => {
  const hash = typeof window !== 'undefined' ? window.location.hash || '' : '';
  return hash.includes('type=recovery') || hash.includes('error');
});

useEffect(() => {
  supabase.auth.getSession().then(({ data }) => setSession(data?.session ?? null));
  const { data: { subscription } } = supabase.auth.onAuthStateChange((event, next) => {
    if (event === 'PASSWORD_RECOVERY') setRecovery(true);
    setSession(next ?? null);
  });
  return () => subscription?.unsubscribe();
}, []);

if (session === undefined) return <Spinner />;
if (recovery) return <ResetPassword onDone={() => setRecovery(false)} />;
if (!session) return <Login />;
return <AuthenticatedApp />;
```

The order matters: **the `recovery` check comes before the `session` check that would
otherwise render the app.** If the project also has an MFA/AAL gate, `recovery` still goes
first — a user resetting a password has not completed a second factor and must not be
routed into MFA screens.

## Step 3 — The ResetPassword screen

Requirements:
- Two password inputs (new + confirm), client-side length + match validation.
- On submit: `await supabase.auth.updateUser({ password })`.
- On success: `await supabase.auth.signOut()`, then
  `window.history.replaceState(null, '', window.location.pathname)` to strip the recovery
  hash so a refresh doesn't re-trigger recovery. Then call `onDone()` so the gate flips
  back to the login screen for a clean re-login.
- Surface URL errors Supabase appends to the hash (`error`, `error_description`) —
  expired/invalid links land here and a blank form is confusing.

See `references/ResetPassword.template.jsx` for a complete drop-in component. Swap brand
tokens (colors, fonts, gradient) for the host app — match the login screen exactly.

## Step 4 — Supabase dashboard config (one-time, per project)

Authentication → URL Configuration:

- **Site URL**: the canonical production URL (e.g. `https://app.example.com`).
- **Redirect URLs**: every origin the app runs on — production domain, custom domain,
  the Lovable preview URL (`https://*.lovable.app`), Netlify/Vercel previews,
  `http://localhost:5173` (or `:8080`) for local dev.

Without these, Supabase silently rewrites the email link back to the Site URL and the user
lands somewhere wrong (commonly `localhost`). This is the #1 cause of "reset email goes to
localhost on Netlify."

## Branded auth emails (optional but recommended)

1. Authentication → Email Templates → **Reset Password**.
2. Edit the HTML. Keep `{{ .ConfirmationURL }}` as the action link — never hardcode a URL.
3. Match the app's brand: header color, logo (hosted on a public Storage bucket/CDN),
   button color, footer.
4. (Optional) Authentication → SMTP Settings → connect Resend/SendGrid/Postmark so the
   From address is on the customer's domain.

## Verification checklist

Verify on the **deployed** environment (preview/prod), not just local:

- [ ] "Forgot password?" swaps the panel in place — no alert, no prompt, no route change.
- [ ] The email field is pre-filled from the sign-in field and still editable.
- [ ] Submitting shows the "Check your email" state with the address echoed back, and the
      form is gone.
- [ ] Email arrives. The action link's host is the deployed origin, NOT `localhost`.
- [ ] Clicking the link lands on the deployed app and immediately shows "Set a new
      password" — not the dashboard.
- [ ] Matching passwords succeed, sign the user out, and return them to login.
- [ ] New password works; old password fails.
- [ ] Refreshing the recovery URL after a successful reset does NOT re-trigger recovery.
- [ ] An expired recovery link shows a readable error, not a blank form.

## Common pitfalls

- **Forgot to add the preview/prod URL to Redirect URLs** → link silently rewrites to Site
  URL (usually `localhost`).
- **`PASSWORD_RECOVERY` check placed AFTER the "render app if session" check** → user is
  auto-signed-in and never sees the reset form.
- **No `signOut()` after `updateUser({ password })`** → user stays in the recovery session
  and walks into the app; the new password is never actually tested.
- **No hash cleanup** → refreshing after reset re-fires recovery and traps the user.
- **Hardcoded `redirectTo`** → breaks across preview/prod/custom domains.
- **Putting the ResetPassword route inside the authenticated router** → it's gated by
  auth, so the recovery session may fail whatever role checks the app has. Render it at
  the pre-auth layer.
- **Using a real `<form>` in a fixed split-screen login layout** → submits and reloads the
  page. Use `onKeyDown` Enter handlers instead.

## Files in this skill

- `references/login-forgot-mode.md` — the two-mode login screen: state, transitions,
  send handler, render shape, UX rules.
- `references/ResetPassword.template.jsx` — production-tested set-new-password screen
  (brand tokens at the top, swap for the host app).
