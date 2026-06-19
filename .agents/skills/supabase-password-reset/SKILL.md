---
name: supabase-password-reset
description: Wire up a working Supabase password-reset flow in a Vite/React app — forgot-password form on login, recovery email link, dedicated "set a new password" screen — without users landing on a broken localhost URL or being auto-signed-in without changing their password. Use whenever the user reports the reset email goes to localhost, nothing happens after clicking the link, or "forgot password" needs to be built.
---

# Supabase password reset that actually works

The default Supabase reset flow has two failure modes that bite every project:

1. **Email link points to `http://localhost:3000`** — happens when `resetPasswordForEmail` is called without an explicit `redirectTo`, or the Supabase project's Site URL is still the dev default.
2. **User clicks the link and is silently logged in with no chance to set a new password** — happens when there's no route/component that handles the `PASSWORD_RECOVERY` auth event. Supabase establishes a short-lived recovery session, and if the app just renders the authenticated UI on any session, the user is dumped into the app without resetting anything.

This skill fixes both.

## The four pieces

1. **`resetPasswordForEmail` call** with an explicit `redirectTo` of `window.location.origin`.
2. **A `ResetPassword` screen** that collects + confirms a new password and calls `supabase.auth.updateUser({ password })`.
3. **A pre-auth router/gate** that detects recovery state and renders `ResetPassword` *instead of* the authenticated app, even though a session exists.
4. **Supabase dashboard config** — Site URL + Redirect URLs include the production and preview origins.

## Step 1 — Send the reset email with the right redirect

In the "Forgot password?" handler on the login screen:

```js
await supabase.auth.resetPasswordForEmail(email, {
  redirectTo: window.location.origin,
});
```

Notes:
- `window.location.origin` is intentional — it works in preview, prod, custom domain, and Netlify without code changes.
- Surface a confirmation state ("Check your email") on success; don't immediately redirect.

## Step 2 — Detect recovery BEFORE rendering the app

The recovery link drops the user back at the app with a URL hash like `#access_token=...&type=recovery&...`, then Supabase fires an `onAuthStateChange` event of `PASSWORD_RECOVERY`. The pre-auth gate must:

- Initialize a `recovery` flag from `window.location.hash` (covers the case where the gate mounts after the event has already fired).
- Subscribe to `onAuthStateChange` and set `recovery = true` on `PASSWORD_RECOVERY`.
- When `recovery === true`, render `ResetPassword` and SKIP the authenticated app, even if `session` is non-null.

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

The order matters: **`recovery` check comes before the `session` check that would otherwise render the app.**

## Step 3 — The ResetPassword screen

Requirements:
- Two password inputs (new + confirm), client-side length + match validation.
- On submit: `await supabase.auth.updateUser({ password })`.
- On success: `await supabase.auth.signOut()` then `window.history.replaceState(null, '', window.location.pathname)` to strip the recovery hash so a refresh doesn't re-trigger recovery. Then call `onDone()` so the gate flips back to the login screen for a clean re-login.
- Surface URL errors Supabase appends to the hash (`error`, `error_description`) — expired/invalid recovery links land here and a blank form is confusing.

See `references/ResetPassword.template.jsx` for a complete drop-in component. Swap brand tokens (colors, fonts, gradient) for the host app.

## Step 4 — Supabase dashboard config (one-time, per project)

In the Supabase dashboard → Authentication → URL Configuration:

- **Site URL**: the canonical production URL (e.g. `https://app.example.com`).
- **Redirect URLs**: add every origin the app runs on:
  - production domain
  - any custom domain
  - the Lovable preview URL (`https://*.lovable.app`)
  - Netlify/Vercel preview URLs if used
  - `http://localhost:5173` for local dev

Without these, Supabase silently rewrites the email link back to the Site URL and the user lands somewhere wrong (commonly `localhost`). This is the #1 cause of "reset email goes to localhost on Netlify."

## Branded auth emails (optional but recommended)

The default Supabase recovery email is plain and from `noreply@mail.app.supabase.io`. To brand it:

1. Supabase dashboard → Authentication → Email Templates → **Reset Password**.
2. Edit the HTML. Keep `{{ .ConfirmationURL }}` as the action link — do not hardcode a URL.
3. Match the app's brand: header color, logo (host on a CDN/Supabase Storage public bucket), button color, footer.
4. (Optional) Authentication → SMTP Settings → connect Resend/SendGrid/Postmark so the From address is on the customer's domain — improves deliverability and trust.

## Verification checklist

After wiring everything up, verify on the **deployed** environment (preview/prod), not just local:

- [ ] Click "Forgot password" → enter email → success message appears.
- [ ] Email arrives. The action link's host is the deployed origin, NOT `localhost`.
- [ ] Clicking the link lands on the deployed app and immediately shows the "Set a new password" screen.
- [ ] Submitting matching passwords succeeds, signs the user out, and returns them to login.
- [ ] Logging in with the NEW password works; OLD password fails.
- [ ] Refreshing the recovery URL after a successful reset does NOT re-trigger the recovery screen.
- [ ] Clicking an expired recovery link shows a readable error, not a blank form.

## Common pitfalls

- **Forgot to add the preview/prod URL to Supabase Redirect URLs** → link silently rewrites to Site URL (usually `localhost`).
- **`PASSWORD_RECOVERY` check placed AFTER the "render app if session" check** → user is auto-signed-in, never sees the reset form.
- **No `signOut()` after `updateUser({ password })`** → user stays in the recovery session and goes straight into the app; confusing UX and the new password isn't actually tested.
- **No hash cleanup** → refreshing the page after reset re-fires recovery and traps the user on the reset screen.
- **Hardcoded `redirectTo`** → breaks across preview/prod/custom domains. Always use `window.location.origin`.
- **Putting the ResetPassword route inside the authenticated router** → it's gated by auth, so the recovery session may not satisfy whatever role checks the app has. Render it at the pre-auth layer.

## Files in this skill

- `references/ResetPassword.template.jsx` — production-tested screen component (brand tokens at the top, swap for the host app).
