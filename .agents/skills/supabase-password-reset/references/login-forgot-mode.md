# Login screen: two modes in one component

The "Forgot password?" link must NOT prompt() for an email and must NOT navigate to
another route. It swaps the right-hand panel of the existing Login screen in place.
One component, one piece of state, three rendered views.

## State

```jsx
const [mode, setMode] = useState("signin");   // "signin" | "forgot"
const [resetEmail, setResetEmail] = useState("");
const [resetSent, setResetSent] = useState(false);
const [error, setError] = useState("");
const [submitting, setSubmitting] = useState(false);
```

## Mode transitions

```jsx
const openForgot = () => {
  setError("");
  setResetSent(false);
  setResetEmail(email.trim());   // carry over whatever they already typed
  setMode("forgot");
};

const backToSignIn = () => {
  setError("");
  setResetSent(false);
  setMode("signin");
};
```

Carrying `email` into `resetEmail` is the detail that makes it feel right: if the user
typed their address and then realised they forgot the password, they don't retype it.
It's pre-filled but still editable — never assume it and skip the field.

## Send handler

```jsx
const handleSendReset = async () => {
  setError("");
  if (!resetEmail.trim()) {
    setError("Please enter your email address.");
    return;
  }
  setSubmitting(true);
  try {
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(
      resetEmail.trim(),
      { redirectTo: window.location.origin }
    );
    if (resetError) setError(resetError.message);
    else setResetSent(true);
  } catch (err) {
    setError(err?.message || "Could not send reset email.");
  } finally {
    setSubmitting(false);
  }
};
```

`redirectTo: window.location.origin` is mandatory — see SKILL.md step 1.

## Render shape

```jsx
{mode === "signin" ? (
  <>
    <h1>Welcome back</h1>
    <p>Sign in to access your dashboard.</p>
    {/* email + password + show/hide + remember me */}
    <button onClick={openForgot}>Forgot password?</button>
    {/* Sign In button */}
  </>
) : (
  <>
    <h1>{resetSent ? "Check your email" : "Reset your password"}</h1>
    <p>
      {resetSent
        ? `We sent a password reset link to ${resetEmail}. Click the link in the email to set a new password.`
        : "Enter the email address associated with your account and we'll send you a link to reset your password."}
    </p>
    {!resetSent && (
      <>
        {/* editable email input, Enter-to-submit */}
        {/* "Send reset link" button, label flips to "Sending…" */}
      </>
    )}
    <button onClick={backToSignIn}>← Back to sign in</button>
  </>
)}
```

Rules that make this flow feel finished:

- The success state REPLACES the form (`{!resetSent && ...}`), it is not a toast next to
  a still-submittable button. Otherwise users hammer the button and get rate-limited.
- The success copy echoes the exact address it went to, so a typo is self-evident.
- "← Back to sign in" is always visible in forgot mode, including after sending.
- Enter submits in both modes. Use `onKeyDown` handlers, not a real `<form>` — a form
  element reloads the page in this layout.
- Reuse the sign-in panel's own input/button styles verbatim. The user should not feel
  they left the screen; only the heading, copy and one field change.
- Never `alert()` or `prompt()` anywhere in this flow.

## Enter-to-submit

```jsx
const handleResetKeyDown = (e) => {
  if (e.key === "Enter" && !submitting) handleSendReset();
};
```

## Where it hands off

Sending the email is the end of this component's job. The user leaves for their inbox and
comes back on the recovery link — which is caught by the pre-auth gate and the
`ResetPassword` screen described in SKILL.md steps 2 and 3.
