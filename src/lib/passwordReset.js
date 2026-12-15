// Plain-words rules for the "forgot password" email and the "set a new password" page.
//
// Why this exists (2026-11-30, a staff member could not reset her password): she asked
// for three reset emails in a few minutes, then opened an OLDER one. Each new request
// cancels the earlier links, so Supabase sent her back with
// "#error=...&error_description=Email+link+is+invalid+or+has+expired". The page showed that
// text above the new-password boxes anyway; typing a password then failed with
// "Auth session missing!" however many times she tried. Her next requests were refused with
// "email rate limit exceeded". None of those messages told her what to do.

// Shared advice shown wherever a reset link is involved.
export const RESET_LINK_TIPS =
  "Only the newest reset email works: each new request cancels the links sent before it. " +
  "Open the link on the same device and browser you will use to sign in.";

// True when the URL hash says the recovery link was rejected (expired, already used,
// or cancelled by a newer request). Supabase puts `error=` / `error_code=` in the hash.
export function recoveryLinkFailed(hash) {
  const h = String(hash || "").replace(/^#/, "");
  if (!h) return false;
  const params = new URLSearchParams(h);
  return Boolean(params.get("error") || params.get("error_code") || params.get("error_description"));
}

// True when Supabase refused the password change because there is no signed-in recovery
// session (the link never signed the user in, or the session was lost).
export function isMissingSession(err) {
  const msg = String(err?.message || err || "");
  return err?.name === "AuthSessionMissingError" || /auth session missing/i.test(msg);
}

// Turns the errors Supabase gives the "send me a reset link" button into words a user can act on.
export function friendlyResetRequestError(err) {
  const msg = String(err?.message || err || "");
  const status = Number(err?.status);
  if (status === 429 || /rate limit|too many|security purposes/i.test(msg)) {
    return (
      "Too many reset emails were requested for this address. Please wait about an hour, " +
      "then request ONE new link and use only that newest email. " +
      "If you need in sooner, ask your manager to contact the CRM administrator."
    );
  }
  if (/failed to fetch|network/i.test(msg)) {
    return "We could not reach the server. Check your internet connection and try again.";
  }
  return msg || "Could not send the reset email. Please try again.";
}
