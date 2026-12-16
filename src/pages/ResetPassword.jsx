import React, { useEffect, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { RESET_LINK_TIPS, isMissingSession, recoveryLinkFailed } from "@/lib/passwordReset";

// Standalone "set a new password" screen reached from the recovery email.
// Supabase fires a PASSWORD_RECOVERY auth event when the user lands here via
// the recovery link; PreAuthBoot routes to this component on that event so the
// user can submit a new password before the full app loads.
//
// A recovery link signs the user in at assurance level AAL1 (email one-time
// code). Supabase refuses a password change from an AAL1 session when the
// account has a verified authenticator (TOTP) factor ("AAL2 session is
// required to update email or password when MFA is enabled"). So when the AAL
// probe says aal1 -> aal2, we first ask for the 6-digit code (the same
// challengeAndVerify call MfaVerify uses), which upgrades the session to AAL2,
// and only then show the new-password boxes. If the probe errors we fall back
// to showing the password form as before (the server still enforces the rule).
const CODE_MISMATCH = "That code didn't match — check your app and try again.";

// Same measurements as the password inputs / gold button below.
const codeInputStyle = {
  width: "100%",
  height: "56px",
  border: "1px solid #e3ddd2",
  borderRadius: "14px",
  fontSize: "22px",
  letterSpacing: "0.4em",
  textAlign: "center",
  padding: "0 18px",
  background: "#fff",
  outline: "none",
  fontVariantNumeric: "tabular-nums",
};

export default function ResetPassword({ onDone }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  // "checking" -> AAL probe in flight; "mfa" -> ask for the authenticator code;
  // "password" -> the new-password form (also the fallback if the probe fails);
  // "expired" -> the link was rejected (expired, used, or replaced by a newer email), so
  // there is no recovery session and a password could never be saved from this page.
  const [step, setStep] = useState(() =>
    recoveryLinkFailed(typeof window !== "undefined" ? window.location.hash : "")
      ? "expired"
      : "checking"
  );
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    if (step === "expired") return undefined;
    let cancelled = false;
    (async () => {
      try {
        const { data, error: aalErr } =
          await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (cancelled) return;
        if (!aalErr && data?.currentLevel === "aal1" && data?.nextLevel === "aal2") {
          setStep("mfa");
        } else {
          setStep("password");
        }
      } catch {
        if (!cancelled) setStep("password");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCodeChange = (e) => {
    setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
    if (error) setError("");
  };

  const handleVerifyCode = async () => {
    if (code.length !== 6 || verifying) return;
    setVerifying(true);
    setError("");
    try {
      const { data: factors, error: listErr } = await supabase.auth.mfa.listFactors();
      if (listErr) throw listErr;
      const factorId = factors?.totp?.[0]?.id;
      if (!factorId) {
        setError("No authenticator factor is set up on this account.");
        return;
      }
      const { error: verifyErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId,
        code,
      });
      if (verifyErr) {
        setError(CODE_MISMATCH);
        return;
      }
      setCode("");
      setStep("password");
    } catch (e) {
      setError(e?.message || CODE_MISMATCH);
    } finally {
      setVerifying(false);
    }
  };

  const handleCodeKeyDown = (e) => {
    if (e.key === "Enter" && code.length === 6 && !verifying) handleVerifyCode();
  };

  const handleSubmit = async () => {
    setError("");
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const { error: updErr } = await supabase.auth.updateUser({ password });
      if (updErr) {
        if (updErr.code === "insufficient_aal" || /AAL2/.test(updErr.message || "")) {
          // The session is still AAL1: send the user back to the code step
          // instead of showing the raw server message.
          setStep("mfa");
          setError("Please enter your authenticator code first, then set your new password.");
        } else if (isMissingSession(updErr)) {
          // No recovery session: the link was not accepted. Retrying here can never work.
          setStep("expired");
        } else {
          setError(updErr.message);
        }
      } else {
        setSuccess(true);
        // Sign out so the user logs in fresh with the new password. Clean the
        // recovery hash off the URL so a refresh doesn't re-trigger recovery.
        await supabase.auth.signOut();
        window.history.replaceState(null, "", window.location.pathname);
        if (typeof onDone === "function") onDone();
      }
    } catch (e) {
      if (isMissingSession(e)) setStep("expired");
      else setError(e?.message || "Could not update password.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !submitting) handleSubmit();
  };

  // While the AAL probe runs, paint only the page background (no flash of the
  // wrong form). It is a local check, so this is brief.
  if (step === "checking") {
    return (
      <div
        className="fixed inset-0"
        style={{ background: "#f7f5f1" }}
        data-testid="reset-checking"
      />
    );
  }

  return (
    <div
      className="fixed inset-0 flex items-center justify-center px-6"
      style={{
        background: "#f7f5f1",
        fontFamily: "'Source Sans 3', system-ui, -apple-system, sans-serif",
      }}
    >
      <div className="w-full" style={{ maxWidth: "440px" }}>
        <h1
          style={{
            fontSize: "38px",
            fontWeight: 700,
            letterSpacing: "-0.015em",
            lineHeight: 1.1,
            color: "#1a1405",
          }}
        >
          {success
            ? "Password updated"
            : step === "expired"
              ? "This reset link no longer works"
              : step === "mfa"
              ? "Two-factor verification"
              : "Set a new password"}
        </h1>
        <p
          style={{
            color: "#8a8377",
            fontSize: "16px",
            marginTop: "10px",
            marginBottom: "36px",
          }}
        >
          {success
            ? "Your password has been changed. You can now sign in with your new password."
            : step === "expired"
              ? "It has expired, was already used, or a newer reset email replaced it. Request a new link below."
              : step === "mfa"
              ? "Enter the 6-digit code from your authenticator app to continue."
              : "Enter a new password for your account."}
        </p>

        {!success && step === "mfa" && (
          <div className="space-y-6">
            <div>
              <label
                htmlFor="reset-mfa-code"
                style={{
                  fontSize: "14px",
                  fontWeight: 700,
                  color: "#1a1405",
                  display: "block",
                  marginBottom: "10px",
                }}
              >
                Authentication code
              </label>
              <input
                id="reset-mfa-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                value={code}
                onChange={handleCodeChange}
                onKeyDown={handleCodeKeyDown}
                placeholder="123456"
                maxLength={6}
                style={codeInputStyle}
              />
            </div>

            {error ? (
              <p
                role="alert"
                style={{ fontSize: "13.5px", color: "#b91c1c", marginTop: "-12px" }}
              >
                {error}
              </p>
            ) : null}

            <button
              type="button"
              onClick={handleVerifyCode}
              disabled={code.length !== 6 || verifying}
              className="w-full transition-all"
              style={{
                height: "58px",
                borderRadius: "14px",
                marginTop: "20px",
                background:
                  "linear-gradient(180deg, #E3C57E 0%, #C9A24B 55%, #A8842F 100%)",
                color: "#1a1405",
                fontWeight: 700,
                fontSize: "17px",
                boxShadow: "0 6px 18px rgba(201,162,75,0.28)",
                border: "none",
                cursor: code.length !== 6 || verifying ? "not-allowed" : "pointer",
                opacity: code.length !== 6 || verifying ? 0.6 : 1,
              }}
            >
              {verifying ? "Verifying…" : "Verify"}
            </button>
          </div>
        )}

        {!success && step === "password" && (
          <div className="space-y-6">
            <div>
              <label
                htmlFor="new-password"
                style={{
                  fontSize: "14px",
                  fontWeight: 700,
                  color: "#1a1405",
                  display: "block",
                  marginBottom: "10px",
                }}
              >
                New password
              </label>
              <input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="At least 8 characters"
                style={{
                  width: "100%",
                  height: "56px",
                  border: "1px solid #e3ddd2",
                  borderRadius: "14px",
                  fontSize: "16px",
                  padding: "0 18px",
                  background: "#fff",
                  outline: "none",
                }}
              />
            </div>
            <div>
              <label
                htmlFor="confirm-password"
                style={{
                  fontSize: "14px",
                  fontWeight: 700,
                  color: "#1a1405",
                  display: "block",
                  marginBottom: "10px",
                }}
              >
                Confirm password
              </label>
              <input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Re-enter password"
                style={{
                  width: "100%",
                  height: "56px",
                  border: "1px solid #e3ddd2",
                  borderRadius: "14px",
                  fontSize: "16px",
                  padding: "0 18px",
                  background: "#fff",
                  outline: "none",
                }}
              />
            </div>

            {error ? (
              <p
                role="alert"
                style={{ fontSize: "13.5px", color: "#b91c1c", marginTop: "-12px" }}
              >
                {error}
              </p>
            ) : null}

            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting}
              className="w-full transition-all"
              style={{
                height: "58px",
                borderRadius: "14px",
                marginTop: "20px",
                background:
                  "linear-gradient(180deg, #E3C57E 0%, #C9A24B 55%, #A8842F 100%)",
                color: "#1a1405",
                fontWeight: 700,
                fontSize: "17px",
                boxShadow: "0 6px 18px rgba(201,162,75,0.28)",
                border: "none",
                cursor: submitting ? "not-allowed" : "pointer",
                opacity: submitting ? 0.7 : 1,
              }}
            >
              {submitting ? "Updating…" : "Update password"}
            </button>
          </div>
        )}

        {!success && step === "expired" && (
          <div className="space-y-6" data-testid="reset-expired">
            <p style={{ fontSize: "14px", color: "#5f584c" }}>{RESET_LINK_TIPS}</p>
            <button
              type="button"
              onClick={() => {
                // Drop the error hash and open the sign-in page on its "forgot password" view.
                window.location.href = "/?forgot=1";
              }}
              className="w-full transition-all"
              style={{
                height: "58px",
                borderRadius: "14px",
                background:
                  "linear-gradient(180deg, #E3C57E 0%, #C9A24B 55%, #A8842F 100%)",
                color: "#1a1405",
                fontWeight: 700,
                fontSize: "17px",
                boxShadow: "0 6px 18px rgba(201,162,75,0.28)",
                border: "none",
                cursor: "pointer",
              }}
            >
              Send a new reset link
            </button>
          </div>
        )}

        {success && (
          <button
            type="button"
            onClick={() => {
              window.location.href = "/";
            }}
            className="w-full transition-all"
            style={{
              height: "58px",
              borderRadius: "14px",
              background:
                "linear-gradient(180deg, #E3C57E 0%, #C9A24B 55%, #A8842F 100%)",
              color: "#1a1405",
              fontWeight: 700,
              fontSize: "17px",
              boxShadow: "0 6px 18px rgba(201,162,75,0.28)",
              border: "none",
              cursor: "pointer",
            }}
          >
            Back to sign in
          </button>
        )}
      </div>
    </div>
  );
}